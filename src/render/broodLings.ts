import * as THREE from 'three';
import { MIN_POWER, type Match } from '../game/match';
import { Projectile } from '../game/projectile';
import { sacGeometry, sacMaterial } from './projectiles';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Spiderlings drawn at once (a sac's brood), bits of a burst sac, and how long its torn husk stays (s). */
const LINGS = 12;
const BITS = 18;
const BITS_TIME = 0.7;
const HUSK = 3;
/** How much bigger than its body the match keeps a spiderling is drawn (so it reads). */
const LING_SIZE = 1.6;
/** Dots in each one's trail (frames). */
const TRAIL = 8;
const UP = new THREE.Vector3(0, 1, 0);
const ORIGIN = new THREE.Vector3();

/** A spiderling: its body (a round abdomen, a smaller head), and its eight thin legs splayed out (along +z). */
function spiderling(): [THREE.BufferGeometry, THREE.BufferGeometry] {
  // (a pale tan abdomen, a darker head, so the two read apart)
  const body = mergeAll([new THREE.SphereGeometry(0.3, 10, 7).scale(1, 0.8, 1.2).translate(0, 0.34, -0.2), new THREE.SphereGeometry(0.17, 8, 6).scale(1, 0.85, 1).translate(0, 0.3, 0.2)], [0xe8d6b0, 0x8a5a3a]);
  body.computeVertexNormals();
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 8; i++) {
    const side = i < 4 ? 1 : -1;
    const k = i % 4;
    const leg = new THREE.CylinderGeometry(0.07, 0.045, 0.8, 4).translate(0, -0.4, 0);
    // (out from the body, bent down to the ground, fanned from front to back)
    leg.rotateZ(side * (1.2 + 0.08 * k));
    leg.rotateY((k - 1.5) * 0.42 * side);
    leg.translate(side * 0.12, 0.33, 0.08 - k * 0.08);
    parts.push(leg);
  }
  const merged = mergeAll(parts);
  merged.computeVertexNormals();
  return [body, merged];
}

