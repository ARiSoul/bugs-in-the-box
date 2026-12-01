import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ROLL_RADIUS, type Projectile } from '../game/projectile';
import { DUD, WEAPONS } from '../game/weapons';
import type { DrawnGround } from './drawnGround';

const RADIUS = 0.4;
const geometry = new THREE.SphereGeometry(RADIUS, 12, 9);

/** A block of the ground an ant tore out: lumpy, faceted, lighter and darker grit (its colour is the material's). */
function rock(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1.05, 1);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const c = new Float32Array(p.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const k = 0.78 + 0.32 * Math.abs(Math.sin(v.x * 4.1 + v.y * 2.3) * Math.cos(v.z * 3.7 - v.y * 1.9));
    v.multiplyScalar(k);
    v.y *= 0.82;
    p.setXYZ(i, v.x, v.y, v.z);
    const s = (0.75 + 0.4 * k) / 1.1;
    c.set([s, s, s], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g.toNonIndexed();
}
const rockGeometry = rock();
/** An egg sac: a lumpy egg of silk, a knot of thread at one end, strands wound round it. */
function sac(): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(0.65, 16, 12);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const k = 1 + 0.07 * Math.sin(v.x * 17 + v.y * 11) * Math.cos(v.z * 13);
    v.multiplyScalar(k);
    v.y *= 1.25;
    if (v.y > 0.65) v.y = 0.65 + (v.y - 0.65) * 1.8;
    p.setXYZ(i, v.x, v.y, v.z);
  }
  const bands = [0.15, -0.2, 0.42].map((y, i) => new THREE.TorusGeometry(0.66 - Math.abs(y) * 0.35, 0.035, 5, 28).rotateX(Math.PI / 2 + (i - 1) * 0.5).rotateZ(i * 0.4).translate(0, y, 0));
  const merged = mergeGeometries([g.toNonIndexed(), ...bands.map((b) => b.toNonIndexed())]);
  merged.deleteAttribute('uv');
  // (smooth: its shared corners welded, so the light runs over it, not in facets)
  const out = mergeVertices(merged, 1e-3);
  out.computeVertexNormals();
  return out;
}
export const sacGeometry = sac();

/** A ball of silk, wound every way: the egg sac the spider bowls. */
function yarn(): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(0.6, 16, 12);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    v.multiplyScalar(1 + 0.04 * Math.sin(v.x * 19 + v.y * 13) * Math.cos(v.z * 15));
    p.setXYZ(i, v.x, v.y, v.z);
  }
  // (the strands wound round it, each its own way)
  const turns: [number, number, number][] = [[0, 0, 0], [1.1, 0.3, 0], [0.5, 1.2, 0.4], [2.0, 0.7, 1.1], [0.2, 2.3, 1.6], [1.6, 1.7, 2.4], [2.6, 0.2, 0.8]];
  const bands = turns.map(([a, b, c]) => new THREE.TorusGeometry(0.61, 0.034, 4, 32).rotateX(a).rotateY(b).rotateZ(c));
  // (the ball cream, its strands a darker tan: its turning reads)
  const paint = (q: THREE.BufferGeometry, r: number, gr: number, b: number): THREE.BufferGeometry => {
    const n = q.getAttribute('position').count;
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.set([r, gr, b], i * 3);
    q.setAttribute('color', new THREE.BufferAttribute(c, 3));
    return q;
  };
  const merged = mergeGeometries([paint(g.toNonIndexed(), 0.94, 0.9, 0.8), ...bands.map((q) => paint(q.toNonIndexed(), 0.55, 0.4, 0.24))]);
  merged.deleteAttribute('uv');
  const out = mergeVertices(merged, 1e-3);
  out.computeVertexNormals();
  return out;
}
export const yarnGeometry = yarn();
export const yarnMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.8, emissive: 0x2a2418 });
export const sacMaterial = new THREE.MeshStandardMaterial({ color: 0xf0e6c8, roughness: 0.75, emissive: 0x2a2418 });
/** Earth, until a lift says what ground its block is of. */
const EARTH = [0.24, 0.165, 0.1] as const;
const rockMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.92, color: new THREE.Color().setRGB(EARTH[0], EARTH[1], EARTH[2]) });


/** One small glowing sphere per projectile in flight, kept in sync with the match by id. */
export class ProjectileViews {
  private readonly meshes = new Map<number, THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>>();
  private readonly seen = new Set<number>();
  /** One material per weapon colour, for good: a material made per shot would need a pipeline per shot. */
  private readonly mats = new Map<number, THREE.MeshBasicMaterial>();

  constructor(private readonly scene: THREE.Scene) {
    for (const w of [...WEAPONS, DUD]) this.material(w.color);
    // (made at once and hidden: the block an ant holds)
    this.held = new THREE.Mesh(this.blockGeometry, this.blockMaterials);
    this.held.castShadow = true;
    this.held.visible = false;
    scene.add(this.held);
  }

