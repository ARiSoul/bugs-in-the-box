import { describe, expect, it } from 'vitest';
import { MAX_TO_SERVER, PROTOCOL2, readOptions, readRoomState, readToClient2, readToServer2, type RoomState, type ToServer2 } from '../src/net/protocol2';
import { createRng } from '../src/terrain/noise';

const KEY = '0123456789abcdef0123456789abcdef';
const BUILD = { tuning: { version: 0, hash: 'abc123' }, id: 'build-1' };
const read = (m: unknown): ToServer2 | null => readToServer2(JSON.stringify(m));

/** One good message of every type a client sends. */
const GOOD: readonly ToServer2[] = [
  { t: 'hello', protocol: PROTOCOL2, build: BUILD, session: 'tok_en-1.x' },
  { t: 'hello', protocol: PROTOCOL2, build: BUILD, guest: { key: KEY, name: 'Ana' }, resume: { code: 'K7QF', token: 'f3a1-22' } },
  { t: 'hello', protocol: 7, build: BUILD, session: 's', guest: { key: KEY, name: 'Ana 2' } },
  { t: 'pong' },
  { t: 'bye' },
  { t: 'identify', session: 'abc' },
  { t: 'identify', guest: { key: KEY, name: 'Rui_1' } },
  { t: 'rooms.watch', on: true },
  { t: 'room.create', options: {}, visibility: 'public', ranked: false },
  { t: 'room.create', options: { scenario: 'desk', bugs: 5, turnSeconds: 45, wind: 1.6, boxes: false, levels: true, teams: 4 }, visibility: 'private', ranked: false, solo: 'hard' },
  { t: 'room.quick', ranked: true },
  { t: 'room.join', code: 'K7QF' },
  { t: 'room.leave' },
  { t: 'lobby.options', options: { turnSeconds: 15 } },
  { t: 'lobby.options', options: { scenario: 'fridge', wind: 0 } },
  { t: 'lobby.shuffle' },
  { t: 'lobby.visibility', visibility: 'friends' },
  { t: 'lobby.visibility', locked: true, invites: false },
  { t: 'lobby.ranked', on: true },
  { t: 'lobby.slot', slot: 3, set: 'open' },
  { t: 'lobby.slot', slot: 1, set: 'closed' },
  { t: 'lobby.slot', slot: 2, set: { computer: 'easy' } },
  { t: 'lobby.sit', slot: 0 },
  { t: 'lobby.swap', a: 0, b: 3 },
  { t: 'lobby.pick', species: 'spider' },
  { t: 'lobby.pick', slot: 1, species: 'ant', special: 'titan-lift', classes: ['worker', 'soldier', 'scout'], names: ['Zé', '', "O'Neil"] },
  { t: 'lobby.ready', on: false },
  { t: 'lobby.warm', rev: 12 },
  { t: 'lobby.start' },
  { t: 'lobby.cancel' },
  { t: 'lobby.kick', member: 3 },
  { t: 'lobby.host', member: 0 },
  { t: 'lobby.invite', user: 'Ana Maria' },
  { t: 'lobby.back' },
  { t: 'lobby.solo' },
  { t: 'lobby.casual' },
  { t: 'here' },
  { t: 'invite.seen', code: 'K7QF', how: 'dismissed' },
  { t: 'say', line: 'good-game' },
  { t: 'inputs', from: 10, upTo: 13, changes: [[10, { move: 1 }], [12, { fire: true }]] },
  { t: 'check', tick: 60, digest: 'a1b2c3d4' },
  { t: 'hold', why: 'paused', left: 12.5 },
  { t: 'hold', why: null, left: 0 },
  { t: 'loaded' },
];

