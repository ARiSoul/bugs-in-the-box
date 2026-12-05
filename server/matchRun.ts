import { Brain, SKILLS } from '../src/game/brain';
import { RULE, TUNING } from '../src/game/tuning';
import { TICK_RATE } from '../src/game/bug';
import { Lockstep } from '../src/net/lockstep';
import type { InputChange } from '../src/sim/record';
import type { MatchEvent } from '../src/game/match';
import type { Rated, Results, SeatEnd } from './results';
import type { Ahead } from './goals';
import { WEAPONS } from '../src/game/weapons';
import type { Inputs, ToClient, ToServer } from '../src/net/protocol';
import { EVERY, type MatchSetup } from '../src/sim/record';
import { setUp } from '../src/sim/replay';
import type { User } from './store';
import type { Growth } from '../src/game/progress';

/** One end of a connection, as a match sees it. */
export interface Peer {
  send(m: ToClient): void;
}

/** A seat of a match: who has it, and whether they are there. */
export interface Seat {
  readonly token: string;
  name: string;
  peer: Peer | null;
  growths?: Readonly<Record<string, Growth>>;
  /** The names its player gives its bugs, by species. */
  names?: Readonly<Record<string, readonly string[]>>;
  /** Its player's account (none: a guest). */
  user: User | null;
  /** The computer plays it, from the start (its skill's id); a solo room's. */
  computer?: string;
  /** When its connection last sat (ms, the room's clock): since then its page loads. */
  sat: number;
  /** It said its match is made, before the room's match began (a match that is on keeps this itself). */
  made: boolean;
}

/**
 * The server keeps the clock: the seat whose turn it is must give its ticks. Gone (its connection closed) for
 * `GONE_MS`, or connected but silent for `STALL_MS` beyond what it may hold the match for (reading, paused: the
 * match's own limits, kept here too), the computer plays its turns (`standIn`) till it comes back.
 */
export const GONE_MS = 10_000;
export const STALL_MS = 12_000;
/** A seat whose map is still loading is not counted silent, for this long at most from when it sat or the match began. */
export const LOAD_MS = 90_000;
/** The server plays at most this many ticks at a go, and sends them in batches of this many. */
const SERVE_MOST = 30;
/** One that holds too long is told so once. */
const HOLD_SPENT = 'no time left to hold the match';

/**
 * A match the computer never stands in for a player in (a ranked room's, D64): it waits for a player who is gone or
 * silent, `onceMs` at a time and `matchMs` in all for each player, and ends as that player's leave when the wait runs
 * out. A leave before `minTurns` turns leaves the stayer's rating as it was (D38).
 */
export interface WaitRules {
  readonly onceMs: number;
  readonly matchMs: number;
  readonly minTurns: number;
}

/** Why a seat's player is out of a match that ended by it: it said so, it was gone or silent too long, its game went out of step twice. */
export type QuitWhy = 'leave' | 'gone' | 'desync';

/** How a match ended, as its room reads it once it is over. */
export interface Outcome {
  /** `left`: ended by a leave, not by the game (D64). */
  readonly ended: 'over' | 'left';
  /** Each seat as it ended (what goals and experience read). */
  readonly seats: readonly SeatEnd[];
  /** Whether each seat's match was rated, and why not. */
  readonly rated: readonly Rated[];
  /** The seats whose players are out of it, and why. */
  readonly quit: ReadonlyMap<number, QuitWhy>;
  /** Left before the turns a leave must come after for the stayer to gain (D38). */
  readonly early: boolean;
}

/** What a match sees of the room it is played in: who sits where (and is there), and what the room is. */
export interface RunRoom {
  readonly code: string;
  readonly ranked: boolean;
  readonly seats: readonly (Seat | null)[];
  /** The time now (ms), as the room has it. */
  clock: () => number;
  /** No stand-in for a player: the match waits, then ends as a leave (absent: the computer stands in). */
  readonly wait?: WaitRules;
}

/**
 * One match in a room, simulated here too: everything that is the match's and not the room's (a room makes a new one
 * for each match it plays). The server takes each batch of inputs only from the seat whose turn those ticks are, steps
 * its own match with it, and passes it on; it compares the clients' checkpoints with its own, and tells every seat when
 * one went another way; it has the computer play a seat that is gone or silent, counts what the goals ask for and tells
 * each seat the goals it reaches, and at the end has the match kept and every seat told where it finished.
 */
