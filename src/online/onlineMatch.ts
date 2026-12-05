import { capLine } from './finding';
import { NO_INPUT, type Match, type MatchInput } from '../game/match';
import { SIDES } from '../game/sides';
import { Lockstep } from '../net/lockstep';
import type { GoalMoved, HoldWhy, Inputs } from '../net/protocol';
import type { Result2, RoomState, ToClient2, ToServer2Of } from '../net/protocol2';
import { EVERY, type InputChange, type MatchSetup } from '../sim/record';

/**
 * A match played online, as one seat of a room has it: the glue between the online side's connection and the page's
 * match. What comes in (the others' inputs, who holds the match, the seats the server plays, the goals), what goes out
 * (this seat's inputs, its checkpoints, its holds, "my match is made"), and the words for how it stands. It knows no
 * screen and no clock but the one it is given: the page steps it, draws it and decides what a lost place means. The
 * connection is the session's, not its own: it listens while it lives, and never closes it.
 */

/** What a match says to its room. */
export type MatchSays = ToServer2Of<'inputs'> | ToServer2Of<'check'> | ToServer2Of<'hold'> | ToServer2Of<'loaded'>;

/** The connection a match is played over (the online session is one; a test hands in its own). */
export interface RoomWire {
  on(l: (m: ToClient2) => void): () => void;
  send(m: MatchSays): void;
}

/** Why this seat cannot go on as it is, and must take the match again from the room's own inputs. */
export type Lost =
  /** A batch that does not follow on from what came before. */
  | 'place'
  /** The server plays this seat itself: it took it for gone. */
  | 'seat';

/** The server's word on a match that ended. */
export type Result = Result2;

/** How far behind the others' inputs a seat that watches may be before it plays faster than the clock (ticks). */
const BEHIND = 10;
/** The other's inputs missing for this long: the line says the match waits for them. */
const STALL_MS = 1500;

/**
 * Who plays each team of a room's match, and whether they are there: the room's seats that are not closed, in order,
 * are the match's teams (the computer's: "Computer", always there). `was`: the names as they were last known (a player
 * who left keeps the name the match began with).
 */
export function seen(state: RoomState, was: readonly string[] = []): { names: string[]; here: boolean[] } {
  const names: string[] = [];
  const here: boolean[] = [];
  for (const s of state.slots) {
    if (s.state === 'closed') continue;
    const m = s.state === 'player' ? state.members.find((q) => q.id === s.member) : undefined;
    const k = names.length;
    names.push(m ? m.name : s.state === 'computer' ? 'Computer' : (was[k] ?? ''));
    here.push(m ? m.here : s.state === 'computer');
  }
  return { names, here };
}

/** The team a member plays in the room's match (-1: none): its seat's place among those that are not closed. */
export function teamOf(state: RoomState, member: number): number {
  let k = 0;
  for (const s of state.slots) {
    if (s.state === 'closed') continue;
    if (s.state === 'player' && s.member === member) return k;
    k++;
  }
  return -1;
}

export class OnlineMatch {
  /** The match in lockstep (null until the page has made its match: `attach`). */
  lock: Lockstep | null = null;
  here: readonly boolean[];
  names: readonly string[];
  /** The tick the server said this seat's match went another way at (-1: it did not). */
  desync = -1;
  /** Another seat holds the match on its turn: why, and until when (ms, this clock); null: none does. */
  held: { why: HoldWhy; until: number } | null = null;
  /** The seats the server plays (their players gone, or holding too long). */
  readonly standIn: boolean[];
  /** A ranked match waits for a seat's player, gone or silent: for how many seconds at most, as it was told (null: it does not). */
  readonly waiting: (number | null)[];
  /** The server ended the match by a leave (D64): the game is not over, and nothing more of it is stepped or sent. */
  left = false;
  /** This seat lost its place or its seat (told once; nothing more is taken after it). */
  onLost: ((why: Lost) => void) | null = null;
  /** A goal of this player's the match has just finished. */
  onGoal: ((goal: GoalMoved) => void) | null = null;
  /** Every input so far, when the match was told (one coming back plays them first). */
  private start: { inputs: readonly InputChange[]; known: number };
  /** The others' batches that came before this side's match was made (they wait for it). */
  private readonly early: Inputs[] = [];
  private sentChecks = 0;
  /** The match is over and this seat's last ticks have gone: nothing more of it is sent. */
  private ended = false;
  /** What this side last told the others of its hold. */
  private readonly told = { why: null as HoldWhy | null, at: 0 };
  /** Closed, or lost: nothing more comes in or goes out. */
  private over = false;
  private off: (() => void) | null;