/** What must not be taken: a field missing, of another type, out of its range or list, too long. */
const BAD: readonly unknown[] = [
  null,
  [],
  'hello',
  7,
  {},
  { t: 'nothing' },
  { t: 'create', protocol: 1, name: 'x', setup: {} },
  { t: 'hello', protocol: 2, build: BUILD },
  { t: 'hello', protocol: 2.5, build: BUILD, session: 's' },
  { t: 'hello', protocol: -1, build: BUILD, session: 's' },
  { t: 'hello', protocol: 2, session: 's' },
  { t: 'hello', protocol: 2, build: { tuning: { version: 0 }, id: 'b' }, session: 's' },
  { t: 'hello', protocol: 2, build: { ...BUILD, id: 'x'.repeat(65) }, session: 's' },
  { t: 'hello', protocol: 2, build: BUILD, session: 's'.repeat(65) },
  { t: 'hello', protocol: 2, build: BUILD, session: 'with space' },
  { t: 'hello', protocol: 2, build: BUILD, session: '' },
  { t: 'hello', protocol: 2, build: BUILD, guest: { key: 'short', name: 'Ana' } },
  { t: 'hello', protocol: 2, build: BUILD, guest: { key: KEY.toUpperCase(), name: 'Ana' } },
  { t: 'hello', protocol: 2, build: BUILD, guest: { key: KEY, name: 'A' } },
  { t: 'hello', protocol: 2, build: BUILD, guest: { key: KEY, name: '<b>Ana</b>' } },
  { t: 'hello', protocol: 2, build: BUILD, guest: { key: KEY, name: 'Ana ' } },
  { t: 'hello', protocol: 2, build: BUILD, guest: { key: KEY, name: 'A'.repeat(21) } },
  { t: 'hello', protocol: 2, build: BUILD, session: 's', resume: { code: 'k7qf', token: 't' } },
  { t: 'hello', protocol: 2, build: BUILD, session: 's', resume: { code: 'K7QF' } },
  { t: 'identify' },
  { t: 'identify', session: 's', guest: { key: KEY, name: 'Ana' } },
  { t: 'rooms.watch' },
  { t: 'rooms.watch', on: 1 },
  { t: 'room.create', visibility: 'public', ranked: false },
  { t: 'room.create', options: {}, visibility: 'secret', ranked: false },
  { t: 'room.create', options: {}, visibility: 'public' },
  { t: 'room.create', options: { scenario: 'moon' }, visibility: 'public', ranked: false },
  { t: 'room.create', options: { teams: 5 }, visibility: 'public', ranked: false },
  { t: 'room.create', options: { teams: 1 }, visibility: 'public', ranked: false },
  { t: 'room.create', options: {}, visibility: 'public', ranked: false, solo: 'expert' },
  { t: 'room.quick' },
  { t: 'room.join', code: 'K7Q' },
  { t: 'room.join', code: 'K7QFX' },
  { t: 'room.join', code: 'O0I1' },
  { t: 'room.join', code: 7 },
  { t: 'lobby.options' },
  { t: 'lobby.options', options: {} },
  { t: 'lobby.options', options: { seed: 4 } },
  { t: 'lobby.options', options: { bugs: 0 } },
  { t: 'lobby.options', options: { bugs: 6 } },
  { t: 'lobby.options', options: { bugs: 2.5 } },
  { t: 'lobby.options', options: { bugs: '3' } },
  { t: 'lobby.options', options: { turnSeconds: 20 } },
  { t: 'lobby.options', options: { wind: 0.7 } },
  { t: 'lobby.options', options: { boxes: 'yes' } },
  { t: 'lobby.options', options: { levels: 1 } },
  { t: 'lobby.options', options: { scenario: ['desk'] } },
  { t: 'lobby.visibility' },
  { t: 'lobby.visibility', visibility: 'open' },
  { t: 'lobby.visibility', locked: 'yes' },
  { t: 'lobby.ranked', on: 'true' },
  { t: 'lobby.slot', slot: 4, set: 'open' },
  { t: 'lobby.slot', slot: -1, set: 'open' },
  { t: 'lobby.slot', slot: 1, set: 'player' },
  { t: 'lobby.slot', slot: 1, set: { computer: 'god' } },
  { t: 'lobby.slot', slot: 1 },
  { t: 'lobby.sit', slot: '1' },
  { t: 'lobby.sit' },
  { t: 'lobby.swap', a: 1, b: 1 },
  { t: 'lobby.swap', a: 1 },
  { t: 'lobby.swap', a: 1, b: 9 },
  { t: 'lobby.pick' },
  { t: 'lobby.pick', slot: 1 },
  { t: 'lobby.pick', species: 'dragon' },
  { t: 'lobby.pick', special: 'solder-blob' },
  { t: 'lobby.pick', special: 'holy-bomb' },
  { t: 'lobby.pick', classes: [] },
  { t: 'lobby.pick', classes: ['worker', 'wizard'] },
  { t: 'lobby.pick', classes: ['worker', 'worker', 'worker', 'worker', 'worker', 'worker'] },
  { t: 'lobby.pick', classes: 'worker' },
  { t: 'lobby.pick', names: ['<img>'] },
  { t: 'lobby.pick', names: ['a'.repeat(17)] },
  { t: 'lobby.pick', names: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] },
  { t: 'lobby.pick', names: [1] },
  { t: 'lobby.pick', species: 'ant', slot: 7 },
  { t: 'lobby.ready' },
  { t: 'lobby.warm', rev: -1 },
  { t: 'lobby.warm', rev: 1e12 },
  { t: 'lobby.kick' },
  { t: 'lobby.kick', member: 70000 },
  { t: 'lobby.kick', member: '1' },
  { t: 'lobby.host', member: 1.5 },
  { t: 'lobby.invite', user: 'x' },
  { t: 'lobby.invite', user: 12 },
  { t: 'invite.seen', code: 'K7QF', how: 'ignored' },
  { t: 'invite.seen', how: 'seen' },
  { t: 'say', line: 'Free text, typed' },
  { t: 'say', line: 'x'.repeat(33) },
  { t: 'say', line: '' },
  { t: 'say' },
  { t: 'inputs', from: 3, upTo: 2, changes: [] },
  { t: 'inputs', from: 0, upTo: 2, changes: [[5, {}]] },
  { t: 'check', tick: -1, digest: 'ab' },
  { t: 'check', tick: 1, digest: 'x'.repeat(17) },
  { t: 'check', tick: 1 },
  { t: 'hold', why: 'bored', left: 1 },
  { t: 'ready' },
  { t: 'leave' },
  { t: 'join', protocol: 1, code: 'K7QF', name: 'x' },
  { t: 'pong', n: -1 },
  { t: 'pong', n: 1.5 },
  { t: 'pong', n: '1' },
  { t: 'pong', n: 2 ** 31 },
];