export class MatchRun {
  readonly lock: Lockstep;
  /** Checkpoints a client sent before the server got there: by tick, by seat. */
  private readonly early = new Map<number, Map<number, string>>();
  /** The first desync seen (as a tick), -1: none. */
  desync = -1;
  /** Seats the server plays itself, with the computer that does; when it last played (ms). */
  private readonly stand = new Map<number, Brain>();
  private servedAt = 0;
  /** When the seat whose turn it is last gave a tick (or its turn began, or a hold it may keep went on) (ms); whose turn that is. */
  private lastTick: number;
  private turnOf = -1;
  /** What a seat holds the match for now, since when (ms); what it has left to hold for (s): this turn's reading, the match's reading, its pause. */
  private hold: { seat: number; why: 'reading' | 'paused'; since: number } | null = null;
  private readTurn = 0;
  private readonly readTurnAll: number;
  private readonly readMatch: number[];
  private readonly pauseLeft: number[];
  private told = new Set<number>();
  /** What each team did that the match's tally does not keep: shots, its best blow; the tick its last bug went (-1: not yet). */
  private readonly shots: number[];
  private readonly best: number[];
  private readonly outAt: number[];
  /** And what the goals count (by team): balloons tied on enemies, sneezes it caused, its decoys opened by an enemy, special attacks, builds, enemies thrown off the map. */
  private readonly counts: Record<string, number>[];
  /** Who puffed pollen on each bug (its sneezes are that team's), and whose each decoy is. */
  private readonly pollenBy = new Map<number, number>();
  private readonly decoyOf = new Map<number, number>();
  /** The team whose turn the last tick was (a blow in a tick is its). */
  private lastActive = 0;
  /** Each seat's open goals as the match started (an account's), and the ones it was told the match finished. */
  private readonly ahead: (Ahead[] | null)[];
  private readonly goalsTold = new Map<number, Set<string>>();
  /** When it began (ms). */
  readonly startedAt: number;
  private ended = false;
  /** Seats whose players are out of the match for good, in a match that ends by it (`wait`), and why. */
  private readonly quit = new Map<number, QuitWhy>();
  /** A match with `wait`: what each seat may still be waited for (ms), and who is waited for now (since when, until when, why). */
  private readonly waitLeft: number[];
  private readonly waits = new Map<number, { since: number; until: number; why: 'gone' | 'silent' }>();
  /** How it ended (null: it has not). */
  outcome: Outcome | null = null;
  /** Called when a seat begins to be waited for (`until`: ms, the room's clock), and when it is back (null). */
  onWait: ((seat: number, until: number | null) => void) | null = null;
  /** Seats whose match is made (they said so), and since when each has been loading. */
  private readonly ready = new Set<number>();
  private readonly loading = new Map<number, number>();
  /** What the server has played for a seat, and not sent yet. */
  private served: { from: number; changes: InputChange[] } | null = null;
  /** Called once, when the match is over (and kept, where matches are kept): the room goes on from there. */
  onEnd: (() => void) | null = null;
  /** Called when a seat's checkpoint differs from the server's (after every seat was told). */
  onDesync: ((seat: number, tick: number) => void) | null = null;

  /**
   * The match of `setup`, made here (it throws what `setUp` throws: a setup that makes no match). The computer's own
   * seats are played by the server from the start; each player's seat has been loading since it sat (`Seat.sat`), and
   * its match is made already if it said so (`Seat.made`).
   */
  constructor(
    private readonly room: RunRoom,
    /** The match as it is played: each team with its growth and its bugs' names. */
    readonly setup: MatchSetup,
    /** Where the match goes when it ends (none: nowhere, as in tests of the room alone). */
    private readonly results: Results | null = null,
  ) {
    this.shots = setup.teams.map(() => 0);
    this.waitLeft = setup.teams.map(() => room.wait?.matchMs ?? 0);
    this.best = setup.teams.map(() => 0);
    this.outAt = setup.teams.map(() => -1);
    this.counts = setup.teams.map(() => ({ balloons: 0, sneezes: 0, gotchas: 0, specials: 0, builds: 0, offMap: 0 }));
    const t = TUNING.make(setup.tuning.changed, setup.tuning.version);
    this.readMatch = setup.teams.map(() => t.get(RULE.readMatch));
    this.pauseLeft = setup.teams.map(() => t.get(RULE.pauseMatch));
    this.readTurnAll = t.get(RULE.readTurn);
    this.lock = new Lockstep(setUp(setup).match, -1);
    this.lock.onStep = (events) => this.watch(events);
    room.seats.forEach((q, i) => {
      if (!q) return;
      if (q.computer) this.stand.set(i, new Brain(SKILLS.find((k) => k.id === q.computer) ?? SKILLS[1], 7919 + i));
      if (q.computer || q.made) this.ready.add(i);
      if (!q.computer) this.loading.set(i, q.sat);
    });
    this.startedAt = room.clock();
    this.lastTick = this.startedAt;
    const goals = results?.goals;
    this.ahead = room.seats.map((q) => (goals && q?.user ? goals.ahead(q.user.id, this.startedAt) : null));
  }

