import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { guestKey, OnlineSession, RETRY_S, type Answer, type Socket, type SocketEvents, type Who } from '../src/net/onlineSession';
import type { ToClient2 } from '../src/net/protocol2';
import { BUILD, Client, guest, key, QUICK, Wired, world, type World } from './helpers/online';

/**
 * The online side's one connection, against the real server kept in memory: a socket of the test's own carries what
 * the session says to `Online` and back, and the clock is the world's.
 */

/** The sockets a session opened, each one end of a connection to the world's server (or to nothing, while it is down). */
class Net {
  readonly sockets: { wire: Wired; on: SocketEvents; opened: boolean; closed: boolean; up: boolean }[] = [];
  /** The server does not answer: a socket opened now closes at once. */
  down = false;
  /** What is said goes nowhere (a server that hangs). */
  mute = false;
  constructor(readonly w: World) {}

  readonly open = (_url: string, on: SocketEvents): Socket => {
    const s = { wire: new Wired(`10.9.0.${this.sockets.length + 1}`), on, opened: false, closed: false, up: !this.down };
    this.sockets.push(s);
    return {
      send: (data) => {
        if (s.up && !s.closed && !this.mute) this.w.online.hear(s.wire, data);
      },
      close: () => {
        if (s.closed) return;
        s.closed = true;
        if (s.up) this.w.online.gone(s.wire);
      },
    };
  };

  /** What is due is done: sockets open (or fail), and what the server said is heard, until nothing more comes. */
  flush(): void {
    for (let again = true; again; ) {
      again = false;
      for (const s of this.sockets) {
        if (s.closed) continue;
        if (!s.up) {
          s.closed = true;
          s.on.close();
          again = true;
          continue;
        }
        if (!s.opened) {
          s.opened = true;
          this.w.online.open(s.wire);
          s.on.open();
          again = true;
        }
        for (const m of s.wire.inbox.splice(0)) {
          s.on.message(JSON.stringify(m));
          again = true;
        }
        if (s.wire.closed && !s.closed) {
          s.closed = true;
          s.on.close();
          again = true;
        }
      }
    }
  }

  /** The live connection drops, as a network does it. */
  drop(): void {
    const s = this.sockets[this.sockets.length - 1];
    s.closed = true;
    this.w.online.gone(s.wire);
    s.on.close();
  }

  /** Seconds go by: the server's clock, the session's tick each second. */
  pass(session: OnlineSession, seconds: number): void {
    for (let i = 0; i < seconds; i++) {
      this.w.wait(1000, 500);
      session.tick();
      this.flush();
    }
  }
}

const tabStore = (): { store: Map<string, string>; getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void } => {
  const store = new Map<string, string>();
  return { store, getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) };
};

function setUp(who: Who | (() => Who) = { guest: guest('Rui', 'b') }, w = world('Ana')): { w: World; net: Net; s: OnlineSession; tab: ReturnType<typeof tabStore>; heard: ToClient2[]; changes: { n: number } } {
  const net = new Net(w);
  const tab = tabStore();
  const s = new OnlineSession('ws://game.test:8787', net.open, typeof who === 'function' ? who : () => who, BUILD, tab, () => w.time.now);
  const heard: ToClient2[] = [];
  const changes = { n: 0 };
  s.on((m) => heard.push(m));
  s.watch(() => changes.n++);
  return { w, net, s, tab, heard, changes };
}

/** Ask, and have the answer (the server answers within the flush). */
function ask(net: Net, p: Promise<Answer>): Promise<Answer> {
  net.flush();
  return p;
}

const CREATE = { t: 'room.create', options: QUICK, visibility: 'private', ranked: false } as const;