  private material(color: number): THREE.MeshBasicMaterial {
    let m = this.mats.get(color);
    if (!m) {
      m = new THREE.MeshBasicMaterial({ color });
      this.mats.set(color, m);
    }
    return m;
  }

  /** Meshes made like the ones a flight draws, for the map's warm-up to compile (the default block, a shot of each colour). */
  samples(): THREE.Mesh[] {
    const block = new THREE.Mesh(rockGeometry, rockMaterial);
    block.castShadow = true;
    block.visible = false;
    const egg = new THREE.Mesh(yarnGeometry, yarnMaterial);
    egg.castShadow = true;
    egg.visible = false;
    const shots = [...this.mats.values()].map((m) => {
      const s = new THREE.Mesh(geometry, m);
      s.visible = false;
      return s;
    });
    return [block, egg, ...shots];
  }

  /** `alpha` interpolates between the previous and the current tick; a grenade lies on what is drawn (`ground`). */
  sync(projectiles: readonly Projectile[], alpha: number, ground: DrawnGround): void {
    this.seen.clear();
    for (const p of projectiles) {
      this.seen.add(p.id);
      let mesh = this.meshes.get(p.id);
      if (!mesh) {
        mesh =
          p.weapon.kind === 'lift'
            ? (new THREE.Mesh(this.blockGeometry, this.blockMaterials) as unknown as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>)
            : p.weapon.kind === 'sac'
              ? (new THREE.Mesh(yarnGeometry, yarnMaterial) as unknown as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>)
              : new THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>(geometry, this.material(p.weapon.color));
        mesh.castShadow = p.weapon.kind === 'lift' || p.weapon.kind === 'sac';
        this.scene.add(mesh);
        this.meshes.set(p.id, mesh);
      }
      mesh.visible = p.weapon.kind !== 'arrow';
      mesh.position.set(p.px + (p.x - p.px) * alpha, p.py + (p.y - p.py) * alpha, p.pz + (p.z - p.pz) * alpha);
      // (a block tumbles as it flies)
      if (p.weapon.kind === 'lift') mesh.rotation.set(p.age * 0.09, p.age * 0.05, 0);
      // (a sac rolls the way it goes, and is smaller as its thread unwinds)
      if (p.weapon.kind === 'sac') {
        const sp = p.vx * p.vx + p.vz * p.vz;
        if (sp > 0.04) mesh.userData.yaw = Math.atan2(p.vx, p.vz);
        mesh.rotation.set(p.rolled / ROLL_RADIUS, mesh.userData.yaw ?? 0, 0, 'YXZ');
        // (drawn bigger than it meets the ground, so it reads from the view behind it: its foot still on the ground)
        const left = 1.7 - 0.8 * Math.min(1, p.rolled / (p.weapon.thread ?? 1));
        mesh.scale.setScalar(left);
        mesh.position.y += ROLL_RADIUS * (left - 1);
      }
      if (p.weapon.kind === 'grenade') {
        const { x, y, z } = mesh.position;
        const below = ground.rest(x, y + 1, z, 0, -1, 0, 1 + RADIUS) - 1;
        if (below > -1 && below < RADIUS) mesh.position.y += RADIUS - below;
      }
    }
    for (const [id, mesh] of this.meshes) {
      if (this.seen.has(id)) continue;
      this.scene.remove(mesh);
      this.meshes.delete(id);
    }
  }

  /** The block an ant holds: where it is (null: none), and how far the lift is (0..1), which turns it a little. */
  hold(at: THREE.Vector3 | null, rise: number, tilt?: THREE.Quaternion): void {
    this.held.geometry = this.blockGeometry;
    this.held.material = this.blockMaterials;
    this.held.visible = at !== null;
    if (!at) return;
    const k = rise * rise * (3 - 2 * rise);
    this.held.position.copy(at);
    this.held.rotation.set(0.3 * (1 - k), 0.6 * k, 0.15 * Math.sin(rise * 9) * (1 - k));
    if (tilt) this.held.quaternion.premultiply(tilt);
  }

  /** The colour of the ground the next block is torn from (it keeps it as it flies). */
  tint(r: number, g: number, b: number): void {
    rockMaterial.color.setRGB(r, g, b);
  }
  private readonly held: THREE.Mesh;
  /** The block's shape and materials: its top of the ground's face, the rest of its broken inside (set by a lift). */
  private blockGeometry: THREE.BufferGeometry = rockGeometry;
  private blockMaterials: THREE.Material | THREE.Material[] = rockMaterial;

  /** The next block: its shape (its groups: 0 its top, 1 the rest) and materials. */
  setBlock(geometry: THREE.BufferGeometry, materials: THREE.Material[]): void {
    this.blockGeometry = geometry;
    this.blockMaterials = materials;
  }

  /** Position of the first projectile still flying, for the camera. */
  first(out: THREE.Vector3): boolean {
    for (const mesh of this.meshes.values()) {
      out.copy(mesh.position);
      return true;
    }
    return false;
  }
}