  /** Whether the server plays `seat` now. */
  standsIn(seat: number): boolean {
    return this.stand.has(seat);
  }

  /** Whether the match is over (and kept, where matches are kept). */
  get over(): boolean {
    return this.ended;
  }

  /** What tells a seat the match, with every input so far: as it starts, and to one that comes back. */
  startMessage(): ToClient {
    const l = this.lock;
    return { t: 'start', setup: this.setup, inputs: [...l.history], known: l.tick };
  }

  /**
   * A seat's connection sat (again) while the match is on: it loads its match again (not counted silent till it is
   * made, or too long); what the server played for it is sent first, and it plays on from there.
   */
  back(seat: number): void {
    this.ready.delete(seat);
    this.loading.set(seat, this.room.clock());
    // (checkpoints its page sent for ticks the server never got from it, its last ticks not sent: the page it had went
    // its own way there; it plays those ticks anew from where the server is, and they would be told as a desync)
    for (const by of this.early.values()) by.delete(seat);
    if (this.stand.has(seat)) {
      this.flush();
      this.stand.delete(seat);
      this.all({ t: 'standIn', seat, on: false });
      this.lastTick = this.room.clock();
    }
  }

  /**
   * A seat's player left the match for good (it said so, or the room took it out): the computer plays its turns from
   * now on, not only once its turn comes and it is found gone. The room has taken its connection from the seat.
   */
  leave(seat: number, why: QuitWhy = 'leave'): void {
    if (this.ended || this.stand.has(seat) || !this.room.seats[seat]) return;
    // (no stand-in: the match ends at once, the stayer wins, D64)
    if (this.room.wait) return this.forfeit([seat], why);
    this.flush();
    this.stand.set(seat, new Brain(SKILLS[1], 7919 + seat));
    if (this.hold?.seat === seat) this.hold = null;
    if (this.lock.source === seat) this.servedAt = this.room.clock();
    this.all({ t: 'standIn', seat, on: true });
  }

  /** What a seat sent that is the match's: inputs, a checkpoint, a hold, its match made. */
  hear(seat: number, m: ToServer): void {
    // (ended by a leave: the game itself is not over, and nothing more of it is taken)
    if (this.outcome?.ended === 'left') return;
    const peer = this.room.seats[seat]?.peer;
    if (m.t === 'inputs') this.inputs(seat, m);
    else if (m.t === 'check') this.check(seat, m.tick, m.digest);
    // (what holds the match, for the other to see: only the seat whose turn it is may hold it)
    else if (m.t === 'hold') {
      if (m.why !== null && this.lock.source !== seat) return peer?.send({ t: 'refused', why: 'not this seat\'s turn to hold' });
      this.spend(this.room.clock());
      this.hold = m.why === null ? null : { seat, why: m.why, since: this.room.clock() };
      this.others(seat, { t: 'held', seat, why: m.why, left: m.left });
    } else if (m.t === 'ready') {
      this.ready.add(seat);
      if (this.lock.source === seat) this.lastTick = this.room.clock();
    }
  }

  /** Whether a seat's player left and did not come back (the computer plays it; not a computer's own seat). */
  private left(seat: number): boolean {
    return this.quit.has(seat) || (this.stand.has(seat) && !this.room.seats[seat]?.computer && !this.room.seats[seat]?.peer);
  }

  /** Who a seat is waited for till (ms; null: it is not waited for). */
  waitingFor(seat: number): number | null {
    return this.waits.get(seat)?.until ?? null;
  }

  /**
   * The match ends here, by the leave of `seats`' players (D64): they lose, whoever stayed wins; every player out of
   * it, it has no result. The game itself is not over: the kept record ends as left.
   */
  private forfeit(seats: readonly number[], why: QuitWhy): void {
    if (this.ended) return;
    this.flush();
    for (const s of seats) this.quit.set(s, why);
    this.waits.clear();
    this.hold = null;
    this.ended = true;
    this.finish();
    this.onEnd?.();
  }