describe('protocol 2: what a client sends', () => {
  it('takes every message of the protocol, as it is', () => {
    for (const m of GOOD) expect(read(m), JSON.stringify(m)).toEqual(m);
  });

  it('carries the number of a request, on any message', () => {
    for (const m of GOOD) expect(read({ ...m, n: 41 }), JSON.stringify(m)).toEqual({ ...m, n: 41 });
    expect(read({ t: 'pong', n: 0 })).toEqual({ t: 'pong', n: 0 });
  });

  it('drops what it does not know', () => {
    expect(read({ t: 'lobby.ready', on: true, admin: true, __proto__: { x: 1 } })).toEqual({ t: 'lobby.ready', on: true });
    expect(read({ t: 'lobby.options', options: { bugs: 2, seed: 99, tuning: { a: 1 } } })).toEqual({ t: 'lobby.options', options: { bugs: 2 } });
    expect(read({ t: 'room.create', options: { bugs: 2, setup: {} }, visibility: 'public', ranked: false, setup: { teams: [] }, session: 'x' })).toEqual({ t: 'room.create', options: { bugs: 2 }, visibility: 'public', ranked: false });
    expect(read({ t: 'hello', protocol: 2, build: { ...BUILD, extra: 1 }, session: 's', guest: undefined, name: 'x' })).toEqual({ t: 'hello', protocol: 2, build: BUILD, session: 's' });
    expect(read({ t: 'lobby.pick', species: 'bee', growth: { level: 10 }, level: 10 })).toEqual({ t: 'lobby.pick', species: 'bee' });
    expect(read({ t: 'room.leave', code: 'K7QF' })).toEqual({ t: 'room.leave' });
  });

  it('takes nothing malformed', () => {
    for (const m of BAD) expect(read(m), JSON.stringify(m)).toBeNull();
    expect(readToServer2('{')).toBeNull();
    expect(readToServer2('')).toBeNull();
    expect(readToServer2(undefined as unknown as string)).toBeNull();
    expect(readToServer2(42 as unknown as string)).toBeNull();
  });

  it('takes nothing oversized', () => {
    const big = JSON.stringify({ t: 'pong', pad: 'x'.repeat(MAX_TO_SERVER) });
    expect(readToServer2(big)).toBeNull();
    const fits = JSON.stringify({ t: 'pong', pad: 'x'.repeat(MAX_TO_SERVER - 30) });
    expect(fits.length).toBeLessThanOrEqual(MAX_TO_SERVER);
    expect(readToServer2(fits)).toEqual({ t: 'pong' });
  });

  it('gives a value of its own making (what the client sent is never passed on)', () => {
    const classes = ['worker', 'worker', 'worker'];
    const sent = { t: 'lobby.pick', classes };
    const out = read(sent) as Extract<ToServer2, { t: 'lobby.pick' }>;
    expect(out.classes).toEqual(classes);
    expect(Object.keys(out).sort()).toEqual(['classes', 't']);
  });

  it('holds the hold within its range', () => {
    expect(read({ t: 'hold', why: 'reading', left: 1e9 })).toEqual({ t: 'hold', why: 'reading', left: 3600 });
    expect(read({ t: 'hold', why: 'reading', left: -5 })).toEqual({ t: 'hold', why: 'reading', left: 0 });
    expect(read({ t: 'hold', why: 'reading', left: 'soon' })).toEqual({ t: 'hold', why: 'reading', left: 0 });
  });

  it('reads options on their own', () => {
    expect(readOptions({ bugs: 4, wind: 0.5, junk: 1 })).toEqual({ bugs: 4, wind: 0.5 });
    expect(readOptions({ bugs: 9 })).toBeNull();
    expect(readOptions(null)).toBeNull();
    expect(readOptions([])).toBeNull();
  });
});

