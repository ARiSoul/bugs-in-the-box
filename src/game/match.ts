import { createRng } from '../terrain/noise';
import { Bug, BUOY_HEIGHT, DT, IDLE, KILL_Y, TICK_RATE, type BugInput, type Physics } from './bug';
import { abilityAt, AGAIN_POOL, CHARGE_POOL, costFor, SKILL_FULL, usesPool, WORKS_POOL } from './abilities';
import { Effects, pay, Resources, Triggers, type AbilityDef, type MatchTriggers, type SettingsSet } from './engine';
import { passiveSetting, physicsOf, RULE, speciesSetting, TUNING, tunedWeapons } from './tuning';
import { Unit } from './unit';
import { surfaceDistance, type TerrainField } from './field';
import { rot, rotate2 } from './math';
import { Projectile } from './projectile';
import { dropNear } from './spawn';
import { MARCHER, SPIDER, type BugSpecies } from './species';
import { before, bridgePieces, laid, PIECE, SPAN, SPANS, toPiece, WALL_DEEP, wallPieces, type Site } from './build';
import { Flock, layRings, type FlockInput, type Ring } from './flock';
import { KEPT, type Tag } from './actions';
import { classOf, classSpecial, hasPerk } from './classes';
import { BURN_HURTS, HONEY_TURNS, HONEY_WIDE, reaction, SMOTHERED, tagsOf } from './reactions';
import { LEVELS, levelAt, passive, type Growth, type Tally } from './progress';
import { BOX, ITEM_KINDS, Items, type Item, type ItemKind } from './items';
import { BALLOON, CATCHES, DECOY_BOX, DUD, GLIDE, POLLEN_PUFF, hasWeapon, POUNCE, TRIPWIRE, SILK_CURTAIN, specialsAt, WORKS, RING_DAMAGE, WEAPONS, weaponIndex, type Weapon } from './weapons';

/**
 * One match: teams of bugs taking turns on a destructible map. Pure and deterministic like Bug:
 * the whole match is a function of (map seed, match seed, the input of every tick). Multiplayer
 * only has to agree on those.
 *
 * Turn flow:
 *   aim     the active bug walks, jumps, aims, picks a weapon and fires (AIM_SECONDS)
 *   special (special attacks) the attack's scene plays; then back to aim, the bug in its stance: it turns and aims on
 *           the spot, charges and fires (the turn's clock stands still meanwhile)
 *   flight  projectiles fly; the shooter may retreat for RETREAT_SECONDS but not fire again
 *   settle  wait until every bug and projectile is at rest; bugs at 0 health die
 *   spin    (maps with a turntable) the turntable turns a quarter, carrying what rests on it
 *   -> next team's turn, or 'over' when at most one team has bugs left
 */

export const AIM_TICKS = 30 * TICK_RATE;
export const RETREAT_TICKS = Math.round(TUNING.get(RULE.retreat).value * TICK_RATE);
/** Everything must be at rest for this long before the next turn starts... */
const SETTLE_HOLD_TICKS = 20;
/** ...unless it takes longer than this (e.g. a bug sliding forever). */
const SETTLE_MAX_TICKS = 10 * TICK_RATE;
/** What a shot did stays in view this long before the next turn: after damage, after a blast that hurt nobody. */
export const LOOK_DAMAGE_TICKS = Math.round(1.8 * TICK_RATE);
export const LOOK_BLAST_TICKS = TICK_RATE;
/** Holding fire fills the power bar in this many ticks; it fires by itself when full. */
export const CHARGE_TICKS = 72;
/** Projectiles leave at no less than this fraction of their full speed. */
export const MIN_POWER = 0.12;
/** Pitch rate of the aim, radians per second. */
const AIM_RATE = 1.2;
/**
 * Fine control with keys: turning and aiming start at this fraction of their full rate and reach it after
 * RAMP_TICKS of holding, so a tap moves a fraction of a degree and a long press still sweeps fast.
 */
const RAMP_START = 0.15;
const RAMP_TICKS = Math.round(0.6 * TICK_RATE);
/** Aim pitch limits, as the vertical component of the aim vector. */
const AIM_MAX_DOWN = -0.8;
/** Strongest wind, as a horizontal acceleration per axis (world units / s²). */
export const WIND_MAX = TUNING.get(RULE.wind).value;
/** Damage reaches this many blast radii from the centre, falling off linearly. */
export const BLAST_REACH = 1.6;
/** Knockback speed at the blast centre for a 45-damage weapon. */
/** Bugs are placed at least this far apart at the start. */
const SPAWN_SPACING = 14;
const SPAWN_SETTLE_TICKS = 3 * TICK_RATE;
/** After bugs die at the end of a turn, wait this long (their death on screen) before the next turn. */
export const DEATH_HOLD_TICKS = Math.round(1.6 * TICK_RATE);

/** A bug held by a web pulls at it this long, on its own turns, before it tears (as shipped; the match's own is `RULE.webTear`). */
export const WEB_TEAR_TICKS = Math.round(TUNING.get(RULE.webTear).value * TICK_RATE);
/** A web holds a bug whose centre is nearer its surface than this many radii. */
const WEB_REACH = 1.6;

/** A sticky web lying on a surface (Web Shot): it holds every bug but those that spin silk. */
export interface Web {
  readonly id: number;
  /** Its middle, on the surface, and the surface's normal there. */
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  readonly radius: number;
  /** Smeared by this team, not spun: it holds every other team's bugs, spiders too (-1: a web). */
  readonly paste: number;
  /** Whose it is. */
  readonly team: number;
  /** Honey (from a melted comb, a Honey Fall, caramel's top). */
  readonly honey?: boolean;
  /** Honey: the units that pulled free of it (it holds the others on), and how long each still has to pull (ticks). */
  freed?: number[];
  pulls?: Record<number, number>;
  /** Honey hardened into caramel (it does not again), and the units it set in it. */
  hardened?: boolean;
  set?: number[];
  /** Burst open by a special attack (render only). */
  readonly grand: boolean;
  /** Turns left, and pulling (ticks) it still stands. */
  turns: number;
  strength: number;
}

export type Phase = 'aim' | 'special' | 'flight' | 'settle' | 'spin' | 'over';

/**
 * A turntable (a microwave's glass plate): it turns a quarter turn (+x towards +z) between turns, over
 * SPIN_TICKS, carrying the bugs that rest on it. (x, z): its axis, on a sample; `radius`: of the grid
 * cylinder that turns (whole samples); rows j0..j1 of the grid turn with it; `surface`: the plate's top.
 */
export interface TurntableSpec {
  x: number;
  z: number;
  radius: number;
  j0: number;
  j1: number;
  surface: number;
}

/** How long the turntable takes for its quarter turn. */
export const SPIN_TICKS = 90;
/** (cos, sin) of one tick's share of the quarter turn, from their series (no Math.sin/cos in gameplay). */
const SPIN_A = 1.5707963267948966 / SPIN_TICKS; // (a quarter turn: pi / 2)
const SPIN_C = 1 - (SPIN_A * SPIN_A) / 2 + (SPIN_A * SPIN_A * SPIN_A * SPIN_A) / 24;
const SPIN_S = SPIN_A - (SPIN_A * SPIN_A * SPIN_A) / 6 + (SPIN_A * SPIN_A * SPIN_A * SPIN_A * SPIN_A) / 120;

/** What stands on a turntable goes round with it, a quarter (+x to +z). */
function turnPieces(p: number[], tt: TurntableSpec): void {
  for (let i = 0; i < p.length; i += PIECE) {
    const dx = p[i] - tt.x;
    const dz = p[i + 2] - tt.z;
    if (dx * dx + dz * dz > tt.radius * tt.radius || p[i + 1] < tt.j0 || p[i + 1] > tt.j1) continue;
    p[i] = tt.x - dz;
    p[i + 2] = tt.z + dx;
    for (const k of [3, 6]) {
      const x = p[i + k];
      p[i + k] = -p[i + k + 2];
      p[i + k + 2] = x;
    }
  }
}

/** Something built, and what of it burns (slot to how many more times its fire spreads). */
export interface Structure {
  readonly id: number;
  readonly team: number;
  readonly weapon: Weapon;
  readonly tags: readonly Tag[];
  readonly pieces: number[];
  readonly fire: Map<number, number>;
  /** Slots taken away (burnt), not blown up. */
  readonly gone: Set<number>;
}

export interface TeamSpec {
  /** Its level, passives and kept items (none: a first level). */
  readonly growth?: Growth;
  readonly name: string;
  readonly species: BugSpecies;
  /** Which of its species' special attacks it takes (a weapon id; none: the first). */
  readonly special?: string;
  /** The class of each of its bugs, in order (class ids of its species; none, or one missing: its plain class). */
  readonly members?: readonly string[];
  /** Its bugs' names, in order, as its player gave them (none, or an empty one: the species and its number). Shown only. */
  readonly names?: readonly string[];
  /** Render only. */
  readonly color: number;
  readonly size: number;
}

export { Unit } from './unit';

export interface MatchInput {
  move: -1 | 0 | 1;
  turn: -1 | 0 | 1;
  /**
   * Face this horizontal direction (the camera's, while the player turns the view); (0, 0): keep the
   * facing. Plain numbers, so they travel with the other input of the tick.
   */
  faceX: number;
  faceZ: number;
  jump: boolean;
  /** Run instead of walk. */
  run: boolean;
  /** +1 aim higher, -1 aim lower. */
  aim: -1 | 0 | 1;
  /** Held down: charge; released: fire. */
  fire: boolean;
  /** Weapon index to select, or -1 to keep the current one. */
  weapon: number;
  /** Raise the aim by this much (radians): the mouse, in a stance or with the aim button held. */
  pitch?: number;
  /** Call off the shot being charged: nothing is fired, the turn goes on. */
  cancel?: boolean;
  /** In a brood's stance: the spot under the player's pointer. */
  mark?: readonly [number, number, number] | null;
  /**
   * Put what is picked (a wall, a bridge, a shelter) there: a place on a surface, and a way: what a wall faces, from a
   * bridge's near end to its far one (as long as it is to be).
   */
  place?: Place | null;
  /** Use an item the team keeps (an index into ITEM_KINDS, -1 or nothing: none). */
  item?: number;
  /** A player's own hands: a swarm it flies eases back level when it is left alone (see FlockInput.level). */
  level?: boolean;
}

export type Place = readonly [number, number, number, number, number, number];
/** Why something cannot be put somewhere. */
export type NoPlace = '' | 'too far' | 'no ground' | 'no room' | 'once a turn' | 'too short' | 'no way there' | 'nothing to bridge';

export const NO_INPUT: Readonly<MatchInput> = Object.freeze({ move: 0, turn: 0, faceX: 0, faceZ: 0, jump: false, run: false, aim: 0, fire: false, weapon: -1 });

export type MatchEvent =
  | { type: 'turn'; unit: number }
  | { type: 'special'; unit: number; weapon: string }
  | { type: 'fire'; unit: number; weapon: string }
  | { type: 'explosion'; x: number; y: number; z: number; radius: number }
  | { type: 'arc'; x1: number; y1: number; z1: number; x2: number; y2: number; z2: number }
  | { type: 'dig'; x1: number; y1: number; z1: number; x2: number; y2: number; z2: number; radius: number }
  /** The ground opened along a line of spheres, quietly (a tunnel's mouth opened to the sky): what is drawn over it opens too. */
  | { type: 'opened'; x1: number; y1: number; z1: number; x2: number; y2: number; z2: number; radius: number }
  | { type: 'arrow'; x: number; y: number; z: number; dx: number; dy: number; dz: number; unit: number }
  | { type: 'swarm'; unit: number }
  | { type: 'collapse'; x: number; y: number; z: number; unit: number }
  | { type: 'cover'; x: number; y: number; z: number; units: readonly number[] }
  | { type: 'lights'; x: number; y: number; z: number; units: readonly number[] }
  /** A comb is dropped onto a mark: it falls from `high` over it and lands in `ticks`. */
  | { type: 'comb'; unit: number; x: number; y: number; z: number; nx: number; ny: number; nz: number; lx: number; ly: number; lz: number; lost: boolean; high: number; ticks: number }
  /** It landed and broke: whom it hurt; its honey is the web `web`. */
  | { type: 'combHit'; x: number; y: number; z: number; units: readonly number[]; web: number }
  /** Fire on honey: it hardened into a lump of caramel there, `radius` wide. */
  | { type: 'caramel'; x: number; y: number; z: number; nx: number; ny: number; nz: number; radius: number; half: number; units: readonly number[]; web: number; honey: number }
  | { type: 'shell'; unit: number }
  | { type: 'skill'; team: number }
  | { type: 'web'; id: number }
  | { type: 'stuck'; unit: number }
  /** It pulled free of honey (the honey stays, for the others). */
  | { type: 'freed'; unit: number }
  | { type: 'webGone'; id: number; torn: boolean }
  | { type: 'damage'; unit: number; amount: number }
  | { type: 'death'; unit: number }
  /** A gale beaten up by a bug: from where, which way (unit), how far, how wide (the cosine of half its angle); the bugs it threw. */
  | { type: 'gale'; unit: number; x: number; y: number; z: number; dx: number; dy: number; dz: number; reach: number; cone: number; hit: number[] }
  /** A gale's front got to a bug: it is thrown so. */
  | { type: 'galeHit'; unit: number; vx: number; vy: number; vz: number }
  /** A soldier gripped an enemy, bit it and threw it over its back so. */
  | { type: 'grip'; unit: number; target: number; vx: number; vy: number; vz: number }
  /** A worker mended a wall or bridge of its team's: how many of its pieces grew back, about where. */
  | { type: 'mend'; unit: number; build: number; pieces: number; x: number; y: number; z: number }
  /** A scout marked an enemy by scent, for its team. */
  | { type: 'scent'; unit: number; target: number; team: number }
  /** A tripwire strung (its id in `wires`), and one that held an enemy (then gone). */
  | { type: 'wire'; unit: number; id: number }
  | { type: 'wireSnap'; id: number; unit: number }
  | { type: 'wireGone'; id: number }
  /** A hunter leapt at an enemy; it landed on it (hit) or not. */
  | { type: 'pounce'; unit: number; target: number }
  | { type: 'pounceHit'; unit: number; target: number }
  /** An egg sac burst: where, how many hatched, whom each runs to (-1: nobody, it is gone). */
  | { type: 'hatch'; x: number; y: number; z: number; targets: number[] }
  /** A spiderling bit (its index in the brood), and what it took. */
  | { type: 'lingBite'; ling: number; target: number; amount: number }
  /** A spiderling that is gone without a bite (its index). */
  | { type: 'lingGone'; ling: number }
  /** A Silk Swing's thread shot up: where it holds. */
  | { type: 'swing'; unit: number; x: number; y: number; z: number }
  /** A swing's bite: whom, how fast the spider went, what it took. */
  | { type: 'swingHit'; unit: number; target: number; speed: number; amount: number }
  /** A swing's thread let go of (by the player, or its time ran out), cut (where it held was blown away), or the spider landed on it. */
  | { type: 'swingEnd'; unit: number; why: 'let go' | 'cut' | 'landed' }
  /** A thread shot to a spot: the bug pulls itself there. */
  | { type: 'dragline'; unit: number; x: number; y: number; z: number }
  /** A scuttler lies on its back (on), or gets up (off). */
  | { type: 'playDead'; unit: number; on: boolean }
  /** A shield guards an ally (`ward`); took a blow for it (`took`). */
  | { type: 'bodyguard'; unit: number; ward: number; took: boolean }
  /** A flyer opens its wings and glides (on), or lands (off). */
  | { type: 'glide'; unit: number; on: boolean }
  /** A forager healed an ally (`target`) this much. */
  | { type: 'nectar'; unit: number; target: number; amount: number }
  /** A guard's alarm reached these units (itself among them). */
  | { type: 'alarm'; unit: number; units: number[] }
  /** A drone hummed: these units were pushed away. */
  | { type: 'hum'; unit: number; x: number; y: number; z: number; reach: number; hit: number[] }
  /** Venom took this much from a unit as its turn started. */
  | { type: 'venom'; unit: number; amount: number }
  /** A puff of pollen burst at (x, y, z): the bugs in its cloud. A bug sneezes (and lost the charge it had: `lost`). */
  | { type: 'pollen'; x: number; y: number; z: number; units: number[] }
  | { type: 'sneeze'; unit: number; lost: boolean }
  /** A decoy box put down. A decoy's glove (`glove`) or bite comes at whoever opened it, after its peek. */
  | { type: 'decoyPut'; unit: number; id: number; x: number; y: number; z: number }
  | { type: 'gotcha'; unit: number; glove: boolean }
  /** A balloon tied to a bug (`on`; `unit` -1: it missed), or popped (not `on`), where it was. */
  | { type: 'balloon'; unit: number; on: boolean; x: number; y: number; z: number }
  /** A bug left dizzy by a hard blow (`on`), and when it has its head back (not `on`). */
  | { type: 'dizzy'; unit: number; on: boolean }
  /** A scent is gone: its blow was struck, or its time ran out. */
  | { type: 'scentGone'; target: number; team: number; struck: boolean }
  /** Tags met on a bug: what came of it, in a word (a web burnt off it, its shelter burnt, a swarm slowed...). */
  | { type: 'reacted'; unit: number; word: string }
  | { type: 'ring'; index: number; x: number; y: number; z: number }
  | { type: 'sting'; x: number; y: number; z: number; unit: number; rings: number }
  | { type: 'box'; id: number }
  | { type: 'open'; unit: number; kind: ItemKind; x: number; y: number; z: number; id: number; gain: number; kept: boolean }
  | { type: 'burning'; build: number; slot: number; x: number; y: number; z: number; high: number }
  | { type: 'fireOut'; build: number; slot: number }
  | { type: 'pieceGone'; build: number; slot: number; upper: boolean; x: number; y: number; z: number; burnt: boolean }
  | { type: 'worn'; build: number; x: number; y: number; z: number; radius: number; word: string }
  | { type: 'regrown'; build: number; slot: number; gone: readonly number[]; x: number; y: number; z: number }
  | { type: 'conducts'; x: number; y: number; z: number }
  | { type: 'tired'; x: number; y: number; z: number }
  | { type: 'burst'; unit: number }
  /** An ant dug along its aim and runs through (the tunnel itself comes as a `dig`). */
  | { type: 'burrow'; unit: number; path: number[]; radius: number }
  /** The ant is out of its tunnel. */
  | { type: 'emerge'; unit: number; x: number; y: number; z: number }
  | { type: 'heal'; unit: number; amount: number }
  | { type: 'use'; unit: number; kind: ItemKind; gain: number }
  | { type: 'boxGone'; id: number; x: number; y: number; z: number }
  | { type: 'fuse'; unit: number }
  | { type: 'built'; build: number; unit: number; weapon: string; pieces: readonly number[] }
  /** What it tried cannot be done here; `why`: what is missing, in a few words (none: no room). */
  | { type: 'noRoom'; unit: number; why?: string }
  | { type: 'hide'; unit: number; weapon: string }
  | { type: 'bared'; unit: number; broken: boolean }
  | { type: 'caught'; x: number; y: number; z: number }
  | { type: 'over'; winner: number };

/** An ant column marches this long at full power (as shipped; the match's own is `RULE.march`), and swarms a bug this long (its bites: `RULE.bites`, `RULE.bite`). */
export const MARCH_TICKS = Math.round(TUNING.get(RULE.march).value * TICK_RATE);
export const SWARM_TICKS = Math.round(3.1 * TICK_RATE);
/** How near its head comes to an enemy before the column swarms it. */
const SWARM_REACH = 1.5;
/** Numbers per tick in a column's path: place, normal, heading. */
export const PATH_STEP = 9;

/** An ant column on its way (Ant Column). */
export interface Column {
  /** What leads it. */
  readonly head: Bug;
  /** Every tick of the head so far: x, y, z, its normal, its heading. */
  readonly path: number[];
  /** Ticks of march left; ticks into the swarm; ticks without getting on. */
  left: number;
  swarm: number;
  still: number;
  /** The unit it swarms (-1: none yet). */
  victim: number;
}

/** A swarm sets out raised (or lowered) this much at most (the upward part of its way). */
export const FLOCK_RISE = 0.3;

/** For testing: how many uses a team has left of what it has only some of. */
const TESTING_USES = 99;

/** Whether a weapon is aimed by marking a spot (from above). */
export const marked = (w: Weapon): boolean => w.kind === 'brood' || w.kind === 'comb';

/** A brood called in the dark: ticks until it covers the mark, between bites, until the light is back; its bites. */
export const BROOD_COVER = 108;
const BROOD_BITES = 6;
const BROOD_BITE_TICKS = 14;
export const BROOD_LIGHT = 216;
/** The damage at the edge of what a brood covers, as a fraction of the full one (how it throws them as it flees: `RULE.broodThrow`). */
const BROOD_EDGE = 0.4;

/**
 * The skill loader: a team's special attack must be loaded (to SKILL_FULL) before it can be used, and using it empties
 * it. It loads at every turn of the team, with the damage it does (not by the special itself) and takes (how much: `RULE.skillTurn`, `skillDone`, `skillTaken`).
 */
export { SKILL_FULL } from './abilities';
/** Ticks a burst hardly falls. */
const BURST_TICKS = 50;
/** How high over an ant's back a lifted block is held (and thrown from). */
export const LIFT_HIGH = 1.6;
/** How far into a Titan Lift's scene (of its ticks) the block comes free of the ground: the hole opens then, not at the throw. */
export const LIFT_TEAR = 0.2;
/** A burrow: how deep and how steep it goes, the hop out (how fast, how short and how long: `RULE.burrowSpeed`, `burrowShort`, `burrowLong`). */
const BURROW_DEEP = 1.9;
const BURROW_SLOPE = 2.6;
const BURROW_HOP = 5;
/** Out of its hole, how fast it goes on the way it went (it lands past the hole). */
const BURROW_ON = 4.4;
/** How far under the top it waits, and for how many ticks. */
const BURROW_UNDER = 1.4;
const BURROW_HOLD = 10;
/**
 * The ground a tunnel needs under it: solid this far under its wall, tested every this much along it. Where it is not, or
 * something hard is near, the tunnel ends short there. Under thin ground it runs shallower, by this much at a time (but
 * never so shallow that its roof is gone: it stays a tunnel, not a trench).
 */
const BURROW_FLOOR = 0.4;
const BURROW_STEP = 0.7;
const BURROW_RISE = 0.15;
/** The ground it leaves over itself at the least (it stays a tunnel, not a trench), and where the ground lets it (a roof
 * the grid keeps whole: thinner ones melt open). */
const BURROW_ROOF = 0.5;
const BURROW_ROOF_WHOLE = 2;
/**
 * How long its ways down and up are along the ground, for each unit of depth: gentle enough to walk (bugs stand on
 * slopes up to about 50 degrees; these are about 40).
 */
const BURROW_RAMP = 1.25;
/** How much of its way off a tunnel's middle line a bug down in it is drawn back each tick (and at most how far at once). */
const GUIDE_RATE = 0.25;
const GUIDE_PULL = 0.6;
/** The Burrow's tunnel radius (the way bugs fit in one). */
const BURROW_TUNNEL = WEAPONS.find((w) => w.kind === 'burrow')?.tunnelRadius ?? 1.35;
export const BURST_AT = WEAPONS.findIndex((w) => w.kind === 'burst');

/** Set a bug off as a burst does, along (dx, dy, dz) (unit). */
export function launch(b: Bug, dx: number, dy: number, dz: number): void {
  const v = WEAPONS[BURST_AT].maxSpeed;
  b.grounded = false;
  b.vx = dx * v;
  b.vy = dy * v + 3;
  b.vz = dz * v;
  b.floating = BURST_TICKS;
}

/** A place on a surface: where, and its normal. */
export interface Mark {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
}

/** A brood on its way to the mark, and over it (Blackout Swarm). */
export interface Brood {
  readonly at: Mark;
  ticks: number;
  /** The units it covers, and each one's damage in all (set when it arrives). */
  readonly units: number[];
  readonly harm: number[];
}

/** A comb on its way down onto the mark (Honey Fall). */
export interface Comb {
  readonly at: Mark;
  /** Where the wind carries it (null: off the world). */
  readonly land: Mark | null;
  ticks: number;
}

/** A comb falls this many ticks, from this high over the mark at most (less under a ceiling). */
export const COMB_DROP = 66;
export const COMB_HIGH = 26;
/** The damage at the edge of what a comb covers, as a fraction of the full one. */
export const COMB_EDGE = 0.4;
/** How hard a comb throws a bug right under it, up (and a quarter of that outwards), over a floor of 1.5. */
const COMB_THROW = 6;
/** Where it lands is looked for straight down from this far over the mark's height, down to this far under it. */
const COMB_OVER = 3;
const COMB_BELOW = 12;
/** A comb the wind carries against a wall stops this far from it; it does not land on ground steeper than this (the normal's up part). */
const COMB_WALL = 0.8;
const COMB_STEEP = 0.4;
/** A web this near where it lands is broken with it. */
const COMB_WEB = 2;
/** How long its hit is looked at before the shooter may walk away. */
const COMB_LINGER = Math.round(3 * TICK_RATE);
/** A comb is marked on ground that faces up this much at least (it falls straight down). */
export const COMB_FLAT = 0.5;
/** Caramel: how far across (of its honey's radius) and how thick (a half) the lump is. */
export const CARAMEL_WIDE = 0.8;
export const CARAMEL_THICK = 1.05;
/** Caramel: how much room it leaves round an enemy set in it. */
const CARAMEL_ROOM = 0.3;
/** Caramel settles on the ground found this far under its honey at most (in the crater of the fire that hardens it). */
const CARAMEL_SEAT = 8;

/** How much of a swing's bite its speed brings: 0 at SWING_SLOW and below, 1 at SWING_FAST and above. */
export function swingHarm(speed: number): number {
  return speed <= SWING_SLOW ? 0 : speed >= SWING_FAST ? 1 : (speed - SWING_SLOW) / (SWING_FAST - SWING_SLOW);
}

/** A Silk Swing from `b` (unit `unit`), its thread held at `at`: it is yanked off its feet, a little along the level of its aim. */
export function startSwing(b: Bug, unit: number, at: readonly number[], field: TerrainField): Swing {
  const dx = at[0] - b.x;
  const dy = at[1] - b.y;
  const dz = at[2] - b.z;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  // (the ground under where it holds, if any is near enough)
  const down = field.raycast(at[0], at[1] - 1, at[2], 0, -1, 0, d + 20);
  const low = down >= 0 ? down + 1 - SWING_SKIM : dy - SWING_CLEAR;
  const target = Math.max(SWING_SHORTEST, Math.min(d - SWING_LEAST_YANK, low));
  const h = Math.sqrt(dx * dx + dz * dz);
  b.grounded = false;
  b.thread = false;
  b.flying = false;
  b.vx = h > 1e-3 ? (dx / h) * SWING_KICK : 0;
  b.vy = 0;
  b.vz = h > 1e-3 ? (dz / h) * SWING_KICK : 0;
  return { unit, x: at[0], y: at[1], z: at[2], rope: d, target, longest: d, ticks: SWING_TICKS, free: false, went: 0, speed: 0 };
}

/**
 * A tick on its thread, before the bug's own step: the thread reeled in (`move` 1) or let out (-1), drawn to that
 * fast; the bug leaned aside (`turn`), across the way it goes; then where gravity takes it, held at the thread's length
 * (a weight on a rod), as its speed. Its speed is kept in `s.speed`.
 */
export function pullSwing(b: Bug, s: Swing, move: number, turn: number, gravity: number): void {
  s.target -= move * SWING_REEL * DT;
  if (s.target < SWING_SHORTEST) s.target = SWING_SHORTEST;
  if (s.target > s.longest) s.target = s.longest;
  const k = SWING_YANK * DT;
  s.rope = s.rope > s.target + k ? s.rope - k : s.rope < s.target - k ? s.rope + k : s.target;
  let vx = b.vx;
  let vy = b.vy - gravity * DT;
  let vz = b.vz;
  const hl = Math.sqrt(vx * vx + vz * vz);
  if (turn !== 0 && hl > 0.5) {
    const a = -turn * SWING_LEAN * DT;
    const sx = -vz / hl;
    const sz = vx / hl;
    vx += sx * a;
    vz += sz * a;
  }
  let px = b.x + vx * DT - s.x;
  let py = b.y + vy * DT - s.y;
  let pz = b.z + vz * DT - s.z;
  const l = Math.sqrt(px * px + py * py + pz * pz);
  if (l > 1e-6) {
    px *= s.rope / l;
    py *= s.rope / l;
    pz *= s.rope / l;
  }
  vx = (s.x + px - b.x) / DT;
  vy = (s.y + py - b.y) / DT;
  vz = (s.z + pz - b.z) / DT;
  let v = Math.sqrt(vx * vx + vy * vy + vz * vz);
  if (v > SWING_TOP) {
    vx *= SWING_TOP / v;
    vy *= SWING_TOP / v;
    vz *= SWING_TOP / v;
    v = SWING_TOP;
  }
  // (its own step takes gravity off again)
  b.vx = vx;
  b.vy = vy + gravity * DT;
  b.vz = vz;
  b.grounded = false;
  b.thread = false;
  b.flying = false;
  s.speed = v;
}

/** What a swing's bite at `speed` takes, of a weapon that takes `damage` at full speed. */
export function swingDamage(damage: number, speed: number): number {
  return damage * (SWING_LEAST + (1 - SWING_LEAST) * swingHarm(speed));
}

/** How near (beyond both bodies) a swinging spider bites. */
export const SWING_BITE = 0.6;