  /** After every tick: who shot, the best blow of the side whose turn it was, which side is out; the end. */
  private watch(events: readonly MatchEvent[]): void {
    const l = this.lock;
    const m = l.match;
    const by = this.lastActive;
    const c = this.counts;
    const enemy = (unit: number): boolean => m.units[unit] !== undefined && m.units[unit].team !== by;
    for (const e of events) {
      if (e.type === 'fire') {
        const t = m.units[e.unit].team;
        this.shots[t]++;
        if ((WEAPONS.find((w) => w.id === e.weapon)?.sceneTicks ?? 0) > 0) c[t].specials++;
      } else if (e.type === 'damage' && enemy(e.unit)) this.best[by] = Math.max(this.best[by], e.amount);
      else if (e.type === 'balloon' && e.on && e.unit >= 0 && enemy(e.unit)) c[by].balloons++;
      else if (e.type === 'pollen') for (const u of e.units) this.pollenBy.set(u, by);
      else if (e.type === 'sneeze') {
        const t = this.pollenBy.get(e.unit);
        if (t !== undefined && t !== m.units[e.unit].team) c[t].sneezes++;
      } else if (e.type === 'decoyPut') this.decoyOf.set(e.id, m.units[e.unit].team);
      else if (e.type === 'open' && e.kind === 'decoy') {
        const t = this.decoyOf.get(e.id);
        if (t !== undefined && t !== m.units[e.unit].team) c[t].gotchas++;
      } else if (e.type === 'built') c[m.units[e.unit].team].builds++;
      // (an enemy gone off the map in this side's turn: below the world)
      else if (e.type === 'death' && enemy(e.unit) && m.units[e.unit].bug.y < 0) c[by].offMap++;
    }
    for (let t = 0; t < this.outAt.length; t++) if (this.outAt[t] < 0 && m.teamAlive(t) === 0) this.outAt[t] = l.tick;
    this.lastActive = m.activeUnit.team;
    if (events.length > 0) this.tellGoals();
    if (m.phase === 'over' && !this.ended) {
      this.ended = true;
      this.finish();
      this.onEnd?.();
    }
  }

  /** A seat's part of the match so far, as it is kept and as goals read it. */
  private statsOf(i: number): Record<string, number> {
    const m = this.lock.match;
    return { damage: m.tally[i].damage, kills: m.tally[i].kills, blocked: m.tally[i].blocked, boxes: m.tally[i].boxes, shots: this.shots[i], best: this.best[i], ...this.counts[i] };
  }

  /** Each seat told, once, of a goal of theirs the match has just finished (none for a seat whose player is not there). */
  private tellGoals(): void {
    const goals = this.results?.goals;
    if (!goals) return;
    this.ahead.forEach((ahead, i) => {
      const peer = this.room.seats[i]?.peer;
      if (!ahead || ahead.length === 0 || !peer) return;
      const played = { species: this.setup.teams[i].species, scenario: this.setup.scenario, ranked: this.room.ranked, won: false, stats: this.statsOf(i) };
      let told = this.goalsTold.get(i);
      for (const q of goals.reached(ahead, played)) {
        if (told?.has(q.id)) continue;
        if (!told) this.goalsTold.set(i, (told = new Set()));
        told.add(q.id);
        peer.send({ t: 'goal', goal: q });
      }
    });
  }

  /**
   * Where each side finished: the winner first, then the later out the better (out on the same tick: level); one whose
   * player left and did not come back (the computer playing it at the end), last.
   */
  places(): number[] {
    const m = this.lock.match;
    const key = this.outAt.map((at, t) => (this.left(t) ? -2 : t === m.winner || at < 0 ? Number.MAX_SAFE_INTEGER : at));
    return key.map((k) => 1 + key.filter((q) => q > k).length);
  }