// ---- random input ----

const TYPES = [...new Set(GOOD.map((m) => m.t)), 'nothing', 'create', 'join', '__proto__', 'constructor'];
const WORDS = ['ant', 'spider', 'bee', 'cockroach', 'desk', 'pc-case', 'worker', 'soldier', 'titan-lift', 'web-bow', 'public', 'private', 'easy', 'open', 'closed', 'K7QF', KEY, 'Ana', '', ' ', 'x'.repeat(70), '<script>', '__proto__', 'constructor', 'toString'];
const KEYS = ['t', 'n', 'protocol', 'build', 'tuning', 'version', 'hash', 'id', 'session', 'guest', 'key', 'name', 'resume', 'code', 'token', 'on', 'options', 'scenario', 'bugs', 'turnSeconds', 'wind', 'boxes', 'levels', 'teams', 'visibility', 'ranked', 'solo', 'locked', 'invites', 'slot', 'set', 'computer', 'a', 'b', 'species', 'special', 'classes', 'names', 'rev', 'member', 'user', 'how', 'line', 'from', 'upTo', 'changes', 'tick', 'digest', 'why', 'left', '__proto__', 'constructor', 'length'];

/** Anything JSON can say, small, from a seeded draw. */
function anything(rng: () => number, depth = 0): unknown {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rng() * list.length)];
  const k = Math.floor(rng() * (depth > 2 ? 7 : 10));
  if (k === 0) return null;
  if (k === 1) return rng() < 0.5;
  if (k === 2) return Math.floor(rng() * 12) - 2;
  if (k === 3) return pick([0.5, 1.6, -1, 1e21, 2 ** 31, 2 ** 53, 1e-7, 15, 30, 60]);
  if (k <= 6) return pick(WORDS);
  if (k === 7) return Array.from({ length: Math.floor(rng() * 5) }, () => anything(rng, depth + 1));
  const o: Record<string, unknown> = {};
  const n = Math.floor(rng() * 5);
  for (let i = 0; i < n; i++) Object.defineProperty(o, pick(KEYS), { value: anything(rng, depth + 1), enumerable: true, writable: true, configurable: true });
  return o;
}

/** A good message with some of its fields (at any depth) put wrong, taken away or added to. */
function spoiled(rng: () => number, m: unknown): unknown {
  if (Array.isArray(m)) return m.map((x) => (rng() < 0.3 ? anything(rng, 2) : spoiled(rng, x)));
  if (typeof m !== 'object' || m === null) return rng() < 0.25 ? anything(rng, 2) : m;
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) {
    const r = rng();
    if (r < 0.1) continue;
    o[k] = r < 0.3 ? anything(rng, 1) : spoiled(rng, v);
  }
  if (rng() < 0.3) o[KEYS[Math.floor(rng() * KEYS.length)]] = anything(rng, 1);
  return o;
}

