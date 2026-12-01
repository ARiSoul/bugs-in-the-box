import * as THREE from 'three/webgpu';
import { float, mx_noise_float, normalLocal, positionLocal, sin, smoothstep, uniform, vec3 } from 'three/tsl';
import { GLOW_GRAIN, MATERIAL_PBR, MATERIAL_RGB } from '../terrain/materials';
import { brokenInside } from './gpu/craters';
import { PreparedCache } from './preparedCache';

/**
 * The block a Titan Lift tears out, of the very stuff it comes from (render only): its top is the ground's face (the
 * drawn part laid over it, or the terrain's own material), the rest its broken inside, as the hole's walls are drawn.
 * Patterns are in the block's own frame, so they go with it as it flies.
 */
export class LiftBlock {
  /** Lumpy, faceted; its faces in two groups: 0 its top (facing up), 1 the rest. */
  readonly geometry: THREE.BufferGeometry;
  /** How clean it is (0: dark with soil, 1: its own colours). */
  readonly clean = uniform(1);
  private readonly inside: THREE.MeshStandardNodeMaterial;
  private readonly plain: THREE.MeshStandardNodeMaterial;
  private readonly grain: THREE.MeshStandardNodeMaterial;
  /**
   * A drawn part's material, as the block's top: its own, without the craters' cut (it would cut the block). Its shaders
   * are compiled in the background (`prepare`); until then the block shows the terrain's plain top in its colour.
   */
  private readonly drawn = new PreparedCache<THREE.Material, THREE.Material>((m) => m.dispose());
  /** The materials the block in hand (and in flight) is drawn with: one array, so a top that comes ready is swapped in. */
  private current: THREE.Material[] | null = null;

  constructor(
    insideCore: unknown,
    insideLine: unknown,
    /** Compile objects that are not in the world yet, in the background (false: it did not run). */
    private readonly prepare: (objects: readonly THREE.Object3D[], stale?: () => boolean) => Promise<boolean>,
    /** Counts the maps made (a job for an older one is stale). */
    private readonly epoch: () => number,
    /** For a few frames a missing pipeline is made in the background. */
    private readonly soften: (frames: number) => void,
  ) {
    this.geometry = shape();
    const p = positionLocal.mul(1.7);
    this.inside = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0, flatShading: true });
    // (dark just under its top's edge: the seam where the ground's face was broken from what is under it)
    const seam = float(1).sub(smoothstep(0.1, 0.24, positionLocal.y).mul(0.6));
    this.inside.colorNode = brokenInside(insideCore as THREE.Node<'vec3'>, insideLine as THREE.Node<'vec3'>, p as unknown as THREE.Node<'vec3'>, normalLocal as unknown as THREE.Node<'vec3'>)
      .mul(this.clean.mul(0.65).add(0.35))
      .mul(seam);
    this.plain = new THREE.MeshStandardNodeMaterial({ flatShading: true });
    this.plain.colorNode = (this.color as unknown as THREE.Node<'vec3'>).mul(this.clean.mul(0.65).add(0.35));
    this.plain.roughnessNode = this.rough;
    this.plain.metalnessNode = this.metal;
    // (wood: its grain along the block's own x, as the terrain draws it)
    this.grain = new THREE.MeshStandardNodeMaterial({ flatShading: true });
    const g = positionLocal.mul(3);
    const warp = mx_noise_float(g.mul(vec3(0.02, 0.2, 0.12))).mul(3);
    const lines = sin(g.z.mul(1.9).add(warp.mul(2.4))).mul(0.5).add(0.5);
    const streaks = mx_noise_float(g.mul(vec3(0.35, 3, 7))).mul(0.5).add(0.5);
    this.grain.colorNode = (this.color as unknown as THREE.Node<'vec3'>)
      .mul(float(0.8).add(lines.mul(lines).mul(0.24)).add(streaks.mul(0.1)))
      .mul(this.clean.mul(0.65).add(0.35));
    this.grain.roughnessNode = this.rough;
    this.grain.metalnessNode = this.metal;
  }

  private sampleMeshes: THREE.Mesh[] | null = null;
  /**
   * Meshes made like the block's, for the map's warm-up to compile (what a lift shows is drawn with these materials and
   * this shadow flag, so the pipelines are there before the first lift).
   */
  samples(): THREE.Mesh[] {
    this.sampleMeshes ??= [this.plain, this.grain].map((top) => {
      const m = new THREE.Mesh(this.geometry, [top, this.inside]);
      m.castShadow = true;
      m.visible = false;
      return m;
    });
    return this.sampleMeshes;
  }

  private readonly color = uniform(new THREE.Color(0.3, 0.27, 0.24));
  private readonly rough = uniform(0.9);
  private readonly metal = uniform(0);

  /**
   * The materials of a block torn from under `part` (a drawn part, or null: the terrain's face, of material `id`).
   * It shows a little later, when the ant has it out of the ground.
   */
  materials(part: THREE.Mesh | null, id: number): THREE.Material[] {
    let top: THREE.Material;
    const was = part && !Array.isArray(part.material) ? part.material : null;
    const mine: THREE.Material[] = [this.plain, this.inside];
    this.current = mine;
    if (was) {
      const entry = this.drawn.ensure(
        was,
        () => {
          const clone = was.clone();
          (clone as THREE.NodeMaterial).maskNode = null;
          clone.side = THREE.FrontSide;
          return clone;
        },
        this.epoch(),
        (e) => {
          // (as the block will be drawn: its top, and its inside; compiled against the world's scene, never in it)
          const sample = new THREE.Mesh(this.geometry, [e.value, this.inside]);
          sample.castShadow = true;
          return this.prepare([sample], () => this.epoch() !== e.epoch);
        },
        (e) => {
          // (compiled: if this block is still the one in hand or in flight, its top is the part's own now; the clone's
          // shadow pipeline may differ from the plain top's, and is made in the background)
          if (import.meta.env.DEV) performance.mark(this.current === mine ? 'lift:swap' : 'lift:ready-late');
          if (this.current === mine) {
            mine[0] = e.value;
            this.soften(30);
          }
        },
      );
      if (entry.ready) {
        mine[0] = entry.value;
        return mine;
      }
      // (not yet: the plain top, in the part's colour and finish)
      const m = was as THREE.MeshStandardMaterial;
      const rgb = MATERIAL_RGB[id] ?? [0.3, 0.27, 0.24];
      const pbr = MATERIAL_PBR[id] ?? [0.9, 0, 0];
      // (a part coloured by a texture, a node or vertex colours has a base colour that is not what it shows: the material's own)
      const m2 = m as THREE.MeshStandardMaterial & { colorNode?: unknown };
      const painted = !!m2.map || !!m2.colorNode || !!m2.vertexColors;
      if (m.color && !painted) this.color.value.copy(m.color);
      else this.color.value.setRGB(rgb[0], rgb[1], rgb[2]);
      this.rough.value = typeof m.roughness === 'number' ? m.roughness : Math.min(1, pbr[0]);
      this.metal.value = typeof m.metalness === 'number' ? m.metalness : Math.max(0, pbr[1]);
      return mine;
    } else {
      const rgb = MATERIAL_RGB[id] ?? [0.3, 0.27, 0.24];
      const pbr = MATERIAL_PBR[id] ?? [0.9, 0, 0];
      this.color.value.setRGB(rgb[0], rgb[1], rgb[2]);
      this.rough.value = Math.min(1, pbr[0]);
      this.metal.value = Math.max(0, pbr[1]);
      top = Math.abs(pbr[2] - GLOW_GRAIN) < 0.15 ? this.grain : this.plain;
    }
    mine[0] = top;
    return mine;
  }

  /** A new map: what was made for the old one goes (a clone still compiling is disposed when its job ends). */
  reset(): void {
    this.current = null;
    this.drawn.reset();
  }
}

