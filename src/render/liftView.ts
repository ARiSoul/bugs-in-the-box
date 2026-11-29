import * as THREE from 'three/webgpu';
import { LIFT_TEAR, type Match } from '../game/match';
import type { BugView } from './BugView';
import type { DrawnGround } from './drawnGround';
import type { StageFx } from './gpu/gpuStage';
import type { ProjectileViews } from './projectiles';

/** How long the throw's follow-through takes (s), from the block leaving its hands to the ant on all six again. */
const THROW = 0.55;
/** How long the scene keeps the view after the throw (s): the release, then the block followed up; then the game's camera. */
const RELEASE = 0.75;
/**
 * Where the block sits over its head, held (from the bug's centre, along its up): a little over where the match throws
 * it from (2.6), so it clears the ant's head as it stands.
 */
const OVERHEAD = 3.5;
/**
 * How much of the scene the lift itself takes (the rest: it holds the block up, still, before the aim). The times
 * below are of that part (0..1).
 */
const ACT = 210 / 252;
/** The moment the block comes free of the ground: when the match makes the hole. */
const TEAR = LIFT_TEAR / ACT;
/** Its knees give under the weight (0.3 s), then it pushes it up (0.25 s): of the lift. */
const SAG = 0.78;
const SAG_DOWN = 0.086;
const SAG_UP = 0.071;
/** The close shot at the hole as the block comes free (of the lift): slowed. */
const CLOSE = 0.11;
/** The block's half height, roughly: the light and the camera look at what it holds. */
const BLOCK = 0.9;
const WARM = new THREE.Color(0xffc68a);
const COOL = new THREE.Color(0x9cc8ff);
/** How high over its shoulder the view may go while it aims (radii), the first that has room. */
const AIM_UP = [3.5, 4.6, 6, 8];

const ss = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface LiftContext {
  match: Match;
  /** The active bug's view. */
  view: BugView;
  ground: DrawnGround;
  camera: THREE.PerspectiveCamera;
  /** Seconds of this frame (slowed with the scenes), and the render clock. */
  dt: number;
  seconds: number;
}

/**
 * A Titan Lift as it is seen (render only; the match keeps its own timing). A scene of its own, as the other specials
 * have: the view goes round the ant while it bends down and grips the ground before it, tears a block of it out
 * (dust, a jolt), rears up on its hind legs with its middle two braced and swings the block up over its head; its knees
 * give, then it pushes it up and holds it there, its legs shaking. The view looks up at it from low as it rises. While
 * it aims, the view is behind its shoulder, the block over the picture; it leans back as it charges. At the release, a
 * cut to its side: it snaps forward, its front legs after the block; then the game's view follows the block, and the
 * ant drops back on all six. The block is of the ground it came from; a warm light from behind it, the world dimmed.
 */
export class LiftView {
  /** It has the view (the game's camera keeps off). */
  readonly camera = { active: false };
  /** The match runs this much slower for a moment (the tear, the release). */
  timeScale = 1;
  /** Seconds into the lift (-1: not in it). */
  sceneTime = -1;
  /** It never hits anything itself: the block's flight is the game's. */
  readonly hitFor = -1;
  readonly names = true;
  /** The throw is being seen (a cut: the picture's bars come at once). */
  get releasing(): boolean {
    return this.camera.active && (this.throwT >= 0 || (this.shot === 7 && this.stanceT < 0.15));
  }
  /** How far the ant screws its eyes up with the strain (0..1), for its face. */
  squint = 0;

  private shooter = -1;
  private view: BugView | null = null;
  private lastRise = -1;
  /** Seconds since the throw (-1: none). */
  private throwT = -1;
  private thrower: BugView | null = null;
  private stanceT = 0;
  private side = 1;
  private shake = 0;
  private shot = -1;
  private lightShot = -1;
  private readonly hole = new THREE.Vector3();
  private readonly local = new THREE.Vector3();
  private readonly world = new THREE.Vector3();
  private readonly at = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly front = new THREE.Vector3();
  private readonly beside = new THREE.Vector3();
  private readonly aim = new THREE.Vector3();
  private readonly place = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly want = new THREE.Vector3();
  private readonly wantLook = new THREE.Vector3();
  private readonly d = new THREE.Vector3();
  private readonly aimOut = new Float64Array(3);
  private readonly soil = [0.3, 0.27, 0.24];

