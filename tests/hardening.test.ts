import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { drainLine, failText } from '../src/online/texts';
import { Brain, SKILLS } from '../src/game/brain';
import { Match, NO_INPUT, type MatchInput } from '../src/game/match';
import { computerGrowth } from '../src/game/progress';
import { SPECIES } from '../src/game/species';
import { INPUT_FIELDS, isInputChange, readToServer } from '../src/net/protocol';
import { PROTOCOL2, readToServer2 } from '../src/net/protocol2';
import { copyInput, GONE, inputChange } from '../src/sim/record';
import { SCENARIOS } from '../src/terrain/scenarios';
import { Terrain } from '../src/terrain/Terrain';
import { Api, banLine, hashPassword, REPORTS_LEAST } from '../server/api';
import { addressOf, originOk } from '../server/front';
import { DRAIN_LAST_MS, LIMITS } from '../server/limits';
import { LogMailer } from '../server/mail';
import { Config } from '../server/config';
import { Online } from '../server/online';
import { Results } from '../server/results';
import { bugNameOk, hasBadWord, isReserved, nameKey, playerNameWhy, spareName } from '../server/names';
import { DELETED_NAME, SESSION_MS, SESSION_SLIDE_MS, SqliteStore, type User } from '../server/store';
import { Client, guest, idle, makeRoom, startMatch, world, type World } from './helpers/online';

/**
 * P5, "Hardening" (docs/ONLINE_PLAN.md, §11 and §15): names, origins, limits, bans, draining, an account deleted and
 * exported. Each over the real store (in memory) and, where a connection is concerned, the real online side.
 */

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

const BACK = 'http://localhost:5173/';
const DAY = 24 * 3600 * 1000;
type Answer = { status: number; body: Record<string, unknown>; headers: Headers };
type Call = (method: string, path: string, body?: unknown, token?: string, headers?: Record<string, string>) => Promise<Answer>;

/** The accounts' API over a world's store, on a port of its own, wired to the world's online side as the server wires it. */
async function apiOf(w: World, options: { origins?: string[]; address?: () => string; bodyMs?: number } = {}): Promise<{ call: Call; api: Api; port: number }> {
  const mail = new LogMailer();
  mail.send = (m) => (mail.sent.push(m), Promise.resolve(true));
  const api = new Api(w.store, { mailer: mail, clock: () => w.time.now, origins: options.origins, bodyMs: options.bodyMs, ...(options.address ? { address: options.address } : {}) });
  api.live = w.online;
  server = createServer((req, res) => {
    if (!api.handles(req, res)) res.end('not the api');
  });
  await new Promise<void>((r) => server?.listen(0, r));
  const port = (server.address() as AddressInfo).port;
  const call: Call = async (method, path, body, token, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {}, headers: r.headers };
  };
  return { call, api, port };
}

/** An account of the world with a real password, and an admin. */
async function withPassword(w: World, user: User, password: string): Promise<void> {
  w.store.setPassword(user.id, await hashPassword(password));
}