/** A brood out of an egg sac: each spiderling, whom it runs to, and whether it is still about; the ticks since it burst. */
export interface Brood2 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly lings: { bug: Bug; target: number; on: boolean; near: number; since: number; hop: number; hops: number }[];
  ticks: number;
}
/** A spiderling: small and fast. Not a species one plays. */
export const SPIDERLING: BugSpecies = { ...SPIDER, id: 'spiderling', radius: 0.45, walkSpeed: 11, turnRate: 6, silk: false };
/** The ways the brood scatters as it hatches (on the level, unit). */
const SCATTER: readonly (readonly [number, number])[] = [
  [1, 0],
  [0.5, 0.8660254],
  [-0.5, 0.8660254],
  [-1, 0],
  [-0.5, -0.8660254],
  [0.5, -0.8660254],
];
/** How long the brood runs before what has not bitten is gone; how near it bites (beyond both bodies); how long its bites are looked at. */
export const BROOD_TICKS = Math.round(4.5 * TICK_RATE);
export const LING_BITE = 0.5;
const BROOD_LINGER = Math.round(1.2 * TICK_RATE);
const LING_TAGS: readonly Tag[] = ['alive'];

/** Who each spiderling of a sac burst at (x, y, z) runs to: the enemies of `team` within `reach`, nearest first, shared out in turn (-1: none). */
export function broodTargets(units: readonly Unit[], team: number, x: number, y: number, z: number, reach: number, count: number): number[] {
  const near: { id: number; d: number }[] = [];
  for (const q of units) {
    if (q.team === team || !q.bug.alive) continue;
    const dx = q.bug.x - x;
    const dy = q.bug.y - y;
    const dz = q.bug.z - z;
    const d = dx * dx + dy * dy + dz * dz;
    if (d <= reach * reach) near.push({ id: q.id, d });
  }
  near.sort((a, b) => a.d - b.d || a.id - b.id);
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(near.length > 0 ? near[i % near.length].id : -1);
  return out;
}

/** A spider on its Silk Swing. */
export interface Swing {
  readonly unit: number;
  /** Where its thread holds. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** How long its thread is, and what it is drawn to (the player reels it in or out). */
  rope: number;
  target: number;
  /** The longest the player may let it out. */
  readonly longest: number;
  /** Ticks left on the thread; then, let go of, ticks it may still fly. */
  ticks: number;
  /** Let go of: it flies on (and still bites). */
  free: boolean;
  /** Ticks since it set out. */
  went: number;
  /** How fast it goes (units/s). */
  speed: number;
}

/** How long the bugs a gale threw are looked at, once its front has passed, before the turn goes on. */
const GALE_LINGER = Math.round(1.5 * TICK_RATE);
/** A gale lifts what it throws (so it clears what lies low before it): this much up, against its way. */
export const GALE_LIFT = 0.48;
/** How fast a gale's front goes out (units a second): it reaches each bug, and throws it, when it gets there. */
export const GALE_SPEED = 35;
/** How hard a gale throws a bug `f` of the way in (1 right before the bug that beat it up, 0 at its far end). */
export const galeSpeed = (w: Weapon, f: number): number => (w.push ?? 0) * (0.6 + 0.4 * f);
/** A gale goes along what the bug stands on: its aim raises or lowers it, at most this much (the sine of the angle). */
export const GALE_RISE = 0.3;

/**
 * Which way a gale of bug `b` goes, aimed (`aimH`, `aimV`): along the surface it stands on, raised or lowered by its aim
 * by no more than GALE_RISE, so a bug that aims high (as every turn starts) still sweeps the ground before it.
 */
export function galeDirection(b: Bug, aimH: number, aimV: number, out: Float64Array): Float64Array {
  const v = aimV > GALE_RISE ? GALE_RISE : aimV < -GALE_RISE ? -GALE_RISE : aimV;
  const h = Math.sqrt(1 - v * v) * (aimH < 0 ? -1 : 1);
  return b.direction(h, v, out);
}
/** How long a special attack's hit is looked at before the turn goes on. */
export const LINGER_TICKS = Math.round(4.5 * TICK_RATE);
/** ...and a gag's (a balloon tied, a cloud of pollen): what it did is seen in the time its view takes. */
const GAG_LINGER = Math.round(3 * TICK_RATE);
/** In a stance, turning and aiming are this much slower (the view is close, the aim fine)... */
const STANCE_RATE = 0.4;
/** ...and the view turns the aim at most this much in a tick. */
const PITCH_MAX = 0.06;
/** (What boxes give is in the settings: `RULE.battery`, `patch`, `patchOver`, `crystal`, `overclock`, `spring`, `magnet`.) */
const PASTE = WEAPONS.findIndex((w) => w.kind === 'trap');
/** What a gag box may hold: a use of one of these. */
const GAGS = [BALLOON, POLLEN_PUFF, DECOY_BOX].map((w) => WEAPONS.indexOf(w));
/** What hits a bug, in tags: a shock, or nothing in particular. */
const SHOCK: readonly Tag[] = ['electric'];
const NONE: readonly Tag[] = [];
const SWARMING: readonly Tag[] = ['swarm'];
const GALE_TAGS: readonly Tag[] = ['air'];
const GRIP_TAGS: readonly Tag[] = ['alive'];
const SWING_TAGS: readonly Tag[] = ['alive'];
/** A spiderling's crawl: how fast (units/s), and the surface's normal where it is (scratch). */
const LING_SPEED = 12;
/** Ticks a spiderling may come no nearer before it leaps. */
const LING_STUCK = 30;
/** Ticks a spiderling with nobody to run to scatters before it is gone. */
const LING_SCATTER = 48;
/** A decoy: how often it is the glove (else a bite), how hard the glove throws, what the bite takes. */
const GLOVE_ODDS = 0.7;
const GLOVE_THROW = 26;
/** Ticks an opened decoy keeps whoever opened it peeking in, before what is in it comes out. */
export const DECOY_PEEK = 21;
const DECOY_BITE = 16;
/** Pollen: the first sneeze comes this many ticks into its turn at least, then one every so many at least, give or take. */
const SNEEZE_FIRST = 90;
const SNEEZE_GAP = 150;
const SNEEZE_SPREAD = 360;
/** What a bug under a balloon may fire: a plain shot (no scene, no mark), not what is built, laid, dug or played on the ground. */
const NOT_ALOFT: readonly string[] = ['wall', 'bridge', 'shelter', 'tunnel', 'trap', 'burrow', 'lift', 'column', 'sac', 'flock', 'gale', 'melee', 'pounce', 'swing', 'comb', 'brood'];
export function fromBalloon(w: Weapon): boolean {
  return w.maxSpeed > 0 && w.sceneTicks === 0 && !marked(w) && !NOT_ALOFT.includes(w.kind);
}
/** Ticks a sneeze's dribble sits where it lands before it goes off. */
const DRIBBLE_SIT = 24;
/** A balloon over a bug's head: how high over it, how big (what pops it reaches it from this much further). */
export const BALLOON_UP = 2.4;
const BALLOON_SIZE = 1;
/** Ticks a bug hangs in the air when its balloon pops, before it falls. */
const POP_HANG = 36;
/** How much of the wind carries a bug under a balloon. */
export const BALLOON_WIND = 0.35;
const crawlN = new Float64Array(3);
/** A Silk Swing's thread holds only this much above the spider, at least. */
export const SWING_RISE = 4;
/**
 * Yanked up: the thread is drawn in till the lowest of its swing comes this far (its middle) over the ground under where
 * it holds, so it sweeps across whoever stands there; with no ground under it, this far over where the spider stood. It
 * is drawn in by SWING_YANK at least, so it is off its feet.
 */
const SWING_SKIM = 2;
const SWING_CLEAR = 1.5;
const SWING_LEAST_YANK = 2;
/** How fast its thread is drawn in as it is yanked up, and reeled in or out by the player (units/s). */
const SWING_YANK = 30;
const SWING_REEL = 7;
/** Its thread is never shorter than this. */
const SWING_SHORTEST = 3;
/** The push it sets out with, along its aim on the level (units/s), so it swings even under where it holds. */
const SWING_KICK = 7;
/** How hard the player leans it aside (units/s²). */
const SWING_LEAN = 14;
/** The fastest it goes (units/s). */
const SWING_TOP = 36;
/** How long it may swing before it lets go by itself, and how long it may still fly after (ticks). */
export const SWING_TICKS = 6 * TICK_RATE;
const SWING_FLY = 4 * TICK_RATE;
/** Its bite: 40% of the damage at SWING_SLOW and below, all of it at SWING_FAST and above (units/s). */
export const SWING_SLOW = 8;
export const SWING_FAST = 24;
const SWING_LEAST = 0.4;
/** How long its bite, or where it lands, is looked at before the turn goes on. */
const SWING_LINGER = Math.round(1.6 * TICK_RATE);
/** How fast a spider is drawn along its dragline (units/s). */
const REEL_SPEED = 26;
/** A glide: how fast it rises as it sets out, how much of gravity still pulls it, how fast it sinks at most (units/s). */
export const GLIDE_RISE = 5;
export const GLIDE_PULL = 0.2;
export const GLIDE_SINK = 1.6;
/** How far before a weaver's front its tripwire runs across. */
const WIRE_AHEAD = 2.5;
/** How long after a grip the camera stays on the bug thrown. */
const GRIP_LINGER = Math.round(1.2 * TICK_RATE);
/** How far round from straight before it a gripped enemy may be (the cosine). */
const GRIP_FRONT = 0.35;
/** How hard a gripped enemy is thrown up, beside its push back. */
export const GRIP_LIFT = 11;
const WEB = WEAPONS.findIndex((w) => w.kind === 'web');
/** After hiding there is a moment to see it (ticks). */
const HIDE_TICKS = 70;
/** Hiding loads the special attack a little. */
const SKILL_HIDE = 120;
/** A curtain catches a shot this near to it. */
const CURTAIN_NEAR = 0.45;
/** A caught shot counts as this much kept off. */
const CAUGHT_WORTH = 20;
/** A warm nest reaches this far. */
const BESIDE = 6;
const near = new Float64Array(3);
const site: Site = { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0, fx: 1, fy: 0, fz: 0 };
/** A bug walks at most this long to where it hides (ticks), and is there this near to it. */
const GO_TICKS = 240;
const placed = (w: Weapon): boolean => w.kind === 'wall' || w.kind === 'bridge' || w.kind === 'shelter';
const GO_NEAR = 0.9;
const goInput: BugInput = { move: 1, turn: 0, jump: false, run: true, faceX: 0, faceZ: 0 };
/** A bug keeps this much room from what is built. */
const BUILD_ROOM = 0.15;
const COS45 = 0.7071067811865476;
const aimed = new Float64Array(3);
/** How near two bugs' centres come, as a fraction of their radii together (nose to tail their bodies are longer than their spheres). */
const BODY = 1.15;
/** A bug that comes down on another slides off it at this speed. */
const SLIDE_OFF = 3;
const flying: FlockInput = { turn: 0, up: 0, faceX: 0, faceZ: 0, pitch: 0 };
const foes: Bug[] = [];
const bugInput: BugInput = { move: 0, turn: 0, jump: false, run: false, faceX: 0, faceZ: 0 };

/** Fraction of the full rate after holding a key for `held` ticks (see RAMP_START). */
function ramp(held: number): number {
  return held >= RAMP_TICKS ? 1 : RAMP_START + ((1 - RAMP_START) * held) / RAMP_TICKS;
}

/** How much of a blast's damage a bug takes (0..1): it falls off linearly to BLAST_REACH radii. */
export function blastShare(b: Bug, x: number, y: number, z: number, w: Weapon): number {
  const dx = b.x - x;
  const dy = b.y - y;
  const dz = b.z - z;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz) - b.species.radius;
  const reach = w.blastRadius * BLAST_REACH;
  return d >= reach ? 0 : d <= 0 ? 1 : 1 - d / reach;
}

export interface MatchOptions {
  /** Seconds a turn lasts (default AIM_TICKS). */
  turnSeconds?: number;
  /** How strong the wind may blow, against WIND_MAX (default 1; 0: none). */
  wind?: number;
  /** false: skip random placement (tests place the bugs themselves). Default true. */
  placeBugs?: boolean;
  /** Discard projectiles as soon as they leave the map box by its sides; at its top they stop and fall back. Default: a 20-unit margin, no top. */
  strictBounds?: boolean;
  /**
   * Spawn on any level, not only on the topmost surface: each try drops from a random height (a map with
   * floors under floors, such as shelves). Default false.
   */
  spawnLevels?: boolean;
  /** A turntable that turns between turns (see TurntableSpec). */
  turntable?: TurntableSpec;
  /** Spaces each team has for items it keeps (0: whatever is in a box takes effect at once). */
  bag?: number;
  /** The quarter turns it has made before this match (a map that an earlier match was fought on). */
  turned?: number;
  /** Boxes turn up on the map (default true; not where the tests place the bugs). */
  items?: boolean;
  /** Where a bug may spawn, stand and walk: it turns back at the limit (default: the whole map). Pure. */
  confine?: (x: number, y: number, z: number) => boolean;
  /** The numbers it is tuned by, frozen (default: as shipped); every client plays with the same (see `tuning.ts`). */
  tuning?: SettingsSet;
}

export class Match {
  readonly units: Unit[] = [];
  readonly projectiles: Projectile[] = [];
  readonly webs: Web[] = [];
  /** Tripwires: whose, from where to where (on the surface), for how many more turns (of any team). */
  readonly wires: { id: number; team: number; ax: number; ay: number; az: number; bx: number; by: number; bz: number; turns: number }[] = [];
  private nextWireId = 0;
  /** Units a hunter's venom is in: for how many more of their turns, and whose. */
  readonly venoms: { unit: number; team: number; turns: number }[] = [];
  /** Bugs a cloud of pollen got to: the match ticks of their next turn they sneeze at (none yet: waiting for that turn). */
  readonly sneezy = new Map<number, number[]>();
  /** Bugs tied to a balloon (the value: unused, 1). */
  readonly balloons = new Map<number, number>();
  /** The bug that popped its own balloon, on its way down (-1: none): the fall hurts it, but its turn goes on. */
  letGo = -1;
  /** Bugs a hard blow left dizzy: 0, for their next turn; more, the ticks of their turn they still turn left for right. */
  readonly dizzy = new Map<number, number>();
  /** Decoys opened, whoever opened each held peeking in: ticks left, the box's place, glove or bite. */
  private readonly peeks: { unit: number; x: number; z: number; ticks: number; glove: boolean }[] = [];
  /** A hunter in its leap (null: none). */
  pouncing: { unit: number; target: number; ticks: number } | null = null;
  /** Cockroaches playing dead (unit ids), and whether each still has its first blow halved. */
  readonly dead = new Map<number, boolean>();
  /** Shields and whom each guards (shield id to ward id), till the shield's next turn. */
  readonly wards = new Map<number, number>();
  /** Bees an alarm reached: for how many more turns (of any team) their next blow hits harder. */
  readonly alarmed = new Map<number, number>();
  /** A flyer gliding (null: none): its way (level, unit), how many ticks it may still glide. */
  gliding: { unit: number; dx: number; dz: number; ticks: number } | null = null;
  /** A spider on a Silk Swing (null: none). */
  swing: Swing | null = null;
  /** A brood out of an egg sac, running (null: none). */
  hatch: Brood2 | null = null;
  /** A spider pulling itself along its dragline (null: none). */
  reeling: { unit: number; x: number; y: number; z: number; ticks: number; went: number } | null = null;
  /** Enemies marked by scent: by which team, for how many more turns (of any team). */
  readonly scents: { unit: number; team: number; turns: number }[] = [];
  /** The ant column on its way, if any. */
  column: Column | null = null;
  /** The brood on its way, if any, and the spot marked for one. */
  brood: Brood | null = null;
  /** A comb on its way down, if any. */
  comb: Comb | null = null;
  /** For testing: every special of a team's species, always loaded, and unlimited uses (`testAll`). */
  testing = false;
  /** Why the spot pointed at last is no mark ('' : it is one, or none was pointed at). */
  markWhy: '' | 'too far' | 'not flat' | 'no ground' = '';
  mark: Mark | null = null;
  /** The swarm a player flies, if any, and the rings laid out for it. */
  flock: Flock | null = null;
  rings: Ring[] = [];
  /**
   * What each side has to spend (`abilities.ts`: a weapon's uses, builds left, a special attack's charge, a second
   * build); the abilities say what they cost in it. `skill`, `stock` and `works` below are views of it (read and written
   * as arrays, as before).
   */
  private readonly pools: Resources[];
  /** A side's pools. */
  resources(team: number): Resources {
    return this.pools[team];
  }
  /** How far each team's special attack is loaded (0..SKILL_FULL): a view of its `charge` pool. */
  readonly skill: number[];
  /** The boxes on the map. */
  readonly items: Items;
  /** Uses left of what each team found, or starts with (by weapon index): views of its `uses:<id>` pools. */
  readonly stock: number[][];
  /** How often each team may still build or hide, whatever kind: a view of its `works` pool. */
  readonly works: number[];
  /** The items each team keeps, and whether one was used this turn. */
  readonly bag: Partial<Record<ItemKind, number>>[];
  usedItem = false;
  /** What each team did (for its experience). */
  readonly tally: Tally[];
  /** What stands that bugs built. */
  readonly structures: Structure[] = [];
  /** What of each team's holds enemies that touch it, and how much they slow down. */
  private readonly sticky: { readonly team: number; readonly pieces: number[]; readonly slow: number }[] = [];
  /** Whose shell grew back; whether the active bee stung. */
  private readonly regrown = new Set<number>();
  private stung = false;
  private builtOnce = false;
  /** The turn an ability with a limit a turn was last used in (by its id); who lands softly. */
  private readonly usedOn = new Map<string, number>();
  /** An ant running through the tunnel it dug: from where, which way, how far it has gone, how far it goes. */
  private burrowing: { unit: Unit; path: number[]; s: number; end: number; hold: number; radius: number } | null = null;

  /** The tunnels ants dug this match (their ways, four points; their radius): any bug that fits may walk through them. */
  readonly tunnels: { readonly path: readonly number[]; readonly radius: number; readonly end: number }[] = [];
  /**
   * The active bug in a tunnel now (down in one, ground over it): the tunnel's way, how far along it the bug is, its
   * radius, and which way along it the bug faces (+1: from its first point). Bugs walk tunnels by their own physics; this
   * only says where one is (render only reads it); null: none.
   */
  get inTunnel(): { readonly unit: number; readonly path: readonly number[]; readonly s: number; readonly end: number; readonly radius: number; readonly dir: number; readonly ax: number; readonly az: number } | null {
    const b = this.units[this.active]?.bug;
    if (!b || !b.alive || this.burrowing) return null;
    for (const t of this.tunnels) {
      const p = t.path;
      let s0 = 0;
      for (let k = 0; k + 3 < p.length; k += 3) {
        const dx = p[k + 3] - p[k];
        const dy = p[k + 4] - p[k + 1];
        const dz = p[k + 5] - p[k + 2];
        const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        let f = ((b.x - p[k]) * dx + (b.y - p[k + 1]) * dy + (b.z - p[k + 2]) * dz) / (l * l);
        f = f < 0 ? 0 : f > 1 ? 1 : f;
        const ox = b.x - (p[k] + dx * f);
        const oy = b.y - (p[k + 1] + dy * f);
        const oz = b.z - (p[k + 2] + dz * f);
        // (in its bore, with ground over it: not just by a mouth in the open)
        if (ox * ox + oy * oy + oz * oz < t.radius * t.radius && this.field.raycast(b.x, b.y, b.z, 0, 1, 0, 8) >= 0) {
          const dir = (b.hx * dx + b.hz * dz) >= 0 ? 1 : -1;
          // (its way along the ground there, level)
          const hl = Math.sqrt(dx * dx + dz * dz) || 1;
          return { unit: this.active, path: p, s: s0 + f * l, end: t.end, radius: t.radius, dir, ax: dx / hl, az: dz / hl };
        }
        s0 += l;
      }
    }
    return null;
  }

  /** An ant under the ground now: which, its way, how far along it is (render only reads it); null: none. */
  get underground(): { readonly unit: number; readonly path: readonly number[]; readonly s: number; readonly end: number } | null {
    const r = this.burrowing;
    return r ? { unit: r.unit.id, path: r.path, s: r.s, end: r.end } : null;
  }
  private readonly soft = new Set<number>();
  /** How much of its bite the swarm on its way still has. */
  private tired = 1;
  /** The active bug is on its way to hide: where, in what, and how long it may still take. */
  going: { x: number; y: number; z: number; w: Weapon; left: number } | null = null;
  /** Curtains of silk that still catch shots of other teams: how many. */
  readonly curtains: { readonly team: number; readonly pieces: number[]; left: number }[] = [];
  /** The rules hung on what happens in the match ("when X, do Y"; see `engine/`), run in a fixed order. */
  readonly triggers = new Triggers<MatchTriggers>();
  /** What happened during the last `step` (cleared at the start of every step). */
  readonly events: MatchEvent[] = [];
  phase: Phase = 'aim';
  /** Index into `units` of the bug whose turn it is. */
  active = 0;
  /** Ticks left to aim and fire. */
  turnTicks = AIM_TICKS;
  /** Ticks left for the shooter to walk away after firing. */
  retreatTicks = 0;
  /** The shot had no time to get away as it went (a special's): it has it once what it did has been looked at. */
  private retreatAfter = false;
  windX = 0;
  windZ = 0;
  weapon = 0;
  /** The weapon each team last picked (not a special attack): its next turn starts with it. */
  readonly kept: number[];
  charging = false;
  /** Something was built this turn. */
  built = false;
  /** Ticks left of a special attack's scene. */
  specialTicks = 0;
  /** A Titan Lift's block is out of the ground already (its hole made), till it is thrown. */
  private torn = false;
  /** The active bug stands ready with its special attack: it aims on the spot. */
  stance = false;
  /** Ticks left to look at where a special attack hit. */
  lingerTicks = 0;
  /** 0..1 while charging. */
  power = 0;
  /** Team index of the winner once over, -1 for a draw. */
  winner = -1;
  turnNumber = 0;
  tick = 0;

  private readonly rng: () => number;
  private readonly nextInTeam: number[];
  private settleTicks = 0;
  private stillTicks = 0;
  /** How much harder the shot on its way hurts (an overclocked one). */
  private hard = 1;
  /** Draws for the boxes: their own, so the winds stay the same. */
  private readonly luck: () => number;
  /** Ticks left to look at what the shot did. */
  private lookTicks = 0;
  /** Ticks left of the pause after deaths (-1: none). */
  private deathTicks = -1;
  /** Quarter turns the turntable has made, and the ticks into the current one. */
  private quarterTurns = 0;
  private spinTicks = 0;
  private spinC = 1;
  private spinS = 0;
  /** What the turntable carries this spin: the unit and its offset from the axis and facing at the start. */
  private readonly carried: { u: Unit; dx: number; dz: number; fx: number; fz: number }[] = [];
  /** How long the turn and aim keys have been held in the same direction (ticks). */
  private turnHeld = 0;
  private turnDir = 0;
  private aimHeld = 0;
  private aimDir = 0;
  private fireWasDown = false;
  private nextProjectileId = 1;
  private nextWebId = 1;
  /** Webs on the turntable this spin, with their offset and normal at the start. */
  private readonly carriedWebs: { w: Web; dx: number; dz: number; nx: number; nz: number }[] = [];
  private readonly bugs: Bug[] = [];
  /** The numbers this match is tuned by (`MatchOptions.tuning`). */
  readonly tuning: SettingsSet;
  /** A gale's front on its way: who it gets to, at which tick, how it throws them, what it takes. */
  private readonly gusts: { unit: number; at: number; vx: number; vy: number; vz: number; damage: number }[] = [];
  /** A gale's way (horizontal, unit): the wind of the next turn blows so; null: none. */
  private galeWind: [number, number] | null = null;
  /** The weapons as its tuning has them, by the same index as `WEAPONS`. */
  readonly arsenal: readonly Weapon[];
  /** The numbers of motion its bugs, shots and boxes move by (from its tuning). */
  readonly physics: Readonly<Physics>;

  constructor(
    readonly field: TerrainField,
    readonly teams: readonly TeamSpec[],
    seed: number,
    readonly options: MatchOptions = {},
  ) {
    this.rng = createRng(seed * 2654435761 + 97);
    this.tuning = options.tuning ?? TUNING.defaults();
    this.arsenal = tunedWeapons(this.tuning);
    this.physics = physicsOf(this.tuning);
    let id = 0;
    const maxSize = teams.reduce((m, t) => Math.max(m, t.size), 0);
    // interleave teams so the spawn order (and so the spread over the map) is fair
    for (let i = 0; i < maxSize; i++)
      for (let t = 0; t < teams.length; t++) {
        if (i >= teams[t].size) continue;
        const bug = new Bug(teams[t].species);
        bug.physics = this.physics;
        bug.confine = options.confine ?? null;
        // (its species' numbers, as the tuning has them)
        if (!this.tuning.shipped) {
          const s = teams[t].species;
          bug.stats.setBase('defence', this.tuning.get(speciesSetting(s, 'toughness')) / 100);
          bug.stats.setBase('speed', this.tuning.get(speciesSetting(s, 'walk')));
          bug.stats.setBase('jump', this.tuning.get(speciesSetting(s, 'jump')));
        }
        const unit = id++;
        const effects = new Effects(bug.stats, {
          started: (def, stacks) => this.triggers.emit('effectStart', { unit, effect: def.id, stacks }),
          ended: (def) => this.triggers.emit('effectEnd', { unit, effect: def.id }),
        });
        // (its class: what it adds to its numbers)
        const cls = classOf(teams[t].species.id, teams[t].members?.[i]);
        for (const [k, m] of cls.modifiers.entries()) bug.stats.add({ ...m, id: `class:${cls.id}:${k}` });
        if (cls.modifiers.length > 0) {
          bug.health = bug.maxHealth;
          bug.breath = Math.round(bug.stats.get('breath') * TICK_RATE);
        }
        const u = new Unit(unit, t, teams[t].names?.[i] || `${teams[t].species.id} ${i + 1}`, bug, effects, COS45, cls);
        if (hasPerk(cls, 'quick-wings')) bug.flyMul = this.tuning.get(RULE.quickWings);
        u.shell = teams[t].species.shell === true;
        this.units.push(u);
        this.bugs.push(bug);
      }
    this.nextInTeam = teams.map(() => 0);
    this.kept = teams.map(() => 0);
    this.quarterTurns = options.turned ?? 0;
    this.luck = createRng(seed * 1597334677 + 411);
    this.items = new Items(field, this.luck, options.spawnLevels === true, options.confine ?? null, this.physics);
    this.pools = teams.map((t, ti) => {
      const r = new Resources();
      const mine = this.units.filter((u) => u.team === ti);
      const of = (cls: string): number => mine.filter((u) => u.cls.id === cls).length;
      const spare = mine.filter((u) => hasPerk(u.cls, 'spare-burst')).length;
      WEAPONS.forEach((w) =>
        r.set(usesPool(w.id), w.species === undefined || w.species === t.species.id ? (w.start ?? 0) * (w.cls ? of(w.cls) : 1) + (w.kind === 'burst' ? spare : 0) : 0),
      );
      r.set(WORKS_POOL, WORKS);
      r.set(AGAIN_POOL, (t.growth?.passives.includes('many-hands') ? 1 : 0) + (t.growth?.boons?.includes('twice') ? 1 : 0));
      // (a boon: one more use of each gag)
      if (t.growth?.boons?.includes('extra-gag')) for (const g of GAGS) r.give(usesPool(WEAPONS[g].id), 1);
      r.set(CHARGE_POOL, 0);
      return r;
    });
    this.stock = this.pools.map((r) => poolView(WEAPONS.length, (i) => usesPool(WEAPONS[i].id), () => r));
    this.works = poolView(teams.length, () => WORKS_POOL, (i) => this.pools[i]);
    // (a boon: a Flux Patch more)
    this.bag = teams.map((t) => (t.growth?.boons?.includes('extra-item') ? { ...t.growth.items, patch: (t.growth.items.patch ?? 0) + 1 } : { ...t.growth?.items }));
    this.tally = teams.map(() => ({ damage: 0, kills: 0, blocked: 0, boxes: 0 }));
    this.skill = poolView(teams.length, () => CHARGE_POOL, (i) => this.pools[i]);
    this.takePassives();
    if (options.placeBugs !== false) this.placeBugs();
    this.beginTurn(0);
  }

  get activeUnit(): Unit {
    return this.units[this.active];
  }

  get currentWeapon(): Weapon {
    return this.arsenal[this.weapon];
  }

  /** Bugs still alive per team. */
  teamAlive(team: number): number {
    let n = 0;
    for (const u of this.units) if (u.team === team && u.bug.alive) n++;
    return n;
  }

  /** Total health left per team. */
  teamHealth(team: number): number {
    let h = 0;
    for (const u of this.units) if (u.team === team && u.bug.alive) h += u.bug.health;
    return h;
  }