  /** The match ended: kept (rated, a ranked one), and every seat told where it finished. */
  private finish(): void {
    const r = this.results;
    const l = this.lock;
    const seats = this.room.seats;
    const byLeave = this.quit.size > 0;
    // (every player out of it: no result, nobody won; a leave before its turns: the stayer's rating stays, D38)
    const nobody = byLeave && seats.every((q, i) => !q || q.computer || this.quit.has(i));
    const early = byLeave && l.match.turnNumber < (this.room.wait?.minTurns ?? 0);
    const places = nobody ? this.setup.teams.map(() => this.setup.teams.length) : this.places();
    const ends = this.setup.teams.map((t, i): SeatEnd => ({
      seat: i,
      user: seats[i]?.user ?? null,
      name: seats[i]?.name ?? t.name,
      species: t.species,
      place: places[i],
      left: this.left(i),
      boons: (this.setup.teams[i].growth?.boons?.length ?? 0) > 0,
      stats: this.statsOf(i),
      ...(early && !this.quit.has(i) ? { still: true } : {}),
      ...(seats[i]?.computer ? { computer: seats[i]?.computer } : {}),
    }));
    this.outcome = { ended: byLeave ? 'left' : 'over', seats: ends, rated: ends.map(() => ({ on: false })), quit: this.quit, early };
    if (!r) return;
    const { id, players, xp, goals, rated } = r.finish({
      code: this.room.code,
      ranked: this.room.ranked,
      started: this.startedAt,
      ended: this.room.clock(),
      scenario: this.setup.scenario,
      setup: this.setup,
      inputs: l.history,
      seats: ends,
      ...(nobody ? { unrated: 'no-result' } : {}),
    });
    this.outcome = { ...this.outcome, rated };
    const said = { t: 'result' as const, id, ranked: this.room.ranked, players: players.map((p, i) => ({ seat: p.seat, place: p.place, xp: xp[i], ratings: p.ratings })) };
    // (each seat its own goals that moved)
    seats.forEach((s, i) => s?.peer?.send({ ...said, goals: goals[i] ?? [] }));
  }

  private inputs(seat: number, b: Inputs): void {
    const l = this.lock;
    const peer = this.room.seats[seat]?.peer;
    // (one the server plays: its own batches are not taken, it has to come back first)
    if (this.stand.has(seat)) return peer?.send({ t: 'refused', why: 'the computer plays this seat: come back first' });
    const { taken, why } = l.feed(seat, b);
    if (why) peer?.send({ t: 'refused', why });
    if (taken) {
      this.others(seat, taken);
      this.lastTick = this.room.clock();
    }
    // (checkpoints that came before the server got there)
    for (const [tick, by] of this.early)
      if (tick <= l.tick) {
        this.early.delete(tick);
        for (const [s, d] of by) this.check(s, tick, d);
      }
  }

  private check(seat: number, tick: number, digest: string): void {
    // (a seat the server plays: its page went its own way before it knew, and will come back from where the server is)
    if (this.stand.has(seat)) return;
    const l = this.lock;
    if (tick % EVERY !== 0 || tick === 0) return;
    const ours = l.digests[tick / EVERY - 1];
    if (ours === undefined) {
      const by = this.early.get(tick) ?? new Map<number, string>();
      by.set(seat, digest);
      this.early.set(tick, by);
      return;
    }
    if (ours === digest) return;
    if (this.desync < 0) this.desync = tick;
    this.all({ t: 'desync', tick, seat });
    this.onDesync?.(seat, tick);
  }

  /**
   * The clock, every so often: a new turn starts its own count; the seat whose turn it is, gone or silent for too long
   * (beyond what it may hold the match for), is played by the computer, which plays on at the match's own pace.
   */
  pulse(now = this.room.clock()): void {
    const l = this.lock;
    if (l.match.phase === 'over' || this.ended) return;
    const seats = this.room.seats;
    const s = l.source;
    if (s !== this.turnOf) {
      this.turnOf = s;
      this.lastTick = now;
      this.readTurn = this.readTurnAll;
      this.servedAt = now;
      if (this.hold && this.hold.seat !== s) this.hold = null;
    }
    if (this.room.wait && !this.stand.has(s)) return this.pulseWait(now, this.room.wait);
    // (the computer's seats wait for every player's map to be made, as long as it may take)
    const loading = seats.some((q, i) => q && !q.computer && !this.ready.has(i) && now - (this.loading.get(i) ?? now) < LOAD_MS);
    if (this.stand.has(s) && seats[s]?.computer && loading) {
      this.servedAt = now;
      return;
    }
    if (this.stand.has(s)) return this.serve(now);
    // (holding the match, within what it may: the clock waits; spent, it runs)
    if (this.spend(now)) this.lastTick = now;
    // (its map still loading, not too long: the clock waits too; also before its page is back, as its maker's is while it goes to the room)
    if (!this.ready.has(s) && now - (this.loading.get(s) ?? now) < LOAD_MS) this.lastTick = now;
    const seat = seats[s];
    const quiet = now - this.lastTick;
    if (quiet > (seat?.peer ? STALL_MS : GONE_MS)) {
      this.stand.set(s, new Brain(SKILLS[1], 7919 + s));
      this.hold = null;
      this.servedAt = now;
      this.all({ t: 'standIn', seat: s, on: true });
      this.serve(now);
    }
  }