describe('names (D48)', () => {
  it('the folded key: lower case, no separators, 0 as o and 1 as l', () => {
    expect(nameKey('Ana_1')).toBe('anal');
    expect(nameKey('ana l')).toBe('anal');
    expect(nameKey('B0B-the Ant')).toBe('bobtheant');
    expect(nameKey('Rui')).not.toBe(nameKey('Rui2'));
  });

  it('the names kept for the game, whatever their case, separators and look-alike digits', () => {
    for (const n of ['Admin', 'adm1n', 'A_d-m i n', 'MODERATOR', 'Computer', 'c0mputer', 'Guest', 'System', 'Red', 'blue', 'Gr33n', 'Gold', 'Bugs in the Box', 'Deleted player']) expect(isReserved(n), n).toBe(true);
    for (const n of ['Ana', 'Admiral', 'Guest Ana', 'Redmond', 'Golden', 'Player 48213']) expect(isReserved(n), n).toBe(false);
  });

  it('the word list: anywhere for the long ones, as a whole word for the short ones, with digits and separators folded', () => {
    for (const n of ['fuck', 'F_u-c k', 'xXfuckXx', 'Fvck off', 'sh1thead', 'b1tch', 'a55hole', 'n1gger', 'big dick', 'Dick', 'T1ts', 'merda99']) expect(hasBadWord(n), n).toBe(n !== 'Fvck off');
    // (names that only hold a short word inside another are names)
    for (const n of ['Cassandra', 'Dickens', 'Ana1', 'Ana', 'Scrape', 'Titan', 'Essex', 'Nazir', 'Therapist Bob', 'Cockroach', 'Yoshito']) expect(hasBadWord(n), n).toBe(false);
    // (accents do not hide a word)
    expect(hasBadWord('cabrão')).toBe(true);
  });

  it('one check for a player: the form, the kept names, the list; a bug only the list', () => {
    expect(playerNameWhy('Ana')).toBeNull();
    expect(playerNameWhy('ab')).toContain('3 to 20');
    expect(playerNameWhy('Admin')).toContain('not allowed');
    expect(playerNameWhy('xXfuckXx')).toContain('not allowed');
    expect([bugNameOk(''), bugNameOk('Zé'), bugNameOk('Red'), bugNameOk('Sh1thead'), bugNameOk("D'ick"), bugNameOk('Dickens')]).toEqual([true, true, true, false, false, true]);
    expect(spareName(48213 - 10000)).toBe('Player 48213');
    expect(playerNameWhy(spareName(123456789))).toBeNull();
  });

  it('an account is unique on its key: one that reads as another is taken, at sign-up and for a guest', async () => {
    const w = world('Ana_1');
    const { call } = await apiOf(w);
    const up = (name: string): Promise<Answer> => call('POST', '/api/signup', { name, email: `${name.replace(/[^a-z]/gi, '')}${name.length}@example.pt`, password: '12345678', back: BACK });
    expect((await up('ana l')).body.error).toBe('that name is taken');
    expect((await up('ANA-L')).body.error).toBe('that name is taken');
    expect((await up('Admin')).body.error).toContain('not allowed');
    expect((await up('big dick')).body.error).toContain('not allowed');
    expect((await up('Ana 2')).status).toBe(200);
    expect(w.store.userByKey('a n a 2')?.name).toBe('Ana 2');
    // (a guest may not pass for an account by its look-alike, nor take a name the check refuses: D8, D48)
    const g = new Client(w);
    expect(g.hello({ guest: guest('ana l', 'a') })).toBe('name-taken');
    expect(g.hello({ guest: guest('Moderator', 'a') })).toBe('name-refused');
    expect(g.hello({ guest: guest('xXfuckXx', 'a') })).toBe('name-refused');
    expect(g.hello({ guest: guest('Rui', 'a') })).toBe('ok');
    expect(failText('name-refused')).toContain('not allowed');
  });

  it("the names of bugs pass the list: a guest's in the lobby, an account's in its profile", async () => {
    const w = world('Ana');
    const { call } = await apiOf(w);
    expect((await call('PUT', '/api/profile', { teams: { ant: ['Zé', 'Sh1thead'] } }, w.sessions[0])).body.error).toContain('not allowed');
    expect((await call('PUT', '/api/profile', { teams: { ant: ['Zé', 'Formiga'] } }, w.sessions[0])).status).toBe(200);
    const g = new Client(w);
    g.hello({ guest: guest('Rui', 'b') });
    makeRoom(g);
    expect(g.ask({ t: 'lobby.pick', names: ['Bob', 'fuck you'] })).toBe('name-refused');
    expect(g.ask({ t: 'lobby.pick', names: ['Bob', 'Tom'] })).toBe('ok');
  });

  it('a file made before keys is carried over: the older account keeps the key, the later one is noted and kept apart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bugs-keys-'));
    const path = join(dir, 'old.db');
    try {
      const old = new DatabaseSync(path);
      old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, pass TEXT, discord TEXT UNIQUE, created INTEGER NOT NULL, email TEXT, confirmed INTEGER NOT NULL DEFAULT 0, admin INTEGER NOT NULL DEFAULT 0, seen INTEGER);`);
      const add = old.prepare('INSERT INTO users (name, created, email) VALUES (?, ?, ?)');
      for (const [i, n] of ['Ana_1', 'Rui', 'ana l', 'Admin'].entries()) add.run(n, i, `u${i}@example.pt`);
      old.close();
      const store = new SqliteStore(path);
      expect(store.notes).toHaveLength(2);
      // (a table that came later is there, empty)
      expect(store.rankedLeaves(1, 0)).toEqual([]);
      expect(store.notes[0]).toContain('account 3 "ana l" reads as account 1 "Ana_1"');
      expect(store.notes[1]).toContain('"Admin" has a name the lists refuse now');
      // (both still sign in by their names; the key is the older one's; nobody new takes either reading)
      expect([store.userByName('Ana_1')?.id, store.userByName('ana l')?.id, store.userByKey('ANAL')?.id]).toEqual([1, 3, 1]);
      expect(store.nameClashes().map((u) => u.name)).toEqual(['ana l']);
      expect(store.createUser('a-n-a-l', 'new@example.pt', 'h', null, 9)).toBeNull();
      expect(store.createUser('Eva', 'eva@example.pt', 'h', null, 9)?.name).toBe('Eva');
      // (an admin renames the later one: it has a key of its own from then on)
      expect(store.renameUser(3, 'Rui')).toBe(false);
      expect(store.renameUser(3, 'Player 48213')).toBe(true);
      expect([store.userByKey('player 482l3')?.id, store.nameClashes()]).toEqual([3, []]);
      store.close();
      // (opened again: nothing more to do)
      const again = new SqliteStore(path);
      expect(again.notes).toEqual([]);
      again.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('origins, the proxy, the limits of HTTP (§11.6)', () => {
  it('CORS: any page in development; with the origins given, only a page of theirs reads an answer', async () => {
    const w = world();
    const dev = await apiOf(w);
    expect((await dev.call('GET', '/api/info', undefined, undefined, { origin: 'http://evil.example' })).headers.get('access-control-allow-origin')).toBe('*');
    server?.close();
    const live = await apiOf(w, { origins: ['https://game.example'] });
    const ours = await live.call('GET', '/api/info', undefined, undefined, { origin: 'https://game.example' });
    expect([ours.headers.get('access-control-allow-origin'), ours.headers.get('vary')]).toEqual(['https://game.example', 'origin']);
    const theirs = await live.call('GET', '/api/info', undefined, undefined, { origin: 'https://evil.example' });
    expect([theirs.status, theirs.headers.get('access-control-allow-origin')]).toEqual([200, null]);
    // (a browser's question before a call is answered the same way, and is not counted)
    const pre = await live.call('OPTIONS', '/api/login', undefined, undefined, { origin: 'https://evil.example' });
    expect([pre.status, pre.headers.get('access-control-allow-origin')]).toEqual([204, null]);
    expect(ours.body).toMatchObject({ protocol: PROTOCOL2, draining: null, tuning: { hash: expect.any(String) } });
  });

  it('the socket: any origin in development; with the origins given, theirs only, and a tool with none only if allowed', () => {
    expect([originOk('http://evil.example', [], false), originOk(undefined, [], false)]).toEqual([true, true]);
    const ours = ['https://game.example', 'https://test.game.example'];
    expect(originOk('https://game.example', ours, false)).toBe(true);
    expect(originOk('https://test.game.example', ours, false)).toBe(true);
    expect(originOk('https://evil.example', ours, false)).toBe(false);
    expect(originOk('https://game.example.evil.example', ours, true)).toBe(false);
    expect([originOk(undefined, ours, false), originOk('', ours, false), originOk(undefined, ours, true)]).toEqual([false, false, true]);
  });

  it("behind a proxy the address is the last one it appended; with no proxy trusted, the socket's, whatever the header says", () => {
    const req = (header: string | undefined): never => ({ headers: header === undefined ? {} : { 'x-forwarded-for': header }, socket: { remoteAddress: '10.9.9.9' } }) as never;
    expect(addressOf(req('1.1.1.1, 2.2.2.2'), true)).toBe('2.2.2.2');
    expect(addressOf(req('1.1.1.1, 2.2.2.2'), false)).toBe('10.9.9.9');
    expect(addressOf(req(undefined), true)).toBe('10.9.9.9');
  });

  it('every address: so many calls a minute, counted by the address the proxy gives; changed by an admin with no restart', async () => {
    const w = world();
    let from = '5.5.5.5';
    const { call } = await apiOf(w, { address: () => from });
    w.config.set('limits.httpMinute', 20);
    let codes: number[] = [];
    for (let k = 0; k < 22; k++) codes.push((await call('GET', '/api/info')).status);
    expect([codes.filter((c) => c === 200).length, codes.filter((c) => c === 429).length]).toEqual([20, 2]);
    // (another address is not held back by it; a minute later nor is the first)
    from = '6.6.6.6';
    expect((await call('GET', '/api/info')).status).toBe(200);
    from = '5.5.5.5';
    w.time.now += 61_000;
    expect((await call('GET', '/api/info')).status).toBe(200);
    w.config.set('limits.httpMinute', null);
    codes = [];
    for (let k = 0; k < 30; k++) codes.push((await call('GET', '/api/info')).status);
    expect(codes.every((c) => c === 200)).toBe(true);
  });

  it('a body that does not come in time is dropped, and the server goes on', async () => {
    const w = world();
    const { call, port } = await apiOf(w, { bodyMs: 150 });
    const slow = await new Promise<string>((done) => {
      const r = request({ port, host: '127.0.0.1', method: 'POST', path: '/api/login', headers: { 'content-type': 'application/json', 'content-length': 100 } }, (res) => {
        res.resume();
        res.on('end', () => done(`answered ${res.statusCode}`));
      });
      r.on('error', () => done('cut'));
      r.write('{"name":');
    });
    expect(slow).toBe('cut');
    expect((await call('GET', '/api/info')).status).toBe(200);
  });
});

describe('ranked leaves of the day (§11.4)', () => {
  it('a restart keeps them; a new UTC day has none, and the sweep takes the old ones', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bugs-leaves-'));
    const path = join(dir, 'leaves.db');
    try {
      const store = new SqliteStore(path);
      const u = store.createUser('Ana', 'ana@example.pt', 'h', null, 0) as User;
      const other = store.createUser('Rui', 'rui@example.pt', 'h', null, 0) as User;
      const time = { now: 500 * DAY + 3600_000 };
      const make = (s: SqliteStore): Online => new Online(s, new Results(s, new Config(s)), { clock: () => time.now, log: () => undefined });
      const first = make(store);
      for (let k = 0; k < 3; k++) {
        expect(first.stopped(u.id, time.now)).toBeNull();
        first.leftRanked(u.id, time.now);
        time.now += 60_000;
      }
      expect(first.stopped(u.id, time.now)?.code).toBe('ranked-leaves');
      expect(first.stopped(other.id, time.now)).toBeNull();
      store.close();
      // (the server starts again on the same file: the stop holds, for its hour)
      const again = new SqliteStore(path);
      const second = make(again);
      expect(second.stopped(u.id, time.now)?.code).toBe('ranked-leaves');
      time.now += 3600_000;
      expect(second.stopped(u.id, time.now)).toBeNull();
      // (a fourth leave the same day stops it again; the next day starts from none)
      second.leftRanked(u.id, time.now);
      expect(second.stopped(u.id, time.now)?.code).toBe('ranked-leaves');
      time.now = 501 * DAY + 1000;
      expect(second.stopped(u.id, time.now)).toBeNull();
      second.leftRanked(u.id, time.now);
      expect(second.stopped(u.id, time.now)).toBeNull();
      // (the sweep takes the days before; today's stay)
      expect(again.rankedLeaves(u.id, 0)).toHaveLength(5);
      expect(again.sweep(time.now)).toBe(4);
      expect(again.rankedLeaves(u.id, 0)).toEqual([501 * DAY + 1000]);
      // (an account deleted leaves none behind)
      again.deleteUser(u.id, null, time.now);
      expect(again.rankedLeaves(u.id, 0)).toEqual([]);
      again.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('sessions (§11.1)', () => {
  it('a session slides: used in its last 15 days it is good for 30 more; left alone it ends', () => {
    const store = new SqliteStore(':memory:');
    const u = store.createUser('Ana', 'ana@example.pt', 'h', null, 0) as User;
    const token = store.newSession(u.id, SESSION_MS);
    // (used early: its end stays where it was)
    expect(store.session(token, SESSION_MS - SESSION_SLIDE_MS - 1000)).toBe(u.id);
    expect(store.session(token, SESSION_MS - 1)).toBe(u.id);
    // (that use was in its last days: it is good for its whole time again from then)
    expect(store.session(token, SESSION_MS + 10 * DAY)).toBe(u.id);
    expect(store.session(token, SESSION_MS + 10 * DAY + SESSION_MS + 1)).toBeNull();
    store.close();
  });

  it('the hourly sweep takes what is out of date: sessions, links, requests, bans', () => {
    const store = new SqliteStore(':memory:');
    const a = store.createUser('Ana', 'ana@example.pt', 'h', null, 0) as User;
    const b = store.createUser('Rui', 'rui@example.pt', 'h', null, 0) as User;
    const old = store.newSession(a.id, 1000);
    const good = store.newSession(a.id, 9000);
    store.newLink(a.id, 'confirm', BACK, 1000);
    store.newLink(a.id, 'reset', BACK, 9000);
    store.putRequest(a.id, b.id, null, 0, 1000);
    store.putRequest(b.id, null, 'hash', 0, 9000);
    store.setBan(a.id, 1000, 'a day', b.id, 0);
    store.setBan(b.id, null, 'for good', a.id, 0);
    expect(store.sweep(5000)).toBe(4);
    expect([store.session(old, 500), store.session(good, 500)]).toEqual([null, a.id]);
    expect([store.requestsFrom(a.id, 0).length, store.requestsFrom(b.id, 0).length]).toEqual([0, 1]);
    expect([store.banOf(a.id, 0), store.banOf(b.id, 99_999)?.reason]).toEqual([null, 'for good']);
    expect(store.sweep(5000)).toBe(0);
    store.close();
  });

  it('signing out ends the live connection of that session; everywhere: of any; a new password too', async () => {
    const w = world('Ana', 'Eva');
    const { call } = await apiOf(w);
    const other = w.store.newSession(w.users[0].id, w.time.now + 30 * DAY);
    const a = new Client(w);
    expect(a.hello({ session: w.sessions[0] })).toBe('ok');
    // (another session of the account signs out: the live one is not that one's)
    expect((await call('POST', '/api/logout', undefined, other)).status).toBe(200);
    expect(a.wire.closed).toBe(false);
    expect((await call('POST', '/api/logout', undefined, w.sessions[0])).status).toBe(200);
    expect(a.wire.closed).toBe(true);
    expect(w.online.connections).toBe(0);
    // (it comes back by itself, and is told its session ended: on as a guest, D61)
    a.again();
    expect(a.hello({ session: w.sessions[0], guest: guest('Guest Ana', 'a') })).toBe('ok');
    expect([a.you?.kind, a.notices]).toEqual(['guest', ['session']]);
    // (everywhere)
    const e = new Client(w);
    const kept = w.store.newSession(w.users[1].id, w.time.now + 30 * DAY);
    expect(e.hello({ session: w.sessions[1] })).toBe('ok');
    expect((await call('POST', '/api/logout/all', undefined, kept)).status).toBe(200);
    expect(e.wire.closed).toBe(true);
    expect([w.store.session(kept, w.time.now), w.store.session(w.sessions[1], w.time.now)]).toEqual([null, null]);
  });

  it('in a match the seat is the account’s to the end: a session that ends does not close its connection there (D61)', async () => {
    const w = world('Ana', 'Eva');
    const { call } = await apiOf(w);
    const a = new Client(w);
    const b = new Client(w);
    a.hello({ session: w.sessions[0] });
    b.hello({ session: w.sessions[1] });
    const code = makeRoom(a);
    expect(b.ask({ t: 'room.join', code })).toBe('ok');
    startMatch(w, a, [b]);
    expect(a.state?.state).toBe('match');
    expect((await call('POST', '/api/logout/all', undefined, w.sessions[1])).status).toBe(200);
    expect(b.wire.closed).toBe(false);
  });
});

describe('bans, names and reports, by an admin (§11.4)', () => {
  it('only an admin; a ban tells the live connection till when and why, refuses the next hello, and ends with its time', async () => {
    const w = world('Boss', 'Ana', 'Eva');
    w.store.setAdmin('Boss', true);
    const { call } = await apiOf(w);
    const [boss, ana] = w.sessions;
    expect((await call('POST', '/api/admin/ban', { name: 'Eva', reason: 'x', days: 1 }, ana)).status).toBe(403);
    expect((await call('GET', '/api/admin/reports', undefined, ana)).status).toBe(403);
    expect((await call('GET', '/api/admin/stats', undefined, ana)).status).toBe(403);
    expect((await call('POST', '/api/admin/drain', { minutes: 1 }, ana)).status).toBe(403);
    expect((await call('POST', '/api/admin/ban', { name: 'Nobody', reason: 'x', days: 1 }, boss)).status).toBe(404);
    expect((await call('POST', '/api/admin/ban', { name: 'Ana', reason: '', days: 1 }, boss)).status).toBe(400);
    expect((await call('POST', '/api/admin/ban', { name: 'Ana', reason: 'x', days: -1 }, boss)).status).toBe(400);
    expect((await call('POST', '/api/admin/ban', { name: 'Boss', reason: 'x', days: 1 }, boss)).status).toBe(400);
    const a = new Client(w);
    expect(a.hello({ session: ana })).toBe('ok');
    const banned = await call('POST', '/api/admin/ban', { name: 'Ana', reason: 'spoiling matches', days: 2 }, boss);
    const until = w.time.now + 2 * DAY;
    expect([banned.status, banned.body.until]).toEqual([200, until]);
    const bye = a.read().find((m) => m.t === 'bye');
    expect(bye).toMatchObject({ code: 'banned', message: `until ${new Date(until).toISOString().slice(0, 10)}: spoiling matches` });
    expect(a.wire.closed).toBe(true);
    // (again: told the same, and closed; as a guest that changes to that account: refused)
    a.again();
    expect(a.hello({ session: ana })).toBe('none');
    expect(a.byes.at(-1)).toBe('banned');
    const g = new Client(w);
    g.hello({ guest: guest('Rui', 'b') });
    expect(g.ask({ t: 'identify', session: ana })).toBe('banned');
    // (its own account it still reads, with the ban; of other players it asks nothing)
    const me = await call('GET', '/api/me', undefined, ana);
    expect(me.body.ban).toEqual({ until, reason: 'spoiling matches' });
    expect((await call('POST', '/api/friends/request', { to: 'Eva' }, ana)).status).toBe(403);
    expect((await call('POST', '/api/reports', { name: 'Eva', reason: 'cheating', room: 'K7QF' }, ana)).status).toBe(403);
    expect(((await call('GET', '/api/admin/reports', undefined, boss)).body.bans as { name: string }[]).map((q) => q.name)).toEqual(['Ana']);
    // (its time over: in again; one for good is lifted by the admin)
    w.time.now += 2 * DAY + 1;
    a.again();
    expect(a.hello({ session: ana })).toBe('ok');
    expect((await call('POST', '/api/admin/ban', { name: 'Ana', reason: 'again', days: null }, boss)).body.until).toBeNull();
    expect(banLine({ until: null, reason: 'again' })).toBe('again');
    w.time.now += 900 * DAY;
    expect(w.store.banOf(w.users[1].id, w.time.now)?.reason).toBe('again');
    expect((await call('POST', '/api/admin/ban', { name: 'Ana', off: true }, boss)).status).toBe(200);
    expect(w.store.banOf(w.users[1].id, w.time.now)).toBeNull();
    expect(failText('banned')).toContain('cannot play online');
  });

  it('a rename: the name asked for, or "Player NNNNN"; checked as any name; told to the live connection and its room, and kept matches follow', async () => {
    const w = world('Boss', 'Ana', 'Eva');
    w.store.setAdmin('Boss', true);
    const { call } = await apiOf(w);
    const [boss, ana, eva] = w.sessions;
    const match = w.store.addMatch({ code: 'K7QF', ranked: false, started: 1, ended: 2, scenario: 'desk', players: [{ seat: 0, user: w.users[1].id, name: 'Ana', species: 'ant', place: 1, left: false, stats: {}, ratings: {} }, { seat: 1, user: w.users[2].id, name: 'Eva', species: 'bee', place: 2, left: false, stats: {}, ratings: {} }] }, '{}', '[]');
    const a = new Client(w);
    const e = new Client(w);
    a.hello({ session: ana });
    e.hello({ session: eva });
    const code = makeRoom(a);
    expect(e.ask({ t: 'room.join', code })).toBe('ok');
    expect((await call('POST', '/api/admin/rename', { name: 'Ana', to: 'Eva' }, boss)).status).toBe(409);
    expect((await call('POST', '/api/admin/rename', { name: 'Ana', to: 'e v a' }, boss)).status).toBe(409);
    expect((await call('POST', '/api/admin/rename', { name: 'Ana', to: 'Admin' }, boss)).status).toBe(400);
    expect((await call('POST', '/api/admin/rename', { name: 'Ana', to: 'Anabela' }, ana)).status).toBe(403);
    const r = await call('POST', '/api/admin/rename', { name: 'Ana' }, boss);
    expect([r.status, r.body.name]).toEqual([200, expect.stringMatching(/^Player \d{5}$/)]);
    const name = r.body.name as string;
    a.read();
    e.read();
    expect([a.you?.name, a.notices.includes('renamed')]).toEqual([name, true]);
    expect(e.state?.members.map((m) => m.name)).toEqual([name, 'Eva']);
    expect(w.store.matchById(match)?.players.map((p) => p.name)).toEqual([name, 'Eva']);
    expect([w.store.userByName('Ana'), w.store.userByName(name)?.id]).toEqual([null, w.users[1].id]);
    // (the old name is free again)
    expect(w.store.createUser('Ana', 'ana2@example.pt', 'h', null, 5)?.name).toBe('Ana');
  });

  it('the reports: listed with who made them; three different accounts in a week put an account on the list; handled ones leave it', async () => {
    const w = world('Boss', 'Ana', 'Eva', 'Rui', 'Zed');
    w.store.setAdmin('Boss', true);
    const { call } = await apiOf(w);
    const [boss, ana, eva, rui] = w.sessions;
    for (const s of [ana, eva]) expect((await call('POST', '/api/reports', { name: 'Zed', reason: 'cheating', room: 'K7QF' }, s)).status).toBe(200);
    // (the same account twice is one account; an old report is not of this week)
    expect((await call('POST', '/api/reports', { name: 'Zed', reason: 'name', room: 'ABCD' }, ana)).status).toBe(200);
    w.store.addReport({ by: w.users[3].id, about: w.users[4].id, aboutName: 'Zed', room: 'OLDR', match: null, reason: 'cheating', created: w.time.now - 8 * DAY });
    let page = (await call('GET', '/api/admin/reports', undefined, boss)).body as { reports: { id: number; by: string; about: string; reason: string; handled: boolean }[]; often: { name: string; by: number }[] };
    expect([page.reports.length, page.often]).toEqual([4, []]);
    expect(REPORTS_LEAST).toBe(3);
    expect((await call('POST', '/api/reports', { name: 'Zed', reason: 'stalling', room: 'K7QF' }, rui)).status).toBe(200);
    page = (await call('GET', '/api/admin/reports', undefined, boss)).body as typeof page;
    expect(page.often).toEqual([{ name: 'Zed', by: 3 }]);
    expect(page.reports[0]).toMatchObject({ by: 'Rui', about: 'Zed', reason: 'stalling', handled: false });
    // (dealt with: off the list)
    for (const q of page.reports) expect((await call('POST', '/api/admin/reports', { id: q.id, handled: true }, boss)).status).toBe(200);
    expect((await call('POST', '/api/admin/reports', { id: 9999, handled: true }, boss)).status).toBe(404);
    page = (await call('GET', '/api/admin/reports', undefined, boss)).body as typeof page;
    expect([page.often, page.reports.every((q) => q.handled)]).toEqual([[], true]);
  });
});

describe('draining (D45)', () => {
  it('everyone is told, and whoever comes later; in the last minutes no room and no match; at the end `restart`, and nobody in', async () => {
    const w = world('Boss', 'Ana');
    w.store.setAdmin('Boss', true);
    const { call } = await apiOf(w);
    const a = new Client(w);
    const g = new Client(w);
    a.hello({ session: w.sessions[1] });
    g.hello({ guest: guest('Rui', 'b') });
    const code = makeRoom(a);
    expect(g.ask({ t: 'room.join', code })).toBe('ok');
    expect((await call('POST', '/api/admin/drain', { minutes: -1 }, w.sessions[0])).status).toBe(400);
    const until = w.time.now + 20 * 60_000;
    expect((await call('POST', '/api/admin/drain', { minutes: 20 }, w.sessions[0])).body.draining).toBe(until);
    expect(a.read().find((m) => m.t === 'notice' && m.code === 'draining')).toMatchObject({ until });
    expect((await call('GET', '/api/info')).body.draining).toBe(until);
    // (one who connects later is told in its welcome)
    const late = new Client(w);
    late.hello({ guest: guest('Zed', 'c') });
    expect(late.got.find((m) => m.t === 'welcome')).toMatchObject({ draining: until });
    // (with time enough: a room is made, a match may start)
    expect(late.ask({ t: 'room.create', options: {}, visibility: 'private', ranked: false })).toBe('ok');
    // (not after all: told, and it is as it was)
    expect((await call('POST', '/api/admin/drain', { minutes: null }, w.sessions[0])).body.draining).toBeNull();
    expect(a.read().find((m) => m.t === 'notice' && m.code === 'draining')).not.toHaveProperty('until');
    // (the last minutes: no room, no Start)
    await call('POST', '/api/admin/drain', { minutes: 20 }, w.sessions[0]);
    idle(w, [a, g, late], 20 * 60_000 - DRAIN_LAST_MS);
    const other = new Client(w);
    other.hello({ guest: guest('Eva', 'd') });
    expect(other.ask({ t: 'room.create', options: {}, visibility: 'private', ranked: false })).toBe('restart');
    expect(other.ask({ t: 'room.quick', ranked: false })).toBe('restart');
    expect(g.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    expect(a.ask({ t: 'lobby.start' })).toBe('restart');
    expect(failText('restart')).toContain('restarts soon');
    // (the end: everyone told `restart`, which a client tries again by itself; nobody is let in till the server starts again)
    idle(w, [a, g, late, other], DRAIN_LAST_MS + 1000);
    for (const c of [a, g, late, other]) {
      c.read();
      expect([c.byes.at(-1), c.wire.closed]).toEqual(['restart', true]);
    }
    expect(w.online.connections).toBe(0);
    const again = new Client(w);
    expect([again.wire.closed, again.wire.inbox[0]]).toEqual([true, expect.objectContaining({ t: 'bye', code: 'restart' })]);
    expect(w.log.some((l) => l.startsWith('[drain] done'))).toBe(true);
  });

  it('the bar says the minutes left', () => {
    expect(drainLine(14.2 * 60_000)).toBe('The server restarts in 15 minutes. Matches that are not over by then are lost.');
    expect(drainLine(40_000)).toBe('The server restarts in a minute. Matches that are not over by then are lost.');
    expect(drainLine(-5)).toContain('a minute');
  });
});

describe('what the server measures of itself', () => {
  it('who is there, the loop, how long matches took to make, memory; an admin reads it, and may start it anew', async () => {
    const w = world('Boss', 'Ana');
    w.store.setAdmin('Boss', true);
    const { call } = await apiOf(w);
    const a = new Client(w);
    const g = new Client(w);
    a.hello({ session: w.sessions[1] });
    g.hello({ guest: guest('Rui', 'b') });
    const code = makeRoom(a);
    g.ask({ t: 'room.join', code });
    w.online.stats();
    startMatch(w, a, [g]);
    const s = (await call('GET', '/api/admin/stats?reset=1', undefined, w.sessions[0])).body as { connections: number; online: number; rooms: number; matches: number; starts: { n: number; max: number }; loop: { p99: number }; memory: { rss: number } };
    expect(s).toMatchObject({ connections: 2, online: 2, rooms: 1, matches: 1, starts: { n: 1 } });
    expect(s.memory.rss).toBeGreaterThan(10);
    expect(s.loop.p99).toBeGreaterThanOrEqual(0);
    expect(w.log.some((l) => l.includes(`made in ${s.starts.max} ms`))).toBe(true);
    expect(((await call('GET', '/api/admin/stats', undefined, w.sessions[0])).body.starts as { n: number }).n).toBe(0);
  });
});

describe('my data, and my account deleted (§11.7)', () => {
  /** Ana and Eva are friends and played two matches (one ranked); Rui asked Ana, Ana blocks Zed; Zed reported Ana, Ana reported Zed. */
  function lived(w: World): { casual: number; ranked: number } {
    const [ana, eva, rui, zed] = w.users;
    const s = w.store;
    s.addFriend(ana.id, eva.id, 5);
    s.putRequest(rui.id, ana.id, null, 6, w.time.now + DAY);
    s.putRequest(ana.id, zed.id, null, 6, w.time.now + DAY);
    s.setBlock(ana.id, zed.id, true, 7);
    s.setBlock(rui.id, ana.id, true, 7);
    s.addReport({ by: zed.id, about: ana.id, aboutName: 'Ana', room: 'K7QF', match: null, reason: 'cheating', created: 8 });
    s.addReport({ by: ana.id, about: zed.id, aboutName: 'Zed', room: 'K7QF', match: null, reason: 'name', created: 8 });
    s.setProfile(ana.id, { teams: { ant: ['Zé'] }, prefs: { offline: true } });
    s.addXp(ana.id, 'ant', 300);
    s.setGoalProgress(ana.id, 'q:first', 1, 9);
    s.giveReward(ana.id, 'title', 'rookie', 9);
    s.addBoon(ana.id, 'tough', 2);
    for (const u of [ana, eva]) for (const scope of ['all', 'ant']) s.setRating(u.id, scope, { rating: u === ana ? 1600 : 1400, rd: 50, vol: 0.06, games: 9, wins: 5, last: 9 });
    s.addPairGame(ana.id, eva.id, 3);
    const players = (ranked: boolean): Parameters<SqliteStore['addMatch']>[0]['players'] => [
      { seat: 0, user: ana.id, name: 'Ana', species: 'ant', place: 1, left: false, stats: { damage: 120 }, ratings: ranked ? { all: { before: 1500, after: 1512 } } : {} },
      { seat: 1, user: eva.id, name: 'Eva', species: 'bee', place: 2, left: false, stats: { damage: 80 }, ratings: ranked ? { all: { before: 1500, after: 1488 } } : {} },
    ];
    const casual = s.addMatch({ code: 'K7QF', ranked: false, started: 10, ended: 20, scenario: 'desk', players: players(false) }, '{}', '[]');
    const ranked = s.addMatch({ code: 'K7QG', ranked: true, started: 30, ended: 40, scenario: 'fridge', players: players(true) }, '{}', '[]');
    return { casual, ranked };
  }

  it('the export is the account’s own, with other accounts by their names only, and holds no password and no token', async () => {
    const w = world('Ana', 'Eva', 'Rui', 'Zed');
    await withPassword(w, w.users[0], 'correct horse');
    lived(w);
    const { call } = await apiOf(w);
    expect((await call('GET', '/api/me/export')).status).toBe(401);
    const r = await call('GET', '/api/me/export', undefined, w.sessions[0]);
    expect(r.status).toBe(200);
    const d = r.body as Record<string, unknown[]>;
    expect(d.account).toEqual([{ id: w.users[0].id, name: 'Ana', email: 'ana@example.pt', confirmed: 1, created: 0, seen: null, discord: 0, password: 1 }]);
    expect(d.profile).toEqual([{ teams: { ant: ['Zé'] }, prefs: { offline: true } }]);
    expect(d.experience).toEqual([{ species: 'ant', xp: 300 }]);
    expect((d.ratings as { scope: string }[]).map((q) => q.scope)).toEqual(['all', 'ant']);
    expect([d.goalProgress.length, d.rewards.length, d.boons.length, d.sessions.length]).toEqual([1, 1, 1, 1]);
    expect(d.friends).toEqual([{ name: 'Eva', since: 5 }]);
    expect((d.requestsSent as { to: string }[]).map((q) => q.to)).toEqual(['Zed']);
    expect(d.requestsReceived).toEqual([]);
    expect(d.blocked).toEqual([{ name: 'Zed', since: 7 }]);
    expect(d.reportsMade).toEqual([{ about: 'Zed', room: 'K7QF', match: null, reason: 'name', created: 8 }]);
    expect((d.matches as { name: string; place: number }[]).map((q) => [q.name, q.place])).toEqual([['Ana', 1], ['Ana', 1]]);
    // (nothing of the report made about it by another, of who blocks it, of a password's hash or a session's token)
    const text = JSON.stringify(d);
    expect(text).not.toContain('cheating');
    expect(text).not.toContain('scrypt');
    expect(text).not.toContain(w.sessions[0]);
    expect(text).not.toContain('rui@example.pt');
  });

  it('asked with the password again; then at once: what goes, and what stays for the other players', async () => {
    const w = world('Ana', 'Eva', 'Rui', 'Zed');
    await withPassword(w, w.users[0], 'correct horse');
    const { casual, ranked } = lived(w);
    const { call } = await apiOf(w);
    const [ana, eva] = w.users;
    const a = new Client(w);
    const e = new Client(w);
    a.hello({ session: w.sessions[0] });
    e.hello({ session: w.sessions[1] });
    const code = makeRoom(a);
    expect(e.ask({ t: 'room.join', code })).toBe('ok');
    // ---- not without the password
    expect((await call('POST', '/api/me/delete', { password: 'a guess' }, w.sessions[0])).status).toBe(403);
    expect((await call('POST', '/api/me/delete', {}, w.sessions[0])).status).toBe(403);
    expect((await call('POST', '/api/me/delete', { name: 'Ana' }, w.sessions[0])).status).toBe(403);
    expect((await call('POST', '/api/me/delete', { password: 'correct horse' })).status).toBe(401);
    expect(w.store.userByName('Ana')?.id).toBe(ana.id);
    // ---- with it: done at once
    expect((await call('POST', '/api/me/delete', { password: 'correct horse' }, w.sessions[0])).body).toEqual({ ok: true });
    const s = w.store;
    // (what goes: the account by its name, its email, its sessions, its profile and progress, its friends, requests and blocks, its ratings)
    expect([s.userByName('Ana'), s.userByEmail('ana@example.pt'), s.userById(ana.id), s.userByKey('ana')]).toEqual([null, null, null, null]);
    expect(s.session(w.sessions[0], w.time.now)).toBeNull();
    expect((await call('GET', '/api/me', undefined, w.sessions[0])).status).toBe(401);
    expect((await call('POST', '/api/login', { name: 'Ana', password: 'correct horse' })).status).toBe(401);
    const kept = s.keptOf(ana.id);
    for (const t of ['sessions', 'profile', 'experience', 'ratings', 'goals', 'goalProgress', 'goalSwaps', 'rewards', 'boons', 'ban']) expect(kept[t], t).toEqual([]);
    expect(kept.account).toEqual([{ id: ana.id, name: `${DELETED_NAME} #${ana.id}`, email: null, confirmed: 0, created: 0, seen: null, discord: 0, password: 0 }]);
    expect([s.friendsOf(eva.id), s.friendship(ana.id, eva.id)]).toEqual([[], null]);
    expect([s.requestsTo(ana.id, null, 0), s.requestsFrom(w.users[2].id, 0), s.requestsFrom(ana.id, 0)]).toEqual([[], [], []]);
    expect([s.blocksOf(ana.id), s.blocks(w.users[2].id, ana.id)]).toEqual([[], false]);
    expect([s.rating(ana.id, 'all'), s.rating(ana.id, 'ant'), s.pairGames(ana.id, eva.id, 3)]).toEqual([null, null, 0]);
    expect(s.rankings('all', 0, 2, 0, 100).map((r) => r.name)).toEqual(['Eva']);
    // (the report about it goes with it; the one it made stays for the admin)
    expect(s.reports(10).map((r) => r.aboutName)).toEqual(['Zed']);
    // (what stays: the matches, with their results, for the other players; its name in them is "Deleted player")
    for (const id of [casual, ranked]) expect(s.matchById(id)?.players.map((p) => [p.name, p.place])).toEqual([[DELETED_NAME, 1], ['Eva', 2]]);
    expect(s.matchById(ranked)?.players[1].ratings).toEqual({ all: { before: 1500, after: 1488 } });
    expect(s.matchesOf(eva.id, 10).length).toBe(2);
    expect([s.rating(eva.id, 'all')?.rating, s.rating(eva.id, 'all')?.games]).toEqual([1400, 9]);
    const page = (await call('GET', '/api/players/Eva')).body as { matches: { players: { name: string }[] }[] };
    expect(page.matches.map((m) => m.players.map((p) => p.name))).toEqual([[DELETED_NAME, 'Eva'], [DELETED_NAME, 'Eva']]);
    expect((await call('GET', '/api/players/Ana')).status).toBe(404);
    expect((await call('GET', `/api/players/${encodeURIComponent(DELETED_NAME)}`)).status).toBe(404);
    // (an address that is no text at all, a broken escape: nobody's page, not an error of the server's)
    expect((await call('GET', '/api/players/%E0%A4%A')).status).toBe(404);
    // (its connection is closed, and it is out of its room: the other is its host now)
    e.read();
    expect([a.wire.closed, e.state?.members.map((m) => m.name), e.state?.host]).toEqual([true, ['Eva'], e.me]);
    // (the name and the email are free: a new account is another account, with nothing of the old)
    const again = s.createUser('Ana', 'ana@example.pt', 'h', null, w.time.now);
    expect(again?.id).not.toBe(ana.id);
    expect(s.matchesOf(again?.id ?? 0, 10)).toEqual([]);
  });

  it('an account made by Discord, which has no password: its own name typed', async () => {
    const w = world();
    const u = w.store.createUser('Disco', null, null, 'discord-1', 0) as User;
    const token = w.store.newSession(u.id, w.time.now + DAY);
    const { call } = await apiOf(w);
    expect((await call('POST', '/api/me/delete', { name: 'disco' }, token)).status).toBe(403);
    expect((await call('POST', '/api/me/delete', { password: '' }, token)).status).toBe(403);
    expect((await call('POST', '/api/me/delete', { name: 'Disco' }, token)).status).toBe(200);
    expect([w.store.userByDiscord('discord-1'), w.store.userByName('Disco')]).toEqual([null, null]);
  });

  it('a match that ends after an account of it was deleted: kept for the others, the seat nobody’s', async () => {
    const w = world('Ana', 'Eva');
    await withPassword(w, w.users[0], 'correct horse');
    const { call } = await apiOf(w);
    const a = new Client(w);
    const e = new Client(w);
    a.hello({ session: w.sessions[0] });
    e.hello({ session: w.sessions[1] });
    const code = makeRoom(a);
    e.ask({ t: 'room.join', code });
    startMatch(w, a, [e]);
    expect((await call('POST', '/api/me/delete', { password: 'correct horse' }, w.sessions[0])).status).toBe(200);
    // (the one left alone with the computer ends the match by leaving: what is kept names nobody deleted)
    e.read();
    expect(e.ask({ t: 'room.leave' })).toBe('ok');
    const kept = w.store.matchesOf(w.users[1].id, 5);
    for (const m of kept) expect(m.players.find((p) => p.name !== 'Eva')?.user ?? null).toBeNull();
    expect(w.store.keptOf(w.users[0].id).experience).toEqual([]);
  });
});

