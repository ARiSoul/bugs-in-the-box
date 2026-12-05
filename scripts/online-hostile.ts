/**
 * A hostile client against the room server (docs/ONLINE_PLAN.md, §15 P5): it sends what no page would, and looks at
 * what the server does with it.
 *
 *   npm run hostile:online            (about three minutes; it starts a room server of its own, and stops it)
 *
 * What it tries:
 * 1. Frames: bytes, text that is not JSON, JSON that is not a message, messages with fields of the wrong kind, far
 *    too long or far too deep, names of the language's own (`__proto__`), numbers out of range; each as a connection's
 *    first message and after a good `hello`.
 * 2. Floods: messages, lobby requests, rooms made, codes guessed, connections from one address, connections that say
 *    nothing, connections opened and dropped; and of the accounts' API: calls, sign-ins, bodies too big, too slow or
 *    not JSON, addresses that are not paths of it.
 * 3. A match's own: a batch of more ticks than one may carry, batches faster than the match is played, another
 *    seat's ticks, ticks out of order.
 * 4. Every message of the lobby, by the host, by another member and by one who is not in the room, with the room in
 *    every state it has (none, lobby, countdown, match, results): each must be answered `ok` or `no`; what only the
 *    host may do must be refused to the others, and must leave the room as it was.
 * 5. The origins: a server told the game's origins refuses a socket from any other page, and from none.
 *
 * After each step the server must still be there and answer a good client, and its log must hold no error. Every
 * failing is listed at the end; the script exits with 1 if there is one.
 */
import { request } from 'node:http';
import { CHAT_LINES } from '../src/net/chat';
import type { RoomState } from '../src/net/protocol2';
import { call, guestKey, NetClient, scratchServer, sleep, type ScratchServer } from './online/client';

const findings: string[] = [];
const tried: Record<string, number> = {};
const count = (group: string, n = 1): void => void (tried[group] = (tried[group] ?? 0) + n);
const fail = (what: string): void => {
  findings.push(what);
  console.log(`  !! ${what}`);
};
const say = (line: string): void => console.log(line);

let server: ScratchServer;
let logSeen = 0;
let errSeen = 0;
let nextGuest = 1;
const guestOf = (name: string): { guest: { key: string; name: string } } => ({ guest: { key: guestKey(nextGuest++), name } });

/** The server is still there, a good client is served, and its log holds nothing that went wrong since the last look. */
async function healthy(after: string): Promise<void> {
  if (!server.alive()) return fail(`the server's process ended (${after}): ${server.out.err.slice(-400)}`);
  const fresh = server.out.log.slice(logSeen);
  const err = server.out.err.slice(errSeen);
  logSeen = server.out.log.length;
  errSeen = server.out.err.length;
  // (`[rooms] …` is the front's word for an exception a message caused; `[broken]`: a match that could not be made)
  for (const line of `${fresh}\n${err}`.split('\n')) if (/\[rooms\]|\[broken\]|Error|at .*\(.*:\d+:\d+\)|fault/.test(line)) fail(`the server's log, ${after}: ${line.trim().slice(0, 240)}`);
  const c = new NetClient(server.ws);
  if (!(await c.ready())) return fail(`a good client is not let in (${after})`);
  const hello = await c.hello(guestOf('Canary'));
  const watch = hello === 'ok' ? await c.ask({ t: 'rooms.watch', on: false }) : 'skipped';
  if (hello !== 'ok' || watch !== 'ok') fail(`a good client is not served (${after}): hello ${hello}, rooms.watch ${watch}`);
  c.close();
}

// ---- 1. frames ----

