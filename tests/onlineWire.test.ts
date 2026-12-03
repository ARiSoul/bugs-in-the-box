import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { Brain, SKILLS } from '../src/game/brain';
import { NO_INPUT } from '../src/game/match';
import { TUNING } from '../src/game/tuning';
import { DEFAULT_CONFIG } from '../src/net/lobby';
import { Lockstep } from '../src/net/lockstep';
import { PROTOCOL, type ToClient } from '../src/net/protocol';
import { PROTOCOL2, type RoomRow, type ToClient2, type ToClient2Of } from '../src/net/protocol2';
import { EVERY, setUp, type MatchSetup } from '../src/sim';
import { Api } from '../server/api';
import { Config } from '../server/config';
import { addressOf, attach } from '../server/front';
import { Online } from '../server/online';
import { Results } from '../server/results';
import { Rooms } from '../server/rooms';
import { SqliteStore } from '../server/store';
import { BUILD, guest, QUICK } from './helpers/online';

/** The room server as `server/index.ts` puts it together, on a port of its own, with a short countdown. */
async function serve(): Promise<{ port: number; rooms: Rooms; online: Online; close: () => Promise<void> }> {
  const store = new SqliteStore(':memory:');
  const results = new Results(store, new Config(store));
  const rooms = new Rooms(results);
  const online = new Online(store, results, { lobby: { ...DEFAULT_CONFIG, countdownMs: 150 }, taken: (code) => rooms.byCode.has(code) });
  const api = new Api(store);
  api.rooms = () => rooms.open();
  api.rows = () => online.listed();
  const http: Server = createServer((req, res) => void api.handles(req, res));
  const wss = attach(http, rooms, online);
  const clock = setInterval(() => {
    rooms.pulse();
    online.pulse();
  }, 20);
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  const close = async (): Promise<void> => {
    clearInterval(clock);
    for (const ws of wss.clients) ws.terminate();
    await new Promise<void>((r) => wss.close(() => r()));
    await new Promise<void>((r) => http.close(() => r()));
  };
  return { port: (http.address() as { port: number }).port, rooms, online, close };
}

/** A real WebSocket to the server: what came, and a way to wait for a message. */
class Sock<M extends { t: string } = ToClient2> {
  readonly ws: WebSocket;
  readonly got: M[] = [];
  closed: number | null = null;
  private waiting: (() => void)[] = [];
  private n = 0;

