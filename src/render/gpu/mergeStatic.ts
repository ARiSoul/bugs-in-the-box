import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { modelWorldMatrix, normalLocal, positionGeometry, positionLocal } from 'three/tsl';

/** Nodes that read a mesh's own frame: a mesh whose material uses one cannot be merged into another's frame. */
const LOCAL: readonly unknown[] = [positionLocal, positionGeometry, normalLocal, modelWorldMatrix];

/** The node slots a material's graph may hang from. */
const SLOTS = ['colorNode', 'emissiveNode', 'normalNode', 'roughnessNode', 'metalnessNode', 'opacityNode', 'positionNode', 'outputNode', 'alphaTestNode', 'aoNode', 'lightsNode', 'envNode', 'clearcoatNode', 'iridescenceNode', 'sheenNode', 'specularColorNode', 'castShadowNode', 'maskNode'] as const;

const usesLocalCache = new WeakMap<THREE.Material, boolean>();

/** Whether a material's nodes read the mesh's own frame (its local position, normal or world matrix). */
export function usesLocal(material: THREE.Material): boolean {
  const known = usesLocalCache.get(material);
  if (known !== undefined) return known;
  const seen = new Set<unknown>();
  let found = false;
  const walk = (node: unknown, depth: number): void => {
    if (found || !node || typeof node !== 'object' || seen.has(node) || depth > 200) return;
    seen.add(node);
    if (LOCAL.includes(node)) {
      found = true;
      return;
    }
    // (a node's inputs are its own properties that are nodes, or arrays and maps of them)
    for (const key of Object.keys(node)) {
      if (key === 'parent' || key === 'cache' || key.startsWith('_')) continue;
      const v = (node as Record<string, unknown>)[key];
      if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
      else if (v && typeof v === 'object' && (v as { isNode?: boolean }).isNode) walk(v, depth + 1);
    }
  };
  for (const slot of SLOTS) walk((material as unknown as Record<string, unknown>)[slot], 0);
  usesLocalCache.set(material, found);
  return found;
}

const inverse = new THREE.Matrix4();
const relative = new THREE.Matrix4();

/**
 * Fewer draws: the meshes under `group` that never move and share a material become one mesh per material (their
 * geometry baked into the group's frame). Left alone: instanced or skinned meshes, ones `keep` names (they move, or are
 * looked up), ones whose material reads their own frame (`usesLocal`), and any whose flags differ from the rest of their
 * material's. `pieces` (the group's own list of what it holds) gets the merged meshes, so they go with it.
 * Returns how many meshes there were and are.
 */
export function mergeStatic(group: THREE.Group, pieces: THREE.Object3D[], keep: (o: THREE.Object3D) => boolean = () => false): [number, number] {
  group.updateMatrixWorld(true);
  inverse.copy(group.matrixWorld).invert();
  const buckets = new Map<string, THREE.Mesh[]>();
  let before = 0;
  const visit = (o: THREE.Object3D, kept: boolean): void => {
    const k = kept || keep(o);
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) {
      before++;
      const m = mesh.material as THREE.Material;
      const fit = !k && !Array.isArray(mesh.material) && !(mesh as THREE.InstancedMesh).isInstancedMesh && !(mesh as unknown as THREE.SkinnedMesh).isSkinnedMesh && mesh.visible && mesh.geometry.getAttribute('position') && !usesLocal(m) && !mesh.morphTargetInfluences;
      if (fit) {
        const key = `${m.uuid}|${mesh.castShadow}|${mesh.receiveShadow}|${mesh.renderOrder}|${mesh.layers.mask}|${mesh.frustumCulled}|${mesh.geometry.index ? 1 : 0}|${Object.keys(mesh.geometry.attributes).sort().join()}`;
        const list = buckets.get(key) ?? [];
        list.push(mesh);
        buckets.set(key, list);
      }
    }
    for (const c of o.children) visit(c, k);
  };
  for (const c of group.children) visit(c, false);
  let merged = 0;
  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    const geos = list.map((mesh) => {
      relative.multiplyMatrices(inverse, mesh.matrixWorld);
      const g = mesh.geometry.clone();
      // (groups and morphs do not carry over; the merge keeps one draw)
      g.clearGroups();
      return g.applyMatrix4(relative);
    });
    const geometry = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!geometry) continue;
    const first = list[0];
    const out = new THREE.Mesh(geometry, first.material);
    out.castShadow = first.castShadow;
    out.receiveShadow = first.receiveShadow;
    out.renderOrder = first.renderOrder;
    out.layers.mask = first.layers.mask;
    out.frustumCulled = first.frustumCulled;
    out.name = `merged ${list.length}`;
    for (const mesh of list) mesh.parent?.remove(mesh);
    group.add(out);
    pieces.push(out);
    merged += list.length - 1;
  }
  return [before, before - merged];
}
