import { randomBytes, randomUUID } from 'node:crypto';
import type { Growth } from '../../src/game/progress';
import { TUNING } from '../../src/game/tuning';
import { CODE_CHARS, isCode, readInputs, type ToClient, type ToServer } from '../../src/net/protocol';
import type { MatchSetup } from '../../src/sim/record';
import { MatchRun, type Seat } from '../../server/matchRun';
import type { Results } from '../../server/results';
import type { User } from '../../server/store';

/**
 * The smallest host a `MatchRun` can have, for the tests of a match on the server and of its results: seats by token,
 * a match made when the last seat is taken, and nothing of a lobby. (It is what the first room server was, protocol 1,
 * before rooms had lobbies: the server itself has only `LobbyRoom` now. Tests of a room's rules belong with the lobby's;
 * what is tested through this is the match: its ticks, its clock, its stand-ins, what it keeps when it ends.)
 */

/** What a test asks of the harness besides a match's own messages: a room made, a seat taken (or come back to). */
export type Ask =
  | { readonly t: 'create'; readonly name: string; readonly setup: MatchSetup; readonly session?: string; readonly ranked?: boolean; readonly computers?: readonly (string | null)[] }
  | { readonly t: 'join'; readonly code: string; readonly name: string; readonly token?: string; readonly growths?: Readonly<Record<string, Growth>>; readonly names?: Readonly<Record<string, readonly string[]>>; readonly session?: string }
  | ToServer;

/** What the harness tells a test besides a match's own messages. */
export type Told =
  | ToClient
  | { readonly t: 'seat'; readonly code: string; readonly seat: number; readonly token: string }
  | { readonly t: 'presence'; readonly here: readonly boolean[]; readonly names: readonly string[] }
  | { readonly t: 'error'; readonly message: string };

export interface TestPeer {
  send(m: Told): void;
}

export class SeatRoom {
  readonly seats: (Seat | null)[];
  /** The match being played, or the last one played (null: none yet). */
  run: MatchRun | null = null;
  /** The room's clock (ms): a test sets its own. */
  clock: () => number = () => Date.now();
  /** Why the room could not start (a setup that makes no match); '': it could. */
  broken = '';
  private readonly peers = new Map<Seat, TestPeer>();

  constructor(
    readonly code: string,
    private readonly setup: MatchSetup,
    readonly ranked = false,
    private readonly results: Results | null = null,
    computers: readonly (string | null)[] = [],
  ) {
    this.seats = setup.teams.map(() => null);
    TUNING.make(setup.tuning.changed, setup.tuning.version);
    computers.forEach((skill, i) => {
      if (!skill || i >= setup.teams.length) return;
      this.seats[i] = { token: randomUUID(), name: `Computer (${skill})`, peer: null, user: null, computer: skill, sat: 0, made: true };
    });
  }

  get started(): boolean {
    return this.run !== null;
  }

  /** Take a seat (the first free), or come back to one's own with its token. Null: the room is full. */
  sit(peer: TestPeer, name: string, token?: string, growths?: Readonly<Record<string, Growth>>, names?: Readonly<Record<string, readonly string[]>>, user: User | null = null): number | null {
    let seat = token ? this.seats.findIndex((s) => s?.token === token) : -1;
    if (seat < 0) {
      seat = this.seats.findIndex((s) => s === null);
      if (seat < 0) return null;
      this.seats[seat] = { token: randomUUID(), name: user?.name ?? (name || `Player ${seat + 1}`), peer: null, growths, names, user, sat: 0, made: false };
    }
    const s = this.seats[seat] as Seat;
    s.peer = peer;
    this.peers.set(s, peer);
    if (name && !s.user) s.name = name;
    s.made = false;
    s.sat = this.clock();
    // (back in a match: what the server played for it is sent first, and it plays on from there)
    this.run?.back(seat);
    peer.send({ t: 'seat', code: this.code, seat, token: s.token });
    if (!this.run && this.seats.every((q) => q !== null)) this.start();
    else if (this.run) peer.send(this.run.startMessage());
    this.presence();
    return seat;
  }

  /** A seat's connection went. */
  gone(peer: TestPeer): void {
    for (const s of this.seats) if (s && this.peers.get(s) === peer && s.peer === peer) s.peer = null;
    this.presence();
  }

  /** What a seat sent: its leaving is the room's, the rest its match's. */
  hear(seat: number, m: ToServer): void {
    const s = this.seats[seat];
    const peer = s?.peer;
    if (m.t === 'leave') {
      if (s && peer) this.gone(this.peers.get(s) as TestPeer);
    } else if (this.run) this.run.hear(seat, m);
    else if (m.t === 'inputs') peer?.send({ t: 'refused', why: 'the match has not started' });
    else if (m.t === 'hold') {
      for (const [k, q] of this.seats.entries()) if (k !== seat) q?.peer?.send({ t: 'held', seat, why: m.why, left: m.left });
    } else if (m.t === 'ready' && s) s.made = true;
  }

