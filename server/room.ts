import { randomBytes, randomUUID } from 'node:crypto';
import { Brain, SKILLS } from '../src/game/brain';
import { RULE, TUNING } from '../src/game/tuning';
import { TICK_RATE } from '../src/game/bug';
import { Lockstep } from '../src/net/lockstep';
import type { InputChange } from '../src/sim/record';
import type { MatchEvent } from '../src/game/match';
import type { Results } from './results';
import type { Ahead } from './goals';
import { WEAPONS } from '../src/game/weapons';
import type { User } from './store';
import { CODE_CHARS, PROTOCOL, readToServer, type Inputs, type RoomListed, type ToClient, type ToServer } from '../src/net/protocol';
import { EVERY, type MatchSetup } from '../src/sim/record';
import { setUp } from '../src/sim/replay';
import type { Growth } from '../src/game/progress';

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

/** One end of a connection, as a room sees it. */
export interface Peer {
  send(m: ToClient): void;
}

interface Seat {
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
}

/**
 * A room: a seat for each team (two to four), a match set up by who made it, and the match itself, simulated here too. The server takes each
 * batch of inputs only from the seat whose turn those ticks are, steps its own match with it, and passes it on; it
 * compares the clients' checkpoints with its own, and tells every seat when one went another way. One that comes back (with
 * its token) gets every input so far.
 */
export class Room {
  readonly seats: (Seat | null)[];
  lock: Lockstep | null = null;
  /** Checkpoints a client sent before the server got there: by tick, by seat. */
  private readonly early = new Map<number, Map<number, string>>();
  /** The first desync seen (as a tick), -1: none. */
  desync = -1;
  /** The room's clock (ms): the time now, as the server has it (a test sets its own). */
  clock: () => number = () => Date.now();
  /** When someone was last here (ms), to clear rooms nobody is in. */
  seen = Date.now();
  /** Seats the server plays itself, with the computer that does; when it last played (ms). */
  private readonly stand = new Map<number, Brain>();
  private servedAt = 0;
  /** When the seat whose turn it is last gave a tick (or its turn began, or a hold it may keep went on) (ms); whose turn that is. */
  private lastTick = Date.now();
  private turnOf = -1;
  /** What a seat holds the match for now, since when (ms); what it has left to hold for (s): this turn's reading, the match's reading, its pause. */
  private hold: { seat: number; why: 'reading' | 'paused'; since: number } | null = null;
  private readTurn = 0;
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
  private ahead: (Ahead[] | null)[] = [];
  private readonly goalsTold = new Map<number, Set<string>>();
  private startedAt = 0;
  private ended = false;
  /** Why the room could not start (a setup that makes no match); '': it could. The lobby closes such a room. */
  broken = '';
  /** Seats whose match is made (they said so), and since when each has been loading. */
  private readonly ready = new Set<number>();
  private readonly loading = new Map<number, number>();

  constructor(
    readonly code: string,
    private setup: MatchSetup,
    /** Rated: its result goes into the ratings (players with confirmed accounts, the rules as shipped). */
    readonly ranked = false,
    /** Where matches go when they end (none: nowhere, as in tests of the room alone). */
    private readonly results: Results | null = null,
    /** The seats the computer plays, by its skill (null: a player's). */
    computers: readonly (string | null)[] = [],
    /** In the list of rooms anyone may join, while it waits for players. */
    readonly listed = false,
  ) {
    this.shots = setup.teams.map(() => 0);
    this.best = setup.teams.map(() => 0);
    this.outAt = setup.teams.map(() => -1);
    this.counts = setup.teams.map(() => ({ balloons: 0, sneezes: 0, gotchas: 0, specials: 0, builds: 0, offMap: 0 }));
    this.seats = setup.teams.map(() => null);
    // (the computer's seats: taken, and ready, from the start; the server plays them)
    computers.forEach((skill, i) => {
      if (!skill || i >= setup.teams.length) return;
      this.seats[i] = { token: randomUUID(), name: `Computer (${skill})`, peer: null, user: null, computer: skill };
      this.ready.add(i);
    });
    const t = TUNING.make(setup.tuning.changed, setup.tuning.version);
    this.readMatch = setup.teams.map(() => t.get(RULE.readMatch));
    this.pauseLeft = setup.teams.map(() => t.get(RULE.pauseMatch));
    this.readTurnAll = t.get(RULE.readTurn);
  }
  private readonly readTurnAll: number;

