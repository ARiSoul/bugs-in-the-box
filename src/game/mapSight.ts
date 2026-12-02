import { hasPerk, type Perk } from './classes';
import type { Match, Unit } from './match';
import { SKILL_FULL } from './match';

/** Revealers' reach (units): a soldier's guard post, a scout's far sight, a drone's buzz; a jumper's lookout, and how high over it must be. */
export const GUARD_POST = 15;
export const FAR_SIGHT = 25;
export const BUZZ = 12;
export const LOOKOUT = 30;
export const LOOKOUT_HIGH = 10;
/** A bug moved in its last turn if it ended this far from where it started it (units); its way is kept a point every so many ticks. */
const MOVED = 2;
const PATH_EVERY = 15;
/** A double blip's false one stands this far from the real one (units): far enough that their names on the big map do not cover each other. */
const BLIP = 16;
/** ...or nearer, where there is no ground so far; looked for from this much over the bug, down this far at most. */
const BLIP_FAR: readonly number[] = [BLIP, 11, 7];
const BLIP_UP = 3;
const BLIP_DOWN = 14;
/** How many turns of the hurt one's side an alarm marks the one who hurt an ally. */
const ALARM_TURNS = 2;
/** The eight ways a false blip may stand from the real one (no sin or cos in the game: the same on every device). */
const C = 0.7071067811865476;
const WAYS: readonly (readonly [number, number])[] = [[1, 0], [C, C], [0, 1], [-C, C], [-1, 0], [-C, -C], [0, -1], [C, -C]];

/**
 * What each team's mini-map shows of the others, by the map perks of its classes (and theirs): some bugs keep off the
 * enemies' maps (a scuttler that did not shoot in its last turn, a flyer after a glide), and some show what is hidden
 * near them, or more than the map shows (box contents, boxes on their way, webs, loaded specials, a double blip).
 * Pure, and the same for every client: it reads the match's events after each tick, and never changes the match. It is
 * what is drawn, not a rule: every client simulates everything (see ARCHITECTURE, online).
 */
export class MapSight {
  /** The turn number in which each unit last had its turn, and last fired. */
  private readonly own = new Map<number, number>();
  private readonly shot = new Map<number, number>();
  /** Where the active unit started its turn; whether each unit moved in its last turn, and its way then (x, z pairs). */
  private start: { unit: number; x: number; z: number } | null = null;
  private readonly moved = new Map<number, boolean>();
  private readonly paths = new Map<number, number[]>();
  private path: number[] = [];
  /** The turn number in which a unit last glided. */
  private readonly glided = new Map<number, number>();
  /** Per team: the enemies that hurt one of it, till which turn number they stay marked. */
  private readonly alarms = new Map<number, Map<number, number>>();
  private ticks = 0;

  constructor(private readonly match: Match) {
    this.begin(match.activeUnit);
  }

  /** After each tick of the match: what its events say. */
  tick(): void {
    const m = this.match;
    for (const e of m.events) {
      if (e.type === 'turn') {
        this.end();
        this.begin(m.units[e.unit]);
      } else if (e.type === 'fire') this.shot.set(e.unit, m.turnNumber);
      else if (e.type === 'glide' && e.on) this.glided.set(e.unit, m.turnNumber);
      else if (e.type === 'damage') {
        const by = m.activeUnit;
        const hurt = m.units[e.unit];
        if (hurt && by.team !== hurt.team) {
          const list = this.alarms.get(hurt.team) ?? new Map<number, number>();
          list.set(by.id, m.turnNumber + ALARM_TURNS * m.teams.length);
          this.alarms.set(hurt.team, list);
        }
      }
    }
    if (++this.ticks % PATH_EVERY === 0) this.path.push(m.activeUnit.bug.x, m.activeUnit.bug.z);
  }

  private begin(u: Unit): void {
    this.own.set(u.id, this.match.turnNumber);
    this.start = { unit: u.id, x: u.bug.x, z: u.bug.z };
    this.path = [u.bug.x, u.bug.z];
  }

  private end(): void {
    const s = this.start;
    if (!s) return;
    const b = this.match.units[s.unit].bug;
    const d2 = (b.x - s.x) * (b.x - s.x) + (b.z - s.z) * (b.z - s.z);
    this.moved.set(s.unit, d2 > MOVED * MOVED);
    this.path.push(b.x, b.z);
    this.paths.set(s.unit, this.path);
  }