  constructor(
    private readonly projectiles: ProjectileViews,
    private readonly fx: StageFx,
    /** The lights the special attacks share: a warm key, and a cool one for its outline. */
    private readonly light: THREE.PointLight,
    private readonly rim: THREE.PointLight,
    /** Crumbs of the ground thrown up at a place: n of them, of this colour. */
    private readonly puff: (x: number, y: number, z: number, n: number, r: number, g: number, b: number) => void,
    /** The colour of what is under a place. */
    private readonly groundColor: (x: number, y: number, z: number) => readonly [number, number, number],
  ) {}

  /** The match threw the block (its 'fire'): the release is seen, and the follow-through of that ant begins. */
  thrown(view: BugView): void {
    this.throwT = 0;
    this.thrower = view;
  }

  update(x: LiftContext): void {
    const { match, view, dt } = x;
    const u = match.activeUnit;
    const w = match.currentWeapon;
    const mine = w.kind === 'lift' && u.bug.alive;
    const special = mine && match.phase === 'special';
    const stance = mine && match.phase === 'aim' && match.stance;
    if (this.throwT >= 0) {
      this.throwT += dt;
      if (this.throwT >= Math.max(THROW, RELEASE) || !this.thrower) this.throwT = -1;
    }
    this.frame(u.bug, view);
    if (special || stance) {
      const total = w.sceneTicks / 60;
      const scene = special ? Math.max(0, Math.min(1, 1 - match.specialTicks / w.sceneTicks)) : 1;
      const rise = Math.min(1, scene / ACT);
      if (this.shooter !== u.id) this.begin(u.id, view, x);
      this.stanceT = stance ? this.stanceT + dt : 0;
      const power = stance && match.charging ? match.power : 0;
      this.sceneTime = scene * total;
      this.lift(view, rise, power, x.seconds);
      if (this.lastRise < 0.03 && rise >= 0.03) this.crumbs(10);
      // (it works it loose: a few at a time)
      if (special && rise > 0.08 && rise < TEAR && Math.floor(rise * 60) !== Math.floor(this.lastRise * 60)) this.crumbs(3);
      if (this.lastRise < TEAR && rise >= TEAR) {
        // (it comes free: a burst of earth, a jolt, a moment slowed)
        this.crumbs(40);
        this.shake = Math.max(this.shake, 0.45);
      }
      if (this.lastRise < SAG + SAG_DOWN && rise >= SAG + SAG_DOWN) {
        // (it pushes the block back up: dust at its feet)
        this.shake = Math.max(this.shake, 0.3);
        const r = view.species.radius;
        for (const s of [1, -1]) {
          this.world.copy(this.at).addScaledVector(this.beside, s * 1.4 * r).addScaledVector(this.up, -0.8 * r);
          this.puff(this.world.x, this.world.y, this.world.z, 8, this.soil[0] * 1.5 + 0.05, this.soil[1] * 1.5 + 0.05, this.soil[2] * 1.5 + 0.05);
        }
      }
      this.timeScale = special && rise >= TEAR && rise < TEAR + CLOSE ? 0.35 : 1;
      this.lastRise = rise;
      match.aimDirection(u, this.aimOut);
      this.aim.set(this.aimOut[0], this.aimOut[1], this.aimOut[2]);
      if (special) this.orbit(x, rise);
      else this.aimShot(x, power);
      this.picture(x, special ? rise : 1, stance, power);
      return;
    }
    this.lastRise = -1;
    this.projectiles.hold(null, 0);
    if (this.throwT >= 0 && this.thrower) {
      this.follow(this.thrower, Math.min(1, this.throwT / THROW));
      if (this.shooter >= 0 && this.throwT < RELEASE) {
        // (two frames held, then up to speed)
        this.timeScale = 0.25 + 0.75 * ss(0.06, 0.3, this.throwT);
        this.releaseShot(x);
        this.picture(x, 1, false, 0);
        return;
      }
    }
    this.end(x);
  }