  constructor(
    readonly code: string,
    /** This client's seat (its team). */
    readonly seat: number,
    readonly client: RoomWire,
    /** The match, as every seat plays it. */
    readonly setup: MatchSetup,
    start: { inputs: readonly InputChange[]; known: number },
    who: { here: readonly boolean[]; names: readonly string[] } = { here: [], names: [] },
    /** This side's clock (ms). */
    private readonly now: () => number = () => performance.now(),
    /** The server's clock, as this side knows it (ms). */
    private readonly serverNow: () => number = () => Date.now(),
  ) {
    this.start = start;
    this.here = who.here;
    this.names = who.names;
    this.standIn = setup.teams.map(() => false);
    this.waiting = setup.teams.map(() => null);
    this.off = client.on((m) => this.take(m));
  }

  /** The match is put away: nothing more is heard or said (the connection stays: it is the session's). */
  close(): void {
    this.over = true;
    this.off?.();
    this.off = null;
  }

  /** Still played: not closed, and its place not lost. */
  get live(): boolean {
    return !this.over;
  }

  /** Who plays each team, and whether they are there, as the room says now. */
  seen(who: { here: readonly boolean[]; names: readonly string[] }): void {
    this.here = who.here;
    this.names = who.names;
  }

  private lose(why: Lost): void {
    if (this.over) return;
    this.over = true;
    this.onLost?.(why);
  }