describe('protocol 2: random input', () => {
  it('never throws, and gives only values that read back as themselves', () => {
    const rng = createRng(20261203);
    let taken = 0;
    for (let i = 0; i < 6000; i++) {
      const r = rng();
      let m: unknown;
      if (r < 0.35) m = anything(rng);
      else if (r < 0.5) m = { ...(anything(rng, 3) as object), t: TYPES[Math.floor(rng() * TYPES.length)] };
      else m = spoiled(rng, GOOD[Math.floor(rng() * GOOD.length)]);
      const raw = JSON.stringify(m) ?? 'undefined';
      let out: ToServer2 | null = null;
      expect(() => (out = readToServer2(raw)), raw).not.toThrow();
      if (out === null) continue;
      taken++;
      // (a value of the protocol: reading it again changes nothing)
      expect(readToServer2(JSON.stringify(out)), raw).toEqual(out);
      expect(TYPES).toContain((out as ToServer2).t);
    }
    // (the draw does reach messages that are taken: the check above is not empty)
    expect(taken).toBeGreaterThan(300);
  });

  it('never throws on text that is not JSON', () => {
    const rng = createRng(77);
    const chars = '{}[]":,.-0123456789 tfnulaeros\\\n\u0000é';
    for (let i = 0; i < 2000; i++) {
      let s = '';
      const n = Math.floor(rng() * 40);
      for (let k = 0; k < n; k++) s += chars[Math.floor(rng() * chars.length)];
      expect(() => readToServer2(s)).not.toThrow();
      expect(() => readToClient2(s)).not.toThrow();
    }
  });

  it('a room state put wrong at random is refused, or is still a room state', () => {
    const rng = createRng(5);
    const good = room();
    for (let i = 0; i < 3000; i++) {
      const m = spoiled(rng, good);
      let out: RoomState | null = null;
      expect(() => (out = readRoomState(m))).not.toThrow();
      if (out) expect(readRoomState(JSON.parse(JSON.stringify(out)))).toEqual(out);
    }
  });
});

// ---- what the server sends ----

/** A room as its members are shown it: three teams, a player and a guest seated, a seat open. `hidden`: a ranked one, seen by its first member. */
function room(hidden = false): RoomState {
  const slot = (side: number, species: string, special: string, classes: string[]) => ({ side, species, special, classes, ready: false, warm: false });
  return {
    code: 'K7QF',
    state: 'lobby',
    host: 0,
    auto: false,
    ranked: hidden,
    rated: hidden ? { on: false, why: 'daily-cap' } : { on: false },
    visibility: 'public',
    locked: false,
    invites: true,
    mode: 'ffa',
    options: { scenario: 'fridge', seed: 77, bugs: 3, turnSeconds: 30, wind: 1, boxes: true, levels: !hidden },
    slots: [
      { state: 'player', member: 0, ...slot(0, 'ant', 'ant-column', ['worker', 'soldier', 'scout']), ...(hidden ? {} : { level: 4, boons: ['twice'] }), ready: true },
      { state: 'player', member: 1, ...(hidden ? slot(1, '', '', []) : { ...slot(1, 'spider', 'web-bow', ['weaver', 'weaver', 'weaver']), level: 1 }) },
      hidden ? { state: 'closed', ...slot(2, '', '', []) } : { state: 'computer', skill: 'hard', ...slot(2, 'cockroach', 'blackout-swarm', ['shield', 'flyer', 'scuttler']), level: 4 },
      { state: 'closed', ...(hidden ? slot(3, '', '', []) : slot(3, 'bee', 'queens-flight', ['forager', 'forager', 'forager'])) },
    ],
    members: [
      { id: 0, name: 'Ana', guest: false, look: { title: 'Solderer', color: '#ffb547', badges: ['first-win'] }, level: 7, here: true, at: 'lobby', role: 'player' },
      { id: 1, name: 'Rui', guest: hidden ? false : true, here: false, at: 'results', role: 'player' },
    ],
  };
}