  /** The bug's frame: where it is, its up, its front along what it stands on, its side. */
  private frame(b: Match['activeUnit']['bug'], view: BugView): void {
    this.at.copy(view.root.position);
    this.up.set(b.nx, b.ny, b.nz).normalize();
    this.front.set(b.hx, b.hy, b.hz).addScaledVector(this.up, -(b.hx * b.nx + b.hy * b.ny + b.hz * b.nz));
    if (this.front.lengthSq() < 1e-6) this.front.set(0, 0, 1);
    this.front.normalize();
    this.beside.crossVectors(this.up, this.front);
  }

  /** A lift starts: where its block comes from, the colour of that ground, and which side the view goes round. */
  private begin(id: number, view: BugView, x: LiftContext): void {
    this.end(x);
    this.shooter = id;
    this.view = view;
    this.camera.active = true;
    this.shake = 0;
    this.shot = -1;
    const b = x.match.units[id].bug;
    const r = b.species.radius;
    const t = 1.9;
    this.hole.set(b.x + b.hx * (r + t * 0.8) - b.nx * t * 0.45, b.y + b.hy * (r + t * 0.8) - b.ny * t * 0.45, b.z + b.hz * (r + t * 0.8) - b.nz * t * 0.45);
    const c = this.groundColor(this.hole.x, this.hole.y + 1, this.hole.z);
    // (its broken inside: a little darker than its face)
    this.soil[0] = c[0] * 0.85;
    this.soil[1] = c[1] * 0.85;
    this.soil[2] = c[2] * 0.85;
    this.projectiles.tint(this.soil[0], this.soil[1], this.soil[2]);
    // (round the side with more room, all the way)
    let best = -1;
    for (const side of [1, -1]) {
      this.side = side;
      let room = 0;
      for (const rise of [0.1, TEAR + 0.05, 0.5, 0.85, 1]) {
        this.orbitPose(r, rise, this.want, this.wantLook);
        const far = this.want.distanceTo(this.wantLook);
        this.clear(this.wantLook, this.want, x.ground);
        room += this.want.distanceTo(this.wantLook) / far;
      }
      if (room > best + 0.05) {
        best = room;
        this.place.setScalar(side);
      }
    }
    this.side = this.place.x;
    this.orbitPose(r, 0, this.place, this.look);
    this.clear(this.look, this.place, x.ground);
  }

  private end(x: LiftContext): void {
    if (this.shooter < 0) return;
    this.shooter = -1;
    this.camera.active = false;
    this.sceneTime = -1;
    this.timeScale = 1;
    this.light.intensity = 0;
    this.rim.intensity = 0;
    this.squint = 0;
    this.fx.dim.value = this.fx.vignette.value = this.fx.flash.value = 0;
    this.fx.flashTint.value.set(0.25, 0.8, 1);
    void x;
    if (this.view && this.throwT < 0) this.rest(this.view);
    if (this.thrower && this.throwT < 0) this.rest(this.thrower);
    this.view = null;
  }

  /** Crumbs of the block's ground out of the hole, a little lighter than the block (they catch the light). */
  private crumbs(n: number): void {
    const [r, g, b] = this.soil;
    // (from the far side of the hole, so they fly away from the ant, not through it)
    this.world.copy(this.hole).addScaledVector(this.front, 0.9).addScaledVector(this.up, 0.6);
    this.puff(this.world.x, this.world.y, this.world.z, n, r * 1.3 + 0.03, g * 1.3 + 0.03, b * 1.3 + 0.03);
  }

  // ---------------------------------------------------------------- the camera

  /** Which shot of the scene a moment of the lift is in: the grip, the close shot at the hole, the hero shot. */
  private shotOf(rise: number): number {
    return rise < TEAR ? 0 : rise < TEAR + CLOSE ? 1 : 2;
  }