  /** Whether `team` has a bug alive with `perk`. */
  has(team: number, perk: Perk): boolean {
    return this.match.units.some((u) => u.team === team && u.bug.alive && hasPerk(u.cls, perk));
  }

  /** Whether `q` keeps off its enemies' maps now (before anyone of theirs reveals it). */
  private hides(q: Unit): boolean {
    if (q === this.match.activeUnit) return false;
    const turn = this.own.get(q.id) ?? -1;
    // (a scuttler that did not shoot in its last turn; one that has had none yet has not)
    if (hasPerk(q.cls, 'under-radar') && (this.shot.get(q.id) ?? -2) !== turn) return true;
    // (a flyer that glided in its last turn, till its next)
    return hasPerk(q.cls, 'low-flight') && (this.glided.get(q.id) ?? -2) >= turn && turn >= 0;
  }

  /** Whether `viewer`'s side sees `q` though it hides: a revealer of theirs near it, a web it is in, its way felt, an alarm on it. */
  private reveals(viewer: number, q: Unit): boolean {
    const m = this.match;
    const b = q.bug;
    for (const p of m.units) {
      if (p.team !== viewer || !p.bug.alive) continue;
      const d2 = (p.bug.x - b.x) * (p.bug.x - b.x) + (p.bug.y - b.y) * (p.bug.y - b.y) + (p.bug.z - b.z) * (p.bug.z - b.z);
      if (hasPerk(p.cls, 'guard-post') && d2 < GUARD_POST * GUARD_POST) return true;
      if (hasPerk(p.cls, 'far-sight') && d2 < FAR_SIGHT * FAR_SIGHT) return true;
      if (hasPerk(p.cls, 'buzz') && d2 < BUZZ * BUZZ) return true;
      if (hasPerk(p.cls, 'lookout') && p.bug.y >= b.y + LOOKOUT_HIGH && d2 < LOOKOUT * LOOKOUT) return true;
    }
    if (this.has(viewer, 'web-sense') && q.web >= 0) return true;
    if (this.has(viewer, 'tremor-sense') && this.moved.get(q.id) === true) return true;
    return (this.alarms.get(viewer)?.get(q.id) ?? -1) > m.turnNumber && this.has(viewer, 'alarm-map');
  }

  /** Whether `q` shows on `viewer`'s map. */
  shows(viewer: number, q: Unit): boolean {
    if (q.team === viewer || !this.hides(q)) return true;
    return this.reveals(viewer, q);
  }

  /** The way a hidden `q` went in its last turn, felt by `viewer`'s hunter (x, z pairs), or null. */
  felt(viewer: number, q: Unit): readonly number[] | null {
    if (q.team === viewer || !this.hides(q) || !this.has(viewer, 'tremor-sense') || this.moved.get(q.id) !== true) return null;
    return this.paths.get(q.id) ?? null;
  }

  /** Where `q`'s false blip is on `viewer`'s map (a shield's, for its enemies), or null. */
  blip(viewer: number, q: Unit): readonly [number, number] | null {
    if (q.team === viewer || !hasPerk(q.cls, 'double-blip') || !q.bug.alive) return null;
    // (a way of its own, drawn anew each of its turns, the same for every client)
    const turn = this.own.get(q.id) ?? 0;
    const h = Math.imul(q.id * 73856093 + turn * 19349663, 2654435761) >>> 0;
    // (the first way from there, as far or nearer, that comes to ground a bug could stand on: inside the map, in clear air
    // with solid ground not far under it; never over a drop, in the air beside a desk, or in a wall)
    const f = this.match.field;
    const b = q.bug;
    for (const far of BLIP_FAR)
      for (let k = 0; k < WAYS.length; k++) {
        const [dx, dz] = WAYS[(h + k) % WAYS.length];
        const x = b.x + dx * far;
        const z = b.z + dz * far;
        if (x < 4 || z < 4 || x > f.W - 4 || z > f.D - 4) continue;
        const y = b.y + BLIP_UP;
        if (f.sample(x, y, z) < 0.5) continue;
        const t = f.raycast(x, y, z, 0, -1, 0, BLIP_DOWN);
        if (t >= 0) return [x, z];
      }
    return null;
  }

  /** Whether `q`'s side has its special loaded, as `viewer`'s scout sees it. */
  loaded(viewer: number, q: Unit): boolean {
    return q.team !== viewer && this.has(viewer, 'far-sight') && this.match.skill[q.team] >= SKILL_FULL;
  }
}