  constructor(port: number) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}`);
    this.ws.on('message', (data) => {
      const m = JSON.parse(String(data)) as M;
      // (the server's pings are answered from the message handler: D68)
      if (m.t === 'ping') this.ws.send(JSON.stringify({ t: 'pong' }));
      this.got.push(m);
      for (const w of this.waiting.splice(0)) w();
    });
    this.ws.on('close', (code) => {
      this.closed = code;
      for (const w of this.waiting.splice(0)) w();
    });
    this.ws.on('error', () => {});
  }

  open(): Promise<void> {
    return new Promise((r) => this.ws.once('open', () => r()));
  }

  send(m: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(m));
  }

  /** The first message that `is` (among what came, or to come), within `ms`. */
  async next<T extends M>(is: (m: M) => m is T, ms = 5000): Promise<T> {
    const until = Date.now() + ms;
    let seen = 0;
    for (;;) {
      for (; seen < this.got.length; seen++) if (is(this.got[seen])) return this.got[seen] as T;
      if (this.closed !== null) throw new Error(`closed (${this.closed}) while waiting`);
      const left = until - Date.now();
      if (left <= 0) throw new Error(`nothing came in ${ms} ms; got ${this.got.map((m) => m.t).join(', ')}`);
      await new Promise<void>((r) => {
        const t = setTimeout(r, left);
        this.waiting.push(() => {
          clearTimeout(t);
          r();
        });
      });
    }
  }

  /** Ask, and wait for its answer: 'ok', or the code it was refused with. */
  async ask(m: Record<string, unknown>): Promise<string> {
    const n = ++this.n;
    this.send({ ...m, n });
    const a = await this.next((q): q is M => (q.t === 'ok' || q.t === 'no') && (q as unknown as { n: number }).n === n);
    return a.t === 'ok' ? 'ok' : (a as unknown as { code: string }).code;
  }
}

const of = <T extends ToClient2['t']>(t: T) => (m: ToClient2): m is ToClient2Of<T> => m.t === t;
const settle = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms));

let server: Awaited<ReturnType<typeof serve>> | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

describe('online, over real WebSockets', () => {
  it('two connections say hello, make and join a room, pick, ready and start; the match begins on both, and the first turn is taken tick for tick', async () => {
    const s = (server = await serve());
    const a = new Sock(s.port);
    const b = new Sock(s.port);
    await Promise.all([a.open(), b.open()]);
    expect(await a.ask({ t: 'hello', protocol: PROTOCOL2, build: BUILD, guest: guest('Ana', 'a') })).toBe('ok');
    expect(await b.ask({ t: 'hello', protocol: PROTOCOL2, build: BUILD, guest: guest('Rui', 'b') })).toBe('ok');
    expect((await a.next(of('welcome'))).you).toEqual({ kind: 'guest', id: 0, name: 'Ana', confirmed: false });
    expect(await a.ask({ t: 'room.create', options: QUICK, visibility: 'public', ranked: false })).toBe('ok');
    const room = await a.next(of('room'));
    expect(await b.ask({ t: 'room.join', code: room.state.code })).toBe('ok');
    expect((await b.next(of('room'))).you).toBe(1);
    expect((await a.next(of('room.changed'))).state.members.map((m) => m.name)).toEqual(['Ana', 'Rui']);
    expect(await b.ask({ t: 'lobby.pick', species: 'bee' })).toBe('ok');
    expect(await b.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    expect(await a.ask({ t: 'lobby.start' })).toBe('ok');
    const countdown = await b.next(of('countdown'));
    expect(countdown.endsAt).toBeGreaterThan(Date.now() - 1000);
    const [sa, sb] = await Promise.all([a.next(of('start')), b.next(of('start'))]);
    expect([sa.seat, sb.seat, sa.sides]).toEqual([0, 1, [0, 1]]);
    expect(sa.setup).toEqual(sb.setup);
    expect(sa.setup.teams.map((t) => t.species)).toEqual(['ant', 'bee']);
    a.send({ t: 'loaded' });
    b.send({ t: 'loaded' });
    // (the first seat plays two checkpoints' worth of its turn; the other takes its batches)
    const la = new Lockstep(setUp(sa.setup).match, 0);
    const lb = new Lockstep(setUp(sb.setup).match, 1);
    const brain = new Brain(SKILLS[1], 100);
    while (la.tick < 2 * EVERY && la.own) {
      la.step(brain.next(la.match));
      const batch = la.batch();
      if (batch) a.send({ ...batch });
    }
    expect(la.tick).toBeGreaterThanOrEqual(EVERY);
    const last = la.batch(true);
    if (last) a.send({ ...last });
    la.digests.forEach((digest, i) => a.send({ t: 'check', tick: (i + 1) * EVERY, digest }));
    const run = s.online.rooms.get(room.state.code)?.run;
    for (let k = 0; k < 100 && (run?.lock.tick ?? 0) < la.tick; k++) await settle(20);
    expect(run?.lock.tick).toBe(la.tick);
    await settle();
    for (const m of b.got) if (m.t === 'inputs') expect(lb.take(m)).toBe(true);
    while (lb.ready && lb.tick < la.tick) lb.step(NO_INPUT);
    expect(lb.tick).toBe(la.tick);
    expect(lb.digests).toEqual(la.digests);
    expect(run?.lock.digests.slice(0, la.digests.length)).toEqual(la.digests);
    expect([...a.got, ...b.got].filter((m) => m.t === 'refused' || m.t === 'desync' || m.t === 'bye')).toEqual([]);
    // (one leaves: the other is told who is there, and that the computer plays that seat)
    expect(await b.ask({ t: 'room.leave' })).toBe('ok');
    expect(await a.next((m): m is ToClient2Of<'standIn'> => m.t === 'standIn')).toEqual({ t: 'standIn', seat: 1, on: true });
    a.ws.close();
    b.ws.close();
  }, 30_000);

  it('a message too big for protocol 2 is dropped and the connection lives; one too big for the socket closes only that connection', async () => {
    const s = (server = await serve());
    const a = new Sock(s.port);
    const b = new Sock(s.port);
    await Promise.all([a.open(), b.open()]);
    expect(await a.ask({ t: 'hello', protocol: PROTOCOL2, build: BUILD, guest: guest('Ana', 'a') })).toBe('ok');
    expect(await b.ask({ t: 'hello', protocol: PROTOCOL2, build: BUILD, guest: guest('Rui', 'b') })).toBe('ok');
    a.send({ t: 'say', n: 999, line: 'x'.repeat(20_000) });
    a.ws.send('not json at all');
    a.ws.send(Buffer.from([0, 1, 2, 255]));
    expect(await a.ask({ t: 'here' })).toBe('not-member');
    expect(a.got.some((m) => (m.t === 'ok' || m.t === 'no') && m.n === 999)).toBe(false);
    b.ws.send('x'.repeat(300_000));
    for (let k = 0; k < 100 && b.closed === null; k++) await settle(20);
    expect(b.closed).toBe(1009);
    for (let k = 0; k < 100 && s.online.connections > 1; k++) await settle(20);
    expect(s.online.connections).toBe(1);
    expect(await a.ask({ t: 'room.create', options: QUICK, visibility: 'public', ranked: false })).toBe('ok');
    a.ws.close();
    for (let k = 0; k < 100 && s.online.connections > 0; k++) await settle(20);
    expect(s.online.connections).toBe(0);
    // (its room waits for it, a minute)
    expect(s.online.size).toBe(1);
  }, 30_000);

  it('a client that speaks protocol 1 is served as before, on the same server; the list of rooms has both kinds, each in its own shape', async () => {
    const s = (server = await serve());
    const setup: MatchSetup = {
      scenario: 'pc-case',
      size: [3, 2, 3],
      seed: 9,
      teams: [
        { name: 'Red', species: 'ant', color: 0, size: 2 },
        { name: 'Blue', species: 'bee', color: 0, size: 2 },
      ],
      rules: { turnSeconds: 12, wind: 1 },
      tuning: { version: TUNING.defaults().version, changed: {}, hash: TUNING.defaults().hash },
      fresh: true,
    };
    const old = new Sock<ToClient>(s.port);
    const p2 = new Sock(s.port);
    await Promise.all([old.open(), p2.open()]);
    for (let k = 0; k < 100 && s.online.connections < 2; k++) await settle(20);
    old.send({ t: 'create', protocol: PROTOCOL, name: 'Ana', setup, listed: true });
    const seat = await old.next((m): m is Extract<ToClient, { t: 'seat' }> => m.t === 'seat');
    expect(seat.seat).toBe(0);
    // (it is protocol 1's from its first message: protocol 2 counts it no more, and asks no hello of it)
    expect(s.online.connections).toBe(1);
    expect(await p2.ask({ t: 'hello', protocol: PROTOCOL2, build: BUILD, guest: guest('Rui', 'b') })).toBe('ok');
    expect(await p2.ask({ t: 'room.create', options: { ...QUICK, teams: 3 }, visibility: 'public', ranked: false })).toBe('ok');
    const mine = (await p2.next(of('room'))).state.code;
    expect(mine).not.toBe(seat.code);
    // (a protocol 2 room is not protocol 1's to join, nor the other way round)
    const lost = new Sock<ToClient>(s.port);
    await lost.open();
    lost.send({ t: 'join', protocol: PROTOCOL, code: mine, name: 'Eva' });
    expect((await lost.next((m): m is Extract<ToClient, { t: 'error' }> => m.t === 'error')).message).toBe(`no room ${mine}`);
    expect(await p2.ask({ t: 'room.leave' })).toBe('ok');
    expect(await p2.ask({ t: 'room.join', code: seat.code })).toBe('no-room');
    expect(await p2.ask({ t: 'room.create', options: { ...QUICK, teams: 3 }, visibility: 'public', ranked: false })).toBe('ok');
    const again = (await p2.next((m): m is ToClient2Of<'room'> => m.t === 'room' && m.state.code !== mine)).state.code;
    const listed = (await (await fetch(`http://127.0.0.1:${s.port}/api/rooms`)).json()) as { rooms: { code: string; by: string }[]; rows: RoomRow[] };
    expect(listed.rooms.map((r) => [r.code, r.by])).toEqual([[seat.code, 'Ana']]);
    expect(listed.rows).toEqual([{ code: again, host: { name: 'Rui' }, scenario: 'microwave', mode: 'ffa', players: [1, 3], computers: 0, bugs: 1, turnSeconds: 15, ranked: false, since: s.online.rooms.get(again)?.madeAt }]);
    // (protocol 1 goes on: a second seat, and the match starts)
    const other = new Sock<ToClient>(s.port);
    await other.open();
    other.send({ t: 'join', protocol: PROTOCOL, code: seat.code, name: 'Rui' });
    await Promise.all([old.next((m): m is Extract<ToClient, { t: 'start' }> => m.t === 'start'), other.next((m): m is Extract<ToClient, { t: 'start' }> => m.t === 'start')]);
    expect(s.rooms.byCode.get(seat.code)?.started).toBe(true);
    for (const q of [old, p2, lost, other]) q.ws.close();
  }, 30_000);
});

describe('online: where a connection comes from', () => {
  it("the socket's address; behind a proxy that is trusted, the last one the proxy appended (D47)", () => {
    const req = (forwarded: string | undefined): Parameters<typeof addressOf>[0] => ({ headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded }, socket: { remoteAddress: '10.0.0.9' } }) as never;
    expect(addressOf(req('1.2.3.4, 5.6.7.8'), false)).toBe('10.0.0.9');
    expect(addressOf(req('1.2.3.4, 5.6.7.8'), true)).toBe('5.6.7.8');
    expect(addressOf(req(undefined), true)).toBe('10.0.0.9');
  });
});