  /** Whether the server plays `seat` now. */
  standsIn(seat: number): boolean {
    return this.stand.has(seat);
  }

  get started(): boolean {
    return this.lock !== null;
  }

  /** As the list of rooms shows it (null: not listed, started, full, or nobody in it). */
  listing(): RoomListed | null {
    if (!this.listed || this.started || this.broken || this.empty) return null;
    const players = this.seats.filter((s) => !s?.computer);
    const taken = players.filter((s) => s !== null).length;
    if (taken >= players.length) return null;
    return { code: this.code, by: this.seats[0]?.name ?? '', scenario: this.setup.scenario, species: this.setup.teams.map((t) => t.species), taken, seats: players.length, ranked: this.ranked, size: this.setup.teams[0]?.size ?? 0, turnSeconds: this.setup.rules.turnSeconds ?? 0 };
  }

  /** Take a seat (the first free), or come back to one's own with its token. Null: the room is full. */
  sit(peer: Peer, name: string, token?: string, growths?: Readonly<Record<string, Growth>>, names?: Readonly<Record<string, readonly string[]>>, user: User | null = null): number | null {
    this.seen = Date.now();
    let seat = token ? this.seats.findIndex((s) => s?.token === token) : -1;
    if (seat < 0) {
      seat = this.seats.findIndex((s) => s === null);
      if (seat < 0) return null;
      // (signed in, a player is known by their account's name)
      this.seats[seat] = { token: randomUUID(), name: user?.name ?? (name || `Player ${seat + 1}`), peer: null, growths, names, user };
    }
    const s = this.seats[seat] as Seat;
    s.peer = peer;
    if (name && !s.user) s.name = name;
    // (it loads its match again: not counted silent till it is made, or too long)
    this.ready.delete(seat);
    this.loading.set(seat, this.clock());
    // (back: what the server played for it is sent first, and it plays on from there)
    if (this.stand.has(seat)) {
      this.flush();
      this.stand.delete(seat);
      for (const q of this.seats) q?.peer?.send({ t: 'standIn', seat, on: false });
      this.lastTick = this.clock();
    }
    peer.send({ t: 'seat', code: this.code, seat, token: s.token });
    if (!this.started && this.seats.every((q) => q !== null)) this.start();
    else if (this.started) peer.send(this.startMessage());
    this.presence();
    return seat;
  }

  /** A seat's connection went. */
  gone(peer: Peer): void {
    for (const s of this.seats) if (s?.peer === peer) s.peer = null;
    this.seen = Date.now();
    this.presence();
  }

  get empty(): boolean {
    return this.seats.every((s) => !s?.peer);
  }

  /** What a seat sent. */
  hear(seat: number, m: ToServer): void {
    this.seen = Date.now();
    const peer = this.seats[seat]?.peer;
    if (m.t === 'inputs') this.inputs(seat, m);
    else if (m.t === 'check') this.check(seat, m.tick, m.digest);
    // (what holds the match, for the other to see: only the seat whose turn it is may hold it)
    else if (m.t === 'hold') {
      const l = this.lock;
      if (l && m.why !== null && l.source !== seat) return peer?.send({ t: 'refused', why: 'not this seat\'s turn to hold' });
      this.spend(this.clock());
      this.hold = m.why === null ? null : { seat, why: m.why, since: this.clock() };
      this.others(seat, { t: 'held', seat, why: m.why, left: m.left });
    }
    else if (m.t === 'leave') this.gone(peer as Peer);
    else if (m.t === 'ready') {
      this.ready.add(seat);
      if (this.lock?.source === seat) this.lastTick = this.clock();
    }
  }

