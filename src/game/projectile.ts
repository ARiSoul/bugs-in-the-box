import { DT, KILL_Y, PHYSICS, type Bug, type Physics } from './bug';
import { surfaceDistance, type TerrainField } from './field';
import { rot, rotate2 } from './math';
import type { Weapon } from './weapons';

/** Collision radius of every projectile. */
export const PROJECTILE_RADIUS = 0.3;
/** The shooter cannot be hit by its own projectile during its first ticks (it starts next to it). */
const OWNER_GRACE_TICKS = 8;
/** Largest move per substep: keeps fast shells from skipping through thin walls. */
const MAX_SUBSTEP = 0.3;
const MAX_SUBSTEPS = 12;

export type ProjectileResult = 'fly' | 'explode' | 'lost';

const n = new Float64Array(3);
/** An egg sac rolling: how big it is against the ground, and how hard it must meet a wall to bounce off it (units/s). */
export const ROLL_RADIUS = 0.6;
const ROLL_WALL = 3;
/** A rolling sac slower than this (units/s), past its first ticks, has stopped. */
const ROLL_STOP = 0.8;
const ROLL_TICKS = 600;
/** A rolling sac steered: how fast it turns (radians a second, at full turn), on the ground only. */
export const ROLL_TURN = 2.2;

/**
 * The turn (-1, 0 or 1, as a player's) that steers a rolling sac towards (x, z): the way it rolls turned to it, on the level.
 * The computer steers by it, as it plays and as it thinks a bowl over.
 */
export function steerRoll(p: Projectile, x: number, z: number): -1 | 0 | 1 {
  const dx = x - p.x;
  const dz = z - p.z;
  const cross = p.vx * dz - p.vz * dx;
  const dot = p.vx * dx + p.vz * dz;
  const l = Math.sqrt((p.vx * p.vx + p.vz * p.vz) * (dx * dx + dz * dz));
  if (l < 1e-6 || (dot > 0 && cross * cross < 0.0025 * l * l)) return 0;
  return cross > 0 ? 1 : -1;
}

/** A flying shot. Same determinism rules as Bug: fixed tick, + - * / sqrt only. */
export class Projectile {
  x = 0;
  y = 0;
  z = 0;
  px = 0;
  py = 0;
  pz = 0;
  vx = 0;
  vy = 0;
  vz = 0;
  age = 0;
  resting = false;
  /** A rolling sac: how far it has rolled (units), and whether it is on the ground now. */
  rolled = 0;
  rolling = false;
  /** A rolling sac: the turn it is steered by this tick (-1..1, as a player's; positive from x towards z). */
  steer = 0;
  /** Bugs it passes through without bursting (a rolling sac: its own side). */
  friends: readonly Bug[] = [];
  /** A sneeze's dribble: ticks it sits where it comes down, fizzing, before it goes off (0: at once); whether it sits now. */
  sputter = 0;
  sitting = false;

  constructor(
    readonly id: number,
    readonly weapon: Weapon,
    readonly owner: Bug | null,
    /** The numbers of motion it flies by (its match's). */
    readonly physics: Readonly<Physics> = PHYSICS,
  ) {}

  launch(x: number, y: number, z: number, vx: number, vy: number, vz: number): this {
    this.x = this.px = x;
    this.y = this.py = y;
    this.z = this.pz = z;
    this.vx = vx;
    this.vy = vy;
    this.vz = vz;
    this.age = 0;
    this.resting = false;
    this.rolled = 0;
    this.rolling = false;
    this.sitting = false;
    return this;
  }

