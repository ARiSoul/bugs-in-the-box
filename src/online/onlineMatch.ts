import { NO_INPUT, type Match, type MatchInput } from '../game/match';
import type { Growth } from '../game/progress';
import { SIDES } from '../game/sides';
import { Lockstep } from '../net/lockstep';
import type { GoalMoved, HoldWhy, Inputs, ToClient, ToServer } from '../net/protocol';
import { seatKey, type TabStore } from '../net/session';
import { EVERY, type InputChange, type MatchSetup } from '../sim/record';

/**
 * A match played online, as one seat of a room has it: the glue between the room's connection and the page's match.
 * What comes in (the others' inputs, who is there, who holds the match, the seats the server plays, the result), what
 * goes out (this seat's inputs, its checkpoints, its holds), and the words for how it stands. It knows no screen and
 * no clock but the one it is given: the page steps it, draws it and decides what a lost place means.
 */

/** The connection a room is played over (`NetClient` is one; a test hands in its own). */
export interface RoomWire {
  on(l: (m: ToClient) => void): () => void;
  send(m: ToServer): void;
  close(): void;
  /** Called once when the connection is lost (not when it is closed on purpose). */
  onLost: (() => void) | null;
}

/** A connection not yet open, that can take a seat (`NetClient`). */
export interface RoomDoor extends RoomWire {
  readonly url: string;
  open(ms?: number): Promise<void>;
  next<T>(pick: (m: ToClient) => T | null | undefined, ms?: number): Promise<T>;
  join(code: string, name: string, token: string | undefined, growths: Record<string, Growth>, names?: Readonly<Record<string, readonly string[]>>, session?: string): Promise<{ seat: number; token: string }>;
}

/** Who takes the seat: the name, what they have grown with each species, their bugs' names, their session with this server. */
export interface Who {
  readonly name: string;
  readonly growths: Record<string, Growth>;
  readonly names?: Readonly<Record<string, readonly string[]>>;
  readonly session?: string;
}

/** A seat taken in a room whose match has not started for this page yet. */
export interface Seat {
  readonly code: string;
  readonly seat: number;
  /** The match, once every seat is taken (at once, for a seat that comes back to one being played). */
  readonly match: Promise<OnlineMatch>;
}

/**
 * Take a seat in room `code` over `door` (one's own again, with the token this tab kept for it). It throws what the
 * server said if the room cannot be entered; the caller closes the door then.
 */
export async function sit(door: RoomDoor, code: string, who: Who, tab: TabStore): Promise<Seat> {
  await door.open();
  // (who is there: kept from the first word on, also before the match is made)
  const seen: { names: readonly string[]; here: readonly boolean[] } = { names: [], here: [] };
  door.on((m) => {
    if (m.t === 'presence') [seen.names, seen.here] = [m.names, m.here];
  });
  const started = door.next((m) => (m.t === 'start' ? m : null));
  // (a join that is refused ends both waits: the one below says why)
  started.catch(() => undefined);
  const key = seatKey(door.url, code);
  const { seat, token } = await door.join(code, who.name, tab.getItem(key) ?? undefined, who.growths, who.names, who.session);
  tab.setItem(key, token);
  return { code, seat, match: started.then((s) => new OnlineMatch(code, seat, door, s.setup, { inputs: s.inputs, known: s.known }, seen)) };
}

/** Why this seat cannot go on as it is, and must come back to the room from the room's own inputs. */
export type Lost =
  /** A batch that does not follow on from what came before. */
  | 'place'
  /** The server plays this seat itself: it took it for gone. */
  | 'seat'
  /** The connection went. */
  | 'connection';

/** The server's word on a match that ended. */
export type Result = Extract<ToClient, { t: 'result' }>;

/** How far behind the others' inputs a seat that watches may be before it plays faster than the clock (ticks). */
const BEHIND = 10;

