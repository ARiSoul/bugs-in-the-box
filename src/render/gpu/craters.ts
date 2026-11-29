import * as THREE from 'three/webgpu';
import { Fn, If, Loop, abs, bool, clamp, float, frontFacing, length, materialColor, materialRoughness, max, mix, mx_noise_float, normalWorld, positionWorld, select, smoothstep, uniform, vec3, textureLoad, ivec2, int } from 'three/tsl';

/** Make `key` of `material` always hold `make` of what is set to it (now and later). */
function wrap(material: THREE.Material, key: 'colorNode' | 'roughnessNode', make: (inner: THREE.Node | null) => THREE.Node): void {
  const m = material as unknown as Record<string, THREE.Node | null>;
  let wrapped = make(m[key] ?? null);
  Object.defineProperty(material, key, {
    configurable: true,
    enumerable: true,
    get: () => wrapped,
    set: (v: THREE.Node | null) => {
      wrapped = make(v);
    },
  });
}

import { CRATER_MAX, CRATER_MIN, CRATER_ROUGH, CRATER_WEIGHTS, craterShape } from '../../terrain/crater';

/**
 * What a map is made of inside, broken open (the scenario sets `core` and `line`): grainy, with coarse chips of
 * lighter and darker stuff, and thin layers along the level on steep walls (as a board, a tile or a moulding is made).
 */
export function brokenInside(core: THREE.Node<'vec3'>, line: THREE.Node<'vec3'>, p: THREE.Node<'vec3'> = positionWorld, n: THREE.Node<'vec3'> = normalWorld): THREE.Node<'vec3'> {
  const band = p.y.mul(2.2).add(mx_noise_float(p.mul(0.45)).mul(1.4)).fract();
  const thin = smoothstep(0.55, 0.62, band).mul(smoothstep(0.9, 0.83, band)).mul(smoothstep(0, 0.3, mx_noise_float(p.mul(0.9).add(5.3))));
  const steep = smoothstep(0.75, 0.45, abs(n.y));
  const grit = float(0.9).add(mx_noise_float(p.mul(1.6)).mul(0.22)).add(mx_noise_float(p.mul(5.1)).mul(0.1));
  // (chips: coarse flecks, some lighter, some darker)
  const chip = mx_noise_float(p.mul(3.3).add(11.7));
  const fleck = smoothstep(0.35, 0.5, chip).mul(0.3).sub(smoothstep(-0.35, -0.5, chip).mul(0.3));
  return mix(core.mul(grit.add(fleck)), line, steep.mul(thin).mul(0.6)) as unknown as THREE.Node<'vec3'>;
}

/** The grey of ash on what is drawn (linear). */
const ASH_GREY = vec3(0.058, 0.055, 0.051);

/** Most craters a match keeps (explosions and the spheres along a tunnel). */
const MAX_CRATERS = 256;
/** How far the meshed wall of a crater may lie inside and outside its sphere. */
const WALL_IN = 0.9;
const WALL_OUT = 0.12;

/**
 * The spheres gameplay carved out of the terrain (render only, from the match's explosion and dig events).
 * The smooth render-only parts laid over the terrain are cut by the same spheres, so a crater goes through
 * them exactly where the terrain under them was carved, with the same round shape (and in their shadows).
 */
export class Craters {
  /**
   * The craters, a column each: row 0 its middle and radius, rows 1-3 its shape weights, four and four (all 0: a
   * sphere). A texture, not uniform arrays: three sends a uniform array again for every object that reads it, every
   * frame (64 objects × 4 KB × 4 arrays); a texture goes up only when a crater is added.
   */
  private readonly data = new Float32Array(MAX_CRATERS * 4 * 4);
  private readonly table = new THREE.DataTexture(this.data, MAX_CRATERS, 4, THREE.RGBAFormat, THREE.FloatType);
  /** Row `row` of crater `i` (0: middle and radius; 1-3: shape weights). */
  private at(i: THREE.Node<'int'>, row: number): THREE.Node<'vec4'> {
    return textureLoad(this.table, ivec2(i, int(row))) as unknown as THREE.Node<'vec4'>;
  }
  private put(i: number, row: number, x: number, y: number, z: number, w: number): void {
    const o = (row * MAX_CRATERS + i) * 4;
    this.data[o] = x;
    this.data[o + 1] = y;
    this.data[o + 2] = z;
    this.data[o + 3] = w;
  }
  private readonly w = new Float64Array(CRATER_WEIGHTS);
  private readonly count = uniform(0, 'int');
  /** What the map is made of inside (the scenario sets it): the broken stuff, and its thin layers (linear). */
  readonly insideCore = uniform(new THREE.Color(0.17, 0.15, 0.125));
  readonly insideLine = uniform(new THREE.Color(0.3, 0.28, 0.25));
  private n = 0;