  private start(): void {
    // (every team but the first plays with the growth its player brought with its species, unless the match has no levels)
    // (and every team's bugs take the names their player gave that species, if it brought any)
    // (a player signed in plays with the growth the server keeps for them: its level is the server's, not the one brought)
    const teams = this.setup.teams.map((t, i) => {
      const user = this.seats[i]?.user;
      // (boons are only the server's to give: none that a page brought)
      const own = i >= 1 ? this.seats[i]?.growths?.[t.species] : t.growth;
      const brought = own ? { level: own.level, passives: own.passives, items: own.items } : undefined;
      const grown = t.growth === undefined ? t : user && this.results ? { ...t, growth: this.results.growthOf(user.id, t.species, brought, this.ranked) } : { ...t, growth: brought ?? { level: 1, passives: [], items: {} } };
      const names = this.seats[i]?.names?.[t.species];
      return names && names.some((n) => n !== '') ? { ...grown, names } : grown;
    });
    this.setup = { ...this.setup, teams };
    // (a setup that does not make a match, another version's or a broken one: every seat told, the room closed)
    let match: ReturnType<typeof setUp>['match'];
    try {
      match = setUp(this.setup).match;
    } catch (e) {
      this.broken = e instanceof Error ? e.message : String(e);
      for (const s of this.seats) s?.peer?.send({ t: 'error', message: `this room cannot start: ${this.broken}` });
      return;
    }
    this.lock = new Lockstep(match, -1);
    this.lock.onStep = (events) => this.watch(events);
    this.seats.forEach((q, i) => {
      if (q?.computer) this.stand.set(i, new Brain(SKILLS.find((k) => k.id === q.computer) ?? SKILLS[1], 7919 + i));
    });
    this.startedAt = this.clock();
    const goals = this.results?.goals;
    this.ahead = this.seats.map((q) => (goals && q?.user ? goals.ahead(q.user.id, this.startedAt) : null));
    for (const s of this.seats) s?.peer?.send(this.startMessage());
  }

  /** Whether a seat's player left and did not come back (the computer plays it; not a computer's own seat). */
  private left(seat: number): boolean {
    return this.stand.has(seat) && !this.seats[seat]?.computer && !this.seats[seat]?.peer;
  }

  /** Whether the computer plays seats of this room from the start (a solo room). */
  get solo(): boolean {
    return this.seats.some((q) => q?.computer);
  }

  /** Whether an account already has a seat here. */
  seated(user: number): boolean {
    return this.seats.some((s) => s?.user?.id === user);
  }