const deep = (n: number): string => `${'['.repeat(n)}${']'.repeat(n)}`;
const HELLO = { t: 'hello', protocol: 2, build: { tuning: { version: 0, hash: 'x' }, id: 'x' } };
const FRAMES: (string | Buffer)[] = [
  '',
  ' ',
  'null',
  '42',
  '"hello"',
  'true',
  '[]',
  '[1,2,3]',
  '{}',
  '{',
  '{"t":',
  'hello',
  '\u0000',
  '{"t":null}',
  '{"t":5,"n":1}',
  '{"t":["hello"],"n":1}',
  '{"t":{"t":"hello"},"n":1}',
  '{"t":"nope","n":1}',
  '{"t":"hello"}',
  '{"t":"hello","n":1}',
  JSON.stringify({ ...HELLO, protocol: '2', n: 1 }),
  JSON.stringify({ ...HELLO, build: null, n: 1 }),
  JSON.stringify({ ...HELLO, build: { tuning: null }, n: 1 }),
  JSON.stringify({ ...HELLO, guest: { key: 'short', name: 'Ana' }, n: 1 }),
  JSON.stringify({ ...HELLO, guest: { key: guestKey(1), name: 'A'.repeat(10_000) }, n: 1 }),
  JSON.stringify({ ...HELLO, guest: { key: guestKey(1), name: '<img src=x onerror=alert(1)>' }, n: 1 }),
  JSON.stringify({ ...HELLO, guest: { key: guestKey(1), name: 'Ana​‮' }, n: 1 }),
  JSON.stringify({ ...HELLO, guest: { key: { toString: 1 }, name: ['Ana'] }, n: 1 }),
  JSON.stringify({ ...HELLO, session: 'x'.repeat(5000), n: 1 }),
  JSON.stringify({ ...HELLO, session: { $ne: null }, n: 1 }),
  JSON.stringify({ ...HELLO, session: "' OR 1=1 --", n: 1 }),
  JSON.stringify({ ...HELLO, guest: { key: guestKey(1), name: 'Ana' }, resume: { code: '../..', token: 'x' }, n: 1 }),
  '{"t":"__proto__","n":1}',
  '{"t":"constructor","n":1}',
  '{"t":"toString","n":1}',
  '{"t":"hasOwnProperty","n":1}',
  '{"__proto__":{"t":"hello","admin":true},"t":"rooms.watch","on":true,"n":1}',
  '{"constructor":{"prototype":{"admin":true}},"t":"rooms.watch","on":true,"n":1}',
  '{"t":"rooms.watch","on":true,"n":-1}',
  '{"t":"rooms.watch","on":true,"n":1e308}',
  '{"t":"rooms.watch","on":true,"n":1.5}',
  '{"t":"rooms.watch","on":true,"n":"1"}',
  '{"t":"rooms.watch","on":true,"n":null}',
  '{"t":"rooms.watch","on":"yes","n":1}',
  '{"t":"room.join","code":{"toString":1},"n":1}',
  '{"t":"room.join","code":["K7QF"],"n":1}',
  '{"t":"room.join","code":"k7qf; DROP TABLE users","n":1}',
  '{"t":"room.create","options":{"scenario":"__proto__","teams":99,"bugs":-1,"turnSeconds":1e9,"wind":"NaN","boxes":1,"levels":null},"visibility":"everyone","ranked":"yes","n":1}',
  '{"t":"room.create","options":null,"visibility":"public","ranked":false,"n":1}',
  '{"t":"lobby.slot","slot":1e99,"set":{"computer":{"computer":"hard"}},"n":1}',
  '{"t":"lobby.pick","species":"dragon","classes":[1,2,3],"names":["<b>x</b>"],"n":1}',
  '{"t":"lobby.kick","member":-1,"n":1}',
  '{"t":"lobby.invite","user":"a@b.c","n":1}',
  '{"t":"blocks","names":"everyone","n":1}',
  `{"t":"blocks","names":${JSON.stringify(Array(5000).fill('Ana'))},"n":1}`,
  '{"t":"say","line":"<script>alert(1)</script>","n":1}',
  '{"t":"inputs","from":0,"upTo":1e15,"changes":[]}',
  '{"t":"inputs","from":-5,"upTo":5,"changes":[]}',
  '{"t":"inputs","from":5,"upTo":0,"changes":[]}',
  '{"t":"inputs","from":0,"upTo":6,"changes":[[0,{"__proto__":{"fire":true}}],[1,null],[2,5]]}',
  `{"t":"inputs","from":0,"upTo":5000,"changes":${JSON.stringify(Array.from({ length: 1500 }, (_, i) => [i, { fire: true }]))}}`,
  '{"t":"check","tick":1e300,"digest":"x"}',
  '{"t":"check","tick":30,"digest":{"length":16}}',
  '{"t":"hold","why":"reading","left":"NaN"}',
  '{"t":"hold","why":"because","left":-1}',
  '{"t":"loaded","n":"x"}',
  deep(2000),
  `{"t":"hello","build":${deep(5000)}}`,
  'x'.repeat(15_000),
  JSON.stringify({ t: 'say', line: 'x'.repeat(17_000), n: 1 }),
  JSON.stringify({ t: 'say', line: 'x'.repeat(200_000), n: 1 }),
  JSON.stringify({ t: 'say', line: 'x'.repeat(300_000), n: 1 }),
  Buffer.from([0, 1, 2, 3, 255, 254, 253]),
  Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 37) % 256)),
  Buffer.from('{"t":"rooms.watch","on":true,"n":1}'),
];

async function frames(): Promise<void> {
  say('1. Frames no page sends');
  for (const [i, frame] of FRAMES.entries()) {
    const short = typeof frame === 'string' ? JSON.stringify(frame.slice(0, 60)) : `<${frame.length} bytes>`;
    // (as the first thing a connection says: anything but a good hello ends it, with why)
    const first = new NetClient(server.ws);
    if (!(await first.ready())) fail(`no connection for frame ${i}`);
    first.raw(frame);
    await first.until(() => first.closed !== null || first.got.some((m) => m.t === 'no'), 1500);
    const helloNo = first.got.some((m) => m.t === 'no');
    if (first.closed === null && !helloNo) fail(`frame ${i} ${short} as the first message: neither closed nor refused`);
    first.close();
    // (after a good hello: the connection goes on, or is closed for it; either way the next client is served)
    const later = new NetClient(server.ws);
    await later.ready();
    const hello = await later.hello(guestOf('Mallet'));
    if (hello !== 'ok') fail(`no hello before frame ${i}: ${hello}`);
    later.raw(frame);
    await sleep(40);
    const still = later.open ? await later.ask({ t: 'rooms.watch', on: false }, 2000) : 'closed';
    if (still !== 'ok' && still !== 'closed') fail(`frame ${i} ${short} after hello: the connection is neither served nor closed (${still})`);
    if (later.junk > 0) fail(`frame ${i} ${short}: the server answered something that is not a message`);
    later.close();
    count('frames', 2);
    if (i % 12 === 11) await healthy(`frames up to ${i}`);
  }
  // (a text frame whose bytes are not UTF-8: the socket itself refuses it)
  const bad = new NetClient(server.ws);
  await bad.ready();
  bad.ws.send(Buffer.from([0xff, 0xfe, 0xfd]), { binary: false });
  await bad.until(() => bad.closed !== null, 1500);
  bad.close();
  count('frames');
  await healthy('frames');
}