  /**
   * The scene's three shots. The grip: at its side, low and close, drifting round towards its front. The tear: a cut
   * to a low close shot at the hole, the block coming up and the crumbs flying at the lens. The lift: a cut to the
   * ground before it, a wide lens tilted up, the block swung up into the top of the picture, its legs at the bottom;
   * a slow push in; the view dips as its knees give.
   */
  private orbitPose(r: number, rise: number, place: THREE.Vector3, look: THREE.Vector3): number {
    const shot = this.shotOf(rise);
    let yaw: number;
    let el: number;
    let dist: number;
    let fov: number;
    if (shot === 0) {
      const k = ss(0, TEAR, rise);
      yaw = 100 - 30 * k;
      el = 10 - 4 * k;
      dist = (5.4 - 0.7 * k) * r;
      fov = 42;
      look.copy(this.at).addScaledVector(this.up, -0.1 * r).addScaledVector(this.front, 1.7 * r);
    } else if (shot === 1) {
      const k = (rise - TEAR) / CLOSE;
      yaw = 38 + 6 * k;
      el = 3;
      dist = (4.4 - 0.4 * k) * r;
      fov = 52;
      look.copy(this.at).addScaledVector(this.up, (-0.4 + 0.9 * k) * r).addScaledVector(this.front, 2.3 * r);
    } else {
      const k = ss(TEAR + CLOSE, SAG, rise);
      const dip = this.sag(rise);
      // (a fast push in as its knees give, then still)
      const push = dip;
      yaw = 24 + 4 * k;
      el = 0;
      // (once it holds it up: back to the whole of it, its legs on the ground line)
      const top = ss(SAG + SAG_DOWN + SAG_UP, SAG + SAG_DOWN + SAG_UP + 0.06, rise);
      dist = (5.6 - 0.4 * k - 0.45 * push + 1.9 * top) * r;
      fov = 62;
      // (it looks up at the block as it goes up: the block in the top of the picture, its legs in the bottom)
      look
        .copy(this.at)
        .addScaledVector(this.up, (0.6 + 2.1 * ss(0.36, SAG, rise) - 0.35 * dip - 0.9 * top) * r)
        .addScaledVector(this.front, 0.6 * r * (1 - ss(0.36, 0.7, rise)));
      // (from the ground: the camera just over it, under the ant's middle)
      const yawR = (yaw * Math.PI) / 180;
      this.d.copy(this.front).multiplyScalar(Math.cos(yawR)).addScaledVector(this.beside, Math.sin(yawR) * this.side);
      place
        .copy(this.at)
        .addScaledVector(this.d, dist)
        .addScaledVector(this.up, (-0.7 - 0.15 * dip) * r);
      // (the ant on one third, the way it will throw open on the other)
      this.d.copy(look).sub(place).cross(this.up).normalize();
      look.addScaledVector(this.d, 1.2 * r * ss(TEAR + CLOSE, 0.5, rise));
      return fov;
    }
    const yawR = (yaw * Math.PI) / 180;
    const elR = (el * Math.PI) / 180;
    this.d
      .copy(this.front)
      .multiplyScalar(Math.cos(yawR) * Math.cos(elR))
      .addScaledVector(this.beside, Math.sin(yawR) * Math.cos(elR) * this.side)
      .addScaledVector(this.up, Math.sin(elR));
    place.copy(look).addScaledVector(this.d, dist);
    return fov;
  }

  /** How far its knees have given (0..1): down over 0.3 s, back up over 0.25 s. */
  private sag(rise: number): number {
    return rise < SAG ? 0 : rise < SAG + SAG_DOWN ? ss(SAG, SAG + SAG_DOWN, rise) : 1 - ss(SAG + SAG_DOWN, SAG + SAG_DOWN + SAG_UP, rise);
  }

  private orbit(x: LiftContext, rise: number): void {
    const fov = this.orbitPose(x.view.species.radius, rise, this.want, this.wantLook);
    this.clear(this.wantLook, this.want, x.ground);
    // (a cut between shots; within one, smooth)
    const shot = this.shotOf(rise);
    const cut = shot !== this.shot;
    this.shot = shot;
    const e = cut ? 1 : 1 - Math.exp(-x.dt * 12);
    this.place.lerp(this.want, e);
    this.look.lerp(this.wantLook, e);
    if (cut) x.camera.fov = fov;
    this.apply(x, fov);
  }

