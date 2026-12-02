import { PIECE, SPAN, SPANS, toPiece } from './build';
import { surfaceDistance } from './field';
import { tagsOf, wordFor } from './reactions';
import { Flock, FLOCK_TICKS, steerFlock, type FlockInput } from './flock';
import { ITEM_KINDS, type Item, type ItemKind } from './items';
import { createRng } from '../terrain/noise';
import { Bug, BUOY_HEIGHT, DT, type BugInput } from './bug';
import { BALLOON_WIND, blastShare, BURST_AT, fromBalloon, SKILL_FULL, CHARGE_TICKS, COMB_EDGE, COMB_FLAT, galeDirection, GALE_LIFT, galeSpeed, GLIDE_PULL, GLIDE_RISE, GLIDE_SINK, GRIP_LIFT, launch, LIFT_HIGH, marked, MIN_POWER, NO_INPUT, broodTargets, pullSwing, startSwing, swingDamage, SWING_BITE, SWING_RISE, SWING_TICKS, type Column, type Match, type MatchInput, type Place, type Swing, type Unit } from './match';
import { rot, rotate2 } from './math';
import { Projectile, steerRoll } from './projectile';
import { WEAPONS, type Weapon } from './weapons';
import { RULE } from './tuning';

/**
 * A computer opponent. Like a player, it only gives the match one input per tick: it looks at the state, tries shots
 * in its head (the same `Projectile` and `Bug` code the match runs), walks to a better place if it finds none, aims,
 * charges and lets go, then takes cover. Pure and deterministic (seeded): the same match, the same turns. Its work is
 * spread over the ticks, a few tried shots each.
 */

export interface Skill {
  readonly id: string;
  readonly label: string;
  /** How far off its aim is: to the side and up (radians, most), the charge (ticks, most), a marked spot (units, most). */
  readonly yaw: number;
  readonly pitch: number;
  readonly charge: number;
  readonly mark: number;
  /** How often it thinks of its special attack when it is loaded (0..1), and of its other choices than the best one it found. */
  readonly special: number;
  readonly whim: number;
  /** Arcs tried per target. */
  readonly arcs: number;
  /** How much it likes a joke (the gags' worth to it, and how often it puts a decoy down): an easy one plays them more. */
  readonly gag: number;
}

export const SKILLS: readonly Skill[] = [
  { id: 'easy', label: 'computer, easy', yaw: 0.16, pitch: 0.11, charge: 8, mark: 9, special: 0.3, whim: 0.45, arcs: 8, gag: 1.6 },
  { id: 'normal', label: 'computer, normal', yaw: 0.07, pitch: 0.05, charge: 3, mark: 5, special: 0.6, whim: 0.2, arcs: 14, gag: 1.15 },
  { id: 'hard', label: 'computer, hard', yaw: 0.008, pitch: 0.006, charge: 0, mark: 1.5, special: 0.9, whim: 0, arcs: 24, gag: 1 },
];

/** Tried shots and paths per tick; ticks it looks round before it thinks, and at its aim before it lets go. */
const TRIES = 10;
const LOOK_TICKS = 50;
const HOLD_TICKS = 14;
/** With less than this left of the turn (ticks) it takes what it has. */
const HURRY = 7 * 60;
/** A shot is worth taking from here at this score (points of damage, see `harmScore`). */
const GOOD = 22;
const KILL = 25;
/** What hurts its own side counts this many times. */
const OWN = 1.6;
/** What a grip is worth beyond its harm: it cannot miss. */
const GRIP_SURE = 8;
/** And a pounce: it cannot miss either, and it lands where it can bite again later. */
const POUNCE_SURE = 14;
/** What a shot is worth for each enemy it leaves held in honey. */
const HELD = 10;
/** What setting an enemy in caramel is worth (beyond its burn): a turn it skips. */
const SET = 30;
const normal = new Float64Array(3);
const WALKS = 4;
/** How long a tried shot flies at most; how long it walks at most (ticks, in three steps). */
const FLIGHT = 260;
/**
 * A balloon on an enemy: worth this much by itself (its turn spent up there), and then what its fall does; where it
 * comes down is looked at as the match will have it: carried by this turn's wind this long (ticks), then let fall.
 */
const BALLOON_BASE = 6;
const BALLOON_DRIFT = 900;
const BALLOON_FALL = 300;
/**
 * What sneezes in an enemy's next turn are worth, each enemy; more if its side's special is loaded (a sneeze spoils the
 * charge); and what a sneeze would do to it where it stands (thrown back off an edge, a fall), by the odds it faces that
 * way then; followed this long (ticks).
 */
const POLLEN_WORTH = 13;
const POLLEN_LOADED = 6;
const SNEEZE_ODDS = 0.5;
const SNEEZE_FLIGHT = 150;
/** How often, with an enemy that would walk to it, it puts a decoy box down (times its taste for a joke); how near a box it puts one by. */
const DECOY_MOOD = 0.45;
const DECOY_BY = 7;
/** An egg sac bowled: the turns either way it tries (radians), and how much harder than just enough. */
const ROLLS: readonly (readonly [number, number])[] = [[0, 1.15], [0, 1.5], [0.06, 1.3], [-0.06, 1.3], [0.12, 1.4], [-0.12, 1.4], [0, 2]];
/** ...and a rolled egg sac (it rolls a while). */
const ROLL_FLIGHT = 600;
const WALK_STEP = 40;
/** How often a spider would rather hold one than hurt it; falling faster than this (units a second) it takes its thread. */
/** How far it goes for a box (ticks), and with how much of its turn left (ticks). */
const FETCH = 330;
const FETCH_TIME = 14 * 60;
const WEB_MOOD = 0.22;
/** How often it thinks of a wall, and of hiding; how near an enemy that sees it must be for a wall. */
const WALL_MOOD = 0.3;
const HIDE_MOOD = 0.5;
const WALL_NEAR = 45;
const FALLS = 12;
/** Burst: the aims it tries; what a better place must be better by to be worth one; how long it may take to land (ticks). */
const BURST_AIMS = [0.3, 0.55];
/** Burrows it thinks of: charged this many ticks (short, half, long); what one must be better by; how much nearer it counts. */
const DIGS = [8, 36, 72];
const DIG_COST = 9;
const DIG_NEAR = 6;
/** Ticks it lets a bug it put at a tunnel's far end settle, in its head. */
const SETTLE = 40;
const BURROW_AT = WEAPONS.findIndex((w) => w.kind === 'burrow');
/** How long it follows a bug a gale throws, in its head, to see if it falls off the map; how much higher than straight at it it tries. */
const GALE_FLIGHT = 200;
const GALE_UPS = [-0.02, 0.18, 0.34];
/** A Silk Swing: the heights it shoots its thread at (the sine of the aim), the ticks it tries letting go at (0: it holds on), and how long it follows its flight after. */
const SWING_UPS = [0.45, 0.6, 0.72, 0.84, 0.94];
const SWING_LETGO = [12, 20, 28, 36, 46, 58, 72, 90, 110];
const SWING_AFTER = 200;
/** The ways round from straight at an enemy it shoots its thread (radians), and how near a swing held on to must come to an enemy for letting go to be tried. */
const SWING_YAWS = [0, -0.3, 0.3, -0.6, 0.6];
const SWING_NEAR = 9;
/** From a place it could walk to, a swing held on to is followed this long (ticks): its first sweep. */
const SPOT_SWING = 150;
/** What a spiderling's venom in an enemy is worth, beside its bite. */
const VENOM_WORTH = 4;
const BURST_COST = 10;
const BURST_NEAR = 8;
const LANDS = 300;
/** A bridge: how much nearer to an enemy its far end must be. */
const BRIDGE_GAIN = 6;
const LONG = SPANS * SPAN;
/** It turns this fast (radians a tick). */
const TURN = 0.045;
const COS45 = 0.7071067811865476;
const WAYS: readonly (readonly [number, number])[] = [[1, 0], [COS45, COS45], [0, 1], [-COS45, COS45], [-1, 0], [-COS45, -COS45], [0, -1], [COS45, -COS45]];

interface Plan {
  weapon: number;
  fx: number;
  fz: number;
  aimH: number;
  aimV: number;
  /** Ticks of charge. */
  charge: number;
  score: number;
  target: number;
  mark: [number, number, number] | null;
  /** A Silk Swing: the tick it lets go at (none: it holds on till its time is up). */
  release?: number;
}

/** A place it could walk to: which way, for how long. */
interface Spot {
  bug: Bug;
  wx: number;
  wz: number;
  ticks: number;
  best: number;
  /** Not walked to: a burst gets it there, with this aim (along, up). */
  burst?: readonly [number, number];
  /** Not walked to: a tunnel gets it there, dug this way, charged for this many ticks. */
  dig?: number;
}

type State = 'look' | 'wall' | 'bridge' | 'flown' | 'fetch' | 'think' | 'spots' | 'walk' | 'aim' | 'charge' | 'dug' | 'done';

const fly: FlockInput = { turn: 0, up: 0, faceX: 0, faceZ: 0, pitch: 0 };
const dir = new Float64Array(3);
/** A burrow's way, in its head. */
const tunnel: number[] = [];
const vel = new Float64Array(3);
const step: BugInput = { move: 0, turn: 0, jump: false, run: false, faceX: 0, faceZ: 0 };

export class Brain {
  private readonly out: MatchInput = { ...NO_INPUT };
  private rng: () => number = createRng(1);
  private turn = -1;
  private state: State = 'look';
  private timer = 0;
  private walks = 0;
  private plans: Plan[] = [];
  private plan: Plan | null = null;
  private tuned = false;
  private queue: (() => void)[] = [];
  private spots: Spot[] = [];
  private walkTo: Spot | null = null;
  private hidden: Spot | null = null;
  private hiding = false;
  /** A shot that hurts nobody but comes down nearest to an enemy: it clears the way. And where the last tried one came down. */
  private clearing: Plan | null = null;
  private nearest = 0;
  private readonly end = new Float64Array(3);
  private specials = false;
  /** Its class's skill thought of this turn (a mend, a scent: before the shot). */
  private skilled = false;
  /** What holding an enemy in a web is worth to it this turn. */
  private webWorth = 0;
  private match: Match | null = null;
  /** It means to build a wall, or to hide if it finds nothing good to shoot at. */
  private walls = false;
  private hides = false;
  /** Getting away: a burst this way. A bridge it means to build. */
  private away: readonly [number, number] | null = null;
  private building: Place | null = null;
  private readonly pieces: number[] = [];

  constructor(
    readonly skill: Skill,
    private readonly seed: number,
  ) {}

  /** What it does this tick (reused: read it, do not keep it). Call it only while it is its turn. */
  /** What it does this tick; dizzy, it knows its turn keys are the wrong way round (and turns them back). */
  next(match: Match): Readonly<MatchInput> {
    const o = this.tick(match);
    if (match.dizzyLeft(match.activeUnit.id) <= 0) return o;
    Object.assign(this.dazed, o);
    this.dazed.turn = o.turn === 0 ? 0 : (-o.turn as -1 | 1);
    return this.dazed;
  }
  private readonly dazed: MatchInput = { ...NO_INPUT };

