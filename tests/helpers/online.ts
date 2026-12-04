import { expect } from 'vitest';
import { Brain, SKILLS } from '../../src/game/brain';
import { NO_INPUT } from '../../src/game/match';
import { TUNING } from '../../src/game/tuning';
import { Lockstep } from '../../src/net/lockstep';
import type { GuestId, Result2, RoomState, ToClient2, ToClient2Of, ToServer2, You } from '../../src/net/protocol2';
import { PROTOCOL2 } from '../../src/net/protocol2';
import { EVERY, setUp } from '../../src/sim';
import { Config } from '../../server/config';
import type { Wire } from '../../server/lobbyRoom';
import { Online } from '../../server/online';
import { Results } from '../../server/results';
import { SqliteStore, type User } from '../../server/store';

const DAY = 24 * 3600 * 1000;
let nextAddress = 0;

/** This build, as a client says it in `hello`. */
export const BUILD = { tuning: { version: TUNING.defaults().version, hash: TUNING.defaults().hash }, id: 'test' };

/** A guest's key (32 hex digits) made of one digit. */
export const key = (digit: string): string => digit.repeat(32);
export const guest = (name: string, digit: string): GuestId => ({ key: key(digit), name });

/** One end of a connection, kept in memory: what the server sent it, and whether the server closed it. */
export class Wired implements Wire {
  readonly inbox: ToClient2[] = [];
  closed = false;
  constructor(readonly address = '10.0.0.1') {}
  send(m: ToClient2): void {
    if (!this.closed) this.inbox.push(JSON.parse(JSON.stringify(m)) as ToClient2);
  }
  close(): void {
    this.closed = true;
  }
}

type Body = ToServer2 extends infer M ? (M extends unknown ? Omit<M, 'n'> : never) : never;

/**
 * A client of protocol 2 as the game will be one: it says who it is, keeps the room's state as it is told it, and
 * plays its seat of a match in lockstep, its own ticks by the computer.
 */
export class Client {
  wire: Wired;
  private n = 0;
  /** Every message it ever got, and the answers to its requests by number. */
  readonly got: ToClient2[] = [];
  readonly answers = new Map<number, ToClient2Of<'ok'> | ToClient2Of<'no'>>();
  you: You | null = null;
  state: RoomState | null = null;
  rev = 0;
  me = -1;
  token = '';
  what: readonly string[] | undefined;
  countdowns: (number | null)[] = [];
  byes: string[] = [];
  notices: string[] = [];
  closedWith: string[] = [];
  kicked = false;
  seat = -1;
  lock: Lockstep | null = null;
  brain: Brain | null = null;
  starts: ToClient2Of<'start'>[] = [];
  results: Result2[] = [];
  refused: string[] = [];
  desyncs: number[] = [];
  standIn: [number, boolean][] = [];
  goals = 0;
  /** What it was asked while away (D66), who its match waited for and until when (D64), a guest's match it was given (D65). */
  aways: string[] = [];
  waits: [number, number | null][] = [];
  claims: ToClient2Of<'claimed'>[] = [];
  /** The lists of rooms it was pushed, and the chat lines it was told (who, which). */
  lists: ToClient2Of<'rooms'>[] = [];
  said: [number, string][] = [];
  private sentChecks = 0;
  /** A checkpoint to send wrong (a tick; -1: none). */
  lie = -1;
  /** The time that goes by before each request (ms): a person's pace, within the lobby's limit of requests. */
  pace = 250;
  readonly online: Online;
  readonly address: string;

  /** A connection to the world's server, from an address of its own unless one is given. */
  constructor(
    readonly w: World,
    address?: string,
  ) {
    this.online = w.online;
    this.address = address ?? `10.1.${Math.floor(nextAddress / 250)}.${nextAddress++ % 250}`;
    this.wire = new Wired(this.address);
    this.online.open(this.wire);
  }

  /** A new connection of the same player (the old one is left as it is). */
  again(): this {
    this.wire = new Wired(this.address);
    this.state = null;
    this.me = -1;
    this.online.open(this.wire);
    return this;
  }

  /** The connection drops. */
  drop(): void {
    this.online.gone(this.wire);
    this.wire.closed = true;
  }

  raw(text: string): void {
    this.online.hear(this.wire, text);
    this.read();
  }

  /** Send, with no number: no answer is expected. */
  tell(m: Body): void {
    this.raw(JSON.stringify(m));
  }