describe('what a batch of inputs may hold (§11.3)', () => {
  it('only the fields of an input, each of its own type; a number is a real one, within bounds', () => {
    // (every field of an input that is always there is known; an optional one may go)
    for (const k of Object.keys(NO_INPUT)) expect(INPUT_FIELDS, k).toContain(k);
    const good: Record<string, unknown>[] = [{}, { move: 1 }, { move: -1, turn: 0, aim: 1, jump: true, run: false, fire: true, weapon: 3 }, { faceX: 0.6, faceZ: -0.8, pitch: -0.02 }, { weapon: -1, item: 2, cancel: true, level: false }, { mark: [10.5, 20, 30] }, { mark: null }, { place: [1, 2, 3, 0, 1, 0] }, { place: null }, { pitch: GONE, cancel: GONE, mark: GONE, place: GONE, item: GONE, level: GONE }];
    for (const c of good) expect(isInputChange(c), JSON.stringify(c)).toBe(true);
    const bad: unknown[] = [null, [], 'x', 7, { nope: 1 }, { __proto__: 1, constructor: 1 }, { move: 2 }, { move: '1' }, { move: 0.5 }, { turn: null }, { aim: true }, { jump: 1 }, { fire: 'true' }, { weapon: 1.5 }, { weapon: -2 }, { weapon: '3' }, { weapon: 1e9 }, { item: 1e9 }, { item: {} }, { faceX: '0' }, { faceX: 1e6 }, { pitch: -1e6 }, { mark: [1, 2] }, { mark: [1, 2, 'x'] }, { mark: [1, 2, 1e9] }, { mark: {} }, { place: [1, 2, 3] }, { place: [1, 2, 3, 4, 5, null] }, { level: 0 }, { move: GONE }, { weapon: GONE }, { fire: GONE }, { faceX: GONE }];
    for (const c of bad) expect(isInputChange(c), JSON.stringify(c)).toBe(false);
    expect(isInputChange(JSON.parse('{"constructor":1}'))).toBe(false);
    expect(isInputChange(JSON.parse('{"__proto__":{"move":1}}'))).toBe(false);
    // (JSON reads these as infinity: never a number of the game's)
    for (const text of ['{"faceX":1e999}', '{"pitch":-1e999}', '{"mark":[0,1e999,0]}', '{"place":[0,0,0,0,0,-1e999]}', '{"weapon":1e999}']) expect(isInputChange(JSON.parse(text)), text).toBe(false);
    // (and so a batch that holds one is no message at all, for either protocol)
    const batch = (change: string): string => `{"t":"inputs","from":0,"upTo":6,"changes":[[2,${change}]]}`;
    expect(readToServer2(batch('{"move":1}'))).toMatchObject({ t: 'inputs' });
    expect(readToServer(batch('{"move":1}'))).toMatchObject({ t: 'inputs' });
    for (const change of ['{"faceX":1e999}', '{"move":"1"}', '{"nope":true}', '[]', 'null']) {
      expect(readToServer2(batch(change)), change).toBeNull();
      expect(readToServer(batch(change)), change).toBeNull();
    }
  });

  it('whatever the game itself plays passes: every change of a match of four species played by the computer', () => {
    const sc = SCENARIOS.find((s) => s.id === 'microwave') as (typeof SCENARIOS)[number];
    const terrain = new Terrain(...((sc.mapSize ?? [5, 3, 5]) as [number, number, number]));
    sc.generate(terrain, 4);
    const species = ['ant', 'spider', 'cockroach', 'bee'].map((id) => SPECIES.find((q) => q.id === id) as (typeof SPECIES)[number]);
    const specials = [['titan-lift', undefined, 'wing-storm', 'honey-fall'], [undefined, 'egg-sac', undefined, undefined]];
    let changes = 0;
    const seen = new Set<string>();
    for (const [round, special] of specials.entries()) {
      const m = new Match(terrain, species.map((s, i) => ({ name: 'abcd'[i], species: s, color: 0, size: 2, growth: computerGrowth(s.id, 9), special: special[i] })), 31 + round, { strictBounds: sc.strictBounds, spawnLevels: sc.spawnLevels === true, turntable: sc.turntable?.(terrain.W, terrain.H, terrain.D), confine: sc.confine?.(terrain.W, terrain.H, terrain.D) });
      const brains = species.map((_, i) => new Brain(SKILLS[1], 8 + i + round));
      let last: MatchInput = NO_INPUT;
      for (let n = 0; n < 12_000 && m.phase !== 'over'; n++) {
        const input = copyInput(brains[m.activeUnit.team].next(m));
        const change = inputChange(last, input);
        if (change) {
          // (as it travels: through JSON)
          const sent = JSON.parse(JSON.stringify(change)) as Record<string, unknown>;
          if (!isInputChange(sent)) throw new Error(`tick ${n}: ${JSON.stringify(change)}`);
          for (const k of Object.keys(sent)) seen.add(k);
          changes++;
        }
        last = input;
        m.step(input);
      }
    }
    expect(changes).toBeGreaterThan(500);
    for (const k of ['move', 'faceX', 'faceZ', 'fire', 'weapon', 'pitch', 'mark']) expect([...seen], k).toContain(k);
  });
});