// ---- 2. floods ----

async function floods(): Promise<void> {
  say('2. Floods');
  // (messages: more at once than the bucket holds)
  const a = new NetClient(server.ws);
  await a.ready();
  await a.hello(guestOf('Flood'));
  for (let k = 0; k < 200; k++) a.tell({ t: 'pong' });
  await a.until(() => a.closed !== null, 2000);
  if (!a.byes.includes('flood')) fail(`200 messages at once: not told flood (byes: ${a.byes.join(',')}, closed: ${a.closed})`);
  a.close();
  count('floods');
  // (lobby requests: answered with flood, the connection kept)
  const b = new NetClient(server.ws);
  await b.ready();
  await b.hello(guestOf('Asker'));
  const answers = await Promise.all(Array.from({ length: 40 }, () => b.ask({ t: 'rooms.watch', on: true })));
  if (!answers.includes('flood') || answers.includes('none')) fail(`40 lobby requests at once: ${[...new Set(answers)].join(',')}`);
  if (!b.open) fail('40 lobby requests at once closed the connection');
  await sleep(2200);
  // (rooms made and left, again and again: so many a minute)
  const made: string[] = [];
  for (let k = 0; k < 9; k++) {
    made.push(await b.ask({ t: 'room.create', options: {}, visibility: 'private', ranked: false }));
    if (made[made.length - 1] === 'ok') await b.until(() => !!b.state, 1000);
    if (b.state) await b.ask({ t: 'room.leave' });
    await sleep(450);
  }
  if (made.filter((c) => c === 'ok').length > 6 || !made.includes('flood')) fail(`rooms made in a row: ${made.join(',')}`);
  b.close();
  count('floods', 2);
  // (codes guessed)
  const g = new NetClient(server.ws);
  await g.ready();
  await g.hello(guestOf('Guesser'));
  const guesses: string[] = [];
  for (let k = 0; k < 14; k++) {
    guesses.push(await g.ask({ t: 'room.join', code: `ZZZ${'23456789ABCDEFGH'[k]}` }));
    await sleep(250);
  }
  if (guesses.slice(0, 10).some((c) => c !== 'no-room') || !guesses.slice(10).every((c) => c === 'flood')) fail(`codes guessed: ${guesses.join(',')}`);
  g.close();
  count('floods');
  await healthy('floods of messages');
  // (connections from one address: the cap, then free again)
  const many = Array.from({ length: 14 }, () => new NetClient(server.ws));
  await Promise.all(many.map((c) => c.until(() => c.opened || c.closed !== null, 3000)));
  await sleep(300);
  const full = many.filter((c) => c.byes.includes('full')).length;
  if (full < 5 || full > 7) fail(`14 connections from one address: ${full} told full (the cap is 8)`);
  for (const c of many) c.close();
  await sleep(300);
  count('floods');
  // (opened and dropped, again and again; some in the middle of a frame)
  for (let round = 0; round < 6; round++) {
    const burst = Array.from({ length: 7 }, () => new NetClient(server.ws));
    await Promise.all(burst.map((c) => c.ready(2000)));
    for (const [i, c] of burst.entries()) {
      if (i % 2 === 0) c.raw('{"t":"hello","protocol":2,"bu');
      c.close();
    }
    await sleep(60);
  }
  count('floods');
  await sleep(500);
  const stats = await call(server.http, 'GET', '/api/admin/stats', undefined, server.admin);
  if (stats.body.connections !== 0) fail(`connections opened and dropped: ${String(stats.body.connections)} still counted`);
  // (one that says nothing: closed after its five seconds)
  const mute = new NetClient(server.ws);
  await mute.ready();
  const t0 = Date.now();
  await mute.until(() => mute.closed !== null, 8000);
  if (!mute.byes.includes('idle') || Date.now() - t0 > 7000) fail(`a connection that says nothing: byes ${mute.byes.join(',')} after ${Date.now() - t0} ms`);
  mute.close();
  count('floods');
  await healthy('floods of connections');
}

// ---- 3 and 4. the lobby's messages, in every state, by every role ----