describe('protocol 2: a room state', () => {
  it('takes a room, hidden picks too', () => {
    for (const v of [room(), room(true)]) expect(readRoomState(JSON.parse(JSON.stringify(v)))).toEqual(v);
  });

  it('refuses one that is not whole', () => {
    const v = (): Record<string, unknown> => JSON.parse(JSON.stringify(room())) as Record<string, unknown>;
    const wrong: ((s: Record<string, any>) => void)[] = [
      (s) => (s.code = 'nope'),
      (s) => (s.state = 'closed'),
      (s) => (s.host = 9),
      (s) => (s.mode = '2v2'),
      (s) => (s.rated = true),
      (s) => (s.options.bugs = 6),
      (s) => (s.options.seed = -1),
      (s) => (s.options.scenario = 'moon'),
      (s) => delete s.options.levels,
      (s) => s.slots.pop(),
      (s) => (s.slots[0].side = 1),
      (s) => (s.slots[0].member = 5),
      (s) => (s.slots[1].member = 0),
      (s) => delete s.slots[0].member,
      (s) => (s.slots[2].member = 0),
      (s) => delete s.slots[2].skill,
      (s) => (s.slots[0].skill = 'easy'),
      (s) => (s.slots[0].species = 'dragon'),
      (s) => (s.slots[0].classes = ['worker']),
      (s) => (s.slots[0].classes = []),
      (s) => (s.slots[0].special = ''),
      (s) => (s.slots[0].ready = 'yes'),
      (s) => (s.members[0].name = '<b>'),
      (s) => (s.members[0].role = 'admin'),
      (s) => (s.members[1].id = 0),
      (s) => (s.members[0].look = { badges: ['a', 'b', 'c', 'd'] }),
      (s) => (s.members = 'none'),
    ];
    expect(readRoomState(v())).not.toBeNull();
    wrong.forEach((spoil, i) => {
      const s = v();
      spoil(s);
      expect(readRoomState(s), `case ${i}`).toBeNull();
    });
    for (const x of [null, 3, 'room', [], {}]) expect(readRoomState(x)).toBeNull();
  });

  it('drops what a state does not have', () => {
    const v = JSON.parse(JSON.stringify(room())) as Record<string, any>;
    const clean = JSON.parse(JSON.stringify(v)) as unknown;
    v.secret = 1;
    v.members[0].key = 'a:1';
    v.members[0].confirmed = true;
    v.slots[0].names = ['x'];
    v.options.tuning = {};
    expect(readRoomState(v)).toEqual(clean);
  });
});

describe('protocol 2: what a client reads', () => {
  const state = (): unknown => JSON.parse(JSON.stringify(room()));

  it('takes the messages of the protocol', () => {
    const list: unknown[] = [
      { t: 'welcome', you: { kind: 'guest', id: 1, name: 'Rui', confirmed: false }, time: 5, limits: {} },
      { t: 'welcome', you: { kind: 'account', id: 1, name: 'Ana', confirmed: true }, time: 5, limits: {}, room: { rev: 3, state: state(), you: 0, token: 't' } },
      { t: 'room', rev: 1, state: state(), you: 0, token: 't' },
      { t: 'room.changed', rev: 2, state: state(), what: ['bugs'] },
      { t: 'countdown', endsAt: null },
      { t: 'no', n: 4, code: 'not-host', message: 'only the host' },
      { t: 'ping', n: 1 },
      { t: 'kicked' },
      { t: 'inputs', from: 0, upTo: 1, changes: [] },
    ];
    for (const m of list) expect(readToClient2(JSON.stringify(m))).toEqual(m);
  });

  it('refuses a type it does not know, and a room whose state is not one', () => {
    expect(readToClient2(JSON.stringify({ t: 'seat', code: 'K7QF', seat: 0, token: 't' }))).toBeNull();
    expect(readToClient2(JSON.stringify({ t: 'presence' }))).toBeNull();
    expect(readToClient2(JSON.stringify([1]))).toBeNull();
    expect(readToClient2('not json')).toBeNull();
    expect(readToClient2(JSON.stringify({ t: 'room', rev: 1, state: { code: 'K7QF' }, you: 0 }))).toBeNull();
    expect(readToClient2(JSON.stringify({ t: 'room', rev: 1, state: state() }))).toBeNull();
    expect(readToClient2(JSON.stringify({ t: 'room.changed', rev: -1, state: state() }))).toBeNull();
    expect(readToClient2(JSON.stringify({ t: 'welcome', you: {}, time: 0, limits: {}, room: { rev: 1, state: 4, you: 0 } }))).toBeNull();
  });
});
