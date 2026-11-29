import * as THREE from 'three';
import type { Bug } from '../game/bug';
import type { BugView } from './BugView';
import type { ProjectileViews } from './projectiles';

/** How long the throw's follow-through takes (s), from the block leaving its hands to the ant on all six again. */
const THROW = 0.55;
/**
 * Where the block sits over its head, held (from the bug's centre, along its up): a little over where the match throws
 * it from (2.6), so it clears the ant's head as it stands.
 */
const OVERHEAD = 3.0;

const ss = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * A Titan Lift as it is seen (render only; the match keeps its own timing): the ant bends down and grips the ground
 * before it with its front legs, tears a block of it out (dust), rears up on its hind legs with its middle two braced
 * and the block over its head, trembles under it while it aims, leans back as it charges, and snaps forward as it
 * lets go; then it drops back on all six. The block is of the ground it came from.
 */
export class LiftView {
  /** Seconds since the block left its hands; -1: no throw being seen. */
  private throwT = -1;
  private thrower: BugView | null = null;
  private posed: BugView | null = null;
  private lastRise = -1;
  private readonly local = new THREE.Vector3();
  private readonly world = new THREE.Vector3();
  private readonly hole = new THREE.Vector3();

  constructor(
    private readonly projectiles: ProjectileViews,
    /** Dust out of the ground at a place, n puffs. */
    private readonly puff: (x: number, y: number, z: number, n: number) => void,
    /** The colour of what is under a place. */
    private readonly groundColor: (x: number, y: number, z: number) => readonly [number, number, number],
  ) {}

  /** The match threw the block (its 'fire'): the follow-through of that ant begins. */
  thrown(view: BugView): void {
    this.throwT = 0;
    this.thrower = view;
  }

  /**
   * Each frame. `rise`: how far the lift is (0..1 while it lifts, 1 while it holds and aims), or null: no ant is lifting.
   * `power`: how far it is charged (0..1).
   */
  update(view: BugView | null, bug: Bug | null, rise: number | null, power: number, dt: number, seconds: number): void {
    if (this.throwT >= 0) {
      this.throwT += dt;
      if (this.throwT >= THROW || !this.thrower) this.throwT = -1;
    }
    const lifting = rise !== null && view !== null && bug !== null;
    if (lifting) {
      if (this.lastRise < 0) this.begin(bug);
      this.lift(view, rise, power, seconds);
      // (earth bursts as it is torn out, and again as it comes free)
      if (this.lastRise < 0.04 && rise >= 0.04) this.puff(this.hole.x, this.hole.y, this.hole.z, 7);
      if (this.lastRise < 0.3 && rise >= 0.3) this.puff(this.hole.x, this.hole.y, this.hole.z, 4);
      this.lastRise = rise;
      this.posed = view;
      return;
    }
    this.lastRise = -1;
    this.projectiles.hold(null, 0);
    if (this.throwT >= 0 && this.thrower) {
      this.follow(this.thrower, this.throwT / THROW);
      this.posed = this.thrower;
      return;
    }
    if (this.posed) {
      this.rest(this.posed);
      this.posed = null;
    }
  }

  /** A lift starts: where its block comes from, and the colour of that ground. */
  private begin(bug: Bug): void {
    const r = bug.species.radius;
    const t = 1.9;
    this.hole.set(bug.x + bug.hx * (r + t * 0.8) - bug.nx * t * 0.45, bug.y + bug.hy * (r + t * 0.8) - bug.ny * t * 0.45, bug.z + bug.hz * (r + t * 0.8) - bug.nz * t * 0.45);
    const c = this.groundColor(this.hole.x, this.hole.y + 1, this.hole.z);
    // (its broken inside: a little darker than its face)
    this.projectiles.tint(c[0] * 0.85, c[1] * 0.85, c[2] * 0.85);
  }

  private lift(view: BugView, rise: number, power: number, seconds: number): void {
    const pose = view.pose;
    const r = view.species.radius;
    const held = ss(0.88, 1, rise);
    pose.weight = ss(0, 0.12, rise);
    pose.brace = pose.weight;
    pose.stoop = 1 - ss(0.3, 0.62, rise);
    // (it shakes under the weight; it leans back as it winds up)
    const shake = held * (0.035 * Math.sin(seconds * 31) + 0.02 * Math.sin(seconds * 17.3));
    pose.lean = shake + 0.42 * power * held;
    pose.look = 0.3 * held;
    pose.sway = 0;
    pose.spread = 0;
    pose.fold = 0;
    pose.tie = 0;
    // the block: up out of the hole, held before it, swung up over its head
    const b = this.local;
    if (rise < 0.3) {
      const k = ss(0, 0.3, rise);
      b.set(0, -1.4 + 1.5 * k, 2.5 - 0.15 * k);
    } else {
      const u = ss(0.3, 0.9, rise);
      // (an arc: up in front, then back over it)
      const a = (1 - u) * (1 - u);
      const m = 2 * u * (1 - u);
      const c = u * u;
      b.set(0, 0.1 * a + 2.9 * m + OVERHEAD * c, 2.35 * a + 2.1 * m);
    }
    // (charged: drawn back over its shoulders)
    b.y -= 0.15 * power * held;
    b.z -= 0.7 * power * held;
    b.y += shake * 0.6;
    // its front legs on the block: on its sides in front, under it overhead
    const under = ss(0.4, 0.9, rise);
    pose.grip.set(0.95 - 0.2 * under, b.y - 0.15 - 0.6 * under, b.z - 0.1).divideScalar(r);
    pose.nock.set(-(0.95 - 0.2 * under), b.y - 0.15 - 0.6 * under, b.z - 0.1).divideScalar(r);
    this.world.copy(b).applyQuaternion(view.root.quaternion).add(view.root.position);
    this.projectiles.hold(this.world, rise);
  }

  /** The throw's follow-through: forward, its front legs after the block, then down on all six. */
  private follow(view: BugView, k: number): void {
    const pose = view.pose;
    const r = view.species.radius;
    pose.weight = 1 - ss(0.45, 1, k);
    pose.brace = pose.weight;
    pose.stoop = 0.75 * ss(0, 0.25, k) * (1 - ss(0.45, 0.9, k));
    pose.lean = -0.55 * ss(0, 0.2, k);
    pose.look = 0.3 * (1 - ss(0, 0.4, k));
    const f = ss(0, 0.18, k);
    pose.grip.set(0.6, 1.85 - 1.3 * f, 0.2 + 2.0 * f).divideScalar(r);
    pose.nock.set(-0.6, 1.85 - 1.3 * f, 0.2 + 2.0 * f).divideScalar(r);
  }

  private rest(view: BugView): void {
    const pose = view.pose;
    pose.weight = 0;
    pose.brace = 0;
    pose.stoop = 0;
    pose.lean = 0;
  }
}