  /** Advance one tick. */
  step(input: Readonly<MatchInput>): void {
    this.events.length = 0;
    this.tick++;
    const unit = this.units[this.active];
    // (in a tunnel: it faces along it, the way nearest to where it is told to face, so it walks its length and never
    // into its walls; nothing is fired from under the ground)
    const tun = this.inTunnel;
    if (tun) {
      const b = this.units[this.active].bug;
      const fx = input.faceX !== 0 || input.faceZ !== 0 ? input.faceX : b.hx;
      const fz = input.faceX !== 0 || input.faceZ !== 0 ? input.faceZ : b.hz;
      const sgn = fx * tun.ax + fz * tun.az >= 0 ? 1 : -1;
      input = { ...input, faceX: tun.ax * sgn, faceZ: tun.az * sgn, turn: 0, fire: false };
    }
    // (pollen: it sneezes when its time comes, in its own turn)
    const sn = this.sneezy.get(unit.id);
    if (sn && sn.length > 0 && this.tick >= sn[0] && (this.phase === 'aim' || this.phase === 'flight') && unit.bug.alive) {
      sn.shift();
      this.sneeze(unit);
      if (sn.length === 0) this.sneezy.delete(unit.id);
    }
    // (dizzy: its turn keys the wrong way round, for a while)
    const daze = this.dizzy.get(unit.id) ?? 0;
    if (daze > 0 && (this.phase === 'aim' || this.phase === 'flight')) {
      if (daze === 1) {
        this.dizzy.delete(unit.id);
        this.events.push({ type: 'dizzy', unit: unit.id, on: false });
      } else this.dizzy.set(unit.id, daze - 1);
      input = { ...input, turn: input.turn === 0 ? 0 : (-input.turn as -1 | 1) };
    }
    const fireDown = input.fire && !this.fireWasDown;
    this.fireWasDown = input.fire;
    this.turnHeld = input.turn !== 0 && input.turn === this.turnDir ? this.turnHeld + 1 : 0;
    this.turnDir = input.turn;
    this.aimHeld = input.aim !== 0 && input.aim === this.aimDir ? this.aimHeld + 1 : 0;
    this.aimDir = input.aim;

    if (this.lookTicks > 0) this.lookTicks--;

    let move: Readonly<BugInput> = IDLE;
    if (this.phase === 'aim') {
      move = this.aimTick(unit, input, fireDown);
    } else if (this.phase === 'flight') {
      if (this.retreatTicks > 0) {
        this.retreatTicks--;
        if (!unit.cover) move = this.movement(input);
        // (getting away: its slot throws it at once)
        if (input.weapon >= 0 && WEAPONS[input.weapon]?.kind === 'burst' && this.has(unit, input.weapon) && !unit.cover) this.burst(unit);
      }
      if (this.gusts.length > 0) this.galeTick();
      if (this.pouncing) this.pounceTick(this.pouncing);
      if (this.column) this.columnTick(this.column, unit, input);
      else if (this.brood) this.broodTick(this.brood, unit);
      else if (this.comb) this.combTick(this.comb, unit);
      else if (this.flock) this.flockTick(this.flock, unit, input);
      else if (this.swing) this.swingTick(this.swing, input, fireDown);
      else if (this.hatch) this.hatchTick(this.hatch);
      else if (this.lingerTicks > 0) {
        // (a special attack's hit is looked at first; then the shooter may walk away. A shot that had its time to get
        // away as it went, a gag's, does not get it again)
        if (--this.lingerTicks === 0 && this.retreatAfter) this.retreatTicks = this.ticks(RULE.retreat);
      } else if (this.projectiles.length === 0 && this.retreatTicks === 0) this.startSettle();
    } else if (this.phase === 'special') {
      if (!unit.bug.alive) this.endAim();
      else if (!unit.bug.grounded || (input.weapon >= 0 && input.weapon !== this.weapon && input.weapon < WEAPONS.length && this.canUse(unit, input.weapon))) {
        // (called off: another weapon, or it lost its footing)
        this.phase = 'aim';
        this.leaveStance();
        if (input.weapon >= 0 && this.canUse(unit, input.weapon)) this.weapon = input.weapon;
        if (this.currentWeapon.sceneTicks === 0) this.kept[unit.team] = this.weapon;
      } else {
        const w = this.currentWeapon;
        // (a Titan Lift: the block comes out of the ground part way through, and the hole is left there)
        if (w.kind === 'lift' && !this.torn && w.sceneTicks - this.specialTicks >= Math.round(w.sceneTicks * LIFT_TEAR)) {
          this.torn = true;
          this.tearOut(unit, w);
        }
        if (--this.specialTicks <= 0) {
          this.phase = 'aim';
          this.stance = true;
        }
      }
    } else if (this.phase === 'settle') {
      this.settleTick();
    } else if (this.phase === 'spin') {
      this.spinTick();
    }

    if (this.reeling) this.reelTick(this.reeling);
    if (this.gliding) this.glideTick(this.gliding);
    if (this.wires.length > 0 && this.phase === 'aim') this.trip(unit);
    this.holdInWebs(unit, move);
    if (unit.web >= 0 && move.jump) {
      bugInput.jump = false;
    }

    for (const u of this.units) {
      const b = u.bug;
      // (its effects count down, and what runs out comes off)
      u.effects.tick();
      // (what rides the turntable is moved by it, not by its own physics)
      if (this.phase === 'spin' && this.isCarried(u)) continue;
      // (an ant in its tunnel is carried along it)
      if (this.burrowing?.unit === u && this.carryThrough(this.burrowing)) continue;
      // (down in a tunnel or its mouth, a bug is drawn gently to its middle: the bore is narrow)
      this.guide(b);
      // (under a balloon, the wind carries it; it pops if its bug is gone)
      if (b.buoyant) {
        b.vx += this.windX * BALLOON_WIND * DT;
        b.vz += this.windZ * BALLOON_WIND * DT;
      }
      const peeking = this.peeks.length > 0 && this.peeks.some((p) => p.unit === u.id);
      if (peeking && b.grounded) b.vx = b.vz = 0;
      b.step(this.field, u === unit && !peeking ? move : IDLE);
      if (!b.alive && this.balloons.has(u.id)) this.pop(u);
      if (b.justLanded && this.soft.delete(u.id)) {
        // (it meant to)
        b.floating = 0;
      } else if (b.justLanded && !b.buoyant && b.lastImpact > this.tuning.get(RULE.fallSafe) && !this.passive(u.team, 'light-feet')) this.damage(u, Math.round((b.lastImpact - this.tuning.get(RULE.fallSafe)) * this.tuning.get(RULE.fallDamage) * (hasPerk(u.cls, 'soft-landing') ? this.tuning.get(RULE.softLanding) : 1)));
      // (down from a balloon it let go of: its fall hurt, and its turn goes on all the same)
      if (b.justLanded && this.letGo === u.id) this.letGo = -1;
      if (!b.alive && !u.dead) this.announceDeath(u);
      // (its hold is gone: so is its shelter)
      else if (u.cover && !b.grounded && b.airTicks > 6) this.bare(u, true);
    }
    this.sting(unit);
    if (this.phase !== 'spin') this.keepApart();
    if (this.phase !== 'spin') this.boxes();
    // (whose turn it is now: it may just have passed on from one that died)
    if (this.phase === 'aim' && !this.units[this.active].bug.alive) this.endAim();

    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i];
      // (a rolling egg sac is steered, as an ant column is)
      if (p.weapon.kind === 'sac') p.steer = input.turn * ramp(this.turnHeld);
      const r = p.step(this.field, this.windX, this.windZ, this.bugs, this.options.strictBounds === true);
      if (this.caught(p)) {
        this.projectiles.splice(i--, 1);
        continue;
      }
      if (r === 'fly') continue;
      if (r === 'explode') {
        if (p.weapon.kind === 'arrow') this.arrowHit(p);
        else if (p.weapon.kind === 'balloon') this.tieBalloon(p);
        else if (p.weapon.kind === 'web') this.castWeb(p.x, p.y, p.z, p.weapon, p.owner);
        else if (p.weapon.kind === 'pollen') this.puff(p.x, p.y, p.z, p.weapon);
        else if (p.weapon.kind === 'sac') this.burstSac(p.x, p.y, p.z, p.weapon);
        else this.explode(p.x, p.y, p.z, p.weapon);
      }
      this.projectiles.splice(i--, 1);
    }
  }

  /**
   * Aim direction of a unit (unit vector), written into `out`: from its front, raised by its aim away from what it
   * stands on. On a wall or a ceiling it follows the bug's own front, not the level.
   */
  aimDirection(u: Unit, out: Float64Array): Float64Array {
    return u.bug.direction(u.aimH, u.aimV, out);
  }

  /** Bugs are solid to each other: whoever moved into another is put back beside it (both, if both moved). */
  private keepApart(): void {
    const { bugs } = this;
    for (let i = 0; i < bugs.length; i++) {
      const a = bugs[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < bugs.length; j++) {
        const b = bugs[j];
        if (!b.alive) continue;
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let dz = a.z - b.z;
        const reach = (a.species.radius + b.species.radius) * BODY;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= reach * reach) continue;
        let d = Math.sqrt(d2);
        // (right on top of each other: one way aside, the same on every device)
        if (d < 1e-4 || dx * dx + dz * dz < 1e-4 * d2) {
          dx = (i + j) % 2 ? 0.3 : -0.3;
          dz = 0.2;
          d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        }
        dx /= d;
        dy /= d;
        dz /= d;
        const over = reach - Math.sqrt(d2);
        const ma = (a.x - a.px) * (a.x - a.px) + (a.y - a.py) * (a.y - a.py) + (a.z - a.pz) * (a.z - a.pz);
        const mb = (b.x - b.px) * (b.x - b.px) + (b.y - b.py) * (b.y - b.py) + (b.z - b.pz) * (b.z - b.pz);
        const wa = ma > 1e-8 === mb > 1e-8 ? 0.5 : ma > 1e-8 ? 1 : 0;
        if (wa > 0) this.aside(a, dx, dy, dz, over * wa);
        if (wa < 1) this.aside(b, -dx, -dy, -dz, over * (1 - wa));
      }
    }
  }

  /** Put a bug `over` further along (dx, dy, dz); in the air it also loses its speed against that, and slides off. */
  private aside(b: Bug, dx: number, dy: number, dz: number, over: number): void {
    b.shove(this.field, dx * over, dy * over, dz * over);
    if (b.grounded) return;
    // (a thread does not hold it up on another bug)
    b.thread = false;
    const vn = b.vx * dx + b.vy * dy + b.vz * dz;
    if (vn < 0) {
      b.vx -= dx * vn;
      b.vy -= dy * vn;
      b.vz -= dz * vn;
    }
    if (dy > 0.5) {
      const l = Math.sqrt(dx * dx + dz * dz);
      b.vx = (dx / l) * SLIDE_OFF;
      b.vz = (dz / l) * SLIDE_OFF;
    }
  }

  // ---------------------------------------------------------------- turn flow

  private aimTick(unit: Unit, input: Readonly<MatchInput>, fireDown: boolean): Readonly<BugInput> {
    if (!this.charging && input.weapon >= 0 && input.weapon < WEAPONS.length && this.canUse(unit, input.weapon)) {
      this.weapon = input.weapon;
      if (this.currentWeapon.sceneTicks === 0) {
        this.stance = false;
        if (!this.currentWeapon.start) this.kept[unit.team] = this.weapon;
      }
    }
    // a special attack begins as soon as it is picked
    if (this.currentWeapon.sceneTicks > 0 && !this.stance && unit.bug.grounded) {
      this.phase = 'special';
      this.specialTicks = this.currentWeapon.sceneTicks;
      this.torn = false;
      if (this.currentWeapon.kind === 'flock') this.layOut(unit);
      this.events.push({ type: 'special', unit: unit.id, weapon: this.currentWeapon.id });
      return IDLE;
    }
    if (this.stance && !unit.bug.grounded) this.leaveStance();
    // (the mouse raises and lowers the aim: in a stance, and with the aim button held outside one)
    if (input.pitch) this.tilt(unit, input.pitch > PITCH_MAX ? PITCH_MAX : input.pitch < -PITCH_MAX ? -PITCH_MAX : input.pitch);
    if (input.aim !== 0) this.tilt(unit, input.aim * AIM_RATE * ramp(this.aimHeld) * DT * (this.stance ? STANCE_RATE : 1));
    this.turnTicks--;
    if (input.item !== undefined && input.item >= 0 && input.item < ITEM_KINDS.length && !this.charging) this.useItem(unit, ITEM_KINDS[input.item]);
    const w = this.currentWeapon;
    if (this.going) {
      if (input.weapon >= 0 || input.jump || (fireDown && this.going.left < GO_TICKS - 1)) this.going = null;
      else return this.goHide(unit);
    }
    // (under a balloon in its own turn: the jump key pops it, and it falls from where the wind has taken it)
    if (input.jump && !this.charging && this.balloons.has(unit.id)) {
      this.pop(unit);
      this.letGo = unit.id;
      return IDLE;
    }
    if (input.place && !this.charging && unit.bug.grounded && placed(w)) {
      this.putAt(unit, w, input.place);
      return this.going ? this.goHide(unit) : IDLE;
    }
    if (this.stance && marked(w) && input.mark) this.setMark(unit, input.mark, w);
    if (this.charging && input.cancel) {
      // (called off: no shot, no cost; a held fire key starts no new charge till it is let go and pressed again)
      this.charging = false;
      this.power = 0;
      return this.stance ? this.onTheSpot(input) : IDLE;
    }
    if (this.charging) {
      if (input.fire) this.power += 1 / CHARGE_TICKS;
      const cap = this.chargeCap(unit);
      if (!input.fire || this.power >= cap) {
        if (this.power > cap) this.power = cap;
        if (w.kind === 'burrow') {
          this.charging = false;
          this.burrow(unit, w, this.power);
        } else this.fire(unit, w);
      }
      return this.stance ? this.onTheSpot(input) : IDLE;
    }
    if (fireDown && w.kind === 'burst') {
      this.burst(unit);
      return IDLE;
    }
    if (fireDown && w.kind === 'mend') {
      this.mend(unit, w);
      return IDLE;
    }
    if (fireDown && w.kind === 'scent') {
      this.scent(unit, w);
      return IDLE;
    }
    if (fireDown && w.kind === 'wire') {
      this.string(unit, w);
      return IDLE;
    }
    if (fireDown && w.kind === 'dragline') {
      this.dragline(unit, w);
      return IDLE;
    }
    if (fireDown && w.kind === 'ward') {
      this.ward(unit, w);
      return IDLE;
    }
    if (fireDown && w.kind === 'glide') {
      this.glide(unit, w);
      return IDLE;
    }
    if (fireDown && w.kind === 'dead') {
      this.playDead(unit, w);
      return IDLE;
    }
    if (fireDown && w.kind === 'heal') {
      this.share(unit, w);
      return IDLE;
    }
    if (fireDown && w.kind === 'decoy') {
      this.putDecoy(unit, w);
      return IDLE;
    }
    if (fireDown && w.kind === 'alarm') {
      this.alarm(unit, w);
      return IDLE;
    }
    if (fireDown && w.kind === 'hum') {
      this.hum(unit, w);
      return IDLE;
    }
    if (fireDown && w.kind === 'pounce' && !this.pounceTarget(unit, w)) {
      this.events.push({ type: 'noRoom', unit: unit.id, why: unit.web >= 0 ? 'held: it cannot leap' : 'no enemy to leap at the way it faces' });
      return IDLE;
    }
    if (fireDown && w.kind === 'swing' && !this.swingAt(unit, w)) {
      this.events.push({ type: 'noRoom', unit: unit.id, why: this.swingWhy(unit, w) });
      return IDLE;
    }
    if (fireDown && w.kind === 'melee' && !this.gripTarget(unit, w)) {
      this.events.push({ type: 'noRoom', unit: unit.id, why: 'no enemy right before it' });
      return IDLE;
    }
    // (under a balloon: a shot from up there, charged as on the ground; nothing that is built, laid or played on the ground)
    if (fireDown && !unit.bug.grounded && this.balloons.has(unit.id)) {
      if (fromBalloon(w)) {
        this.charging = true;
        this.power = 0;
      } else this.events.push({ type: 'noRoom', unit: unit.id, why: 'under a balloon: only a shot' });
      return IDLE;
    }
    if (fireDown && unit.bug.grounded) {
      if (w.kind === 'wall' || w.kind === 'bridge') this.build(unit, w);
      else if (w.kind === 'shelter') this.shelter(unit, w);
      else if (w.kind === 'tunnel' || w.kind === 'trap' || w.kind === 'flock' || w.kind === 'gale' || w.kind === 'swing' || w.kind === 'melee' || w.kind === 'pounce' || (marked(w) && this.mark && (w.kind !== 'comb' || this.combLanding(this.mark)))) this.fire(unit, w);
      else if (!marked(w)) {
        this.charging = true;
        this.power = 0;
      }
      return IDLE;
    }
    if (this.turnTicks <= 0) this.endAim();
    return this.stance ? this.onTheSpot(input) : this.movement(input);
  }

  /** Raise (or lower) the aim by `a` radians. */
  private tilt(unit: Unit, a: number): void {
    rotate2(unit.aimH, unit.aimV, a);
    if (rot[0] <= 0 && rot[1] > 0) {
      // straight up, and no further
      unit.aimH = 0;
      unit.aimV = 1;
    } else if (rot[1] >= AIM_MAX_DOWN) {
      unit.aimH = rot[0];
      unit.aimV = rot[1];
    }
  }

  /** In its stance a bug only turns. */
  private onTheSpot(input: Readonly<MatchInput>): Readonly<BugInput> {
    this.movement(input);
    bugInput.move = 0;
    bugInput.jump = false;
    bugInput.run = false;
    bugInput.turn *= STANCE_RATE;
    return bugInput;
  }

  private leaveStance(): void {
    this.stance = false;
    this.charging = false;
    this.markWhy = '';
    if (this.currentWeapon.sceneTicks > 0) this.weapon = this.keptBy(this.activeUnit);
  }

  /** What a unit's team last picked, if it still has it. */
  private keptBy(u: Unit): number {
    if (!this.canUse(u, this.kept[u.team])) this.kept[u.team] = 0;
    return this.kept[u.team];
  }

  /** Whether the unit has weapon `index` (a special attack may still have to load). */
  has(u: Unit, index: number): boolean {
    // (of its species' special attacks, only the one its team took; testing: all of them)
    if (WEAPONS[index].sceneTicks > 0 && index !== this.specialOf(u) && !(this.testing && WEAPONS[index].species === u.bug.species.id)) return false;
    // (a class's skill: only its own bugs')
    const cls = WEAPONS[index].cls;
    if (cls !== undefined && (u.bug.species.id !== WEAPONS[index].species || (u.cls.id !== cls && !this.testing))) return false;
    return hasWeapon(u.bug.species.id, WEAPONS[index]) || this.usesLeft(u.team, index, u) > 0;
  }

  /**
   * For testing (the settings page, not online): from now on in this match every team has every special of its species,
   * always loaded, and as many uses of what it has only some of (Burst, Burrow, building, hiding) as it likes. Its own
   * limits a turn stay.
   */
  testAll(): void {
    this.testing = true;
    for (let t = 0; t < this.teams.length; t++) this.pools[t].set(CHARGE_POOL, SKILL_FULL);
  }

  /** The special attack a unit has: its class's own, where it has one played to; else its team's (weapon index; -1: none). */
  specialOf(u: Unit): number {
    const t = this.teams[u.team];
    const own = classSpecial(u.cls, t.growth ? t.growth.level : LEVELS);
    const w = own ? WEAPONS.find((q) => q.id === own) : undefined;
    return w ? weaponIndex(w) : this.special(u.team);
  }

  /** The special attack a team took into the match (its weapon index; -1: its species has none). */
  special(team: number): number {
    const t = this.teams[team];
    // (those it has played to: all of them, in a match with no levels)
    const own = specialsAt(t.species.id, t.growth ? t.growth.level : LEVELS);
    // (one put aside is still played where a team names it: for testing, and its own tests)
    const aside = WEAPONS.find((q) => q.off === true && q.id === t.special && q.species === t.species.id);
    const w = own.find((q) => q.id === t.special) ?? aside ?? own[0];
    return w ? weaponIndex(w) : -1;
  }

  /** How often a team may still use what it has only some of (by `u`: a worker builds without the works). */
  usesLeft(team: number, index: number, u?: Unit): number {
    const r = this.pools[team];
    const w = WEAPONS[index];
    if (this.testing && w.start !== undefined) return TESTING_USES;
    const n = r.amount(usesPool(w.id));
    return w.start === undefined || w.alone || (u && hasPerk(u.cls, 'free-works')) ? n : Math.min(n, r.amount(WORKS_POOL));
  }

  /** Whether the unit can use weapon `index` now. */
  canUse(u: Unit, index: number): boolean {
    return this.has(u, index) && (WEAPONS[index].sceneTicks === 0 || this.testing || this.pools[u.team].amount(CHARGE_POOL) >= SKILL_FULL);
  }

  /** Whether `a` was used this turn as often as it may be. */
  private spentThisTurn(a: AbilityDef): boolean {
    return a.perTurn !== undefined && this.usedOn.get(a.id) === this.turnNumber;
  }

  /** `a` is used by `u`: what it costs comes off its side's pools, and its limit a turn counts it. */
  private use(u: Unit, a: AbilityDef): void {
    const team = u.team;
    if (!this.testing) pay(hasPerk(u.cls, 'free-works') ? costFor(a, u.bug.species.id).filter((c) => c.pool !== WORKS_POOL) : costFor(a, u.bug.species.id), this.pools[team]);
    if (a.perTurn !== undefined) this.usedOn.set(a.id, this.turnNumber);
  }

  /** A team's passive: its number (1 where it has none), or 0: it is not in use. */
  passive(team: number, id: string): number {
    if (!this.teams[team].growth?.passives.includes(id)) return 0;
    // (its number as the tuning has it; one with no number is on: 1)
    const s = passiveSetting(id);
    return TUNING.has(s) ? this.tuning.get(s) : passive(id) ? 1 : 0;
  }

  /** A setting of this match's that is a time in seconds, in ticks. */
  private ticks(id: string): number {
    return Math.round(this.tuning.get(id) * TICK_RATE);
  }

  /**
   * The teams' passives come into the match through the engine: those that multiply an attribute are modifiers on their
   * bugs' attributes; those that act when something happens hang on the match's triggers. The rest are asked for by
   * the rules they change (`passive`).
   */
  private takePassives(): void {
    const on = new Set<string>();
    for (const u of this.units)
      for (const id of this.teams[u.team].growth?.passives ?? []) {
        const q = passive(id);
        if (q?.attr) u.bug.stats.add({ id: `passive:${id}`, attr: q.attr, mul: this.passive(u.team, id) });
        if (q?.on) on.add(q.on);
      }
    for (const u of this.units) u.bug.breath = Math.round(u.bug.stats.get('breath') * TICK_RATE);
    // (who finishes off an enemy, with Leftovers, is healed)
    if (on.has('death'))
      this.triggers.on('death', ({ unit }) => {
        const by = this.units[this.active];
        if (by.team !== this.units[unit].team) this.heal(by, this.passive(by.team, 'leftovers'));
      });
    // (who opens a box, with Nectar, is healed)
    if (on.has('boxOpen')) this.triggers.on('boxOpen', ({ unit }) => this.heal(this.units[unit], this.passive(this.units[unit].team, 'nectar')));
    // (a team's turn: its shelters tend to who is in them, or beside them)
    if (on.has('teamTurn')) this.triggers.on('teamTurn', ({ team }) => this.tend(team));
  }

  /** Spaces for items. */
  spaces(team: number): number {
    // (one more, where it has a worker)
    const pockets = this.units.some((u) => u.team === team && hasPerk(u.cls, 'pocket')) ? 1 : 0;
    return this.options.bag ?? levelAt(this.teams[team].growth?.level ?? 1).spaces + this.passive(team, 'carrier') + pockets;
  }

  /** How far a unit may charge a shot (in honey, not all the way). */
  chargeCap(u: Unit): number {
    if (u.web < 0) return 1;
    const w = this.webs.find((q) => q.id === u.web);
    return w?.honey ? this.tuning.get(RULE.honeyCharge) : 1;
  }

  /** How far a brood of the active team covers. */
  get coverRadius(): number {
    return this.currentWeapon.coverRadius + this.passive(this.units[this.active].team, 'wider-swarm');
  }

  /**
   * What `amount` (in the points of a bug of toughness 100) is in this bug's health: its defence divides it, so a cockroach
   * loses more of its 100 to the same blow than an ant does. A blow, or a heal, of anything is at least 1.
   */
  private toHealth(u: Unit, amount: number): number {
    const d = u.bug.stats.get('defence');
    return amount <= 0 || d === 1 ? amount : Math.max(1, Math.round(amount / d));
  }

  private heal(u: Unit, n: number): void {
    const b = u.bug;
    const gain = Math.min(this.toHealth(u, n), b.maxHealth - b.health);
    if (!b.alive || b.health <= 0 || gain <= 0) return;
    b.health += gain;
    this.events.push({ type: 'heal', unit: u.id, amount: gain });
  }

  /** A bug stands on (or touches) something of another team's that holds: how much it slows, 1 if it does not. */
  private stuckTo(u: Unit): number {
    const b = u.bug;
    if (!b.grounded || !b.alive) return 1;
    for (const s of this.sticky) {
      if (s.team === u.team) continue;
      for (let i = 0; i < s.pieces.length; i += PIECE) {
        if (toPiece(s.pieces, i, b.x, b.y, b.z, near) > b.species.radius + 0.45) continue;
        if (this.field.sample(near[0], near[1], near[2]) < 0) return s.slow;
      }
    }
    return 1;
  }

  /** Load a team's special attack. */
  private load(team: number, by: number): void {
    by *= this.passive(team, 'patience') || 1;
    const r = this.pools[team];
    const was = r.amount(CHARGE_POOL);
    if (was >= SKILL_FULL) return;
    r.set(CHARGE_POOL, was + by < SKILL_FULL ? was + by : SKILL_FULL);
    if (r.amount(CHARGE_POOL) >= SKILL_FULL) this.events.push({ type: 'skill', team });
  }

  /** Which bugs the webs hold now; the active one pulls at its web while it tries to walk or jump. */
  private holdInWebs(active: Unit, move: Readonly<BugInput>): void {
    for (const u of this.units) {
      const w = u.bug.alive ? this.webAt(u) : null;
      if (w && u.web !== w.id) this.events.push({ type: 'stuck', unit: u.id });
      u.web = w ? w.id : -1;
      u.bug.slow = w ? this.tuning.get(RULE.webSlow) : this.stuckTo(u);
      if (!w || u !== active || (move.move === 0 && !move.jump)) continue;
      if (w.honey) {
        // (set in caramel: no pulling out)
        if (w.set?.includes(u.id)) continue;
        // (each pulls on its own, and honey holds longer than silk)
        const pulls = (w.pulls ??= {});
        const left = (pulls[u.id] ?? Math.round(this.ticks(RULE.webTear) * this.tuning.get(RULE.honeyTear))) - 1;
        pulls[u.id] = left;
        if (left > 0) continue;
      } else if (--w.strength > 0) continue;
      u.web = -1;
      u.bug.slow = 1;
      if (w.honey) {
        // (out of honey: it alone is free, the honey holds the others on)
        (w.freed ??= []).push(u.id);
        this.events.push({ type: 'freed', unit: u.id });
        continue;
      }
      this.removeWeb(w, true);
      if (w.team >= 0 && w.team !== u.team && w.paste < 0) this.damage(u, this.passive(w.team, 'barbs'));
    }
  }

  /** The web a bug stands in (the oldest, if several), or null. */
  private webAt(u: Unit): Web | null {
    const b = u.bug;
    if (!b.grounded) return null;
    for (const w of this.webs) {
      if (w.paste >= 0 ? w.paste === u.team : b.species.silk) continue;
      if (w.freed?.includes(u.id)) continue;
      const dx = b.x - w.x;
      const dy = b.y - w.y;
      const dz = b.z - w.z;
      if (dx * dx + dy * dy + dz * dz > w.radius * w.radius) continue;
      // (over the same surface, not on the other side of a thin wall or on a ledge well above it)
      const up = dx * w.nx + dy * w.ny + dz * w.nz;
      if (b.nx * w.nx + b.ny * w.ny + b.nz * w.nz < 0 || up < -b.species.radius || up > b.species.radius * WEB_REACH + w.radius * 0.5) continue;
      return w;
    }
    return null;
  }

  private removeWeb(w: Web, torn: boolean): void {
    this.webs.splice(this.webs.indexOf(w), 1);
    this.events.push({ type: 'webGone', id: w.id, torn });
  }

  /** A dart ends: a bug it hits is hurt, the faster the more, and held by the web it bursts into. */
  /** A puff of pollen bursts: every bug in its cloud (not in a shelter) will sneeze in its next turn. */
  private puff(x: number, y: number, z: number, w: Weapon): void {
    const units: number[] = [];
    for (const u of this.units) {
      const b = u.bug;
      if (!b.alive || u.cover || this.sneezy.has(u.id)) continue;
      const dx = b.x - x;
      const dy = b.y - y;
      const dz = b.z - z;
      if (dx * dx + dy * dy + dz * dz > w.coverRadius * w.coverRadius) continue;
      this.sneezy.set(u.id, []);
      units.push(u.id);
    }
    this.lingerTicks = GAG_LINGER;
    this.events.push({ type: 'pollen', x, y, z, units });
  }

  /** A sneeze: thrown backwards a little, and up; a shot being charged is lost. */
  private sneeze(u: Unit): void {
    const b = u.bug;
    const s = this.tuning.get(RULE.sneeze);
    b.push(-b.fx * s, s * 0.8, -b.fz * s);
    const lost = this.charging;
    this.events.push({ type: 'sneeze', unit: u.id, lost });
    // (charging a shot: it goes off with the sneeze, the weakest it can be: a dribble)
    if (lost && this.phase === 'aim' && this.currentWeapon.maxSpeed > 0) {
      this.power = 0;
      const n = this.projectiles.length;
      this.fire(u, this.currentWeapon);
      // (a shot that goes off where it lands sits there a moment first: "pfft...")
      const p = this.projectiles.length > n ? this.projectiles[this.projectiles.length - 1] : null;
      if (p && p.weapon.kind !== 'grenade' && p.weapon.kind !== 'sac') p.sputter = DRIBBLE_SIT;
    } else {
      this.charging = false;
      this.power = 0;
    }
  }

  /** A balloon shot lands: on a bug, a balloon is tied to it, and up it goes. */
  private tieBalloon(p: Projectile): void {
    const b = p.touched(this.bugs);
    const u = b ? this.units[this.bugs.indexOf(b)] : null;
    this.lingerTicks = GAG_LINGER;
    if (!u || this.balloons.has(u.id) || u.cover) {
      this.events.push({ type: 'balloon', unit: -1, on: true, x: p.x, y: p.y, z: p.z });
      return;
    }
    this.balloons.set(u.id, 1);
    u.bug.buoyant = true;
    u.bug.buoyTop = u.bug.y + BUOY_HEIGHT;
    this.events.push({ type: 'balloon', unit: u.id, on: true, x: u.bug.x, y: u.bug.y, z: u.bug.z });
  }

  /** Where a bug's balloon is: over its head. */
  balloonAt(b: Bug): [number, number, number] {
    return [b.x, b.y + b.species.radius + BALLOON_UP, b.z];
  }

  /** Its balloon pops: it falls from where it is. */
  private pop(u: Unit): void {
    if (!this.balloons.delete(u.id)) return;
    u.bug.buoyant = false;
    // (a moment in the air, as if it has not seen yet that it has nothing to hold it; then down)
    u.bug.vx = u.bug.vy = u.bug.vz = 0;
    u.bug.hang = POP_HANG;
    const [x, y, z] = this.balloonAt(u.bug);
    this.events.push({ type: 'balloon', unit: u.id, on: false, x, y, z });
  }

  private arrowHit(p: Projectile): void {
    const speed = Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz);
    const l = speed > 1e-6 ? speed : 1;
    const dx = p.vx / l;
    const dy = p.vy / l;
    const dz = p.vz / l;
    const b = p.touched(this.bugs);
    this.lingerTicks = LINGER_TICKS;
    const u = b ? this.units[this.bugs.indexOf(b)] : null;
    this.events.push({ type: 'arrow', x: p.x, y: p.y, z: p.z, dx, dy, dz, unit: u ? u.id : -1 });
    if (u) {
      this.damage(u, Math.max(1, Math.round(p.weapon.damage * this.hard * Math.min(1, speed / p.weapon.maxSpeed))));
      this.openWeb(u.bug.x, u.bug.y, u.bug.z, p.weapon, true);
    } else this.openWeb(p.x, p.y, p.z, p.weapon, true);
  }

  /** A ball of silk lands: a web on the surface there; a bug it hits is hurt a little. */
  private castWeb(x: number, y: number, z: number, w: Weapon, owner: Bug | null): void {
    for (const u of this.units) {
      const b = u.bug;
      if (!b.alive || b === owner) continue;
      const dx = b.x - x;
      const dy = b.y - y;
      const dz = b.z - z;
      const reach = b.species.radius + 0.8;
      if (dx * dx + dy * dy + dz * dz < reach * reach) {
        this.damage(u, Math.round(w.damage * this.hard));
        // (it hit the bug: the web opens on what that bug stands on)
        x = b.x;
        y = b.y;
        z = b.z;
        break;
      }
    }
    this.openWeb(x, y, z, w, false);
  }


  /** A web on the surface nearest (x, y, z), if there is one near. */
  private openWeb(x: number, y: number, z: number, w: Weapon, grand: boolean, paste = -1): void {
    // (nothing near to hold on to: a bug hit in the air)
    const on = this.toSurface(x, y, z);
    if (!on) return;
    const id = this.nextWebId++;
    const team = this.units[this.active].team;
    const silk = paste < 0 && this.passive(team, 'strong-silk') ? this.tuning.get(RULE.strongSilkWide) : 1;
    const wide = (paste < 0 && hasPerk(this.units[this.active].cls, 'wide-webs') ? this.tuning.get(RULE.wideWebs) : 1) * silk;
    this.webs.push({ id, ...on, radius: w.webRadius * wide, turns: w.webTurns + (paste < 0 ? this.passive(team, 'strong-silk') : 0), strength: this.ticks(RULE.webTear), grand, paste, team });
    this.events.push({ type: 'web', id });
  }

  /** The place on the surface nearest (x, y, z), if there is one near: a few steps along the way to it. */
  private toSurface(x: number, y: number, z: number): Mark | null {
    for (let k = 0; k < 4; k++) {
      const d = surfaceDistance(this.field, x, y, z, aimed);
      x -= aimed[0] * d;
      y -= aimed[1] * d;
      z -= aimed[2] * d;
    }
    const d = surfaceDistance(this.field, x, y, z, aimed);
    const l = Math.sqrt(aimed[0] * aimed[0] + aimed[1] * aimed[1] + aimed[2] * aimed[2]);
    if (d > 1 || d < -1 || l < 0.5) return null;
    return { x, y, z, nx: aimed[0] / l, ny: aimed[1] / l, nz: aimed[2] / l };
  }

  /** The player points at a spot: the mark, if it is on a surface and near enough. */
  private setMark(unit: Unit, p: readonly [number, number, number], w: Weapon): void {
    const b = unit.bug;
    const dx = p[0] - b.x;
    const dy = p[1] - b.y;
    const dz = p[2] - b.z;
    if (!(dx * dx + dy * dy + dz * dz <= w.markRange * w.markRange)) {
      if (w.kind === 'comb') {
        this.mark = null;
        this.markWhy = 'too far';
      }
      return;
    }
    this.markWhy = '';
    const m = this.toSurface(p[0], p[1], p[2]);
    // (a spot in the air is none)
    // (a comb falls straight down: on ground that faces up; a spot it refuses is no mark)
    const near = m !== null && (m.x - p[0]) * (m.x - p[0]) + (m.y - p[1]) * (m.y - p[1]) + (m.z - p[2]) * (m.z - p[2]) < 9;
    if (w.kind === 'comb' && (!m || !near || m.ny < COMB_FLAT)) {
      this.mark = null;
      this.markWhy = m && near ? 'not flat' : 'no ground';
      return;
    }
    if (m && (m.x - p[0]) * (m.x - p[0]) + (m.y - p[1]) * (m.y - p[1]) + (m.z - p[2]) * (m.z - p[2]) < 9) this.mark = m;
  }

  /** One tick of a brood: it comes, covers every enemy near the mark and bites, and flees from the light. */
  private broodTick(c: Brood, owner: Unit): void {
    const w = this.currentWeapon;
    c.ticks++;
    if (c.ticks === BROOD_COVER) {
      const radius = w.coverRadius + this.passive(owner.team, 'wider-swarm');
      this.tire(c.at.x, c.at.y, c.at.z, 1);
      for (const u of this.units) {
        const b = u.bug;
        if (!b.alive || u.team === owner.team) continue;
        const dx = b.x - c.at.x;
        const dy = b.y - c.at.y;
        const dz = b.z - c.at.z;
        let d = Math.sqrt(dx * dx + dy * dy + dz * dz) - b.species.radius;
        if (d < 0) d = 0;
        if (d > radius) continue;
        c.units.push(u.id);
        c.harm.push(Math.round(w.damage * this.hard * this.tired * (1 - ((1 - BROOD_EDGE) * d) / radius)));
      }
      this.events.push({ type: 'cover', x: c.at.x, y: c.at.y, z: c.at.z, units: c.units });
    }
    const since = c.ticks - BROOD_COVER;
    if (since > 0 && since % BROOD_BITE_TICKS === 0 && since <= BROOD_BITES * BROOD_BITE_TICKS) {
      const k = since / BROOD_BITE_TICKS;
      for (let i = 0; i < c.units.length; i++)
        this.struck(this.units[c.units[i]], Math.floor((c.harm[i] * k) / BROOD_BITES) - Math.floor((c.harm[i] * (k - 1)) / BROOD_BITES), SWARMING);
    }
    if (c.ticks < BROOD_LIGHT) return;
    for (const id of c.units) {
      const b = this.units[id].bug;
      if (b.alive) {
        const k = this.tuning.get(RULE.broodThrow);
        b.push(b.nx * k, b.ny * k, b.nz * k);
      }
    }
    this.brood = null;
    this.events.push({ type: 'lights', x: c.at.x, y: c.at.y, z: c.at.z, units: c.units });
    this.lingerTicks = LINGER_TICKS;
  }

  /** How far the wind carries a falling comb now (x, z). */
  combDrift(): [number, number] {
    const t = COMB_DROP / TICK_RATE;
    const k = 0.5 * t * t * this.tuning.get(RULE.combDrift);
    return [this.windX * k, this.windZ * k];
  }

  /**
   * Where a comb let go over `at` lands: the wind carries it as it falls, as it carries a shot (`RULE.combDrift`), onto the
   * ground under that place (down to a ledge below); null: nothing under it there, it falls out of the world.
   */
  combLanding(at: Mark): Mark | null {
    let [ox, oz] = this.combDrift();
    // (under a low ceiling: from under it)
    const room = this.field.raycast(at.x, at.y + 0.5, at.z, 0, 1, 0, COMB_OVER);
    const top = at.y + (room < 0 ? COMB_OVER : Math.max(0.6, room + 0.1));
    // (carried sideways over the mark: something in the way stops it there, and it falls beside it)
    const l = Math.sqrt(ox * ox + oz * oz);
    if (l > 0.05) {
      const t = this.field.raycast(at.x, top, at.z, ox / l, 0, oz / l, l);
      if (t >= 0) {
        const k = t > COMB_WALL ? (t - COMB_WALL) / l : 0;
        ox *= k;
        oz *= k;
      }
    }
    const x = at.x + ox;
    const z = at.z + oz;
    if (this.field.sample(x, top, z) < 0) return null;
    const down = this.field.raycast(x, top, z, 0, -1, 0, COMB_OVER + COMB_BELOW);
    if (down < 0) return null;
    const m = this.toSurface(x, top - down, z);
    return m && m.ny >= COMB_STEEP ? m : null;
  }

  /** Whether a bug is set in caramel: it skips its turns while that honey holds it. */
  encased(u: Unit): boolean {
    if (u.web < 0 || !u.bug.alive) return false;
    const w = this.webs.find((q) => q.id === u.web);
    return w?.hardened === true && w.set?.includes(u.id) === true;
  }

  /**
   * How far a comb that lands at `at` is from bug `u` (beyond its body), if it reaches it there: within `radius`, and no
   * solid ground between them (a bug on a shelf below, or in a tunnel under it, is safe); -1: it does not.
   */
  combReach(at: Mark, u: Unit, radius: number): number {
    const b = u.bug;
    const dx = b.x - at.x;
    const dy = b.y - at.y;
    const dz = b.z - at.z;
    let d = Math.sqrt(dx * dx + dy * dy + dz * dz) - b.species.radius;
    if (d < 0) d = 0;
    if (d > radius) return -1;
    const sx = at.x + at.nx * 0.8;
    const sy = at.y + at.ny * 0.8;
    const sz = at.z + at.nz * 0.8;
    const ex = b.x - sx;
    const ey = b.y - sy;
    const ez = b.z - sz;
    const el = Math.sqrt(ex * ex + ey * ey + ez * ez);
    if (el > b.species.radius && this.field.raycast(sx, sy, sz, ex / el, ey / el, ez / el, el - b.species.radius) >= 0) return -1;
    return d;
  }

  /** A comb is let go over the mark: where it lands (the wind carries it), how high it falls from (under a ceiling, less). */
  private dropComb(unit: Unit, at: Mark): void {
    const land = this.combLanding(at);
    const o = land ?? at;
    const t = this.field.raycast(o.x, o.y + 1, o.z, 0, 1, 0, COMB_HIGH);
    const high = t < 0 ? COMB_HIGH : Math.max(3, t - 0.5);
    this.comb = { at, land, ticks: 0 };
    this.events.push({ type: 'comb', unit: unit.id, x: at.x, y: at.y, z: at.z, nx: at.nx, ny: at.ny, nz: at.nz, lx: o.x, ly: land ? o.y : o.y - COMB_BELOW, lz: o.z, lost: !land, high, ticks: COMB_DROP });
  }

  /** One tick of a comb on its way down; when it lands, it breaks: it hurts and throws the enemies near, and pours its honey. */
  private combTick(c: Comb, owner: Unit): void {
    if (++c.ticks < COMB_DROP) return;
    this.comb = null;
    this.lingerTicks = COMB_LINGER;
    const at = c.land;
    // (carried off the edge by the wind: it falls out of the world)
    if (!at) {
      this.events.push({ type: 'combHit', x: c.at.x, y: c.at.y - COMB_BELOW, z: c.at.z, units: [], web: -1 });
      return;
    }
    const w = this.currentWeapon;
    const { x, y, z } = at;
    // (it breaks, it does not blow up: no crater; a web where it lands is gone)
    this.lookTicks = Math.max(this.lookTicks, LOOK_BLAST_TICKS);
    for (let q = this.webs.length - 1; q >= 0; q--) {
      const s = this.webs[q];
      const near = COMB_WEB + s.radius * 0.5;
      if ((s.x - x) * (s.x - x) + (s.y - y) * (s.y - y) + (s.z - z) * (s.z - z) < near * near) this.removeWeb(s, true);
    }
    const radius = w.coverRadius;
    const hurt: number[] = [];
    for (const u of this.units) {
      const b = u.bug;
      if (!b.alive || u.team === owner.team) continue;
      const d = this.combReach(at, u, radius);
      if (d < 0) continue;
      hurt.push(u.id);
      this.struck(u, Math.round(w.damage * this.hard * this.tired * (1 - ((1 - COMB_EDGE) * d) / radius)), tagsOf(w.id));
      if (!b.alive || u.cover) continue;
      // (thrown out from under it a little, and up: it lands back in the honey)
      const dx = b.x - x;
      const dz = b.z - z;
      const hl = Math.sqrt(dx * dx + dz * dz);
      const k = COMB_THROW * (1 - d / radius) + 1.5;
      b.push(hl > 0.1 ? (dx / hl) * k * 0.25 : 0, k, hl > 0.1 ? (dz / hl) * k * 0.25 : 0);
    }
    const web = this.pour(at, w.webRadius, w.webTurns * this.teams.length, owner.team);
    this.events.push({ type: 'combHit', x, y, z, units: hurt, web });
  }

  /** A puddle of honey on the ground at a place, that holds every team but `team` (it takes the place of honey right there); its web id. */
  private pour(on: Mark, radius: number, turns: number, team: number): number {
    for (let q = this.webs.length - 1; q >= 0; q--) {
      const s = this.webs[q];
      const near = radius * 0.5;
      if (s.honey && (s.x - on.x) * (s.x - on.x) + (s.y - on.y) * (s.y - on.y) + (s.z - on.z) * (s.z - on.z) < near * near) this.removeWeb(s, false);
    }
    const id = this.nextWebId++;
    this.webs.push({ id, x: on.x, y: on.y, z: on.z, nx: on.nx, ny: on.ny, nz: on.nz, radius, turns, strength: this.ticks(RULE.webTear), grand: false, paste: team, team, honey: true });
    this.events.push({ type: 'web', id });
    return id;
  }

  /**
   * Fire of the honey's own side on it: it hardens into a lump of caramel, solid ground (a rounded hexagon, three flat
   * pieces across each other), seated on the ground under the honey. An enemy in it is set in it (a hole in the caramel
   * as big as it, burnt: `RULE.caramelBurn`), and the honey round it holds on a round longer; a bug of its own side is
   * lifted onto it, where there is room. Honey hardens once.
   */
  private caramel(w: Web): void {
    const nx = w.nx;
    const ny = w.ny;
    const nz = w.nz;
    // (on the ground there now: a blast may have dug it away; none near, and the honey is just gone)
    const down = this.field.raycast(w.x + nx, w.y + ny, w.z + nz, -nx, -ny, -nz, CARAMEL_SEAT);
    if (down < 0 || !this.field.deposit) {
      this.removeWeb(w, true);
      return;
    }
    w.hardened = true;
    // (it holds a round from now)
    w.turns = this.teams.length;
    // (in a crater the fire dug: it runs down and fills it, up to where the honey lay)
    const deep = down > 1 ? down - 1 : 0;
    const thick = CARAMEL_THICK + deep * 0.5;
    // (two ways across the ground there, square to each other)
    let ax = 0;
    let ay = 0;
    let az = 0;
    if (ny > 0.9 || ny < -0.9) ax = 1;
    else ay = 1;
    let tx = ay * nz - az * ny;
    let ty = az * nx - ax * nz;
    let tz = ax * ny - ay * nx;
    const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
    tx /= tl;
    ty /= tl;
    tz /= tl;
    const sx = ny * tz - nz * ty;
    const sy = nz * tx - nx * tz;
    const sz = nx * ty - ny * tx;
    const R = w.radius * CARAMEL_WIDE;
    const cx = w.x + nx * (0.35 - deep * 0.5);
    const cy = w.y + ny * (0.35 - deep * 0.5);
    const cz = w.z + nz * (0.35 - deep * 0.5);
    const pieces: number[] = [];
    // (cos and sin of 0, 60 and 120 degrees)
    const C = [1, 0.5, -0.5];
    const S = [0, 0.8660254037844386, 0.8660254037844386];
    for (let k = 0; k < 3; k++) {
      const ux = (tx * C[k] + sx * S[k]) * R;
      const uy = (ty * C[k] + sy * S[k]) * R;
      const uz = (tz * C[k] + sz * S[k]) * R;
      const v = R * 0.57;
      pieces.push(cx, cy, cz, ux, uy, uz, (sx * C[k] - tx * S[k]) * v, (sy * C[k] - ty * S[k]) * v, (sz * C[k] - tz * S[k]) * v, thick, 0);
    }
    this.field.deposit(pieces, 'caramel');
    const set: Unit[] = [];
    for (const u of this.units) {
      const b = u.bug;
      if (!b.alive) continue;
      const rx = b.x - cx;
      const ry = b.y - cy;
      const rz = b.z - cz;
      const h = rx * nx + ry * ny + rz * nz;
      const px = rx - nx * h;
      const py = ry - ny * h;
      const pz = rz - nz * h;
      if (px * px + py * py + pz * pz > (R + b.species.radius) * (R + b.species.radius) || h < -1 - deep || h > thick + b.species.radius * 2) continue;
      // (an enemy the honey holds is set in it, in a hole of its own; any other bug there is not buried: a hole, or lifted onto it)
      const hole = (): void => this.field.carve(b.x, b.y, b.z, b.species.radius + CARAMEL_ROOM, false, false);
      if (u.cover) {
        hole();
        continue;
      }
      if (u.team !== w.paste) {
        hole();
        if (u.web === w.id && !w.freed?.includes(u.id)) set.push(u);
        continue;
      }
      const lift = thick + b.species.radius + 0.05 - h;
      if (lift <= 0) continue;
      // (onto its top, if there is room there: not into a ceiling; else a hole)
      if (this.field.sample(b.x + nx * lift, b.y + ny * lift, b.z + nz * lift) < b.species.radius * 0.5) {
        hole();
        continue;
      }
      b.x += nx * lift;
      b.y += ny * lift;
      b.z += nz * lift;
      b.push(0, 0, 0);
    }
    w.set = set.map((u) => u.id);
    this.events.push({ type: 'caramel', x: cx, y: cy, z: cz, nx, ny, nz, radius: R, half: thick, units: w.set, web: w.id, honey: w.radius });
    for (const u of set) {
      u.web = w.id;
      this.damage(u, Math.round(this.tuning.get(RULE.caramelBurn) * this.hard));
      this.events.push({ type: 'reacted', unit: u.id, word: 'set in caramel' });
    }
  }

  // ---------------------------------------------------------------- building and hiding

  /** The pieces a build weapon would lay right before the unit (a bridge: along its aim); none: no room. */
  piecesFor(u: Unit, w: Weapon, out: number[]): number[] {
    const b = u.bug;
    before(b, site);
    if (w.kind === 'wall') wallPieces(this.field, site, out);
    else {
      site.x = b.x - b.nx * b.species.radius;
      site.y = b.y - b.ny * b.species.radius;
      site.z = b.z - b.nz * b.species.radius;
      const [dx, dy, dz] = this.aimDirection(u, aimed);
      bridgePieces(this.field, site, dx, dy, dz, SPANS, out);
    }
    return this.allowed(out);
  }

  /** What of the pieces may be laid: not into a bug, a box, or where nobody may go. */
  private allowed(out: number[]): number[] {
    let n = 0;
    for (let i = 0; i < out.length; i += PIECE) {
      if (this.options.confine && !this.options.confine(out[i], out[i + 1], out[i + 2])) continue;
      if (!this.roomFor(out, i)) continue;
      for (let k = 0; k < PIECE; k++) out[n + k] = out[i + k];
      n += PIECE;
    }
    out.length = n;
    // (next to nothing left of it)
    if (laid(this.field, out) < 3) out.length = 0;
    return out;
  }

  /** The surface at a place, as a site: level ground stays level. False: there is none. */
  private siteAt(x: number, y: number, z: number): boolean {
    const d = surfaceDistance(this.field, x, y, z, near);
    if (!(d < 1 && d > -1)) return false;
    const level = near[1] > 0.6;
    site.x = x;
    site.y = y;
    site.z = z;
    site.nx = level ? 0 : near[0];
    site.ny = level ? 1 : near[1];
    site.nz = level ? 0 : near[2];
    return true;
  }

  /** What putting a weapon at a place comes to: why not, or '' and (a wall, a bridge) its pieces in `out`. */
  tryPlace(u: Unit, w: Weapon, p: Place, out: number[]): NoPlace {
    out.length = 0;
    const b = u.bug;
    const [x, y, z] = p;
    if (!p.every(Number.isFinite)) return 'no ground';
    if (w.kind !== 'shelter' && this.built) return 'once a turn';
    const dx = x - b.x;
    const dy = y - b.y;
    const dz = z - b.z;
    if (dx * dx + dy * dy + dz * dz > w.reach * w.reach) return 'too far';
    if (!this.siteAt(x, y, z)) return 'no ground';
    if (w.kind === 'shelter') return u.web >= 0 ? 'no room' : this.walksTo(u, x, y, z) ? '' : 'no way there';
    let [fx, fy, fz] = [p[3], p[4], p[5]];
    const far = Math.sqrt(fx * fx + fy * fy + fz * fz);
    const up = fx * site.nx + fy * site.ny + fz * site.nz;
    let tx = fx - site.nx * up;
    let ty = fy - site.ny * up;
    let tz = fz - site.nz * up;
    const l = Math.sqrt(tx * tx + ty * ty + tz * tz);
    if (l < 1e-3) return 'too short';
    tx /= l;
    ty /= l;
    tz /= l;
    site.fx = tx;
    site.fy = ty;
    site.fz = tz;
    if (w.kind === 'wall') wallPieces(this.field, site, out);
    else {
      const count = Math.min(SPANS, Math.ceil(far / SPAN));
      if (count < 4) return 'too short';
      fx /= far;
      fy /= far;
      fz /= far;
      bridgePieces(this.field, site, fx, fy, fz, count, out);
    }
    // (a bridge that lies in the ground it goes over is none)
    if (w.kind === 'bridge' && laid(this.field, out) < 3) {
      out.length = 0;
      return 'nothing to bridge';
    }
    return this.allowed(out).length > 0 ? '' : 'no room';
  }

  /** Whether the bug gets to a place by running straight at it. */
  private walksTo(u: Unit, x: number, y: number, z: number): boolean {
    const b = new Bug(u.bug.species);
    b.copy(u.bug);
    for (let n = 0; n < GO_TICKS; n++) {
      const near2 = this.towards(b, x, y, z);
      if (near2) return true;
      b.step(this.field, goInput);
      if (!b.alive || b.airTicks > 22 || (b.justLanded && b.lastImpact > this.tuning.get(RULE.fallSafe))) return false;
    }
    return false;
  }

  /** Set the input that runs a bug at a place; true: it is there. */
  private towards(b: Bug, x: number, y: number, z: number): boolean {
    const dx = x - b.x;
    const dz = z - b.z;
    const dy = y - (b.y - b.ny * b.species.radius);
    const l = Math.sqrt(dx * dx + dz * dz);
    if (l < GO_NEAR && dy < 2 && dy > -2 && b.grounded) return true;
    goInput.faceX = l > 0.05 ? dx / l : 0;
    goInput.faceZ = l > 0.05 ? dz / l : 0;
    return false;
  }

  private putAt(u: Unit, w: Weapon, p: Place): void {
    const pieces: number[] = [];
    if (this.tryPlace(u, w, p, pieces) !== '') {
      this.events.push({ type: 'noRoom', unit: u.id });
      return;
    }
    if (w.kind === 'shelter') this.going = { x: p[0], y: p[1], z: p[2], w, left: GO_TICKS };
    else this.lay(u, w, pieces);
  }

  /** One tick of a bug on its way to hide. */
  private goHide(u: Unit): Readonly<BugInput> {
    const g = this.going;
    if (!g) return IDLE;
    if (this.towards(u.bug, g.x, g.y, g.z)) {
      this.going = null;
      this.shelter(u, g.w);
      return IDLE;
    }
    if (--g.left <= 0 || this.turnTicks <= 0) {
      this.going = null;
      if (this.turnTicks <= 0) this.endAim();
      return IDLE;
    }
    return goInput;
  }

  private roomFor(p: readonly number[], i: number): boolean {
    for (const q of this.units) {
      const b = q.bug;
      if (!b.alive) continue;
      const d = toPiece(p, i, b.x, b.y, b.z, near);
      if (d >= b.species.radius + BUILD_ROOM) continue;
      // (under its own feet is no harm)
      if ((near[0] - b.x) * b.nx + (near[1] - b.y) * b.ny + (near[2] - b.z) * b.nz > -(b.species.radius * 0.8 + p[i + 9] * 0.5)) return false;
    }
    const reach = Math.sqrt(p[i + 3] * p[i + 3] + p[i + 4] * p[i + 4] + p[i + 5] * p[i + 5]) + p[i + 9];
    for (const it of this.items.near(p[i], p[i + 1], p[i + 2], reach + BOX + 2)) if (toPiece(p, i, it.x, it.y, it.z, near) < BOX) return false;
    return true;
  }

  /** Lay it; the turn goes on, with the weapon the team had before. */
  private build(u: Unit, w: Weapon): void {
    const pieces: number[] = [];
    if (this.built || !this.field.deposit || this.piecesFor(u, w, pieces).length === 0) {
      this.events.push({ type: 'noRoom', unit: u.id });
      return;
    }
    this.lay(u, w, pieces);
  }

  private lay(u: Unit, w: Weapon, pieces: readonly number[]): void {
    this.field.deposit?.(pieces);
    // (many hands: once a match, two in one turn)
    const r = this.pools[u.team];
    if (r.amount(AGAIN_POOL) > 0 && this.builtOnce) r.give(AGAIN_POOL, -1);
    this.built = r.amount(AGAIN_POOL) <= 0 || this.builtOnce;
    this.builtOnce = true;
    this.use(u, abilityAt(weaponIndex(w)));
    if (w === SILK_CURTAIN) this.curtains.push({ team: u.team, pieces: [...pieces], left: CATCHES + this.passive(u.team, 'double-weave') });
    const slow = w.species === 'spider' && w.kind === 'bridge' ? this.passive(u.team, 'trapline') : w.species === 'bee' ? this.passive(u.team, 'honey-trap') : 0;
    if (slow > 0) this.sticky.push({ team: u.team, pieces: [...pieces], slow });
    const id = this.structures.length;
    this.structures.push({ id, team: u.team, weapon: w, tags: tagsOf(w.id), pieces: [...pieces], fire: new Map(), gone: new Set() });
    this.events.push({ type: 'built', build: id, unit: u.id, weapon: w.id, pieces });
    this.weapon = this.keptBy(u);
    // (webs under it are gone)
    for (let q = this.webs.length - 1; q >= 0; q--) {
      const s = this.webs[q];
      if (this.field.sample(s.x + s.nx, s.y + s.ny, s.z + s.nz) < 0) this.removeWeb(s, true);
    }
  }

  /** Hide: instead of a shot. */
  private shelter(u: Unit, w: Weapon): void {
    if (u.web >= 0) {
      this.events.push({ type: 'noRoom', unit: u.id });
      return;
    }
    u.cover = w;
    u.coverLeft = (w.coverHealth ?? 0) + (w.species === 'cockroach' ? this.passive(u.team, 'thick-skin') : 0);
    this.events.push({ type: 'hide', unit: u.id, weapon: w.id });
    this.use(u, abilityAt(weaponIndex(w)));
    this.load(u.team, SKILL_HIDE);
    this.events.push({ type: 'fire', unit: u.id, weapon: w.id });
    this.phase = 'flight';
    this.retreatTicks = HIDE_TICKS;
  }

  /** Out of its shelter. */
  private bare(u: Unit, broken: boolean): void {
    if (!u.cover) return;
    u.cover = null;
    u.coverLeft = 0;
    this.events.push({ type: 'bared', unit: u.id, broken });
  }

  /** What a blow of this much would do to a unit, as it is now. */
  dealt(u: Unit, amount: number): number {
    return this.toHealth(u, u.cover ? amount - Math.min(u.coverLeft, Math.floor(amount * (u.cover.cover ?? 0))) : amount);
  }

  /** The curtain of another team that a shot is at, or null. */
  curtainAt(p: Projectile, team: number): { left: number; readonly team: number } | null {
    for (const c of this.curtains) {
      if (c.team === team) continue;
      for (let i = 0; i < c.pieces.length; i += PIECE) {
        if (toPiece(c.pieces, i, p.x, p.y, p.z, near) > CURTAIN_NEAR) continue;
        // (what of it still stands there)
        if (this.field.sample(near[0], near[1], near[2]) < 0) return c;
      }
    }
    return null;
  }

  /** A curtain catches a shot (a great dart tears it); after the last one it is a wall like any other. */
  private caught(p: Projectile): boolean {
    const c = this.curtainAt(p, this.teamOf(p.owner));
    if (!c) return false;
    const through = p.weapon.kind === 'arrow';
    c.left = through ? 0 : c.left - 1;
    if (c.left <= 0) this.curtains.splice(this.curtains.findIndex((q) => q === c), 1);
    if (!through) this.tally[c.team].blocked += CAUGHT_WORTH;
    if (!through) this.events.push({ type: 'caught', x: p.x, y: p.y, z: p.z });
    return !through;
  }

  private teamOf(b: Bug | null): number {
    return b ? this.units[this.bugs.indexOf(b)].team : -1;
  }

  private movement(input: Readonly<MatchInput>): Readonly<BugInput> {
    bugInput.move = input.move;
    bugInput.turn = input.turn * ramp(this.turnHeld);
    bugInput.faceX = input.faceX;
    bugInput.faceZ = input.faceZ;
    bugInput.jump = input.jump;
    bugInput.run = input.run;
    return bugInput;
  }

  private fire(unit: Unit, w: Weapon): void {
    this.charging = false;
    this.events.push({ type: 'fire', unit: unit.id, weapon: w.id });
    const index = weaponIndex(w);
    // (what it costs: a found weapon's use, a special attack's charge)
    this.use(unit, abilityAt(index));
    this.hard = unit.boost ? this.tuning.get(RULE.overclock) : 1;
    unit.boost = false;
    if (w.kind === 'lift' && !this.torn) this.tearOut(unit, w);
    this.torn = false;
    if (w.kind === 'tunnel') this.dig(unit, w);
    else if (w.kind === 'trap') this.openWeb(unit.bug.x, unit.bug.y, unit.bug.z, w, false, unit.team);
    else if (w.kind === 'column') {
      const power = this.power < MIN_POWER ? MIN_POWER : this.power;
      this.column = { head: this.columnHead(unit), path: [], left: Math.round(this.ticks(RULE.march) * power * (this.passive(unit.team, 'long-march') || 1)), swarm: 0, still: 0, victim: -1 };
    } else if (w.kind === 'flock') this.flock = this.newFlock(unit);
    else if (w.kind === 'brood' && this.mark) this.brood = { at: this.mark, ticks: 0, units: [], harm: [] };
    else if (w.kind === 'comb' && this.mark) this.dropComb(unit, this.mark);
    else if (w.kind === 'gale') {
      // (the bugs it throws are looked at as they fly: from its last hit on)
      this.lingerTicks = this.gale(unit, w) + GALE_LINGER;
    } else if (w.kind === 'melee') {
      this.grip(unit, w);
      this.lingerTicks = GRIP_LINGER;
    } else if (w.kind === 'pounce') this.lingerTicks = this.leap(unit, w) + GRIP_LINGER;
    else if (w.kind === 'swing') this.setSwinging(unit, w);
    else this.projectiles.push(this.makeProjectile(unit, w, this.power));
    this.phase = 'flight';
    this.retreatTicks = w.sceneTicks > 0 ? 0 : this.ticks(RULE.retreat);
    this.retreatAfter = this.retreatTicks === 0;
    this.stance = false;
  }

  /**
   * Who a gale of `u`'s along `dir` (unit) would throw, and how: every bug in its cone, within its reach, with nothing solid
   * between (a shelter keeps its bug where it is, a web holds its own); `f`: 1 right before it, 0 at its far end.
   */
  galeHits(u: Unit, w: Weapon, dir: ArrayLike<number>, from: Bug = u.bug): { unit: Unit; f: number }[] {
    const b = from;
    const out: { unit: Unit; f: number }[] = [];
    const reach = w.reach;
    const cone = w.cone ?? 1;
    for (const q of this.units) {
      if (q === u || !q.bug.alive || q.cover || q.web >= 0) continue;
      const dx = q.bug.x - b.x;
      const dy = q.bug.y - b.y;
      const dz = q.bug.z - b.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < 1e-6 || d > reach) continue;
      if ((dx * dir[0] + dy * dir[1] + dz * dir[2]) / d < cone) continue;
      // (a wall between: the gale goes round, not through)
      const clear = d - q.bug.species.radius;
      if (clear > 0 && this.field.raycast(b.x, b.y, b.z, dx / d, dy / d, dz / d, clear) >= 0) continue;
      out.push({ unit: q, f: 1 - d / reach });
    }
    return out;
  }

  /** A gale along the aim: what it reaches is thrown away along it, lifted a little, and hurt a little. */
  /** A gale goes out; the ticks until its front gets to the last bug it reaches. */
  private gale(u: Unit, w: Weapon): number {
    const b = u.bug;
    const [dx, dy, dz] = galeDirection(b, u.aimH, u.aimV, aimed);
    const hits = this.galeHits(u, w, [dx, dy, dz]);
    // (along the aim, and a little up)
    let px = dx;
    let py = dy + GALE_LIFT;
    let pz = dz;
    const pl = Math.sqrt(px * px + py * py + pz * pz) || 1;
    px /= pl;
    py /= pl;
    pz /= pl;
    this.events.push({ type: 'gale', unit: u.id, x: b.x, y: b.y, z: b.z, dx, dy, dz, reach: w.reach, cone: w.cone ?? 1, hit: hits.map((h) => h.unit.id) });
    // (and the wind of the next turn blows its way, as hard as the wind may)
    const hl = Math.sqrt(dx * dx + dz * dz);
    this.galeWind = hl > 0.1 ? [dx / hl, dz / hl] : null;
    // (each bug is thrown when the front gets to it)
    let last = 0;
    for (const { unit: q, f } of hits) {
      const at = Math.ceil(((1 - f) * w.reach * TICK_RATE) / GALE_SPEED);
      const speed = galeSpeed(w, f);
      this.gusts.push({ unit: q.id, at: this.tick + at, vx: px * speed, vy: py * speed, vz: pz * speed, damage: Math.round(w.damage * this.hard) });
      if (at > last) last = at;
    }
    return last;
  }

  /** The gale's front gets to the bugs it reaches now: each is hurt, and thrown. */
  private galeTick(): void {
    for (let i = 0; i < this.gusts.length; i++) {
      const g = this.gusts[i];
      if (g.at > this.tick) continue;
      this.gusts.splice(i--, 1);
      const q = this.units[g.unit];
      if (!q.bug.alive) continue;
      this.events.push({ type: 'galeHit', unit: q.id, vx: g.vx, vy: g.vy, vz: g.vz });
      this.struck(q, g.damage, GALE_TAGS);
      if (q.bug.alive && !hasPerk(q.cls, 'heavy')) q.bug.push(g.vx, g.vy, g.vz);
    }
  }

  /** The enemy a grip of `u`'s would take: the nearest right before it, in its reach, not in a shelter (none: null). */
  gripTarget(u: Unit, w: Weapon): Unit | null {
    const b = u.bug;
    let best: Unit | null = null;
    let bd = Infinity;
    for (const q of this.units) {
      if (q.team === u.team || !q.bug.alive || q.cover) continue;
      const dx = q.bug.x - b.x;
      const dy = q.bug.y - b.y;
      const dz = q.bug.z - b.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < 1e-6 || d > b.species.radius + q.bug.species.radius + w.reach) continue;
      if ((dx * b.hx + dy * b.hy + dz * b.hz) / d < GRIP_FRONT) continue;
      if (d < bd) {
        bd = d;
        best = q;
      }
    }
    return best;
  }

  /** A grip: the enemy right before it is bitten and thrown over its back (a web holds its own: bitten only). */
  private grip(u: Unit, w: Weapon): void {
    const q = this.gripTarget(u, w);
    if (!q) return;
    const b = u.bug;
    // (back, the way it does not face, on the level; and up)
    let bx = -b.hx;
    let bz = -b.hz;
    const l = Math.sqrt(bx * bx + bz * bz);
    if (l > 0.2) {
      bx /= l;
      bz /= l;
    } else {
      const [dx, , dz] = this.aimDirection(u, aimed);
      const k = Math.sqrt(dx * dx + dz * dz) || 1;
      bx = -dx / k;
      bz = -dz / k;
    }
    const push = w.push ?? 0;
    const held = q.web >= 0;
    const vx = held ? 0 : bx * push;
    const vy = held ? 0 : GRIP_LIFT;
    const vz = held ? 0 : bz * push;
    this.events.push({ type: 'grip', unit: u.id, target: q.id, vx, vy, vz });
    this.struck(q, Math.round(w.damage * this.hard), GRIP_TAGS);
    if (!q.bug.alive || held) return;
    // (lifted over its head first, where there is room, so it goes over its back, not into it)
    if (this.gripHold(u, q, aimed)) {
      q.bug.x = aimed[0];
      q.bug.y = aimed[1];
      q.bug.z = aimed[2];
      q.bug.vx = q.bug.vy = q.bug.vz = 0;
    }
    q.bug.push(vx, vy, vz);
  }

  /** Where a grip of `u`'s lifts `q` before it throws it: over its head (into `out`); false: no room there, it is thrown from where it is. */
  gripHold(u: Unit, q: Unit, out: Float64Array): boolean {
    const b = u.bug;
    const up = b.species.radius + q.bug.species.radius + 0.3;
    out[0] = b.x + b.nx * up;
    out[1] = b.y + b.ny * up;
    out[2] = b.z + b.nz * up;
    return this.field.sample(out[0], out[1], out[2]) > q.bug.species.radius;
  }

  /** A wall or bridge of `u`'s team that a mend of its would take: the nearest with something to mend, in reach (none: null). */
  mendTarget(u: Unit, w: Weapon): Structure | null {
    const b = u.bug;
    let best: Structure | null = null;
    let bd = w.reach * w.reach;
    for (const s of this.structures) {
      if (s.team !== u.team || (s.weapon.kind !== 'wall' && s.weapon.kind !== 'bridge')) continue;
      let hurt = s.fire.size > 0;
      let near = Infinity;
      for (let i = 0; i < s.pieces.length; i += PIECE) {
        if (!hurt && !this.stands(s, i) && this.roomFor(s.pieces, i)) hurt = true;
        const dx = s.pieces[i] - b.x;
        const dy = s.pieces[i + 1] - b.y;
        const dz = s.pieces[i + 2] - b.z;
        const d = dx * dx + dy * dy + dz * dz;
        if (d < near) near = d;
      }
      if (hurt && near <= bd) {
        bd = near;
        best = s;
      }
    }
    return best;
  }

  /** A worker mends: what was blown or burnt off grows back where there is room, its fire goes out. The turn goes on. */
  private mend(u: Unit, w: Weapon): void {
    const a = abilityAt(weaponIndex(w));
    const s = this.spentThisTurn(a) || !u.bug.alive ? null : this.mendTarget(u, w);
    if (!s) {
      this.events.push({ type: 'noRoom', unit: u.id, why: this.spentThisTurn(a) ? 'once a turn' : 'no broken wall or bridge of yours near' });
      return;
    }
    this.use(u, a);
    for (const slot of s.fire.keys()) this.events.push({ type: 'fireOut', build: s.id, slot });
    s.fire.clear();
    let back = 0;
    let first = -1;
    for (let i = 0; i < s.pieces.length; i += PIECE) {
      if (this.stands(s, i) || !this.roomFor(s.pieces, i)) continue;
      this.field.deposit?.(s.pieces.slice(i, i + PIECE));
      s.gone.delete(s.pieces[i + 10]);
      if (first < 0) first = i;
      back++;
    }
    const at = first < 0 ? 0 : first;
    if (back > 0) {
      const gone: number[] = [];
      for (let i = 0; i < s.pieces.length; i += PIECE) if (!this.stands(s, i)) gone.push(s.pieces[i + 10]);
      this.events.push({ type: 'regrown', build: s.id, slot: s.pieces[at + 10], gone, x: s.pieces[at], y: s.pieces[at + 1], z: s.pieces[at + 2] });
    }
    this.events.push({ type: 'mend', unit: u.id, build: s.id, pieces: back, x: s.pieces[at], y: s.pieces[at + 1], z: s.pieces[at + 2] });
    if (this.phase === 'aim') this.weapon = this.keptBy(u);
  }

  /**
   * The enemy a scent of `u`'s would mark: the one nearest the way it faces, within its reach and cone; walls do not stop
   * it, nor how high it aims (a scent is smelt along the ground: the angle on the level only) (none: null).
   */
  scentTarget(u: Unit, w: Weapon): Unit | null {
    const b = u.bug;
    this.aimDirection(u, aimed);
    let ax = aimed[0];
    let az = aimed[2];
    let al = Math.sqrt(ax * ax + az * az);
    // (aimed straight up or down: the way its body faces)
    if (al < 0.2) {
      ax = b.hx;
      az = b.hz;
      al = Math.sqrt(ax * ax + az * az) || 1;
    }
    ax /= al;
    az /= al;
    let best: Unit | null = null;
    let bc = w.cone ?? 1;
    for (const q of this.units) {
      if (q.team === u.team || !q.bug.alive) continue;
      const dx = q.bug.x - b.x;
      const dy = q.bug.y - b.y;
      const dz = q.bug.z - b.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const l = Math.sqrt(dx * dx + dz * dz);
      if (l < 1e-6 || d > w.reach) continue;
      const c = (dx * ax + dz * az) / l;
      if (c >= bc) {
        bc = c;
        best = q;
      }
    }
    return best;
  }

  /** Whether `team` has marked unit `id` by scent. */
  scented(team: number, id: number): boolean {
    return this.scents.some((s) => s.team === team && s.unit === id);
  }

  /** A scout marks an enemy by scent, for its team's next turns. The turn goes on. */
  private scent(u: Unit, w: Weapon): void {
    const a = abilityAt(weaponIndex(w));
    const q = this.spentThisTurn(a) || !u.bug.alive ? null : this.scentTarget(u, w);
    if (!q) {
      this.events.push({ type: 'noRoom', unit: u.id, why: this.spentThisTurn(a) ? 'once a turn' : 'no enemy the way it faces' });
      return;
    }
    this.use(u, a);
    for (let k = this.scents.length - 1; k >= 0; k--) if (this.scents[k].team === u.team && this.scents[k].unit === q.id) this.scents.splice(k, 1);
    // (its team's next turns: every team's turn counts it down, from the next one on)
    this.scents.push({ unit: q.id, team: u.team, turns: this.tuning.get(RULE.scentTurns) * this.teams.length + 1 });
    this.events.push({ type: 'scent', unit: u.id, target: q.id, team: u.team });
    if (this.phase === 'aim') this.weapon = this.keptBy(u);
  }

  /** How near the way `u` faces (on the level; its aim's height does not count) a spot `dx, dz` away is: the cosine (-2: right on it). */
  private facing(u: Unit, dx: number, dz: number): number {
    const b = u.bug;
    this.aimDirection(u, aimed);
    let ax = aimed[0];
    let az = aimed[2];
    let al = Math.sqrt(ax * ax + az * az);
    if (al < 0.2) {
      ax = b.hx;
      az = b.hz;
      al = Math.sqrt(ax * ax + az * az) || 1;
    }
    const l = Math.sqrt(dx * dx + dz * dz);
    if (l < 1e-6) return -2;
    return (dx * ax + dz * az) / (al * l);
  }

  /**
   * Where a tripwire of `u`'s would run: across the way it faces, a little before it, on the ground, as wide as its reach
   * where there is ground and nothing in the way (each side on its own) (null: no ground before it).
   */
  wireAt(u: Unit, w: Weapon): [number, number, number, number, number, number] | null {
    const b = u.bug;
    let hx = b.hx;
    let hz = b.hz;
    const hl = Math.sqrt(hx * hx + hz * hz);
    if (hl < 0.2) return null;
    hx /= hl;
    hz /= hl;
    const r = b.species.radius;
    const ahead = r + WIRE_AHEAD;
    if (this.field.raycast(b.x, b.y, b.z, hx, 0, hz, ahead) >= 0) return null;
    const c = this.toSurface(b.x + hx * ahead - b.nx * r, b.y - b.ny * r, b.z + hz * ahead - b.nz * r);
    if (!c) return null;
    // (each side: as far as there is ground at about the same height, and nothing stands between)
    const out: number[] = [];
    for (const s of [1, -1]) {
      const sx = -hz * s;
      const sz = hx * s;
      const room = this.field.raycast(c.x + c.nx * 0.6, c.y + c.ny * 0.6, c.z + c.nz * 0.6, sx, 0, sz, w.reach / 2);
      let end: Mark | null = null;
      for (let len = room >= 0 ? room - 0.4 : w.reach / 2; len >= 1.5 && !end; len -= 1) {
        const e = this.toSurface(c.x + sx * len, c.y, c.z + sz * len);
        if (e && Math.abs(e.y - c.y) < 1.5) end = e;
      }
      if (!end) return null;
      out.push(end.x, end.y, end.z);
    }
    return [out[0], out[1], out[2], out[3], out[4], out[5]];
  }

  /** A weaver strings a tripwire along the ground before it. The turn goes on. */
  private string(u: Unit, w: Weapon): void {
    const a = abilityAt(weaponIndex(w));
    const at = this.spentThisTurn(a) || !u.bug.grounded ? null : this.wireAt(u, w);
    if (!at) {
      this.events.push({ type: 'noRoom', unit: u.id, why: this.spentThisTurn(a) ? 'once a turn' : 'no ground before it to string it on' });
      return;
    }
    this.use(u, a);
    const id = this.nextWireId++;
    this.wires.push({ id, team: u.team, ax: at[0], ay: at[1], az: at[2], bx: at[3], by: at[4], bz: at[5], turns: 3 * this.teams.length + 1 });
    this.events.push({ type: 'wire', unit: u.id, id });
    if (this.phase === 'aim') this.weapon = this.keptBy(u);
  }

  /** The bug whose turn it is walks over a tripwire of another team's: it is held there (a web of the wire's team), and the wire is gone. */
  private trip(u: Unit): void {
    const b = u.bug;
    if (!b.alive || u.web >= 0) return;
    for (let k = 0; k < this.wires.length; k++) {
      const q = this.wires[k];
      if (q.team === u.team) continue;
      // (how near the bug's middle is to the thread: the nearest point of it)
      const ex = q.bx - q.ax;
      const ey = q.by - q.ay;
      const ez = q.bz - q.az;
      const ll = ex * ex + ey * ey + ez * ez || 1;
      let s = ((b.x - q.ax) * ex + (b.y - q.ay) * ey + (b.z - q.az) * ez) / ll;
      s = s < 0 ? 0 : s > 1 ? 1 : s;
      const dx = b.x - (q.ax + ex * s);
      const dy = b.y - (q.ay + ey * s);
      const dz = b.z - (q.az + ez * s);
      const r = b.species.radius + 0.5;
      if (dx * dx + dy * dy + dz * dz > r * r) continue;
      this.wires.splice(k, 1);
      this.events.push({ type: 'wireSnap', id: q.id, unit: u.id });
      this.openWeb(b.x, b.y, b.z, TRIPWIRE, false, q.team);
      b.vx = b.vz = 0;
      return;
    }
  }

  /** The enemy a pounce of `u`'s would leap at: the one nearest the way it faces, within its reach and cone, with nothing between (null: none). */
  pounceTarget(u: Unit, w: Weapon): Unit | null {
    const b = u.bug;
    if (u.web >= 0 || !b.grounded) return null;
    let best: Unit | null = null;
    let bc = w.cone ?? 1;
    for (const q of this.units) {
      if (q.team === u.team || !q.bug.alive || q.cover) continue;
      const dx = q.bug.x - b.x;
      const dy = q.bug.y - b.y;
      const dz = q.bug.z - b.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d > w.reach + b.species.radius + q.bug.species.radius || d < 1e-3) continue;
      const c = this.facing(u, dx, dz);
      if (c < bc && c !== -2) continue;
      const clear = d - q.bug.species.radius - b.species.radius;
      if (clear > 0 && this.field.raycast(b.x, b.y + 0.3, b.z, dx / d, dy / d, dz / d, clear) >= 0) continue;
      bc = c === -2 ? 1 : c;
      best = q;
    }
    return best;
  }

  /** A hunter leaps at the enemy before it: thrown so as to come down right beside it. The ticks it takes. */
  private leap(u: Unit, w: Weapon): number {
    const q = this.pounceTarget(u, w);
    if (!q) return 0;
    const b = u.bug;
    let dx = q.bug.x - b.x;
    let dz = q.bug.z - b.z;
    const l = Math.sqrt(dx * dx + dz * dz) || 1;
    dx /= l;
    dz /= l;
    const near = b.species.radius + q.bug.species.radius + 1.2;
    const tx = q.bug.x - dx * near;
    const ty = q.bug.y + 0.3;
    const tz = q.bug.z - dz * near;
    // (a short, quick arc: the farther, the longer)
    const flight = Math.max(0.35, Math.min(0.6, l / 24));
    const g = this.physics.gravity;
    b.grounded = false;
    b.thread = false;
    b.vx = (tx - b.x) / flight;
    b.vy = (ty - b.y) / flight + 0.5 * g * flight;
    b.vz = (tz - b.z) / flight;
    this.soft.add(u.id);
    const ticks = Math.round(flight * TICK_RATE) + 8;
    this.pouncing = { unit: u.id, target: q.id, ticks };
    this.events.push({ type: 'pounce', unit: u.id, target: q.id });
    return ticks;
  }

  /** The hunter comes down: on the enemy it leapt at (beside it), it bites. */
  private pounceTick(p: { unit: number; target: number; ticks: number }): void {
    const u = this.units[p.unit];
    const b = u.bug;
    p.ticks--;
    if (p.ticks > 0 && !(b.grounded && b.airTicks === 0 && p.ticks < 30)) return;
    this.pouncing = null;
    const q = this.units[p.target];
    if (!b.alive || !q.bug.alive) return;
    const dx = q.bug.x - b.x;
    const dy = q.bug.y - b.y;
    const dz = q.bug.z - b.z;
    const r = b.species.radius + q.bug.species.radius + 2;
    if (dx * dx + dy * dy + dz * dz > r * r) return;
    this.events.push({ type: 'pounceHit', unit: u.id, target: q.id });
    this.struck(q, Math.round(POUNCE.damage * this.hard), GRIP_TAGS);
  }

  /** Where a dragline of `u`'s would hold: what its aim points at, within its reach (null: nothing). */
  draglineAt(u: Unit, w: Weapon): [number, number, number] | null {
    const b = u.bug;
    const [dx, dy, dz] = this.aimDirection(u, aimed);
    const t = this.field.raycast(b.x, b.y, b.z, dx, dy, dz, w.reach);
    if (t < b.species.radius + 1.5) return null;
    return [b.x + dx * t, b.y + dy * t, b.z + dz * t];
  }

  /** A jumper shoots its dragline and pulls itself to where it holds. The turn goes on. */
  private dragline(u: Unit, w: Weapon): void {
    const a = abilityAt(weaponIndex(w));
    const at = this.spentThisTurn(a) || u.web >= 0 || !u.bug.alive ? null : this.draglineAt(u, w);
    if (!at) {
      this.events.push({ type: 'noRoom', unit: u.id, why: this.spentThisTurn(a) ? 'once a turn' : u.web >= 0 ? 'held: it cannot go' : `nothing to hold on to the way it aims (up to ${w.reach})` });
      return;
    }
    this.use(u, a);
    const b = u.bug;
    const d = Math.sqrt((at[0] - b.x) * (at[0] - b.x) + (at[1] - b.y) * (at[1] - b.y) + (at[2] - b.z) * (at[2] - b.z));
    this.reeling = { unit: u.id, x: at[0], y: at[1], z: at[2], ticks: Math.ceil((d / REEL_SPEED) * TICK_RATE) + 20, went: 0 };
    b.grounded = false;
    this.soft.add(u.id);
    this.events.push({ type: 'dragline', unit: u.id, x: at[0], y: at[1], z: at[2] });
    if (this.phase === 'aim') this.weapon = this.keptBy(u);
  }

  /** A tick of a dragline: the spider is drawn along it, its thread held at the far end, until it gets there (or is stopped). */
  private reelTick(r: { unit: number; x: number; y: number; z: number; ticks: number; went: number }): void {
    const b = this.units[r.unit].bug;
    const dx = r.x - b.x;
    const dy = r.y - b.y;
    const dz = r.z - b.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    // (it goes till it takes hold of what it is drawn to, or of anything on the way)
    r.went++;
    if (!b.alive || --r.ticks <= 0 || d < 0.3 || (b.grounded && r.went > 5)) {
      this.reeling = null;
      // (there: it holds on, on its thread)
      if (b.alive && !b.grounded) {
        b.vx = b.vy = b.vz = 0;
        b.thread = true;
        b.tx = r.x;
        b.ty = r.y;
        b.tz = r.z;
      }
      return;
    }
    b.grounded = false;
    b.thread = true;
    b.tx = r.x;
    b.ty = r.y;
    b.tz = r.z;
    // (a little more than its speed: hanging on a thread slows it sideways)
    const v = REEL_SPEED / d;
    b.vx = dx * v * 1.12;
    b.vy = dy * v + this.physics.gravity * DT;
    b.vz = dz * v * 1.12;
  }

  /** Where a Silk Swing of `u`'s would hold: what its aim points at, within its reach, high enough above it (null: nowhere). */
  swingAt(u: Unit, w: Weapon): [number, number, number] | null {
    const b = u.bug;
    if (u.web >= 0 || !b.alive) return null;
    const [dx, dy, dz] = this.aimDirection(u, aimed);
    const t = this.field.raycast(b.x, b.y, b.z, dx, dy, dz, w.reach);
    if (t < b.species.radius + 1.5 || dy * t < SWING_RISE) return null;
    return [b.x + dx * t, b.y + dy * t, b.z + dz * t];
  }

  /** Why a Silk Swing of `u`'s would hold nowhere, in a few words. */
  swingWhy(u: Unit, w: Weapon): string {
    if (u.web >= 0) return 'held: it cannot go';
    const b = u.bug;
    const [dx, dy, dz] = this.aimDirection(u, aimed);
    const t = this.field.raycast(b.x, b.y, b.z, dx, dy, dz, w.reach);
    return t >= b.species.radius + 1.5 || dy * w.reach < SWING_RISE ? `aim higher: it must hold at least ${SWING_RISE} above it` : `nothing to hold on to the way it aims (up to ${w.reach})`;
  }

  /** The spider shoots its thread up and is yanked off its feet, onto its swing. */
  private setSwinging(u: Unit, w: Weapon): void {
    const at = this.swingAt(u, w);
    if (!at) {
      this.lingerTicks = SWING_LINGER;
      return;
    }
    this.swing = startSwing(u.bug, u.id, at, this.field);
    // (on its thread from this tick on: it does not touch down again as it sets out)
    pullSwing(u.bug, this.swing, 0, 0, this.physics.gravity);
    this.soft.add(u.id);
    this.events.push({ type: 'swing', unit: u.id, x: at[0], y: at[1], z: at[2] });
  }

  /**
   * A tick of a Silk Swing: on its thread the spider goes as a weight on a rod (gravity, the player's lean, its thread
   * drawn in or let out); let go of, it flies on. It bites the first enemy it comes to; landing, or its time up, ends it.
   */
  private swingTick(s: Swing, input: Readonly<MatchInput>, fireDown: boolean): void {
    const u = this.units[s.unit];
    const b = u.bug;
    s.went++;
    if (!b.alive) {
      this.swingDone(SWING_LINGER);
      return;
    }
    if (s.went > 3 && b.grounded) {
      if (!s.free) this.events.push({ type: 'swingEnd', unit: u.id, why: 'landed' });
      this.swingDone(SWING_LINGER);
      return;
    }
    if (!s.free) {
      const cut = this.field.sample(s.x, s.y, s.z) > 1;
      if (fireDown || --s.ticks <= 0 || cut) {
        s.free = true;
        s.ticks = SWING_FLY;
        this.events.push({ type: 'swingEnd', unit: u.id, why: cut ? 'cut' : 'let go' });
      }
    }
    if (!s.free) pullSwing(b, s, input.move, input.turn, this.physics.gravity);
    else {
      s.speed = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz);
      if (--s.ticks <= 0) {
        this.swingDone(SWING_LINGER);
        return;
      }
    }
    if (s.went > 3) this.swingBite(s, u);
  }

  /** The first enemy the swinging spider comes to is bitten, the harder the faster it goes, and knocked along. */
  private swingBite(s: Swing, u: Unit): void {
    const b = u.bug;
    for (const q of this.units) {
      if (q.team === u.team || !q.bug.alive) continue;
      const dx = q.bug.x - b.x;
      const dy = q.bug.y - b.y;
      const dz = q.bug.z - b.z;
      const r = b.species.radius + q.bug.species.radius + SWING_BITE;
      if (dx * dx + dy * dy + dz * dz > r * r) continue;
      const w = this.currentWeapon;
      const f = swingHarm(s.speed);
      const amount = Math.round(swingDamage(w.damage, s.speed) * this.hard);
      if (!s.free) this.events.push({ type: 'swingEnd', unit: u.id, why: 'let go' });
      this.events.push({ type: 'swingHit', unit: u.id, target: q.id, speed: s.speed, amount });
      this.struck(q, amount, SWING_TAGS);
      // (it is knocked the way the spider went, and up a little; the spider springs back off it)
      const sl = s.speed > 1e-3 ? s.speed : 1;
      const push = (w.push ?? 0) * (0.5 + 0.5 * f) * (hasPerk(q.cls, 'clinging') ? this.tuning.get(RULE.clinging) : 1) * (hasPerk(q.cls, 'heavy') ? this.tuning.get(RULE.heavy) : 1);
      if (q.bug.alive && q.web < 0 && !q.cover) q.bug.push((b.vx / sl) * push, 5 + 3 * f, (b.vz / sl) * push);
      b.vx *= -0.2;
      b.vy = 5;
      b.vz *= -0.2;
      b.grounded = false;
      this.swingDone(SWING_LINGER);
      return;
    }
  }

  /** The swing is over: what came of it is looked at a moment, then the turn goes on. */
  private swingDone(linger: number): void {
    this.swing = null;
    this.lingerTicks = linger;
  }

  /** An egg sac bursts where it landed: its brood hatches, scattering a little, each to the enemy it runs to. */
  private burstSac(x: number, y: number, z: number, w: Weapon): void {
    const owner = this.units[this.active];
    const n = w.brood ?? 0;
    const targets = broodTargets(this.units, owner.team, x, y, z, w.coverRadius, n);
    const lings: Brood2['lings'] = [];
    for (let i = 0; i < n; i++) {
      const b = new Bug(SPIDERLING);
      b.physics = this.physics;
      // (no bounds of where bugs may walk: a sac may burst outside them, and the brood only runs to bugs within them)
      b.confine = null;
      const [sx, sz] = SCATTER[i % SCATTER.length];
      // (out of the sac a little way, above where it burst: it drops onto what is there)
      b.x = b.px = x + sx * 0.6;
      b.y = b.py = y + 0.9;
      b.z = b.pz = z + sz * 0.6;
      b.fx = b.hx = sx;
      b.fz = b.hz = sz;
      b.vx = sx * 4;
      b.vy = 1.5;
      b.vz = sz * 4;
      b.grounded = false;
      lings.push({ bug: b, target: targets[i], on: true, near: 1e9, since: 0, hop: 0, hops: 0 });
    }
    this.hatch = { x, y, z, lings, ticks: 0 };
    this.events.push({ type: 'hatch', x, y, z, targets });
  }

  /** A tick of a brood: each spiderling runs to its enemy over whatever is in the way, and bites it once; time up, what is left is gone. */
  private hatchTick(h: Brood2): void {
    h.ticks++;
    const w = this.currentWeapon;
    let on = 0;
    for (let i = 0; i < h.lings.length; i++) {
      const l = h.lings[i];
      if (!l.on) continue;
      const b = l.bug;
      const q = l.target >= 0 ? this.units[l.target] : null;
      // (its enemy gone, its time up, or it fell off the world: gone; with nobody to run to, it scatters a moment first)
      if (!b.alive || h.ticks > BROOD_TICKS || (q && !q.bug.alive) || (!q && h.ticks > LING_SCATTER) || b.airTicks > 90) {
        l.on = false;
        this.events.push({ type: 'lingGone', ling: i });
        continue;
      }
      // (where it runs: to its enemy, or out from the sac, the way it scattered)
      const [sx, sz] = SCATTER[i % SCATTER.length];
      const dx = q ? q.bug.x - b.x : h.x + sx * 4 - b.x;
      const dy = q ? q.bug.y - b.y : 0;
      const dz = q ? q.bug.z - b.z : h.z + sz * 4 - b.z;
      const reach = q ? b.species.radius + q.bug.species.radius + LING_BITE : -1;
      if (q && dx * dx + dy * dy + dz * dz <= reach * reach && h.ticks > 6) {
        l.on = false;
        const amount = Math.round(w.damage * this.hard);
        this.events.push({ type: 'lingBite', ling: i, target: q.id, amount });
        this.struck(q, amount, LING_TAGS);
        // (with venom: it loses a little as its next turns start)
        if (q.bug.alive) {
          const k = this.venoms.findIndex((v) => v.unit === q.id);
          if (k >= 0) this.venoms.splice(k, 1);
          this.venoms.push({ unit: q.id, team: this.units[this.active].team, turns: this.tuning.get(RULE.venomTurns) });
        }
        continue;
      }
      on++;
      // (it crawls to it over whatever is between, along the surface it is on: up a wall, over its top, down again)
      const r = b.species.radius;
      const g = surfaceDistance(this.field, b.x, b.y, b.z, crawlN);
      b.px = b.x;
      b.py = b.y;
      b.pz = b.z;
      // (no nearer for a while, caught in a corner: it leaps at it)
      const dd = Math.sqrt(dx * dx + dy * dy + dz * dz);
      // (nearer by half a unit at least: it gets somewhere)
      if (dd < l.near - 0.5) {
        l.near = dd;
        l.since = 0;
        l.hops = 0;
      } else if (++l.since > LING_STUCK && l.hop <= 0) {
        // (it leapt already, and is no nearer: it gives up, and is gone)
        if (l.hops >= 1) {
          l.on = false;
          this.events.push({ type: 'lingGone', ling: i });
          continue;
        }
        l.hops++;
        const dl = dd || 1;
        b.vx = (dx / dl) * 6;
        b.vy = 7;
        b.vz = (dz / dl) * 6;
        l.hop = 14;
        l.since = 0;
        l.near = dd;
      }
      if (l.hop > 0) l.hop--;
      if (g < r * 1.7 && h.ticks > 4 && l.hop <= 0) {
        const n0 = crawlN[0];
        const n1 = crawlN[1];
        const n2 = crawlN[2];
        const dn = dx * n0 + dy * n1 + dz * n2;
        let tx = dx - n0 * dn;
        let ty = dy - n1 * dn;
        let tz = dz - n2 * dn;
        let tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
        // (what it runs to is straight off the surface: at it, then)
        if (tl < 0.3) {
          tx = dx;
          ty = dy;
          tz = dz;
          tl = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        }
        const step = LING_SPEED * DT;
        b.x += (tx / tl) * step;
        b.y += (ty / tl) * step;
        b.z += (tz / tl) * step;
        // (held to the surface at its own height over it)
        const g2 = surfaceDistance(this.field, b.x, b.y, b.z, crawlN);
        if (g2 < r * 2.5) {
          b.x -= crawlN[0] * (g2 - r);
          b.y -= crawlN[1] * (g2 - r);
          b.z -= crawlN[2] * (g2 - r);
        }
        b.nx = crawlN[0];
        b.ny = crawlN[1];
        b.nz = crawlN[2];
        b.hx = tx / tl;
        b.hy = ty / tl;
        b.hz = tz / tl;
        const fl = Math.sqrt(b.hx * b.hx + b.hz * b.hz);
        if (fl > 0.1) {
          b.fx = b.hx / fl;
          b.fz = b.hz / fl;
        }
        b.vx = b.vy = b.vz = 0;
        b.grounded = true;
        b.airTicks = 0;
        b.thread = false;
        // (where a thread would be let out from, if it goes off an edge)
        b.tx = b.x - crawlN[0] * r;
        b.ty = b.y - crawlN[1] * r;
        b.tz = b.z - crawlN[2] * r;
      } else {
        // (off any surface: it falls, as it was thrown out of the sac; off an edge it lets a thread out as it goes)
        if (b.airTicks === 0 && h.ticks > 8) b.thread = true;
        b.vy -= this.physics.gravity * DT;
        b.x += b.vx * DT;
        b.y += b.vy * DT;
        b.z += b.vz * DT;
        // (into the ground: back out of it)
        const g2 = surfaceDistance(this.field, b.x, b.y, b.z, crawlN);
        if (g2 < r) {
          b.x += crawlN[0] * (r - g2);
          b.y += crawlN[1] * (r - g2);
          b.z += crawlN[2] * (r - g2);
          b.vx *= 0.3;
          b.vy = 0;
          b.vz *= 0.3;
        }
        b.grounded = false;
        b.airTicks++;
      }
      if (b.y < KILL_Y) b.alive = false;
    }
    if (on === 0) {
      this.hatch = null;
      this.lingerTicks = BROOD_LINGER;
    }
  }

  /** Whether a unit lies playing dead (nobody aims at it). */
  playingDead(u: Unit): boolean {
    return this.dead.has(u.id);
  }

  /** A scuttler plays dead till its next turn, instead of a shot. */
  private playDead(u: Unit, w: Weapon): void {
    if (!u.bug.grounded || u.web >= 0) {
      this.events.push({ type: 'noRoom', unit: u.id, why: u.web >= 0 ? 'held: it cannot' : 'only on the ground' });
      return;
    }
    this.use(u, abilityAt(weaponIndex(w)));
    this.dead.set(u.id, true);
    this.events.push({ type: 'playDead', unit: u.id, on: true });
    this.events.push({ type: 'fire', unit: u.id, weapon: w.id });
    this.phase = 'flight';
    this.retreatTicks = 0;
    this.lingerTicks = HIDE_TICKS;
  }

  /** The ally a bodyguard of `u`'s would guard: the nearest, within its reach (null: none). */
  wardOf(u: Unit, w: Weapon): Unit | null {
    let best: Unit | null = null;
    let bd = w.reach * w.reach;
    for (const q of this.units) {
      if (q === u || q.team !== u.team || !q.bug.alive) continue;
      const dx = q.bug.x - u.bug.x;
      const dy = q.bug.y - u.bug.y;
      const dz = q.bug.z - u.bug.z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d <= bd) {
        bd = d;
        best = q;
      }
    }
    return best;
  }

  /** A shield guards the ally nearest it till its next turn. The turn goes on. */
  private ward(u: Unit, w: Weapon): void {
    const a = abilityAt(weaponIndex(w));
    const q = this.spentThisTurn(a) || !u.bug.alive ? null : this.wardOf(u, w);
    if (!q) {
      this.events.push({ type: 'noRoom', unit: u.id, why: this.spentThisTurn(a) ? 'once a turn' : `no ally near it (up to ${w.reach})` });
      return;
    }
    this.use(u, a);
    this.wards.set(u.id, q.id);
    this.events.push({ type: 'bodyguard', unit: u.id, ward: q.id, took: false });
    if (this.phase === 'aim') this.weapon = this.keptBy(u);
  }

  /** The way a glide of `u`'s would go: along its aim, on the level (null: it aims straight up or down). */
  glideWay(u: Unit): [number, number] | null {
    const [dx, , dz] = this.aimDirection(u, aimed);
    const l = Math.sqrt(dx * dx + dz * dz);
    return l < 0.2 ? null : [dx / l, dz / l];
  }

  /** A flyer opens its wings and glides along its aim. The turn goes on. */
  private glide(u: Unit, w: Weapon): void {
    const a = abilityAt(weaponIndex(w));
    const way = this.spentThisTurn(a) || u.web >= 0 || !u.bug.alive ? null : this.glideWay(u);
    if (!way) {
      this.events.push({ type: 'noRoom', unit: u.id, why: this.spentThisTurn(a) ? 'once a turn' : u.web >= 0 ? 'held: it cannot' : 'aim along, not straight up' });
      return;
    }
    this.use(u, a);
    const b = u.bug;
    b.grounded = false;
    b.thread = false;
    b.flying = false;
    b.vx = way[0] * w.maxSpeed;
    b.vy = GLIDE_RISE;
    b.vz = way[1] * w.maxSpeed;
    this.soft.add(u.id);
    this.gliding = { unit: u.id, dx: way[0], dz: way[1], ticks: Math.round((w.reach / w.maxSpeed) * TICK_RATE) };
    this.events.push({ type: 'glide', unit: u.id, on: true });
    if (this.phase === 'aim') this.weapon = this.keptBy(u);
  }

  /** A tick of a glide: along its way at its speed, the wind carrying it, sinking slowly; it ends as it lands (or its time runs out: it just falls). */
  private glideTick(g: { unit: number; dx: number; dz: number; ticks: number }): void {
    const u = this.units[g.unit];
    const b = u.bug;
    if (!b.alive || (b.grounded && b.airTicks === 0) || --g.ticks <= 0) {
      this.gliding = null;
      this.events.push({ type: 'glide', unit: u.id, on: false });
      return;
    }
    const w = GLIDE;
    b.vx = g.dx * w.maxSpeed + this.windX * w.windFactor;
    b.vz = g.dz * w.maxSpeed + this.windZ * w.windFactor;
    // (it sinks slowly: gravity hardly pulls it)
    b.vy += this.physics.gravity * DT * (1 - GLIDE_PULL);
    if (b.vy < -GLIDE_SINK) b.vy = -GLIDE_SINK;
  }

  /** The ally a Nectar Share of `u`'s would heal: the hurt one nearest it, within its reach (null: none). */
  shareWith(u: Unit, w: Weapon): Unit | null {
    let best: Unit | null = null;
    let bd = w.reach * w.reach;
    for (const q of this.units) {
      if (q === u || q.team !== u.team || !q.bug.alive || q.bug.health >= q.bug.maxHealth) continue;
      const dx = q.bug.x - u.bug.x;
      const dy = q.bug.y - u.bug.y;
      const dz = q.bug.z - u.bug.z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d <= bd) {
        bd = d;
        best = q;
      }
    }
    return best;
  }

  /** A forager shares nectar with the hurt ally nearest it. The turn goes on. */
  /** A decoy box put down before the bug; the turn goes on. */
  private putDecoy(u: Unit, w: Weapon): void {
    const b = u.bug;
    const x = b.x + b.fx * w.reach;
    const z = b.z + b.fz * w.reach;
    const y = b.y + b.species.radius + 0.6;
    if (!b.grounded || this.field.sample(x, y, z) < BOX + 0.1) {
      this.events.push({ type: 'noRoom', unit: u.id, why: 'no room for a box before it' });
      return;
    }
    this.use(u, abilityAt(weaponIndex(w)));
    const it = this.items.put(x, y, z, u.team);
    this.events.push({ type: 'decoyPut', unit: u.id, id: it.id, x, y, z });
    if (this.phase === 'aim') this.weapon = this.keptBy(u);
  }

  /** An enemy opened a decoy: a boxing glove on a spring (thrown, hurt a little, dizzy), or a cockroach that bites. */
  private gotcha(u: Unit, it: Item): number {
    // (it peeks in first, held still: then what is in it comes out)
    const glove = this.luck() < GLOVE_ODDS;
    this.peeks.push({ unit: u.id, x: it.x, z: it.z, ticks: DECOY_PEEK, glove });
    return glove ? 1 : 2;
  }

  /** The decoys being peeked into: what is in each comes out when its peek is over. */
  private peekTick(): void {
    for (let i = this.peeks.length - 1; i >= 0; i--) {
      const p = this.peeks[i];
      if (--p.ticks > 0) continue;
      this.peeks.splice(i, 1);
      const u = this.units[p.unit];
      const b = u.bug;
      if (!b.alive) continue;
      let dx = b.x - p.x;
      let dz = b.z - p.z;
      const l = Math.sqrt(dx * dx + dz * dz);
      dx = l > 1e-6 ? dx / l : -b.fx;
      dz = l > 1e-6 ? dz / l : -b.fz;
      this.events.push({ type: 'gotcha', unit: u.id, glove: p.glove });
      if (p.glove) {
        this.struck(u, Math.round(DECOY_BOX.damage * this.hard), ['blast']);
        b.push(dx * GLOVE_THROW, GLOVE_THROW * 0.7, dz * GLOVE_THROW);
        if (b.alive && !this.dizzy.has(u.id)) {
          this.dizzy.set(u.id, 0);
          this.events.push({ type: 'dizzy', unit: u.id, on: true });
        }
      } else {
        this.struck(u, Math.round(DECOY_BITE * this.hard), ['alive']);
        b.push(dx * 4, 3, dz * 4);
      }
    }
  }

  private share(u: Unit, w: Weapon): void {
    const a = abilityAt(weaponIndex(w));
    const q = this.spentThisTurn(a) || !u.bug.alive ? null : this.shareWith(u, w);
    if (!q) {
      this.events.push({ type: 'noRoom', unit: u.id, why: this.spentThisTurn(a) ? 'once a turn' : `no hurt ally near it (up to ${w.reach})` });
      return;
    }
    this.use(u, a);
    const was = q.bug.health;
    this.heal(q, this.tuning.get(RULE.nectarShare));
    this.events.push({ type: 'nectar', unit: u.id, target: q.id, amount: q.bug.health - was });
    if (this.phase === 'aim') this.weapon = this.keptBy(u);
  }

  /** Those an alarm of `u`'s would reach: itself and its allies within its reach. */
  alarmOf(u: Unit, w: Weapon): Unit[] {
    const r = w.reach * w.reach;
    return this.units.filter((q) => q.team === u.team && q.bug.alive && (q.bug.x - u.bug.x) * (q.bug.x - u.bug.x) + (q.bug.y - u.bug.y) * (q.bug.y - u.bug.y) + (q.bug.z - u.bug.z) * (q.bug.z - u.bug.z) <= r);
  }

  /** A guard gives the alarm: it and its allies near it hit harder with their next blow (for three rounds at most). The turn goes on. */
  private alarm(u: Unit, w: Weapon): void {
    const a = abilityAt(weaponIndex(w));
    if (this.spentThisTurn(a) || !u.bug.alive) {
      this.events.push({ type: 'noRoom', unit: u.id, why: 'once a turn' });
      return;
    }
    this.use(u, a);
    const near = this.alarmOf(u, w);
    for (const q of near) this.alarmed.set(q.id, 3 * this.teams.length + 1);
    this.events.push({ type: 'alarm', unit: u.id, units: near.map((q) => q.id) });
    if (this.phase === 'aim') this.weapon = this.keptBy(u);
  }

  /** Those a hum of `u`'s would push: every other bug within its reach, not in a shelter or held. */
  humOf(u: Unit, w: Weapon): Unit[] {
    const r = w.reach * w.reach;
    return this.units.filter((q) => q !== u && q.bug.alive && !q.cover && q.web < 0 && (q.bug.x - u.bug.x) * (q.bug.x - u.bug.x) + (q.bug.y - u.bug.y) * (q.bug.y - u.bug.y) + (q.bug.z - u.bug.z) * (q.bug.z - u.bug.z) <= r);
  }

  /** A drone hums: every bug near it is pushed away (the nearer, the harder), unhurt. The turn goes on. */
  private hum(u: Unit, w: Weapon): void {
    const a = abilityAt(weaponIndex(w));
    if (this.spentThisTurn(a) || !u.bug.alive) {
      this.events.push({ type: 'noRoom', unit: u.id, why: 'once a turn' });
      return;
    }
    this.use(u, a);
    const b = u.bug;
    const hit: number[] = [];
    for (const q of this.humOf(u, w)) {
      if (hasPerk(q.cls, 'heavy')) continue;
      let dx = q.bug.x - b.x;
      let dz = q.bug.z - b.z;
      const l = Math.sqrt(dx * dx + dz * dz);
      if (l < 1e-3) {
        dx = b.hx;
        dz = b.hz;
      } else {
        dx /= l;
        dz /= l;
      }
      const d = Math.sqrt(l * l + (q.bug.y - b.y) * (q.bug.y - b.y));
      const speed = (w.push ?? 0) * (1 - (0.5 * d) / w.reach);
      // (out and well up: a clear arc)
      q.bug.push(dx * speed * 0.8, speed * 0.8, dz * speed * 0.8);
      hit.push(q.id);
    }
    this.events.push({ type: 'hum', unit: u.id, x: b.x, y: b.y, z: b.z, reach: w.reach, hit });
    if (this.phase === 'aim') this.weapon = this.keptBy(u);
  }

  /** Venom in a unit whose turn starts: it loses some (never its last point). */
  private venomBite(u: Unit): void {
    const k = this.venoms.findIndex((v) => v.unit === u.id);
    if (k < 0) return;
    const v = this.venoms[k];
    if (--v.turns <= 0) this.venoms.splice(k, 1);
    const b = u.bug;
    const amount = Math.min(this.tuning.get(RULE.venom), b.health - 1);
    if (!b.alive || amount <= 0) return;
    b.health -= amount;
    this.tally[v.team].damage += amount;
    this.events.push({ type: 'venom', unit: u.id, amount });
    this.events.push({ type: 'damage', unit: u.id, amount });
  }

  /** Whether a soldier of `u`'s team (not `u`) stands near enough to guard it. */
  private guarded(u: Unit): boolean {
    const r = this.tuning.get(RULE.guardReach);
    for (const q of this.units) {
      if (q === u || q.team !== u.team || !q.bug.alive || !hasPerk(q.cls, 'guard')) continue;
      const dx = q.bug.x - u.bug.x;
      const dy = q.bug.y - u.bug.y;
      const dz = q.bug.z - u.bug.z;
      if (dx * dx + dy * dy + dz * dz <= r * r) return true;
    }
    return false;
  }

  /** A flock of this unit's, where it would set out now. */
  newFlock(u: Unit): Flock {
    const b = u.bug;
    const [dx, dy, dz] = this.aimDirection(u, aimed);
    const off = b.species.radius + 1.6;
    // (it sets out the way the bee faces, near level: a steep aim, as every turn starts, would send it up)
    const f = new Flock(b.x + dx * off, b.y + dy * off + 0.6, b.z + dz * off, this.rings).aim(dx, dy > FLOCK_RISE ? FLOCK_RISE : dy < -FLOCK_RISE ? -FLOCK_RISE : dy, dz);
    f.left = Math.round(f.left * (this.passive(u.team, 'long-flight') || 1));
    return f;
  }

  /** The rings are laid out, and the bug turns to the first of them. */
  private layOut(u: Unit): void {
    const b = u.bug;
    this.rings = this.ringsFor(u);
    const r = this.rings[0];
    if (!r || b.ny < 0.64) return;
    const dx = r.x - b.x;
    const dz = r.z - b.z;
    const l = Math.sqrt(dx * dx + dz * dz);
    if (l < 1e-3) return;
    b.fx = dx / l;
    b.fz = dz / l;
    const d = Math.sqrt(l * l + (r.y - b.y) * (r.y - b.y));
    u.aimH = l / d;
    u.aimV = (r.y - b.y) / d;
  }

  /** The rings on the way to the nearest enemy. */
  private ringsFor(u: Unit): Ring[] {
    const b = u.bug;
    let best: Bug | null = null;
    let bestD = 1e12;
    for (const q of this.units) {
      if (q.team === u.team || !q.bug.alive) continue;
      const d = (q.bug.x - b.x) * (q.bug.x - b.x) + (q.bug.y - b.y) * (q.bug.y - b.y) + (q.bug.z - b.z) * (q.bug.z - b.z);
      if (d >= bestD) continue;
      bestD = d;
      best = q.bug;
    }
    return best ? layRings(this.field, this.luck, b.x, b.y + 2, b.z, best.x, best.y + 1, best.z) : [];
  }

  /** One tick of the flock: the player flies it; it bursts on what it meets. */
  private flockTick(f: Flock, owner: Unit, input: Readonly<MatchInput>): void {
    flying.turn = input.turn;
    flying.up = input.aim !== 0 ? input.aim : input.move;
    flying.faceX = input.faceX;
    flying.faceZ = input.faceZ;
    flying.pitch = input.pitch ?? 0;
    flying.level = input.level === true;
    foes.length = 0;
    for (const q of this.units) if (q.team !== owner.team) foes.push(q.bug);
    const end = f.step(this.field, flying, foes);
    this.tire(f.x, f.y, f.z, 1.2);
    if (f.ring >= 0) this.events.push({ type: 'ring', index: f.ring, x: f.rings[f.ring].x, y: f.rings[f.ring].y, z: f.rings[f.ring].z });
    if (!end) return;
    this.flock = null;
    this.rings = [];
    if (end === 'lost') {
      this.events.push({ type: 'sting', x: f.x, y: f.y, z: f.z, unit: -1, rings: f.taken });
      this.retreatTicks = this.ticks(RULE.retreat);
      return;
    }
    const v = f.touched;
    const unit = v ? this.units[this.bugs.indexOf(v)] : null;
    const x = v ? v.x : f.x;
    const y = v ? v.y : f.y;
    const z = v ? v.z : f.z;
    this.events.push({ type: 'sting', x, y, z, unit: unit ? unit.id : -1, rings: f.taken });
    this.explode(x, y, z, { ...this.currentWeapon, damage: Math.round((this.currentWeapon.damage + RING_DAMAGE * f.taken) * this.tired) });
    this.lingerTicks = LINGER_TICKS;
  }

  /** What leads a column of this unit's, where it would set out now. */
  /** A marcher's body where `u` stands (only its bug is read). */
  columnHead(u: Pick<Unit, 'bug'>): Bug {
    const b = u.bug;
    const h = new Bug(MARCHER);
    h.physics = this.physics;
    h.confine = b.confine;
    h.x = h.px = b.x;
    h.y = h.py = b.y;
    h.z = h.pz = b.z;
    h.nx = b.nx;
    h.ny = b.ny;
    h.nz = b.nz;
    h.fx = b.fx;
    h.fz = b.fz;
    h.hx = b.hx;
    h.hy = b.hy;
    h.hz = b.hz;
    h.grounded = true;
    return h;
  }

  /** One tick of the column: it marches (the player turns it), or swarms what it met, or goes under. */
  private columnTick(c: Column, owner: Unit, input: Readonly<MatchInput>): void {
    const h = c.head;
    if (c.victim >= 0) {
      const v = this.units[c.victim];
      c.swarm++;
      if (v.bug.alive && c.swarm % Math.floor(SWARM_TICKS / this.tuning.get(RULE.bites)) === 0 && c.swarm < SWARM_TICKS) this.struck(v, Math.round(this.tuning.get(RULE.bite) * this.hard * this.tired), SWARMING);
      if (v.bug.alive && c.swarm < SWARM_TICKS) return;
      // (under it: the nearest ground, which on an edge is not straight below)
      const on = v.bug.alive ? this.toSurface(v.bug.x, v.bug.y, v.bug.z) : null;
      if (on) this.collapse(c, on.x, on.y, on.z);
      else if (v.bug.alive) this.collapse(c, v.bug.x - v.bug.nx * v.bug.species.radius, v.bug.y - v.bug.ny * v.bug.species.radius, v.bug.z - v.bug.nz * v.bug.species.radius);
      else this.collapse(c, h.x - h.nx * h.species.radius, h.y - h.ny * h.species.radius, h.z - h.nz * h.species.radius);
      return;
    }
    bugInput.move = 1;
    bugInput.turn = input.turn * ramp(this.turnHeld);
    bugInput.faceX = 0;
    bugInput.faceZ = 0;
    bugInput.jump = false;
    bugInput.run = false;
    h.step(this.field, bugInput);
    this.tire(h.x, h.y, h.z, 0.4);
    c.path.push(h.x, h.y, h.z, h.nx, h.ny, h.nz, h.hx, h.hy, h.hz);
    c.left--;
    const mx = h.x - h.px;
    const my = h.y - h.py;
    const mz = h.z - h.pz;
    c.still = mx * mx + my * my + mz * mz < 0.0016 ? c.still + 1 : 0;
    for (const u of this.units) {
      const b = u.bug;
      if (!b.alive || u.team === owner.team) continue;
      const dx = b.x - h.x;
      const dy = b.y - h.y;
      const dz = b.z - h.z;
      const reach = b.species.radius + SWARM_REACH;
      if (dx * dx + dy * dy + dz * dz > reach * reach) continue;
      c.victim = u.id;
      this.events.push({ type: 'swarm', unit: u.id });
      return;
    }
    if (!h.alive || h.airTicks > 60) {
      // (it fell off: lost)
      this.column = null;
      this.retreatTicks = this.ticks(RULE.retreat);
    } else if (c.left <= 0 || c.still > 20) this.collapse(c, h.x - h.nx * h.species.radius, h.y - h.ny * h.species.radius, h.z - h.nz * h.species.radius);
  }

  /** The column digs the ground away, and goes under. */
  private collapse(c: Column, x: number, y: number, z: number): void {
    this.column = null;
    this.events.push({ type: 'collapse', x, y, z, unit: c.victim });
    this.explode(x, y, z, this.currentWeapon);
    this.lingerTicks = LINGER_TICKS;
  }

  /** Time ran out, or the active bug got hurt or died: no more aiming this turn. */
  private endAim(): void {
    this.going = null;
    this.charging = false;
    this.stance = false;
    this.phase = 'flight';
    this.retreatTicks = 0;
  }

  private startSettle(): void {
    // (a bug under a balloon, its own turn over: the balloon pops now, so its fall is seen before the next turn)
    if (this.balloons.has(this.units[this.active].id)) this.pop(this.units[this.active]);
    this.phase = 'settle';
    this.settleTicks = 0;
    this.stillTicks = 0;
    this.deathTicks = -1;
  }

  private settleTick(): void {
    if (this.deathTicks >= 0) {
      if (this.deathTicks-- === 0) {
        this.deathTicks = -1;
        this.endTurn();
      }
      return;
    }
    this.settleTicks++;
    let still = this.projectiles.length === 0 && this.peeks.length === 0;
    for (const b of this.bugs) if (!b.settled) still = false;
    this.stillTicks = still ? this.stillTicks + 1 : 0;
    if ((this.stillTicks < SETTLE_HOLD_TICKS || this.lookTicks > 0) && this.settleTicks < SETTLE_MAX_TICKS) return;
    let died = false;
    for (const u of this.units)
      if (u.bug.alive && u.bug.health <= 0) {
        u.bug.alive = false;
        this.announceDeath(u);
        died = true;
      }
    if (died) this.deathTicks = DEATH_HOLD_TICKS;
    else this.endTurn();
  }

  /** The turn is over: the turntable turns first (if there is one and the match goes on), then the next team. */
  /** Ticks of its turn a unit still turns left for right (0: none; a dizzy bug waiting for its turn counts as none). */
  dizzyLeft(unit: number): number {
    return this.dizzy.get(unit) ?? 0;
  }

  private endTurn(): void {
    this.letGo = -1;
    // (a bug under a balloon, its own turn over: the balloon pops)
    if (this.balloons.has(this.units[this.active].id)) this.pop(this.units[this.active]);
    // (sneezes not had in its turn are gone with it)
    if ((this.sneezy.get(this.units[this.active].id)?.length ?? 0) > 0) this.sneezy.delete(this.units[this.active].id);
    // (what is left of a dizzy turn goes with it)
    const was = this.units[this.active];
    if ((this.dizzy.get(was.id) ?? 0) > 0) {
      this.dizzy.delete(was.id);
      this.events.push({ type: 'dizzy', unit: was.id, on: false });
    }
    const tt = this.options.turntable;
    let alive = 0;
    for (let t = 0; t < this.teams.length; t++) if (this.teamHealth(t) > 0) alive++;
    if (!tt || alive <= 1) {
      this.beginTurn(this.units[this.active].team + 1);
      return;
    }
    this.phase = 'spin';
    this.spinTicks = 0;
    this.spinC = 1;
    this.spinS = 0;
    this.carried.length = 0;
    this.carriedWebs.length = 0;
    for (const w of this.webs) {
      const dx = w.x - tt.x;
      const dz = w.z - tt.z;
      if (dx * dx + dz * dz < tt.radius * tt.radius && w.y > tt.surface - 1.5 && w.y < tt.surface + 6) this.carriedWebs.push({ w, dx, dz, nx: w.nx, nz: w.nz });
    }
    const r = tt.radius - 0.5;
    for (const u of this.units) {
      const b = u.bug;
      const dx = b.x - tt.x;
      const dz = b.z - tt.z;
      if (dx * dx + dz * dz > r * r || b.y < tt.surface - 0.5 || b.y > tt.surface + 6) continue;
      this.carried.push({ u, dx, dz, fx: b.fx, fz: b.fz });
    }
  }

  private isCarried(u: Unit): boolean {
    for (const c of this.carried) if (c.u === u) return true;
    return false;
  }

  /** One tick of the quarter turn: carry the riders round the axis; at the end, turn the grid with them. */
  private spinTick(): void {
    const tt = this.options.turntable as TurntableSpec;
    this.spinTicks++;
    const last = this.spinTicks >= SPIN_TICKS;
    if (last) {
      // (exactly a quarter at the end: the grid turns by whole samples)
      this.spinC = 0;
      this.spinS = 1;
    } else {
      const c = this.spinC * SPIN_C - this.spinS * SPIN_S;
      this.spinS = this.spinS * SPIN_C + this.spinC * SPIN_S;
      this.spinC = c;
    }
    const c = this.spinC;
    const sn = this.spinS;
    for (const k of this.carried) {
      const b = k.u.bug;
      b.px = b.x;
      b.py = b.y;
      b.pz = b.z;
      b.x = tt.x + k.dx * c - k.dz * sn;
      b.z = tt.z + k.dx * sn + k.dz * c;
      b.fx = k.fx * c - k.fz * sn;
      b.fz = k.fx * sn + k.fz * c;
      b.vx = 0;
      b.vz = 0;
    }
    for (const k of this.carriedWebs) {
      k.w.x = tt.x + k.dx * c - k.dz * sn;
      k.w.z = tt.z + k.dx * sn + k.dz * c;
      k.w.nx = k.nx * c - k.nz * sn;
      k.w.nz = k.nx * sn + k.nz * c;
    }
    if (!last) return;
    this.field.rotateQuarter?.(tt.x, tt.z, tt.j0, tt.j1, tt.radius);
    for (const q of this.curtains) turnPieces(q.pieces, tt);
    for (const q of this.sticky) turnPieces(q.pieces, tt);
    for (const q of this.structures) turnPieces(q.pieces, tt);
    this.quarterTurns++;
    this.carried.length = 0;
    this.beginTurn(this.units[this.active].team + 1);
  }

  /** The turntable's turn so far, in quarter turns (render: interpolate and draw the plate turned). */
  get turntableTurns(): number {
    return this.quarterTurns + (this.phase === 'spin' ? this.spinTicks / SPIN_TICKS : 0);
  }

  /** Give the turn to the next team (from `team` on) that still has bugs, or end the match. */
  private beginTurn(team: number): void {
    this.smoulder();
    const n = this.teams.length;
    let alive = 0;
    let last = -1;
    for (let t = 0; t < n; t++)
      if (this.teamHealth(t) > 0) {
        alive++;
        last = t;
      }
    if (alive <= 1 && n > 1) {
      this.phase = 'over';
      this.winner = alive === 1 ? last : -1;
      this.events.push({ type: 'over', winner: this.winner });
      return;
    }
    // (a second pass if every bug that could play was set in caramel: each skips one turn, and then plays)
    for (let pass = 0; pass < 2; pass++)
    for (let k = 0; k < n; k++) {
      const t = (team + k) % n;
      if (this.teamHealth(t) <= 0) continue;
      const members = this.units.filter((u) => u.team === t);
      for (let j = 0; j < members.length; j++) {
        const u = members[(this.nextInTeam[t] + j) % members.length];
        if (!u.bug.alive || u.bug.health <= 0) continue;
        // (set in caramel: it skips its next turn, once, and says so; the honey may still hold it)
        if (this.encased(u)) {
          const w = this.webs.find((q) => q.id === u.web);
          if (w?.set) w.set = w.set.filter((id) => id !== u.id);
          this.events.push({ type: 'reacted', unit: u.id, word: 'set fast: skips its turn' });
          continue;
        }
        this.nextInTeam[t] = (members.indexOf(u) + 1) % members.length;
        this.active = this.units.indexOf(u);
        this.phase = 'aim';
        this.turnTicks = this.options.turnSeconds === undefined ? AIM_TICKS : Math.round(this.options.turnSeconds * TICK_RATE);
        this.stance = false;
        this.lingerTicks = 0;
        this.column = null;
        this.brood = null;
        this.comb = null;
        this.mark = null;
        this.markWhy = '';
        this.flock = null;
        this.rings = [];
        this.weapon = this.keptBy(u);
        for (let q = this.webs.length - 1; q >= 0; q--) if (--this.webs[q].turns < 0) this.removeWeb(this.webs[q], false);
        for (let q = this.scents.length - 1; q >= 0; q--) {
          const s = this.scents[q];
          if (--s.turns > 0 && this.units[s.unit].bug.alive) continue;
          this.scents.splice(q, 1);
          this.events.push({ type: 'scentGone', target: s.unit, team: s.team, struck: false });
        }
        for (let q = this.wires.length - 1; q >= 0; q--) {
          if (--this.wires[q].turns > 0) continue;
          this.events.push({ type: 'wireGone', id: this.wires[q].id });
          this.wires.splice(q, 1);
        }
        this.reeling = null;
        this.swing = null;
        this.hatch = null;
        this.pouncing = null;
        this.gliding = null;
        for (const [id, n] of [...this.alarmed]) {
          if (n <= 1) this.alarmed.delete(id);
          else this.alarmed.set(id, n - 1);
        }
        if (this.dead.delete(u.id)) this.events.push({ type: 'playDead', unit: u.id, on: false });
        this.wards.delete(u.id);
        this.venomBite(u);
        this.retreatTicks = 0;
        this.charging = false;
        this.power = 0;
        const wind = this.tuning.get(RULE.wind) * (this.options.wind ?? 1);
        this.windX = (this.rng() * 2 - 1) * wind;
        this.windZ = (this.rng() * 2 - 1) * wind;
        // (a gale beaten up in the last turn: its wind, as strong as the wind may be here)
        if (this.galeWind) {
          this.windX = this.galeWind[0] * wind;
          this.windZ = this.galeWind[1] * wind;
          this.galeWind = null;
        }
        for (const q of this.units) q.bug.breath = Math.round(q.bug.stats.get('breath') * TICK_RATE);
        this.triggers.emit('teamTurn', { team: t });
        if (!u.shell && u.bug.species.shell && u.bug.health < this.passive(t, 'survivor') && !this.regrown.has(u.id)) {
          this.regrown.add(u.id);
          u.shell = true;
        }
        this.turnTicks += u.extra * TICK_RATE;
        u.extra = 0;
        this.hard = 1;
        this.built = this.builtOnce = false;
        this.tired = 1;
        this.stung = false;
        this.usedItem = false;
        this.going = null;
        this.bare(u, false);
        // (springs wear off as their bug's turns go by)
        for (const q of this.units) {
          if (q === u && q.spring > 0) q.spring--;
          q.bug.leap = q.spring > 0 ? this.tuning.get(RULE.spring) : 1;
        }
        this.turnNumber++;
        if (this.options.items ?? this.options.placeBugs !== false) {
          const box = this.items.turn(this.turnNumber, this.bugs.filter((b) => b.alive));
          if (box) this.events.push({ type: 'box', id: box.id });
        }
        this.events.push({ type: 'turn', unit: u.id });
        // (pollen in it from before: when it will sneeze this turn, when it cannot help it)
        const sn = this.sneezy.get(u.id);
        if (sn && sn.length === 0) {
          let at = this.tick + SNEEZE_FIRST + Math.floor(this.luck() * SNEEZE_SPREAD);
          for (let k = 0; k < this.tuning.get(RULE.sneezes); k++) {
            sn.push(at);
            at += SNEEZE_GAP + Math.floor(this.luck() * SNEEZE_SPREAD);
          }
          if (sn.length === 0) this.sneezy.delete(u.id);
        }
        // (dizzy from a blow before: its turn starts with left and right swapped)
        if (this.dizzy.get(u.id) === 0) this.dizzy.set(u.id, Math.max(1, Math.round(this.tuning.get(RULE.dizzyTime) * TICK_RATE)));
        this.triggers.emit('turnStart', { turn: this.turnNumber, team: u.team, unit: u.id });
        this.load(u.team, this.tuning.get(RULE.skillTurn));
        return;
      }
    }
  }

  // ---------------------------------------------------------------- weapons

  private makeProjectile(u: Unit, w: Weapon, power: number): Projectile {
    const b = u.bug;
    const [dx, dy, dz] = this.aimDirection(u, aimed);
    const speed = (power < MIN_POWER ? MIN_POWER : power) * w.maxSpeed;
    const off = b.species.radius + 0.5;
    // (a lifted block goes from over its head)
    const up = w.kind === 'lift' ? b.species.radius + LIFT_HIGH : 0;
    const p = new Projectile(this.nextProjectileId++, w, b, this.physics).launch(
      b.x + dx * off + b.nx * up,
      b.y + dy * off + b.ny * up,
      b.z + dz * off + b.nz * up,
      dx * speed,
      dy * speed,
      dz * speed,
    );
    // (a rolled egg sac goes past its own side)
    if (w.kind === 'sac') p.friends = this.units.filter((q) => q.team === u.team).map((q) => q.bug);
    return p;
  }

  // ---------------------------------------------------------------- tags that meet (see reactions.ts)

  /** Whether a slot of something built still stands. */
  private stands(s: Structure, i: number): boolean {
    return !s.gone.has(s.pieces[i + 10]) && this.field.sample(s.pieces[i], s.pieces[i + 1], s.pieces[i + 2]) < 0;
  }

  /** Something with these tags happens within `r` of a place: what is built there, and the webs, take it as their tags say. */
  /** `side`: the team whose doing it is (fire happens only on its own turn: a shot, a blast, a dig). */
  private react(x: number, y: number, z: number, r: number, by: readonly Tag[], side = this.units[this.active].team): void {
    // (honey this very fire pours, melting a comb, is not hardened by it)
    const poured = this.nextWebId;
    for (const s of this.structures) {
      const burn = reaction('burn', by, s.tags);
      const wear = reaction('melt', by, s.tags) ?? reaction('brittle', by, s.tags);
      if (!burn && !wear) continue;
      // (what still stands at the edge of the hole, the nearest first)
      const at: { i: number; d: number; standing: boolean }[] = [];
      for (let i = 0; i < s.pieces.length; i += PIECE) {
        const d = toPiece(s.pieces, i, x, y, z, near);
        if (d < r * 0.8 && !s.gone.has(s.pieces[i + 10])) at.push({ i, d, standing: this.stands(s, i) });
      }
      if (at.length === 0) continue;
      at.sort((a, b) => a.d - b.d || a.i - b.i);
      if (burn) for (const q of at.filter((v) => v.standing).slice(0, r < 2 ? 1 : 2)) this.light(s, q.i, burn.value);
      if (!wear) continue;
      const wide = r * wear.value;
      this.field.erase?.(s.pieces, [x, y, z, wide]);
      this.events.push({ type: 'worn', build: s.id, x, y, z, radius: wide, word: wear.word });
      if (wear.id === 'melt') this.spill(s, at[0].i, x, z);
    }
    if (by.includes('fire')) {
      // (fire burns a web; honey the fire of its own side hardens into caramel, the other side's burns away)
      const fired: Web[] = [];
      for (const w of this.webs) {
        const reach = r + w.radius * (w.honey ? 0.6 : 1);
        if ((w.x - x) * (w.x - x) + (w.y - y) * (w.y - y) + (w.z - z) * (w.z - z) < reach * reach) fired.push(w);
      }
      for (const w of fired) {
        if (!this.webs.includes(w)) continue;
        if (w.paste < 0) this.removeWeb(w, true);
        else if (w.honey && w.id < poured) {
          if (w.paste !== side) this.removeWeb(w, true);
          else if (!w.hardened) this.caramel(w);
        }
      }
    }
  }

  private light(s: Structure, i: number, spread: number): void {
    const slot = s.pieces[i + 10];
    if (s.fire.has(slot) || s.gone.has(slot)) return;
    s.fire.set(slot, spread);
    this.events.push({ type: 'burning', build: s.id, slot, x: s.pieces[i], y: s.pieces[i + 1], z: s.pieces[i + 2], high: s.weapon.kind === 'wall' ? 2 : 0.4 });
  }

  /** Melted comb: a puddle of honey on the ground there, that holds every other team. */
  private spill(s: Structure, i: number, x: number, z: number): void {
    const p = s.pieces;
    const team = s.team;
    // (beside its foot, on the side it was hit from; under a bridge)
    let hx = x - p[i];
    let hz = z - p[i + 2];
    const l = Math.sqrt(hx * hx + hz * hz);
    hx = l > 0.1 ? hx / l : 1;
    hz = l > 0.1 ? hz / l : 0;
    const wall = s.weapon.kind === 'wall';
    const fx = p[i] + (wall ? hx * 2.2 : 0);
    const fz = p[i + 2] + (wall ? hz * 2.2 : 0);
    const fy = p[i + 1] + (wall ? 0 : -2.4);
    const t = this.field.raycast(fx, fy, fz, 0, -1, 0, 14);
    if (t <= 0) return;
    const on = this.toSurface(fx, fy - t, fz);
    if (!on) return;
    for (const w of this.webs) if (w.honey && (w.x - on.x) * (w.x - on.x) + (w.y - on.y) * (w.y - on.y) + (w.z - on.z) * (w.z - on.z) < 4) return;
    const id = this.nextWebId++;
    this.webs.push({ id, ...on, radius: HONEY_WIDE, turns: HONEY_TURNS * this.teams.length, strength: this.ticks(RULE.webTear), grand: false, paste: team, team, honey: true });
    this.events.push({ type: 'web', id });
  }

  /** A turn begins: what burns is gone and its fire goes on to what is beside it; what is alive grows back. */
  private smoulder(): void {
    for (const s of this.structures) {
      if (s.fire.size > 0) {
        const slots = [...s.fire.keys()].sort((a, b) => a - b);
        for (const u of this.units) {
          const b = u.bug;
          if (!b.alive) continue;
          for (let i = 0; i < s.pieces.length; i += PIECE)
            if (s.fire.has(s.pieces[i + 10]) && toPiece(s.pieces, i, b.x, b.y, b.z, near) < b.species.radius + 0.6) {
              this.damage(u, BURN_HURTS);
              break;
            }
        }
        // (earth smothers it: what stands in it burns no lower, nor further)
        const upper = s.tags.includes('earth');
        for (const slot of slots) {
          const spread = s.fire.get(slot) as number;
          s.fire.delete(slot);
          this.events.push({ type: 'fireOut', build: s.id, slot });
          const i = this.slotAt(s, slot);
          if (i < 0) continue;
          this.burnAway(s, i, upper);
          if (spread <= 0) continue;
          for (const n of [slot - 1, slot + 1]) {
            const k = this.slotAt(s, n);
            if (k >= 0 && this.stands(s, k)) this.light(s, k, spread - 1);
          }
        }
      }
      this.regrow(s);
    }
  }

  private slotAt(s: Structure, slot: number): number {
    for (let i = 0; i < s.pieces.length; i += PIECE) if (s.pieces[i + 10] === slot) return i;
    return -1;
  }

  private burnAway(s: Structure, i: number, upper: boolean): void {
    const p = s.pieces.slice(i, i + PIECE);
    if (s.weapon.kind === 'wall') {
      // (not what it stands on)
      const l = Math.sqrt(p[3] * p[3] + p[4] * p[4] + p[5] * p[5]);
      // (from this high over the ground up; it stands WALL_DEEP in it)
      const keep = (upper ? SMOTHERED : 0.4) + WALL_DEEP + p[9];
      const half = Math.max(0.2, l - keep / 2);
      for (let k = 0; k < 3; k++) {
        const u = p[3 + k] / l;
        p[k] += u * (l - half);
        p[3 + k] = u * half;
      }
    }
    // (its own place only: the pieces reach into each other)
    const across = s.weapon.kind === 'wall' ? 6 : 3;
    const w = Math.sqrt(p[across] * p[across] + p[across + 1] * p[across + 1] + p[across + 2] * p[across + 2]);
    for (let k = 0; k < 3; k++) p[across + k] *= 0.1 / w;
    this.field.erase?.(p);
    if (!upper) s.gone.add(p[10]);
    this.events.push({ type: 'pieceGone', build: s.id, slot: p[10], upper, x: p[0], y: p[1], z: p[2], burnt: true });
  }

  /** What is alive closes one gap a turn, while enough of it stands. */
  private regrow(s: Structure): void {
    const r = reaction('regrow', [], s.tags);
    if (!r || s.fire.size > 0) return;
    const total = s.pieces.length / PIECE;
    let standing = 0;
    let first = -1;
    for (let i = 0; i < s.pieces.length; i += PIECE) {
      if (this.stands(s, i)) standing++;
      else if (first < 0 && this.roomFor(s.pieces, i)) first = i;
    }
    if (first < 0 || standing <= total * r.value) return;
    this.field.deposit?.(s.pieces.slice(first, first + PIECE));
    s.gone.delete(s.pieces[first + 10]);
    const gone: number[] = [];
    for (let i = 0; i < s.pieces.length; i += PIECE) if (!this.stands(s, i)) gone.push(s.pieces[i + 10]);
    this.events.push({ type: 'regrown', build: s.id, slot: s.pieces[first + 10], gone, x: s.pieces[first], y: s.pieces[first + 1], z: s.pieces[first + 2] });
  }

  /** Something that stops arcs is in between. */
  private insulated(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    for (const s of this.structures) {
      if (!reaction('insulate', ['electric'], s.tags)) continue;
      const dx = bx - ax;
      const dy = by - ay;
      const dz = bz - az;
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      for (let t = 0.6; t < l; t += 0.6) {
        const x = ax + (dx * t) / l;
        const y = ay + (dy * t) / l;
        const z = az + (dz * t) / l;
        for (let i = 0; i < s.pieces.length; i += PIECE) if (toPiece(s.pieces, i, x, y, z, near) < 0 && this.field.sample(x, y, z) < 0) return true;
      }
    }
    return false;
  }

  /** A shock at a place: whatever metal is smeared there takes it to everyone in it. */
  private conductAt(x: number, y: number, z: number, r: number, harm: number, hit: Set<Unit>): void {
    const rule = reaction('conduct', ['electric'], ['metal']);
    if (!rule) return;
    for (const w of this.webs) {
      if (w.paste < 0 || w.honey) continue;
      const reach = w.radius + r;
      if ((w.x - x) * (w.x - x) + (w.y - y) * (w.y - y) + (w.z - z) * (w.z - z) > reach * reach) continue;
      this.events.push({ type: 'conducts', x: w.x, y: w.y, z: w.z });
      for (const u of this.units) {
        const b = u.bug;
        if (!b.alive || hit.has(u)) continue;
        const dx = b.x - w.x;
        const dy = b.y - w.y;
        const dz = b.z - w.z;
        const in_ = w.radius + b.species.radius * 0.5;
        if (dx * dx + dy * dy + dz * dz > in_ * in_) continue;
        hit.add(u);
        this.events.push({ type: 'arc', x1: w.x, y1: w.y, z1: w.z, x2: b.x, y2: b.y, z2: b.z });
        this.damage(u, Math.round((harm || rule.value) * this.hard), true);
      }
    }
  }

  /** How much of its bite a swarm keeps that is at a place: it sticks to webs, to silk and honey. */
  private bite(x: number, y: number, z: number, reach: number): number {
    const r = reaction('tire', ['swarm'], ['sticky']);
    if (!r) return 1;
    for (const w of this.webs) {
      const d = w.radius + reach;
      if ((w.x - x) * (w.x - x) + (w.y - y) * (w.y - y) + (w.z - z) * (w.z - z) < d * d) return r.value;
    }
    for (const s of this.structures) {
      if (!reaction('tire', ['swarm'], s.tags)) continue;
      for (let i = 0; i < s.pieces.length; i += PIECE) if (toPiece(s.pieces, i, x, y, z, near) < reach + 0.6 && this.stands(s, i)) return r.value;
    }
    return 1;
  }

  /** The active special attack gets stuck on its way, once. */
  private tire(x: number, y: number, z: number, reach: number): void {
    if (this.tired < 1) return;
    this.tired = this.bite(x, y, z, reach);
    if (this.tired < 1) this.events.push({ type: 'tired', x, y, z });
  }

  /** What the bug's aim meets first that is built (within `range`), or null. */
  builtAhead(u: Unit, range: number): Structure | null {
    if (this.structures.length === 0) return null;
    const [dx, dy, dz] = this.aimDirection(u, aimed);
    const b = u.bug;
    for (let t = 1.5; t < range; t += 0.7) {
      const x = b.x + dx * t;
      const y = b.y + dy * t;
      const z = b.z + dz * t;
      if (this.field.sample(x, y, z) > 0.4) continue;
      for (const s of this.structures) for (let i = 0; i < s.pieces.length; i += PIECE) if (toPiece(s.pieces, i, x, y, z, near) < 0.4 && this.stands(s, i)) return s;
      return null;
    }
    return null;
  }

  /** Whether the unit may burst now. */
  canBurst(u: Unit): boolean {
    return !this.spentThisTurn(abilityAt(BURST_AT)) && this.usesLeft(u.team, BURST_AT) > 0 && u.web < 0 && !u.cover && u.bug.alive;
  }

  /** It throws itself along its aim: fast, far, and it lands softly. Once a turn; the turn goes on. */
  private burst(u: Unit): void {
    const i = WEAPONS.findIndex((w) => w.kind === 'burst');
    const b = u.bug;
    if (this.spentThisTurn(abilityAt(i)) || this.usesLeft(u.team, i) <= 0 || u.web >= 0 || u.cover || !b.alive) {
      this.events.push({ type: 'noRoom', unit: u.id });
      return;
    }
    this.use(u, abilityAt(i));
    const [dx, dy, dz] = this.aimDirection(u, aimed);
    launch(b, dx, dy, dz);
    this.soft.add(u.id);
    this.events.push({ type: 'burst', unit: u.id });
    if (this.phase === 'aim') this.weapon = this.keptBy(u);
  }

  /** The block an ant lifts: torn out of the ground just before it (what is built there goes with it). */
  private tearOut(u: Unit, w: Weapon): void {
    const b = u.bug;
    const r = b.species.radius;
    const x = b.x + b.hx * (r + w.tunnelRadius * 0.8) - b.nx * w.tunnelRadius * 0.45;
    const y = b.y + b.hy * (r + w.tunnelRadius * 0.8) - b.ny * w.tunnelRadius * 0.45;
    const z = b.z + b.hz * (r + w.tunnelRadius * 0.8) - b.nz * w.tunnelRadius * 0.45;
    this.field.carve(x, y, z, w.tunnelRadius);
    this.react(x, y, z, w.tunnelRadius, tagsOf(w.id));
    this.events.push({ type: 'dig', x1: x, y1: y, z1: z, x2: x, y2: y, z2: z, radius: w.tunnelRadius });
  }

  /**
   * Where an ant charged this much (0..1) would burrow: down into the ground before it, along under it, and up again
   * further on, where the ground is. Four points (x, y, z each) written into `out`. Its aim's slope does not count: it
   * goes the way it faces.
   */
  burrowPath(u: Pick<Unit, 'bug'>, power: number, out: number[]): number[] {
    const b = u.bug;
    const r = b.species.radius;
    out.length = 0;
    // (the way it faces, along what it stands on)
    let fx = b.hx;
    let fy = b.hy;
    let fz = b.hz;
    const d = fx * b.nx + fy * b.ny + fz * b.nz;
    fx -= d * b.nx;
    fy -= d * b.ny;
    fz -= d * b.nz;
    const l = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
    fx /= l;
    fy /= l;
    fz /= l;
    // (as far as the ground lets it: it ends short where the ground under it gives out, or something hard is near; under
    // thin ground it runs shallower, if that takes it further)
    const short = this.tuning.get(RULE.burrowShort);
    const want = short + (this.tuning.get(RULE.burrowLong) - short) * (power < 0 ? 0 : power > 1 ? 1 : power);
    let len = -1;
    let deep = r + BURROW_DEEP;
    for (let d = r + BURROW_TUNNEL + BURROW_ROOF_WHOLE; d >= r + BURROW_TUNNEL + BURROW_ROOF - 1e-9 && len < want; d -= BURROW_RISE) {
      const reach = this.burrowReach(b.x, b.y, b.z, fx, fy, fz, b.nx, b.ny, b.nz, d, want);
      if (reach > len + 0.5) {
        len = reach;
        deep = d;
      }
    }
    if (len < 0) return out;
    // (where it comes up: the ground over the far end, along what it stands on)
    const ex = b.x + fx * len;
    const ey = b.y + fy * len;
    const ez = b.z + fz * len;
    const t = this.field.raycast(ex + b.nx * 8, ey + b.ny * 8, ez + b.nz * 8, -b.nx, -b.ny, -b.nz, 18);
    const up = t >= 0 ? 8 - t + r : 0;
    const ox = ex + b.nx * up;
    const oy = ey + b.ny * up;
    const oz = ez + b.nz * up;
    out.push(b.x, b.y, b.z);
    const ramp = Math.max(BURROW_SLOPE, deep * BURROW_RAMP);
    out.push(b.x + fx * ramp - b.nx * deep, b.y + fy * ramp - b.ny * deep, b.z + fz * ramp - b.nz * deep);
    out.push(ox - fx * ramp - b.nx * deep, oy - fy * ramp - b.ny * deep, oz - fz * ramp - b.nz * deep);
    out.push(ox, oy, oz);
    return out;
  }

  /**
   * How far along a tunnel from (x, y, z) going (fx, fy, fz) under ground of normal (nx, ny, nz), its middle `deep` under
   * the start, may go (at most `len`): -1 if it cannot start at all (thin or hard ground at once).
   */
  private burrowReach(x: number, y: number, z: number, fx: number, fy: number, fz: number, nx: number, ny: number, nz: number, deep: number, len: number): number {
    const f = this.field;
    const tr = BURROW_TUNNEL;
    const fine = (cx: number, cy: number, cz: number): boolean => {
      // (solid under it)
      if (f.sample(cx - nx * (tr + BURROW_FLOOR), cy - ny * (tr + BURROW_FLOOR), cz - nz * (tr + BURROW_FLOOR)) >= 0) return false;
      if (!f.hard) return true;
      // (nothing hard round it)
      return !(
        f.hard(cx, cy, cz) ||
        f.hard(cx - nx * tr, cy - ny * tr, cz - nz * tr) ||
        f.hard(cx + nx * tr, cy + ny * tr, cz + nz * tr) ||
        f.hard(cx + fx * tr, cy + fy * tr, cz + fz * tr) ||
        f.hard(cx + (fy * nz - fz * ny) * tr, cy + (fz * nx - fx * nz) * tr, cz + (fx * ny - fy * nx) * tr) ||
        f.hard(cx - (fy * nz - fz * ny) * tr, cy - (fz * nx - fx * nz) * tr, cz - (fx * ny - fy * nx) * tr)
      );
    };
    const ramp = Math.max(BURROW_SLOPE, deep * BURROW_RAMP);
    // (the way down into it)
    for (let s = 0; s <= 1; s += 0.2) {
      if (!fine(x + fx * ramp * s - nx * deep * s, y + fy * ramp * s - ny * deep * s, z + fz * ramp * s - nz * deep * s)) return -1;
    }
    // (along under the ground, and under where it comes up: the way up is the last `ramp` of it)
    let ok = 0;
    for (let s = ramp; s <= len + 1e-9; s += BURROW_STEP) {
      if (!fine(x + fx * s - nx * deep, y + fy * s - ny * deep, z + fz * s - nz * deep)) break;
      ok = s;
    }
    // (too short to go down and up again: it cannot)
    return ok < ramp * 2 + 0.5 ? -1 : Math.min(len, ok);
  }

  /**
   * A bug down in a tunnel (or in the cut of its mouth) is drawn a little towards its middle line each tick, across it,
   * not along it: it walks the tunnel by its own physics, and does not ride up its narrow walls.
   */
  private guide(b: Bug): void {
    if (!b.alive || !b.grounded) return;
    for (const t of this.tunnels) {
      const p = t.path;
      for (let k = 0; k + 3 < p.length; k += 3) {
        const dx = p[k + 3] - p[k];
        const dy = p[k + 4] - p[k + 1];
        const dz = p[k + 5] - p[k + 2];
        const l2 = dx * dx + dy * dy + dz * dz;
        if (l2 < 1e-6) continue;
        let f = ((b.x - p[k]) * dx + (b.y - p[k + 1]) * dy + (b.z - p[k + 2]) * dz) / l2;
        if (f < 0 || f > 1) continue;
        const cx = p[k] + dx * f;
        const cy = p[k + 1] + dy * f;
        const cz = p[k + 2] + dz * f;
        // (in its bore, or over it in the cut of a mouth)
        const up = b.y - cy;
        if (up < -t.radius || up > t.radius * 2.4) continue;
        // (standing on something higher than half way up the bore: on the roof over it, not in it nor in its cut)
        if (b.ny > 0.5 && b.y - b.species.radius > cy + t.radius * 0.5) continue;
        // (across the way, level)
        const hl = Math.sqrt(dx * dx + dz * dz) || 1;
        const sx = -dz / hl;
        const sz = dx / hl;
        const off = (b.x - cx) * sx + (b.z - cz) * sz;
        if (off * off > t.radius * t.radius) continue;
        const pull = off > GUIDE_PULL ? GUIDE_PULL : off < -GUIDE_PULL ? -GUIDE_PULL : off;
        b.x -= sx * pull * GUIDE_RATE;
        b.z -= sz * pull * GUIDE_RATE;
        return;
      }
    }
  }

  /**
   * Open the upper part of a tunnel's way down or up (the stretch from path point `k` to `k + 3`) to the sky: spheres along
   * it lifted along the ground's normal, so near its mouth it is a cut a bug walks down into, not a hole it steps over.
   */
  private openRamp(path: readonly number[], k: number, radius: number, nx: number, ny: number, nz: number): void {
    // (the end of the stretch at the surface: the first point going down, the last going up)
    const top = k === 0 ? 0 : 9;
    const low = k === 0 ? 3 : 6;
    // (a second bore over its own, as steep as it: the roof over the top of it gone, a cut as gentle as the way itself;
    // its spheres lie on a line, from over the mouth to over half the way along)
    const lift = radius * 0.9;
    this.events.push({
      type: 'opened',
      x1: path[top] + nx * lift,
      y1: path[top + 1] + ny * lift,
      z1: path[top + 2] + nz * lift,
      x2: path[top] + (path[low] - path[top]) * 0.5 + nx * lift,
      y2: path[top + 1] + (path[low + 1] - path[top + 1]) * 0.5 + ny * lift,
      z2: path[top + 2] + (path[low + 2] - path[top + 2]) * 0.5 + nz * lift,
      radius,
    });
    for (let s = 0; s <= 5; s++) {
      const f = s / 10;
      this.field.carve(
        path[top] + (path[low] - path[top]) * f + nx * lift,
        path[top + 1] + (path[low + 1] - path[top + 1]) * f + ny * lift,
        path[top + 2] + (path[low + 2] - path[top + 2]) * f + nz * lift,
        radius,
        false,
        false,
      );
    }
  }

  /** An ant burrows (charged this much): down, along under the ground, up again. Once a turn; the turn goes on. */
  private burrow(u: Unit, w: Weapon, power: number): void {
    const i = weaponIndex(w);
    const b = u.bug;
    if (this.spentThisTurn(abilityAt(i)) || this.usesLeft(u.team, i) <= 0 || u.web >= 0 || u.cover || !b.alive || !b.grounded) {
      this.events.push({ type: 'noRoom', unit: u.id });
      return;
    }
    const path = this.burrowPath(u, power, []);
    // (the ground there is too thin, or hard: it cannot)
    if (path.length < 12) {
      this.events.push({ type: 'noRoom', unit: u.id });
      return;
    }
    this.use(u, abilityAt(i));
    // (the tunnel, all of it at once: as wide as the ant, and a little more)
    let total = 0;
    for (let k = 0; k + 3 < path.length; k += 3) {
      const dx = path[k + 3] - path[k];
      const dy = path[k + 4] - path[k + 1];
      const dz = path[k + 5] - path[k + 2];
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      total += l;
      const n = Math.max(1, Math.ceil(l / (w.tunnelRadius * 0.5)));
      // (the way up is dug only as far as under the top: it breaks through when it gets there)
      const last = k + 6 >= path.length ? Math.floor(n * 0.1) : n;
      for (let s = 0; s <= last; s++) this.field.carve(path[k] + (dx * s) / n, path[k + 1] + (dy * s) / n, path[k + 2] + (dz * s) / n, w.tunnelRadius, false, false);
      for (let s = 0; s <= n; s += 2) this.react(path[k] + (dx * s) / n, path[k + 1] + (dy * s) / n, path[k + 2] + (dz * s) / n, w.tunnelRadius, tagsOf(w.id));
    }
    // (the hole it goes in by: the top of its way down open to the sky, a cut a bug walks down into, not a pit)
    this.openRamp(path, 0, w.tunnelRadius, u.bug.nx, u.bug.ny, u.bug.nz);
    this.burrowing = { unit: u, path, s: 0, end: total, hold: BURROW_HOLD, radius: w.tunnelRadius };
    // (and it stays: a way through for any bug that fits)
    this.tunnels.push({ path: path.slice(), radius: w.tunnelRadius, end: total });
    this.soft.add(u.id);
    this.events.push({ type: 'burrow', unit: u.id, path: path.slice(), radius: w.tunnelRadius });
  }

  /** One tick of an ant's run through its tunnel; false once it is out (it goes on by its own physics). */
  private carryThrough(r: NonNullable<Match['burrowing']>): boolean {
    const b = r.unit.bug;
    // (where it was a tick ago: the view goes between the two)
    b.px = b.x;
    b.py = b.y;
    b.pz = b.z;
    // (just under the top, it waits a moment: then it breaks out)
    if (r.s >= r.end - BURROW_UNDER && r.hold > 0) r.hold--;
    else r.s = Math.min(r.end, r.s + this.tuning.get(RULE.burrowSpeed) * DT);
    // (where along the path that is)
    let left = r.s;
    const p = r.path;
    let k = 0;
    let dx = 0;
    let dy = 0;
    let dz = 0;
    for (; k + 3 < p.length; k += 3) {
      dx = p[k + 3] - p[k];
      dy = p[k + 4] - p[k + 1];
      dz = p[k + 5] - p[k + 2];
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (left <= l || k + 6 >= p.length) {
        const f = l > 0 ? Math.min(1, left / l) : 1;
        b.x = p[k] + dx * f;
        b.y = p[k + 1] + dy * f;
        b.z = p[k + 2] + dz * f;
        break;
      }
      left -= l;
    }
    b.vx = b.vy = b.vz = 0;
    b.grounded = false;
    if (r.s < r.end && b.alive) return true;
    // (it breaks through: the rest of the way up, its top open to the sky as the way in was)
    const p6 = r.path;
    for (let s = 1; s <= 10; s++) this.field.carve(p6[6] + ((p6[9] - p6[6]) * s) / 10, p6[7] + ((p6[10] - p6[7]) * s) / 10, p6[8] + ((p6[11] - p6[8]) * s) / 10, r.radius, false, false);
    this.openRamp(p6, 6, r.radius, b.nx, b.ny, b.nz);
    // (out: a little hop up out of the hole, and it lands softly)
    // (up, and on the way it went: it lands past its hole, not back in it)
    b.vx = b.nx * BURROW_HOP + b.hx * BURROW_ON;
    b.vy = b.ny * BURROW_HOP;
    b.vz = b.nz * BURROW_HOP + b.hz * BURROW_ON;
    this.events.push({ type: 'emerge', unit: r.unit.id, x: b.x, y: b.y, z: b.z });
    this.burrowing = null;
    // (out: back to what it had in hand)
    if (this.phase === 'aim') this.weapon = this.keptBy(r.unit);
    return false;
  }

  /** A team's turn comes: its shelters tend to who is in them, or beside them. */
  private tend(team: number): void {
    const nursery = this.passive(team, 'nursery');
    const warm = this.passive(team, 'warm-nest');
    if (!nursery && !warm) return;
    for (const u of this.units) {
      if (u.team !== team || !u.bug.alive || !u.cover) continue;
      if (nursery && u.cover.species === 'ant') this.heal(u, nursery);
      if (!warm || u.cover.species !== 'bee') continue;
      for (const q of this.units) {
        if (q === u || q.team !== team) continue;
        const dx = q.bug.x - u.bug.x;
        const dy = q.bug.y - u.bug.y;
        const dz = q.bug.z - u.bug.z;
        if (dx * dx + dy * dy + dz * dz < BESIDE * BESIDE) this.heal(q, warm);
      }
    }
  }

  /** A bee that flies into an enemy stings it. */
  private sting(u: Unit): void {
    const n = this.passive(u.team, 'sting');
    if (!n || this.stung || !u.bug.flying) return;
    for (const q of this.units) {
      if (q.team === u.team || !q.bug.alive) continue;
      const r = u.bug.species.radius + q.bug.species.radius + 0.3;
      const dx = q.bug.x - u.bug.x;
      const dy = q.bug.y - u.bug.y;
      const dz = q.bug.z - u.bug.z;
      if (dx * dx + dy * dy + dz * dz > r * r) continue;
      this.stung = true;
      this.damage(q, n);
      return;
    }
  }

  private dig(u: Unit, w: Weapon): void {
    const b = u.bug;
    const [dx, dy, dz] = this.aimDirection(u, aimed);
    const stepLen = w.tunnelRadius * 0.7;
    const start = b.species.radius * 0.5;
    for (let s = start; s <= w.tunnelLength; s += stepLen) this.field.carve(b.x + dx * s, b.y + dy * s, b.z + dz * s, w.tunnelRadius);
    for (let s = start; s <= w.tunnelLength; s += 1) this.react(b.x + dx * s, b.y + dy * s, b.z + dz * s, w.tunnelRadius, tagsOf(w.id));
    const hot = this.passive(u.team, 'hot-tip');
    if (hot)
      for (const q of this.units) {
        const c = q.bug;
        if (q === u || !c.alive) continue;
        const along = Math.max(0, Math.min(w.tunnelLength, (c.x - b.x) * dx + (c.y - b.y) * dy + (c.z - b.z) * dz));
        const ex = c.x - b.x - dx * along;
        const ey = c.y - b.y - dy * along;
        const ez = c.z - b.z - dz * along;
        const r = w.tunnelRadius + c.species.radius * 0.6;
        if (ex * ex + ey * ey + ez * ez < r * r) this.damage(q, hot);
      }
    const end = w.tunnelLength;
    this.events.push({
      type: 'dig',
      x1: b.x + dx * start,
      y1: b.y + dy * start,
      z1: b.z + dz * start,
      x2: b.x + dx * end,
      y2: b.y + dy * end,
      z2: b.z + dz * end,
      radius: w.tunnelRadius,
    });
    // the bug may be standing where the tunnel starts: let it fall in
    b.push(0, 0, 0);
  }

  /** Carve the crater, hurt and throw every bug in reach, then let a Short Circuit arc jump on. */
  explode(x: number, y: number, z: number, w: Weapon): void {
    const tags = tagsOf(w.id);
    // (arcs find it by themselves)
    if (tags.includes('electric') && w.arcs === 0) this.conductAt(x, y, z, w.blastRadius, w.arcDamage, new Set());
    this.field.carve(x, y, z, w.blastRadius, true);
    this.lookTicks = Math.max(this.lookTicks, LOOK_BLAST_TICKS);
    this.events.push({ type: 'explosion', x, y, z, radius: w.blastRadius });
    // (a web whose surface is blown away goes with it)
    for (let q = this.webs.length - 1; q >= 0; q--) {
      const s = this.webs[q];
      const sx = s.x - x;
      const sy = s.y - y;
      const sz = s.z - z;
      const near = w.blastRadius + s.radius * 0.5;
      // (honey that fire gets to hardens instead: see `react`)
      if (sx * sx + sy * sy + sz * sz < near * near && !(s.honey && tags.includes('fire'))) this.removeWeb(s, true);
    }
    this.react(x, y, z, w.blastRadius, tags);
    for (const it of this.items.near(x, y, z, w.blastRadius + BOX)) {
      this.items.remove(it);
      this.events.push({ type: 'boxGone', id: it.id, x: it.x, y: it.y, z: it.z });
    }
    // (a balloon near the blast pops)
    for (const u of this.units) {
      if (!this.balloons.has(u.id)) continue;
      const [bx, by, bz] = this.balloonAt(u.bug);
      const near = w.blastRadius + BALLOON_SIZE;
      if ((bx - x) * (bx - x) + (by - y) * (by - y) + (bz - z) * (bz - z) <= near * near) this.pop(u);
    }
    for (const u of this.units) {
      const b = u.bug;
      if (!b.alive) continue;
      const ex = b.x - x;
      const ey = b.y - y;
      const ez = b.z - z;
      const dist = Math.sqrt(ex * ex + ey * ey + ez * ez);
      const f = blastShare(b, x, y, z, w);
      if (f <= 0) continue;
      let hurt = Math.round(w.damage * this.hard * f);
      if (hurt > 0 && this.guarded(u)) {
        hurt = Math.round(hurt * this.tuning.get(RULE.guard));
        this.events.push({ type: 'reacted', unit: u.id, word: 'guarded' });
      }
      this.struck(u, hurt, tags);
      // thrown away from the blast, with an upward bias so it does not just slide
      let kx = 0;
      let ky = 1;
      let kz = 0;
      if (dist > 1e-6) {
        kx = ex / dist;
        ky = ey / dist + 0.6;
        kz = ez / dist;
        const kl = Math.sqrt(kx * kx + ky * ky + kz * kz);
        kx /= kl;
        ky /= kl;
        kz /= kl;
      }
      // (a swarm's hit does not throw as hard as it hurts)
      // (it sits tight in its shelter)
      if (u.cover) continue;
      const speed = this.tuning.get(RULE.knockback) * f * (Math.min(60, w.damage) / 45) * (hasPerk(u.cls, 'clinging') ? this.tuning.get(RULE.clinging) : 1) * (hasPerk(u.cls, 'heavy') ? this.tuning.get(RULE.heavy) : 1);
      b.push(kx * speed, ky * speed, kz * speed);
      // (thrown hard: dizzy for its next turn)
      const daze = this.tuning.get(RULE.dizzySpeed);
      if (daze > 0 && speed >= daze && b.alive && !this.dizzy.has(u.id)) {
        this.dizzy.set(u.id, 0);
        this.events.push({ type: 'dizzy', unit: u.id, on: true });
      }
    }
    if (w.arcs > 0) this.arc(x, y, z, w);
  }

  /** Chain to the nearest bugs within range, one after another. Ties go to the lower unit id. */
  private arc(x: number, y: number, z: number, w: Weapon): void {
    const hit = new Set<Unit>();
    let fx = x;
    let fy = y;
    let fz = z;
    for (let a = 0; a < w.arcs; a++) {
      let best: Unit | null = null;
      let bestD = w.arcRange * w.arcRange;
      for (const u of this.units) {
        const b = u.bug;
        if (!b.alive || hit.has(u)) continue;
        const dx = b.x - fx;
        const dy = b.y - fy;
        const dz = b.z - fz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD && !this.insulated(fx, fy, fz, b.x, b.y, b.z)) {
          bestD = d2;
          best = u;
        }
      }
      if (!best) return;
      hit.add(best);
      const b = best.bug;
      this.events.push({ type: 'arc', x1: fx, y1: fy, z1: fz, x2: b.x, y2: b.y, z2: b.z });
      // (grounded in its husk: it runs off)
      // (a whole shell insulates: no arc gets through it)
      const insulated = reaction('insulate', SHOCK, best.effects.tags()) !== null;
      if (insulated) this.events.push({ type: 'reacted', unit: best.id, word: 'insulated' });
      else if (!(best.cover && best.cover.species === 'cockroach' && this.passive(best.team, 'grounded'))) this.damage(best, Math.round(w.arcDamage * this.hard), true);
      this.conductAt(b.x, b.y, b.z, 0, w.arcDamage, hit);
      b.push(0, 5, 0);
      fx = b.x;
      fy = b.y;
      fz = b.z;
    }
  }

  /** The boxes move on; a bug that touches one opens it. */
  private boxes(): void {
    if (this.peeks.length > 0) this.peekTick();
    this.items.step(this.tick);
    if (this.items.list.length === 0) return;
    for (const u of this.units) {
      if (!u.bug.alive || u.bug.health <= 0) continue;
      const it = this.items.touchedBy(u.bug, u.team);
      if (it) this.open(u, it);
    }
  }

  private open(u: Unit, it: Item): void {
    this.items.remove(it);
    this.tally[u.team].boxes++;
    const kept = this.keeps(u, it.kind);
    // (the event first: what it does may end the turn, or the bug)
    const e = { type: 'open' as const, unit: u.id, kind: it.kind, x: it.x, y: it.y, z: it.z, id: it.id, gain: 0, kept };
    this.events.push(e);
    this.triggers.emit('boxOpen', { unit: u.id, kind: it.kind });
    if (hasPerk(u.cls, 'scavenger')) this.heal(u, this.tuning.get(RULE.scavenger));
    if (hasPerk(u.cls, 'gatherer')) this.load(u.team, this.tuning.get(RULE.gatherer));
    if (it.kind === 'decoy') e.gain = this.gotcha(u, it);
    else if (kept) this.bag[u.team][it.kind] = (this.bag[u.team][it.kind] ?? 0) + 1;
    else e.gain = this.effect(u, it.kind, it.x, it.y, it.z);
  }

  /** Whether the team keeps what it found: one of those that are, of no use right now, and there is a space for it. */
  private keeps(u: Unit, kind: ItemKind): boolean {
    if (!KEPT.includes(kind) || this.wantsNow(u, kind)) return false;
    const team = u.team;
    const bag = this.bag[team];
    const taken = KEPT.filter((k) => (bag[k] ?? 0) > 0).length + (this.stock[team][PASTE] > 0 ? 1 : 0);
    return (bag[kind] ?? 0) > 0 || taken < this.spaces(team);
  }

  /** What a box holds is of use to who opened it right now (then it takes effect at once). */
  private wantsNow(u: Unit, kind: ItemKind): boolean {
    const b = u.bug;
    switch (kind) {
      case 'patch':
        return b.health < b.maxHealth;
      case 'crystal':
        return u === this.units[this.active] && this.phase === 'aim';
      case 'fuse':
        return !u.fuse;
      case 'overclock':
        return !u.boost;
      case 'spring':
        return u.spring === 0;
      default:
        return false;
    }
  }

  /** Use an item the team keeps: one a turn. */
  private useItem(u: Unit, kind: ItemKind): void {
    const bag = this.bag[u.team];
    const n = bag[kind] ?? 0;
    if (this.usedItem || n <= 0) return;
    this.usedItem = true;
    bag[kind] = n - 1;
    const e = { type: 'use' as const, unit: u.id, kind, gain: 0 };
    this.events.push(e);
    e.gain = this.effect(u, kind, u.bug.x, u.bug.y, u.bug.z);
  }

  /** What is in a box takes effect; returns what it gave. */
  private effect(u: Unit, kind: ItemKind, x: number, y: number, z: number): number {
    const b = u.bug;
    let gain = 0;
    switch (kind) {
      case 'battery':
        this.load(u.team, this.tuning.get(RULE.battery));
        break;
      case 'patch':
        gain = Math.max(0, Math.min(Math.round(b.maxHealth * this.tuning.get(RULE.patch)), Math.round(b.maxHealth * (1 + this.tuning.get(RULE.patchOver))) - b.health));
        b.health += gain;
        break;
      case 'fuse':
        u.fuse = true;
        break;
      case 'overclock':
        u.boost = true;
        break;
      case 'spring':
        u.spring = 3;
        b.leap = this.tuning.get(RULE.spring);
        break;
      case 'paste':
        this.pools[u.team].give(usesPool(WEAPONS[PASTE].id), 1);
        break;
      case 'crystal':
        if (u === this.units[this.active] && this.phase === 'aim') this.turnTicks += this.tuning.get(RULE.crystal) * TICK_RATE;
        else u.extra += this.tuning.get(RULE.crystal);
        break;
      case 'magnet':
        this.magnet(u);
        break;
      case 'scrap': {
        // (a weapon of somebody else's, or paste; twice)
        const k = this.luck() < 0.6 && !hasWeapon(b.species.id, WEAPONS[WEB]) ? WEB : PASTE;
        this.pools[u.team].give(usesPool(WEAPONS[k].id), 2);
        gain = k;
        break;
      }
      case 'dud':
        this.explode(x, y, z, DUD);
        break;
      case 'gag': {
        // (a use of a joke: a balloon, a puff of pollen or a decoy box)
        const k = GAGS[Math.floor(this.luck() * GAGS.length) % GAGS.length];
        this.pools[u.team].give(usesPool(WEAPONS[k].id), 1);
        gain = k;
        break;
      }
    }
    return gain;
  }

  /** The nearest enemy in reach is pulled over. */
  private magnet(u: Unit): void {
    let best: Unit | null = null;
    const magnet = this.tuning.get(RULE.magnet);
    let bestD = magnet * magnet;
    const b = u.bug;
    for (const q of this.units) {
      if (q.team === u.team || !q.bug.alive) continue;
      const d2 = (q.bug.x - b.x) * (q.bug.x - b.x) + (q.bug.y - b.y) * (q.bug.y - b.y) + (q.bug.z - b.z) * (q.bug.z - b.z);
      if (d2 >= bestD) continue;
      bestD = d2;
      best = q;
    }
    if (!best) return;
    const o = best.bug;
    const d = Math.sqrt(bestD) || 1;
    const pull = 10 + d * 0.35;
    o.push(((b.x - o.x) / d) * pull, 7 + ((b.y - o.y) / d) * pull * 0.5, ((b.z - o.z) / d) * pull);
    this.events.push({ type: 'arc', x1: b.x, y1: b.y, z1: b.z, x2: o.x, y2: o.y, z2: o.z });
  }

  /**
   * A bug is hit by something with tags `by`: first what comes of those tags meeting its own (its effects', and its
   * shelter's), then the harm. Fire burns a silk or wax shelter at once, and the web that holds it (and hurts a little);
   * a blast shatters more through a shelter of chitin; a swarm bites less through the silk that holds it.
   */
  private struck(u: Unit, amount: number, by: readonly Tag[]): void {
    if (!u.bug.alive) return;
    // (guarded: the first blow on it goes to its shield, if the shield still stands)
    if (amount > 0)
      for (const [s, ward] of this.wards) {
        if (ward !== u.id) continue;
        this.wards.delete(s);
        const shield = this.units[s];
        if (!shield.bug.alive) break;
        this.events.push({ type: 'bodyguard', unit: s, ward, took: true });
        this.struck(shield, amount, by);
        return;
      }
    if (amount > 0 && this.dead.get(u.id) === true) {
      this.dead.set(u.id, false);
      amount = Math.round(amount * this.tuning.get(RULE.playDead));
      this.events.push({ type: 'reacted', unit: u.id, word: 'played dead' });
    }
    const said = (word: string): void => {
      this.events.push({ type: 'reacted', unit: u.id, word });
    };
    if (u.cover) {
      const shelter = tagsOf(u.cover.id);
      const gone = reaction('burn', by, shelter) ?? reaction('melt', by, shelter);
      if (gone) {
        said(gone.word);
        this.bare(u, true);
      } else {
        const shatter = reaction('brittle', by, shelter);
        if (shatter && amount > 0) {
          said(shatter.word);
          amount = Math.round(amount * shatter.value);
        }
      }
    }
    const on = u.effects.tags();
    const holding = u.web >= 0 ? this.webs.find((q) => q.id === u.web) : undefined;
    if (u.web >= 0 && !holding?.honey && reaction('burn', by, on)) {
      const w = holding;
      if (w) this.removeWeb(w, false);
      u.web = -1;
      u.bug.slow = 1;
      said('burnt free');
      amount += BURN_HURTS;
    }
    const tire = reaction('tire', by, on);
    if (tire && amount > 0) {
      said(tire.word);
      amount = Math.round(amount * tire.value);
    }
    // (the attacker's own: an alarm on it, its last stand)
    const by_ = this.units[this.active];
    if (amount > 0 && by_.team !== u.team) {
      if (this.alarmed.delete(by_.id)) {
        amount = Math.round(amount * this.tuning.get(RULE.alarm));
        said('alarmed');
      }
      if (hasPerk(by_.cls, 'last-stand') && by_.bug.alive && by_.bug.health < this.tuning.get(RULE.lastStandBelow)) amount = Math.round(amount * this.tuning.get(RULE.lastStand));
    }
    // (marked by scent: the next blow of the team that marked it hurts more)
    const side = this.units[this.active].team;
    const k = amount > 0 && side !== u.team ? this.scents.findIndex((s) => s.team === side && s.unit === u.id) : -1;
    if (k >= 0) {
      this.scents.splice(k, 1);
      amount = Math.round(amount * this.tuning.get(RULE.scentBonus));
      said('tracked');
      this.events.push({ type: 'scentGone', target: u.id, team: side, struck: true });
    }
    this.damage(u, amount, by.includes('electric'));
  }

  private damage(u: Unit, amount: number, electric = false): void {
    if (amount <= 0 || !u.bug.alive) return;
    // (what hit it, in tags: what its effects react to)
    const hitBy = electric ? SHOCK : NONE;
    const b = u.bug;
    if (u.cover) {
      const w = u.cover;
      const off = Math.min(u.coverLeft, Math.floor(amount * (w.cover ?? 0)));
      amount -= off;
      this.tally[u.team].blocked += off;
      u.coverLeft -= off;
      if (u.coverLeft <= 0) this.bare(u, true);
      if (amount <= 0) return;
    }
    // (what it takes off this bug's health)
    amount = this.toHealth(u, amount);
    if (u.fuse && amount > 1) {
      // (a shock blows the fuse, which takes all of it; anything else, half)
      const blown = reaction('blow', hitBy, u.effects.tags()) !== null;
      u.fuse = false;
      amount = blown ? 0 : Math.ceil(amount / 2);
      this.events.push({ type: 'fuse', unit: u.id });
      if (amount <= 0) return;
    }
    // (its shell just took a blow that would have killed it: nothing more gets through this turn)
    if (u.shellTurn === this.turnNumber) return;
    if (u.shell && b.health > 0 && b.health <= amount) {
      u.shell = false;
      u.shellTurn = this.turnNumber;
      amount = b.health - 1;
      b.health = 1;
      this.events.push({ type: 'shell', unit: u.id });
    } else b.health = b.health > amount ? b.health - amount : 0;
    if (amount <= 0) return this.hurtOwnTurn(u);
    this.lookTicks = LOOK_DAMAGE_TICKS;
    // (a hunter's blow: venom in it, for its next turns)
    const hunter = this.units[this.active];
    if (hasPerk(hunter.cls, 'venom') && hunter.team !== u.team && b.health > 0) {
      const k = this.venoms.findIndex((v) => v.unit === u.id);
      if (k >= 0) this.venoms.splice(k, 1);
      this.venoms.push({ unit: u.id, team: hunter.team, turns: this.tuning.get(RULE.venomTurns) });
    }
    this.events.push({ type: 'damage', unit: u.id, amount });
    const by = this.units[this.active].team;
    this.triggers.emit('damage', { unit: u.id, amount, team: by });
    if (by !== u.team) this.tally[by].damage += amount;
    // (specials load by the blow itself, before its toughness: hitting a tough bug loads as much as a frail one)
    const blow = amount * b.stats.get('defence');
    this.load(u.team, blow * this.tuning.get(RULE.skillTaken));
    if (by !== u.team && this.currentWeapon.sceneTicks === 0) this.load(by, blow * this.tuning.get(RULE.skillDone));
    this.hurtOwnTurn(u);
  }

  private hurtOwnTurn(u: Unit): void {
    // getting hurt on your own turn ends it (no more aiming)
    if (this.phase === 'aim' && u === this.units[this.active] && this.letGo !== u.id) this.endAim();
  }

  private announceDeath(u: Unit): void {
    this.bare(u, true);
    u.dead = true;
    u.bug.health = 0;
    this.events.push({ type: 'death', unit: u.id });
    this.triggers.emit('death', { unit: u.id });
    const by = this.units[this.active];
    if (by.team === u.team) return;
    this.tally[by.team].kills++;
  }

  // ---------------------------------------------------------------- setup

  /** Does a bug dropped where this one is come to rest, and not fall out of the map? */
  private staysUp(bug: Bug): boolean {
    const probe = new Bug(bug.species);
    probe.physics = this.physics;
    probe.x = bug.x;
    probe.y = bug.y;
    probe.z = bug.z;
    for (let t = 0; t < SPAWN_SETTLE_TICKS && probe.alive && !probe.settled; t++) probe.step(this.field, IDLE);
    return probe.alive && probe.settled && (!this.options.confine || this.options.confine(probe.x, probe.y, probe.z));
  }

  /** Spread the bugs over the map (deterministic from the match seed) and let them land. */
  private placeBugs(): void {
    const { W, H, D } = this.field;
    const margin = 8;
    const placed: Bug[] = [];
    for (const u of this.units) {
      const tries = this.options.confine ? 200 : 40;
      for (let attempt = 0; attempt < tries; attempt++) {
        const x = margin + this.rng() * (W - 2 * margin);
        const z = margin + this.rng() * (D - 2 * margin);
        const fromY = this.options.spawnLevels ? 4 + this.rng() * (H - 5) : H - 1;
        if (!dropNear(u.bug, this.field, x, z, fromY)) continue;
        let ok = true;
        for (const o of placed) {
          const dx = o.x - u.bug.x;
          const dz = o.z - u.bug.z;
          if (dx * dx + dz * dz < SPAWN_SPACING * SPAWN_SPACING) ok = false;
        }
        // (on a ledge it slips off, with a drop under it: somewhere else)
        if (ok && this.options.spawnLevels && !this.staysUp(u.bug)) ok = false;
        if (ok || attempt === tries - 1) break;
      }
      placed.push(u.bug);
    }
    for (let t = 0; t < SPAWN_SETTLE_TICKS; t++) for (const b of this.bugs) b.step(this.field, IDLE);
    for (const b of this.bugs) {
      b.health = b.maxHealth;
      b.lastImpact = 0;
    }
  }
}

/**
 * An array that reads and writes resource pools: index `i` is `pool(i)` in `pools(i)` (a view, kept so the rules and the
 * UI that read `skill`, `stock` and `works` as arrays go on doing so; the pools are what is real).
 */
function poolView(length: number, pool: (i: number) => string, pools: (i: number) => Resources): number[] {
  const index = (k: string | symbol): number => (typeof k === 'string' && /^\d+$/.test(k) ? Number(k) : -1);
  return new Proxy(new Array<number>(length).fill(0), {
    get(target, k, receiver) {
      const i = index(k);
      return i >= 0 && i < length ? pools(i).amount(pool(i)) : Reflect.get(target, k, receiver);
    },
    set(target, k, v, receiver) {
      const i = index(k);
      if (i >= 0 && i < length) {
        pools(i).set(pool(i), v as number);
        return true;
      }
      return Reflect.set(target, k, v, receiver);
    },
  });
}