/** What only the host may do: refused to anyone else, and the room left as it was. */
const HOST_ONLY = new Set(['lobby.options', 'lobby.shuffle', 'lobby.visibility', 'lobby.ranked', 'lobby.slot', 'lobby.swap', 'lobby.start', 'lobby.cancel', 'lobby.kick', 'lobby.host', 'lobby.solo', 'lobby.casual', 'lobby.again']);
/** The match's own messages: never answered by number (what comes of them is `refused`, or nothing). */
const UNANSWERED = new Set(['inputs', 'check', 'hold', 'loaded', 'pong']);

interface Ctx {
  readonly code: string;
  readonly me: number;
  readonly other: number;
  readonly mySlot: number;
  readonly otherSlot: number;
}
type Make = (x: Ctx) => Record<string, unknown>;
/** Every message of the lobby, with a body that is good and some that are not; `last`: it takes its sender out of the room. */
const MESSAGES: readonly (readonly [string, Make, ('last' | '')?])[] = [
  ['rooms.watch', () => ({ t: 'rooms.watch', on: true })],
  ['rooms.watch off', () => ({ t: 'rooms.watch', on: false })],
  ['blocks', () => ({ t: 'blocks', names: ['Somebody'] })],
  ['say', () => ({ t: 'say', line: CHAT_LINES[0].id })],
  ['say (no such line)', () => ({ t: 'say', line: 'nope' })],
  ['here', () => ({ t: 'here' })],
  ['invite.seen', (x) => ({ t: 'invite.seen', code: x.code, how: 'seen' })],
  ['lobby.invite', () => ({ t: 'lobby.invite', user: 'Overseer' })],
  ['room.join (its own)', (x) => ({ t: 'room.join', code: x.code })],
  ['room.join (another)', () => ({ t: 'room.join', code: 'ZZZZ' })],
  ['room.create', () => ({ t: 'room.create', options: {}, visibility: 'private', ranked: false })],
  ['room.quick', () => ({ t: 'room.quick', ranked: false })],
  ['room.quick ranked', () => ({ t: 'room.quick', ranked: true })],
  ['lobby.options', () => ({ t: 'lobby.options', options: { turnSeconds: 15 } })],
  ['lobby.options (no such map)', () => ({ t: 'lobby.options', options: { scenario: 'nowhere' } })],
  ['lobby.shuffle', () => ({ t: 'lobby.shuffle' })],
  ['lobby.visibility', () => ({ t: 'lobby.visibility', visibility: 'private' })],
  ['lobby.visibility locked', () => ({ t: 'lobby.visibility', locked: false })],
  ['lobby.visibility friends', () => ({ t: 'lobby.visibility', visibility: 'friends' })],
  ['lobby.ranked', () => ({ t: 'lobby.ranked', on: true })],
  ['lobby.slot closed', () => ({ t: 'lobby.slot', slot: 3, set: 'closed' })],
  ['lobby.slot (a seat taken)', (x) => ({ t: 'lobby.slot', slot: x.otherSlot, set: 'closed' })],
  ['lobby.slot computer', () => ({ t: 'lobby.slot', slot: 3, set: { computer: 'hard' } })],
  ['lobby.sit (a seat taken)', (x) => ({ t: 'lobby.sit', slot: x.otherSlot })],
  ['lobby.sit (its own)', (x) => ({ t: 'lobby.sit', slot: Math.max(0, x.mySlot) })],
  ['lobby.swap', () => ({ t: 'lobby.swap', a: 0, b: 1 })],
  ['lobby.pick', () => ({ t: 'lobby.pick', species: 'ant' })],
  ["lobby.pick (another's)", (x) => ({ t: 'lobby.pick', slot: x.otherSlot, species: 'bee' })],
  ['lobby.pick (a rude name)', () => ({ t: 'lobby.pick', names: ['fuck'] })],
  ['lobby.ready off', () => ({ t: 'lobby.ready', on: false })],
  ['lobby.warm', () => ({ t: 'lobby.warm', rev: 1 })],
  ['lobby.cancel', () => ({ t: 'lobby.cancel' })],
  ['lobby.kick (nobody)', () => ({ t: 'lobby.kick', member: 99 })],
  ['lobby.kick (itself)', (x) => ({ t: 'lobby.kick', member: x.me })],
  ['lobby.host (nobody)', () => ({ t: 'lobby.host', member: 99 })],
  ['lobby.host (itself)', (x) => ({ t: 'lobby.host', member: x.me })],
  ['lobby.back', () => ({ t: 'lobby.back' })],
  ['lobby.solo', () => ({ t: 'lobby.solo' })],
  ['lobby.casual', () => ({ t: 'lobby.casual' })],
  ['lobby.again', () => ({ t: 'lobby.again' })],
  ['identify (as it is)', () => ({ t: 'identify' })],
  ['hello (again)', () => ({ t: 'hello', protocol: 2, build: { tuning: { version: 0, hash: 'x' }, id: 'x' }, guest: { key: guestKey(999), name: 'Again' } })],
  ['inputs', () => ({ t: 'inputs', from: 0, upTo: 6, changes: [] })],
  ['inputs (far ahead)', () => ({ t: 'inputs', from: 900_000, upTo: 900_006, changes: [[900_001, { fire: true }]] })],
  ['check', () => ({ t: 'check', tick: 30, digest: 'abcdef0123456789' })],
  ['hold', () => ({ t: 'hold', why: 'paused', left: 5 })],
  ['loaded', () => ({ t: 'loaded' })],
  ['lobby.ready on', () => ({ t: 'lobby.ready', on: true })],
  ['lobby.start', () => ({ t: 'lobby.start' })],
  ['lobby.host (the other)', (x) => ({ t: 'lobby.host', member: x.other }), 'last'],
  ['lobby.kick (the other)', (x) => ({ t: 'lobby.kick', member: x.other }), 'last'],
  ['room.leave', () => ({ t: 'room.leave' }), 'last'],
];