  /** `position`: where a fragment is tested (the world; a turning part passes its own frame). */
  constructor(private readonly position: THREE.Node<'vec3'> = positionWorld as unknown as THREE.Node<'vec3'>) {
    this.table.magFilter = THREE.NearestFilter;
    this.table.minFilter = THREE.NearestFilter;
    this.table.generateMipmaps = false;
    for (let i = 0; i < MAX_CRATERS; i++) this.put(i, 0, 0, -1000, 0, 0);
    this.table.needsUpdate = true;
  }

  /** A crater of `radius` at (x, y, z), as `Terrain.carve` makes it (`rough`: a blast's uneven one). */
  add(x: number, y: number, z: number, radius: number, rough = false): void {
    if (this.n >= MAX_CRATERS) return;
    const w = this.w;
    if (rough) craterShape(x, y, z, w);
    else w.fill(0);
    this.put(this.n, 1, w[0], w[1], w[2], w[3]);
    this.put(this.n, 2, w[4], w[5], w[6], w[7]);
    this.put(this.n, 3, w[8], w[9], w[10], w[11]);
    this.put(this.n++, 0, x, y, z, radius);
    this.table.needsUpdate = true;
    this.count.value = this.n;
  }

  /** How far crater `i`'s wall is from `p` (negative: inside it), as `craterReach` shapes it. */
  private gap(i: THREE.Node<'int'>): THREE.Node<'float'> {
    const c = this.at(i, 0);
    const a = this.at(i, 1);
    const b = this.at(i, 2);
    const e = this.at(i, 3);
    const v = this.position.sub(c.xyz);
    const d = length(v).toVar();
    const u = v.div(d.max(1e-6));
    const x = u.x;
    const y = u.y;
    const z = u.z;
    const xx = x.mul(x);
    const yy = y.mul(y);
    const zz = z.mul(z);
    const s = a.x.mul(x).mul(y)
      .add(a.y.mul(y).mul(z))
      .add(a.z.mul(z).mul(x))
      .add(a.w.mul(xx.sub(zz)))
      .add(b.x.mul(yy.sub(xx.add(zz).mul(0.5))))
      .add(b.y.mul(2.6).mul(x).mul(y).mul(z))
      .add(b.z.mul(x).mul(xx.sub(zz.mul(3))).mul(0.5))
      .add(b.w.mul(z).mul(xx.mul(3).sub(zz)).mul(0.5))
      .add(
        e.x.mul(float(1).sub(abs(xx.sub(zz)).mul(2)))
          .add(e.y.mul(float(1).sub(abs(x.mul(z).mul(2)).mul(2))))
          .add(e.z.mul(0.6).mul(float(1).sub(abs(x.mul(xx.sub(zz.mul(3)))).mul(2))))
          .add(e.w.mul(0.6).mul(float(1).sub(abs(z.mul(xx.mul(3).sub(zz))).mul(2))))
          .mul(0.6)
          .mul(float(1).add(a.w.mul(x).add(b.w.mul(z)).mul(0.85))),
      );
    return d.sub(c.w.mul(clamp(float(1).add(s.mul(CRATER_ROUGH)), CRATER_MIN, CRATER_MAX))) as unknown as THREE.Node<'float'>;
  }

  /** A tunnel from (x1, y1, z1) to (x2, y2, z2): spheres along it, as the dig carves them. */
  addTunnel(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, radius: number): void {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dz = z2 - z1;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const steps = Math.max(1, Math.ceil(len / (radius * 0.7)));
    for (let i = 0; i <= steps; i++) this.add(x1 + (dx * i) / steps, y1 + (dy * i) / steps, z1 + (dz * i) / steps, radius);
  }

  /** A new map: no craters. */
  clear(): void {
    this.data.fill(0);
    for (let i = 0; i < MAX_CRATERS; i++) this.put(i, 0, 0, -1000, 0, 0);
    this.table.needsUpdate = true;
    this.n = 0;
    this.count.value = 0;
  }

  /** The test every cut material shares (one node: materials that differ only in their numbers share a shader). */
  private mask: THREE.Node<'bool'> | null = null;