  /** While it aims: behind its shoulder, low, the block over the picture, looking where it aims. */
  private aimShot(x: LiftContext, power: number): void {
    const r = x.view.species.radius;
    const pivot = this.wantLook.copy(this.at).addScaledVector(this.up, 2.3 * r);
    // (behind it along the ground, whatever the aim's slope: the aim's height only tilts the look)
    const rise = this.aim.dot(this.up);
    this.flat.copy(this.aim).addScaledVector(this.up, -rise);
    if (this.flat.lengthSq() < 1e-4) this.flat.copy(this.front);
    this.flat.normalize();
    this.d.crossVectors(this.flat, this.up).normalize();
    // (where there is no room behind it, higher, or over its other shoulder)
    if (this.stanceT === 0 || Math.floor(this.stanceT * 4) !== Math.floor((this.stanceT - x.dt) * 4)) {
      let best = -1;
      for (const side of [this.side, -this.side])
        for (let k = 0; k < AIM_UP.length; k++) {
          this.aimPlace(pivot, side, AIM_UP[k], power, r, this.want);
          const far = this.want.distanceTo(pivot);
          this.clear(pivot, this.want, x.ground);
          const score = this.want.distanceTo(pivot) / far - k * 0.06 - (side === this.side ? 0 : 0.1);
          if (score > best + 0.02) {
            best = score;
            this.aimSide = side;
            this.aimUp = AIM_UP[k];
          }
        }
    }
    this.aimPlace(pivot, this.aimSide, this.aimUp, power, r, this.want);
    this.clear(pivot, this.want, x.ground);
    // (a cut to it from the lift's last shot, then held firm)
    const cut = this.shot !== 7;
    this.shot = 7;
    const e = cut ? 1 : 1 - Math.exp(-x.dt * 10);
    if (cut) x.camera.fov = 52;
    this.place.lerp(this.want, e);
    // (it and its block low on one side of the picture, where it aims ahead of it)
    this.wantLook.copy(pivot).addScaledVector(this.flat, 7 * r).addScaledVector(this.up, (-2.4 + 2.6 * Math.max(-0.3, rise)) * r).addScaledVector(this.d, 1.8 * r * this.aimSide);
    this.look.lerp(this.wantLook, e);
    this.apply(x, 52 - 10 * ss(0.8, 1, power));
  }
  private aimSide = 1;
  private readonly flat = new THREE.Vector3();
  private aimUp = 0.6;

  private aimPlace(pivot: THREE.Vector3, side: number, up: number, power: number, r: number, out: THREE.Vector3): void {
    out
      .copy(pivot)
      .addScaledVector(this.flat, -(7.6 + 2.4 * power) * r)
      .addScaledVector(this.d, 3.0 * r * side)
      .addScaledVector(this.up, (up + 2.5 * power) * r);
  }

  /**
   * The release: a cut to behind its shoulder, three-quarters, the ant on one side and the way it throws open on the
   * other; it snaps forward and the block leaves its hands in the same shot; then the view pans up after the block.
   */
  private releaseShot(x: LiftContext): void {
    const r = (this.thrower ?? x.view).species.radius;
    if (this.shot !== 9) {
      this.shot = 9;
      this.shake = Math.max(this.shake, 0.7);
      // (dust from its feet as it throws)
      for (const s of [1, -1]) {
        this.world.copy(this.at).addScaledVector(this.beside, s * 1.3 * r).addScaledVector(this.up, -0.8 * r);
        this.puff(this.world.x, this.world.y, this.world.z, 10, this.soil[0] * 1.5 + 0.05, this.soil[1] * 1.5 + 0.05, this.soil[2] * 1.5 + 0.05);
      }
      // (the way it threw, along the ground)
      this.flat.copy(this.aim).addScaledVector(this.up, -this.aim.dot(this.up));
      if (this.flat.lengthSq() < 1e-4) this.flat.copy(this.front);
      this.flat.normalize();
      this.d.crossVectors(this.flat, this.up).normalize();
      this.place
        .copy(this.at)
        .addScaledVector(this.flat, -8 * r)
        .addScaledVector(this.d, 4.2 * r * this.aimSide)
        .addScaledVector(this.up, 3.6 * r);
      this.wantLook.copy(this.at).addScaledVector(this.up, 2.4 * r).addScaledVector(this.flat, 4 * r).addScaledVector(this.d, -1.6 * r * this.aimSide);
      this.clear(this.wantLook, this.place, x.ground);
      this.look.copy(this.wantLook);
      x.camera.fov = 52;
    }
    // (after the block: the view turns up to it, and eases back a little)
    if (this.projectiles.first(this.want)) {
      // (the ant kept in the picture a moment, then the view turns up after the block, halfway between the two)
      const k = ss(0.3, 0.75, this.throwT);
      this.wantLook.lerpVectors(this.look, this.want, 0.6 * k);
      this.look.lerp(this.wantLook, 1 - Math.exp(-x.dt * 8));
      // (a cool light goes with it, so it shows against the dark)
      this.rim.color.copy(WARM);
      this.rim.position.copy(this.want).addScaledVector(this.up, 1.5);
      this.rim.intensity = 5 * (1 - ss(0.4, RELEASE, this.throwT));
    }
    this.apply(x, 56);
  }