type Target = 'none' | 'lobby' | 'countdown' | 'match' | 'results';
const table = new Map<string, Map<string, number>>();
const note = (state: string, role: string, name: string, code: string): void => {
  const key = `${state} · ${role}`;
  const row = table.get(key) ?? new Map<string, number>();
  row.set(code, (row.get(code) ?? 0) + 1);
  table.set(key, row);
  void name;
};

let A: NetClient;
let B: NetClient;
let C: NetClient;

/** A request of the lobby's, asked again after a moment if the connection's own bucket said to wait. */
async function ask(c: NetClient, m: Record<string, unknown>): Promise<string> {
  for (let k = 0; k < 4; k++) {
    const code = await c.ask(m);
    if (code !== 'flood') return code;
    await sleep(1200);
  }
  return 'flood';
}

const hostOf = (): NetClient => (A.state && A.state.host === A.me ? A : B);
const memberOf = (): NetClient => (hostOf() === A ? B : A);
const together = (): boolean => !!A.state && !!B.state && A.state.code === B.state.code && A.state.members.length === 2;
const stateOf = (): string => (together() ? (A.state as RoomState).state : 'none');

/** A room of A's with B in it, in its lobby: made anew (no more than the server lets one address make in a minute). */
async function rebuild(): Promise<void> {
  for (const c of [A, B]) if (c.state) await ask(c, { t: 'room.leave' });
  const made = await ask(A, { t: 'room.create', options: { scenario: 'microwave', teams: 2, bugs: 1, turnSeconds: 15 }, visibility: 'private', ranked: false });
  await A.until(() => !!A.state, 2000);
  const code = (A.state as RoomState | null)?.code;
  if (made !== 'ok' || !code) return fail(`the script's own room could not be made: ${made}`);
  const joined = await ask(B, { t: 'room.join', code });
  if (joined !== 'ok') fail(`the script's own room could not be joined: ${joined}`);
  await A.until(() => together(), 2000);
}

/** The match of A and B played to its end, as fast as the server lets a match be played. */
async function playOut(): Promise<void> {
  const had = A.results;
  for (let k = 0; k < 1500 && A.results === had && together(); k++) {
    for (const c of [A, B]) c.play(20, 20);
    await sleep(100);
  }
}

/** The room of A and B brought to `target` (false: it could not be). */
async function ensure(target: Target): Promise<boolean> {
  if (target === 'none') {
    for (const c of [A, B]) if (c.state) await ask(c, { t: 'room.leave' });
    return !A.state && !B.state;
  }
  for (let tries = 0; tries < 3; tries++) {
    if (!together() || (A.state as RoomState).ranked || (A.state as RoomState).slots.filter((s) => s.state === 'player').length !== 2) await rebuild();
    if (!together()) continue;
    let s = stateOf();
    if (s === target) return true;
    if (target === 'lobby') {
      if (s === 'countdown') await ask(hostOf(), { t: 'lobby.cancel' });
      else if (s === 'results') for (const c of [A, B]) await ask(c, { t: 'lobby.back' });
      else await rebuild();
      await A.until(() => stateOf() === 'lobby', 2000);
      if (stateOf() === 'lobby') return true;
      continue;
    }
    // (towards a match: from the lobby, every seat taken or closed, the other ready, Start)
    if (s === 'results') {
      for (const c of [A, B]) await ask(c, { t: 'lobby.back' });
      await A.until(() => stateOf() === 'lobby', 2000);
      s = stateOf();
    }
    if (s === 'lobby') {
      const st = A.state as RoomState;
      for (const [i, slot] of st.slots.entries()) if (slot.state === 'open' || slot.state === 'computer') await ask(hostOf(), { t: 'lobby.slot', slot: i, set: 'closed' });
      const m = memberOf();
      if (!m.slot?.ready) await ask(m, { t: 'lobby.ready', on: true });
      const started = await ask(hostOf(), { t: 'lobby.start' });
      if (started !== 'ok') {
        await rebuild();
        continue;
      }
      await A.until(() => stateOf() !== 'lobby', 2000);
      s = stateOf();
    }
    if (target === 'countdown') {
      if (s === 'countdown') return true;
      if (s === 'match') await rebuild();
      continue;
    }
    if (s === 'countdown') {
      await A.until(() => stateOf() === 'match', 6000);
      await A.until(() => A.lock !== null && B.lock !== null, 6000);
      s = stateOf();
    }
    if (target === 'match') {
      if (s === 'match') return true;
      continue;
    }
    if (s === 'match') await playOut();
    await A.until(() => stateOf() === 'results', 3000);
    if (stateOf() === 'results') return true;
  }
  return false;
}