describe("the online side's connection", () => {
  it('says who it is once, and is on when the server welcomes it', () => {
    const { net, s, changes } = setUp();
    expect(s.link).toBe('off');
    s.start();
    expect(s.link).toBe('connecting');
    net.flush();
    expect(s.link).toBe('on');
    expect([s.you?.name, s.you?.kind]).toEqual(['Rui', 'guest']);
    expect(changes.n).toBeGreaterThan(1);
    // (asked for again, nothing more is opened)
    s.start();
    expect(net.sockets).toHaveLength(1);
  });

  it('a signed-in player is welcomed by its account; with a session that ended and a guest to go on as, as that guest', () => {
    const w = world('Ana');
    const a = setUp({ session: w.sessions[0] }, w);
    a.s.start();
    a.net.flush();
    expect([a.s.you?.name, a.s.you?.kind]).toEqual(['Ana', 'account']);
    const b = setUp({ session: 'no-such-session', guest: guest('Rui', 'b') }, w);
    b.s.start();
    b.net.flush();
    expect([b.s.link, b.s.you?.name, b.s.you?.kind]).toEqual(['on', 'Rui', 'guest']);
    expect(b.heard.some((m) => m.t === 'notice' && m.code === 'session')).toBe(true);
  });

  it('a hello that is refused stops it, with the code; nothing is tried until asked', () => {
    const { net, s } = setUp({ session: 'no-such-session' });
    s.start();
    net.flush();
    expect([s.link, s.stop]).toEqual(['stopped', 'session']);
    net.pass(s, 40);
    expect(net.sockets).toHaveLength(1);
  });

  it('gives each request its own answer: taken, or refused with the code', async () => {
    const { net, s, tab } = setUp();
    s.start();
    net.flush();
    expect(await ask(net, s.request({ t: 'room.join', code: 'ZZZZ' }))).toMatchObject({ ok: false, code: 'no-room' });
    expect(await ask(net, s.request(CREATE))).toEqual({ ok: true });
    const code = s.room?.state.code ?? '';
    expect(code).toMatch(/^[A-Z0-9]{4}$/);
    expect(s.room?.state.members.map((m) => m.name)).toEqual(['Rui']);
    expect(s.room?.me).toBe(s.room?.state.host);
    // (the room's token is kept for this tab, by server and room)
    expect(tab.getItem(`room:http://game.test:8787:${code}`)).toMatch(/.+/);
    expect(await ask(net, s.request({ t: 'lobby.options', options: { turnSeconds: 45 } }))).toEqual({ ok: true });
    expect(s.room?.state.options.turnSeconds).toBe(45);
    expect(await ask(net, s.request({ t: 'lobby.invite', user: 'Eva' }))).toMatchObject({ ok: false, code: 'unavailable' });
  });

  it('with no connection a request is refused at once; one that gets no answer has none after ten seconds', async () => {
    const { net, s } = setUp();
    expect(await s.request(CREATE)).toMatchObject({ ok: false, code: 'lost' });
    s.start();
    net.flush();
    net.mute = true;
    const p = s.request(CREATE);
    net.pass(s, 9);
    let done = false;
    void p.then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    net.pass(s, 2);
    expect(await p).toMatchObject({ ok: false, code: 'offline' });
  });

  it("answers the server's pings: a quiet minute does not lose it", () => {
    const { net, s } = setUp();
    s.start();
    net.flush();
    net.pass(s, 90);
    expect(s.link).toBe('on');
    expect(net.sockets).toHaveLength(1);
  });

  it('a server gone silent is taken for lost after 45 s, and opened again', () => {
    const { net, s } = setUp();
    s.start();
    net.flush();
    net.mute = true;
    // (the server hears no pong and says nothing more that arrives: the wire is cut for the test)
    net.sockets[0].wire.send = () => undefined;
    net.pass(s, 44);
    expect(net.sockets).toHaveLength(1);
    net.mute = false;
    net.pass(s, 2);
    expect(net.sockets.length).toBeGreaterThan(1);
    expect(s.link).toBe('on');
  });

  it('lost, it comes back at once into the same room, and what was asked meanwhile is answered "lost"', async () => {
    const { net, s, heard } = setUp();
    s.start();
    net.flush();
    await ask(net, s.request(CREATE));
    const code = s.room?.state.code;
    const p = s.request({ t: 'lobby.shuffle' });
    net.drop();
    expect(await p).toMatchObject({ ok: false, code: 'lost' });
    expect(s.link).toBe('lost');
    // (the room is still the player's while it is away)
    expect(s.room?.state.code).toBe(code);
    net.flush();
    expect(s.link).toBe('on');
    expect(s.room?.state.code).toBe(code);
    expect(heard.filter((m) => m.t === 'welcome')).toHaveLength(2);
    expect(heard.some((m) => m.t === 'closed')).toBe(false);
  });

  it('a server that does not answer is tried again after 1, 2, 4, 8, then every 15 s, and said out of reach', () => {
    const { w, net, s } = setUp();
    net.down = true;
    s.start();
    net.flush();
    expect(s.link).toBe('unreachable');
    const t0 = w.time.now;
    const at: number[] = [];
    let had = net.sockets.length;
    for (let i = 0; i < 50; i++) {
      net.pass(s, 1);
      if (net.sockets.length > had) at.push(Math.round((w.time.now - t0) / 1000));
      had = net.sockets.length;
    }
    expect(at).toEqual([1, 3, 7, 15, 30, 45]);
    expect(RETRY_S).toEqual([1, 2, 4, 8, 15]);
    // (the server is back: the next try is welcomed)
    net.down = false;
    net.pass(s, 15);
    expect(s.link).toBe('on');
  });

  it('asked to retry, it tries now; woken (the tab seen again), too', () => {
    const { net, s } = setUp();
    net.down = true;
    s.start();
    net.flush();
    net.pass(s, 20);
    const had = net.sockets.length;
    net.down = false;
    s.wake();
    net.flush();
    expect([s.link, net.sockets.length]).toEqual(['on', had + 1]);
  });

  it('the same player in another window: this one is told, and stops; "play here instead" takes the place back', () => {
    const who = { guest: guest('Rui', 'b') };
    const w = world('Ana');
    const a = setUp(who, w);
    a.s.start();
    a.net.flush();
    const b = setUp(who, w);
    b.s.start();
    b.net.flush();
    a.net.flush();
    expect([a.s.link, a.s.stop, b.s.link]).toEqual(['stopped', 'replaced', 'on']);
    expect(a.heard.some((m) => m.t === 'bye' && m.code === 'replaced')).toBe(true);
    a.net.pass(a.s, 30);
    expect(a.s.link).toBe('stopped');
    a.s.retry();
    a.net.flush();
    b.net.flush();
    expect([a.s.link, b.s.link, b.s.stop]).toEqual(['on', 'stopped', 'replaced']);
  });

  it('another build is told to reload, and nothing is tried again', () => {
    const w = world('Ana');
    const net = new Net(w);
    const s = new OnlineSession('ws://game.test:8787', net.open, () => ({ guest: guest('Rui', 'b') }), { ...BUILD, tuning: { ...BUILD.tuning, hash: 'other' } }, tabStore(), () => w.time.now);
    s.start();
    net.flush();
    expect([s.link, s.stop]).toEqual(['stopped', 'build']);
  });

  it('signing in keeps the room: the connection says who it is now (D61)', async () => {
    const w = world('Ana');
    let who: Who = { guest: guest('Rui', 'b') };
    const { net, s, heard } = setUp(() => who, w);
    s.start();
    net.flush();
    await ask(net, s.request(CREATE));
    const code = s.room?.state.code;
    who = { session: w.sessions[0] };
    expect(await ask(net, s.identify())).toEqual({ ok: true });
    expect([s.you?.name, s.you?.kind]).toEqual(['Ana', 'account']);
    expect(s.room?.state.code).toBe(code);
    expect(s.room?.state.members.map((m) => [m.name, m.guest])).toEqual([['Ana', false]]);
    expect(heard.some((m) => m.t === 'closed')).toBe(false);
  });

  it('the room closed while it was away: it is told so, and is in no room', async () => {
    const { net, s, heard, tab } = setUp();
    s.start();
    net.flush();
    await ask(net, s.request(CREATE));
    expect(tab.store.size).toBe(1);
    net.down = true;
    net.drop();
    // (long enough for the server to close a room nobody is in)
    net.pass(s, 200);
    expect(s.link).toBe('unreachable');
    net.down = false;
    net.pass(s, 16);
    expect(s.link).toBe('on');
    expect(s.room).toBeNull();
    expect(heard.filter((m) => m.t === 'closed')).toEqual([{ t: 'closed', code: 'restart' }]);
    expect(tab.store.size).toBe(0);
  });

  it('a room the address names is come back to with the token this tab kept (a page loaded again)', async () => {
    const w = world('Ana');
    const first = setUp({ guest: guest('Rui', 'b') }, w);
    first.s.start();
    first.net.flush();
    await ask(first.net, first.s.request(CREATE));
    const code = first.s.room?.state.code ?? '';
    // (the page is gone, with no goodbye; another one, the same tab, opens on the room's address)
    first.net.drop();
    const net = new Net(w);
    const again = new OnlineSession('ws://game.test:8787', net.open, () => ({ guest: guest('Rui', 'b') }), BUILD, first.tab, () => w.time.now);
    again.start(code);
    net.flush();
    expect([again.link, again.room?.state.code, again.room?.me]).toEqual(['on', code, first.s.room?.me]);
  });

  it('kicked, or out of a room that closed: in no room, its token forgotten', async () => {
    const w = world('Ana');
    const host = new Client(w);
    expect(host.hello({ guest: guest('Eva', 'e') })).toBe('ok');
    expect(host.ask({ t: 'room.create', options: QUICK, visibility: 'public', ranked: false })).toBe('ok');
    const { net, s, tab, heard } = setUp({ guest: guest('Rui', 'b') }, w);
    s.start();
    net.flush();
    expect(await ask(net, s.request({ t: 'room.join', code: host.state?.code ?? '' }))).toEqual({ ok: true });
    expect(tab.store.size).toBe(1);
    host.read();
    expect(host.ask({ t: 'lobby.kick', member: s.room?.me ?? -1 })).toBe('ok');
    net.flush();
    expect(s.room).toBeNull();
    expect(heard.some((m) => m.t === 'kicked')).toBe(true);
    expect(tab.store.size).toBe(0);
  });

  it('keeps the countdown by its own clock, and drops it when it is cancelled', async () => {
    const w = world('Ana');
    const { net, s } = setUp({ guest: guest('Rui', 'b') }, w);
    s.start();
    net.flush();
    await ask(net, s.request({ ...CREATE, solo: 'normal' }));
    expect(await ask(net, s.request({ t: 'lobby.start' }))).toEqual({ ok: true });
    expect(s.room?.state.state).toBe('countdown');
    expect((s.countdown ?? 0) - w.time.now).toBeGreaterThan(1000);
    expect((s.countdown ?? 0) - w.time.now).toBeLessThanOrEqual(3000);
    expect(await ask(net, s.request({ t: 'lobby.cancel' }))).toEqual({ ok: true });
    expect([s.room?.state.state, s.countdown]).toEqual(['lobby', null]);
  });

  it('the match is told to whoever listens, and its messages go out as they are', async () => {
    const w = world('Ana');
    const { net, s, heard } = setUp({ guest: guest('Rui', 'b') }, w);
    s.start();
    net.flush();
    await ask(net, s.request({ ...CREATE, solo: 'normal' }));
    await ask(net, s.request({ t: 'lobby.start' }));
    net.pass(s, 4);
    const start = heard.find((m) => m.t === 'start');
    expect(start && start.t === 'start' ? [start.seat, start.setup.teams.length] : null).toEqual([0, 2]);
    expect(s.room?.state.state).toBe('match');
    s.send({ t: 'loaded' });
    net.flush();
    expect(s.link).toBe('on');
  });

  it('going back to the first page says goodbye: the room is left, the connection closed', async () => {
    const { w, net, s } = setUp();
    s.start();
    net.flush();
    await ask(net, s.request(CREATE));
    const code = s.room?.state.code ?? '';
    s.end();
    expect([s.link, s.room, s.you]).toEqual(['off', null, null]);
    // (nobody is in the room: another player cannot find it once the server has closed it)
    w.wait(120_000, 1000);
    const other = new Client(w);
    other.hello({ guest: guest('Eva', 'e') });
    expect(other.ask({ t: 'room.join', code })).toBe('no-room');
    net.pass(s, 30);
    expect(net.sockets).toHaveLength(1);
  });

  it("a guest's key is 128 random bits, as 32 hex digits", () => {
    expect(guestKey(new Uint8Array(16).fill(0xab))).toBe(key('ab').slice(0, 32));
    expect(guestKey(Uint8Array.from({ length: 16 }, (_, i) => i))).toBe('000102030405060708090a0b0c0d0e0f');
  });

  it('knows no screen, no socket of the browser and no timer of the page', () => {
    const code = readFileSync('src/net/onlineSession.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code.match(/\b(document|window|location|sessionStorage|localStorage|WebSocket|setTimeout|setInterval|performance)\b/)).toBeNull();
  });
});

describe('the online side: the list of rooms and the block list (P3)', () => {
  it('watches the list of rooms: the server pushes it with the counts, and again on a new connection', () => {
    const w = world('Ana');
    const { net, s, changes } = setUp({ guest: guest('Rui', 'b') }, w);
    s.start();
    net.flush();
    expect(s.rooms).toBeNull();
    s.watchRooms(true);
    net.flush();
    expect(s.rooms).toMatchObject({ list: [], online: 1, waiting: 0 });
    // (someone makes a public room: it comes by itself, within the server's two seconds)
    const other = new Client(w);
    other.hello({ session: w.sessions[0] });
    expect(other.ask({ t: 'room.create', options: QUICK, visibility: 'public', ranked: false })).toBe('ok');
    const before = changes.n;
    net.pass(s, 3);
    expect(s.rooms).toMatchObject({ online: 2, waiting: 1 });
    expect(s.rooms?.list[0]).toMatchObject({ code: other.state?.code, host: { name: 'Ana' } });
    expect(changes.n).toBeGreaterThan(before);
    // (the connection drops and comes back: it is watched again, with nothing asked of the page)
    net.drop();
    net.pass(s, 3);
    expect(s.link).toBe('on');
    expect(s.rooms).toMatchObject({ online: 2, waiting: 1 });
    // (no more: the list is forgotten, and nothing more comes)
    s.watchRooms(false);
    net.flush();
    expect(s.rooms).toBeNull();
    expect(other.ask({ t: 'room.leave' })).toBe('ok');
    net.pass(s, 3);
    expect(s.rooms).toBeNull();
  });

  it('tells the server the names it blocks, now and on every connection: Quick Match keeps the two apart', async () => {
    const w = world('Ana');
    const { net, s } = setUp({ guest: guest('Rui', 'b') }, w);
    s.setBlocks(['Ana']);
    s.start();
    net.flush();
    const ana = new Client(w);
    ana.hello({ session: w.sessions[0] });
    expect(ana.ask({ t: 'room.quick', ranked: false })).toBe('ok');
    expect(await ask(net, s.request({ t: 'room.quick', ranked: false }))).toEqual({ ok: true });
    expect(s.room?.state.code).not.toBe(ana.state?.code);
    expect(s.room?.state).toMatchObject({ auto: true, host: s.room?.me });
    expect(await ask(net, s.request({ t: 'room.leave' }))).toEqual({ ok: true });
    // (a new connection, the block taken back meanwhile: Ana's room it is)
    net.drop();
    s.setBlocks([]);
    net.pass(s, 3);
    expect(await ask(net, s.request({ t: 'room.quick', ranked: false }))).toEqual({ ok: true });
    expect(s.room?.state.code).toBe(ana.state?.code);
  });

  it('an account with no online match yet is told so', () => {
    const w = world('Ana');
    const { net, s } = setUp({ session: w.sessions[0] }, w);
    s.start();
    net.flush();
    expect(s.you?.first).toBe(true);
    expect(s.limits).toMatchObject({ quickBugs: 3, quickTurnSeconds: 30, quickWind: 1, quickBoxes: 1, quickLevels: 0 });
  });
});