  private tick(match: Match): Readonly<MatchInput> {
    const o = this.out;
    o.move = o.turn = o.aim = 0;
    o.faceX = o.faceZ = 0;
    o.jump = o.run = o.fire = false;
    o.weapon = -1;
    o.item = -1;
    o.pitch = 0;
    o.mark = null;
    o.place = null;
    this.match = match;
    if (match.turnNumber !== this.turn) this.reset(match);
    const u = match.activeUnit;
    if (!u.bug.alive) return o;
    // (a spider that falls takes hold of its thread)
    if (u.bug.species.flight && !u.bug.grounded && !u.bug.flying && u.bug.breath > 0 && u.bug.vy < -FALLS && u.bug.airTicks % 12 === 0) o.jump = true;
    if (u.bug.species.silk && !u.bug.grounded && !u.bug.thread && u.bug.vy < -FALLS && u.bug.airTicks % 12 === 0) o.jump = true;
    if (match.phase === 'flight') {
      if (match.swing) this.ride(match.swing);
      else if (match.flock) this.pilot(match, match.flock, u);
      else if (match.column) this.steer(match, match.column, u);
      else if (match.projectiles[0]?.weapon.kind === 'sac') this.roll(match, match.projectiles[0], u);
      else if (match.retreatTicks > 0) this.hide(match, u);
      return o;
    }
    // (under a balloon of its own, in its turn: it may shoot from up there, or pop it)
    const aloft = match.balloons.has(u.id) && !u.bug.grounded;
    if (match.phase !== 'aim' || (!u.bug.grounded && !aloft && this.state !== 'walk' && this.state !== 'fetch')) return o;
    if (aloft && this.state === 'look') {
      if (--this.timer <= 0) this.think(match, u);
      return o;
    }
    switch (this.state) {
      case 'look':
        if (this.timer === LOOK_TICKS) this.useKept(match, u);
        if (--this.timer <= 0 && !this.preSkill(match, u) && !this.seekBox(match, u) && !this.seekWall(match, u)) this.think(match, u);
        break;
      case 'wall':
        this.wall(match, u);
        break;
      case 'bridge':
        this.lay(match, u);
        break;
      case 'flown':
        // (landed: from here, then)
        this.think(match, u);
        break;
      case 'dug':
        // (out at the far end, on its feet: from here, then)
        if (match.underground === null && u.bug.grounded) this.think(match, u);
        break;
      case 'fetch':
        this.fetch(match, u);
        break;
      case 'think':
      case 'spots':
        this.work();
        if (this.queue.length === 0) this.decide(match, u);
        break;
      case 'walk':
        this.walk(match, u);
        break;
      case 'aim':
        this.aim(match, u);
        break;
      case 'charge':
        this.charge(match);
        break;
      default:
        break;
    }
    return o;
  }

  private reset(match: Match): void {
    this.turn = match.turnNumber;
    this.rng = createRng(this.seed * 7919 + match.turnNumber * 104729 + 13);
    this.state = 'look';
    this.timer = LOOK_TICKS;
    this.walks = 0;
    this.plan = null;
    this.hidden = null;
    this.hiding = false;
    this.away = null;
    this.building = null;
    this.specials = this.rng() < this.skill.special;
    this.skilled = false;
    this.walls = this.rng() < WALL_MOOD;
    this.hides = this.rng() < HIDE_MOOD;
    this.webWorth = this.rng() < WEB_MOOD ? 24 : 12;
  }

  /** An item its team keeps, if now is the time for one. */
  private useKept(match: Match, u: Unit): void {
    if (match.usedItem) return;
    const bag = match.bag[u.team];
    const hurt = u.bug.health < u.bug.maxHealth * 0.65;
    const k: ItemKind | '' = hurt && bag.patch ? 'patch' : bag.overclock && !u.boost ? 'overclock' : bag.fuse && !u.fuse ? 'fuse' : '';
    if (k !== '') this.out.item = ITEM_KINDS.indexOf(k);
  }

  private work(): void {
    for (let k = 0; k < TRIES && this.queue.length > 0; k++) (this.queue.pop() as () => void)();
  }

  // ---------------------------------------------------------------- shots, tried

  /** Queue every shot worth a try from where it stands. */
  private think(match: Match, u: Unit): void {
    this.state = 'think';
    this.plans = [];
    this.clearing = null;
    this.nearest = 1e9;
    this.queue = [];
    this.tuned = false;
    const bugs = match.units.map((q) => q.bug);
    const enemies = this.enemies(match, u);
    const aloft = match.balloons.has(u.id) && !u.bug.grounded;
    WEAPONS.forEach((w, index) => {
      if (!match.canUse(u, index) || (w.sceneTicks > 0 && !this.specials)) return;
      // (under a balloon: only a plain shot goes)
      if (aloft && !fromBalloon(w)) return;
      // (not a shot: what builds, hides or digs is thought of on its own; a burrow, as a way somewhere)
      if (w.kind === 'tunnel' || w.kind === 'trap' || w.kind === 'wall' || w.kind === 'bridge' || w.kind === 'shelter' || w.kind === 'burrow' || w.kind === 'mend' || w.kind === 'scent' || w.kind === 'wire' || w.kind === 'dragline' || w.kind === 'dead' || w.kind === 'ward' || w.kind === 'glide' || w.kind === 'heal' || w.kind === 'alarm' || w.kind === 'hum') return;
      if (marked(w)) {
        for (const e of enemies) this.queue.push(() => this.tryMark(match, u, w, index, e));
      } else if (w.kind === 'flock') {
        for (const e of enemies) this.queue.push(() => this.tryFlock(match, u, index, e));
      } else if (w.kind === 'column') {
        for (const e of enemies) this.queue.push(() => this.tryColumn(match, u, index, e));
      } else if (w.kind === 'gale') {
        for (const e of enemies) this.queue.push(() => this.tryGale(match, u, w, index, e));
      } else if (w.kind === 'melee') {
        for (const e of enemies) this.queue.push(() => this.tryGrip(match, u, w, index, e));
      } else if (w.kind === 'pounce') {
        for (const e of enemies) this.queue.push(() => this.tryPounce(match, u, w, index, e));
      } else if (w.kind === 'sac') {
        for (const e of enemies) for (let k = 0; k < ROLLS.length; k++) this.queue.push(() => this.tryRoll(match, u, bugs, w, index, e, k));
      } else if (w.kind === 'swing') {
        for (const e of enemies) for (const yaw of SWING_YAWS) this.queue.push(() => this.trySwing(match, u, w, index, e, yaw));
      } else if (w.kind === 'balloon' || w.kind === 'pollen') {
        // (a balloon: the nearest enemy only, a few ways: it is a joke, not worth long thought)
        const e = enemies[0];
        const n = Math.max(1, this.skill.arcs >> 1);
        if (e) for (let k = 0; k < n; k++) this.queue.push(() => this.tryArc(match, u, u.bug, bugs, w, index, e, k / n, this.plans));
      } else {
        for (const e of enemies) for (let k = 0; k < this.skill.arcs; k++) this.queue.push(() => this.tryArc(match, u, u.bug, bugs, w, index, e, k / this.skill.arcs, this.plans));
      }
    });
  }

  private enemies(match: Match, u: Unit): Unit[] {
    const b = u.bug;
    const d = (q: Unit): number => (q.bug.x - b.x) * (q.bug.x - b.x) + (q.bug.y - b.y) * (q.bug.y - b.y) + (q.bug.z - b.z) * (q.bug.z - b.z);
    // (one playing dead is passed by)
    return match.units.filter((q) => q.team !== u.team && q.bug.alive && q.bug.health > 0 && !match.playingDead(q)).sort((p, q) => d(p) - d(q) || p.id - q.id);
  }

  /**
   * An egg sac bowled at the enemy `e`: along the ground at it (turned a little either way, as `ROLLS[k]` has it), as hard
   * as it takes to roll that far and a little more; then see where it goes.
   */
  private tryRoll(match: Match, u: Unit, bugs: readonly Bug[], w: Weapon, index: number, e: Unit, k: number): number {
    const b = u.bug;
    const [turn, more] = ROLLS[k];
    // (its way laid along what it stands on)
    let dx = e.bug.x - b.x;
    let dy = e.bug.y - b.y;
    let dz = e.bug.z - b.z;
    const vn = dx * b.nx + dy * b.ny + dz * b.nz;
    dx -= b.nx * vn;
    dy -= b.ny * vn;
    dz -= b.nz * vn;
    const far = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (far < 1e-6) return -1e9;
    rotate2(dx / far, dz / far, turn);
    dx = rot[0] * far;
    dz = rot[1] * far;
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    dx /= l;
    dy /= l;
    dz /= l;
    // (rubbing all the way: speed² = 2 · rub · way)
    const speed = Math.sqrt(2 * (w.rub ?? 1) * (far + 1) * more);
    const charge = Math.round((speed / w.maxSpeed) * CHARGE_TICKS);
    if (charge > CHARGE_TICKS * match.chargeCap(u)) return -1e9;
    const plan: Plan = { weapon: index, fx: 0, fz: 0, aimH: 1, aimV: 0, charge: Math.max(charge, Math.ceil(MIN_POWER * CHARGE_TICKS)), score: 0, target: e.id, mark: null };
    if (!toAim(b, dx, dy, dz, plan)) return -1e9;
    plan.score = this.shotScore(match, u, b, bugs, w, dx, dy, dz, plan.charge, e.bug);
    if (plan.score > 0) this.plans.push(plan);
    return plan.score;
  }

