import { describe, expect, it } from 'vitest';
import { classesOf } from '../src/game/classes';
import { specialsOf } from '../src/game/weapons';
import { lobbyProblem } from '../src/net/lobby';
import { PROTOCOL2, type ToClient2Of } from '../src/net/protocol2';
import { createRng } from '../src/terrain/noise';
import { Bucket, LIMITS, ROOM_MS, Window } from '../server/limits';
import { BUILD, Client, guest, idle, key, makeRoom, pair, startMatch, world } from './helpers/online';

describe('online: the limits', () => {
  it('a bucket gives so many a second, and at most its burst at once', () => {
    const b = new Bucket(5, 10, 0);
    expect(Array.from({ length: 12 }, () => b.take(0)).filter(Boolean).length).toBe(10);
    expect(b.take(100)).toBe(false);
    expect(b.take(200)).toBe(true);
    expect(b.take(200)).toBe(false);
    // (a long rest fills it, no further)
    expect(Array.from({ length: 30 }, () => b.take(60_000)).filter(Boolean).length).toBe(10);
  });

  it('a window counts what happened in its time, by key', () => {
    const w = new Window(2, 1000);
    w.add('a', 0);
    w.add('a', 500);
    expect([w.full('a', 600), w.full('b', 600)]).toEqual([true, false]);
    expect(w.full('a', 1001)).toBe(false);
    w.add('a', 1001);
    expect(w.full('a', 1400)).toBe(true);
    w.sweep(5000);
    expect(w.full('a', 5000)).toBe(false);
  });
});

describe('online: the connection', () => {
  it('hello says who a connection is: a guest by its key and name, an account by its session', () => {
    const w = world('Ana');
    const g = new Client(w);
    expect(g.hello({ guest: guest('Rui', 'b') })).toBe('ok');
    expect(g.you).toEqual({ kind: 'guest', id: 0, name: 'Rui', confirmed: false });
    const welcome = g.got.find((m): m is ToClient2Of<'welcome'> => m.t === 'welcome');
    expect(welcome?.time).toBe(w.time.now);
    expect(welcome?.limits).toMatchObject({ message: 16 * 1024, pingMs: 15_000, countdownMs: 3000 });
    expect(welcome).not.toHaveProperty('room');
    const a = new Client(w);
    expect(a.hello({ session: w.sessions[0] })).toBe('ok');
    expect(a.you).toEqual({ first: true, kind: 'account', id: w.users[0].id, name: 'Ana', level: 1, confirmed: true });
    // (once: who it is does not change by saying hello again)
    expect(a.hello({ guest: guest('Zed', 'c') })).toBe('state');
  });

  it('another protocol, another build, or anything before hello: told why, and closed', () => {
    const w = world();
    const old = new Client(w);
    expect(old.hello({ guest: guest('Rui', 'b') }, undefined, { protocol: PROTOCOL2 + 1 })).toBe('none');
    expect([old.byes, old.wire.closed]).toEqual([['protocol'], true]);
    const other = new Client(w);
    other.hello({ guest: guest('Rui', 'b') }, undefined, { build: { ...BUILD, tuning: { version: BUILD.tuning.version, hash: 'another' } } });
    expect([other.byes, other.wire.closed]).toEqual([['build'], true]);
    // (the build's own id may differ: a fix that changes nothing of the game)
    const patched = new Client(w);
    expect(patched.hello({ guest: guest('Rui', 'b') }, undefined, { build: { ...BUILD, id: 'another' } })).toBe('ok');
    const rude = new Client(w);
    expect(rude.ask({ t: 'room.join', code: 'K7QF' })).toBe('none');
    expect([rude.byes, rude.wire.closed]).toEqual([['protocol'], true]);
    const junk = new Client(w);
    junk.raw('{"t":"hello"}');
    expect(junk.byes).toEqual(['protocol']);
    expect(w.online.connections).toBe(1);
  });

  it('a session that has ended, a guest named as an account: refused, and it may say hello again', () => {
    const w = world('Ana');
    w.store.endSession(w.sessions[0]);
    const a = new Client(w);
    expect(a.hello({ session: w.sessions[0] })).toBe('session');
    expect(a.wire.closed).toBe(false);
    // (a guest may not pass for an account: D8)
    expect(a.hello({ guest: guest('ana', 'a') })).toBe('name-taken');
    expect(a.hello({ guest: guest('Rui', 'a') })).toBe('ok');
    expect(a.you?.kind).toBe('guest');
    // (a session that has ended, with a guest to go on as: a guest, and told)
    const b = new Client(w);
    expect(b.hello({ session: w.sessions[0], guest: guest('Eva', 'b') })).toBe('ok');
    expect([b.you?.kind, b.notices]).toEqual(['guest', ['session']]);
  });

  it('no hello in five seconds: closed', () => {
    const w = world();
    const c = new Client(w);
    w.wait(4900);
    expect(c.wire.closed).toBe(false);
    w.wait(200);
    c.read();
    expect([c.byes, c.wire.closed]).toEqual([['idle'], true]);
    expect(w.online.connections).toBe(0);
  });

  it('the server pings; a connection that answers stays, one that is silent for 45 s is closed', () => {
    const w = world();
    const c = new Client(w);
    const d = new Client(w);
    c.hello({ guest: guest('Rui', 'b') });
    d.hello({ guest: guest('Eva', 'c') });
    w.wait(LIMITS.pingMs);
    expect(c.read().filter((m) => m.t === 'ping')).toEqual([{ t: 'ping', n: 1 }]);
    idle(w, [c], 120_000);
    expect(c.wire.closed).toBe(false);
    expect(d.wire.closed).toBe(true);
    expect(d.wire.inbox.filter((m) => m.t === 'bye')).toEqual([{ t: 'bye', code: 'idle', message: 'no answer' }]);
    expect(c.got.filter((m) => m.t === 'ping').length).toBeGreaterThanOrEqual(8);
  });

  it('one live connection an identity: a newer one replaces the older, and takes its place in its room', () => {
    const w = world('Ana');
    const a = new Client(w);
    a.hello({ guest: guest('Rui', 'b') });
    const code = makeRoom(a);
    const a2 = new Client(w);
    expect(a2.hello({ guest: guest('Rui', 'b') })).toBe('ok');
    a.read();
    expect([a.byes, a.wire.closed]).toEqual([['replaced'], true]);
    expect([a2.state?.code, a2.me, a2.token]).toEqual([code, 0, a.token]);
    expect(a2.state?.members.map((m) => m.here)).toEqual([true]);
    expect(w.online.rooms.get(code)?.here).toBe(1);
    // (the same for an account, on any connection)
    const s = new Client(w);
    const s2 = new Client(w);
    s.hello({ session: w.sessions[0] });
    s2.hello({ session: w.sessions[0] });
    s.read();
    expect(s.byes).toEqual(['replaced']);
    expect(w.online.connections).toBe(2);
  });

  it('bye leaves the online side, and the room with it', () => {
    const { w, a, b, code } = pair();
    b.tell({ t: 'bye' });
    a.read();
    expect(b.wire.closed).toBe(true);
    expect(a.state?.members.map((m) => m.name)).toEqual(['Ana']);
    a.tell({ t: 'bye' });
    expect(w.online.rooms.has(code)).toBe(false);
    expect(w.online.connections).toBe(0);
  });
});

