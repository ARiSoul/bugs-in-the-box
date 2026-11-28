import * as THREE from 'three/webgpu';
import { atan, cameraPosition, float, normalView, positionView, positionWorld, pow, screenUV, sin, smoothstep, uniform, uv, vec3 } from 'three/tsl';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { COMB_DROP, type MatchEvent } from '../../game/match';
import type { BowContext } from './bowScene';
import { BroodCamera, type Cut } from './broodCamera';
import type { StageFx } from './gpuStage';

const AMBER = new THREE.Color(0xffb21e);
const HONEY = new THREE.Color(0xc0620a);

/** The comb: cells out from its middle (rings), each cell's radius, how tall a cell is. */
const RINGS = 2;
const CELL = 1.05;
const DEEP = 1.5;
/** Drops of honey thrown out when it breaks; motes of gold that rise round the bee as it calls it. */
const DROPS = 70;
const MOTES = 90;
/** Of the drops, these first go up steep, in a crown round where it breaks. */
const CROWN = 14;
/** Puffs of steam over caramel. */
const STEAM = 22;
/** Of the drops, these first drip from it as it falls. */
const DRIPS = 18;
/** Streaks of speed over a falling comb. */
const STREAKS = 14;
/** The scene: seconds of the call (as the match plays it); after the hit, when the picture ends. */
const READY = 2.5;
const AFTER = 2.6;
/** Gravity for what flies off (units/s²). */
const FALL = 25;

const SHOTS: Cut[] = [
  // it hovers and its wings beat: low, close, from before it
  { t0: 0, t1: 1.1, a: [38, 6, 6.6, 0.55, 40], b: [26, 3, 5.6, 0.7, 38] },
  // it looks up, where the comb will come from: from behind and below, up past it
  { t0: 1.1, t1: 99, a: [160, 4, 11, 2.4, 58], b: [172, 8, 14, 3.4, 62] },
];

const ss = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const rnd = (i: number): number => {
  const s = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};

/** A piece in the air: where, how fast, how it turns; it lies still once it is down. */
interface Flier {
  p: THREE.Vector3;
  v: THREE.Vector3;
  spin: THREE.Vector3;
  rot: THREE.Euler;
  down: boolean;
}

/**
 * Honey Fall's scene (render only): the bee hovers and calls a comb; the player marks a spot from above (a ring of amber,
 * a beam where it will fall); the comb falls there with its shadow growing under it, breaks into its cells, throws honey
 * round and leaves its puddle (drawn by ItemViews). Also the puff of fire on honey that hardens it. It reads the match
 * and never changes it.
 */
export class HoneyScene {
  /** Online, the other player's turn: where they mark is not shown here. */
  hideMark = false;
  readonly camera = new BroodCamera(SHOTS);
  timeScale = 1;
  /** Seconds into the call, by its own clock (-1: it does not play). */
  sceneTime = -1;
  /** Which way the player moves the view over the ground while marking (-1, 0, 1). */
  pan = 0;

  private readonly root = new THREE.Group();
  private readonly lights = new THREE.Group();
  /** What stays out of the scene: the caramel's puff. */
  private readonly loose = new THREE.Group();
  private readonly time = uniform(0);
  private readonly ring: THREE.Mesh;
  private readonly ringLevel = uniform(0);
  private readonly ringAt = uniform(new THREE.Vector3());
  private readonly ringX = uniform(new THREE.Vector3(1, 0, 0));
  private readonly ringZ = uniform(new THREE.Vector3(0, 0, 1));
  private readonly ringSize = uniform(6);
  private readonly ringHoney = uniform(1);
  /** The comb's shadow, on the drawn ground under the mark; the honey's splash, on whatever the view shows there. */
  private readonly shadow: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  private readonly decal: THREE.Mesh;
  private readonly decalAt = uniform(new THREE.Vector3());
  /** How high over the mark what is drawn there lies (a key over the body of a keyboard). */
  private top = 0;
  private readonly splashSize = uniform(1);
  private readonly shadowLevel = uniform(0);
  private readonly splashLevel = uniform(0);
  private readonly burst: THREE.Mesh;
  private readonly burstLevel = uniform(0);
  private steamT = 0;
  private readonly puffShape = new THREE.PlaneGeometry(1, 1);
  private readonly pulses: { mesh: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>; t0: number; to: number; fast?: boolean }[] = [];
  /** Glazes over caramel: where, how wide (a blast there takes it off), and since when. */
  private readonly glazes: { mesh: THREE.Mesh; at: THREE.Vector3; radius: number; t0: number; level: { value: number } }[] = [];