  /**
   * Advance one tick under gravity and wind (wind is an acceleration). Shells (and webs) explode on the first
   * contact with terrain or a bug; grenades bounce off terrain and explode when the fuse runs out.
   * On 'explode' the projectile sits at the explosion point.
   */
  step(field: TerrainField, windX: number, windZ: number, bugs: readonly Bug[], strictBounds = false): ProjectileResult {
    const w = this.weapon;
    this.px = this.x;
    this.py = this.y;
    this.pz = this.z;
    this.age++;
    if (w.kind === 'sac') return this.roll(field, bugs, strictBounds);
    if (w.kind === 'grenade' && this.age >= w.fuseTicks) return 'explode';
    if (this.sitting) return --this.sputter <= 0 ? 'explode' : 'fly';

    this.vx += windX * w.windFactor * DT;
    this.vy -= this.physics.gravity * w.gravityFactor * DT;
    this.vz += windZ * w.windFactor * DT;

    const dx = this.vx * DT;
    const dy = this.vy * DT;
    const dz = this.vz * DT;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    let steps = len > MAX_SUBSTEP ? Math.ceil(len / MAX_SUBSTEP) : 1;
    if (steps > MAX_SUBSTEPS) steps = MAX_SUBSTEPS;
    for (let s = 0; s < steps; s++) {
      this.x += dx / steps;
      this.y += dy / steps;
      this.z += dz / steps;
      if (w.kind !== 'grenade') {
        if (field.sample(this.x, this.y, this.z) < PROJECTILE_RADIUS) {
          if (this.sputter <= 0) return 'explode';
          // (a dribble: it sits where it came down, a moment)
          this.x -= dx / steps;
          this.y -= dy / steps;
          this.z -= dz / steps;
          this.vx = this.vy = this.vz = 0;
          this.sitting = true;
          return 'fly';
        }
        if (this.touched(bugs) !== null) return 'explode';
      } else if (this.bounceOffTerrain(field)) {
        break; // velocity changed: finish this tick from the bounce point
      }
    }

    const m = strictBounds ? 0 : 20;
    if (this.y < KILL_Y || this.x < -m || this.z < -m || this.x > field.W + m || this.z > field.D + m) return 'lost';
    if (strictBounds && this.y > field.H) {
      // (the top of the map: it goes no higher, and gravity brings it back down)
      this.y = field.H;
      if (this.vy > 0) this.vy = 0;
    }
    return 'fly';
  }