  /** After every tick: who shot, the best blow of the side whose turn it was, which side is out; the end. */
  private watch(events: readonly MatchEvent[]): void {
    const l = this.lock as Lockstep;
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
    }
  }

  /** A seat's part of the match so far, as it is kept and as goals read it. */
  private statsOf(i: number): Record<string, number> {
    const m = (this.lock as Lockstep).match;
    return { damage: m.tally[i].damage, kills: m.tally[i].kills, blocked: m.tally[i].blocked, boxes: m.tally[i].boxes, shots: this.shots[i], best: this.best[i], ...this.counts[i] };
  }

  /** Each seat told, once, of a goal of theirs the match has just finished (none for a seat whose player is not there). */
  private tellGoals(): void {
    const goals = this.results?.goals;
    if (!goals) return;
    this.ahead.forEach((ahead, i) => {
      const peer = this.seats[i]?.peer;
      if (!ahead || ahead.length === 0 || !peer) return;
      const played = { species: this.setup.teams[i].species, scenario: this.setup.scenario, ranked: this.ranked, won: false, stats: this.statsOf(i) };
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
    const m = (this.lock as Lockstep).match;
    const key = this.outAt.map((at, t) => (this.left(t) ? -2 : t === m.winner || at < 0 ? Number.MAX_SAFE_INTEGER : at));
    return key.map((k) => 1 + key.filter((q) => q > k).length);
  }

  /** The match ended: kept (rated, a ranked one), and every seat told where it finished. */
  private finish(): void {
    const r = this.results;
    if (!r) return;
    const l = this.lock as Lockstep;
    const places = this.places();
    const { id, players, xp, goals } = r.finish({
      code: this.code,
      ranked: this.ranked,
      started: this.startedAt,
      ended: this.clock(),
      scenario: this.setup.scenario,
      setup: this.setup,
      inputs: l.history,
      seats: this.setup.teams.map((t, i) => ({
        seat: i,
        user: this.seats[i]?.user ?? null,
        name: this.seats[i]?.name ?? t.name,
        species: t.species,
        place: places[i],
        left: this.left(i),
        boons: (this.setup.teams[i].growth?.boons?.length ?? 0) > 0,
        stats: this.statsOf(i),
      })),
    });
    const said = { t: 'result' as const, id, ranked: this.ranked, players: players.map((p, i) => ({ seat: p.seat, place: p.place, xp: xp[i], ratings: p.ratings })) };
    // (each seat its own goals that moved)
    this.seats.forEach((s, i) => s?.peer?.send({ ...said, goals: goals[i] ?? [] }));
  }

  private startMessage(): ToClient {
    const l = this.lock as Lockstep;
    return { t: 'start', setup: this.setup, inputs: [...l.history], known: l.tick };
  }

  private inputs(seat: number, b: Inputs): void {
    const l = this.lock;
    const peer = this.seats[seat]?.peer;
    if (!l) return peer?.send({ t: 'refused', why: 'the match has not started' });
    // (one the server plays: its own batches are not taken, it has to come back first)
    if (this.stand.has(seat)) return peer?.send({ t: 'refused', why: 'the computer plays this seat: come back first' });
    const { taken, why } = l.feed(seat, b);
    if (why) peer?.send({ t: 'refused', why });
    if (taken) {
      this.others(seat, taken);
      this.lastTick = this.clock();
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
    if (!l || tick % EVERY !== 0 || tick === 0) return;
    const ours = l.digests[tick / EVERY - 1];
    if (ours === undefined) {
      const by = this.early.get(tick) ?? new Map<number, string>();
      by.set(seat, digest);
      this.early.set(tick, by);
      return;
    }
    if (ours === digest) return;
    if (this.desync < 0) this.desync = tick;
    for (const s of this.seats) s?.peer?.send({ t: 'desync', tick, seat });
  }

  /**
   * The clock, every so often: a new turn starts its own count; the seat whose turn it is, gone or silent for too long
   * (beyond what it may hold the match for), is played by the computer, which plays on at the match's own pace.
   */
  pulse(now = this.clock()): void {
    const l = this.lock;
    if (!l || l.match.phase === 'over') return;
    const s = l.source;
    if (s !== this.turnOf) {
      this.turnOf = s;
      this.lastTick = now;
      this.readTurn = this.readTurnAll;
      this.servedAt = now;
      if (this.hold && this.hold.seat !== s) this.hold = null;
    }
    // (the computer's seats wait for every player's map to be made, as long as it may take)
    const loading = this.seats.some((q, i) => q && !q.computer && !this.ready.has(i) && now - (this.loading.get(i) ?? now) < LOAD_MS);
    if (this.stand.has(s) && this.seats[s]?.computer && loading) {
      this.servedAt = now;
      return;
    }
    if (this.stand.has(s)) return this.serve(now);
    // (holding the match, within what it may: the clock waits; spent, it runs)
    if (this.spend(now)) this.lastTick = now;
    // (its map still loading, not too long: the clock waits too; also before its page is back, as its maker's is while it goes to the room)
    if (!this.ready.has(s) && now - (this.loading.get(s) ?? now) < LOAD_MS) this.lastTick = now;
    const seat = this.seats[s];
    const quiet = now - this.lastTick;
    if (quiet > (seat?.peer ? STALL_MS : GONE_MS)) {
      this.stand.set(s, new Brain(SKILLS[1], 7919 + s));
      this.hold = null;
      this.servedAt = now;
      for (const q of this.seats) q?.peer?.send({ t: 'standIn', seat: s, on: true });
      this.serve(now);
    }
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
      this.seats[h.seat]?.peer?.send({ t: 'refused', why: HOLD_SPENT });
    }
    return false;
  }

  /** What the server has played for a seat, and not sent yet. */
  private served: { from: number; changes: InputChange[] } | null = null;

  /** The server plays the seat whose turn it is, at the match's pace since it last did, a batch at a time. */
  private serve(now: number): void {
    const l = this.lock as Lockstep;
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
    const l = this.lock;
    if (!b || !l) return;
    this.served = null;
    for (const q of this.seats) q?.peer?.send({ t: 'inputs', from: b.from, upTo: l.tick, changes: b.changes });
  }

  /** To every seat but `seat`. */
  private others(seat: number, m: ToClient): void {
    for (const [k, s] of this.seats.entries()) if (k !== seat) s?.peer?.send(m);
  }

  private presence(): void {
    const here = this.seats.map((s) => !!s?.peer);
    const names = this.seats.map((s) => s?.name ?? '');
    for (const s of this.seats) s?.peer?.send({ t: 'presence', here, names });
  }
}

/** Every room, by code; what comes in, to the room it is for. */
export class Lobby {
  readonly rooms = new Map<string, Room>();

  constructor(
    /** Where matches go when they end, and who a session is (none: no accounts, no rankings). */
    private readonly results: Results | null = null,
  ) {}
  /** Where each connection sits. */
  private readonly at = new Map<Peer, { room: Room; seat: number }>();

  /** A message from a connection. */
  hear(peer: Peer, raw: string): void {
    const m = readToServer(raw);
    if (!m) return peer.send({ t: 'error', message: `not understood (protocol ${PROTOCOL})` });
    const where = this.at.get(peer);
    if (m.t === 'create') {
      if (where) return peer.send({ t: 'error', message: 'already in a room' });
      const user = this.results?.userOf(m.session, Date.now()) ?? null;
      // (a ranked room: its maker signed in with a confirmed email, its rules as shipped)
      if (m.ranked) {
        if (m.computers?.some((c) => c !== null)) return peer.send({ t: 'error', message: 'a ranked room has no computer seats' });
        if (!this.results) return peer.send({ t: 'error', message: 'this server keeps no rankings' });
        if (!user?.confirmed) return peer.send({ t: 'error', message: 'a ranked room needs an account with its email confirmed' });
      }
      const shipped = TUNING.defaults();
      const setup = m.ranked ? { ...m.setup, tuning: { version: m.setup.tuning.version, changed: {}, hash: shipped.hash } } : m.setup;
      const room = new Room(this.newCode(), setup, m.ranked === true, this.results, m.computers ?? [], m.listed === true);
      this.rooms.set(room.code, room);
      this.seat(peer, room, m.name, undefined, undefined, undefined, user);
    } else if (m.t === 'join') {
      if (where) return peer.send({ t: 'error', message: 'already in a room' });
      const room = this.rooms.get(m.code);
      if (!room) return peer.send({ t: 'error', message: `no room ${m.code}` });
      const user = this.results?.userOf(m.session, Date.now()) ?? null;
      // (a ranked room: a confirmed account, and one seat an account, but for one coming back to its own)
      const back = m.token !== undefined && room.seats.some((s) => s?.token === m.token);
      if (room.ranked && !back) {
        if (!user?.confirmed) return peer.send({ t: 'error', message: 'a ranked room needs an account with its email confirmed' });
        if (room.seated(user.id)) return peer.send({ t: 'error', message: 'that account already has a seat here' });
      }
      this.seat(peer, room, m.name, m.token, m.growths, m.names, user);
    } else if (where) where.room.hear(where.seat, m);
    else peer.send({ t: 'error', message: 'not in a room' });
  }

  /** The rooms that wait for players and were made to be listed, the newest first (at most `max`). */
  open(max = 50): RoomListed[] {
    const out: RoomListed[] = [];
    for (const r of [...this.rooms.values()].reverse()) {
      const l = r.listing();
      if (l) out.push(l);
      if (out.length >= max) break;
    }
    return out;
  }

  /** The rooms' clock (every tenth of a second or so). */
  pulse(now = Date.now()): void {
    for (const r of this.rooms.values()) r.pulse(now);
  }

  /** A connection closed. */
  gone(peer: Peer): void {
    const where = this.at.get(peer);
    this.at.delete(peer);
    where?.room.gone(peer);
  }

  /** Rooms nobody has been in for `ms`, cleared. */
  sweep(ms: number, now = Date.now()): void {
    for (const [code, r] of this.rooms) if (r.empty && now - r.seen > ms) this.rooms.delete(code);
  }

  private seat(peer: Peer, room: Room, name: string, token?: string, growths?: Readonly<Record<string, Growth>>, names?: Readonly<Record<string, readonly string[]>>, user: User | null = null): void {
    const seat = room.sit(peer, name, token, growths, names, user);
    // (it could not start: gone)
    if (room.broken) {
      this.rooms.delete(room.code);
      for (const [p, w] of this.at) if (w.room === room) this.at.delete(p);
      return;
    }
    if (seat === null) return peer.send({ t: 'error', message: `room ${room.code} is full` });
    this.at.set(peer, { room, seat });
  }

  private newCode(): string {
    for (;;) {
      const b = randomBytes(4);
      const code = [...b].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
      if (!this.rooms.has(code)) return code;
    }
  }
}