/** One geometry of several (positions and normals only). */
function mergeAll(parts: THREE.BufferGeometry[], colors?: readonly number[]): THREE.BufferGeometry {
  const flat = parts.map((g) => g.toNonIndexed());
  let n = 0;
  for (const g of flat) n += g.getAttribute('position').count;
  const pos = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  const c = new THREE.Color();
  let o = 0;
  flat.forEach((g, i) => {
    const p = g.getAttribute('position').array as Float32Array;
    pos.set(p, o);
    c.set(colors?.[i] ?? 0xffffff);
    for (let k = 0; k < p.length; k += 3) col.set([c.r, c.g, c.b], o + k);
    o += p.length;
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return out;
}

/**
 * An egg sac's brood as it is drawn (render only): the spiderlings as they run (the match's own, interpolated, turned
 * the way they go and bobbing), the bits the sac bursts into, and its torn husk left where it burst a while.
 */
export class BroodLings {
  private readonly lings: THREE.InstancedMesh;
  private readonly legs: THREE.InstancedMesh;
  private readonly edge: THREE.InstancedMesh;
  /** On the back of each bug with venom in it: a green blot, pulsing. */
  private readonly drips: THREE.InstancedMesh;
  /** Behind each, where it ran the last moments: faint silk dots. */
  private readonly trail: THREE.InstancedMesh;
  private readonly trails: number[][] = [];
  /** A thread from the edge one dropped off, while it drops. */
  private readonly threads: THREE.InstancedMesh;
  /** The red mark on each one's back, as its parent's. */
  private readonly mark: THREE.InstancedMesh;
  private readonly bits: THREE.InstancedMesh;
  private readonly husk: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly twist = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly f = new THREE.Vector3();
  private readonly bitVel = new Float32Array(BITS * 3);
  private readonly at = new THREE.Vector3();
  private burstAt = -1;
  /** The sac it holds over its back as it winds up and aims, and where a throw now would land (a ring as wide as the brood runs). */
  private readonly held: THREE.Mesh;
  private readonly reach: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  private readonly spot: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  private readonly dir = new Float64Array(3);
  private heldK = 0;
  /** Each spiderling as it was last drawn, and when it went (ms; -1: still about): it scuttles off and shrinks away. */
  private readonly last: { x: number; y: number; z: number; fx: number; fz: number; gone: number; was: boolean }[] = [];
  /** A bug the brood bit to death, wrapped in silk: where, how big, when. */
  private readonly cocoon: THREE.Mesh;
  private cocoonAt = -1;
  private readonly cocoonPos = new THREE.Vector3();
  private cocoonR = 1;
  /** Where the brood is, about (the middle of the ones still running), for the view. */
  readonly middle = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    // (pale, as hatchlings are, so they read on any ground; their legs dark, a dark edge round them)
    const [body, legs] = spiderling();
    this.lings = new THREE.InstancedMesh(body, new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.5, emissive: 0x2a1e12 }), LINGS);
    this.legs = new THREE.InstancedMesh(legs, new THREE.MeshStandardMaterial({ color: 0x4a1a10, roughness: 0.6 }), LINGS);
    this.edge = new THREE.InstancedMesh(body, new THREE.MeshBasicMaterial({ color: 0x140a06, side: THREE.BackSide }), LINGS);
    this.mark = new THREE.InstancedMesh(new THREE.SphereGeometry(0.14, 8, 5).scale(1, 0.35, 1.5).translate(0, 0.58, -0.2), new THREE.MeshStandardMaterial({ color: 0xc0281c, roughness: 0.5 }), LINGS);
    this.trail = new THREE.InstancedMesh(new THREE.SphereGeometry(0.18, 6, 4), new THREE.MeshBasicMaterial({ color: 0xf4eedc, transparent: true, opacity: 0.6, depthWrite: false, fog: false, toneMapped: false }), LINGS * TRAIL);
    this.drips = new THREE.InstancedMesh(new THREE.SphereGeometry(0.42, 10, 6).scale(1, 0.38, 1), new THREE.MeshStandardMaterial({ color: 0x5aff3a, emissive: 0x2a9a10, roughness: 0.25, transparent: true, opacity: 0.9 }), LINGS);
    this.threads = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.035, 0.035, 1, 5, 1, true).translate(0, 0.5, 0), new THREE.MeshBasicMaterial({ color: 0xf4eedc, transparent: true, opacity: 0.85, depthWrite: false, fog: false, toneMapped: false }), LINGS);
    for (const o of [this.lings, this.legs, this.edge, this.mark, this.trail, this.drips, this.threads]) o.frustumCulled = false;
    this.lings.castShadow = this.legs.castShadow = true;
    this.bits = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.12, 0), new THREE.MeshStandardMaterial({ color: 0xf0e6c8, roughness: 0.8, flatShading: true }), BITS);
    this.bits.frustumCulled = false;
    // (the torn husk: a flattened, open cup of silk)
    this.husk = new THREE.Mesh(new THREE.SphereGeometry(0.85, 12, 8, 0, Math.PI * 2, Math.PI * 0.35, Math.PI * 0.65), new THREE.MeshStandardMaterial({ color: 0xe6dcc0, roughness: 0.85, side: THREE.DoubleSide, transparent: true, opacity: 1 }));
    this.husk.castShadow = true;
    this.cocoon = new THREE.Mesh(sacGeometry, sacMaterial);
    this.cocoon.castShadow = true;
    // (bands of silk wound round it, darker)
    const bands = new THREE.Mesh(
      mergeGeometries([0.42, 0, -0.42].map((y, i) => new THREE.TorusGeometry(0.67 - Math.abs(y) * 0.3, 0.06, 6, 32).rotateX(Math.PI / 2 + (i - 1) * 0.35).translate(0, y, 0))),
      new THREE.MeshStandardMaterial({ color: 0xb8a888, roughness: 0.8 }),
    );
    this.cocoon.add(bands);
    this.held = new THREE.Mesh(sacGeometry, sacMaterial);
    this.held.castShadow = true;
    this.reach = new THREE.Mesh(new THREE.TorusGeometry(1, 0.012, 4, 64).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xf0e6c8, transparent: true, opacity: 0.55, depthTest: false, depthWrite: false, fog: false, toneMapped: false }));
    this.spot = new THREE.Mesh(new THREE.CircleGeometry(0.9, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0.8, depthTest: false, depthWrite: false, fog: false, toneMapped: false }));
    this.reach.renderOrder = this.spot.renderOrder = 9;
    for (const o of [this.lings, this.legs, this.edge, this.mark, this.trail, this.drips, this.threads, this.bits, this.husk, this.held, this.reach, this.spot, this.cocoon]) {
      o.visible = false;
      scene.add(o);
    }
  }

  /** What the map's warm-up compiles: all of it, hidden till a sac bursts. */
  warmables(): THREE.Object3D[] {
    return [this.lings, this.legs, this.edge, this.mark, this.trail, this.drips, this.threads, this.bits, this.husk, this.held, this.reach, this.spot, this.cocoon];
  }

  /** A bug of radius `r` at `at` was bitten to death by the brood, at `now` (ms): it is wrapped in silk there a while. */
  wrap(at: THREE.Vector3, r: number, now: number): void {
    this.cocoonAt = now;
    this.cocoonPos.copy(at);
    this.cocoonR = r;
  }

  /** A sac burst at `at`, at `now` (ms): its bits fly, its husk is left. */
  burst(at: THREE.Vector3, now: number): void {
    this.burstAt = now;
    this.at.copy(at);
    for (let i = 0; i < BITS; i++) {
      const a = (i / BITS) * Math.PI * 2;
      const s = 2 + Math.random() * 4;
      this.bitVel[i * 3] = Math.cos(a) * s;
      this.bitVel[i * 3 + 1] = 3 + Math.random() * 4;
      this.bitVel[i * 3 + 2] = Math.sin(a) * s;
    }
  }

  clear(): void {
    this.burstAt = this.cocoonAt = -1;
    this.last.length = 0;
    this.cocoon.visible = false;
    this.lings.visible = this.legs.visible = this.edge.visible = this.mark.visible = this.trail.visible = this.bits.visible = this.husk.visible = false;
    this.trails.length = 0;
  }

  /**
   * The sac in its hold, and where a throw would land: while an egg sac is wound up and aimed (`spider`: where it is drawn;
   * `mine`: its player's, so the ring shows), the sac over its back, growing and wobbling; the landing of a throw of the
   * power charged (or full, faint), with the brood's reach round it.
   */
  aim(match: Match, spider: THREE.Vector3 | null, mine: boolean, dt: number, now: number, eye: THREE.Vector3): void {
    const u = match.activeUnit;
    const w = match.currentWeapon;
    const winds = spider !== null && w.kind === 'sac' && u.bug.alive && (match.phase === 'special' || (match.phase === 'aim' && match.stance));
    this.heldK = winds ? Math.min(1, this.heldK + dt / 0.6) : 0;
    this.held.visible = winds;
    if (winds && spider) {
      const k = 0.3 + 0.7 * this.heldK * this.heldK * (3 - 2 * this.heldK);
      this.held.position.set(spider.x + u.bug.nx * 1.9, spider.y + u.bug.ny * 1.9, spider.z + u.bug.nz * 1.9);
      this.held.rotation.set(0.15 * Math.sin(now * 0.006), now * 0.0008, 0.12 * Math.sin(now * 0.0047));
      this.held.scale.setScalar(k * (1 + 0.04 * Math.sin(now * 0.011)));
    }
    const sights = winds && mine && match.phase === 'aim';
    this.reach.visible = this.spot.visible = false;
    if (!sights) return;
    // (where it would land: the match's own shot, played out)
    const b = u.bug;
    match.aimDirection(u, this.dir);
    const power = match.charging ? Math.max(MIN_POWER, match.power) : 1;
    const out = b.species.radius + 0.5;
    const speed = power * w.maxSpeed;
    const p = new Projectile(0, w, b, match.physics).launch(b.x + this.dir[0] * out, b.y + this.dir[1] * out, b.z + this.dir[2] * out, this.dir[0] * speed, this.dir[1] * speed, this.dir[2] * speed);
    const bugs = match.units.map((q) => q.bug);
    for (let n = 0; n < 600; n++) {
      const r = p.step(match.field, match.windX, match.windZ, bugs, match.options.strictBounds === true);
      if (r === 'lost') return;
      if (r !== 'explode') continue;
      this.reach.visible = this.spot.visible = true;
      this.spot.position.set(p.x, p.y + 0.15, p.z);
      this.reach.position.copy(this.spot.position);
      this.reach.scale.setScalar(w.coverRadius);
      const lit = match.charging ? 1 : 0.45;
      // (seen from close, the ring would cross the whole picture: fainter then)
      const wide = Math.min(1, eye.distanceTo(this.spot.position) / (w.coverRadius * 2.2));
      const fade = Math.max(0, Math.min(1, (wide - 0.35) / 0.65));
      // (seen from low, the ring is a band across the picture: fainter the flatter it is seen)
      const steep = Math.max(0, Math.min(1, (Math.abs(eye.y - this.spot.position.y) / Math.max(1, eye.distanceTo(this.spot.position)) - 0.2) * 3));
      this.reach.material.opacity = 0.55 * lit * (0.12 + 0.88 * fade * fade) * (0.2 + 0.8 * steep);
      this.spot.material.opacity = 0.8 * lit;
      this.spot.scale.setScalar(1 + 0.12 * Math.sin(now / 150));
      return;
    }
  }

  /** Call once a frame. `alpha` interpolates between ticks. Returns whether a brood runs (and `middle` is where). */
  update(match: Match, alpha: number, now: number, at: (unit: number) => THREE.Vector3 | null): boolean {
    // (venom: a blot on the back of each bug it is in, pulsing)
    let d = 0;
    for (const v of match.venoms) {
      const p = at(v.unit);
      const b = match.units[v.unit]?.bug;
      if (!p || !b || b.health <= 0 || d >= LINGS) continue;
      const k = 1 + 0.18 * Math.sin(now * 0.008 + v.unit);
      this.m.makeScale(k, k, k).setPosition(p.x + b.nx * b.species.radius * 0.85, p.y + b.ny * b.species.radius * 0.85, p.z + b.nz * b.species.radius * 0.85);
      this.drips.setMatrixAt(d++, this.m);
    }
    this.drips.count = d;
    this.drips.visible = d > 0;
    if (d > 0) this.drips.instanceMatrix.needsUpdate = true;
    const h = match.hatch;
    let n = 0;
    this.middle.set(0, 0, 0);
    if (h)
      h.lings.forEach((l, i) => {
        const s = (this.last[i] ??= { x: 0, y: 0, z: 0, fx: 0, fz: 1, gone: -1, was: false });
        if (h.ticks <= 1) s.was = false;
        if (l.on) {
          s.x = l.bug.x;
          s.y = l.bug.y - l.bug.species.radius;
          s.z = l.bug.z;
          s.fx = l.bug.fx;
          s.fz = l.bug.fz;
          s.gone = -1;
          s.was = true;
        } else if (s.was && s.gone < 0) s.gone = now;
      });
    if (h)
      for (const l of h.lings) {
        if (!l.on || n >= LINGS) continue;
        const b = l.bug;
        this.p.set(b.px + (b.x - b.px) * alpha, b.py + (b.y - b.py) * alpha - b.species.radius, b.pz + (b.z - b.pz) * alpha);
        this.middle.add(this.p);
        // (turned the way it runs, its back to what it stands on; a quick bob as it scuttles)
        this.f.set(b.hx, b.hy, b.hz);
        if (this.f.lengthSq() < 1e-4) this.f.set(b.fx, 0, b.fz);
        const up = b.grounded ? this.s.set(b.nx, b.ny, b.nz) : this.s.copy(UP);
        this.m.lookAt(ORIGIN, this.f.negate(), up);
        this.q.setFromRotationMatrix(this.m);
        const bob = 1 + 0.08 * Math.sin(now * 0.05 + n * 1.7);
        // (they pop out one after another)
        const pop = Math.min(1, Math.max(0, (h.ticks - 1 - n * 2) / 4));
        const k = LING_SIZE * pop;
        this.m.compose(this.p, this.q, this.s.set(k, k * bob, k));
        this.lings.setMatrixAt(n, this.m);
        this.mark.setMatrixAt(n, this.m);
        // (its legs scuttle: a quick twist to and fro)
        this.m.compose(this.p, this.q.multiply(this.twist.setFromAxisAngle(UP, 0.18 * Math.sin(now * 0.06 + n * 2.1))), this.s.set(k, k * bob, k));
        this.legs.setMatrixAt(n, this.m);
        this.m.compose(this.p, this.q, this.s.set(k * 1.12, k * bob * 1.12, k * 1.12));
        this.edge.setMatrixAt(n, this.m);
        n++;
      }
    // (the trails: the last places of each one still running)
    let tn = 0;
    if (h)
      h.lings.forEach((l, i) => {
        const tr = (this.trails[i] ??= []);
        if (!l.on) {
          tr.length = 0;
          return;
        }
        if (h.ticks <= 1) tr.length = 0;
        tr.unshift(l.bug.x, l.bug.y - l.bug.species.radius * 0.6, l.bug.z);
        if (tr.length > TRAIL * 3) tr.length = TRAIL * 3;
        for (let k = 1; k < tr.length / 3 && tn < LINGS * TRAIL; k++) {
          const r = 1 - k / TRAIL;
          this.m.makeScale(r, r, r).setPosition(tr[k * 3], tr[k * 3 + 1], tr[k * 3 + 2]);
          this.trail.setMatrixAt(tn++, this.m);
        }
      });
    else this.trails.length = 0;
    this.trail.count = tn;
    this.trail.visible = tn > 0;
    if (tn > 0) this.trail.instanceMatrix.needsUpdate = true;
    // (the threads of those dropping off an edge)
    let th = 0;
    if (h)
      for (const l of h.lings) {
        const b = l.bug;
        if (!l.on || !b.thread || b.grounded || th >= LINGS) continue;
        this.p.set(b.px + (b.x - b.px) * alpha, b.py + (b.y - b.py) * alpha, b.pz + (b.z - b.pz) * alpha);
        this.f.set(b.tx - this.p.x, b.ty - this.p.y, b.tz - this.p.z);
        const len = this.f.length();
        if (len < 0.2) continue;
        this.q.setFromUnitVectors(UP, this.f.divideScalar(len));
        this.m.compose(this.p, this.q, this.s.set(1, len, 1));
        this.threads.setMatrixAt(th++, this.m);
      }
    this.threads.count = th;
    this.threads.visible = th > 0;
    if (th > 0) this.threads.instanceMatrix.needsUpdate = true;
    // (those just gone: a little way off, back the way they came, shrinking away)
    for (const s of this.last) {
      if (s.gone < 0 || n >= LINGS) continue;
      const t = (now - s.gone) / 1000;
      if (t > 0.3) continue;
      const k = LING_SIZE * (1 - t / 0.3);
      this.p.set(s.x - s.fx * t * 5, s.y, s.z - s.fz * t * 5);
      this.f.set(-s.fx, 0, -s.fz);
      this.m.lookAt(ORIGIN, this.f.negate(), UP);
      this.q.setFromRotationMatrix(this.m);
      this.m.compose(this.p, this.q, this.s.set(k, k, k));
      this.lings.setMatrixAt(n, this.m);
      this.mark.setMatrixAt(n, this.m);
      this.legs.setMatrixAt(n, this.m);
      this.m.compose(this.p, this.q, this.s.set(k * 1.12, k * 1.12, k * 1.12));
      this.edge.setMatrixAt(n, this.m);
      n++;
    }
    this.lings.count = this.legs.count = this.edge.count = this.mark.count = n;
    this.lings.visible = this.legs.visible = this.edge.visible = this.mark.visible = n > 0;
    if (n > 0) {
      this.lings.instanceMatrix.needsUpdate = this.legs.instanceMatrix.needsUpdate = this.edge.instanceMatrix.needsUpdate = this.mark.instanceMatrix.needsUpdate = true;
      this.middle.divideScalar(n);
    }
    // (the burst's bits, and the husk left behind)
    const t = (now - this.burstAt) / 1000;
    this.bits.visible = this.burstAt >= 0 && t < BITS_TIME;
    if (this.bits.visible) {
      const k = 1 - t / BITS_TIME;
      for (let i = 0; i < BITS; i++) {
        const r = Math.max(0.01, k);
        this.m.makeScale(r, r, r).setPosition(this.at.x + this.bitVel[i * 3] * t, this.at.y + this.bitVel[i * 3 + 1] * t - 9 * t * t, this.at.z + this.bitVel[i * 3 + 2] * t);
        this.bits.setMatrixAt(i, this.m);
      }
      this.bits.instanceMatrix.needsUpdate = true;
    }
    // (the cocoon: wound round it quickly, then it stays a while)
    const ct = (now - this.cocoonAt) / 1000;
    this.cocoon.visible = this.cocoonAt >= 0 && ct < 3;
    if (this.cocoon.visible) {
      const k = Math.min(1, ct / 0.4);
      this.cocoon.position.copy(this.cocoonPos);
      this.cocoon.rotation.set(Math.PI / 2, ct * (1 - k) * 6, 0);
      this.cocoon.scale.set(this.cocoonR * 1.7 * k, this.cocoonR * 2.5 * k, this.cocoonR * 1.6 * k);
    }
    this.husk.visible = this.burstAt >= 0 && t < HUSK;
    if (this.husk.visible) {
      this.husk.position.copy(this.at);
      this.husk.material.opacity = Math.min(1, (HUSK - t) / 0.6);
    }
    return n > 0;
  }
}