  private apply(x: LiftContext, fov: number): void {
    const c = x.camera;
    c.position.copy(this.place);
    if (this.shake > 0.001) {
      const a = this.shake * 0.2;
      c.position.addScaledVector(this.up, Math.sin(x.seconds * 83) * a).addScaledVector(this.beside, Math.sin(x.seconds * 97 + 1) * a);
      this.shake *= Math.exp(-x.dt * 7);
    }
    c.up.set(0, 1, 0);
    c.lookAt(this.look);
    if (Math.abs(c.fov - fov) > 0.001) {
      c.fov += (fov - c.fov) * (1 - Math.exp(-x.dt * 10));
      c.updateProjectionMatrix();
    }
  }

  /** Pull `place` in front of anything solid between it and `look`. */
  private clear(look: THREE.Vector3, place: THREE.Vector3, ground: DrawnGround): void {
    this.world.copy(place).sub(look);
    const l = this.world.length();
    if (l < 1e-3) return;
    this.world.divideScalar(l);
    const start = Math.min(1.2, l * 0.3);
    const hit = ground.raycast(look.x + this.world.x * start, look.y + this.world.y * start, look.z + this.world.z * start, this.world.x, this.world.y, this.world.z, l - start + 0.7);
    if (hit < 0) return;
    place.copy(look).addScaledVector(this.world, Math.max(1.8, start + hit - 0.7));
  }

  // ---------------------------------------------------------------- the light and the picture

  private picture(x: LiftContext, rise: number, stance: boolean, power: number): void {
    const r = x.view.species.radius;
    const ease = 1 - Math.exp(-x.dt * 8);
    // a warm light behind it and above, so its edges and the block's glow against the dimmed world
    this.d.copy(this.at).sub(x.camera.position).normalize();
    const hero = rise >= TEAR + CLOSE && this.throwT < 0 && !stance;
    if (rise < TEAR + CLOSE && this.throwT < 0 && !stance)
      // (at the grip and the tear: over the hole, on the camera's side, so the ant's face and the block are lit)
      this.want.copy(this.hole).addScaledVector(this.up, 2.6 * r).addScaledVector(this.d, -2.2 * r);
    // (the lift, seen from low in front: a key from the camera's side, high, that reaches its face and its legs)
    else if (hero) this.want.copy(this.at).addScaledVector(this.up, 2.2 * r).addScaledVector(this.d, -3.2 * r).addScaledVector(this.beside, 2.4 * r * this.side);
    else this.want.copy(this.at).addScaledVector(this.up, (3.4 + 1.2 * ss(0.3, 0.9, rise)) * r).addScaledVector(this.d, 2.0 * r).addScaledVector(this.beside, 2.0 * r * this.side);
    this.light.position.lerp(this.want, this.lastRise < 0.02 || this.shot !== this.lightShot ? 1 : ease);
    this.lightShot = this.shot;
    this.light.color.copy(WARM);
    const goal = this.throwT >= 0 ? 10 * (1 - ss(0, RELEASE, this.throwT)) : stance ? 16 + 8 * power : hero ? 26 : 6 + 18 * ss(0.05, 0.3, rise);
    this.light.intensity += (goal - this.light.intensity) * ease;
    if (this.throwT < 0) {
      // a cool light behind the block and its head, away from the camera: their outline against the dark
      this.rim.color.copy(COOL);
      this.rim.position.copy(this.at).addScaledVector(this.up, (OVERHEAD + 1.4) * r).addScaledVector(this.d, 2.6 * r);
      const rimGoal = hero || stance ? 20 * ss(0.4, 0.7, rise) : 0;
      this.rim.intensity += (rimGoal - this.rim.intensity) * ease;
    }
    const dim = this.throwT >= 0 ? 0.5 * (1 - ss(0.1, RELEASE, this.throwT)) : stance ? 0.42 + 0.15 * power : 0.5 + 0.2 * ss(0, 0.3, rise);
    this.fx.dim.value += (dim - this.fx.dim.value) * ease;
    this.fx.vignette.value = Math.min(0.8, this.fx.dim.value * 0.85);
    this.fx.subject.value = x.camera.position.distanceTo(this.at) + BLOCK;
    const tear = rise >= TEAR ? Math.exp(-(rise - TEAR) * 40) * 0.035 : 0;
    const go = this.throwT >= 0 ? Math.exp(-this.throwT * 22) * 0.14 : 0;
    this.fx.flashTint.value.set(1, 0.78, 0.5);
    this.fx.flash.value = Math.max(tear, go);
  }