  /** Ask: 'ok', or the code it was refused with ('none': no answer came). */
  ask(m: Body): string {
    this.w.time.now += this.pace;
    const n = ++this.n;
    this.raw(JSON.stringify({ ...m, n }));
    const a = this.answers.get(n);
    return !a ? 'none' : a.t === 'ok' ? 'ok' : a.code;
  }

  hello(who: { session?: string; guest?: GuestId }, resume?: { code: string; token: string }, more: Record<string, unknown> = {}): string {
    return this.ask({ t: 'hello', protocol: PROTOCOL2, build: BUILD, ...who, ...(resume ? { resume } : {}), ...more } as Body);
  }

  /** Read what came. */
  read(): ToClient2[] {
    const came = this.wire.inbox.splice(0);
    for (const m of came) {
      this.got.push(m);
      if (m.t === 'ok' || m.t === 'no') this.answers.set(m.n, m);
      else if (m.t === 'welcome') {
        this.you = m.you;
        if (m.room) this.enter(m.room.rev, m.room.state, m.room.you, m.room.token);
      } else if (m.t === 'room') this.enter(m.rev, m.state, m.you, m.token);
      else if (m.t === 'room.changed') {
        expect(m.rev).toBeGreaterThanOrEqual(this.rev);
        this.rev = m.rev;
        this.state = m.state;
        this.what = m.what;
      } else if (m.t === 'countdown') this.countdowns.push(m.endsAt);
      else if (m.t === 'bye') this.byes.push(m.code);
      else if (m.t === 'notice') this.notices.push(m.code);
      else if (m.t === 'closed') {
        this.closedWith.push(m.code);
        this.state = null;
      } else if (m.t === 'kicked') {
        this.kicked = true;
        this.state = null;
      } else if (m.t === 'ping') this.online.hear(this.wire, JSON.stringify({ t: 'pong' }));
      else if (m.t === 'start') {
        this.starts.push(m);
        this.seat = m.seat;
        this.lock = new Lockstep(setUp(m.setup).match, m.seat);
        this.brain = new Brain(SKILLS[1], 100 + m.seat);
        this.sentChecks = 0;
        if (m.known > 0) this.lock.take({ t: 'inputs', from: 0, upTo: m.known, changes: m.inputs });
        this.online.hear(this.wire, JSON.stringify({ t: 'loaded' }));
      } else if (m.t === 'inputs') expect(this.lock?.take(m), `batch ${m.from}..${m.upTo} at tick ${this.lock?.tick} known ${this.lock?.knownUpTo}`).toBe(true);
      else if (m.t === 'refused') this.refused.push(m.why);
      else if (m.t === 'desync') this.desyncs.push(m.tick);
      else if (m.t === 'standIn') this.standIn.push([m.seat, m.on]);
      else if (m.t === 'goal') this.goals++;
      else if (m.t === 'away') this.aways.push(m.ask);
      else if (m.t === 'waiting') this.waits.push([m.seat, m.until]);
      else if (m.t === 'claimed') this.claims.push(m);
      else if (m.t === 'rooms') this.lists.push(m);
      else if (m.t === 'said') this.said.push([m.member, m.line]);
      else if (m.t === 'result') this.results.push(m);
    }
    return came;
  }

  private enter(rev: number, state: RoomState, you: number, token?: string): void {
    this.rev = rev;
    this.state = state;
    this.me = you;
    if (token) this.token = token;
  }

  /** Up to `n` ticks of its match, as far as it can; then send what is due. */
  play(n: number): void {
    const l = this.lock;
    if (!l) return;
    const over = (): boolean => l.match.phase === 'over';
    if (over()) return;
    for (let k = 0; k < n && l.ready && !over(); k++) l.step(l.tick < l.knownUpTo || !l.own ? NO_INPUT : (this.brain as Brain).next(l.match));
    const b = l.batch(n === 0 || over());
    if (b) this.online.hear(this.wire, JSON.stringify(b));
    for (; this.sentChecks < l.digests.length; this.sentChecks++) {
      const tick = (this.sentChecks + 1) * EVERY;
      this.online.hear(this.wire, JSON.stringify({ t: 'check', tick, digest: tick === this.lie ? 'wrong' : l.digests[this.sentChecks] }));
    }
  }

  /** Its own slot in the room, as it was last told. */
  get slot(): RoomState['slots'][number] | undefined {
    return this.state?.slots.find((s) => s.state === 'player' && s.member === this.me);
  }
}