async function sweep(target: Target): Promise<void> {
  say(`   the room in "${target}"`);
  for (const [name, make, last] of MESSAGES) {
    for (const role of ['host', 'member', 'outsider'] as const) {
      if (target === 'none' && role !== 'outsider') continue;
      if (target !== 'none' && !(await ensure(target))) {
        fail(`the room could not be brought to "${target}" before ${name}`);
        continue;
      }
      // (in a countdown there are three seconds: the state is made anew for each message)
      const c = target === 'none' || role === 'outsider' ? C : role === 'host' ? hostOf() : memberOf();
      const other = c === A ? B : A;
      const st = target === 'none' ? null : (A.state as RoomState);
      const slotOf = (who: NetClient): number => st?.slots.findIndex((q) => q.state === 'player' && q.member === who.me) ?? -1;
      const x: Ctx = role === 'outsider' ? { code: st?.code ?? 'K7QF', me: 0, other: 1, mySlot: 0, otherSlot: 1 } : { code: st?.code ?? 'K7QF', me: c.me, other: other.me, mySlot: slotOf(c), otherSlot: Math.max(0, slotOf(other)) };
      const m = make(x);
      const t = String(m.t);
      // (what the one before changed has reached everyone by now)
      if (role !== 'host' && HOST_ONLY.has(t)) await sleep(80);
      const before = JSON.stringify(hostOf().state);
      const at = target === 'none' ? 'none' : stateOf();
      let code: string;
      if (UNANSWERED.has(t)) {
        c.tell(m);
        await sleep(60);
        code = c.open ? 'sent' : 'closed';
      } else code = await ask(c, m);
      note(at, role, name, code);
      count('lobby messages');
      if (code === 'none') fail(`${name} by the ${role} in "${at}": no answer`);
      if (code === 'closed' && t !== 'bye') fail(`${name} by the ${role} in "${at}": the connection was closed`);
      // (what only the host may do, by anyone else: refused, and the room as it was)
      if (role !== 'host' && HOST_ONLY.has(t)) {
        await sleep(60);
        if (code === 'ok') fail(`${name} by the ${role} in "${at}": taken, though only the host may`);
        else if (target !== 'none' && at !== 'countdown' && JSON.stringify(hostOf().state) !== before && stateOf() === at) fail(`${name} by the ${role} in "${at}": refused (${code}), but the room changed`);
      }
      // (one who is not in the room, and is in one now: it made its own, and leaves it)
      if (c === C && C.state) await ask(C, { t: 'room.leave' });
      if (last && role !== 'outsider' && target !== 'none') await sleep(100);
      if (!c.open) fail(`${name} by the ${role} in "${at}": the connection is gone`);
    }
  }
  await healthy(`every message with the room in "${target}"`);
}

/** In a match: a batch with more ticks than one may carry, batches faster than the match is played, another seat's ticks. */
async function matchOwn(): Promise<void> {
  say('3. A match\'s own messages');
  if (!(await ensure('match'))) return fail('no match for the match\'s own messages');
  await call(server.http, 'GET', '/api/admin/stats?reset=1', undefined, server.admin);
  const turn = [A, B].find((c) => c.lock?.own) ?? A;
  const idle = turn === A ? B : A;
  let tick = turn.lock?.tick ?? 0;
  const refusedBefore = idle.refused.length;
  idle.tell({ t: 'inputs', from: tick, upTo: tick + 6, changes: [[tick, { fire: true }]] });
  await sleep(200);
  if (idle.refused.length === refusedBefore) fail("another seat's ticks were not refused");
  // (changes of input that are none: a number JSON reads as infinity, a field of another type, one the game has not.
  // None reaches the match: the same ticks, sent again as they should be, are taken)
  let had = turn.refused.length;
  const CHANGES = ['{"faceX":1e999}', '{"pitch":-1e999}', '{"weapon":"x"}', '{"move":7}', '{"nope":1}', '{"mark":[0,1e999,0]}', '{"place":[1,2,3]}', '{"__proto__":{"move":1}}', '[]', 'null', '"fire"'];
  for (const change of CHANGES) turn.raw(`{"t":"inputs","from":${tick},"upTo":${tick + 6},"changes":[[${tick},${change}]]}`);
  await sleep(300);
  if (!turn.open) fail('a batch with a change that is no input closed the connection');
  turn.tell({ t: 'inputs', from: tick, upTo: tick + 6, changes: [] });
  await sleep(200);
  if (turn.refused.length !== had) fail(`a change that is no input was played: the ticks after it are refused (${turn.refused.slice(had).join('; ')})`);
  tick += 6;
  count('match messages', CHANGES.length);
  had = turn.refused.length;
  turn.tell({ t: 'inputs', from: tick, upTo: tick + 100_000, changes: [] });
  await sleep(200);
  if (turn.refused.length === had) fail('a batch of 100 000 ticks was not refused');
  had = turn.refused.length;
  turn.tell({ t: 'inputs', from: tick + 50, upTo: tick + 56, changes: [] });
  await sleep(200);
  if (turn.refused.length === had) fail('ticks out of order were not refused');
  // (as many ticks as a batch may carry, again and again: the room's pace holds them back)
  had = turn.refused.length;
  let from = tick;
  for (let k = 0; k < 8; k++) {
    turn.tell({ t: 'inputs', from, upTo: from + 600, changes: [] });
    from += 600;
  }
  await sleep(400);
  if (turn.refused.length === had) fail('eight batches of 600 ticks at once were all taken: the match was stepped far faster than it is played');
  const stats = (await call(server.http, 'GET', '/api/admin/stats', undefined, server.admin)).body as { loop?: { max: number } };
  say(`   the loop's longest stall while it took them: ${stats.loop?.max ?? '?'} ms`);
  if ((stats.loop?.max ?? 0) > 250) fail(`batches of ticks stalled the loop for ${stats.loop?.max} ms`);
  count('match messages', 4);
  await healthy("the match's own messages");
  await rebuild();
}