  /** How much ash lies here (0..1): thick at a crater's rim, thinning out to about a radius past it, in streaks. */
  private ashNode: THREE.Node<'float'> | null = null;
  private ash(): THREE.Node<'float'> {
    this.ashNode ??= Fn(() => {
      const most = float(0).toVar();
      Loop(this.count, ({ i }) => {
        const c = this.at(i as unknown as THREE.Node<'int'>, 0);
        const k = this.gap(i as unknown as THREE.Node<'int'>).div(c.w.max(0.01));
        // (only a blast leaves ash: a tunnel's spheres are plain, and its shape weights all 0)
        const e = this.at(i as unknown as THREE.Node<'int'>, 3);
        const blast = smoothstep(0, 0.001, abs(e.x).add(abs(e.y)).add(abs(e.z)).add(abs(e.w)));
        const v = this.position.sub(c.xyz);
        // (streaks out from its middle)
        // (a few sharp rays out from its middle, of uneven length; thick and whole at the rim)
        const dir = vec3(v.x.div(length(v).max(0.01)), 0, v.z.div(length(v).max(0.01)));
        const ray = smoothstep(0.05, 0.35, mx_noise_float(dir.mul(7).add(c.xyz.mul(0.37))));
        const reach = float(0.55).add(ray.mul(0.75));
        const fall = smoothstep(reach, 0.05, k);
        most.assign(max(most, fall.mul(fall).mul(float(0.4).add(ray.mul(0.3))).add(smoothstep(0.3, 0.02, k).mul(0.35)).min(0.9).mul(blast)));
      });
      return most;
    })() as unknown as THREE.Node<'float'>;
    return this.ashNode;
  }

  /** True on the wall of a crater (a fragment about as far from its middle as its radius). */
  onWall(): THREE.Node<'bool'> {
    return Fn(() => {
      const on = bool(false).toVar();
      Loop(this.count, ({ i }) => {
        const d = this.gap(i as unknown as THREE.Node<'int'>).toVar();
        If(d.greaterThan(-WALL_IN).and(d.lessThan(WALL_OUT)), () => {
          on.assign(true);
        });
      });
      return on;
    })() as unknown as THREE.Node<'bool'>;
  }

  /** Make `material` drop its fragments inside the craters (in colour and in the shadow pass). */
  cut<M extends THREE.NodeMaterial>(material: M): M {
    const count = this.count;
    this.mask ??= Fn(() => {
      const keep = bool(true).toVar();
      // (a chipped edge, not a smooth cut: in and out of the terrain's wall by up to about a cell, in small bites)
      const jag = mx_noise_float(this.position.mul(1.3)).mul(0.55).add(mx_noise_float(this.position.mul(3.7)).mul(0.3)).toVar();
      Loop(count, ({ i }) => {
        const gap = this.gap(i as unknown as THREE.Node<'int'>);
        If(gap.add(jag).lessThan(0), () => {
          keep.assign(false);
        });
        // (near a crater, the underside of a part seen from inside it through the hole is not drawn: what is under it shows)
        const r = this.at(i as unknown as THREE.Node<'int'>, 0).w;
        If(frontFacing.not().and(normalWorld.y.lessThan(-0.5)).and(gap.lessThan(r.mul(0.8))), () => {
          keep.assign(false);
        });
      });
      return keep;
    })() as unknown as THREE.Node<'bool'>;
    material.maskNode = this.mask;
    // (through a hole, the far side of the part shows from inside; its shadow stays as it was)
    if (material.side === THREE.FrontSide && !material.transparent) {
      material.side = THREE.DoubleSide;
      material.shadowSide ??= THREE.BackSide;
    }
    if (material.side === THREE.DoubleSide && !material.transparent) {
      // (and that inside is what it is broken open to: dull and grainy, not its outside's gloss)
      // (in the shell's shade: a little darker than the terrain's broken wall)
      const grit = brokenInside(this.insideCore as unknown as THREE.Node<'vec3'>, this.insideLine as unknown as THREE.Node<'vec3'>).mul(0.85);
      const ash = ASH_GREY.mul(float(0.8).add(mx_noise_float(positionWorld.mul(1.7)).mul(0.4)));
      // (its colour and roughness are wrapped whenever they are set, also after this call: ash on its outside near a crater,
      // the broken inside dull)
      wrap(material, 'colorNode', (outside) => select(frontFacing, mix((outside ?? materialColor) as unknown as THREE.Node<'vec3'>, ash, this.ash()), grit) as unknown as THREE.Node);
      wrap(material, 'roughnessNode', (outside) => select(frontFacing, (outside ?? materialRoughness) as unknown as THREE.Node<'float'>, float(0.95)) as unknown as THREE.Node);
    }
    return material;
  }
}