  /** The arc that takes time `part` (of what it may take) to the target: aim and charge it, and see where it goes. */
  private tryArc(match: Match, u: Unit, b: Bug, bugs: readonly Bug[], w: Weapon, index: number, e: Unit, part: number, plans: Plan[]): number {
    const gx = match.windX * w.windFactor;
    const gy = -match.physics.gravity * w.gravityFactor;
    const gz = match.windZ * w.windFactor;
    const out = b.species.radius + 0.5;
    const tx = e.bug.x;
    const ty = e.bug.y - (w.kind === 'grenade' ? e.bug.species.radius * 0.5 : 0);
    const tz = e.bug.z;
    // (a lifted block leaves from over its back)
    const up = w.kind === 'lift' ? b.species.radius + LIFT_HIGH : 0;
    let ox = b.x + b.nx * up;
    let oy = b.y + b.ny * up;
    let oz = b.z + b.nz * up;
    const far = Math.sqrt((tx - ox) * (tx - ox) + (ty - oy) * (ty - oy) + (tz - oz) * (tz - oz));
    const least = far / w.maxSpeed;
    const time = least * 1.02 + part * part * (least + (w.kind === 'arrow' ? 0.4 : 2.2)) + 0.05;
    let speed = 0;
    // (twice: the shot leaves from beside the bug, the way it points)
    for (let k = 0; k < 2; k++) {
      vel[0] = (tx - ox) / time - 0.5 * gx * time;
      vel[1] = (ty - oy) / time - 0.5 * gy * time;
      vel[2] = (tz - oz) / time - 0.5 * gz * time;
      speed = Math.sqrt(vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2]);
      if (speed < 1e-6) return -1e9;
      ox = b.x + (vel[0] / speed) * out + b.nx * up;
      oy = b.y + (vel[1] / speed) * out + b.ny * up;
      oz = b.z + (vel[2] / speed) * out + b.nz * up;
    }
    const charge = Math.round((speed / w.maxSpeed) * CHARGE_TICKS);
    // (held in honey, it cannot charge all the way)
    if (charge > CHARGE_TICKS * match.chargeCap(u) || charge < Math.ceil(MIN_POWER * CHARGE_TICKS)) return -1e9;
    const plan: Plan = { weapon: index, fx: 0, fz: 0, aimH: 1, aimV: 0, charge, score: 0, target: e.id, mark: null };
    if (!toAim(b, vel[0] / speed, vel[1] / speed, vel[2] / speed, plan)) return -1e9;
    plan.score = this.shotScore(match, u, b, bugs, w, vel[0] / speed, vel[1] / speed, vel[2] / speed, charge);
    if (plan.score > 0) plans.push(plan);
    else if (plan.score === 0 && plans === this.plans && w.kind === 'shell') {
      const [x, y, z] = this.end;
      const d = Math.sqrt((x - tx) * (x - tx) + (y - ty) * (y - ty) + (z - tz) * (z - tz));
      const own = Math.sqrt((x - b.x) * (x - b.x) + (y - b.y) * (y - b.y) + (z - b.z) * (z - b.z));
      if (d < this.nearest && own > w.blastRadius * 2.5) {
        this.nearest = d;
        this.clearing = plan;
      }
    }
    return plan.score;
  }

  /** What a shot this way, charged this long, does. */
  private shotScore(match: Match, u: Unit, b: Bug, bugs: readonly Bug[], w: Weapon, dx: number, dy: number, dz: number, charge: number, steerTo: Bug | null = null): number {
    const speed = Math.max(MIN_POWER, charge / CHARGE_TICKS) * w.maxSpeed;
    const out = b.species.radius + 0.5;
    const up = w.kind === 'lift' ? b.species.radius + LIFT_HIGH : 0;
    const p = new Projectile(0, w, b, match.physics).launch(b.x + dx * out + b.nx * up, b.y + dy * out + b.ny * up, b.z + dz * out + b.nz * up, dx * speed, dy * speed, dz * speed);
    if (w.kind === 'sac') p.friends = match.units.filter((q) => q.team === u.team).map((q) => q.bug);
    for (let n = 0; n < (w.kind === 'sac' ? ROLL_FLIGHT : FLIGHT); n++) {
      // (a bowled sac steered at its enemy as it rolls, as it will be)
      if (steerTo) p.steer = steerRoll(p, steerTo.x, steerTo.z);
      const r = p.step(match.field, match.windX, match.windZ, bugs, match.options.strictBounds === true);
      // (a curtain of silk catches it)
      if (w.kind !== 'arrow' && match.curtainAt(p, u.team)) return -1;
      if (r === 'lost') return -1;
      if (r === 'fly') continue;
      for (const s of match.structures)
        if (s.team === u.team && wordFor(w.id, s.weapon.id) !== '')
          for (let i = 0; i < s.pieces.length; i += PIECE) if (toPiece(s.pieces, i, p.x, p.y, p.z, dir) < w.blastRadius * 0.7) return -1;
      this.end[0] = p.x;
      this.end[1] = p.y;
      this.end[2] = p.z;
      if (w.kind === 'arrow') {
        const hit = p.touched(bugs);
        const v = hit ? match.units.find((q) => q.bug === hit) : undefined;
        if (!v) return -1;
        return this.harmScore(u, v, Math.round(w.damage * Math.min(1, Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz) / w.maxSpeed)));
      }
      if (w.kind === 'sac') return this.broodScore(match, u, w, p.x, p.y, p.z);
      // (pollen over enemies: each will sneeze in its turn; over its own side, as bad)
      if (w.kind === 'pollen') {
        let score = 0;
        for (const q of match.units) {
          const qb = q.bug;
          if (!qb.alive || q.cover || match.sneezy.has(q.id)) continue;
          const d2 = (qb.x - p.x) * (qb.x - p.x) + (qb.y - p.y) * (qb.y - p.y) + (qb.z - p.z) * (qb.z - p.z);
          if (d2 > w.coverRadius * w.coverRadius) continue;
          if (q.team === u.team) score -= POLLEN_WORTH;
          else score += (POLLEN_WORTH + (match.skill[q.team] >= SKILL_FULL ? POLLEN_LOADED : 0) + SNEEZE_ODDS * this.sneezeHarm(match, u, q)) * this.skill.gag;
        }
        return score > 0 ? score : -1;
      }
      // (a balloon on an enemy: up it goes, the wind carrying it, and down it comes when it pops: off the map, at best)
      if (w.kind === 'balloon') {
        const hit = p.touched(bugs);
        const v = hit ? match.units.find((q) => q.bug === hit) : undefined;
        if (!v || v.team === u.team || match.balloons.has(v.id) || v.cover) return -1;
        return this.balloonScore(match, u, v) * this.skill.gag;
      }
      if (w.kind === 'web') {
        // (held for some turns: worth a little)
        let s = 0;
        for (const q of match.units) {
          if (!q.bug.alive || q.bug.species.silk || q.web >= 0) continue;
          const d2 = (q.bug.x - p.x) * (q.bug.x - p.x) + (q.bug.y - p.y) * (q.bug.y - p.y) + (q.bug.z - p.z) * (q.bug.z - p.z);
          if (d2 < w.webRadius * w.webRadius) s += q.team === u.team ? -20 : this.webWorth;
          if (q !== u && d2 < (q.bug.species.radius + 0.8) * (q.bug.species.radius + 0.8)) s += this.harmScore(u, q, w.damage);
        }
        return s;
      }
      return this.blastScore(match, u, b, w, p.x, p.y, p.z);
    }
    return -1;
  }

  /**
   * An egg sac burst at (x, y, z): what its brood would take, shared out as the match shares it; a spiderling sent far
   * may not get there in time, so it counts the less the further; and a little for the venom.
   */
  private broodScore(match: Match, u: Unit, w: Weapon, x: number, y: number, z: number): number {
    const targets = broodTargets(match.units, u.team, x, y, z, w.coverRadius, w.brood ?? 0);
    const harm = new Map<number, number>();
    for (const t of targets) {
      if (t < 0) continue;
      const q = match.units[t].bug;
      const d = Math.sqrt((q.x - x) * (q.x - x) + (q.y - y) * (q.y - y) + (q.z - z) * (q.z - z));
      harm.set(t, (harm.get(t) ?? 0) + w.damage * (1 - (0.55 * d) / w.coverRadius));
    }
    let s = 0;
    for (const [t, h] of harm) s += this.harmScore(u, match.units[t], Math.round(h)) + VENOM_WORTH;
    return s;
  }

  private blastScore(match: Match, u: Unit, at: Bug, w: Weapon, x: number, y: number, z: number): number {
    let s = 0;
    // (fire on its own honey: the enemies it holds are set in caramel, burnt, and skip a turn)
    if (tagsOf(w.id).includes('fire'))
      for (const h of match.webs) {
        if (!h.honey || h.hardened || h.paste !== u.team) continue;
        const reach = w.blastRadius + h.radius * 0.6;
        if ((h.x - x) * (h.x - x) + (h.y - y) * (h.y - y) + (h.z - z) * (h.z - z) >= reach * reach) continue;
        for (const q of match.units) if (q.team !== u.team && q.bug.alive && q.web === h.id && !h.freed?.includes(q.id)) s += this.harmScore(u, q, match.tuning.get(RULE.caramelBurn)) + SET;
      }
    for (const q of match.units) {
      if (!q.bug.alive) continue;
      s += this.harmScore(u, q, Math.round(w.damage * blastShare(q === u ? at : q.bug, x, y, z, w)));
    }
    let fx = x;
    let fy = y;
    let fz = z;
    const hit = new Set<Unit>();
    for (let k = 0; k < w.arcs; k++) {
      let best: Unit | null = null;
      let bestD = w.arcRange * w.arcRange;
      for (const q of match.units) {
        const b = q === u ? at : q.bug;
        if (!q.bug.alive || hit.has(q)) continue;
        const d2 = (b.x - fx) * (b.x - fx) + (b.y - fy) * (b.y - fy) + (b.z - fz) * (b.z - fz);
        if (d2 < bestD) {
          bestD = d2;
          best = q;
        }
      }
      if (!best) break;
      hit.add(best);
      s += this.harmScore(u, best, w.arcDamage);
      const b = best === u ? at : best.bug;
      fx = b.x;
      fy = b.y;
      fz = b.z;
    }
    return s;
  }

  /** A balloon tied to `v` now: carried by this turn's wind a while, then let fall; what its fall does to it (off the map: all). */
  private balloonScore(match: Match, u: Unit, v: Unit): number {
    const f = new Bug(v.bug.species);
    f.copy(v.bug);
    f.buoyant = true;
    f.buoyTop = f.y + BUOY_HEIGHT;
    step.move = step.turn = step.faceX = step.faceZ = 0;
    step.jump = step.run = false;
    const k = BALLOON_WIND * DT;
    for (let n = 0; n < BALLOON_DRIFT && f.alive; n++) {
      f.vx += match.windX * k;
      f.vz += match.windZ * k;
      f.step(match.field, step);
    }
    if (f.alive) {
      f.buoyant = false;
      f.vx = f.vy = f.vz = 0;
      const fall = this.landing(match, f, BALLOON_FALL);
      if (f.alive) return BALLOON_BASE + this.harmScore(u, v, fall);
    }
    return BALLOON_BASE + this.harmScore(u, v, v.bug.health);
  }

  /** A sneeze of `q`'s where it stands, the way it faces now: what its throw and its fall would do (off the map: all). */
  private sneezeHarm(match: Match, u: Unit, q: Unit): number {
    const f = new Bug(q.bug.species);
    f.copy(q.bug);
    const s = match.tuning.get(RULE.sneeze);
    f.push(-f.fx * s, s * 0.8, -f.fz * s);
    step.move = step.turn = step.faceX = step.faceZ = 0;
    step.jump = step.run = false;
    const fall = this.landing(match, f, SNEEZE_FLIGHT);
    return this.harmScore(u, q, f.alive ? fall : q.bug.health);
  }

  /** `f` let fall (or thrown) for up to `ticks`: the harm of its landing, as the match's own fall has it. */
  private landing(match: Match, f: Bug, ticks: number): number {
    let fall = 0;
    for (let n = 0; n < ticks && f.alive; n++) {
      f.step(match.field, step);
      if (f.justLanded) {
        if (f.lastImpact > match.tuning.get(RULE.fallSafe)) fall = Math.round((f.lastImpact - match.tuning.get(RULE.fallSafe)) * match.tuning.get(RULE.fallDamage));
        break;
      }
    }
    return fall;
  }

  /** Whether its balloon popped now would let it down alive, and not too hurt (a fall that takes no more than half). */
  private falls(match: Match, u: Unit): boolean {
    const f = new Bug(u.bug.species);
    f.copy(u.bug);
    f.buoyant = false;
    f.vx = f.vy = f.vz = 0;
    step.move = step.turn = step.faceX = step.faceZ = 0;
    step.jump = step.run = false;
    const fall = this.landing(match, f, BALLOON_FALL);
    return f.alive && f.grounded && match.dealt(u, fall) < u.bug.health * 0.5;
  }

  /** What hurting unit `q` by `harm` is worth. */
  private harmScore(u: Unit, q: Unit, harm: number): number {
    harm = this.match ? this.match.dealt(q, harm) : harm;
    if (harm <= 0 || q.bug.health <= 0) return 0;
    const kills = harm >= q.bug.health && !q.shell;
    const s = Math.min(harm, q.bug.health) + (kills ? KILL : 0);
    return q.team === u.team ? -s * OWN : s;
  }

  private tryMark(match: Match, u: Unit, w: Weapon, index: number, e: Unit): void {
    const b = e.bug;
    const r = b.species.radius;
    const x = b.x - b.nx * r;
    const y = b.y - b.ny * r;
    const z = b.z - b.nz * r;
    const d2 = (x - u.bug.x) * (x - u.bug.x) + (y - u.bug.y) * (y - u.bug.y) + (z - u.bug.z) * (z - u.bug.z);
    if (!b.grounded || d2 > w.markRange * w.markRange * 0.96) return;
    // (a comb falls straight down: on ground that faces up; it hurts less at its edge, and its honey holds them)
    const comb = w.kind === 'comb';
    if (comb && b.ny < COMB_FLAT) return;
    const edge = comb ? 1 - COMB_EDGE : 0.6;
    let score = 0;
    const at = { x, y, z, nx: b.nx, ny: b.ny, nz: b.nz };
    for (const q of match.units) {
      if (q.team === u.team || !q.bug.alive) continue;
      if (comb) {
        const d = match.combReach(at, q, w.coverRadius);
        if (d >= 0) score += this.harmScore(u, q, Math.round(w.damage * (1 - (edge * d) / w.coverRadius)));
        const dw = Math.sqrt((q.bug.x - x) * (q.bug.x - x) + (q.bug.y - y) * (q.bug.y - y) + (q.bug.z - z) * (q.bug.z - z));
        if (dw < w.webRadius) score += HELD;
        continue;
      }
      const d = Math.max(0, Math.sqrt((q.bug.x - x) * (q.bug.x - x) + (q.bug.y - y) * (q.bug.y - y) + (q.bug.z - z) * (q.bug.z - z)) - q.bug.species.radius);
      if (d < w.coverRadius) score += this.harmScore(u, q, Math.round(w.damage * (1 - (edge * d) / w.coverRadius)));
    }
    // (a comb: let go up the wind of where it is to land, on ground there that it may be marked on, and that lands it there)
    let mx = x;
    let my = y;
    let mz = z;
    if (comb) {
      const [ox, oz] = match.combDrift();
      mx = x - ox;
      mz = z - oz;
      if ((mx - u.bug.x) * (mx - u.bug.x) + (y - u.bug.y) * (y - u.bug.y) + (mz - u.bug.z) * (mz - u.bug.z) > w.markRange * w.markRange * 0.96) return;
      const down = match.field.raycast(mx, y + 3, mz, 0, -1, 0, 6);
      if (down < 0) return;
      // (the ground there, and that it faces up enough to be marked)
      my = y + 3 - down;
      surfaceDistance(match.field, mx, my, mz, normal);
      if (normal[1] < COMB_FLAT) return;
      const land = match.combLanding({ x: mx, y: my, z: mz, nx: normal[0], ny: normal[1], nz: normal[2] });
      if (!land || (land.x - x) * (land.x - x) + (land.y - y) * (land.y - y) + (land.z - z) * (land.z - z) > 2.25) return;
    }
    this.plans.push({ weapon: index, fx: u.bug.fx, fz: u.bug.fz, aimH: u.aimH, aimV: u.aimV, charge: 0, score: score * 0.9, target: e.id, mark: [mx, my, mz] });
  }

  /** Could it fly there? It tries, in its head. */
  private tryFlock(match: Match, u: Unit, index: number, e: Unit): void {
    const b = u.bug;
    const dx = e.bug.x - b.x;
    const dz = e.bug.z - b.z;
    const l = Math.sqrt(dx * dx + dz * dz);
    if (l < 1e-3) return;
    const f = new Flock(b.x + (dx / l) * 2.6, b.y + 2, b.z + (dz / l) * 2.6, []).aim(dx / l, 0.35, dz / l);
    // (its own side does not stop it)
    for (let n = 0; n < FLOCK_TICKS; n++) {
      // (a thought every so often, as when it flies)
      if (n % 10 === 0) steerFlock(f, match.field, e.bug.x, e.bug.y, e.bug.z, fly);
      const end = f.step(match.field, fly, [e.bug]);
      if (!end) continue;
      if (end === 'bug') this.plans.push({ weapon: index, fx: dx / l, fz: dz / l, aimH: 0.94, aimV: 0.34, charge: 0, score: this.harmScore(u, e, 58) * 0.9, target: e.id, mark: null });
      return;
    }
  }

  private tryColumn(match: Match, u: Unit, index: number, e: Unit): void {
    const b = u.bug;
    let fx = e.bug.x - b.x;
    let fz = e.bug.z - b.z;
    const l = Math.sqrt(fx * fx + fz * fz);
    if (l < 1e-3) return;
    fx /= l;
    fz /= l;
    const h = match.columnHead(u);
    h.fx = fx;
    h.fz = fz;
    for (let n = 0; n < 350; n++) {
      steerTo(h, e.bug);
      h.step(match.field, step);
      if (!h.alive || h.airTicks > 50) return;
      const r = e.bug.species.radius + 1.5;
      if ((h.x - e.bug.x) * (h.x - e.bug.x) + (h.y - e.bug.y) * (h.y - e.bug.y) + (h.z - e.bug.z) * (h.z - e.bug.z) > r * r) continue;
      this.plans.push({ weapon: index, fx, fz, aimH: u.aimH, aimV: u.aimV, charge: CHARGE_TICKS, score: this.harmScore(u, e, 75) * 0.9, target: e.id, mark: null });
      return;
    }
  }

  /**
   * A gale aimed at enemy `e`, at a few heights (higher throws higher, over an edge, while the cone still takes it in):
   * who it throws, in its head; one that falls off the map counts as killed, the others by the little it hurts.
   */
  private tryGale(match: Match, u: Unit, w: Weapon, index: number, e: Unit, b: Bug = u.bug, plans: Plan[] = this.plans): number {
    const ex = e.bug.x - b.x;
    const ey = e.bug.y - b.y;
    const ez = e.bug.z - b.z;
    const l = Math.sqrt(ex * ex + ey * ey + ez * ez);
    if (l < 1e-3 || l > w.reach) return 0;
    let best: Plan | null = null;
    for (const up of GALE_UPS) {
      let dx = ex / l;
      let dy = ey / l + up;
      let dz = ez / l;
      const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
      dx /= dl;
      dy /= dl;
      dz /= dl;
      const p: Plan = { weapon: index, fx: b.fx, fz: b.fz, aimH: u.aimH, aimV: u.aimV, charge: 0, score: 0, target: e.id, mark: null };
      const probe = new Bug(b.species);
      probe.copy(b);
      // (its aim as the match will read it: from the bug turned that way)
      if (!toAim(probe, dx, dy, dz, p)) continue;
      probe.fx = p.fx;
      probe.fz = p.fz;
      galeDirection(probe, p.aimH, p.aimV, dir);
      const hits = match.galeHits(u, w, dir, b);
      if (hits.length === 0) continue;
      let px = dir[0];
      let py = dir[1] + GALE_LIFT;
      let pz = dir[2];
      const pl = Math.sqrt(px * px + py * py + pz * pz) || 1;
      px /= pl;
      py /= pl;
      pz /= pl;
      for (const { unit: q, f } of hits) {
        const speed = galeSpeed(w, f);
        const flown = new Bug(q.bug.species);
        flown.copy(q.bug);
        flown.push(px * speed, py * speed, pz * speed);
        step.move = step.turn = step.faceX = step.faceZ = 0;
        step.jump = step.run = false;
        // (and the landing: what hits the ground too fast hurts, as the match's own fall does)
        let fall = 0;
        for (let n = 0; n < GALE_FLIGHT && flown.alive; n++) {
          flown.step(match.field, step);
          if (flown.justLanded && flown.lastImpact > match.tuning.get(RULE.fallSafe)) fall = Math.max(fall, Math.round((flown.lastImpact - match.tuning.get(RULE.fallSafe)) * match.tuning.get(RULE.fallDamage)));
        }
        p.score += this.harmScore(u, q, flown.alive ? w.damage + fall : q.bug.health + w.damage);
      }
      if (!best || p.score > best.score) best = p;
    }
    if (best) plans.push(best);
    return best ? best.score : 0;
  }

  /** A grip of an enemy right beside it: turned to it, bitten, and thrown over its back (where it lands too, as a gale's). */
  private tryGrip(match: Match, u: Unit, w: Weapon, index: number, e: Unit): void {
    const b = u.bug;
    const dx = e.bug.x - b.x;
    const dy = e.bug.y - b.y;
    const dz = e.bug.z - b.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const l = Math.sqrt(dx * dx + dz * dz);
    if (e.cover || l < 0.3 || d > b.species.radius + e.bug.species.radius + w.reach - 0.2) return;
    const p: Plan = { weapon: index, fx: dx / l, fz: dz / l, aimH: u.aimH, aimV: u.aimV, charge: 0, score: 0, target: e.id, mark: null };
    const push = w.push ?? 0;
    let fall = 0;
    let alive = true;
    if (e.web < 0) {
      const flown = new Bug(e.bug.species);
      flown.copy(e.bug);
      if (match.gripHold(u, e, dir)) {
        flown.x = dir[0];
        flown.y = dir[1];
        flown.z = dir[2];
        flown.vx = flown.vy = flown.vz = 0;
      }
      flown.push(-p.fx * push, GRIP_LIFT, -p.fz * push);
      step.move = step.turn = step.faceX = step.faceZ = 0;
      step.jump = step.run = false;
      for (let n = 0; n < GALE_FLIGHT && flown.alive; n++) {
        flown.step(match.field, step);
        if (flown.justLanded && flown.lastImpact > match.tuning.get(RULE.fallSafe)) fall = Math.max(fall, Math.round((flown.lastImpact - match.tuning.get(RULE.fallSafe)) * match.tuning.get(RULE.fallDamage)));
        if (flown.justLanded) break;
      }
      alive = flown.alive;
    }
    p.score = this.harmScore(u, e, alive ? w.damage + fall : e.bug.health + w.damage);
    // (a sure blow: no wind, no miss, no blast of its own so near)
    if (p.score > 0) {
      p.score += GRIP_SURE;
      this.plans.push(p);
    }
  }

  /** A pounce at an enemy before it: turned to it, the match finds it there (in its cone, nothing between), and it bites. */
  private tryPounce(match: Match, u: Unit, w: Weapon, index: number, e: Unit): void {
    const b = u.bug;
    const dx = e.bug.x - b.x;
    const dz = e.bug.z - b.z;
    const l = Math.sqrt(dx * dx + dz * dz);
    if (l < 0.3 || l > w.reach + b.species.radius + e.bug.species.radius - 0.5 || e.cover) return;
    const p: Plan = { weapon: index, fx: dx / l, fz: dz / l, aimH: u.aimH, aimV: u.aimV, charge: 0, score: 0, target: e.id, mark: null };
    // (as the match will see it: turned that way)
    const fx = b.fx;
    const fz = b.fz;
    const hx = b.hx;
    const hz = b.hz;
    b.fx = b.hx = p.fx;
    b.fz = b.hz = p.fz;
    const q = match.pounceTarget(u, w);
    b.fx = fx;
    b.fz = fz;
    b.hx = hx;
    b.hz = hz;
    if (q !== e) return;
    p.score = this.harmScore(u, e, w.damage);
    if (p.score > 0) {
      p.score += POUNCE_SURE;
      this.plans.push(p);
    }
  }

  /**
   * A Silk Swing at enemy `e`, turned `yaw` (radians) from straight at it: its thread shot up that way at a few heights;
   * each swing played out in its head with the match's own (the first enemy it comes to is bitten, by its speed), held on
   * to; where that passes near an enemy, let go of at a few times too. The best, if any bites.
   */
  private trySwing(match: Match, u: Unit, w: Weapon, index: number, e: Unit, yaw: number, from: Bug = u.bug, plans: Plan[] = this.plans, limit = SWING_TICKS): number {
    const b = from;
    if (u.web >= 0) return 0;
    const ex = e.bug.x - b.x;
    const ez = e.bug.z - b.z;
    const l = Math.sqrt(ex * ex + ez * ez);
    if (l < 1e-3 || l > w.reach * 1.5) return 0;
    rotate2(ex / l, ez / l, yaw);
    const fx = rot[0];
    const fz = rot[1];
    const was = [b.fx, b.fz, b.hx, b.hz];
    let best: Plan | null = null;
    for (const up of SWING_UPS) {
      // (where the match would find its hold: turned that way, aimed that high, as `Match.swingAt` does)
      b.fx = b.hx = fx;
      b.fz = b.hz = fz;
      const aimH = Math.sqrt(1 - up * up);
      b.direction(aimH, up, dir);
      b.fx = was[0];
      b.fz = was[1];
      b.hx = was[2];
      b.hz = was[3];
      const t = match.field.raycast(b.x, b.y, b.z, dir[0], dir[1], dir[2], w.reach);
      if (t < b.species.radius + 1.5 || dir[1] * t < SWING_RISE) continue;
      const at = [b.x + dir[0] * t, b.y + dir[1] * t, b.z + dir[2] * t];
      // (held on to first: where it bites, or how near it comes to one)
      const held = this.swingOut(match, u, at, 0, fx, fz, b, limit);
      const tries = held.unit ? [0] : held.near < SWING_NEAR ? SWING_LETGO : [];
      for (const release of tries) {
        const hit = release === 0 ? held : this.swingOut(match, u, at, release, fx, fz, b, limit);
        if (!hit.unit) continue;
        const score = this.harmScore(u, hit.unit, Math.round(swingDamage(w.damage, hit.speed))) * 0.9;
        if (score > 0 && (!best || score > best.score)) best = { weapon: index, fx, fz, aimH, aimV: up, charge: 0, score, target: hit.unit.id, mark: null, release };
      }
    }
    if (best) plans.push(best);
    return best ? best.score : 0;
  }

  /**
   * A swing from its hold at `at`, let go of at tick `release` (0: never), played out: the enemy it bites first, and how
   * fast it went then (none: it bites nobody); and how near it came to an enemy (beyond both bodies).
   */
  private swingOut(match: Match, u: Unit, at: readonly number[], release: number, fx: number, fz: number, from: Bug = u.bug, limit = SWING_TICKS): { unit: Unit | null; speed: number; near: number } {
    const probe = new Bug(u.bug.species);
    probe.copy(from);
    probe.fx = fx;
    probe.fz = fz;
    const s: Swing = startSwing(probe, u.id, at, match.field);
    step.move = step.turn = step.faceX = step.faceZ = 0;
    step.jump = step.run = false;
    const g = match.physics.gravity;
    const last = release > 0 ? Math.min(release, SWING_TICKS) + SWING_AFTER : Math.min(limit, SWING_TICKS + SWING_AFTER);
    let near = 1e9;
    // (as the match sets it out: on its thread in the tick it is shot)
    pullSwing(probe, s, 0, 0, g);
    probe.step(match.field, step);
    for (let n = 1; n <= last; n++) {
      if (n > 3 && probe.grounded) break;
      if (!s.free && (n === release || n >= SWING_TICKS)) s.free = true;
      if (!s.free) pullSwing(probe, s, 0, 0, g);
      else s.speed = Math.sqrt(probe.vx * probe.vx + probe.vy * probe.vy + probe.vz * probe.vz);
      if (n > 3)
        for (const q of match.units) {
          if (q.team === u.team || !q.bug.alive) continue;
          const dx = q.bug.x - probe.x;
          const dy = q.bug.y - probe.y;
          const dz = q.bug.z - probe.z;
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz) - probe.species.radius - q.bug.species.radius;
          if (d <= SWING_BITE) return { unit: q, speed: s.speed, near: 0 };
          if (d < near) near = d;
        }
      probe.step(match.field, step);
      if (!probe.alive) break;
    }
    return { unit: null, speed: 0, near };
  }

  /** On its swing: it lets go when it meant to. */
  private ride(s: Swing): void {
    const at = this.plan?.release ?? 0;
    if (!s.free && at > 0 && s.went >= at) this.out.fire = true;
  }

  /** Whether a glide this way would land it alive, nearer `e`: the match's own glide, played out on a copy (the wind as it is now). */
  private glidesSafe(match: Match, u: Unit, w: Weapon, dx: number, dz: number, e: Unit): boolean {
    const g = new Bug(u.bug.species);
    g.copy(u.bug);
    g.grounded = false;
    g.vx = dx * w.maxSpeed;
    g.vy = GLIDE_RISE;
    g.vz = dz * w.maxSpeed;
    step.move = step.turn = step.faceX = step.faceZ = 0;
    step.jump = step.run = false;
    const wx = match.windX;
    const wz = match.windZ;
    const ticks = Math.round((w.reach / w.maxSpeed) * 60);
    for (let n = 0; n < ticks + 240 && g.alive; n++) {
      if (n < ticks) {
        g.vx = dx * w.maxSpeed + wx * w.windFactor;
        g.vz = dz * w.maxSpeed + wz * w.windFactor;
        g.vy += match.physics.gravity * (1 / 60) * (1 - GLIDE_PULL);
        if (g.vy < -GLIDE_SINK) g.vy = -GLIDE_SINK;
      }
      g.step(match.field, step);
      if (g.grounded && n > 3) break;
    }
    if (!g.alive || !g.grounded || g.ny < 0.3) return false;
    const before = (e.bug.x - u.bug.x) * (e.bug.x - u.bug.x) + (e.bug.z - u.bug.z) * (e.bug.z - u.bug.z);
    const after = (e.bug.x - g.x) * (e.bug.x - g.x) + (e.bug.z - g.z) * (e.bug.z - g.z);
    return after < before - 100;
  }

  /**
   * Which way to face to put a decoy down (it lands `w.reach` before the bug): towards a real box near it first (the
   * decoy lies by it, where enemies come), else towards each enemy in turn; one an enemy would walk to (null: none).
   */
  private decoyWay(match: Match, u: Unit, w: Weapon): readonly [number, number] | null {
    const b = u.bug;
    const ways: [number, number][] = [];
    for (const it of match.items.list) {
      if (it.due > 0 || !it.resting || it.kind === 'decoy') continue;
      const dx = it.x - b.x;
      const dz = it.z - b.z;
      const l = Math.sqrt(dx * dx + dz * dz);
      if (l > 1 && l < DECOY_BY) ways.push([dx / l, dz / l]);
    }
    const enemies = this.enemies(match, u);
    for (const e of enemies) {
      const dx = e.bug.x - b.x;
      const dz = e.bug.z - b.z;
      const l = Math.sqrt(dx * dx + dz * dz);
      if (l > 8 && l < 38) ways.push([dx / l, dz / l]);
    }
    for (const [fx, fz] of ways) {
      const spot = { x: b.x + fx * w.reach, y: b.y, z: b.z + fz * w.reach } as Item;
      // (on ground before it, and an enemy that would get there walking, as it would to a box)
      if (match.field.sample(spot.x, spot.y - b.species.radius - 0.6, spot.z) > 0.4) continue;
      for (const e of enemies) {
        const dx = spot.x - e.bug.x;
        const dz = spot.z - e.bug.z;
        if (dx * dx + dz * dz < 38 * 38 && this.reaches(match, e, spot)) return [fx, fz];
      }
    }
    return null;
  }

  /** Whether it should play dead: it can, it is weak, and it has nothing good to shoot. */
  private weakDead(match: Match, u: Unit, best: number): boolean {
    const dead = WEAPONS.findIndex((w) => w.kind === 'dead');
    return dead >= 0 && match.canUse(u, dead) && u.bug.grounded && u.web < 0 && u.bug.health < u.bug.maxHealth * 0.4 && best < GOOD;
  }

  /** Before the shot: its class's skill, where it pays (a wall to mend; an enemy to mark). Once a turn. */
  private preSkill(match: Match, u: Unit): boolean {
    if (this.skilled) return false;
    this.skilled = true;
    const b = u.bug;
    const p: Plan = { weapon: -1, fx: b.fx, fz: b.fz, aimH: u.aimH, aimV: u.aimV, charge: 0, score: 0, target: -1, mark: null };
    WEAPONS.forEach((w, index) => {
      if (p.weapon >= 0 || (!w.cls && w.kind !== 'decoy') || !match.canUse(u, index)) return;
      // (a decoy box where an enemy would walk to it, as it walks to boxes: by a real box near it, else the way the
      // enemy would come; now and then, a joke on it)
      if (w.kind === 'decoy' && b.grounded && match.turnNumber > 2 && this.rng() < DECOY_MOOD * this.skill.gag) {
        const way = this.decoyWay(match, u, w);
        if (way) {
          p.weapon = index;
          p.fx = way[0];
          p.fz = way[1];
        }
      }
      if (w.kind === 'mend' && match.mendTarget(u, w)) p.weapon = index;
      // (a tripwire the way the nearest enemy would come, if it is near)
      if (w.kind === 'wire' && b.grounded) {
        const e = this.enemies(match, u)[0];
        const dx = e ? e.bug.x - b.x : 0;
        const dz = e ? e.bug.z - b.z : 0;
        const l = Math.sqrt(dx * dx + dz * dz);
        if (e && l > 4 && l < 30) {
          p.weapon = index;
          p.fx = dx / l;
          p.fz = dz / l;
        }
      }
      // (a forager: nectar for an ally that lost a good deal)
      if (w.kind === 'heal') {
        const q = match.shareWith(u, w);
        if (q && q.bug.maxHealth - q.bug.health >= 15) p.weapon = index;
      }
      // (a guard: the alarm, with an enemy near enough to be shot at this turn)
      if (w.kind === 'alarm') {
        const e = this.enemies(match, u)[0];
        if (e && (e.bug.x - b.x) * (e.bug.x - b.x) + (e.bug.z - b.z) * (e.bug.z - b.z) < 50 * 50) p.weapon = index;
      }
      // (a drone: an enemy right beside it is hummed away)
      if (w.kind === 'hum' && match.humOf(u, w).some((q) => q.team !== u.team && (q.bug.x - b.x) * (q.bug.x - b.x) + (q.bug.y - b.y) * (q.bug.y - b.y) + (q.bug.z - b.z) * (q.bug.z - b.z) < 25) && !match.humOf(u, w).some((q) => q.team === u.team)) p.weapon = index;
      // (a shield: it guards the ally nearest it, if there is one)
      if (w.kind === 'ward' && match.wardOf(u, w)) p.weapon = index;
      // (far from every enemy: a glide towards the nearest, where it would land on its feet, not off the map)
      if (w.kind === 'glide' && b.grounded) {
        const e = this.enemies(match, u)[0];
        const dx = e ? e.bug.x - b.x : 0;
        const dz = e ? e.bug.z - b.z : 0;
        const l = Math.sqrt(dx * dx + dz * dz);
        const q: Plan = { ...p };
        if (e && l > 40 && toAim(b, (dx / l) * 0.95, 0.3, (dz / l) * 0.95, q) && this.glidesSafe(match, u, w, dx / l, dz / l, e)) {
          p.weapon = index;
          p.fx = q.fx;
          p.fz = q.fz;
          p.aimH = q.aimH;
          p.aimV = q.aimV;
        }
      }
      // (far from every enemy: a dragline up and towards the nearest, if it holds somewhere nearer it)
      if (w.kind === 'dragline' && b.grounded) {
        const e = this.enemies(match, u)[0];
        const dx = e ? e.bug.x - b.x : 0;
        const dz = e ? e.bug.z - b.z : 0;
        const l = Math.sqrt(dx * dx + dz * dz);
        if (e && l > 36) {
          const q: Plan = { ...p, fx: dx / l, fz: dz / l };
          if (toAim(b, (dx / l) * 0.75, 0.66, (dz / l) * 0.75, q)) {
            const t = match.field.raycast(b.x, b.y, b.z, (dx / l) * 0.75, 0.66, (dz / l) * 0.75, w.reach);
            if (t > 6) {
              p.weapon = index;
              p.fx = q.fx;
              p.fz = q.fz;
              p.aimH = q.aimH;
              p.aimV = q.aimV;
            }
          }
        }
      }
      if (w.kind === 'scent') {
        // (the nearest enemy in its reach that it has not marked yet)
        for (const e of this.enemies(match, u)) {
          const dx = e.bug.x - b.x;
          const dy = e.bug.y - b.y;
          const dz = e.bug.z - b.z;
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (d > w.reach - 1 || d < 1e-3 || match.scented(u.team, e.id) || !toAim(b, dx / d, dy / d, dz / d, p)) continue;
          p.weapon = index;
          p.target = e.id;
          break;
        }
      }
    });
    if (p.weapon < 0) return false;
    this.plan = p;
    this.state = 'aim';
    this.timer = 6;
    this.tuned = true;
    return true;
  }

  // ---------------------------------------------------------------- what to do

  private decide(match: Match, u: Unit): void {
    // (under a balloon: a good shot from up there; else it pops it and thinks again on the ground, if the fall leaves it alive)
    if (match.balloons.has(u.id) && !u.bug.grounded) {
      const best = this.bestOf(this.plans);
      if (!best || best.score < GOOD) {
        if (this.falls(match, u)) {
          this.out.jump = true;
          this.state = 'flown';
          return;
        }
        if (!best) {
          this.state = 'done';
          return;
        }
      }
      this.choose(match, u);
      return;
    }
    if (this.state === 'spots') {
      this.walkTo = null;
      let best = this.bestOf(this.plans)?.score ?? 0;
      for (const s of this.spots)
        if (s.best > best + (s.burst ? BURST_COST : s.dig !== undefined ? DIG_COST : 4)) {
          best = s.best;
          this.walkTo = s;
        }
      // (nothing to shoot at from anywhere: at least nearer to the next enemy)
      const near = this.enemies(match, u)[0];
      if (best <= 0 && near) {
        const d = (b: Bug): number => Math.sqrt((b.x - near.bug.x) * (b.x - near.bug.x) + (b.y - near.bug.y) * (b.y - near.bug.y) + (b.z - near.bug.z) * (b.z - near.bug.z));
        let least = d(u.bug) - 2;
        for (const s of this.spots) {
          const far = d(s.bug) + (s.burst ? BURST_NEAR : s.dig !== undefined ? DIG_NEAR : 0);
          if (s.bug.ny >= 0.3 && far < least) {
            least = far;
            this.walkTo = s;
          }
        }
        // (no nearer by walking: a bridge, if it has one, over what is in the way)
        if (!this.walkTo && this.bridge(match, u, near)) return;
      }
      // (nor that: anywhere else it can stand)
      if (best <= 0 && !this.walkTo) {
        const open = this.spots.filter((s) => s.bug.ny >= 0.64 && !s.burst && s.dig === undefined);
        this.walkTo = open[Math.floor(this.rng() * open.length)] ?? null;
      }
      if (this.walkTo?.burst) {
        this.leap(this.walkTo, this.walkTo.burst);
        return;
      }
      if (this.walkTo?.dig !== undefined) {
        this.dig(u, this.walkTo, this.walkTo.dig);
        return;
      }
      if (this.walkTo) {
        this.state = 'walk';
        this.timer = this.walkTo.ticks;
        this.walks++;
        return;
      }
    } else {
      const best = this.bestOf(this.plans);
      // (a gale loaded and taken, and nobody in its reach from here: it looks for a place that brings one in, once)
      const sp = match.specialOf(u);
      const galeIdle = sp >= 0 && this.specials && (match.arsenal[sp].kind === 'gale' || match.arsenal[sp].kind === 'swing') && match.canUse(u, sp) && !this.plans.some((p) => p.weapon === sp) && this.walks === 0;
      // (weak, nothing good from here: it plays dead where it is, if it can, rather than go looking)
      if (this.weakDead(match, u, best ? best.score : 0)) {
        this.choose(match, u);
        return;
      }
      if ((!best || best.score < GOOD || galeIdle) && this.walks < WALKS && match.turnTicks > HURRY && u.web < 0) {
        this.seekSpots(match, u);
        return;
      }
    }
    this.choose(match, u);
  }

  private bestOf(plans: readonly Plan[]): Plan | null {
    let best: Plan | null = null;
    for (const p of plans) if (!best || p.score > best.score) best = p;
    return best;
  }

  /** The plan it goes with: the best one, or, on a whim, one not much worse; then its hand is not quite steady. */
  private choose(match: Match, u: Unit): void {
    const best = this.bestOf(this.plans);
    this.plan = best;
    if (best && this.rng() < this.skill.whim) {
      const fair = this.plans.filter((p) => p.score > best.score * 0.6);
      this.plan = fair[Math.floor(this.rng() * fair.length)] ?? best;
    }
    this.state = 'aim';
    this.timer = HOLD_TICKS;
    // (weak, and nothing good to shoot: it plays dead, if it can)
    if (this.weakDead(match, u, best ? best.score : 0)) {
      this.plan = { weapon: WEAPONS.findIndex((w) => w.kind === 'dead'), fx: u.bug.fx, fz: u.bug.fz, aimH: u.aimH, aimV: u.aimV, charge: 0, score: 0, target: -1, mark: null };
      this.tuned = true;
      return;
    }
    const cover = this.shelter(match, u, best ? best.score : 0);
    if (cover) {
      this.plan = cover;
      return;
    }
    if (!this.plan) {
      if (this.clearing) {
        // nothing to hit: it blows away what stands between
        this.plan = this.clearing;
        return;
      }
      // nothing at all: it digs towards the next enemy (not the hold under its own feet, on a wall)
      const e = this.enemies(match, u)[0];
      const iron = WEAPONS.findIndex((w) => w.kind === 'tunnel');
      if (!e || iron < 0 || u.bug.ny < 0.64) {
        this.state = 'done';
        return;
      }
      const p: Plan = { weapon: iron, fx: u.bug.fx, fz: u.bug.fz, aimH: u.aimH, aimV: u.aimV, charge: 0, score: 0, target: e.id, mark: null };
      const dx = e.bug.x - u.bug.x;
      const dy = e.bug.y - u.bug.y;
      const dz = e.bug.z - u.bug.z;
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      toAim(u.bug, dx / l, dy / l, dz / l, p);
      this.plan = p;
      return;
    }
    if (this.plan.mark) {
      const m = this.skill.mark;
      this.plan.mark = [this.plan.mark[0] + this.spread() * m, this.plan.mark[1], this.plan.mark[2] + this.spread() * m];
    }
  }

  /** -1..1, mostly near 0. */
  private spread(): number {
    return this.rng() - this.rng();
  }

  // ---------------------------------------------------------------- places

  /** Where it could walk to, and the shots from there. */
  private seekSpots(match: Match, u: Unit): void {
    this.state = 'spots';
    this.spots = [];
    this.queue = [];
    const enemies = this.enemies(match, u).slice(0, 2);
    for (const way of WAYS) {
      this.queue.push(() => {
        for (const s of this.walkWay(match, u, way[0], way[1], 5)) this.rate(match, u, s, enemies);
      });
      // (and where a tunnel would take it: an ant on the ground, with a burrow left this turn)
      if (BURROW_AT >= 0 && match.canUse(u, BURROW_AT) && u.bug.ny >= 0.64 && u.web < 0)
        for (const ticks of DIGS)
          this.queue.push(() => {
            const at = this.tunnelEnd(match, u, way[0], way[1], ticks);
            if (at) this.rate(match, u, { bug: at, wx: way[0], wz: way[1], ticks: 0, best: 0, dig: ticks }, enemies);
          });
      // (and where a burst would take it; the last one is kept for getting away)
      if (match.canBurst(u) && match.usesLeft(u.team, BURST_AT) > 1)
        for (const v of BURST_AIMS)
          this.queue.push(() => {
            const h = Math.sqrt(1 - v * v);
            const at = this.flight(match, u, way[0], way[1], h, v);
            if (at) this.rate(match, u, { bug: at, wx: way[0], wz: way[1], ticks: 0, best: 0, burst: [h, v] }, enemies);
          });
    }
  }

  /** A place it could get to: the shots from there. */
  private rate(match: Match, u: Unit, s: Spot, enemies: readonly Unit[]): void {
    this.spots.push(s);
    const bugs = match.units.map((q) => (q === u ? s.bug : q.bug));
    // (a gale, loaded and taken, from there: it reaches only what is near)
    const sp = match.specialOf(u);
    const gale = sp >= 0 && this.specials && match.arsenal[sp].kind === 'gale' && match.canUse(u, sp) ? match.arsenal[sp] : null;
    if (gale)
      for (const e of enemies)
        this.queue.push(() => {
          const score = this.tryGale(match, u, gale, sp, e, s.bug, []);
          if (score * 0.9 > s.best) s.best = score * 0.9;
        });
    // (a Silk Swing, loaded and taken, from there: straight at each enemy, its swing followed a short while)
    const swing = sp >= 0 && this.specials && match.arsenal[sp].kind === 'swing' && match.canUse(u, sp) ? match.arsenal[sp] : null;
    if (swing)
      for (const e of enemies)
        this.queue.push(() => {
          const score = this.trySwing(match, u, swing, sp, e, 0, s.bug, [], SPOT_SWING);
          if (score * 0.9 > s.best) s.best = score * 0.9;
        });
    for (const e of enemies)
      for (const index of [0, 1])
        for (let k = 0; k < 7; k++)
          this.queue.push(() => {
            const score = this.tryArc(match, u, s.bug, bugs, match.arsenal[index], index, e, k / 7, []);
            // (a shot that may change on the way counts less)
            if (score * 0.9 > s.best) s.best = score * 0.9;
          });
  }

  /** Where a burst this way, with this aim, sets it down, in its head (null: not on its feet, or not at all). */
  private flight(match: Match, u: Unit, wx: number, wz: number, aimH: number, aimV: number): Bug | null {
    const b = new Bug(u.bug.species);
    b.copy(u.bug);
    b.fx = wx;
    b.fz = wz;
    b.direction(aimH, aimV, dir);
    launch(b, dir[0], dir[1], dir[2]);
    step.move = step.turn = step.faceX = step.faceZ = 0;
    step.jump = step.run = false;
    for (let n = 0; n < LANDS; n++) {
      b.step(match.field, step);
      if (!b.alive) return null;
      if (n > 3 && b.grounded) return b.ny >= 0.5 && !match.units.some((q) => q !== u && q.bug.alive && near2(q.bug, b) < 9) ? b : null;
    }
    return null;
  }

  /** Off it goes: turned, aimed, and the burst. */
  private leap(s: Spot, aim: readonly [number, number]): void {
    this.plan = { weapon: BURST_AT, fx: s.wx, fz: s.wz, aimH: aim[0], aimV: aim[1], charge: 0, score: 0, target: -1, mark: null };
    this.state = 'aim';
    this.timer = 2;
    this.tuned = true;
    this.walks++;
  }

  /** Where a burrow dug this way, charged `ticks`, comes out, in its head: on its feet there (null: no way here, or no footing). */
  private tunnelEnd(match: Match, u: Unit, wx: number, wz: number, ticks: number): Bug | null {
    const probe = new Bug(u.bug.species);
    probe.copy(u.bug);
    probe.fx = probe.hx = wx;
    probe.fz = probe.hz = wz;
    probe.hy = 0;
    const p = match.burrowPath({ bug: probe }, ticks / CHARGE_TICKS, tunnel);
    if (p.length < 12) return null;
    const at = new Bug(u.bug.species);
    at.physics = match.physics;
    if (!at.drop(match.field, p[9], p[11], p[10] + 6)) return null;
    step.move = step.turn = step.faceX = step.faceZ = 0;
    step.jump = step.run = false;
    for (let n = 0; n < SETTLE; n++) {
      at.step(match.field, step);
      if (!at.alive) return null;
    }
    if (!at.grounded || at.ny < 0.5 || match.units.some((q) => q !== u && q.bug.alive && near2(q.bug, at) < 9)) return null;
    at.fx = wx;
    at.fz = wz;
    return at;
  }

  /** Down it goes: turned, and the burrow charged for its length; it thinks again where it comes out. */
  private dig(u: Unit, s: Spot, ticks: number): void {
    this.plan = { weapon: BURROW_AT, fx: s.wx, fz: s.wz, aimH: u.aimH, aimV: u.aimV, charge: ticks, score: 0, target: -1, mark: null };
    this.state = 'aim';
    this.timer = 2;
    this.tuned = true;
    this.walks++;
  }

  /** Walk this way in its head: the places it comes by, as long as the way is safe. */
  private walkWay(match: Match, u: Unit, wx: number, wz: number, legs: number): Spot[] {
    const b = new Bug(u.bug.species);
    b.copy(u.bug);
    step.run = true;
    const out: Spot[] = [];
    for (let n = 1; n <= legs * WALK_STEP; n++) {
      step.move = 1;
      step.turn = 0;
      step.jump = false;
      step.run = true;
      step.faceX = wx;
      step.faceZ = wz;
      b.step(match.field, step);
      if (!b.alive || b.airTicks > 22 || (b.justLanded && b.lastImpact > 12)) break;
      if (n % WALK_STEP !== 0 || !b.grounded) continue;
      // (not into another bug, not under a ceiling)
      if (b.ny < -0.5 || match.units.some((q) => q !== u && q.bug.alive && near2(q.bug, b) < 9)) continue;
      const at = new Bug(b.species);
      at.copy(b);
      out.push({ bug: at, wx, wz, ticks: n, best: 0 });
    }
    return out;
  }

  private walk(match: Match, u: Unit): void {
    const s = this.walkTo as Spot;
    if (--this.timer < 0 || match.turnTicks < HURRY) {
      if (!u.bug.grounded) return;
      this.think(match, u);
      return;
    }
    // (it turns first, and then walks)
    if (!this.turnTo(u.bug, s.wx, s.wz)) {
      this.timer++;
      return;
    }
    this.out.move = 1;
    this.out.run = true;
    this.out.faceX = s.wx;
    this.out.faceZ = s.wz;
  }

  /** Turn a little at a time towards (x, z) (unit); true: it faces there. */
  private turnTo(b: Bug, x: number, z: number): boolean {
    const dot = b.fx * x + b.fz * z;
    if (dot >= 1 - 0.5 * TURN * TURN) return true;
    rotate2(b.fx, b.fz, b.fx * z - b.fz * x >= 0 ? TURN : -TURN);
    this.out.faceX = rot[0];
    this.out.faceZ = rot[1];
    return false;
  }

  // ---------------------------------------------------------------- walls and shelters

  /** An enemy that could shoot straight at it: a wall before that one, and then it thinks of its own shot. */
  private seekWall(match: Match, u: Unit): boolean {
    const index = WEAPONS.findIndex((w) => w.kind === 'wall' && w.species === u.bug.species.id);
    const e = this.enemies(match, u)[0];
    if (!this.walls || !e || match.built || !match.canUse(u, index) || u.bug.ny < 0.8 || u.web >= 0) return false;
    const dx = e.bug.x - u.bug.x;
    const dy = e.bug.y - u.bug.y;
    const dz = e.bug.z - u.bug.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < 9 || d > WALL_NEAR || match.field.raycast(u.bug.x, u.bug.y + 0.5, u.bug.z, dx / d, dy / d, dz / d, d - 1.5) >= 0) return false;
    this.state = 'wall';
    this.timer = 150;
    this.foe = e;
    return true;
  }

  private foe: Unit | null = null;
  private wall(match: Match, u: Unit): void {
    const index = WEAPONS.findIndex((w) => w.kind === 'wall' && w.species === u.bug.species.id);
    const e = this.foe as Unit;
    const dx = e.bug.x - u.bug.x;
    const dz = e.bug.z - u.bug.z;
    const l = Math.sqrt(dx * dx + dz * dz) || 1;
    if (--this.timer < 0 || match.built || !match.canUse(u, index)) {
      this.think(match, u);
      return;
    }
    if (!this.turnTo(u.bug, dx / l, dz / l)) return;
    if (match.weapon !== index) this.out.weapon = index;
    else if (this.timer % 20 === 0) this.out.fire = true;
  }

  /** A bridge from where it stands, or from where it could walk to, whose far end is nearer to `e`: it means to lay that. */
  private bridge(match: Match, u: Unit, e: Unit): boolean {
    const index = WEAPONS.findIndex((w) => w.kind === 'bridge' && w.species === u.bug.species.id);
    if (index < 0 || match.built || !match.canUse(u, index) || u.web >= 0) return false;
    const w = WEAPONS[index];
    const t = e.bug;
    let least = Math.sqrt(near2(u.bug, t)) - BRIDGE_GAIN;
    this.building = null;
    for (const b of [u.bug, ...this.spots.filter((s) => !s.burst).map((s) => s.bug)]) {
      const r = b.species.radius;
      const x = b.x - b.nx * r;
      const y = b.y - b.ny * r;
      const z = b.z - b.nz * r;
      const dx = t.x - x;
      const dy = t.y - y;
      const dz = t.z - z;
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (l < 4) continue;
      const k = Math.min(LONG, l) / l;
      const place: Place = [x, y, z, dx * k, dy * k, dz * k];
      if (match.tryPlace(u, w, place, this.pieces) !== '') continue;
      const ex = x + dx * k - t.x;
      const ey = y + dy * k - t.y;
      const ez = z + dz * k - t.z;
      const far = Math.sqrt(ex * ex + ey * ey + ez * ez);
      if (far >= least) continue;
      least = far;
      this.building = place;
    }
    if (!this.building) return false;
    this.state = 'bridge';
    this.timer = 60;
    return true;
  }

  private lay(match: Match, u: Unit): void {
    const index = WEAPONS.findIndex((w) => w.kind === 'bridge' && w.species === u.bug.species.id);
    if (--this.timer < 0 || match.built || !this.building) {
      // (laid, or it could not: it thinks again, and may walk over it)
      this.walks++;
      this.think(match, u);
      return;
    }
    if (match.weapon !== index) this.out.weapon = index;
    else this.out.place = this.building;
  }

  /** Its way of hiding, if it has one and would rather do that now. */
  private shelter(match: Match, u: Unit, best: number): Plan | null {
    const index = WEAPONS.findIndex((w) => w.kind === 'shelter' && w.species === u.bug.species.id);
    if (!this.hides || index < 0 || u.web >= 0 || !u.bug.grounded || best >= (u.bug.health < u.bug.maxHealth * 0.4 ? 16 : 6)) return null;
    const e = this.enemies(match, u)[0];
    if (!e) return null;
    const dx = e.bug.x - u.bug.x;
    const dz = e.bug.z - u.bug.z;
    const l = Math.sqrt(dx * dx + dz * dz) || 1;
    return { weapon: index, fx: dx / l, fz: dz / l, aimH: u.aimH, aimV: u.aimV, charge: 0, score: 0, target: e.id, mark: null };
  }

  // ---------------------------------------------------------------- boxes

  private box: Item | null = null;

  /** A box it can walk to in good time: it goes for it. */
  private seekBox(match: Match, u: Unit): boolean {
    if (match.turnTicks < FETCH_TIME || u.web >= 0 || u.bug.ny < 0.3) return false;
    let best = 1e9;
    this.box = null;
    for (const it of match.items.list) {
      // (not its own side's decoys: it knows those)
      if (it.due > 0 || !it.resting || it.owner === u.team) continue;
      const d = Math.sqrt((it.x - u.bug.x) * (it.x - u.bug.x) + (it.z - u.bug.z) * (it.z - u.bug.z));
      if (d > 38 || d >= best || !this.reaches(match, u, it)) continue;
      best = d;
      this.box = it;
    }
    if (!this.box) return false;
    this.state = 'fetch';
    this.timer = FETCH + 60;
    return true;
  }

  private reaches(match: Match, u: Unit, it: Item): boolean {
    const b = new Bug(u.bug.species);
    b.copy(u.bug);
    for (let n = 0; n < FETCH; n++) {
      const dx = it.x - b.x;
      const dz = it.z - b.z;
      const l = Math.sqrt(dx * dx + dz * dz);
      const dy = it.y - b.y;
      if (l * l + dy * dy < 3.2) return true;
      if (l < 0.3) return false;
      step.move = 1;
      step.turn = 0;
      step.jump = false;
      step.run = true;
      step.faceX = dx / l;
      step.faceZ = dz / l;
      b.step(match.field, step);
      if (!b.alive || b.airTicks > 22 || (b.justLanded && b.lastImpact > 12)) return false;
    }
    return false;
  }

  private fetch(match: Match, u: Unit): void {
    const it = this.box;
    if (!it || !match.items.list.includes(it) || --this.timer < 0 || match.turnTicks < HURRY) {
      this.box = null;
      if (u.bug.grounded) this.think(match, u);
      return;
    }
    const dx = it.x - u.bug.x;
    const dz = it.z - u.bug.z;
    const l = Math.sqrt(dx * dx + dz * dz);
    if (l < 0.3 || !this.turnTo(u.bug, dx / l, dz / l)) return;
    this.out.move = 1;
    this.out.run = true;
    this.out.faceX = dx / l;
    this.out.faceZ = dz / l;
  }

  // ---------------------------------------------------------------- aiming

  private aim(match: Match, u: Unit): void {
    const o = this.out;
    const p = this.plan as Plan;
    const w = match.arsenal[p.weapon];
    if (match.weapon !== p.weapon) {
      o.weapon = p.weapon;
      return;
    }
    if (w.sceneTicks > 0 && !match.stance) return;
    if (p.mark) {
      o.mark = p.mark;
      if (--this.timer < -45) {
        if (match.mark) o.fire = true;
        else {
          // (no such spot: something else, then)
          this.specials = false;
          this.think(match, u);
        }
      }
      return;
    }
    // ---- turn, a little at a time
    const b = u.bug;
    const cross = b.fx * p.fz - b.fz * p.fx;
    const dot = b.fx * p.fx + b.fz * p.fz;
    if (dot < 1 - 0.5 * TURN * TURN) {
      rotate2(b.fx, b.fz, cross >= 0 ? TURN : -TURN);
      o.faceX = rot[0];
      o.faceZ = rot[1];
      return;
    }
    if (dot < 0.9999999) {
      o.faceX = p.fx;
      o.faceZ = p.fz;
    }
    // ---- raise or lower the aim
    const up = u.aimH * p.aimV - u.aimV * p.aimH;
    if (w.kind !== 'column' && Math.abs(up) > 0.0035) {
      if (match.stance) o.pitch = Math.max(-0.02, Math.min(0.02, up));
      else if (Math.abs(up) > 0.06 || match.tick % 2 === 0) o.aim = up > 0 ? 1 : -1;
      return;
    }
    if (--this.timer > 0) return;
    if (!this.tuned) {
      this.tuned = true;
      this.timer = 8;
      if (w.kind !== 'tunnel' && w.kind !== 'column' && w.kind !== 'flock' && w.kind !== 'shelter' && w.kind !== 'gale' && w.kind !== 'swing' && w.kind !== 'melee' && w.kind !== 'pounce' && w.kind !== 'dead' && w.kind !== 'decoy') this.tune(match, u, w, p);
      return;
    }
    o.fire = true;
    // (what goes on with the turn: from where it is, then)
    if (w.kind === 'burst' || w.kind === 'mend' || w.kind === 'scent' || w.kind === 'wire' || w.kind === 'dragline' || w.kind === 'ward' || w.kind === 'glide' || w.kind === 'heal' || w.kind === 'alarm' || w.kind === 'hum' || w.kind === 'decoy') this.state = 'flown';
    else if (w.kind === 'dead') this.state = 'done';
    else if (w.kind === 'flock') this.state = 'done';
    else if (w.kind === 'shelter') {
      // (no room for it here: a shot, then)
      this.hides = false;
      this.state = 'look';
      this.timer = 2;
      this.walls = false;
    }
    else if (w.kind !== 'tunnel') {
      this.state = 'charge';
      this.timer = p.charge;
    } else this.state = 'done';
  }

  /** Aimed: the best charge for the aim as it is now; then off by what its hand is off by. */
  private tune(match: Match, u: Unit, w: Weapon, p: Plan): void {
    const bugs = match.units.map((q) => q.bug);
    match.aimDirection(u, dir);
    const [dx, dy, dz] = dir;
    let best = -1e9;
    let charge = p.charge;
    for (let k = 0; k <= 6; k++)
      for (const s of k === 0 ? [0] : [-k, k]) {
        const c = p.charge + s;
        if (c < 9 || c > CHARGE_TICKS * match.chargeCap(u)) continue;
        const score = this.shotScore(match, u, u.bug, bugs, w, dx, dy, dz, c);
        if (score <= best + 0.01) continue;
        best = score;
        charge = c;
      }
    // (what it thought of does not work from here after all, and there is time: again)
    if (best < 0 && match.turnTicks > HURRY && !match.stance && this.walks < WALKS + 2) {
      this.walks = WALKS + 2;
      this.specials = false;
      this.think(match, u);
      return;
    }
    const s = this.skill;
    // (a sight to aim by: a steadier hand)
    const hand = w.kind === 'arrow' ? 0.12 : 1;
    p.charge = Math.max(9, Math.min(Math.floor(CHARGE_TICKS * match.chargeCap(u)), charge + Math.round(this.spread() * s.charge * hand)));
    rotate2(u.bug.fx, u.bug.fz, this.spread() * s.yaw * hand);
    const fx = rot[0];
    const fz = rot[1];
    rotate2(p.aimH, p.aimV, this.spread() * s.pitch * hand);
    if (rot[0] > 0.02 && rot[1] > -0.78) {
      p.aimH = rot[0];
      p.aimV = rot[1];
    }
    // (an unsteady hand, but it does not blow itself up: the shot as it will go is looked at once more)
    const was = [u.bug.fx, u.bug.fz];
    p.fx = fx;
    p.fz = fz;
    const probe = new Bug(u.bug.species);
    probe.copy(u.bug);
    probe.fx = fx;
    probe.fz = fz;
    probe.direction(p.aimH, p.aimV, dir);
    const own = bugs.map((q) => (q === u.bug ? probe : q));
    if (this.shotScore(match, u, probe, own, w, dir[0], dir[1], dir[2], p.charge) < -12) {
      p.fx = was[0];
      p.fz = was[1];
      p.aimH = u.aimH;
      p.aimV = u.aimV;
      p.charge = charge;
    }
  }

  private charge(match: Match): void {
    // (held for the plan's ticks, then let go; the first tick of it only starts the charge)
    if (!match.charging) {
      // (a burrow: it thinks again once it is out at the far end)
      this.state = this.plan && match.arsenal[this.plan.weapon].kind === 'burrow' ? 'dug' : 'done';
      return;
    }
    this.out.fire = this.timer-- > 0;
  }

  // ---------------------------------------------------------------- after the shot

  /** Through the rings that lie ahead (as many as its hand is good for), then at its target. */
  private pilot(match: Match, f: Flock, u: Unit): void {
    const t = this.plan && this.plan.target >= 0 ? match.units[this.plan.target] : this.enemies(match, u)[0];
    if (!t) return;
    if (f.age % 6 !== 1) {
      this.out.turn = fly.turn as -1 | 0 | 1;
      this.out.aim = fly.up as -1 | 0 | 1;
      return;
    }
    let x = t.bug.x;
    let y = t.bug.y;
    let z = t.bug.z;
    const far = Math.sqrt((x - f.x) * (x - f.x) + (y - f.y) * (y - f.y) + (z - f.z) * (z - f.z));
    const want = this.skill.id === 'easy' ? 2 : this.skill.id === 'normal' ? 4 : f.rings.length;
    for (let i = 0; i < f.rings.length && i < want; i++) {
      const r = f.rings[i];
      if (r.taken) continue;
      const ax = r.x - f.x;
      const ay = r.y - f.y;
      const az = r.z - f.z;
      const d = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
      // (behind it, or out of its way, or no time: not that one)
      const ahead = (ax * f.dx + ay * f.v + az * f.dz) / d;
      const rest = Math.sqrt((x - r.x) * (x - r.x) + (y - r.y) * (y - r.y) + (z - r.z) * (z - r.z));
      if (ahead < 0.3 || d + rest > (f.left / 60) * 10 || d > far + 4) continue;
      x = r.x;
      y = r.y;
      z = r.z;
      break;
    }
    steerFlock(f, match.field, x, y, z, fly);
    this.out.turn = fly.turn as -1 | 0 | 1;
    this.out.aim = fly.up as -1 | 0 | 1;
  }

  /** A bowled sac rolling: steered at what it was bowled at. */
  private roll(match: Match, p: Projectile, u: Unit): void {
    const t = this.plan && this.plan.target >= 0 ? match.units[this.plan.target] : this.enemies(match, u)[0];
    this.out.turn = t ? steerRoll(p, t.bug.x, t.bug.z) : 0;
  }

  private steer(match: Match, c: Column, u: Unit): void {
    if (c.victim >= 0) return;
    const t = this.plan && this.plan.target >= 0 ? match.units[this.plan.target] : this.enemies(match, u)[0];
    if (!t) return;
    steerTo(c.head, t.bug);
    this.out.turn = step.turn > 0.2 ? 1 : step.turn < -0.2 ? -1 : 0;
  }

  /** Where the fewest enemies see it, a short walk away (or it stays). */
  private hide(match: Match, u: Unit): void {
    if (!this.hiding) {
      if (!u.bug.grounded || u.web >= 0) return;
      this.hiding = true;
      const enemies = this.enemies(match, u);
      const seen = (b: Bug): number => {
        let n = 0;
        for (const e of enemies) {
          const dx = e.bug.x - b.x;
          const dy = e.bug.y - b.y;
          const dz = e.bug.z - b.z;
          const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (l < 1e-3 || match.field.raycast(b.x, b.y, b.z, dx / l, dy / l, dz / l, l - 1) < 0) n += 10;
        }
        // (and not where its own shot comes down)
        for (const p of match.projectiles) n -= Math.min(6, Math.sqrt((p.x - b.x) * (p.x - b.x) + (p.z - b.z) * (p.z - b.z)) * 0.4);
        return n;
      };
      let best = seen(u.bug) - 2;
      for (const way of WAYS)
        for (const s of this.walkWay(match, u, way[0], way[1], 2)) {
          const n = seen(s.bug);
          if (n >= best) continue;
          best = n;
          this.hidden = s;
          this.timer = s.ticks;
        }
      // (seen wherever it walks: a burst away, if it has one, that lands where fewer see it)
      if (best >= 10 && match.canBurst(u)) {
        let least = best - 6;
        for (const way of WAYS) {
          const at = this.flight(match, u, way[0], way[1], u.aimH, u.aimV);
          if (!at) continue;
          const n = seen(at);
          if (n >= least) continue;
          least = n;
          this.away = way;
          this.hidden = null;
        }
      }
    }
    if (this.away) {
      if (this.turnTo(u.bug, this.away[0], this.away[1])) {
        this.out.weapon = BURST_AT;
        this.away = null;
      }
      return;
    }
    if (!this.hidden) return;
    if (!this.turnTo(u.bug, this.hidden.wx, this.hidden.wz)) return;
    if (--this.timer < 0) return;
    this.out.move = 1;
    this.out.run = true;
    this.out.faceX = this.hidden.wx;
    this.out.faceZ = this.hidden.wz;
  }
}