  /**
   * An egg sac's tick: bowled along the ground, it rolls (no wind). Its first tick its way is laid flat along what its owner
   * stands on (only which way, and how hard, are aimed). On the ground it loses speed (`rub`) and keeps to it, down slopes
   * with gravity; off an edge it falls; a wall met hard sends it back. It bursts ('explode') on the first bug not of its
   * side, or where its thread runs out, or once it stops.
   */
  private roll(field: TerrainField, bugs: readonly Bug[], strictBounds: boolean): ProjectileResult {
    const w = this.weapon;
    if (this.age === 1) {
      const o = this.owner;
      const ux = o ? o.nx : 0;
      const uy = o ? o.ny : 1;
      const uz = o ? o.nz : 0;
      const sp = Math.sqrt(this.vx * this.vx + this.vy * this.vy + this.vz * this.vz);
      const vn = this.vx * ux + this.vy * uy + this.vz * uz;
      let fx = this.vx - ux * vn;
      let fy = this.vy - uy * vn;
      let fz = this.vz - uz * vn;
      const fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
      if (fl > 1e-6) {
        fx /= fl;
        fy /= fl;
        fz /= fl;
        this.vx = fx * sp;
        this.vy = fy * sp;
        this.vz = fz * sp;
      }
    }
    this.vy -= this.physics.gravity * w.gravityFactor * DT;
    const dx = this.vx * DT;
    const dy = this.vy * DT;
    const dz = this.vz * DT;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    let steps = len > MAX_SUBSTEP ? Math.ceil(len / MAX_SUBSTEP) : 1;
    if (steps > MAX_SUBSTEPS) steps = MAX_SUBSTEPS;
    this.rolling = false;
    for (let s = 0; s < steps; s++) {
      const sx = this.x;
      const sy = this.y;
      const sz = this.z;
      this.x += this.vx * DT / steps;
      this.y += this.vy * DT / steps;
      this.z += this.vz * DT / steps;
      const d = surfaceDistance(field, this.x, this.y, this.z, n);
      if (d < ROLL_RADIUS) {
        // (on the ground, or against a wall: out of it, and what went into it is gone, or sent back if it met it hard)
        const p = ROLL_RADIUS - d;
        this.x += n[0] * p;
        this.y += n[1] * p;
        this.z += n[2] * p;
        const vn = this.vx * n[0] + this.vy * n[1] + this.vz * n[2];
        if (vn < 0) {
          const back = vn < -ROLL_WALL ? -vn * w.bounce : 0;
          this.vx += n[0] * (back - vn);
          this.vy += n[1] * (back - vn);
          this.vz += n[2] * (back - vn);
        }
        // (what holds it up is under it, not a wall or a ceiling)
        if (n[1] > 0.3) this.rolling = true;
      }
      const ex = this.x - sx;
      const ey = this.y - sy;
      const ez = this.z - sz;
      this.rolled += Math.sqrt(ex * ex + ey * ey + ez * ez);
      for (const b of bugs) {
        if (!b.alive || b === this.owner || this.friends.includes(b)) continue;
        const bx = b.x - this.x;
        const by = b.y - this.y;
        const bz = b.z - this.z;
        const r = b.species.radius + ROLL_RADIUS;
        if (bx * bx + by * by + bz * bz < r * r) return 'explode';
      }
      if (this.rolled >= (w.thread ?? 0)) return 'explode';
    }
    // (rolling: it loses speed to the ground, and turns the way it is steered)
    const sp = Math.sqrt(this.vx * this.vx + this.vy * this.vy + this.vz * this.vz);
    if (this.rolling && this.steer !== 0) {
      const h = Math.sqrt(this.vx * this.vx + this.vz * this.vz);
      if (h > 1e-6) {
        rotate2(this.vx / h, this.vz / h, this.steer * ROLL_TURN * DT);
        this.vx = rot[0] * h;
        this.vz = rot[1] * h;
      }
    }
    if (this.rolling) {
      const lose = (w.rub ?? 0) * DT;
      const k = sp > lose ? (sp - lose) / sp : 0;
      this.vx *= k;
      this.vy *= k;
      this.vz *= k;
    }
    if ((this.age > 20 && this.rolling && sp < ROLL_STOP) || this.age >= ROLL_TICKS) return 'explode';
    const m = strictBounds ? 0 : 20;
    if (this.y < KILL_Y || this.x < -m || this.z < -m || this.x > field.W + m || this.z > field.D + m) return 'lost';
    return 'fly';
  }

  /** The bug it touches, if any (never its owner right after the shot). */
  touched(bugs: readonly Bug[]): Bug | null {
    for (const b of bugs) {
      if (!b.alive || (b === this.owner && this.age <= OWNER_GRACE_TICKS)) continue;
      const ex = b.x - this.x;
      const ey = b.y - this.y;
      const ez = b.z - this.z;
      const r = b.species.radius + PROJECTILE_RADIUS;
      if (ex * ex + ey * ey + ez * ez < r * r) return b;
    }
    return null;
  }

  /** Returns true if it touched the terrain (and bounced or came to rest). */
  private bounceOffTerrain(field: TerrainField): boolean {
    const d = surfaceDistance(field, this.x, this.y, this.z, n);
    if (d >= PROJECTILE_RADIUS) {
      this.resting = false;
      return false;
    }
    const p = PROJECTILE_RADIUS - d;
    this.x += n[0] * p;
    this.y += n[1] * p;
    this.z += n[2] * p;
    const vn = this.vx * n[0] + this.vy * n[1] + this.vz * n[2];
    if (vn < 0) {
      // split into normal and tangential parts: reflect the first, rub the second
      const tx = this.vx - n[0] * vn;
      const ty = this.vy - n[1] * vn;
      const tz = this.vz - n[2] * vn;
      const bn = -vn * this.weapon.bounce;
      const f = this.physics.shotBounce;
      this.vx = tx * f + n[0] * bn;
      this.vy = ty * f + n[1] * bn;
      this.vz = tz * f + n[2] * bn;
    }
    const sp = this.vx * this.vx + this.vy * this.vy + this.vz * this.vz;
    if (sp < this.physics.shotRest * this.physics.shotRest) {
      this.vx = this.vy = this.vz = 0;
      this.resting = true;
    }
    return true;
  }
}