  // ---------------------------------------------------------------- the ant

  private lift(view: BugView, rise: number, power: number, seconds: number): void {
    const pose = view.pose;
    const r = view.species.radius;
    const held = ss(0.9, 1, rise);
    pose.weight = ss(0, 0.1, rise);
    pose.brace = pose.weight;
    pose.stoop = 1 - ss(0.3, 0.6, rise);
    // (its knees give under the weight, then it pushes it up)
    const sag = this.sag(rise);
    // (it strains as it tears it out; its legs shake under it once it holds it)
    const strain = ss(0.1, TEAR, rise) * (1 - ss(TEAR, TEAR + 0.04, rise));
    // (up, it has it: the shaking settles to a slow breath, the head up)
    const up = ss(SAG + SAG_DOWN + SAG_UP, 1, rise);
    pose.quake = Math.max(strain * 0.8, ss(0.4, 0.7, rise) * (0.55 + 0.45 * sag) * (1 - 0.65 * up) + 0.3 * power * held);
    const shake = held * (0.03 * Math.sin(seconds * 31) + 0.018 * Math.sin(seconds * 17.3)) + strain * 0.04 * Math.sin(seconds * 47);
    pose.lean = shake + 0.7 * power * held + 0.12 * sag;
    pose.sink = 0.45 * sag;
    // (the head goes down with the strain, its eyes screwed up; up again once it holds it)
    pose.look = 0.3 * held + 0.32 * up - 0.45 * sag - 0.2 * strain;
    this.squint = Math.min(1, 0.85 * sag + 0.7 * strain);
    pose.sway = 0;
    pose.spread = 0;
    pose.fold = 0;
    pose.tie = 0;
    // the block: worked loose in the hole, torn out, held before it, swung up over its head
    const b = this.local;
    if (rise < TEAR) {
      const k = ss(0.06, TEAR, rise);
      b.set(0.05 * Math.sin(seconds * 23) * strain, -1.45 + 0.45 * k, 2.5);
    } else if (rise < 0.32) {
      const k = ss(TEAR, 0.32, rise);
      b.set(0, -1.0 + 1.1 * k, 2.5 - 0.15 * k);
    } else {
      const k = ss(0.32, SAG, rise);
      // (an arc: up in front, then back over it)
      const a = (1 - k) * (1 - k);
      const m = 2 * k * (1 - k);
      const c = k * k;
      b.set(0, 0.1 * a + 3.3 * m + OVERHEAD * c, 2.35 * a + 2.0 * m);
    }
    b.y -= 0.6 * sag;
    // (charged: drawn back over its shoulders)
    b.y -= 0.3 * power * held;
    b.z -= 1.2 * power * held;
    b.y += shake * 0.6 + 0.06 * up * Math.sin(seconds * 15);
    // its front legs on the block: on its sides in front, under it overhead, raised high
    const under = ss(0.4, 0.85, rise);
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
    pose.quake = 0;
    pose.sink = 0;
    pose.stoop = 0.75 * ss(0, 0.25, k) * (1 - ss(0.45, 0.9, k));
    pose.lean = -0.55 * ss(0, 0.2, k);
    pose.look = 0.3 * (1 - ss(0, 0.4, k));
    const f = ss(0, 0.18, k);
    pose.grip.set(0.6, 1.85 - 1.3 * f, 0.2 + 2.0 * f).divideScalar(r);
    pose.nock.set(-0.6, 1.85 - 1.3 * f, 0.2 + 2.0 * f).divideScalar(r);
    if (k >= 1) this.rest(view);
  }

  private rest(view: BugView): void {
    const pose = view.pose;
    pose.weight = 0;
    pose.brace = 0;
    pose.stoop = 0;
    pose.lean = 0;
    pose.quake = 0;
    pose.sink = 0;
  }
}