describe('online: what a client may send', () => {
  it('malformed and oversized input never throws; what has a number is answered', () => {
    const w = world();
    const c = new Client(w);
    c.hello({ guest: guest('Rui', 'b') });
    const junk = ['', 'x', '[]', 'null', '{}', '{"t":1}', '{"t":"nope","n":3}', '{"t":"lobby.pick","n":4,"species":"dragon"}', '{"t":"room.create","n":5,"options":{"bugs":99},"visibility":"public","ranked":false}', '{"t":"lobby.slot","n":6,"slot":9,"set":"open"}', '{"t":"inputs","from":3,"upTo":1,"changes":[]}', '{"t":"room.join","n":-1,"code":"K7QF"}', JSON.stringify({ t: 'say', n: 7, line: 'x'.repeat(20_000) }), 'x'.repeat(300_000)];
    for (const j of junk) expect(() => c.raw(j)).not.toThrow();
    expect([3, 4, 5, 6].map((n) => c.answers.get(n))).toEqual([3, 4, 5, 6].map((n) => ({ t: 'no', n, code: 'bad', message: 'not understood' })));
    expect(c.answers.has(7)).toBe(false);
    expect(c.wire.closed).toBe(false);
    expect(makeRoom(c)).not.toBe('');
  });

  it('anything at all, from members and strangers, in any state: the server goes on and the room stays sound', () => {
    const { w, a, b, code } = pair({ teams: 3 });
    const c = new Client(w);
    c.hello({ guest: guest('Zed', 'c') });
    const rng = createRng(2024);
    const pick = <T>(list: readonly T[]): T => list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
    const types = ['rooms.watch', 'room.create', 'room.quick', 'room.join', 'lobby.options', 'lobby.shuffle', 'lobby.visibility', 'lobby.ranked', 'lobby.slot', 'lobby.sit', 'lobby.swap', 'lobby.pick', 'lobby.ready', 'lobby.warm', 'lobby.start', 'lobby.cancel', 'lobby.kick', 'lobby.host', 'lobby.invite', 'lobby.back', 'lobby.solo', 'lobby.casual', 'here', 'invite.seen', 'say', 'inputs', 'check', 'hold', 'loaded', 'pong', 'nope'];
    const values: unknown[] = [0, 1, 2, 3, -1, 1.5, 99_999_999, 'ant', 'spider', 'bee', 'open', 'closed', 'public', 'private', 'microwave', code, 'K7QF', true, false, null, [], {}, { computer: 'hard' }, { scenario: 'desk' }, { bugs: 2 }, { bugs: 0 }, ['plain'], [[0, {}]], 'reading', 15, 30];
    const fields = ['on', 'options', 'visibility', 'ranked', 'solo', 'code', 'slot', 'set', 'a', 'b', 'species', 'special', 'classes', 'names', 'rev', 'member', 'user', 'line', 'how', 'from', 'upTo', 'changes', 'tick', 'digest', 'why', 'left', 'locked', 'invites'];
    for (let k = 0; k < 900; k++) {
      const m: Record<string, unknown> = { t: pick(types), n: k };
      for (let f = 0; f < 4; f++) m[pick(fields)] = pick(values);
      const who = pick([a, b, c]);
      if (who.wire.closed) continue;
      expect(() => who.raw(JSON.stringify(m)), JSON.stringify(m)).not.toThrow();
      w.wait(300);
      for (const q of [a, b, c]) if (!q.wire.closed) q.read();
      for (const r of w.online.rooms.values()) expect(lobbyProblem(r.lobby), JSON.stringify(m)).toBeNull();
    }
    expect(w.online.connections).toBeGreaterThan(0);
  }, 120_000);

  it('too many messages: closed with flood; too many requests of the lobby: refused with flood', () => {
    const w = world();
    const c = new Client(w);
    c.hello({ guest: guest('Rui', 'b') });
    c.pace = 0;
    const asked = Array.from({ length: LIMITS.lobbyBurst + 2 }, () => c.ask({ t: 'here' }));
    expect(asked.filter((x) => x === 'not-member').length).toBe(LIMITS.lobbyBurst);
    expect(asked.slice(LIMITS.lobbyBurst)).toEqual(['flood', 'flood']);
    expect(c.wire.closed).toBe(false);
    // (a moment later it may ask again)
    w.wait(1000);
    expect(c.ask({ t: 'here' })).toBe('not-member');
    for (let k = 0; k < LIMITS.burst + 1 && !c.wire.closed; k++) c.raw('{"t":"pong"}');
    expect([c.byes, c.wire.closed]).toEqual([['flood'], true]);
  });

  it('the caps: connections an address, rooms on the server, rooms made a minute, matches in play', () => {
    const w = world();
    const same = Array.from({ length: 9 }, () => new Client(w, '9.9.9.9'));
    same[8].read();
    expect(same.map((c) => c.wire.closed)).toEqual([false, false, false, false, false, false, false, false, true]);
    expect(same[8].byes).toEqual(['full']);
    // (rooms made: six a minute from one address)
    const c = same[0];
    c.hello({ guest: guest('Rui', 'b') });
    for (let k = 0; k < LIMITS.createMinute; k++) {
      makeRoom(c);
      expect(c.ask({ t: 'room.leave' })).toBe('ok');
    }
    expect(c.ask({ t: 'room.create', options: {}, visibility: 'public', ranked: false })).toBe('flood');
    expect(w.online.size).toBe(0);
    idle(w, [c], 61_000);
    makeRoom(c);
    // (the server's own caps are its settings)
    expect(w.online.config.set('limits.rooms', 1)).toBeNull();
    const d = new Client(w);
    d.hello({ guest: guest('Eva', 'c') });
    expect(d.ask({ t: 'room.create', options: {}, visibility: 'public', ranked: false })).toBe('full');
    expect(w.online.config.set('limits.rooms', null)).toBeNull();
    expect(w.online.config.set('limits.matches', 1)).toBeNull();
    expect(c.ask({ t: 'room.leave' })).toBe('ok');
    makeRoom(c, {}, { solo: 'easy' });
    makeRoom(d, {}, { solo: 'easy' });
    expect(c.ask({ t: 'lobby.start' })).toBe('ok');
    expect(d.ask({ t: 'lobby.start' })).toBe('ok');
    w.wait(3100);
    expect(w.online.matches).toBe(2);
    const e = new Client(w);
    e.hello({ guest: guest('Zed', 'd') });
    makeRoom(e, {}, { solo: 'easy' });
    expect(e.ask({ t: 'lobby.start' })).toBe('full');
  });
});