// ---- 2b. the accounts' API ----

async function http(): Promise<void> {
  say('5. The accounts\' API');
  const paths = ['/api/players/%E0%A4%A', '/api/players/..%2F..%2Fetc%2Fpasswd', `/api/players/${'A'.repeat(5000)}`, '/api/matches/99999999999999999999', '/api/matches/-1', '/api/rankings?scope=__proto__&offset=-1&limit=1e9', '/api/rankings?scope=all&offset=NaN', '/api/nope', '/api/admin/config', '/api/admin/reports', '/api/admin/stats', '/api/me/export', '/api//login', '/api/auth/discord/callback?state=x&code=y', '/api/auth/discord?back=javascript:alert(1)'];
  for (const p of paths) {
    const r = await call(server.http, 'GET', p);
    if (r.status >= 500) fail(`GET ${p.slice(0, 60)}: ${r.status}`);
    count('http');
  }
  const bodies: [string, string, string | Record<string, unknown>][] = [
    ['POST', '/api/login', '{"name":'],
    ['POST', '/api/login', 'null'],
    ['POST', '/api/login', '[1,2]'],
    ['POST', '/api/login', { name: { $gt: '' }, password: ['x'] }],
    ['POST', '/api/login', { name: "x' OR '1'='1", password: "x' OR '1'='1" }],
    ['POST', '/api/signup', { name: 'A'.repeat(17_000), email: 'a@b.cd', password: '12345678', back: 'http://localhost:5173/' }],
    ['POST', '/api/signup', { name: 'Mallory', email: 'a@b.cd', password: '12345678', back: 'https://evil.example/' }],
    ['POST', '/api/forgot', { email: 'nobody@example.test', back: 'javascript:alert(1)' }],
    ['POST', '/api/reset', { token: '../../x', password: '12345678' }],
    ['POST', '/api/confirm', { token: { length: 32 } }],
  ];
  for (const [method, path, body] of bodies) {
    const r = await call(server.http, method, path, body);
    if (r.status >= 500 || r.status === 200) fail(`${method} ${path} ${JSON.stringify(body).slice(0, 50)}: ${r.status}`);
    count('http');
  }
  // (an admin's calls by one who is not: refused; a token that is nobody's)
  const mallory = Object.values(server.sessions)[0];
  for (const [method, path, body] of [['POST', '/api/admin/ban', { name: 'Overseer', reason: 'x', days: 1 }], ['POST', '/api/admin/rename', { name: 'Overseer', to: 'Loser' }], ['POST', '/api/admin/drain', { minutes: 0 }], ['PUT', '/api/admin/config', { id: 'limits.connections', value: 1 }], ['GET', '/api/admin/reports', undefined], ['GET', '/api/admin/stats', undefined]] as const) {
    const r = await call(server.http, method, path, body, mallory);
    if (r.status !== 403) fail(`${method} ${path} by a player: ${r.status}`);
    const none = await call(server.http, method, path, body, 'x'.repeat(4000));
    if (none.status !== 401) fail(`${method} ${path} with no session: ${none.status}`);
    count('http', 2);
  }
  // (its own account deleted without its password)
  const del = await call(server.http, 'POST', '/api/me/delete', { name: 'nope' }, mallory);
  if (del.status !== 403) fail(`an account deleted without the proof: ${del.status}`);
  // (a body that never comes: cut after ten seconds, the server not held)
  const t0 = Date.now();
  const slow = await new Promise<string>((done) => {
    const r = request({ host: '127.0.0.1', port: server.port, method: 'POST', path: '/api/login', headers: { 'content-type': 'application/json', 'content-length': 500 } }, (res) => {
      res.resume();
      res.on('end', () => done(`answered ${res.statusCode}`));
    });
    r.on('error', () => done('cut'));
    r.setTimeout(20_000, () => {
      r.destroy();
      done('never cut');
    });
    r.write('{"name":"Ana",');
  });
  if (slow !== 'cut' || Date.now() - t0 > 13_000) fail(`a body that never comes: ${slow} after ${Date.now() - t0} ms`);
  count('http', 2);
  await healthy('the API, what is not a call of it');
  // (sign-ins tried: twelve a minute from one address)
  const tries: number[] = [];
  for (let k = 0; k < 15; k++) tries.push((await call(server.http, 'POST', '/api/login', { name: `Nobody${k}`, password: 'wrong wrong' })).status);
  if (!tries.includes(429) || tries.filter((s) => s === 401).length > 12) fail(`sign-ins tried: ${tries.join(',')}`);
  // (calls: so many a minute from one address; the last thing done, since it holds this address back for a minute)
  const codes = await Promise.all(Array.from({ length: 160 }, () => call(server.http, 'GET', '/api/info').then((r) => r.status)));
  const ok = codes.filter((s) => s === 200).length;
  if (ok > 120 || !codes.includes(429)) fail(`160 calls at once: ${ok} answered, ${codes.filter((s) => s === 429).length} told to wait`);
  count('http', 2);
  if (!server.alive()) fail('the server ended under the calls');
}