export interface World {
  readonly store: SqliteStore;
  readonly results: Results;
  readonly online: Online;
  readonly users: User[];
  readonly sessions: string[];
  readonly time: { now: number };
  /** The time goes by (ms), the server's clock told every `step`. */
  wait(ms: number, step?: number): void;
  readonly log: string[];
  /** What the server draws for a ranked room: who sits where (any number), and its maps (the first of them that is not the one it has). */
  readonly draws: { seats: number; maps: string[] };
  readonly config: Config;
}

/** A server with accounts named so (confirmed, with a session each), its clock a test's own, its seeds counted up. */
export function world(...names: string[]): World {
  const store = new SqliteStore(':memory:');
  const time = { now: 500 * DAY };
  const users = names.map((n) => {
    const u = store.createUser(n, `${n.toLowerCase()}@example.pt`, 'h', null, 0) as User;
    store.setConfirmed(u.id);
    return store.userById(u.id) as User;
  });
  const config = new Config(store);
  const results = new Results(store, config);
  const log: string[] = [];
  let seed = 100;
  // (the maps that are quickest to make; seats as they sat, unless a test says otherwise)
  const draws = { seats: 1, maps: ['microwave', 'fridge'] };
  const online = new Online(store, results, { clock: () => time.now, seed: () => seed++, log: (line) => void log.push(line), scenario: (not) => draws.maps.find((m) => m !== not) ?? draws.maps[0], seats: () => draws.seats });
  const wait = (ms: number, step = 100): void => {
    for (let left = ms; left > 0; left -= step) {
      time.now += Math.min(step, left);
      online.pulse(time.now);
    }
  };
  return { store, results, online, users, sessions: users.map((u) => store.newSession(u.id, time.now + 1000 * DAY)), time, wait, log, draws, config };
}

/** The time goes by (ms), the clients reading what comes (and answering the server's pings) every few seconds. */
export function idle(w: World, clients: readonly Client[], ms: number): void {
  for (let left = ms; left > 0; left -= 5000) {
    w.wait(Math.min(5000, left));
    for (const c of clients) if (!c.wire.closed) c.read();
  }
}

/** The clients play the match they are in until each has a result more than it had (or `most` rounds went by). */
export function playOut(w: World, clients: readonly Client[], most = 80_000, each: (round: number) => void = () => {}): void {
  const had = clients.map((c) => c.results.length);
  for (let k = 0; k < most && clients.some((c, i) => !c.wire.closed && c.results.length === had[i]); k++) {
    for (const c of clients) {
      if (c.wire.closed) continue;
      c.read();
      c.play(12);
    }
    w.time.now += 50;
    w.online.pulse(w.time.now);
    each(k);
  }
  for (const c of clients) c.read();
}

/** What the tests' rooms are made with: the map that is quickest to make, one bug a team, short turns. */
export const QUICK = { scenario: 'microwave', bugs: 1, turnSeconds: 15 } as const;

/** `a` makes a room (public, casual, unless `more` says otherwise): its code. */
export function makeRoom(a: Client, options: Record<string, unknown> = {}, more: Record<string, unknown> = {}): string {
  expect(a.ask({ t: 'room.create', options: { ...QUICK, ...options }, visibility: 'public', ranked: false, ...more } as never)).toBe('ok');
  return a.state?.code ?? '';
}

/** Ana (an account) makes a room, and Rui (a guest) joins it: members 0 and 1. */
export function pair(options: Record<string, unknown> = {}, more: Record<string, unknown> = {}): { w: World; a: Client; b: Client; code: string } {
  const w = world('Ana', 'Eva');
  const a = new Client(w);
  const b = new Client(w);
  expect(a.hello({ session: w.sessions[0] })).toBe('ok');
  expect(b.hello({ guest: guest('Rui', 'b') })).toBe('ok');
  const code = makeRoom(a, options, more);
  expect(b.ask({ t: 'room.join', code })).toBe('ok');
  a.read();
  return { w, a, b, code };
}

/** Everyone but the host says Ready, the host starts, and the countdown runs out: the match is on. */
export function startMatch(w: World, host: Client, others: readonly Client[]): void {
  for (const c of others) expect(c.ask({ t: 'lobby.ready', on: true })).toBe('ok');
  expect(host.ask({ t: 'lobby.start' })).toBe('ok');
  w.wait(3100);
  for (const c of [host, ...others]) c.read();
}