  /** Clear amber over caramel, rounded at its edge, a little over it: it shines, and a bug set in it shows through. */
  private glaze(e: Extract<MatchEvent, { type: 'caramel' }>): void {
    const R = Math.max(e.radius * 1.08, e.honey * 0.95);
    // (a low dome from the caramel's foot to a little over its top: the honey's own outline, as its puddle was drawn)
    const g = new THREE.SphereGeometry(1, 64, 12, 0, Math.PI * 2, 0, Math.PI / 2);
    const pos = g.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const y = pos.getY(i);
      const an = Math.atan2(z, x);
      const lobe = 1 + 0.16 * Math.sin(an * 5 + e.web) + 0.09 * Math.sin(an * 9 + 2);
      // (flat on top, rounded at its edge; thinner out where the honey was thin)
      pos.setXYZ(i, x * lobe, Math.min(1, y * 2.2) * (0.55 + 0.45 * Math.min(1, (1 - Math.hypot(x, z)) * 4)), z * lobe);
    }
    g.scale(R, e.half * 2 + 0.06, R);
    g.translate(0, -e.half, 0);
    g.computeVertexNormals();
    const level = uniform(0);
    const m = new THREE.MeshPhysicalNodeMaterial({ color: 0xb4560a, roughness: 0.03, metalness: 0, transparent: true, depthWrite: false, clearcoat: 1, clearcoatRoughness: 0.02 });
    const facing = normalView.dot(positionView.normalize().negate()).abs();
    // (thin where it is seen straight through: clear; at its edges, where light goes through more of it: deep and glowing)
    const rim = pow(float(1).sub(facing), float(2));
    m.opacityNode = rim.mul(0.4).add(0.3).mul(level);
    m.emissiveNode = vec3(0.85, 0.38, 0.03).mul(rim.mul(0.9).add(0.08)).mul(level);
    const mesh = new THREE.Mesh(g, m);
    mesh.position.set(e.x, e.y + 0.05, e.z);
    mesh.quaternion.setFromUnitVectors(this.e.set(0, 1, 0), this.a.set(e.nx, e.ny, e.nz));
    mesh.renderOrder = 8;
    mesh.frustumCulled = false;
    this.loose.add(mesh);
    this.glazes.push({ mesh, at: new THREE.Vector3(e.x, e.y, e.z), radius: R, t0: this.steamT, level });
    // (each one set in it: the bug itself takes a dark amber, see BugView.amber)
  }

  /** A blast at a place: a glaze it reaches is gone (the caramel under it shows its crater). */
  blast(x: number, y: number, z: number, r: number): void {
    for (let i = this.glazes.length - 1; i >= 0; i--) {
      const g = this.glazes[i];
      if (g.at.distanceTo(this.a.set(x, y, z)) > g.radius + r * 0.5 || this.steamT - g.t0 < 0.2) continue;
      g.mesh.geometry.dispose();
      (g.mesh.material as THREE.Material).dispose();
      g.mesh.removeFromParent();
      this.glazes.splice(i, 1);
    }
  }
  /** The flash's tint as it was before the scene took it (restored at its end). */
  private tint = -1;
  private readonly tintWas = new THREE.Vector3();
  private readonly beam: THREE.Mesh;
  private readonly beamLevel = uniform(0);
  private readonly comb = new THREE.Group();
  private readonly wax: THREE.InstancedMesh;
  private readonly fill: THREE.InstancedMesh;
  private readonly cells: THREE.Vector3[] = [];
  private readonly drops: THREE.InstancedMesh;
  private readonly streaks: THREE.InstancedMesh;
  private readonly motes: THREE.InstancedMesh;
  private readonly moteLevel = uniform(0);
  /** The sweep of light over the falling comb (0..1). */
  private readonly sweepLevel = uniform(0);
  private readonly fliers: Flier[] = [];
  private readonly flung: Flier[] = [];
  private readonly puffs: { mesh: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.MeshBasicNodeMaterial>; p: Float32Array; v: Float32Array; t0: number; level: { value: number }; peak: number; size: number; n: number }[] = [];

  /** At contact: a crisp bright ring that runs out over the ground, and a soft disc of light under it, wider than the pile. */
  private shock(x: number, y: number, z: number): void {
    for (const [inner, color, to] of [[0.9, 0xffd27a, 10]] as const) {
      const m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
      const ring = new THREE.Mesh(new THREE.RingGeometry(inner, 1, 64), m);
      ring.position.set(x, y, z);
      ring.rotation.x = -Math.PI / 2;
      ring.renderOrder = 7;
      this.loose.add(ring);
      this.pulses.push({ mesh: ring, t0: this.steamT, to, fast: true });
    }
  }

  /** Puffs of dust thrown out low from a ring round a place. */
  private ringPuff(x: number, y: number, z: number, from: number, n: number, color: number, peak: number, size: number): void {
    this.puff(x, y, z, from, n, color, peak, 0.6, size);
    const p = this.puffs[this.puffs.length - 1];
    for (let i = 0; i < n; i++) {
      const an = (i / n) * Math.PI * 2;
      p.p.set([x + Math.cos(an) * from, y, z + Math.sin(an) * from], i * 3);
      const k = 5 + 3 * Math.random();
      p.v.set([Math.cos(an) * k, 0.8 + Math.random(), Math.sin(an) * k], i * 3);
    }
  }

  /** Soft puffs over a place (`spread` round it): `n` of them, of a colour, how dense, how fast they rise, how big; `light`: added light (steam). */
  private puff(x: number, y: number, z: number, spread: number, n: number, color: number, peak: number, rise: number, size: number, light = false): void {
    const p = new Float32Array(n * 3);
    const v = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const an = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * spread;
      p.set([x + Math.cos(an) * r, y + Math.random() * 0.4, z + Math.sin(an) * r], i * 3);
      const out = light ? 0.4 : 2.5;
      v.set([Math.cos(an) * out * Math.random(), rise * (0.6 + 0.8 * Math.random()), Math.sin(an) * out * Math.random()], i * 3);
    }
    const level = uniform(peak);
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    const c = new THREE.Color(color);
    const r = uv().sub(0.5).length().mul(2);
    const soft = smoothstep(1, 0.05, r);
    if (light) {
      m.blending = THREE.AdditiveBlending;
      m.colorNode = vec3(c.r, c.g, c.b).mul(soft.mul(soft)).mul(level);
    } else {
      m.colorNode = vec3(c.r, c.g, c.b);
      m.opacityNode = soft.mul(level);
    }
    m.fog = false;
    const mesh = new THREE.InstancedMesh(this.puffShape, m, n);
    mesh.frustumCulled = false;
    mesh.renderOrder = 6;
    this.loose.add(mesh);
    this.puffs.push({ mesh, p, v, t0: this.steamT, level, peak, size, n });
  }

  private frames = 0;
  private clock = 0;
  private shooter = -1;
  private started = false;
  private shotT = -1;
  private hitT = -1;
  private high = 20;
  /** Where the comb lands (the wind carries it from over the mark), and whether it falls out of the world. */
  private readonly land = new THREE.Vector3();
  private lost = false;
  private jolted = false;
  private landLost = false;
  private readonly base = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly fwd = new THREE.Vector3(0, 0, 1);
  private readonly mark = new THREE.Vector3();
  private readonly markUp = new THREE.Vector3(0, 1, 0);
  private readonly subject = new THREE.Vector3();
  private readonly a = new THREE.Vector3();
  private readonly e = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  private readonly tilt = new THREE.Euler();
  private readonly cam = new THREE.Quaternion();
  private readonly at = new THREE.Vector3();
  private spin = 0;

  /** `light`: the light special attacks share. */
  constructor(
    scene: THREE.Scene,
    private readonly fx: StageFx,
    private readonly light: THREE.PointLight,
  ) {
    scene.add(this.root);
    scene.add(this.loose);
    fx.scene.add(this.lights);

    // ---- the comb: cells of wax, honey in them
    for (let q = -RINGS; q <= RINGS; q++)
      for (let r = Math.max(-RINGS, -q - RINGS); r <= Math.min(RINGS, -q + RINGS); r++) this.cells.push(new THREE.Vector3(Math.sqrt(3) * CELL * (q + r / 2), 0, 1.5 * CELL * r));
    const n = this.cells.length;
    // (each cell a wall of wax, six flat sides, open at the top; the honey in it a little below its rim)
    const cellG = cellGeometry(CELL, DEEP);
    const wax = new THREE.MeshPhysicalNodeMaterial({ vertexColors: true, roughness: 0.32, metalness: 0, flatShading: true, side: THREE.DoubleSide, clearcoat: 0.45, clearcoatRoughness: 0.2, sheen: 0.4, sheenColor: new THREE.Color(0xffd27a), sheenRoughness: 0.4 });
    {
      // (light comes through thin wax at its edges: warm)
      const facing = normalView.dot(positionView.normalize().negate()).abs();
      // (and, as it falls, a band of light that sweeps across it)
      const sweep = smoothstep(0.86, 0.97, sin(positionWorld.x.add(positionWorld.z).mul(0.35).sub(this.time.mul(9))).mul(0.5).add(0.5)).mul(this.sweepLevel);
      wax.emissiveNode = vec3(0.6, 0.3, 0.03).mul(pow(float(1).sub(facing), float(2.5)).mul(0.9).add(0.05)).add(vec3(0.55, 0.36, 0.08).mul(sweep.mul(0.35)));
    }
    this.wax = new THREE.InstancedMesh(cellG, wax, n);
    const capG = new THREE.CylinderGeometry(CELL * 0.8, CELL * 0.8, DEEP * 0.8, 6, 1).translate(0, -DEEP * 0.12, 0);
    this.fill = new THREE.InstancedMesh(capG, honeyMaterial(), n);
    for (const o of [this.wax, this.fill]) {
      o.castShadow = true;
      o.frustumCulled = false;
      this.comb.add(o);
    }
    for (let i = 0; i < n; i++) this.fliers.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), spin: new THREE.Vector3(), rot: new THREE.Euler(), down: false });
    this.root.add(this.comb);

    // ---- its shadow on the ground as it comes, and the honey's splash as it breaks: on whatever the view shows there
    {
      const away = positionWorld.sub(cameraPosition);
      const behind = cameraPosition.add(away.mul(this.fx.depthAt(screenUV).div(positionView.z.negate())));
      const d = behind.sub(this.decalAt).length();
      const k = d.div(this.splashSize);
      const splash = smoothstep(0.1, 0.0, k.sub(0.94).abs()).mul(this.splashLevel);
      this.decal = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), this.glow(vec3(1, 0.55, 0.1).mul(splash).mul(1.8), true));
      (this.decal.material as THREE.MeshBasicNodeMaterial).side = THREE.BackSide;
      this.keep(this.decal);
    }
    {
      // (soft at its edge)
      const r = uv().sub(0.5).length().mul(2);
      const m = new THREE.MeshBasicNodeMaterial({ color: 0x000000, transparent: true, depthWrite: false, depthTest: false });
      m.opacityNode = smoothstep(1, 0.45, r).mul(this.shadowLevel);
      m.fog = false;
      this.shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 40), m as unknown as THREE.MeshBasicMaterial);
      this.shadow.renderOrder = 4;
      this.root.add(this.shadow);
    }
    // ---- a burst of light where it breaks
    {
      const r = uv().sub(0.5).length().mul(2);
      const core = pow(smoothstep(1, 0, r), float(2.2));
      this.burst = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.glow(vec3(1, 0.55, 0.12).mul(core).mul(this.burstLevel)));
      this.keep(this.burst);
    }

    // ---- drops of honey
    this.drops = new THREE.InstancedMesh(teardrop(), honeyMaterial(), DROPS);
    this.drops.frustumCulled = false;
    this.root.add(this.drops);
    for (let i = 0; i < DROPS; i++) this.flung.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), spin: new THREE.Vector3(), rot: new THREE.Euler(), down: false });

    // ---- streaks of speed over a falling comb: thin, bright at their foot, gone at their top
    {
      const k = uv().y;
      const fade = smoothstep(1, 0, k).mul(smoothstep(0, 0.15, k));
      this.streaks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.035, 0.035, 1, 4, 1, true).translate(0, 0.5, 0), this.glow(vec3(1, 0.85, 0.6).mul(fade).mul(0.7)), STREAKS);
      this.keep(this.streaks);
    }

    // ---- motes of gold that rise round the bee as it calls
    {
      const r = uv().sub(0.5).length().mul(2);
      const core = smoothstep(1, 0.1, r);
      this.motes = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), this.glow(vec3(AMBER.r, AMBER.g, AMBER.b).mul(core.mul(core)).mul(this.moteLevel)), MOTES);
      this.keep(this.motes);
    }

    // ---- the ring round the mark: drawn on whatever the view shows there (what lies behind a ball, by its depth)
    {
      const away = positionWorld.sub(cameraPosition);
      const behind = cameraPosition.add(away.mul(this.fx.depthAt(screenUV).div(positionView.z.negate())));
      const off = behind.sub(this.ringAt);
      const side = off.dot(this.ringX);
      const along = off.dot(this.ringZ);
      const r = off.length().div(this.ringSize);
      // (six sides: a comb's cell)
      const an = atan(side, along);
      const hex = sin(an.mul(3)).abs().mul(0.06).add(0.94);
      const line = smoothstep(0.04, 0.015, r.mul(hex).sub(0.98).abs());
      const dash = smoothstep(0.25, 0.4, sin(an.mul(18).add(this.time.mul(1.5))).mul(0.5).add(0.5));
      const honeyLine = smoothstep(0.03, 0.01, r.sub(this.ringHoney).abs()).mul(dash).mul(0.6);
      const core = smoothstep(0.06, 0.02, r.sub(0.08).abs());
      const fill = smoothstep(1, 0.96, r).mul(0.05);
      const beat = sin(this.time.mul(5)).mul(0.15).add(0.85);
      this.ring = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), this.glow(vec3(AMBER.r, AMBER.g, AMBER.b).mul(line.add(honeyLine).add(core).add(fill)).mul(beat).mul(this.ringLevel), true));
      (this.ring.material as THREE.MeshBasicNodeMaterial).side = THREE.BackSide;
      this.keep(this.ring);
    }
    // ---- a beam up from the mark: where it will come down
    {
      const k = uv().y;
      const fade = smoothstep(0, 0.08, k).mul(smoothstep(1, 0.2, k));
      const across = smoothstep(0.5, 0.0, uv().x.sub(0.5).abs());
      this.beam = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 1, 10, 1, true).translate(0, 0.5, 0), this.glow(vec3(AMBER.r, AMBER.g, AMBER.b).mul(fade).mul(across.mul(0.4).add(0.3)).mul(this.beamLevel)));
      this.keep(this.beam);
    }
  }

  /** Seconds since it broke (-1: not yet). */
  get hitFor(): number {
    return this.hitT;
  }

  /** The bugs' names may show. */
  get names(): boolean {
    return this.hitT > 0.6;
  }

  clear(): void {
    if (this.shooter >= 0) this.end();
    this.hideAll();
    this.camera.stop();
    for (const p of this.puffs) {
      p.mesh.material.dispose();
      p.mesh.removeFromParent();
    }
    for (const g of this.glazes) {
      g.mesh.geometry.dispose();
      (g.mesh.material as THREE.Material).dispose();
      g.mesh.removeFromParent();
    }
    this.glazes.length = 0;
    this.puffs.length = 0;
  }

  /** The comb is let go over the mark. */
  onComb(e: Extract<MatchEvent, { type: 'comb' }>): void {
    if (this.shooter < 0) return;
    this.shotT = 0;
    this.top = -1;
    this.jolted = false;
    this.high = e.high;
    this.mark.set(e.x, e.y, e.z);
    this.markUp.set(e.nx, e.ny, e.nz);
    this.land.set(e.lx, e.ly, e.lz);
    this.lost = e.lost;
    this.subject.copy(this.mark);
    this.camera.kick(0.15);
    for (let i = 0; i < this.cells.length; i++) {
      const f = this.fliers[i];
      f.p.copy(this.cells[i]);
      f.rot.set(0, 0, 0);
      f.down = false;
    }
  }

  /** It landed and broke. */
  onHit(e: Extract<MatchEvent, { type: 'combHit' }>): void {
    if (this.shotT < 0) return;
    this.hitT = 0;
    this.mark.set(e.x, e.y, e.z);
    // (out of the world: nothing breaks in sight)
    if (this.lost) return;
    this.camera.kick(1);
    this.shock(e.x, e.y + Math.max(0, this.top) + 0.15, e.z);
    // (dust thrown out all round, low: a ring of it)
    this.ringPuff(e.x, e.y + Math.max(0, this.top) + 0.5, e.z, 6, 22, 0x8a7556, 0.7, 1.2);
    // (it breaks into chunks of a few cells, a slice of it each, the middle one apart; each chunk flies as one, out)
    const spin = this.spin;
    for (let i = 0; i < this.cells.length; i++) {
      const f = this.fliers[i];
      const c = this.cells[i];
      const l = c.length();
      const chunk = l < 0.1 ? 0 : 1 + Math.floor(((Math.atan2(c.z, c.x) + Math.PI) / (Math.PI * 2)) * 5) % 5;
      const an = chunk === 0 ? 0 : ((chunk - 0.5) / 5) * Math.PI * 2 - Math.PI;
      this.a.set(Math.cos(an), 0, Math.sin(an)).applyAxisAngle(this.up, spin);
      f.p.copy(c).applyAxisAngle(this.up, spin).add(this.mark);
      f.p.y += DEEP * 0.5;
      const k = chunk === 0 ? 0.4 : 3 + 3 * rnd(chunk + 3);
      f.v.copy(this.a).multiplyScalar(k);
      f.v.y = (chunk === 0 ? 2.5 : 4.5) + 3 * rnd(chunk + 7);
      // (a chunk tips over slowly, all its cells alike)
      f.spin.set((rnd(chunk + 11) - 0.5) * 3, (rnd(chunk + 13) - 0.5) * 2, (rnd(chunk + 17) - 0.5) * 3);
      f.rot.set(0, spin, 0);
      f.down = false;
    }
    // (honey thrown up in a crown round it, and out all round, low)
    for (let i = 0; i < DROPS; i++) {
      const d = this.flung[i];
      const crown = i < CROWN;
      const an = crown ? (i / CROWN) * Math.PI * 2 + rnd(i) * 0.15 : i * 2.39996 + rnd(i) * 0.4;
      const k = crown ? 1.2 + 1.2 * rnd(i + 21) : 3 + 8 * rnd(i + 21);
      const from = crown ? 2.6 : 0;
      d.p.set(this.mark.x + Math.cos(an) * from, this.mark.y + Math.max(0, this.top) + (crown ? DEEP * 1.3 : 0.3), this.mark.z + Math.sin(an) * from);
      d.v.set(Math.cos(an) * k, crown ? 11 + 4 * rnd(i + 31) : 2.5 + 7 * rnd(i + 31), Math.sin(an) * k);
      d.spin.setScalar(crown ? 0.36 + 0.14 * rnd(i + 41) : 0.14 + 0.2 * rnd(i + 41));
      d.down = false;
    }
  }

  /** Where those set in caramel are (for its steam), set by the caller. */
  readonly setAt: THREE.Vector3[] = [];

  /** Fire on honey: it hardens into caramel, in a hiss of steam. */
  onCaramel(e: Extract<MatchEvent, { type: 'caramel' }>): void {
    this.glaze(e);
    // (thin wisps of steam, from its top and from the holes of those set in it)
    this.puff(e.x, e.y + e.half + 0.3, e.z, e.radius * 0.8, STEAM, 0xfff2e0, 0.2, 1.5, 0.55, true);
    for (const p of this.setAt) this.puff(p.x, p.y + 0.6, p.z, 0.4, 6, 0xfff2e0, 0.25, 1.8, 0.45, true);
    // (a ring of heat runs out over it as it hardens)
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.94, 1, 96), new THREE.MeshBasicMaterial({ color: 0xff9a2a, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    ring.position.set(e.x - e.nx * (e.half - 0.3), e.y - e.ny * (e.half - 0.3), e.z - e.nz * (e.half - 0.3));
    ring.material.depthTest = false;
    ring.quaternion.setFromUnitVectors(this.e.set(0, 0, 1), this.a.set(e.nx, e.ny, e.nz));
    ring.renderOrder = 7;
    this.loose.add(ring);
    this.pulses.push({ mesh: ring, t0: this.steamT, to: e.radius });
  }

  // ---------------------------------------------------------------- every frame

  update(x: BowContext): void {
    const { match, view, dt, alpha } = x;
    this.steam(dt, x.camera);
    if (this.frames < 100) {
      this.frames++;
      if (this.frames < 90) {
        // (drawn once out of sight, so their shaders are made before they are needed)
        this.root.position.set(0, -600, 0);
        this.lights.position.set(0, -600, 0);
        for (const o of [...this.root.children, ...this.lights.children]) o.visible = true;
        return;
      }
      if (this.frames === 90) {
        this.root.position.set(0, 0, 0);
        this.lights.position.set(0, 0, 0);
        this.hideAll();
      }
    }
    const u = match.activeUnit;
    const mine = match.currentWeapon.kind === 'comb';
    const special = match.phase === 'special' && mine;
    const stance = match.stance && mine && u.bug.alive;
    if ((special || stance) && this.shooter !== u.id) this.begin(u.id);
    if (this.shooter >= 0 && this.shooter !== u.id) this.end();
    if (this.shooter < 0) return;
    if (!special && !stance && this.shotT < 0) {
      this.end();
      return;
    }
    const total = match.currentWeapon.sceneTicks / 60;
    const t = special ? Math.max(0, (READY * Math.min(total, total - (match.specialTicks - alpha) / 60)) / total) : READY;
    this.sceneTime = special ? t : -1;
    const b = u.bug;
    const r = b.species.radius;
    this.up.set(b.nx, b.ny, b.nz);
    this.fwd.set(b.hx, b.hy, b.hz).addScaledVector(this.up, -(b.hx * b.nx + b.hy * b.ny + b.hz * b.nz)).normalize();
    this.base.copy(view.root.position).addScaledVector(this.up, -r);
    if (!this.started) {
      this.started = true;
      this.camera.start();
    }
    this.clock += dt;
    this.time.value = this.clock;
    if (this.shotT >= 0) this.shotT += dt;
    if (this.hitT >= 0) this.hitT += dt;

    // ---- the mark
    if (stance && match.mark && !this.hideMark) {
      this.mark.set(match.mark.x, match.mark.y, match.mark.z);
      this.markUp.set(match.mark.nx, match.mark.ny, match.mark.nz);
      // (where the wind will carry it: that is what the ring shows)
      const l = match.combLanding(match.mark);
      if (l) this.land.set(l.x, l.y, l.z);
      else this.land.copy(this.mark);
      this.landLost = l === null;
    }
    const marking = stance && match.mark !== null && !this.hideMark;
    const w = match.currentWeapon;
    this.ringLevel.value += ((marking ? 1.1 : this.shotT >= 0 && this.hitT < 0 ? 0.8 : 0) - this.ringLevel.value) * (1 - Math.exp(-dt * 14));
    this.ring.visible = this.ringLevel.value > 0.02;
    if (this.ring.visible) this.layRing(w.coverRadius, w.webRadius, this.shotT >= 0 || !this.landLost ? this.land : this.mark);
    // (the beam: while it marks, over where it lands)
    this.beamLevel.value += ((marking && !this.landLost ? 0.9 : 0) - this.beamLevel.value) * (1 - Math.exp(-dt * 12));
    this.beam.visible = this.beamLevel.value > 0.02 && this.shotT < 0;

    // ---- the comb, on its way down
    const falling = this.shotT >= 0 && this.hitT < 0;
    if (this.shotT >= 0 && this.top < 0) {
      const h = x.ground.rest(this.land.x + this.markUp.x * 4, this.land.y + this.markUp.y * 4, this.land.z + this.markUp.z * 4, -this.markUp.x, -this.markUp.y, -this.markUp.z, 8);
      this.top = h > 0 ? Math.max(0, 4 - h) : 0;
    }
    const f = falling ? Math.min(1, ((match.comb ? match.comb.ticks + alpha : COMB_DROP) / COMB_DROP)) : 1;
    const height = falling ? this.high * (1 - f * f) : 0;
    // (the wind carries it the more the longer it falls)
    this.at.lerpVectors(this.mark, this.land, f * f);
    if (this.lost) this.at.y = this.mark.y;
    if (this.beam.visible) {
      this.beam.position.copy(this.land);
      this.beam.quaternion.identity();
      this.beam.scale.set(1, falling ? Math.max(0.1, height) : Math.min(this.high, 22), 1);
    }
    this.sweepLevel.value = falling ? 1 : 0;
    this.placeComb(falling, height, dt);
    if (falling) this.drip(f, height);
    this.placeStreaks(falling ? f : -1, height);
    if (falling && f > 0.88 && !this.jolted) {
      this.jolted = true;
      this.camera.kick(0.2);
    }
    this.cam.copy(x.camera.quaternion);
    this.placeFliers(dt);

    // ---- what the picture is about: the comb and the spot together as it falls; the spot once it broke
    // (a still view while it falls, wide enough for where it starts and the spot: it falls through the picture)
    if (falling) this.subject.copy(this.mark).lerp(this.land, 0.5).addScaledVector(this.markUp, this.high * 0.45 * (1 - 0.6 * f * f));
    // (once it broke: on where it broke; the view itself eases there)
    else if (this.hitT >= 0) this.subject.copy(this.mark).addScaledVector(this.markUp, 1.2);
    else this.subject.copy(this.mark);

    // ---- the view
    this.camera.update(x.camera, {
      t,
      shotT: this.shotT,
      hitT: this.hitT,
      stance,
      at: view.root.position,
      up: this.up,
      fwd: this.fwd,
      radius: r,
      mark: this.mark,
      markUp: this.markUp,
      subject: this.subject,
      covered: false,
      // (far enough off to see the comb come down onto the spot)
      reach: falling ? this.high * (1 - 0.55 * f * f) : this.hitT >= 0 && this.hitT < 1.3 ? this.high * 0.5 : 0,
      soft: true,
      pan: this.pan,
      dt,
      ground: x.ground,
    });
    x.camera.updateMatrixWorld();
    this.placeMotes(x.camera, r, special ? t : -1);
    // (as it calls: the comb takes shape over it, small and glowing, rising)
    if (special && this.shotT < 0) this.formComb(t, r, dt);

    // ---- the one light: warm round the bee as it calls, a burst where it breaks
    const ease = 1 - Math.exp(-dt * 9);
    let goal = special ? 3 + 5 * ss(0.3, 2, t) : 0;
    this.a.copy(view.root.position).addScaledVector(this.up, r * 3);
    this.light.color.copy(AMBER);
    if (this.hitT >= 0) {
      this.a.copy(this.mark).addScaledVector(this.markUp, 0.8);
      goal = this.lost ? 0 : this.hitT < 0.03 ? 1.8 : 0.8 + 1.5 * Math.exp(-this.hitT * 8);
    } else if (falling) {
      this.a.copy(this.at).addScaledVector(this.markUp, Math.max(0.8, height - 1.2));
      goal = 2.2;
    }
    this.light.position.lerp(this.a, this.hitT >= 0 && this.hitT < 0.05 ? 1 : ease);
    this.light.intensity += (goal - this.light.intensity) * (this.hitT >= 0 && this.hitT < 0.05 ? 1 : ease);

    // ---- the picture
    const dim = special ? 0.35 * ss(0, 0.4, t) * (1 - ss(2.1, 2.5, t)) : 0;
    this.fx.dim.value += (dim - this.fx.dim.value) * (1 - Math.exp(-dt * 10));
    this.fx.vignette.value = Math.max(this.fx.dim.value * 0.8, stance ? 0.2 : falling ? 0.3 : 0);
    if (this.tint < 0) {
      this.tint = 1;
      this.tintWas.copy(this.fx.flashTint.value);
    }
    this.fx.flashTint.value.set(1, 0.55, 0.12);
    this.fx.flash.value = this.hitT >= 0 && !this.lost ? (this.hitT < 0.03 ? 0.35 : 0.35 * Math.exp(-(this.hitT - 0.03) * 10)) : 0;
    this.fx.fade.value = this.hitT >= 0 ? ss(AFTER - 0.25, AFTER - 0.03, this.hitT) : 0;
    this.fx.focusBlur.value = 0;
    this.fx.subject.value += (x.camera.position.distanceTo(this.shotT >= 0 ? this.subject : view.root.position) + 1 - this.fx.subject.value) * (1 - Math.exp(-dt * 10));

    // (a stop as it breaks, then slow, then the match's own pace; the scene's own clock runs as slow: 0.01 here is 0.1 s)
    this.timeScale = this.lost || this.hitT < 0 ? 1 : this.hitT < 0.01 ? 0.1 : this.hitT < 0.2 ? Math.min(1, 0.3 + (this.hitT - 0.01) * 3.7) : 1;
    if (this.shotT >= 0 && !match.comb && (this.hitT > (this.lost ? 0.6 : AFTER) || (this.hitT < 0 && this.shotT > 2))) this.end();
  }

  // ---------------------------------------------------------------- beginning and end

  private begin(id: number): void {
    this.shooter = id;
    this.started = false;
    this.shotT = this.hitT = -1;
    this.ringLevel.value = 0;
    this.beamLevel.value = 0;
  }

  private end(): void {
    this.sceneTime = -1;
    this.shooter = -1;
    this.shotT = this.hitT = -1;
    this.timeScale = 1;
    this.light.intensity = 0;
    const f = this.fx;
    f.dim.value = f.vignette.value = f.flash.value = f.focusBlur.value = f.fade.value = 0;
    if (this.tint > 0) f.flashTint.value.copy(this.tintWas);
    this.tint = -1;
    this.hideAll();
    this.camera.stop();
  }

  private hideAll(): void {
    for (const o of [...this.root.children, ...this.lights.children]) o.visible = false;
  }

  private keep(o: THREE.Mesh): void {
    o.frustumCulled = false;
    o.renderOrder = 12;
    ((o.material as THREE.Material).userData.fx ? this.lights : this.root).add(o);
  }

  // ---------------------------------------------------------------- the comb

  /** Whole, over the mark as it falls (turning a little, rocking), and its shadow under it. */
  private placeComb(falling: boolean, height: number, dt: number): void {
    this.comb.visible = falling;
    this.shadow.visible = falling;
    this.decal.visible = this.hitT >= 0 && this.hitT < 0.8;
    this.decalAt.value.copy(this.mark);
    this.decal.position.copy(this.mark);
    this.decal.scale.setScalar(CELL * 14);
    if (!falling) return;
    this.comb.position.copy(this.at).addScaledVector(this.markUp, height + DEEP * 0.5);
    // (square to the ground it falls on, turning a little and rocking)
    this.spin += dt * 1.6;
    this.q.setFromUnitVectors(this.e.set(0, 1, 0), this.markUp);
    this.comb.quaternion.setFromEuler(this.tilt.set(Math.sin(this.shotT * 5) * 0.17, this.spin, Math.cos(this.shotT * 4) * 0.15)).premultiply(this.q);
    const n = this.cells.length;
    for (let i = 0; i < n; i++) {
      this.m.makeTranslation(this.cells[i].x, 0, this.cells[i].z);
      this.wax.setMatrixAt(i, this.m);
      this.m.makeTranslation(this.cells[i].x, DEEP * 0.06, this.cells[i].z);
      this.fill.setMatrixAt(i, this.m);
    }
    this.wax.instanceMatrix.needsUpdate = this.fill.instanceMatrix.needsUpdate = true;
    const near = 1 - Math.min(1, height / Math.max(1, this.high));
    this.shadow.visible = !this.lost;
    this.shadow.position.copy(this.land).addScaledVector(this.markUp, this.top + 0.05);
    this.shadow.quaternion.setFromUnitVectors(this.e.set(0, 0, 1), this.markUp);
    this.shadow.scale.setScalar(CELL * 4.4 * (1.8 - 0.8 * near));
    this.shadowLevel.value = 0.5 + 0.45 * near * near;
    this.splashLevel.value = 0;
  }

  /** Streaks of speed over the falling comb, the longer the faster it falls. */
  private placeStreaks(f: number, height: number): void {
    this.streaks.visible = f > 0.15;
    if (!this.streaks.visible) return;
    const T = COMB_DROP / 60;
    const speed = ((2 * this.high) / (T * T)) * f * T;
    for (let i = 0; i < STREAKS; i++) {
      const an = (i / STREAKS) * Math.PI * 2 + this.spin * 0.3;
      const r = CELL * (3 + 1.4 * rnd(i + 70));
      this.a.copy(this.at).addScaledVector(this.markUp, height + DEEP + 0.2 + rnd(i + 80) * 0.8);
      this.a.x += Math.cos(an) * r;
      this.a.z += Math.sin(an) * r;
      this.m.compose(this.a, this.q.identity(), this.s.set(1, Math.min(4.5, speed * 0.14) * (0.4 + 0.8 * rnd(i + 90)), 1));
      this.streaks.setMatrixAt(i, this.m);
    }
    this.streaks.instanceMatrix.needsUpdate = true;
  }

  /** As it falls: drops of honey leave it one after the other and fall slower than it does: they trail over it. */
  private drip(f: number, height: number): void {
    this.drops.visible = true;
    const T = COMB_DROP / 60;
    const now = f * T;
    for (let i = 0; i < DROPS; i++) {
      const left = i < DRIPS ? (i / DRIPS) * T * 0.9 : -1;
      if (left < 0 || left > now) {
        this.m.makeScale(0.0001, 0.0001, 0.0001);
        this.drops.setMatrixAt(i, this.m);
        continue;
      }
      // (it left from under a cell, as high as the comb was then; since then it falls as drops do, slower than the comb)
      const f0 = left / T;
      const h0 = this.high * (1 - f0 * f0);
      const dt = now - left;
      // (it leaves as fast as the comb falls then, and falls a little slower than it: it trails just over it)
      const fall = (2 * this.high) / (T * T);
      const h = h0 - fall * left * dt - 0.5 * fall * 0.75 * dt * dt;
      const c = this.cells[(i * 7) % this.cells.length];
      this.a.copy(this.at).addScaledVector(this.markUp, Math.max(height + DEEP * 0.6, h)).add(this.e.copy(c).applyAxisAngle(this.markUp, this.spin).multiplyScalar(0.55));
      const sp = fall * (left + dt);
      this.s.set(0.07, 0.07 * (1 + Math.min(9, sp * 0.4)), 0.07);
      this.m.compose(this.a, this.q.identity(), this.s);
      this.drops.setMatrixAt(i, this.m);
    }
    this.drops.instanceMatrix.needsUpdate = true;
  }

  /** Its cells, broken apart, and the honey thrown out: they fly, land on the ground there, and go. */
  private placeFliers(dt: number): void {
    const on = this.hitT >= 0 && !this.lost;
    if (this.hitT >= 0 && this.lost) this.comb.visible = false;
    this.wax.visible = this.fill.visible = on || this.comb.visible;
    this.drops.visible = on || (this.shotT >= 0 && this.hitT < 0);
    this.burst.visible = on && this.hitT < 0.5;
    if (!on) return;
    this.wax.visible = this.fill.visible = true;
    this.comb.visible = true;
    this.comb.position.set(0, 0, 0);
    this.comb.quaternion.identity();
    const floor = this.mark.y + Math.max(0, this.top);
    const gone = ss(1.0, 1.9, this.hitT);
    for (let i = 0; i < this.cells.length; i++) {
      const f = this.fliers[i];
      if (!f.down) {
        f.v.y -= FALL * dt;
        f.p.addScaledVector(f.v, dt);
        f.rot.x += f.spin.x * dt;
        f.rot.y += f.spin.y * dt;
        f.rot.z += f.spin.z * dt;
        if (f.p.y < floor + CELL * 0.6 && f.v.y < 0) {
          // (a bounce, then it lies on its side)
          if (f.v.y < -4) {
            f.v.y *= -0.3;
            f.v.x *= 0.5;
            f.v.z *= 0.5;
            f.spin.multiplyScalar(0.4);
          } else {
            f.down = true;
            f.p.y = floor + CELL * 0.35;
            f.rot.x = Math.PI / 2;
          }
        }
      }
      // (down, it sinks into the honey as it goes)
      if (f.down) f.p.y -= dt * 0.35;
      this.q.setFromEuler(f.rot);
      const s = 1 - gone;
      this.m.compose(f.p, this.q, this.s.setScalar(Math.max(0.001, s)));
      this.wax.setMatrixAt(i, this.m);
      this.fill.setMatrixAt(i, this.m);
    }
    this.wax.instanceMatrix.needsUpdate = this.fill.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < DROPS; i++) {
      const d = this.flung[i];
      if (!d.down) {
        d.v.y -= FALL * dt;
        d.p.addScaledVector(d.v, dt);
        if (d.p.y < floor + 0.05 && d.v.y < 0) {
          d.down = true;
          d.p.y = floor + 0.05;
        }
      }
      const r = d.spin.x * (1 - ss(d.down ? 0.2 : 1.9, d.down ? 0.55 : 2.5, this.hitT));
      // (flying: a drop stretched along its way; down: a flat splat)
      if (d.down) {
        this.s.set(r * 1.3, r * 0.5, r * 1.3);
        this.q.identity();
      } else {
        const sp = d.v.length();
        this.s.set(r, r * (1 + Math.min(1.6, sp * 0.1)), r);
        // (its tip behind it)
        this.q.setFromUnitVectors(this.e.set(0, 1, 0), this.a.copy(d.v).divideScalar(-Math.max(1e-3, sp)));
      }
      this.m.compose(d.p, this.q, this.s);
      this.drops.setMatrixAt(i, this.m);
    }
    this.drops.instanceMatrix.needsUpdate = true;
    // (the splash runs out over the ground and fades; the shadow is gone)
    const k = Math.min(1, this.hitT / 0.4);
    this.splashSize.value = 1 + 8 * k * (2 - k);
    this.splashLevel.value = Math.max(0, 1 - this.hitT / 0.3);
    if (this.burst.visible) {
      this.burst.position.copy(this.mark).addScaledVector(this.markUp, 0.3 + Math.max(0, this.top));
      this.burst.quaternion.copy(this.cam);
      this.burst.scale.setScalar(6 + 10 * Math.min(1, this.hitT / 0.2));
      this.burstLevel.value = this.hitT < 0.03 ? 1.1 : 1.1 * Math.max(0, 1 - (this.hitT - 0.03) / 0.3);
    }
  }

  /** As the bee calls: the comb takes shape over it, cell by cell, small, turning, rising out of sight. */
  private formComb(t: number, r: number, dt: number): void {
    const grow = ss(0.5, 1.6, t);
    const away = ss(1.9, 2.5, t);
    this.comb.visible = grow > 0.01 && away < 0.99;
    this.wax.visible = this.fill.visible = this.comb.visible;
    if (!this.comb.visible) return;
    this.spin += dt * 1.2;
    this.comb.position.copy(this.base).addScaledVector(this.fwd, r * 2.5).addScaledVector(this.up, r * 2.5 + 0.6 + away * away * 18);
    this.comb.quaternion.setFromEuler(this.tilt.set(0.5, this.spin, 0));
    const n = this.cells.length;
    for (let i = 0; i < n; i++) {
      // (from the middle out)
      const k = ss(i / n, i / n + 0.25, grow * 1.25) * 0.42;
      this.m.compose(this.a.copy(this.cells[i]).multiplyScalar(0.42), this.q.identity(), this.s.setScalar(Math.max(0.001, k)));
      this.wax.setMatrixAt(i, this.m);
      this.fill.setMatrixAt(i, this.m);
    }
    this.wax.instanceMatrix.needsUpdate = this.fill.instanceMatrix.needsUpdate = true;
  }

  /** Motes of gold that spiral up round the bee while it calls. */
  private placeMotes(camera: THREE.Camera, r: number, t: number): void {
    this.motes.visible = t >= 0;
    if (t < 0) return;
    this.moteLevel.value = 1.4 * ss(0.1, 0.4, t) * (1 - ss(2.3, 2.5, t));
    for (let i = 0; i < MOTES; i++) {
      const k = (t * (0.35 + 0.3 * rnd(i)) + rnd(i + 50)) % 1;
      const an = i * 2.39996 + t * (1.5 + rnd(i + 3));
      const rad = r * (1.4 + 1.6 * rnd(i + 7)) * (1 - 0.5 * k);
      this.a.copy(this.base).addScaledVector(this.up, r * 0.5 + k * r * 7);
      this.e.crossVectors(this.up, this.fwd);
      this.a.addScaledVector(this.fwd, Math.cos(an) * rad).addScaledVector(this.e, Math.sin(an) * rad);
      this.m.compose(this.a, camera.quaternion, this.s.setScalar((0.2 + 0.3 * rnd(i + 90)) * (1 - k) + 0.06));
      this.motes.setMatrixAt(i, this.m);
    }
    this.motes.instanceMatrix.needsUpdate = true;
  }

  private layRing(radius: number, honey: number, at: THREE.Vector3): void {
    this.ringAt.value.copy(at);
    this.ringSize.value = radius;
    this.ringHoney.value = honey / radius;
    this.tangent(this.markUp, this.ringX.value);
    this.ringZ.value.crossVectors(this.markUp, this.ringX.value);
    this.ring.position.copy(at);
    this.ring.scale.setScalar(Math.max(radius, honey) * 1.6);
  }

  /** The steam of caramel: it rises and goes. */
  private steam(dt: number, camera: THREE.Camera): void {
    this.steamT += dt;
    for (const g of this.glazes) g.level.value = ss(0, 0.5, this.steamT - g.t0);
    for (let i = this.pulses.length - 1; i >= 0; i--) {
      const p = this.pulses[i];
      const t = (this.steamT - p.t0) * (p.fast ? 3 : 1);
      if (t > 1.1) {
        p.mesh.geometry.dispose();
        p.mesh.material.dispose();
        p.mesh.removeFromParent();
        this.pulses.splice(i, 1);
        continue;
      }
      const k = Math.min(1, t / 0.7);
      p.mesh.scale.setScalar(p.to * (1 + 0.7 * k * (2 - k)));
      p.mesh.material.opacity = Math.max(0, 1 - t / 0.9);
    }
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      const t = this.steamT - p.t0;
      if (t > 2.2) {
        p.mesh.material.dispose();
        p.mesh.removeFromParent();
        this.puffs.splice(i, 1);
        continue;
      }
      // (each a soft puff that rises, grows and thins)
      for (let k = 0; k < p.n; k++) {
        // (slowing as they go)
        const slow = Math.exp(-dt * 1.5);
        p.v[k * 3] *= slow;
        p.v[k * 3 + 2] *= slow;
        p.p[k * 3] += p.v[k * 3] * dt;
        p.p[k * 3 + 1] += p.v[k * 3 + 1] * dt;
        p.p[k * 3 + 2] += p.v[k * 3 + 2] * dt;
        this.a.set(p.p[k * 3], p.p[k * 3 + 1], p.p[k * 3 + 2]);
        this.m.compose(this.a, camera.quaternion, this.s.setScalar(p.size * (1 + t * 1.4) * (0.7 + (k % 3) * 0.25)));
        p.mesh.setMatrixAt(k, this.m);
      }
      p.mesh.instanceMatrix.needsUpdate = true;
      p.level.value = p.peak * ss(0, 0.08, t) * (1 - ss(0.3, 1.4, t));
    }
  }

  private tangent(n: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    this.e.set(Math.abs(n.y) < 0.9 ? 0 : 1, Math.abs(n.y) < 0.9 ? 1 : 0, 0).cross(n).normalize();
    return out.copy(this.e);
  }

  /** A light that adds to the picture and to the bloom, hidden softly by what stands before it. */
  private glow(rgb: THREE.Node, onGround = false): THREE.MeshBasicNodeMaterial {
    const m = new THREE.MeshBasicNodeMaterial({ color: 0x000000, transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
    m.blending = THREE.AdditiveBlending;
    const gap = this.fx.depthAt(screenUV).add(positionView.z);
    m.colorNode = (rgb as THREE.Node<'vec3'>).mul(onGround ? float(1) : smoothstep(-0.3, 0.1, gap));
    m.fog = false;
    m.userData.fx = true;
    return m;
  }
}


/** One cell of a comb: six flat walls of wax round a hole, open at the top, closed at the bottom; its axis is y. */
function cellGeometry(r: number, deep: number): THREE.BufferGeometry {
  const outer = new THREE.CylinderGeometry(r, r, deep, 6, 1, true);
  const inner = new THREE.CylinderGeometry(r * 0.82, r * 0.82, deep * 0.96, 6, 1, true).translate(0, deep * 0.02, 0);
  const rim = new THREE.RingGeometry(r * 0.82, r, 6, 1).rotateX(-Math.PI / 2).rotateY(Math.PI / 2).translate(0, deep / 2, 0);
  const floor = new THREE.CircleGeometry(r, 6).rotateX(Math.PI / 2).rotateY(Math.PI / 2).translate(0, -deep / 2, 0);
  const tones = [new THREE.Color(0xc4801c), new THREE.Color(0xa8560a), new THREE.Color(0xdeac4c), new THREE.Color(0x8a4206)];
  const parts = [outer, inner, rim, floor].map((g, k) => {
    g.deleteAttribute('uv');
    const q = g.index ? g.toNonIndexed() : g;
    const n = q.getAttribute('position').count;
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.set([tones[k].r, tones[k].g, tones[k].b], i * 3);
    q.setAttribute('color', new THREE.BufferAttribute(c, 3));
    return q;
  });
  return mergeGeometries(parts);
}

/** Honey: deep amber, glossy, lit from inside at its edges (where light goes through less of it, it glows). */
export function honeyMaterial(): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshPhysicalNodeMaterial({ color: HONEY, roughness: 0.04, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02, specularIntensity: 1 });
  const facing = normalView.dot(positionView.normalize().negate()).abs();
  const rim = pow(float(1).sub(facing), float(2.5));
  // (darker where it is seen straight in, deep; light at its edges; a wet glint)
  m.emissiveNode = vec3(0.95, 0.5, 0.06).mul(rim.mul(1.1).add(0.1)).add(vec3(1, 0.92, 0.75).mul(pow(facing, float(14)).mul(0.55)));
  return m;
}

/** A drop of honey, its tip up (y): round below, drawn out to a point above. */
function teardrop(): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i <= 16; i++) {
    const a = (i / 16) * Math.PI;
    pts.push(new THREE.Vector2(Math.sin(a) * Math.sin(a / 2) * 0.9, Math.cos(a)));
  }
  return new THREE.LatheGeometry(pts.reverse(), 12);
}