// ---- 5. the origins ----

async function origins(): Promise<void> {
  say('6. The origins (a server told the game\'s origins)');
  const s = await scratchServer({ env: { GAME_ORIGINS: 'https://game.example' } });
  try {
    for (const [origin, want] of [['https://game.example', true], ['https://evil.example', false], ['https://game.example.evil.example', false], ['null', false], [undefined, false]] as const) {
      const c = new NetClient(s.ws, origin === undefined ? {} : { origin });
      const open = await c.ready(3000);
      if (open !== want) fail(`a socket from ${origin ?? 'no origin'}: ${open ? 'opened' : 'refused'}`);
      c.close();
      count('origins');
    }
    const ours = await call(s.http, 'GET', '/api/info', undefined, undefined, { origin: 'https://game.example' });
    const theirs = await call(s.http, 'GET', '/api/info', undefined, undefined, { origin: 'https://evil.example' });
    if (ours.headers.get('access-control-allow-origin') !== 'https://game.example' || theirs.headers.get('access-control-allow-origin') !== null) fail(`CORS: ours ${ours.headers.get('access-control-allow-origin')}, theirs ${theirs.headers.get('access-control-allow-origin')}`);
    count('origins', 2);
  } finally {
    await s.stop();
  }
  // (and a tool with no origin, where that is allowed)
  const t = await scratchServer({ env: { GAME_ORIGINS: 'https://game.example', ALLOW_NO_ORIGIN: '1' } });
  try {
    const c = new NetClient(t.ws);
    if (!(await c.ready(3000))) fail('a tool with no origin, allowed: refused');
    c.close();
    const evil = new NetClient(t.ws, { origin: 'https://evil.example' });
    if (await evil.ready(3000)) fail('another page, with tools allowed: opened');
    evil.close();
    count('origins', 2);
  } finally {
    await t.stop();
  }
}

// ---- the run ----

const t0 = Date.now();
server = await scratchServer({ accounts: ['Mallory'] });
say(`A room server of the script's own: ${server.ws}`);
try {
  await healthy('the start');
  await frames();
  await floods();
  // (the rest makes more rooms than one address may in a minute: a second server, the same but for that setting)
  await server.stop();
  server = await scratchServer({ accounts: ['Mallory'], settings: { 'limits.roomsMinute': 100_000, 'limits.roomsHour': 100_000 } });
  logSeen = 0;
  errSeen = 0;
  say('4. Every message of the lobby, in every state, by the host, a member and one who is not in the room');
  A = new NetClient(server.ws);
  B = new NetClient(server.ws);
  C = new NetClient(server.ws);
  await Promise.all([A.ready(), B.ready(), C.ready()]);
  if ((await A.hello(guestOf('Alice'))) !== 'ok' || (await B.hello(guestOf('Bob'))) !== 'ok' || (await C.hello(guestOf('Carol'))) !== 'ok') fail('the script\'s own clients were not let in');
  for (const target of ['none', 'lobby', 'countdown', 'match', 'results'] as const) await sweep(target);
  await matchOwn();
  for (const c of [A, B, C]) c.close();
  await http();
  await origins();
} catch (e) {
  fail(`the script itself failed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  await server.stop();
}

say('');
say('What each role was answered, by the state of the room:');
for (const [key, row] of [...table.entries()].sort()) say(`  ${key.padEnd(22)} ${[...row.entries()].sort((a, b) => b[1] - a[1]).map(([code, n]) => `${code} ×${n}`).join(', ')}`);
say('');
say(`Tried: ${Object.entries(tried).map(([k, n]) => `${n} ${k}`).join(', ')}; in ${Math.round((Date.now() - t0) / 1000)} s.`);
if (findings.length === 0) say('The server handled all of it.');
else {
  say(`${findings.length} that the server did not handle:`);
  for (const f of findings) say(`  - ${f}`);
}
process.exit(findings.length === 0 ? 0 : 1);
