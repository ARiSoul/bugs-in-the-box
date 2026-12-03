import * as THREE from 'three';
import { BALLOON_UP, type Match } from '../game/match';

/** How many balloons may be up at once; the bits of a popped one, and how many pops are shown at once. */
const UP = 16;
const BITS = 14;
const POPS = 4;
/** A pop's bits fly this long (s). */
const POP_LIFE = 0.7;
const SQUASH = 0.1;
const UP_V = new THREE.Vector3(0, 1, 0);

/**
 * Balloons (render only): one over each bug tied to it (`Match.balloons`), swaying on its string, the bug hanging under
 * it; and the red bits a popped one bursts into.
 */
export class Balloons {
  private readonly balls: THREE.InstancedMesh;
  private readonly knots: THREE.InstancedMesh;
  private readonly strings: THREE.InstancedMesh;
  private readonly bits: THREE.InstancedMesh;
  private readonly pops: { at: THREE.Vector3; t0: number; seed: number }[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly f = new THREE.Vector3();
  private readonly top = new THREE.Vector3();
  private readonly e = new THREE.Euler();

  constructor(scene: THREE.Scene) {
    const red = new THREE.MeshStandardMaterial({ color: 0xff3b5c, roughness: 0.25, metalness: 0, emissive: 0x3a0610 });
    this.balls = new THREE.InstancedMesh(new THREE.SphereGeometry(0.9, 20, 14).scale(1, 1.15, 1), red, UP);
    this.knots = new THREE.InstancedMesh(new THREE.ConeGeometry(0.16, 0.26, 8).rotateX(Math.PI), red, UP);
    this.strings = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.05, 0.05, 1, 5, 1, true).translate(0, 0.5, 0), new THREE.MeshBasicMaterial({ color: 0xf2f2ee }), UP);
    this.bits = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.32, 0.22), new THREE.MeshBasicMaterial({ color: 0xff3b5c, side: THREE.DoubleSide, toneMapped: false }), BITS * POPS);
    this.balls.castShadow = true;
    for (const o of [this.balls, this.knots, this.strings, this.bits]) {
      o.frustumCulled = false;
      o.visible = false;
      scene.add(o);
    }
  }

  warmables(): THREE.Object3D[] {
    return [this.balls, this.knots, this.strings, this.bits];
  }

  /** A balloon popped at `at` (the match's own point), at `now` (ms). */
  pop(at: THREE.Vector3, now: number): void {
    if (this.pops.length >= POPS) this.pops.shift();
    this.pops.push({ at: at.clone(), t0: now, seed: Math.random() * 10 });
  }

  clear(): void {
    this.pops.length = 0;
    for (const o of [this.balls, this.knots, this.strings, this.bits]) o.visible = false;
  }

  /**
   * `view`: a unit's view as it is drawn now (null: not drawn): the balloon and its string go with its place and its size
   * (a bug far from the view is drawn bigger), and the string is tied to its back.
   */
  update(match: Match, now: number, view: (unit: number) => THREE.Object3D | null): void {
    const t = now / 1000;
    let n = 0;
    for (const unit of match.balloons.keys()) {
      const v = view(unit);
      if (!v || n >= UP) continue;
      const p = v.position;
      const k = v.scale.y;
      const r = match.units[unit].bug.species.radius;
      // (it sways on its string, a little each way, and bobs)
      const sx = 0.35 * k * Math.sin(t * 1.3 + unit * 1.7);
      const sz = 0.35 * k * Math.sin(t * 1.1 + unit * 2.3);
      this.p.set(p.x + sx, p.y + (r + BALLOON_UP + 0.08 * Math.sin(t * 2.1 + unit)) * k, p.z + sz);
      this.q.setFromAxisAngle(this.f.set(sz, 0, -sx).normalize(), (0.25 * Math.hypot(sx, sz)) / k);
      this.m.compose(this.p, this.q, this.s.set(k, k, k));
      this.balls.setMatrixAt(n, this.m);
      // (its knot under it, and the string down to the bug's back, tied on)
      this.top.copy(this.p).addScaledVector(UP_V, -1.05 * k);
      this.m.compose(this.top, this.q, this.s.set(k, k, k));
      this.knots.setMatrixAt(n, this.m);
      const back = this.f.set(0, r * 0.55, 0).applyQuaternion(v.quaternion).multiplyScalar(k).add(p);
      const d = this.s.copy(this.top).sub(back);
      const l = d.length();
      this.q.setFromUnitVectors(UP_V, d.divideScalar(l));
      this.m.compose(back, this.q, this.s.set(k, l, k));
      this.strings.setMatrixAt(n, this.m);
      n++;
    }
    for (const o of [this.balls, this.knots, this.strings]) {
      o.count = n;
      o.visible = n > 0;
      if (n > 0) o.instanceMatrix.needsUpdate = true;
    }
    // (the bits of those popped: thrown out all round, falling, turning, gone)
    let b = 0;
    for (const pop of this.pops) {
      const a0 = (now - pop.t0) / 1000;
      // (squashed a moment, then it bursts)
      if (a0 < SQUASH && n < UP) {
        const k = a0 / SQUASH;
        this.m.compose(pop.at, this.q.identity(), this.s.set(1 + 0.35 * k, 1 - 0.4 * k, 1 + 0.35 * k));
        this.balls.setMatrixAt(n++, this.m);
        this.balls.count = n;
        this.balls.visible = true;
        this.balls.instanceMatrix.needsUpdate = true;
        continue;
      }
      const a = a0 - SQUASH;
      if (a > POP_LIFE) continue;
      for (let i = 0; i < BITS; i++) {
        const u = (i / BITS) * Math.PI * 2 + pop.seed;
        const v = Math.sin(i * 2.7 + pop.seed);
        const speed = 5 + 3 * Math.sin(i * 1.9 + pop.seed);
        this.p.set(pop.at.x + Math.cos(u) * speed * a, pop.at.y + (2 + 3 * v) * a - 9 * a * a, pop.at.z + Math.sin(u) * speed * a);
        this.q.setFromEuler(this.e.set(a * 14 + i, a * 9 + i * 2, 0));
        const k = 1 - a / POP_LIFE;
        this.m.compose(this.p, this.q, this.s.set(k, k, k));
        this.bits.setMatrixAt(b++, this.m);
      }
    }
    this.bits.count = b;
    this.bits.visible = b > 0;
    if (b > 0) this.bits.instanceMatrix.needsUpdate = true;
    while (this.pops.length > 0 && (now - this.pops[0].t0) / 1000 > POP_LIFE + SQUASH) this.pops.shift();
  }
}