export class OnlineMatch {
  /** The match in lockstep (null until the page has made its match: `attach`). */
  lock: Lockstep | null = null;
  here: readonly boolean[];
  names: readonly string[];
  /** The tick the server said this seat's match went another way at (-1: it did not). */
  desync = -1;
  /** The other holds the match on its turn: why, and until when (ms, this clock); null: it does not. */
  held: { why: HoldWhy; until: number } | null = null;
  /** The seats the server plays (their players gone, or holding too long). */
  readonly standIn: boolean[];
  /** This seat lost its place, its seat or its connection (told once; nothing more is taken after it). */
  onLost: ((why: Lost) => void) | null = null;
  /** The server kept the match: what it was worth to this seat, in words. */
  onResult: ((text: string) => void) | null = null;
  /** A goal of this player's the match has just finished. */
  onGoal: ((goal: GoalMoved) => void) | null = null;
  /** Every input so far, when the seat was taken (one coming back plays them first). */
  private start: { inputs: readonly InputChange[]; known: number };
  /** The others' batches that came before this side's match was made (they wait for it). */
  private readonly early: Inputs[] = [];
  private sentChecks = 0;
  /** What this side last told the others of its hold. */
  private readonly told = { why: null as HoldWhy | null, at: 0 };
  /** Closed, or lost: nothing more comes in or goes out. */
  private over = false;
  private readonly off: () => void;

  constructor(
    readonly code: string,
    /** This client's seat (its team). */
    readonly seat: number,
    readonly client: RoomWire,
    /** The match, as every seat plays it. */
    readonly setup: MatchSetup,
    start: { inputs: readonly InputChange[]; known: number },
    seen: { here: readonly boolean[]; names: readonly string[] } = { here: [], names: [] },
    /** This side's clock (ms). */
    private readonly now: () => number = () => performance.now(),
  ) {
    this.start = start;
    this.here = seen.here;
    this.names = seen.names;
    this.standIn = setup.teams.map(() => false);
    this.off = client.on((m) => this.take(m));
    client.onLost = () => this.lose('connection');
  }

  /** The room is left, or the match is put away: the connection is closed, and nothing more is told. */
  close(): void {
    if (this.over && this.client.onLost === null) return;
    this.over = true;
    this.off();
    this.client.onLost = null;
    this.client.close();
  }

  /** Still played: not closed, and its place not lost. */
  get live(): boolean {
    return !this.over;
  }

  private lose(why: Lost): void {
    if (this.over) return;
    this.over = true;
    this.onLost?.(why);
  }

  private take(m: ToClient): void {
    if (this.over) return;
    if (m.t === 'presence') [this.here, this.names] = [m.here, m.names];
    else if (m.t === 'inputs') {
      // (a batch that does not follow on: this side lost its place; it starts again from the room's inputs)
      if (!this.lock) this.early.push(m);
      else if (!this.lock.take(m)) this.lose('place');
    } else if (m.t === 'held') this.held = m.why ? { why: m.why, until: this.now() + m.left * 1000 } : null;
    else if (m.t === 'desync') this.desync = m.tick;
    else if (m.t === 'standIn') {
      this.standIn[m.seat] = m.on;
      // (the server plays this side's own seat: it was taken for gone; it comes back, and plays on from where the server is)
      if (m.on && m.seat === this.seat) this.lose('seat');
    }
    // (the server kept the match: where this side finished, its ratings, its experience; said on the end screen)
    else if (m.t === 'result') {
      const text = resultText(m, this.seat);
      if (text !== null) this.onResult?.(text);
    }
    // (a goal of this player's the match has just finished: said at once)
    else if (m.t === 'goal') this.onGoal?.(m.goal);
    else if (m.t === 'refused') console.warn(`the room refused: ${m.why}`);
  }

  /**
   * The page's match is made: it is stepped in lockstep from here on, first with every input this seat missed
   * (`stepped` after each of those ticks), and the room is told this seat is ready (its clock may count it now).
   */
  attach(match: Match, stepped: () => void = () => undefined): void {
    const l = new Lockstep(match, this.seat);
    const known = this.start.known;
    if (known > 0) l.take({ t: 'inputs', from: 0, upTo: known, changes: this.start.inputs });
    while (l.tick < known) if (l.step()) stepped();
    this.sentChecks = l.digests.length;
    this.start = { inputs: [], known: 0 };
    this.lock = l;
    for (const b of this.early.splice(0)) if (!l.take(b)) return this.lose('place');
    if (!this.over) this.client.send({ t: 'ready' });
  }