  /** Every seat taken: the match is made, as a room with a lobby makes it (each team its player's growth and names). */
  private start(): void {
    const teams = this.setup.teams.map((t, i) => {
      const user = this.seats[i]?.user;
      const own = i >= 1 ? this.seats[i]?.growths?.[t.species] : t.growth;
      const brought = own ? { level: own.level, passives: own.passives, items: own.items } : undefined;
      const grown = t.growth === undefined ? t : user && this.results ? { ...t, growth: this.results.growthOf(user.id, t.species, brought, this.ranked) } : { ...t, growth: brought ?? { level: 1, passives: [], items: {} } };
      const names = this.seats[i]?.names?.[t.species];
      return names && names.some((n) => n !== '') ? { ...grown, names } : grown;
    });
    try {
      this.run = new MatchRun(this, { ...this.setup, teams }, this.results);
    } catch (e) {
      this.broken = e instanceof Error ? e.message : String(e);
      for (const s of this.seats) if (s) this.peers.get(s)?.send({ t: 'error', message: `this room cannot start: ${this.broken}` });
      return;
    }
    const said = this.run.startMessage();
    for (const s of this.seats) s?.peer?.send(said);
  }

  pulse(now = this.clock()): void {
    this.run?.pulse(now);
  }

  private presence(): void {
    const here = this.seats.map((s) => !!s?.peer);
    const names = this.seats.map((s) => s?.name ?? '');
    for (const s of this.seats) if (s?.peer) this.peers.get(s)?.send({ t: 'presence', here, names });
  }
}

/** Every `SeatRoom` of a test, by code; what a test's client says, to the room it is in. */
export class SeatRooms {
  readonly byCode = new Map<string, SeatRoom>();
  private readonly at = new Map<TestPeer, { room: SeatRoom; seat: number }>();

  constructor(private readonly results: Results | null = null) {}

  hear(peer: TestPeer, raw: string): void {
    const m = JSON.parse(raw) as Ask;
    const where = this.at.get(peer);
    if (m.t === 'create') {
      const user = this.results?.userOf(m.session, Date.now()) ?? null;
      // (a ranked match plays the rules as shipped)
      const setup = m.ranked ? { ...m.setup, tuning: { version: m.setup.tuning.version, changed: {}, hash: TUNING.defaults().hash } } : m.setup;
      const room = new SeatRoom(this.newCode(), setup, m.ranked === true, this.results, m.computers ?? []);
      this.byCode.set(room.code, room);
      this.seat(peer, room, m.name, undefined, undefined, undefined, user);
    } else if (m.t === 'join') {
      const room = isCode(m.code) ? this.byCode.get(m.code) : undefined;
      if (!room) return peer.send({ t: 'error', message: `no room ${m.code}` });
      this.seat(peer, room, m.name, m.token, m.growths, m.names, this.results?.userOf(m.session, Date.now()) ?? null);
    } else if (!where) peer.send({ t: 'error', message: 'not in a room' });
    // (a batch is read as the server reads one: a malformed one never reaches a match)
    else if (m.t === 'inputs') {
      const batch = readInputs(m as unknown as Record<string, unknown>);
      if (batch) where.room.hear(where.seat, batch);
      else peer.send({ t: 'error', message: 'not understood' });
    } else where.room.hear(where.seat, m);
  }

  pulse(now = Date.now()): void {
    for (const r of this.byCode.values()) r.pulse(now);
  }

  gone(peer: TestPeer): void {
    const where = this.at.get(peer);
    this.at.delete(peer);
    where?.room.gone(peer);
  }

  private seat(peer: TestPeer, room: SeatRoom, name: string, token?: string, growths?: Readonly<Record<string, Growth>>, names?: Readonly<Record<string, readonly string[]>>, user: User | null = null): void {
    const seat = room.sit(peer, name, token, growths, names, user);
    if (room.broken) {
      this.byCode.delete(room.code);
      for (const [p, w] of this.at) if (w.room === room) this.at.delete(p);
      return;
    }
    if (seat === null) return peer.send({ t: 'error', message: `room ${room.code} is full` });
    this.at.set(peer, { room, seat });
  }

  private newCode(): string {
    for (;;) {
      const code = [...randomBytes(4)].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
      if (!this.byCode.has(code)) return code;
    }
  }
}