describe('online: rooms', () => {
  it('a room is made with what was asked, its seed the server\'s; its maker is told the room and a token, once', () => {
    const w = world();
    const a = new Client(w);
    a.hello({ guest: guest('Rui', 'b') });
    expect(a.ask({ t: 'room.create', options: { scenario: 'desk', teams: 3, bugs: 2, turnSeconds: 45, wind: 0.5, boxes: false, levels: false }, visibility: 'friends', ranked: false })).toBe('ok');
    const room = a.got.find((m): m is ToClient2Of<'room'> => m.t === 'room');
    expect(room).toMatchObject({ t: 'room', rev: 1, you: 0 });
    expect(room?.token).toMatch(/^[A-Za-z0-9._-]{8,64}$/);
    expect(a.state).toMatchObject({ state: 'lobby', host: 0, auto: false, ranked: false, rated: { on: false }, visibility: 'friends', locked: false, mode: 'ffa', options: { scenario: 'desk', seed: 100, bugs: 2, turnSeconds: 45, wind: 0.5, boxes: false, levels: false } });
    expect(a.state?.slots.map((s) => s.state)).toEqual(['player', 'open', 'open', 'closed']);
    expect(a.state?.members).toEqual([{ id: 0, name: 'Rui', guest: true, here: true, at: 'lobby', role: 'player' }]);
    // (options out of their lists never reach the lobby)
    const b = new Client(w);
    b.hello({ guest: guest('Eva', 'c') });
    expect(b.ask({ t: 'room.create', options: { turnSeconds: 17 }, visibility: 'public', ranked: false })).toBe('bad');
    expect(b.ask({ t: 'room.create', options: { seed: 5 } as never, visibility: 'public', ranked: false })).toBe('ok');
    expect(b.state?.options.seed).toBe(101);
  });

  it('joining: by its code, into the first open seat; refused when there is no such room, it is full, locked, or one is in a room already', () => {
    const { w, a, b, code } = pair({ teams: 3 });
    expect([b.me, b.slot?.side]).toEqual([1, 1]);
    expect(a.state?.members.map((m) => m.name)).toEqual(['Ana', 'Rui']);
    const c = new Client(w);
    c.hello({ session: w.sessions[1] });
    expect(c.ask({ t: 'room.join', code: 'ZZZZ' })).toBe('no-room');
    expect(a.ask({ t: 'lobby.visibility', locked: true })).toBe('ok');
    expect(c.ask({ t: 'room.join', code })).toBe('room-locked');
    expect(a.ask({ t: 'lobby.visibility', locked: false, visibility: 'private' })).toBe('ok');
    expect(c.ask({ t: 'room.join', code })).toBe('ok');
    expect([c.me, c.slot?.side, c.rev]).toEqual([2, 2, a.read() && a.rev]);
    // (a fourth: no seat, and no watching yet)
    const d = new Client(w);
    d.hello({ guest: guest('Zed', 'd') });
    expect(d.ask({ t: 'room.join', code })).toBe('room-full');
    // (one room a connection; its own room again: told it again)
    expect(c.ask({ t: 'room.join', code: 'ZZZZ' })).toBe('in-room');
    expect(c.ask({ t: 'room.create', options: {}, visibility: 'public', ranked: false })).toBe('in-room');
    expect(c.ask({ t: 'room.join', code })).toBe('ok');
    expect(c.got.filter((m) => m.t === 'room').length).toBe(2);
  });

  it('guessing codes: ten joins that fail in a minute, then refused for a minute', () => {
    const w = world();
    const c = new Client(w);
    c.hello({ guest: guest('Rui', 'b') });
    c.pace = 1000;
    expect(Array.from({ length: LIMITS.joinFails }, () => c.ask({ t: 'room.join', code: 'ZZZZ' })).every((x) => x === 'no-room')).toBe(true);
    expect(c.ask({ t: 'room.join', code: 'ZZZZ' })).toBe('flood');
    // (the address is counted too: another connection from it)
    const d = new Client(w, c.address);
    d.hello({ guest: guest('Eva', 'c') });
    expect(d.ask({ t: 'room.join', code: 'ZZZZ' })).toBe('flood');
    idle(w, [c, d], 61_000);
    expect(c.ask({ t: 'room.join', code: 'ZZZZ' })).toBe('no-room');
  });

  it('the list: public rooms in their lobby with an open seat and someone in them', () => {
    const { w, a, b, code } = pair({ teams: 3 });
    expect(w.online.listed()).toEqual([{ code, host: { name: 'Ana' }, scenario: 'microwave', mode: 'ffa', players: [2, 3], computers: 0, bugs: 1, turnSeconds: 15, ranked: false, since: w.online.rooms.get(code)?.madeAt }]);
    expect(a.ask({ t: 'lobby.slot', slot: 2, set: { computer: 'easy' } })).toBe('ok');
    expect(w.online.listed()).toEqual([]);
    expect(a.ask({ t: 'lobby.slot', slot: 2, set: 'open' })).toBe('ok');
    expect(w.online.listed().map((r) => r.code)).toEqual([code]);
    for (const [change, listed] of [[{ visibility: 'private' }, false], [{ visibility: 'friends' }, false], [{ visibility: 'public' }, true], [{ locked: true }, false], [{ locked: false }, true]] as const) {
      expect(a.ask({ t: 'lobby.visibility', ...change })).toBe('ok');
      expect(w.online.listed().length === 1).toBe(listed);
    }
    // (nobody connected: not listed)
    a.drop();
    b.drop();
    expect(w.online.listed()).toEqual([]);
  });
});