  /** The turn is another seat's (true also before the match is made). */
  get watching(): boolean {
    return !this.lock?.own;
  }

  /** Step one tick, with `input` if it is this seat's own. False: another's, and its input has not come. */
  step(input: Readonly<MatchInput>): boolean {
    const l = this.lock;
    return l !== null && l.step(l.own ? input : NO_INPUT);
  }

  /** Well behind the seat that plays: the page catches up, a little faster than the clock. */
  get behind(): boolean {
    const l = this.lock;
    return l !== null && !l.own && l.knownUpTo - l.tick > BEHIND;
  }

  /** After the frame's ticks: this seat's inputs and its checkpoints go out. */
  flush(): void {
    const l = this.lock;
    if (!l || this.over) return;
    const b = l.batch();
    if (b) this.client.send(b);
    for (; this.sentChecks < l.digests.length; this.sentChecks++) this.client.send({ t: 'check', tick: (this.sentChecks + 1) * EVERY, digest: l.digests[this.sentChecks] });
  }

  /** Tell the others why the match stands still on this seat's turn (when that changes, and every second of it). */
  hold(why: HoldWhy | null, left: number): void {
    if (this.over) return;
    const now = this.now();
    if (why === this.told.why && (why === null || now - this.told.at < 1000)) return;
    this.told.why = why;
    this.told.at = now;
    this.client.send({ t: 'hold', why, left: Math.round(left * 10) / 10 });
  }

  /**
   * The line over the match: the room, who plays, whose turn, who it waits for and why. `pause`: this side's pause box
   * is open, with so many seconds of its reserve left (null: it is not); `tuning`: the hash of the settings this page
   * plays by.
   */
  status(pause: number | null, tuning: string): { text: string; warn: boolean } {
    const l = this.lock;
    if (!l) return { text: `Room ${this.code}`, warn: false };
    // (the other player whose turn it is; or, on its own turn, any other)
    const other = l.own ? (this.seat === 0 ? 1 : 0) : l.source;
    const them = this.names[other] || `the ${SIDES[other]?.name ?? 'other'} player`;
    const hold = this.held && !l.own ? `${them} ${this.held.why === 'reading' ? 'is reading' : 'paused'} · ${Math.max(0, Math.ceil((this.held.until - this.now()) / 1000))} s left` : '';
    const mine = l.own && pause !== null ? (pause > 0 ? ` · paused: ${Math.ceil(pause)} s left` : ' · no pause left: your turn goes on') : '';
    const turn = l.own ? `your turn${mine}` : this.standIn[other] ? `${them} is away: the computer plays for them` : !this.here[other] ? `${them} is away` : hold || (!l.ready ? `waiting for ${them}…` : `${them}'s turn`);
    const off = this.desync >= 0 ? ` · out of step since tick ${this.desync}` : tuning !== this.setup.tuning.hash ? ' · another version of the game' : '';
    return { text: `Room ${this.code} · ${this.setup.teams.map((_, i) => this.names[i] || SIDES[i].name).join(' vs ')} · ${turn}${off}`, warn: off !== '' || !this.here[other] };
  }
}

/** What the server's result says to `seat`, for the end screen (null: it has nothing for that seat). */
export function resultText(m: Result, seat: number): string | null {
  const p = m.players.find((q) => q.seat === seat);
  if (!p) return null;
  const r = p.ratings.all;
  const sign = (n: number): string => (n >= 0 ? `+${n}` : String(n));
  let text = `${p.place === 1 ? 'Won' : `Place ${p.place} of ${m.players.length}`}${m.ranked && r ? ` · rating ${r.before} → ${r.after} (${sign(r.after - r.before)})` : m.ranked ? '' : ' · not ranked'}${p.xp > 0 ? ` · +${p.xp} xp on your account` : ''}`;
  // (and the goals it moved: the ones done first, with what they gave)
  const goals = [...(m.goals ?? [])].sort((a, b) => Number(b.done) - Number(a.done));
  if (goals.length > 0) text += `\nGoals: ${goals.map((q) => (q.done ? `✓ ${q.text}${q.reward ? ` (${q.reward.text})` : ''}` : `${q.text} ${q.value}/${q.need}`)).join(' · ')}`;
  return text;
}