  private take(m: ToClient2): void {
    if (this.over) return;
    if (m.t === 'inputs') {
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
    // (a ranked match waits for a player, or no longer: how long at most, to the nearest five seconds above)
    else if (m.t === 'waiting') {
      if (m.seat >= 0 && m.seat < this.waiting.length) this.waiting[m.seat] = m.until === null ? null : Math.max(5, Math.ceil((m.until - this.serverNow()) / 5000) * 5);
    } else if (m.t === 'result') {
      // (ended by a leave: the server's word is the end, whatever the game on this side says)
      if (m.ended === 'left') {
        this.left = true;
        this.ended = true;
        this.waiting.fill(null);
      }
    }
    // (a goal of this player's the match has just finished: said at once)
    else if (m.t === 'goal') this.onGoal?.(m.goal);
    else if (m.t === 'refused') console.warn(`the room refused: ${m.why}`);
  }

  /**
   * The page's match is made: it is stepped in lockstep from here on, first with every input this seat missed
   * (`stepped` after each of those ticks), and the room is told this seat's match is made (its clock may count it now).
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
    if (!this.over) this.client.send({ t: 'loaded' });
  }

  /** The turn is another seat's (true also before the match is made). */
  get watching(): boolean {
    return !this.lock?.own;
  }

  /** Step one tick, with `input` if it is this seat's own. False: another's, and its input has not come. */
  step(input: Readonly<MatchInput>): boolean {
    const l = this.lock;
    return l !== null && !this.left && l.step(l.own ? input : NO_INPUT);
  }

  /** Well behind the seat that plays: the page catches up, a little faster than the clock. */
  get behind(): boolean {
    const l = this.lock;
    return l !== null && !l.own && l.knownUpTo - l.tick > BEHIND;
  }

  /** After the frame's ticks: this seat's inputs and its checkpoints go out. */
  flush(): void {
    const l = this.lock;
    if (!l || this.over || this.ended) return;
    // (the match is over: what is left of this seat's ticks goes at once, and nothing after it; the room has its end)
    const done = l.match.phase === 'over';
    const b = l.batch(done);
    if (b) this.client.send(b);
    if (done) this.ended = true;
    for (; this.sentChecks < l.digests.length; this.sentChecks++) this.client.send({ t: 'check', tick: (this.sentChecks + 1) * EVERY, digest: l.digests[this.sentChecks] });
  }

  /** Tell the others why the match stands still on this seat's turn (when that changes, and every second of it). */
  hold(why: HoldWhy | null, left: number): void {
    if (this.over || this.ended) return;
    const now = this.now();
    if (why === this.told.why && (why === null || now - this.told.at < 1000)) return;
    this.told.why = why;
    this.told.at = now;
    this.client.send({ t: 'hold', why, left: Math.round(left * 10) / 10 });
  }

  /**
   * The line over the match, for two to four seats: the room, who plays, whose turn, who it waits for and why.
   * `pause`: this side's pause box is open, with so many seconds of its reserve left (null: it is not); `tuning`: the
   * hash of the settings this page plays by.
   */
  /**
   * Whether the other's inputs have been missing for a while. Between two of their batches this page has always played
   * all it was sent, for a moment: said at once, the line flickered between "waiting for" and "'s turn" all turn long.
   */
  private stalledAt: number | null = null;
  private stalled(missing: boolean): boolean {
    if (!missing) this.stalledAt = null;
    else this.stalledAt ??= this.now();
    return this.stalledAt !== null && this.now() - this.stalledAt >= STALL_MS;
  }

  status(pause: number | null, tuning: string): { text: string; warn: boolean } {
    const l = this.lock;
    if (!l) return { text: `Room ${this.code}`, warn: false };
    // (the seat whose turn it is, when it is another's)
    const other = l.source;
    const them = this.names[other] || `the ${SIDES[other]?.name ?? 'other'} player`;
    const hold = this.held && !l.own ? `${them} ${this.held.why === 'reading' ? 'is reading' : 'paused'} · ${Math.max(0, Math.ceil((this.held.until - this.now()) / 1000))} s left` : '';
    const mine = l.own && pause !== null ? (pause > 0 ? ` · paused: ${Math.ceil(pause)} s left` : ' · no pause left: your turn goes on') : '';
    const away = !l.own && this.here[other] === false;
    const turn = l.own ? `your turn${mine}` : this.standIn[other] ? (this.names[other] === 'Computer' ? "the computer's turn" : `${them} is away: the computer plays for them`) : away ? `${them} is away` : hold || (this.stalled(!l.ready) ? `waiting for ${them}…` : `${them}'s turn`);
    const off = this.desync >= 0 ? ` · out of step since tick ${this.desync}` : tuning !== this.setup.tuning.hash ? ' · another version of the game' : '';
    const teams = this.setup.teams.map((_, i) => this.names[i] || SIDES[i].name).join(' vs ');
    // (a ranked match waits for someone, D64: that is the line)
    const waited = this.waiting.findIndex((w) => w !== null);
    if (waited >= 0) {
      const who = this.names[waited] || `the ${SIDES[waited]?.name ?? 'other'} player`;
      const s = this.waiting[waited];
      const line = waited === this.seat ? `the match waits for you, up to ${s} s: play, or it ends as your leave` : this.here[waited] === false ? `${who} lost the connection: the match waits for them, up to ${s} s` : `${who} is not playing: the match waits for them, up to ${s} s`;
      return { text: `Room ${this.code} · ${teams} · ${line}${off}`, warn: true };
    }
    return { text: `Room ${this.code} · ${teams} · ${turn}${off}`, warn: off !== '' || away };
  }
}

/** Why a ranked match was not rated for a player, in words. */
const UNRATED: Readonly<Record<string, string>> = {
  'daily-cap': "not rated: today's rated games against this player are played",
  'early-leave': 'your rating stays: the match was left too early to count',
  'no-result': 'no result: not rated',
};

/** What the server's result says to `seat`, for the end screen (null: it has nothing for that seat). */
export function resultText(m: Pick<Result, 'players' | 'ranked' | 'goals'> & { readonly ended?: Result['ended']; readonly computer?: Result['computer'] }, seat: number, names: readonly string[] = []): string | null {
  const p = m.players.find((q) => q.seat === seat);
  if (!p) return null;
  const r = p.ratings.all;
  const sign = (n: number): string => (n >= 0 ? `+${n}` : String(n));
  // (how it ended: by the game, or by a leave, D64; one's own leave, the other's, a game out of step twice, D36)
  const quit = m.players.find((q) => q.left !== undefined && q.seat !== seat);
  const head =
    p.left === 'desync'
      ? 'Your game went out of step twice. The match was ended as a loss for you. If you did not change the game, please report this: it is a fault of ours.'
      : p.left === 'leave'
        ? 'You left the match: it is a loss'
        : p.left === 'gone'
          ? 'You were away too long: the match ended as a loss'
          : m.ended === 'left' && quit && p.place === 1
            ? `${names[quit.seat] || 'The other player'} left the match: you win`
            : p.place === 1
              ? 'Won'
              : `Place ${p.place} of ${m.players.length}`;
  const why = p.why ? (UNRATED[p.why] ?? 'not rated') : 'not rated';
  const rating = !m.ranked ? ' · not ranked' : p.rated === false && r ? ` · rating ${r.after} · ${why}` : r ? ` · rating ${r.before} → ${r.after} (${sign(r.after - r.before)})` : p.rated === false && p.why ? ` · ${why}` : '';
  let text = `${head}${rating}${p.xp > 0 ? ` · +${p.xp} xp on your account` : ''}`;
  // (against the computer alone: how much of the day's experience of that kind is had, O7)
  if (m.computer) text += `\n${capLine(m.computer)}${m.computer.today >= m.computer.cap ? ': no more today (goals still count)' : ''}`;
  // (a guest is told the truth: what the match is worth, and how it becomes theirs, D65)
  if (p.would && p.would.xp > 0) text += `\nThis match is worth ${p.would.xp} experience. Create an account, or sign in, and it is yours, with any goals it moves.`;
  // (and the goals it moved: the ones done first, with what they gave)
  const goals = [...(m.goals ?? [])].sort((a, b) => Number(b.done) - Number(a.done));
  if (goals.length > 0) text += `\nGoals: ${goals.map((q) => (q.done ? `✓ ${q.text}${q.reward ? ` (${q.reward.text})` : ''}` : `${q.text} ${q.value}/${q.need}`)).join(' · ')}`;
  return text;
}