describe('online: the lobby', () => {
  it('every refusal has its code', () => {
    const { w, a, b, code } = pair({ teams: 3 });
    const c = new Client(w);
    c.hello({ guest: guest('Zed', 'c') });
    // (what only the host may)
    for (const m of [{ t: 'lobby.options', options: { bugs: 2 } }, { t: 'lobby.shuffle' }, { t: 'lobby.visibility', locked: true }, { t: 'lobby.slot', slot: 2, set: 'closed' }, { t: 'lobby.swap', a: 0, b: 1 }, { t: 'lobby.kick', member: 0 }, { t: 'lobby.host', member: 1 }, { t: 'lobby.cancel' }, { t: 'lobby.start' }] as const) expect(b.ask(m), m.t).toBe('not-host');
    // (what only a member may)
    for (const m of [{ t: 'lobby.ready', on: true }, { t: 'room.leave' }, { t: 'here' }, { t: 'lobby.back' }, { t: 'lobby.pick', species: 'ant' }] as const) expect(c.ask(m), m.t).toBe('not-member');
    // (invites are an account's, to its friends; what a guest says of one it never had is taken and comes to nothing)
    expect(c.ask({ t: 'lobby.invite', user: 'Eva' })).toBe('guest');
    expect(a.ask({ t: 'lobby.invite', user: 'Eva' })).toBe('not-friend');
    expect(c.ask({ t: 'invite.seen', code, how: 'seen' })).toBe('ok');
    // (a ranked room is not a guest's to make, nor one with a guest in it to turn into)
    expect(c.ask({ t: 'room.create', options: {}, visibility: 'public', ranked: true })).toBe('room-ranked');
    expect(a.ask({ t: 'lobby.ranked', on: true })).toBe('ranked-teams');
    expect(a.ask({ t: 'lobby.solo' })).toBe('not-auto');
    expect(a.ask({ t: 'lobby.casual' })).toBe('not-auto');
    // (Start: an empty seat, then a player not ready)
    expect(a.ask({ t: 'lobby.start' })).toBe('start-open');
    expect([...a.answers.values()].pop()).toMatchObject({ t: 'no', code: 'start-open', slot: 2 });
    expect(a.ask({ t: 'lobby.cancel' })).toBe('state');
    // (seats)
    expect(a.ask({ t: 'lobby.slot', slot: 1, set: 'closed' })).toBe('seated');
    expect(a.ask({ t: 'lobby.sit', slot: 1 })).toBe('slot');
    expect(a.ask({ t: 'lobby.pick', slot: 2, species: 'ant' })).toBe('not-yours');
    expect(a.ask({ t: 'lobby.slot', slot: 2, set: 'closed' })).toBe('ok');
    expect(a.what).toEqual(['teams']);
    expect(a.ask({ t: 'lobby.swap', a: 0, b: 2 })).toBe('slot');
    expect(a.ask({ t: 'lobby.start' })).toBe('start-ready');
    // (members)
    expect(a.ask({ t: 'lobby.kick', member: 0 })).toBe('self');
    expect(a.ask({ t: 'lobby.kick', member: 9 })).toBe('member');
    expect(a.ask({ t: 'lobby.host', member: 0 })).toBe('self');
    expect(a.ask({ t: 'lobby.host', member: 9 })).toBe('member');
    // (picks: what its creature has)
    expect(a.ask({ t: 'lobby.pick', species: 'ant' })).toBe('ok');
    expect(a.ask({ t: 'lobby.pick', special: specialsOf('spider')[0].id })).toBe('special');
    expect(a.ask({ t: 'lobby.pick', classes: [classesOf('spider')[0].id] })).toBe('classes');
    expect(a.ask({ t: 'lobby.pick', classes: [classesOf('ant')[0].id, classesOf('ant')[0].id] })).toBe('classes');
    // (the map: one change in two seconds)
    expect(a.ask({ t: 'lobby.shuffle' })).toBe('ok');
    expect(a.what).toEqual(['seed']);
    expect(a.ask({ t: 'lobby.shuffle' })).toBe('flood');
    expect(a.ask({ t: 'lobby.options', options: { scenario: 'desk' } })).toBe('flood');
    // (in the countdown nothing changes but Ready taken back, and Cancel)
    startMatchUpToCountdown(a, b);
    for (const m of [{ t: 'lobby.options', options: { bugs: 2 } }, { t: 'lobby.kick', member: 1 }, { t: 'lobby.pick', species: 'bee' }, { t: 'lobby.start' }, { t: 'lobby.visibility', locked: true }] as const) expect(a.ask(m), m.t).toBe('state');
    expect(b.ask({ t: 'lobby.ready', on: true })).toBe('state');
    expect(c.ask({ t: 'room.join', code })).toBe('room-full');
    expect(a.ask({ t: 'lobby.cancel' })).toBe('ok');
    expect([a.state?.state, a.countdowns.pop()]).toEqual(['lobby', null]);
    // (nothing of this broke the room)
    expect(lobbyProblem(w.online.rooms.get(code)?.lobby as never)).toBeNull();
  });

  it('the host changes the options and the seats; everyone is told what changed, and Ready is taken back', () => {
    const { a, b } = pair({ teams: 3 });
    expect(b.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    a.read();
    expect(a.state?.slots[1].ready).toBe(true);
    const seed = a.state?.options.seed;
    expect(a.ask({ t: 'lobby.options', options: { scenario: 'fridge', turnSeconds: 45 } })).toBe('ok');
    b.read();
    expect(b.what).toEqual(['scenario', 'turnSeconds']);
    expect(b.state?.options).toMatchObject({ scenario: 'fridge', turnSeconds: 45 });
    expect(b.state?.options.seed).not.toBe(seed);
    expect(b.state?.slots[1].ready).toBe(false);
    // (the map's revision is told: a client says when it has that map ready, which is only shown)
    expect(b.ask({ t: 'lobby.warm', rev: b.rev })).toBe('ok');
    a.read();
    expect(a.state?.slots.map((s) => s.warm)).toEqual([false, true, false, false]);
    // (a seat moved to; two seats swapped; the role passed on)
    expect(b.ask({ t: 'lobby.sit', slot: 2 })).toBe('ok');
    expect(b.state?.slots.map((s) => s.state)).toEqual(['player', 'open', 'player', 'closed']);
    expect(a.ask({ t: 'lobby.swap', a: 0, b: 2 })).toBe('ok');
    expect(a.state?.slots.map((s) => s.member)).toEqual([1, undefined, 0, undefined]);
    expect(a.ask({ t: 'lobby.host', member: 1 })).toBe('ok');
    b.read();
    expect([a.state?.host, b.state?.host]).toEqual([1, 1]);
    expect(a.ask({ t: 'lobby.start' })).toBe('not-host');
    expect(b.ask({ t: 'lobby.slot', slot: 1, set: { computer: 'normal' } })).toBe('ok');
    // (the host needs no Ready of its own: the other does)
    expect(b.ask({ t: 'lobby.start' })).toBe('start-ready');
    expect(a.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    expect(b.ask({ t: 'lobby.start' })).toBe('ok');
    // ("wait": Ready taken back stops the countdown)
    expect(a.ask({ t: 'lobby.ready', on: false })).toBe('ok');
    b.read();
    expect([b.state?.state, b.countdowns.length, b.countdowns.pop()]).toEqual(['lobby', 2, null]);
  });

  it('the host leaves: in the lobby and in the countdown the role passes on, and the room goes on; the last to leave closes it', () => {
    const { w, a, b, code } = pair({ teams: 3 });
    const c = new Client(w);
    c.hello({ session: w.sessions[1] });
    expect(c.ask({ t: 'room.join', code })).toBe('ok');
    // (accounts before guests: Eva, who came last, not Rui)
    expect(a.ask({ t: 'room.leave' })).toBe('ok');
    b.read();
    c.read();
    expect([b.state?.host, c.state?.host]).toEqual([2, 2]);
    expect(b.state?.slots.map((s) => s.state)).toEqual(['open', 'player', 'player', 'closed']);
    expect(a.got.filter((m) => m.t === 'closed' || m.t === 'kicked')).toEqual([]);
    // (in the countdown: it is cancelled)
    expect(c.ask({ t: 'lobby.slot', slot: 0, set: 'closed' })).toBe('ok');
    startMatchUpToCountdown(c, b);
    expect(b.state?.state).toBe('countdown');
    expect(c.ask({ t: 'room.leave' })).toBe('ok');
    b.read();
    expect([b.state?.state, b.state?.host, b.countdowns.pop()]).toEqual(['lobby', 1, null]);
    w.wait(5000);
    b.read();
    expect([b.state?.state, b.starts.length]).toEqual(['lobby', 0]);
    expect(b.ask({ t: 'room.leave' })).toBe('ok');
    expect(w.online.rooms.has(code)).toBe(false);
    expect(b.ask({ t: 'room.join', code })).toBe('no-room');
  });

  it('kick: only the host, only in the lobby; the one removed is told, and may not come back; guests from one address with new keys, twice, and that address no more', () => {
    const { w, a, b, code } = pair({ teams: 3 });
    expect(a.ask({ t: 'lobby.kick', member: 1 })).toBe('ok');
    b.read();
    expect([b.kicked, b.state]).toEqual([true, null]);
    expect(a.state?.members.map((m) => m.name)).toEqual(['Ana']);
    expect(a.state?.slots[1].state).toBe('open');
    expect(b.ask({ t: 'room.join', code })).toBe('kicked');
    expect(b.ask({ t: 'lobby.ready', on: true })).toBe('not-member');
    expect(w.log.some((l) => l.startsWith('[kick]') && l.includes('Rui'))).toBe(true);
    // (it may make its own room: it is out of this one)
    expect(makeRoom(b)).not.toBe(code);
    // (the same guest with a new key, from its address: in, once)
    const b2 = new Client(w, b.address);
    b2.hello({ guest: guest('Rui2', 'c') });
    expect(b2.ask({ t: 'room.join', code })).toBe('ok');
    expect(a.read() && a.ask({ t: 'lobby.kick', member: b2.me })).toBe('ok');
    const b3 = new Client(w, b.address);
    b3.hello({ guest: guest('Rui3', 'd') });
    expect(b3.ask({ t: 'room.join', code })).toBe('kicked');
    // (an account from that address may join: two players in one house share it; and a guest from elsewhere)
    const e = new Client(w, b.address);
    e.hello({ session: w.sessions[1] });
    expect(e.ask({ t: 'room.join', code })).toBe('ok');
    const f = new Client(w);
    f.hello({ guest: guest('Zed', 'e') });
    expect(f.ask({ t: 'room.join', code })).toBe('ok');
    // (an account removed is out by its account, wherever it comes from)
    expect(a.read() && a.ask({ t: 'lobby.kick', member: e.me })).toBe('ok');
    const e2 = new Client(w);
    e2.hello({ session: w.sessions[1] });
    e.read();
    expect(e.byes).toEqual(['replaced']);
    expect(e2.ask({ t: 'room.join', code })).toBe('kicked');
  });

  it('a guest signs in while in a room (identify): the seat is kept, the name and the kind change, Ready is taken back', () => {
    const { w, a, b, code } = pair({ teams: 3 });
    expect(b.ask({ t: 'lobby.pick', species: 'bee' })).toBe('ok');
    expect(b.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    expect(b.ask({ t: 'identify', session: w.sessions[1] })).toBe('ok');
    a.read();
    expect(b.you).toMatchObject({ kind: 'account', name: 'Eva', confirmed: true });
    expect(a.state?.members[1]).toMatchObject({ id: 1, name: 'Eva', guest: false, here: true });
    expect(a.state?.slots[1]).toMatchObject({ state: 'player', member: 1, species: 'bee', ready: false });
    // (it is that account now: found in its room by it, from any connection)
    b.drop();
    const b2 = new Client(w);
    expect(b2.hello({ session: w.sessions[1] })).toBe('ok');
    expect([b2.state?.code, b2.me]).toEqual([code, 1]);
    // (a session that has ended is nobody; a guest's name that is an account's is not taken)
    expect(b2.ask({ t: 'identify', session: 'nobody' })).toBe('session');
    expect(b2.ask({ t: 'identify', guest: guest('Ana', 'f') })).toBe('name-taken');
    // (an account goes on as a guest: the seat kept, as a guest)
    expect(b2.ask({ t: 'identify', guest: guest('Rita', 'f') })).toBe('ok');
    a.read();
    expect(a.state?.members[1]).toMatchObject({ id: 1, name: 'Rita', guest: true });
    expect(b2.you?.kind).toBe('guest');
  });

  it('identify runs the join\'s checks again: an account removed from the room, or seated in it, or in another room, is refused, and the guest stays seated', () => {
    const { w, a, b, code } = pair({ teams: 3 });
    // (Eva, an account, is removed; she comes back as a guest and tries to sign in)
    const e = new Client(w);
    e.hello({ session: w.sessions[1] });
    expect(e.ask({ t: 'room.join', code })).toBe('ok');
    expect(a.read() && a.ask({ t: 'lobby.kick', member: e.me })).toBe('ok');
    expect(e.read() && e.ask({ t: 'identify', guest: guest('Zed', 'e') })).toBe('ok');
    expect(e.ask({ t: 'room.join', code })).toBe('ok');
    expect(e.ask({ t: 'identify', session: w.sessions[1] })).toBe('kicked');
    a.read();
    expect(a.state?.members.map((m) => [m.name, m.guest])).toEqual([['Ana', false], ['Rui', true], ['Zed', true]]);
    expect(e.you?.kind).toBe('guest');
    // (an account that is in this room already; one that is in another)
    expect(b.ask({ t: 'identify', session: w.sessions[0] })).toBe('seated');
    expect(a.wire.closed).toBe(false);
    expect(e.ask({ t: 'room.leave' })).toBe('ok');
    expect(e.ask({ t: 'identify', session: w.sessions[1] })).toBe('ok');
    makeRoom(e);
    const g = new Client(w);
    g.hello({ guest: guest('Gil', 'f') });
    expect(g.ask({ t: 'room.join', code })).toBe('ok');
    expect(g.ask({ t: 'identify', session: w.sessions[1] })).toBe('seated');
    expect(e.wire.closed).toBe(false);
  });

  it('what a member is sent never holds what is another\'s: no session, no token, no key, no account id, no email', () => {
    const { w, a, b, code } = pair({ teams: 3 });
    const c = new Client(w);
    c.hello({ session: w.sessions[1] });
    c.ask({ t: 'room.join', code });
    a.ask({ t: 'lobby.pick', species: 'spider' });
    b.ask({ t: 'lobby.pick', species: 'bee', names: ['Zum'] });
    a.ask({ t: 'lobby.kick', member: 2 });
    a.ask({ t: 'lobby.slot', slot: 2, set: 'closed' });
    startMatch(w, a, [b]);
    b.read();
    const sent = JSON.stringify(b.got);
    for (const secret of [w.sessions[0], w.sessions[1], a.token, c.token, key('b'), 'a:1', 'g:', '@example.pt', '"key"', '"kicked"', '"hostLocked"', '"cfg"', '"confirmed":true']) expect(sent.includes(secret), secret).toBe(false);
    expect(sent.includes(b.token)).toBe(true);
    // (every room message is the view of the one it is sent to: each is told which member it is)
    expect(b.got.filter((m): m is ToClient2Of<'room'> => m.t === 'room').map((m) => m.you)).toEqual([1]);
    expect(a.got.filter((m): m is ToClient2Of<'room'> => m.t === 'room').map((m) => m.you)).toEqual([0]);
    expect(JSON.stringify(a.got).includes(b.token)).toBe(false);
  });
});

describe('online: the room\'s clocks', () => {
  it('a member lost in the lobby: shown as not there, Ready taken back at once, its seat kept; back, the room as it was', () => {
    const { w, a, b, code } = pair();
    expect(b.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    b.drop();
    a.read();
    expect(a.state?.members[1]).toMatchObject({ name: 'Rui', here: false });
    expect(a.state?.slots[1]).toMatchObject({ state: 'player', member: 1, ready: false });
    expect(a.ask({ t: 'lobby.start' })).toBe('start-ready');
    // (a hosted room removes nobody by a timer: the host frees the seat)
    idle(w, [a], 5 * 60_000);
    expect(a.state?.slots[1]).toMatchObject({ state: 'player', member: 1 });
    // (back by the token it kept, as a guest with the same key)
    expect(b.again().hello({ guest: guest('Rui', 'b') }, { code, token: b.token })).toBe('ok');
    a.read();
    expect([b.state?.code, b.me, b.state?.state]).toEqual([code, 1, 'lobby']);
    expect(a.state?.members[1]).toMatchObject({ here: true });
    // (lost in the countdown: it is cancelled)
    startMatchUpToCountdown(a, b);
    b.drop();
    a.read();
    expect([a.state?.state, a.countdowns.pop()]).toEqual(['lobby', null]);
  });

  it('a token brings a seat back to one that is someone else now (a guest that signed in), with the join\'s checks', () => {
    const { w, a, b, code } = pair();
    b.drop();
    // (the page reloaded after signing in: the session, and the room's token)
    expect(b.again().hello({ session: w.sessions[1] }, { code, token: b.token })).toBe('ok');
    a.read();
    expect([b.state?.code, b.me]).toEqual([code, 1]);
    expect(a.state?.members[1]).toMatchObject({ name: 'Eva', guest: false, here: true });
    // (a token of no room, or of another's seat in a room that will not have it: no room, and nothing breaks)
    const c = new Client(w);
    expect(c.hello({ guest: guest('Zed', 'c') }, { code: 'ZZZZ', token: 'nothing' })).toBe('ok');
    expect(c.state).toBeNull();
  });

  it('a host gone for 30 s in the lobby loses the role to one who is there; back, it is a member as any other', () => {
    const { w, a, b } = pair();
    a.drop();
    idle(w, [b], ROOM_MS.hostGone - 1000);
    expect(b.state?.host).toBe(0);
    idle(w, [b], 2000);
    expect(b.state?.host).toBe(1);
    expect(a.again().hello({ session: w.sessions[0] })).toBe('ok');
    expect([a.me, a.state?.host]).toEqual([0, 1]);
  });

  it('a room nobody is connected to closes after a minute; someone back in time keeps it', () => {
    const { w, a, b, code } = pair();
    a.drop();
    b.drop();
    w.wait(ROOM_MS.empty - 1000);
    expect(w.online.rooms.has(code)).toBe(true);
    expect(b.again().hello({ guest: guest('Rui', 'b') })).toBe('ok');
    expect(b.state?.code).toBe(code);
    idle(w, [b], 5 * 60_000);
    expect(w.online.rooms.has(code)).toBe(true);
    b.drop();
    w.wait(ROOM_MS.empty + 1000);
    expect(w.online.rooms.has(code)).toBe(false);
    // (who was in it is in no room now)
    expect(a.again().hello({ session: w.sessions[0] })).toBe('ok');
    expect(a.state).toBeNull();
    expect(a.ask({ t: 'room.join', code })).toBe('no-room');
  });

  it('a lobby where nothing happens for 20 minutes asks if anyone is there; an answer keeps it, none closes it 2 minutes later', () => {
    const { w, a, b, code } = pair();
    idle(w, [a, b], ROOM_MS.idle - 10_000);
    expect(a.notices).toEqual([]);
    idle(w, [a, b], 20_000);
    expect([a.notices, b.notices]).toEqual([['room-idle'], ['room-idle']]);
    expect(b.ask({ t: 'here' })).toBe('ok');
    idle(w, [a, b], ROOM_MS.idle - 10_000);
    expect(a.notices).toEqual(['room-idle']);
    idle(w, [a, b], 20_000);
    expect(a.notices).toEqual(['room-idle', 'room-idle']);
    idle(w, [a, b], ROOM_MS.idleAnswer + 5000);
    expect([a.closedWith, b.closedWith]).toEqual([['idle'], ['idle']]);
    expect(w.online.rooms.has(code)).toBe(false);
    // (out of it, each may go elsewhere)
    expect(makeRoom(a)).not.toBe(code);
  });
});

/** Everyone but the host ready, and Start: the countdown is on. */
function startMatchUpToCountdown(host: Client, other: Client): void {
  expect(other.ask({ t: 'lobby.ready', on: true })).toBe('ok');
  expect(host.ask({ t: 'lobby.start' })).toBe('ok');
  other.read();
  expect(host.state?.state).toBe('countdown');
}