describe("the match's pace, and the rooms one may make (§11.6)", () => {
  it('a batch of inputs covers ten seconds at most, and a room is stepped no faster than eight times the game', () => {
    const w = world('Ana', 'Eva');
    const a = new Client(w);
    const b = new Client(w);
    a.hello({ session: w.sessions[0] });
    b.hello({ session: w.sessions[1] });
    const code = makeRoom(a, { turnSeconds: 60 });
    expect(b.ask({ t: 'room.join', code })).toBe('ok');
    startMatch(w, a, [b]);
    idle(w, [a, b], 1000);
    const c = a.lock?.own ? a : b;
    expect(c.lock?.own).toBe(true);
    const send = (from: number, upTo: number): string[] => {
      c.refused.length = 0;
      c.raw(JSON.stringify({ t: 'inputs', from, upTo, changes: [] }));
      c.read();
      return [...c.refused];
    };
    // (one batch too long: refused whole, and nothing of it played)
    expect(send(0, LIMITS.batchTicks + 1)).toEqual(['too many ticks at once']);
    // (the longest one may be, twice: what a room may send at once; the third has to wait)
    expect(send(0, 600)).toEqual([]);
    expect(send(600, 1200)).toEqual([]);
    expect(send(1200, 1800)).toEqual(['too many ticks at once']);
    // (a second later: eight seconds of the game more, and no more)
    w.time.now += 1000;
    expect(send(1200, 1200 + LIMITS.ticksPerSecond)).toEqual([]);
    expect(send(1200 + LIMITS.ticksPerSecond, 1260 + LIMITS.ticksPerSecond)).toEqual(['too many ticks at once']);
    // (the game's own pace, for some seconds of it: never refused)
    w.time.now += 10_000;
    let at = 1200 + LIMITS.ticksPerSecond;
    const refused: string[] = [];
    for (let k = 0; k < 60; k++) {
      w.time.now += 100;
      refused.push(...send(at, at + 6));
      at += 6;
    }
    expect(refused).toEqual([]);
  });

  it('matches that start together are made one a pulse, the room that waited longest first', () => {
    const w = world();
    const rooms = ['a', 'b', 'c'].map((d, i) => {
      const host = new Client(w, `7.7.7.${i}`);
      const other = new Client(w, `8.8.8.${i}`);
      host.hello({ guest: guest(`Host ${d}`, d) });
      other.hello({ guest: guest(`Other ${d}`, String(i + 1)) });
      const code = makeRoom(host);
      expect(other.ask({ t: 'room.join', code })).toBe('ok');
      expect(other.ask({ t: 'lobby.ready', on: true })).toBe('ok');
      return { host, other };
    });
    // (the three hosts press Start within the same moment: the countdowns end between two pulses)
    for (const r of rooms) {
      r.host.pace = 1;
      expect(r.host.ask({ t: 'lobby.start' })).toBe('ok');
    }
    const states = (): string[] => rooms.map((r) => (r.host.read(), r.host.state?.state ?? ''));
    w.time.now += 3050;
    w.online.pulse(w.time.now);
    expect(states()).toEqual(['match', 'countdown', 'countdown']);
    w.time.now += 100;
    w.online.pulse(w.time.now);
    expect(states()).toEqual(['match', 'match', 'countdown']);
    w.time.now += 100;
    w.online.pulse(w.time.now);
    expect(states()).toEqual(['match', 'match', 'match']);
  });

  it('rooms made by one address: so many a minute, a setting an admin changes with no restart', () => {
    const w = world();
    const c = new Client(w);
    c.hello({ guest: guest('Rui', 'b') });
    w.config.set('limits.roomsMinute', 2);
    for (let k = 0; k < 2; k++) {
      makeRoom(c);
      expect(c.ask({ t: 'room.leave' })).toBe('ok');
    }
    expect(c.ask({ t: 'room.create', options: {}, visibility: 'public', ranked: false })).toBe('flood');
    w.config.set('limits.roomsMinute', 3);
    makeRoom(c);
  });
});

describe('a guest and a room for friends (§11.2)', () => {
  it('the server refuses it, at Make a Room and in the lobby, whatever a client shows; an account may', () => {
    const w = world('Ana');
    const g = new Client(w);
    g.hello({ guest: guest('Rui', 'b') });
    expect(g.ask({ t: 'room.create', options: {}, visibility: 'friends', ranked: false })).toBe('friends-guest');
    expect(g.state).toBeNull();
    makeRoom(g, {}, { visibility: 'private' });
    expect(g.ask({ t: 'lobby.visibility', visibility: 'friends' })).toBe('friends-guest');
    expect(g.ask({ t: 'lobby.visibility', visibility: 'public' })).toBe('ok');
    expect(g.state?.visibility).toBe('public');
    const a = new Client(w);
    a.hello({ session: w.sessions[0] });
    expect(a.ask({ t: 'room.create', options: {}, visibility: 'friends', ranked: false })).toBe('ok');
    expect(a.ask({ t: 'lobby.visibility', visibility: 'private' })).toBe('ok');
    expect(a.ask({ t: 'lobby.visibility', visibility: 'friends' })).toBe('ok');
    expect(failText('friends-guest')).toContain('needs an account');
  });
});