/** Facing and aim (into `p`) that point this way from where the bug stands; false: it cannot. */
function toAim(b: Bug, dx: number, dy: number, dz: number, p: Plan): boolean {
  // the frame it aims in (see Bug.direction): its up, for this bug now
  b.direction(0, 1, dir);
  const ux = dir[0];
  const uy = dir[1];
  const uz = dir[2];
  if (uy < -0.75) return false;
  const v = dx * ux + dy * uy + dz * uz;
  if (v < -0.79) return false;
  const tx = dx - ux * v;
  const ty = dy - uy * v;
  const tz = dz - uz * v;
  const k = ty / (1 + uy);
  const gx = tx - k * ux;
  const gz = tz - k * uz;
  const l = Math.sqrt(gx * gx + gz * gz);
  if (l < 0.03) return false;
  p.fx = gx / l;
  p.fz = gz / l;
  p.aimV = v;
  p.aimH = Math.sqrt(1 - v * v);
  return true;
}

/** The turn (into `step`) that heads `h` for `to`: by its heading along the surface it is on. */
function steerTo(h: Bug, to: Bug): void {
  const dx = to.x - h.x;
  const dy = to.y - h.y;
  const dz = to.z - h.z;
  // its right: the heading across the normal
  const rx = h.hy * h.nz - h.hz * h.ny;
  const ry = h.hz * h.nx - h.hx * h.nz;
  const rz = h.hx * h.ny - h.hy * h.nx;
  const side = dx * rx + dy * ry + dz * rz;
  const along = dx * h.hx + dy * h.hy + dz * h.hz;
  const l = Math.sqrt(side * side + along * along);
  step.move = 1;
  step.run = false;
  step.jump = false;
  step.faceX = step.faceZ = 0;
  step.turn = l < 1 ? 0 : along < 0 ? (side >= 0 ? 1 : -1) : Math.max(-1, Math.min(1, (side / l) * 3));
}

function near2(a: Bug, b: Bug): number {
  return (a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y) + (a.z - b.z) * (a.z - b.z);
}