/** A lumpy, faceted block, its faces sorted: those facing up first (group 0), the rest (group 1). */
function shape(): THREE.BufferGeometry {
  const ico = new THREE.IcosahedronGeometry(1.05, 1);
  const p = ico.getAttribute('position') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const k = 0.78 + 0.32 * Math.abs(Math.sin(v.x * 4.1 + v.y * 2.3) * Math.cos(v.z * 3.7 - v.y * 1.9));
    v.multiplyScalar(k);
    // (a slab cut out of the ground: wider than high, its top flat (the ground's face), its bottom broken off flatter)
    v.x *= 1.22;
    v.z *= 1.22;
    v.y *= 0.72;
    if (v.y > 0.26) v.y = 0.26 + (v.y - 0.26) * 0.08;
    if (v.y < -0.4) v.y = -0.4 + (v.y + 0.4) * 0.35;
    p.setXYZ(i, v.x, v.y, v.z);
  }
  const g = ico.toNonIndexed();
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const faces = pos.count / 3;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const up: number[] = [];
  const rest: number[] = [];
  for (let f = 0; f < faces; f++) {
    a.fromBufferAttribute(pos, f * 3);
    b.fromBufferAttribute(pos, f * 3 + 1);
    c.fromBufferAttribute(pos, f * 3 + 2);
    const n = b.sub(a).cross(c.sub(a)).normalize();
    (n.y > 0.55 ? up : rest).push(f);
  }
  const order = [...up, ...rest];
  const np = new Float32Array(faces * 9);
  const nu = new Float32Array(faces * 6);
  order.forEach((f, i) => {
    for (let k = 0; k < 3; k++) {
      np.set([pos.getX(f * 3 + k), pos.getY(f * 3 + k), pos.getZ(f * 3 + k)], (i * 3 + k) * 3);
      // (its top's texture laid flat, from above, as the ground's is)
      nu.set([pos.getX(f * 3 + k) * 0.25 + 0.5, pos.getZ(f * 3 + k) * 0.25 + 0.5], (i * 3 + k) * 2);
    }
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(np, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(nu, 2));
  // (white: a drawn part's material that takes its vertices' colours keeps its own)
  out.setAttribute('color', new THREE.BufferAttribute(new Float32Array(faces * 9).fill(1), 3));
  out.computeVertexNormals();
  out.addGroup(0, up.length * 3, 0);
  out.addGroup(up.length * 3, rest.length * 3, 1);
  return out;
}