  /**
   * The clock of a match nobody stands in for (D64): a player whose connection is gone, or who is there and gives no
   * tick on its turn beyond what it may hold the match for, is waited for (`onWait`), so long at a time and so long in
   * all; back in time (there again and its match made; or giving its ticks again), the match goes on; not back, it
   * ends as that player's leave. Every player gone when a wait runs out: it ends with no result.
   */
  private pulseWait(now: number, w: WaitRules): void {
    const seats = this.room.seats;
    const s = this.lock.source;
    // (the seat whose turn it is: what it may hold the match for, and its map still loading, as in any match)
    if (this.spend(now)) this.lastTick = now;
    if (!this.ready.has(s) && now - (this.loading.get(s) ?? now) < LOAD_MS) this.lastTick = now;
    const out: number[] = [];
    for (let i = 0; i < seats.length; i++) {
      const q = seats[i];
      if (!q || q.computer) continue;
      const gone = !q.peer;
      let wait = this.waits.get(i);
      if (!wait) {
        if (!gone && !(i === s && now - this.lastTick > STALL_MS)) continue;
        wait = { since: now, until: now + Math.max(0, Math.min(w.onceMs, this.waitLeft[i])), why: gone ? 'gone' : 'silent' };
        this.waits.set(i, wait);
        if (this.hold?.seat === i) this.hold = null;
        this.onWait?.(i, wait.until);
      } else if (gone) wait.why = 'gone';
      const back = wait.why === 'gone' ? !gone && this.ready.has(i) : i !== s || this.lastTick > wait.since;
      if (back) {
        this.waitLeft[i] = Math.max(0, this.waitLeft[i] - (now - wait.since));
        this.waits.delete(i);
        if (i === s) this.lastTick = now;
        this.onWait?.(i, null);
      } else if (now >= wait.until) out.push(i);
    }
    if (out.length === 0) return;
    // (nobody there at all: no result, and no leave is anyone's, §10.8)
    const players = seats.flatMap((q, i) => (q && !q.computer ? [i] : []));
    const nobody = players.every((i) => this.waits.get(i)?.why === 'gone');
    this.forfeit(nobody ? players : out, 'gone');
  }

  /** The hold going on, counted against what its seat may hold for. True: it may still hold (the clock waits). */
  private spend(now: number): boolean {
    const h = this.hold;
    if (!h) return false;
    const dt = (now - h.since) / 1000;
    h.since = now;
    if (h.why === 'reading') {
      const left = Math.min(this.readTurn, this.readMatch[h.seat]);
      this.readTurn = Math.max(0, this.readTurn - dt);
      this.readMatch[h.seat] = Math.max(0, this.readMatch[h.seat] - dt);
      if (left > 0) return true;
    } else {
      const left = this.pauseLeft[h.seat];
      this.pauseLeft[h.seat] = Math.max(0, left - dt);
      if (left > 0) return true;
    }
    if (!this.told.has(h.seat)) {
      this.told.add(h.seat);
      this.room.seats[h.seat]?.peer?.send({ t: 'refused', why: HOLD_SPENT });
    }
    return false;
  }

  /** The server plays the seat whose turn it is, at the match's pace since it last did, a batch at a time. */
  private serve(now: number): void {
    const l = this.lock;
    const s = l.source;
    const brain = this.stand.get(s) as Brain;
    const due = Math.min(SERVE_MOST, Math.floor(((now - this.servedAt) * TICK_RATE) / 1000));
    if (due <= 0) return;
    this.servedAt += (due * 1000) / TICK_RATE;
    for (let k = 0; k < due && l.source === s && l.match.phase !== 'over'; k++) {
      const from = l.tick;
      const c = l.serve(brain.next(l.match));
      this.served ??= { from, changes: [] };
      if (c) this.served.changes.push([from, c]);
    }
    this.flush();
  }

  /** What the server played and has not sent yet, to every seat. */
  private flush(): void {
    const b = this.served;
    if (!b) return;
    this.served = null;
    this.all({ t: 'inputs', from: b.from, upTo: this.lock.tick, changes: b.changes });
  }

  /** To every seat that is there. */
  private all(m: ToClient): void {
    for (const s of this.room.seats) s?.peer?.send(m);
  }

  /** To every seat but `seat`. */
  private others(seat: number, m: ToClient): void {
    for (const [k, s] of this.room.seats.entries()) if (k !== seat) s?.peer?.send(m);
  }
}
