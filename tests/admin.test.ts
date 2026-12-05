import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ACCOUNT_DAYS, HISTORY_PAGE, LOOKUP_ONCE_MS, PASSWORD_WAS_RESET, SEARCH_LEAST, SEARCH_ROWS, undoRefusal, type AdminAccounts, type AdminEntry, type AdminPlayer, type AdminPlayers, type AdminWhat } from '../src/net/admin';
import { Api, hashPassword } from '../server/api';
import { LogMailer, type Mail } from '../server/mail';
import { DELETED_NAME, SqliteStore } from '../server/store';
import { Client, world, type World } from './helpers/online';

/**
 * The admin's calls behind the admin page: every action written down (the history), each undo and each refusal of one,
 * what an admin may know of a player, and that nobody else gets anything of it. Over the real store (in memory) and the
 * real online side.
 */

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

const DAY = 24 * 3600 * 1000;
type Answer = { status: number; body: Record<string, unknown> };
type Call = (method: string, path: string, body?: unknown, token?: string) => Promise<Answer>;

async function apiOf(w: World): Promise<{ call: Call; api: Api; mails: Mail[] }> {
  const mail = new LogMailer();
  mail.send = (m) => (mail.sent.push(m), Promise.resolve(true));
  const api = new Api(w.store, { mailer: mail, clock: () => w.time.now });
  api.live = w.online;
  server = createServer((req, res) => {
    if (!api.handles(req, res)) res.end('not the api');
  });
  await new Promise<void>((r) => server?.listen(0, r));
  const port = (server.address() as AddressInfo).port;
  const call: Call = async (method, path, body, token) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  };
  return { call, api, mails: mail.sent };
}

/** A world with an admin (Boss) and two players, and its API. */
async function office(): Promise<{ w: World; call: Call; mails: Mail[]; boss: string; ana: string; history: () => Promise<AdminEntry[]>; undo: (id: number) => Promise<Answer> }> {
  const w = world('Boss', 'Ana', 'Eva');
  w.store.setAdmin('Boss', true);
  const { call, mails } = await apiOf(w);
  const [boss, ana] = w.sessions;
  const history = async (): Promise<AdminEntry[]> => (await call('GET', '/api/admin/history', undefined, boss)).body.entries as AdminEntry[];
  return { w, call, mails, boss, ana, history, undo: (id) => call('POST', '/api/admin/undo', { id }, boss) };
}

/** Every route an admin has: all of them, so that a new one cannot be left open. */
const ROUTES: readonly (readonly [string, string, unknown?])[] = [
  ['GET', '/api/admin/config'],
  ['PUT', '/api/admin/config', { id: 'goals.daily', value: 4 }],
  ['GET', '/api/admin/reports'],
  ['POST', '/api/admin/reports', { id: 1, handled: true }],
  ['POST', '/api/admin/ban', { name: 'Eva', reason: 'x', days: 1 }],
  ['POST', '/api/admin/ban', { name: 'Eva', off: true }],
  ['POST', '/api/admin/rename', { name: 'Eva', to: 'Evita' }],
  ['POST', '/api/admin/drain', { minutes: 5 }],
  ['POST', '/api/admin/drain', { minutes: null }],
  ['GET', '/api/admin/stats'],
  ['GET', '/api/admin/stats?reset=1'],
  ['POST', '/api/admin/player', { find: 'ev' }],
  ['POST', '/api/admin/player', { find: '@example.pt' }],
  ['POST', '/api/admin/player', { name: 'Eva' }],
  ['GET', '/api/admin/accounts'],
  ['POST', '/api/admin/reset', { name: 'Eva' }],
  ['GET', '/api/admin/history'],
  ['POST', '/api/admin/undo', { id: 1 }],
  ['GET', '/api/admin/anything-else'],
];

describe('the admin routes are an admin\'s only', () => {
  it('an account that is not an admin gets 403 on every one, nobody signed in 401, and nothing is done or written', async () => {
    const { w, call, boss, ana, history } = await office();
    w.store.addReport({ by: w.users[1].id, about: w.users[2].id, aboutName: 'Eva', room: 'ABCD', match: null, reason: 'rude', created: w.time.now });
    for (const [method, path, body] of ROUTES) {
      const r = await call(method, path, body, ana);
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(r.body, `${method} ${path}`).toEqual({ error: 'for admins' });
      expect((await call(method, path, body)).status, `${method} ${path} with no session`).toBe(401);
    }
    expect(await history()).toEqual([]);
    expect(w.store.banOf(w.users[2].id, w.time.now)).toBeNull();
    expect(w.store.userByName('Eva')?.name).toBe('Eva');
    expect(w.store.userByName('Eva')?.pass).toBe('h');
    expect(w.store.session(w.sessions[2], w.time.now)).toBe(w.users[2].id);
    expect(w.store.configValues()).toEqual({});
    expect(w.online.draining()).toBeNull();
    expect(w.store.reports(10)[0].handled).toBe(false);
    // (and the admin does get them)
    expect((await call('POST', '/api/admin/player', { name: 'Eva' }, boss)).status).toBe(200);
    expect((await call('POST', '/api/admin/player', { find: 'Eva' }, boss)).status).toBe(200);
    expect((await call('GET', '/api/admin/accounts', undefined, boss)).status).toBe(200);
  });
});

describe('what an admin may know of a player (§11.7, D70)', () => {
  it('a card, by the whole name: the email, since when, last seen, confirmed, admin, online, the ban, the reports; no id', async () => {
    const { w, call, boss } = await office();
    const eva = w.users[2];
    const reported = w.time.now - 5;
    w.store.addReport({ by: w.users[1].id, about: eva.id, aboutName: 'Eva', room: 'ABCD', match: 7, reason: 'rude', created: reported });
    w.store.addReport({ by: w.users[1].id, about: null, aboutName: 'Somebody', room: 'ABCD', match: null, reason: 'x', created: w.time.now });
    const c = new Client(w);
    expect(c.hello({ session: w.sessions[2] })).toBe('ok');
    const seen = w.time.now;
    await call('POST', '/api/admin/ban', { name: 'Ana', reason: 'spoiling', days: 2 }, boss);
    const r = await call('POST', '/api/admin/player', { name: 'eva' }, boss);
    expect(r.status).toBe(200);
    const p = r.body as unknown as AdminPlayer;
    expect(Object.keys(p).sort()).toEqual(['admin', 'ban', 'confirmed', 'created', 'discord', 'email', 'name', 'online', 'reports', 'reset', 'seen']);
    expect(p).toMatchObject({ name: 'Eva', email: 'eva@example.pt', created: 0, seen, confirmed: true, admin: false, online: true, discord: false, reset: false, ban: null });
    expect(p.reports).toEqual([{ id: 1, by: 'Ana', about: 'Eva', now: 'Eva', room: 'ABCD', match: 7, reason: 'rude', created: reported, handled: false }]);
    // (the account's own email, and nobody else's: not the reporter's, not the admin's)
    expect(JSON.stringify(r.body).match(/[\w.]+@[\w.]+/g)).toEqual(['eva@example.pt']);
    const ana = (await call('POST', '/api/admin/player', { name: 'Ana' }, boss)).body as unknown as AdminPlayer;
    expect([ana.online, ana.seen]).toEqual([false, null]);
    expect(ana.ban).toEqual({ until: w.time.now + 2 * DAY, reason: 'spoiling', by: 'Boss', created: w.time.now });
    expect(((await call('POST', '/api/admin/player', { name: 'Boss' }, boss)).body as unknown as AdminPlayer).admin).toBe(true);
    // (an account made by Discord has no email, and no password)
    w.store.createUser('Dina', null, null, 'discord-1', 5);
    expect((await call('POST', '/api/admin/player', { name: 'Dina' }, boss)).body).toMatchObject({ email: null, discord: true, reset: false });
    // (a card is by the whole name: not by a part, not by an email, not by nothing)
    for (const name of ['Ev', 'eva@example.pt', '', 'Nobody', "a'; DROP"]) expect([(await call('POST', '/api/admin/player', { name }, boss)).status, name]).toEqual([404, name]);
    // (the old way of asking, in the address, is no route: an email is never in an address)
    expect((await call('GET', '/api/admin/player?name=Eva', undefined, boss)).status).toBe(404);
  });

  it('a search, by a part of a name or of an email, whatever its case: whole first, then what begins with it, then the rest; by name', async () => {
    const { w, call, boss } = await office();
    const find = async (q: unknown): Promise<AdminPlayers> => (await call('POST', '/api/admin/player', { find: q }, boss)).body as unknown as AdminPlayers;
    const names = async (q: string): Promise<string[]> => (await find(q)).rows.map((r) => r.name);
    w.store.createUser('Steve', 'steve@example.pt', 'h', null, 5);
    w.store.createUser('Evan', 'evan@other.pt', 'h', null, 5);
    w.store.createUser('Nieva', 'someone@example.pt', 'h', null, 5);
    w.store.createUser('Zed', 'the.eva.fan@example.pt', 'h', null, 5);
    w.store.createUser('Dina', null, null, 'discord-1', 5);
    // (by name: the whole name, those that begin with it, those that hold it, in a name or in an email)
    expect(await names('eva')).toEqual(['Eva', 'Evan', 'Nieva', 'Zed']);
    expect(await names(' EVA ')).toEqual(['Eva', 'Evan', 'Nieva', 'Zed']);
    expect(await names('ev')).toEqual(['Eva', 'Evan', 'Nieva', 'Steve', 'Zed']);
    // (by email: a part, the domain, the whole)
    expect(await names('@other')).toEqual(['Evan']);
    expect(await names('example.pt')).toEqual(['Ana', 'Boss', 'Eva', 'Nieva', 'Steve', 'Zed']);
    expect(await names('steve@example.pt')).toEqual(['Steve']);
    expect(await names('someone@')).toEqual(['Nieva']);
    // (an account with no email is found by its name, and shows none)
    expect((await find('din')).rows).toEqual([{ name: 'Dina', email: null, confirmed: true, banned: false, online: false, seen: null }]);
    expect(await names('nobody')).toEqual([]);
    // (a row: the name, the email, confirmed, banned, online, last seen; no id)
    const c = new Client(w);
    expect(c.hello({ session: w.sessions[2] })).toBe('ok');
    const seen = w.time.now;
    await call('POST', '/api/admin/ban', { name: 'Evan', reason: 'x', days: 1 }, boss);
    const found = await find('eva');
    expect(found.more).toBe(false);
    expect(found.rows.slice(0, 2)).toEqual([
      { name: 'Eva', email: 'eva@example.pt', confirmed: true, banned: false, online: true, seen },
      { name: 'Evan', email: 'evan@other.pt', confirmed: false, banned: true, online: false, seen: null },
    ]);
    // (a deleted account is in no search)
    w.store.deleteUser(w.store.userByName('Evan')?.id ?? -1, null, w.time.now);
    expect(await names('evan')).toEqual([]);
    expect(await names('other.pt')).toEqual([]);
  });

  it('a search takes two characters at least, shows 25 rows at most, and reads % and _ as the letters they are', async () => {
    const { w, call, boss } = await office();
    const ask = (q: unknown): Promise<Answer> => call('POST', '/api/admin/player', { find: q }, boss);
    const names = async (q: string): Promise<string[]> => ((await ask(q)).body as unknown as AdminPlayers).rows.map((r) => r.name);
    for (const q of ['', 'e', ' e ', '%', '_', 7, null, 'x'.repeat(255)]) {
      const r = await ask(q);
      expect([r.status, r.body], String(q)).toEqual([400, { error: `a part of a name or of an email: ${SEARCH_LEAST} characters or more` }]);
    }
    expect((await call('POST', '/api/admin/player', undefined, boss)).status).toBe(400);
    // (wildcards are letters: they find what holds them, and nothing else)
    w.store.createUser('Odd', 'a_b%c@example.pt', 'h', null, 5);
    w.store.createUser('Axb', 'axbxc@example.pt', 'h', null, 5);
    w.store.createUser('Under_score', 'u@example.pt', 'h', null, 5);
    expect(await names('a_b')).toEqual(['Odd']);
    expect(await names('b%c')).toEqual(['Odd']);
    expect(await names('r_s')).toEqual(['Under_score']);
    for (const q of ['%%', '__', 'e%a', 'e_a', '%@example.pt', 'a\\', '\\%', "a'; DROP TABLE users; --", '" OR 1=1']) expect([await names(q), q]).toEqual([[], q]);
    expect(w.store.userByName('Eva')?.name).toBe('Eva');
    // (more than 25: the first 25 by name, and "more")
    for (let k = 1; k <= SEARCH_ROWS + 5; k++) w.store.createUser(`Bulk ${String(k).padStart(2, '0')}`, `bulk${k}@example.pt`, 'h', null, 5);
    const many = (await ask('bulk')).body as unknown as AdminPlayers;
    expect([many.rows.length, many.more, many.rows[0].name, many.rows[SEARCH_ROWS - 1].name]).toEqual([SEARCH_ROWS, true, 'Bulk 01', `Bulk ${SEARCH_ROWS}`]);
    // (the one that is it whole comes first, however many hold it)
    w.store.createUser('ulk', 'ulk@example.pt', 'h', null, 5);
    expect(((await ask('ulk')).body as unknown as AdminPlayers).rows[0].name).toBe('ulk');
    const few = (await ask('bulk 0')).body as unknown as AdminPlayers;
    expect([few.rows.length, few.more]).toEqual([9, false]);
  });

  it('emails read by an admin are written in the history: a card (the account, once in ten minutes), the searches of ten minutes (how many, how many rows); never what was typed, never an email', async () => {
    const { w, call, boss, history, undo } = await office();
    const card = (name: string, token = boss): Promise<Answer> => call('POST', '/api/admin/player', { name }, token);
    const find = (q: string, token = boss): Promise<Answer> => call('POST', '/api/admin/player', { find: q }, token);
    const whats = async (): Promise<unknown[]> => (await history()).map((e) => e.what).reverse();
    await card('Eva');
    expect(await whats()).toEqual([{ kind: 'lookup', name: 'Eva', by: 'name' }]);
    // (the page reads the account again after each thing done: no second entry within the window)
    w.time.now += 60_000;
    await card('Eva');
    await card('eva');
    expect((await whats()).length).toBe(1);
    // (another account: its own entry; a name that is nobody's, and an account with no email, show none: not written)
    w.store.createUser('Dina', null, null, 'discord-1', 5);
    await card('Ana');
    await card('Nobody');
    await card('Dina');
    expect(await whats()).toEqual([{ kind: 'lookup', name: 'Eva', by: 'name' }, { kind: 'lookup', name: 'Ana', by: 'name' }]);
    // (a search that shows emails: one entry, which counts the searches of its ten minutes and their rows)
    const first = w.time.now;
    await find('example.pt');
    expect((await whats())[2]).toEqual({ kind: 'search', searches: 1, rows: 3 });
    w.time.now += 60_000;
    await find('eva');
    await find('an');
    expect(await whats()).toEqual([{ kind: 'lookup', name: 'Eva', by: 'name' }, { kind: 'lookup', name: 'Ana', by: 'name' }, { kind: 'search', searches: 3, rows: 5 }]);
    expect((await history())[0].at).toBe(first);
    // (a search that shows no email is not one: no row, a row with no email, a search refused)
    await find('nobody');
    await find('dina');
    await find('e');
    expect((await whats())[2]).toEqual({ kind: 'search', searches: 3, rows: 5 });
    // (after the window: a new entry, and the card's again; another admin: its own entries)
    w.time.now = first + LOOKUP_ONCE_MS + 1;
    await find('eva');
    await card('Eva');
    expect((await whats()).slice(3)).toEqual([{ kind: 'search', searches: 1, rows: 1 }, { kind: 'lookup', name: 'Eva', by: 'name' }]);
    w.store.setAdmin('Ana', true);
    await find('eva', w.sessions[1]);
    await card('Eva', w.sessions[1]);
    await find('eva');
    const all = await history();
    expect(all.slice(0, 2).map((e) => [e.by, e.what])).toEqual([['Ana', { kind: 'lookup', name: 'Eva', by: 'name' }], ['Ana', { kind: 'search', searches: 1, rows: 1 }]]);
    expect(all.length).toBe(7);
    expect(all[3].what).toEqual({ kind: 'search', searches: 2, rows: 2 });
    // (no entry holds an email or what was typed; none is undone)
    expect(JSON.stringify(all)).not.toMatch(/@|example|"eva"|"an"/);
    for (const e of all) expect((await undo(e.id)).body.error).toBe(e.what.kind === 'search' ? 'a search is not undone' : 'a look-up is not undone');
    // (an entry written before the search took parts still reads)
    expect(undoRefusal({ what: { kind: 'lookup', name: 'Eva', by: 'email' }, undone: null })).toBe('a look-up is not undone');
    // (the account's own export never held them; deleted, its name goes from the entries)
    const mine = await call('GET', '/api/me/export', undefined, w.sessions[2]);
    expect(mine.status).toBe(200);
    expect(JSON.stringify(mine.body)).not.toMatch(/lookup|search|admin_log|Boss/);
    w.store.deleteUser(w.users[2].id, null, w.time.now);
    expect(JSON.stringify(await history())).not.toContain('Eva');
  });

  it("no other answer carries another account's email: the public routes, the friends', an account's own, the admin's others", async () => {
    const { w, call, boss, ana } = await office();
    const eva = w.users[2];
    w.store.addFriend(w.users[1].id, eva.id, w.time.now);
    w.store.addReport({ by: eva.id, about: w.users[1].id, aboutName: 'Ana', room: 'ABCD', match: null, reason: 'rude', created: w.time.now });
    const match = w.store.addMatch({ code: 'K7QF', ranked: false, started: 1, ended: 2, scenario: 'desk', players: [{ seat: 0, user: w.users[1].id, name: 'Ana', species: 'ant', place: 1, left: false, stats: {}, ratings: {} }, { seat: 1, user: eva.id, name: 'Eva', species: 'bee', place: 2, left: false, stats: {}, ratings: {} }] }, '{}', '[]');
    await call('POST', '/api/friends/request', { to: 'Boss' }, ana);
    await call('POST', '/api/friends/request', { to: 'eva@example.pt' }, boss);
    await call('POST', '/api/admin/ban', { name: 'Eva', reason: 'x', days: 1 }, boss);
    await call('POST', '/api/admin/player', { find: 'example.pt' }, boss);
    await call('POST', '/api/admin/player', { name: 'Eva' }, boss);
    await call('POST', '/api/admin/reset', { name: 'Eva' }, boss);
    // (as Ana, an account that is no admin: her own email only, and only where it is hers to read)
    const own = new Set(['GET /api/me', 'GET /api/me/export']);
    for (const [method, path] of [['GET', '/api/info'], ['GET', '/api/rooms'], ['GET', '/api/rankings'], ['GET', '/api/players/Eva'], ['GET', '/api/players/Boss'], ['GET', `/api/matches/${match}`], ['GET', '/api/me'], ['GET', '/api/me/export'], ['GET', '/api/goals'], ['GET', '/api/friends']] as const) {
      const r = await call(method, path, undefined, ana);
      const emails = JSON.stringify(r.body).match(/[\w.+-]+@[\w.-]+/g) ?? [];
      expect(emails.filter((e) => !(own.has(`${method} ${path}`) && e === 'ana@example.pt')), `${method} ${path}`).toEqual([]);
      expect(JSON.stringify(r.body), `${method} ${path}`).not.toContain('eva@example.pt');
    }
    // (the admin's other calls: none)
    for (const path of ['/api/admin/reports', '/api/admin/history', '/api/admin/stats', '/api/admin/config', '/api/admin/accounts']) expect(JSON.stringify((await call('GET', path, undefined, boss)).body), path).not.toContain('@');
    // (the friends' page of the one who asked by email keeps what they typed, their own doing; the other side has none)
    expect(JSON.stringify((await call('GET', '/api/friends', undefined, w.sessions[2])).body)).not.toContain('@');
  });
});

describe('the accounts in numbers', () => {
  it('how many, confirmed, by how they sign in, online, active and not, new each day, banned; reading it is written nowhere', async () => {
    const { w, call, boss, history } = await office();
    // (Boss is online now; Ana was three days ago; Eva never was, and was made long ago)
    const c = new Client(w);
    expect(c.hello({ session: boss })).toBe('ok');
    const now = w.time.now;
    const today = Math.floor(now / DAY) * DAY;
    w.store.setSeen(w.users[1].id, now - 3 * DAY);
    w.store.createUser('Newer', 'newer@example.pt', 'h', null, now - 2 * DAY);
    w.store.createUser('Dina', null, null, 'discord-1', now);
    const old = w.store.createUser('Old', 'old@example.pt', 'h', null, now - 100 * DAY) as { id: number };
    w.store.setSeen(old.id, now - 40 * DAY);
    const gone = w.store.createUser('Gone', 'gone@example.pt', 'h', null, now) as { id: number };
    w.store.deleteUser(gone.id, null, now);
    await call('POST', '/api/admin/ban', { name: 'Ana', reason: 'x', days: 1 }, boss);
    const before = (await history()).length;
    const r = await call('GET', '/api/admin/accounts', undefined, boss);
    expect(r.status).toBe(200);
    const a = r.body as unknown as AdminAccounts;
    expect({ ...a, days: null }).toEqual({ at: now, total: 6, confirmed: 4, email: 5, discord: 1, online: 1, banned: 1, never: 3, active: { d1: 2, d7: 4, d30: 4 }, inactive: { d30: 2, d90: 1, d365: 1 }, days: null });
    expect(a.days.length).toBe(ACCOUNT_DAYS);
    expect(a.days.map((d) => d.day)).toEqual(Array.from({ length: ACCOUNT_DAYS }, (_, i) => today - (ACCOUNT_DAYS - 1 - i) * DAY));
    expect(a.days.map((d) => d.n)).toEqual([...Array.from({ length: ACCOUNT_DAYS - 3 }, () => 0), 1, 0, 1]);
    // (nothing of any one account, and no entry for reading it)
    expect(JSON.stringify(r.body)).not.toMatch(/@|Ana|Eva|Boss/);
    expect((await history()).length).toBe(before);
    // (a day begins at midnight, UTC: later the same day, the same days)
    w.time.now += 5 * 3600_000;
    const later = (await call('GET', '/api/admin/accounts', undefined, boss)).body as unknown as AdminAccounts;
    expect(later.days.map((d) => d.day)).toEqual(a.days.map((d) => d.day));
    // (no account at all but the admin's own)
    const empty = world('Boss');
    empty.store.setAdmin('Boss', true);
    server?.close();
    const e = await apiOf(empty);
    expect((await e.call('GET', '/api/admin/accounts', undefined, empty.sessions[0])).body).toMatchObject({ total: 1, discord: 0, banned: 0, online: 0, never: 1 });
  });
});

describe('a password reset (the owner\'s design, D71)', () => {
  const OLD = 'the old password 1';
  const NEW = 'a new password 22';
  const PLAIN = { error: 'no such name, or not its password' };

  /** The office, and Rita: an account with a real password, signed in twice and connected. */
  async function withRita(): Promise<Awaited<ReturnType<typeof office>> & { id: number; tokens: string[]; c: Client }> {
    const o = await office();
    const rita = o.w.store.createUser('Rita', 'rita@example.pt', await hashPassword(OLD), null, 5) as { id: number };
    o.w.store.setConfirmed(rita.id);
    const tokens: string[] = [];
    for (let k = 0; k < 2; k++) tokens.push((await o.call('POST', '/api/login', { name: 'Rita', password: OLD })).body.token as string);
    const c = new Client(o.w);
    expect(c.hello({ session: tokens[0] })).toBe('ok');
    return { ...o, id: rita.id, tokens, c };
  }

  it('every session ends, the connection too; the old password signs in no more; the account sets a new one by its own email, and the admin sees no link', async () => {
    const { w, call, mails, boss, id, tokens, history, undo } = await withRita();
    expect(w.online.connected(id)).toBe(true);
    const r = await call('POST', '/api/admin/reset', { name: 'rita' }, boss);
    expect([r.status, r.body]).toEqual([200, { ok: true }]);
    // (nothing is sent, and nothing the admin could pass on is made)
    expect(mails.length).toBe(0);
    for (const t of tokens) expect((await call('GET', '/api/me', undefined, t)).status).toBe(401);
    expect(w.online.connected(id)).toBe(false);
    expect(((await call('POST', '/api/admin/player', { name: 'Rita' }, boss)).body as unknown as AdminPlayer).reset).toBe(true);
    // (the old password: told so, and not signed in. Any other, and a name that is nobody's: the one sentence)
    const old = await call('POST', '/api/login', { name: 'Rita', password: OLD });
    expect([old.status, old.body]).toEqual([403, { error: PASSWORD_WAS_RESET }]);
    expect(old.body.token).toBeUndefined();
    for (const [name, password] of [['Rita', 'a wrong password'], ['Rita', ''], ['Nobody', OLD]]) {
      const no = await call('POST', '/api/login', { name, password });
      expect([no.status, no.body], `${name} ${password}`).toEqual([401, PLAIN]);
    }
    // (the history: who, which account; no undo, and why)
    const all = await history();
    expect(all.map((e) => e.what)).toEqual([{ kind: 'lookup', name: 'Rita', by: 'name' }, { kind: 'reset', name: 'Rita' }]);
    expect(all[1].by).toBe('Boss');
    const no = await undo(all[1].id);
    expect([no.status, no.body.error]).toEqual([409, 'a password reset is not undone: the old password does not come back, the player sets a new one by their own email']);
    expect((await call('POST', '/api/login', { name: 'Rita', password: OLD })).status).toBe(403);
    // (again, before a new one is set: nothing more to do, nothing written)
    expect((await call('POST', '/api/admin/reset', { name: 'Rita' }, boss)).status).toBe(200);
    expect((await history()).length).toBe(2);
    // (the new password: by the link sent to the account's own email, asked for as a forgotten one is)
    expect((await call('POST', '/api/forgot', { email: 'rita@example.pt', back: 'http://localhost:5173/' })).status).toBe(200);
    await new Promise((done) => setTimeout(done, 20));
    expect(mails.map((m) => m.to)).toEqual(['rita@example.pt']);
    const token = /#reset=([\w-]+)/.exec(mails[0].text)?.[1] ?? '';
    expect(token).not.toBe('');
    const set = await call('POST', '/api/reset', { token, password: NEW });
    expect(set.status).toBe(200);
    expect((await call('GET', '/api/me', undefined, set.body.token as string)).status).toBe(200);
    expect((await call('POST', '/api/login', { name: 'Rita', password: NEW })).status).toBe(200);
    // (the old one is a wrong password like any other now)
    const after = await call('POST', '/api/login', { name: 'Rita', password: OLD });
    expect([after.status, after.body]).toEqual([401, PLAIN]);
    expect(((await call('POST', '/api/admin/player', { name: 'Rita' }, boss)).body as unknown as AdminPlayer).reset).toBe(false);
    // (and it may be reset again: a new entry)
    expect((await call('POST', '/api/admin/reset', { name: 'Rita' }, boss)).status).toBe(200);
    expect((await history()).filter((e) => e.what.kind === 'reset').length).toBe(2);
    expect((await call('POST', '/api/login', { name: 'Rita', password: NEW })).status).toBe(403);
    // (deleted since: not named)
    w.store.deleteUser(id, null, w.time.now);
    expect(JSON.stringify(await history())).not.toContain('Rita');
  });

  it('not of an account with no password, of an admin (oneself too), of nobody; the store keeps the password it was only marked', async () => {
    const { w, call, boss, id, history } = await withRita();
    w.store.createUser('Dina', null, null, 'discord-1', 5);
    expect((await call('POST', '/api/admin/reset', { name: 'Dina' }, boss)).body).toEqual({ error: 'an account made with Discord has no password' });
    expect((await call('POST', '/api/admin/reset', { name: 'Boss' }, boss)).body).toEqual({ error: 'not an admin' });
    w.store.setAdmin('Ana', true);
    expect((await call('POST', '/api/admin/reset', { name: 'Ana' }, boss)).status).toBe(400);
    for (const name of ['Nobody', '', 'rita@example.pt']) expect((await call('POST', '/api/admin/reset', { name }, boss)).status).toBe(404);
    expect((await call('POST', '/api/admin/reset', undefined, boss)).status).toBe(404);
    expect(await history()).toEqual([]);
    expect(w.store.session(w.sessions[0], w.time.now)).toBe(w.users[0].id);
    // (the store: marked once, and never twice; an account with no password is not marked)
    const kept = w.store.userByName('Rita')?.pass ?? '';
    expect(w.store.resetPassword(id)).toBe(true);
    expect(w.store.userByName('Rita')?.pass).toBe(`reset:${kept}`);
    expect(w.store.resetPassword(id)).toBe(false);
    expect(w.store.userByName('Rita')?.pass).toBe(`reset:${kept}`);
    expect(w.store.resetPassword(w.store.userByName('Dina')?.id ?? -1)).toBe(false);
    expect(w.store.userByName('Dina')?.pass).toBeNull();
  });
});

describe('the history: every admin action is written down', () => {
  it('a setting, a ban, a ban lifted, a rename, a drain, a report handled: who, when, what; the newest first', async () => {
    const { w, call, boss, history } = await office();
    w.store.addReport({ by: w.users[1].id, about: w.users[2].id, aboutName: 'Eva', room: 'ABCD', match: null, reason: 'rude', created: w.time.now });
    const t0 = w.time.now;
    expect((await call('PUT', '/api/admin/config', { id: 'goals.daily', value: 4 }, boss)).status).toBe(200);
    w.time.now += 1000;
    expect((await call('PUT', '/api/admin/config', { id: 'goals.daily', value: 5 }, boss)).status).toBe(200);
    expect((await call('PUT', '/api/admin/config', { id: 'goals.daily', value: null }, boss)).status).toBe(200);
    expect((await call('POST', '/api/admin/ban', { name: 'Eva', reason: 'spoiling', days: 1 }, boss)).status).toBe(200);
    expect((await call('POST', '/api/admin/ban', { name: 'Eva', off: true }, boss)).status).toBe(200);
    expect((await call('POST', '/api/admin/rename', { name: 'Eva', to: 'Evita' }, boss)).status).toBe(200);
    expect((await call('POST', '/api/admin/drain', { minutes: 10 }, boss)).status).toBe(200);
    expect((await call('POST', '/api/admin/drain', { minutes: null }, boss)).status).toBe(200);
    expect((await call('POST', '/api/admin/reports', { id: 1, handled: true }, boss)).status).toBe(200);
    const t1 = w.time.now;
    const all = await history();
    expect(all.map((e) => e.what)).toEqual([
      { kind: 'report', report: 1, handled: true, about: 'Eva' },
      { kind: 'drain', until: null },
      { kind: 'drain', until: t1 + 10 * 60_000 },
      { kind: 'rename', from: 'Eva', to: 'Evita' },
      { kind: 'unban', name: 'Eva', until: t1 + DAY, reason: 'spoiling' },
      { kind: 'ban', name: 'Eva', until: t1 + DAY, reason: 'spoiling', created: t1 },
      { kind: 'setting', id: 'goals.daily', from: 5, to: null },
      { kind: 'setting', id: 'goals.daily', from: 4, to: 5 },
      { kind: 'setting', id: 'goals.daily', from: null, to: 4 },
    ] satisfies AdminWhat[]);
    expect(all.every((e) => e.by === 'Boss' && e.undone === null)).toBe(true);
    expect(all.map((e) => e.id)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(all[8].at).toBe(t0);
    expect(all[0].at).toBe(t1);
  });

  it('what changes nothing, and what is refused, is not written', async () => {
    const { w, call, boss, history } = await office();
    w.store.addReport({ by: w.users[1].id, about: null, aboutName: 'Zed', room: 'ABCD', match: null, reason: 'rude', created: w.time.now });
    expect((await call('PUT', '/api/admin/config', { id: 'goals.daily', value: null }, boss)).status).toBe(200);
    expect((await call('PUT', '/api/admin/config', { id: 'goals.daily', value: 99 }, boss)).status).toBe(400);
    expect((await call('PUT', '/api/admin/config', { id: 'no.such', value: 1 }, boss)).status).toBe(400);
    expect((await call('POST', '/api/admin/ban', { name: 'Eva', off: true }, boss)).status).toBe(200);
    expect((await call('POST', '/api/admin/ban', { name: 'Eva', reason: '', days: 1 }, boss)).status).toBe(400);
    expect((await call('POST', '/api/admin/ban', { name: 'Nobody', reason: 'x', days: 1 }, boss)).status).toBe(404);
    // (an admin is not banned: another, or oneself)
    expect((await call('POST', '/api/admin/ban', { name: 'Boss', reason: 'x', days: 1 }, boss)).status).toBe(400);
    w.store.setAdmin('Ana', true);
    expect((await call('POST', '/api/admin/ban', { name: 'Ana', reason: 'x', days: null }, boss)).status).toBe(400);
    expect((await call('POST', '/api/admin/rename', { name: 'Eva', to: 'Ana' }, boss)).status).toBe(409);
    expect((await call('POST', '/api/admin/rename', { name: 'Eva', to: 'Admin' }, boss)).status).toBe(400);
    expect((await call('POST', '/api/admin/rename', { name: 'Eva', to: 'Eva' }, boss)).status).toBe(200);
    expect((await call('POST', '/api/admin/drain', { minutes: null }, boss)).status).toBe(200);
    expect((await call('POST', '/api/admin/drain', { minutes: -1 }, boss)).status).toBe(400);
    expect((await call('POST', '/api/admin/reports', { id: 1, handled: false }, boss)).status).toBe(200);
    expect((await call('POST', '/api/admin/reports', { id: 99, handled: true }, boss)).status).toBe(404);
    expect(await history()).toEqual([]);
  });

  it('in pages: the newest first, an offset and a limit, the total; a limit no larger than a page', async () => {
    const { call, boss } = await office();
    for (let i = 0; i < HISTORY_PAGE + 7; i++) await call('PUT', '/api/admin/config', { id: 'limits.rooms', value: 10 + i }, boss);
    const first = (await call('GET', '/api/admin/history', undefined, boss)).body as { entries: AdminEntry[]; total: number; offset: number };
    expect([first.entries.length, first.total, first.offset]).toEqual([HISTORY_PAGE, HISTORY_PAGE + 7, 0]);
    expect(first.entries[0].id).toBe(HISTORY_PAGE + 7);
    const next = (await call('GET', `/api/admin/history?offset=${HISTORY_PAGE}`, undefined, boss)).body as { entries: AdminEntry[]; total: number; offset: number };
    expect(next.entries.map((e) => e.id)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(next.offset).toBe(HISTORY_PAGE);
    const few = (await call('GET', '/api/admin/history?offset=2&limit=3', undefined, boss)).body as { entries: AdminEntry[] };
    expect(few.entries.map((e) => e.id)).toEqual([HISTORY_PAGE + 5, HISTORY_PAGE + 4, HISTORY_PAGE + 3]);
    for (const q of ['limit=100000', 'limit=-4', 'limit=x', 'offset=-3', 'offset=1.5']) expect(((await call('GET', `/api/admin/history?${q}`, undefined, boss)).body.entries as AdminEntry[]).length, q).toBeLessThanOrEqual(HISTORY_PAGE);
    expect(((await call('GET', '/api/admin/history?offset=100000', undefined, boss)).body.entries as AdminEntry[]).length).toBe(0);
  });

  it('an account deleted since is not named in it; the admin who did it, deleted, neither', async () => {
    const { w, call, boss, history } = await office();
    w.store.addReport({ by: w.users[1].id, about: w.users[2].id, aboutName: 'Eva', room: 'ABCD', match: null, reason: 'rude', created: w.time.now });
    await call('POST', '/api/admin/reports', { id: 1, handled: true }, boss);
    await call('POST', '/api/admin/ban', { name: 'Eva', reason: 'spoiling', days: 1 }, boss);
    await call('POST', '/api/admin/ban', { name: 'Eva', off: true }, boss);
    await call('POST', '/api/admin/rename', { name: 'Eva', to: 'Evita' }, boss);
    await call('POST', '/api/admin/undo', { id: 4 }, boss);
    w.store.deleteUser(w.users[2].id, null, w.time.now);
    const text = JSON.stringify(await history());
    expect(text).not.toContain('Eva');
    expect(text).not.toContain('Evita');
    expect(text).toContain(DELETED_NAME);
    w.store.setAdmin('Ana', true);
    w.store.deleteUser(w.users[0].id, null, w.time.now);
    expect((await call('GET', '/api/admin/history', undefined, w.sessions[1])).body.entries).toMatchObject([{ by: DELETED_NAME }, { by: DELETED_NAME }, { by: DELETED_NAME }, { by: DELETED_NAME }, { by: DELETED_NAME }]);
  });

  it('a database made before the history opens as it is, and takes the table', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bugs-admin-'));
    const path = join(dir, 'old.db');
    try {
      const first = new SqliteStore(path);
      const u = first.createUser('Boss', 'boss@example.pt', 'h', null, 0);
      first.setConfigValue('goals.daily', 4);
      first.close();
      const old = new DatabaseSync(path);
      old.exec('DROP TABLE admin_log');
      old.close();
      const again = new SqliteStore(path);
      expect(again.userByName('Boss')?.id).toBe(u?.id);
      expect(again.configValues()).toEqual({ 'goals.daily': 4 });
      expect(again.adminLog(0, 10)).toEqual([]);
      const id = again.addAdminLog({ at: 5, by: u?.id ?? 0, target: null, what: '{"kind":"drain","until":null}' });
      again.close();
      // (and it is kept over a restart)
      const third = new SqliteStore(path);
      expect(third.adminLog(0, 10)).toEqual([{ id, at: 5, by: u?.id, target: null, what: '{"kind":"drain","until":null}', undone: null }]);
      expect(third.adminLogCount()).toBe(1);
      third.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('undo', () => {
  it('a setting goes back to the value before, if it still has the value the entry set; an undo is an entry', async () => {
    const { w, call, boss, history, undo } = await office();
    await call('PUT', '/api/admin/config', { id: 'goals.daily', value: 4 }, boss);
    await call('PUT', '/api/admin/config', { id: 'goals.daily', value: 5 }, boss);
    // (the first entry set 4; it is 5 now: changed since, nothing done)
    const no = await undo(1);
    expect([no.status, no.body.error]).toEqual([409, 'that setting was changed since: nothing done']);
    expect(w.store.configValues()).toEqual({ 'goals.daily': 5 });
    expect((await undo(2)).status).toBe(200);
    expect(w.store.configValues()).toEqual({ 'goals.daily': 4 });
    let all = await history();
    expect(all[0]).toMatchObject({ id: 3, by: 'Boss', undone: null, what: { kind: 'undo', of: 2, what: { kind: 'setting', id: 'goals.daily', from: 4, to: 5 } } });
    expect(all[1]).toMatchObject({ id: 2, undone: 3 });
    // (now it has the value the first entry set: that one may be undone, back to as shipped)
    expect((await undo(1)).status).toBe(200);
    expect(w.store.configValues()).toEqual({});
    // (not twice; nor an undo itself; nor one that is none)
    expect((await undo(1)).body.error).toBe('undone already');
    expect((await undo(3)).body.error).toContain('an undo is not undone');
    expect((await undo(99)).status).toBe(404);
    expect((await call('POST', '/api/admin/undo', { id: 'x' }, boss)).status).toBe(404);
    all = await history();
    expect(all.map((e) => [e.id, e.what.kind, e.undone])).toEqual([[4, 'undo', null], [3, 'undo', null], [2, 'setting', 3], [1, 'setting', 4]]);
  });

  it('a ban is lifted, if it is still that ban; a lifted ban is not put back', async () => {
    const { w, call, boss, history, undo } = await office();
    const eva = w.users[2];
    await call('POST', '/api/admin/ban', { name: 'Eva', reason: 'first', days: 1 }, boss);
    w.time.now += 1000;
    await call('POST', '/api/admin/ban', { name: 'Eva', reason: 'second', days: null }, boss);
    // (the first ban is not the one that stands)
    expect((await undo(1)).body.error).toContain('banned anew since');
    expect(w.store.banOf(eva.id, w.time.now)?.reason).toBe('second');
    expect((await undo(2)).status).toBe(200);
    expect(w.store.banOf(eva.id, w.time.now)).toBeNull();
    expect((await history())[0].what).toMatchObject({ kind: 'undo', of: 2, what: { kind: 'ban', name: 'Eva', reason: 'second' } });
    // (a ban whose time is over, or that was lifted: nothing to undo)
    await call('POST', '/api/admin/ban', { name: 'Eva', reason: 'third', days: 1 }, boss);
    w.time.now += 2 * DAY;
    expect((await undo(4)).body.error).toBe('that ban is over already');
    await call('POST', '/api/admin/ban', { name: 'Eva', reason: 'fourth', days: 1 }, boss);
    await call('POST', '/api/admin/ban', { name: 'Eva', off: true }, boss);
    expect((await undo(5)).body.error).toBe('that ban is over already');
    // (the lift itself: never, and the server says why)
    const lift = await undo(6);
    expect([lift.status, lift.body.error]).toEqual([409, undoRefusal({ what: { kind: 'unban', name: 'Eva', until: null, reason: '' }, undone: null })]);
    expect(String(lift.body.error)).toContain('new ban');
    expect(w.store.banOf(eva.id, w.time.now)).toBeNull();
  });

  it('a rename goes back, if the account still has that name and the old one is free and allowed', async () => {
    const { w, call, boss, undo } = await office();
    const eva = w.users[2];
    await call('POST', '/api/admin/rename', { name: 'Eva', to: 'Evita' }, boss);
    const c = new Client(w);
    expect(c.hello({ session: w.sessions[2] })).toBe('ok');
    expect((await undo(1)).status).toBe(200);
    expect(w.store.userById(eva.id)?.name).toBe('Eva');
    // (its live connection is told, as with a rename)
    c.read();
    expect([c.you?.name, c.notices.includes('renamed')]).toEqual(['Eva', true]);
    // (renamed since)
    await call('POST', '/api/admin/rename', { name: 'Eva', to: 'Evita' }, boss);
    await call('POST', '/api/admin/rename', { name: 'Evita', to: 'Evinha' }, boss);
    expect((await undo(3)).body.error).toContain('another name since');
    // (the old name taken meanwhile)
    expect((await undo(4)).status).toBe(200);
    await call('POST', '/api/admin/rename', { name: 'Evita', to: 'Evinha' }, boss);
    await call('POST', '/api/admin/rename', { name: 'Ana', to: 'Evita' }, boss);
    expect((await undo(6)).body.error).toBe('the old name is taken now');
    expect(w.store.userById(eva.id)?.name).toBe('Evinha');
    // (the old name is one the check refuses now: the entry is as a file made before the lists would hold it)
    const id = w.store.addAdminLog({ at: w.time.now, by: w.users[0].id, target: eva.id, what: JSON.stringify({ kind: 'rename', from: 'Admin', to: 'Evinha' }) });
    expect((await undo(id)).body.error).toContain('the old name:');
    // (the account deleted)
    w.store.deleteUser(eva.id, null, w.time.now);
    expect((await undo(6)).body.error).toBe('that account is no more');
  });

  it('a handled report is open again, and one opened again handled, unless it changed since', async () => {
    const { w, call, boss, undo } = await office();
    w.store.addReport({ by: w.users[1].id, about: w.users[2].id, aboutName: 'Eva', room: 'ABCD', match: null, reason: 'rude', created: w.time.now });
    await call('POST', '/api/admin/reports', { id: 1, handled: true }, boss);
    expect((await undo(1)).status).toBe(200);
    expect(w.store.reportById(1)?.handled).toBe(false);
    await call('POST', '/api/admin/reports', { id: 1, handled: true }, boss);
    await call('POST', '/api/admin/reports', { id: 1, handled: false }, boss);
    expect((await undo(3)).body.error).toContain('changed since');
    expect((await undo(4)).status).toBe(200);
    expect(w.store.reportById(1)?.handled).toBe(true);
    // (the report gone with the account it was about)
    await call('POST', '/api/admin/reports', { id: 1, handled: false }, boss);
    w.store.deleteUser(w.users[2].id, null, w.time.now);
    expect((await undo(6)).body.error).toBe('that report is no more');
  });

  it('a drain is called off, if it is still that one; one called off is not set again', async () => {
    const { w, call, boss, undo } = await office();
    const c = new Client(w);
    expect(c.hello({ session: w.sessions[1] })).toBe('ok');
    await call('POST', '/api/admin/drain', { minutes: 10 }, boss);
    await call('POST', '/api/admin/drain', { minutes: 20 }, boss);
    expect((await undo(1)).body.error).toContain('not set to restart at that time');
    expect(w.online.draining()).toBe(w.time.now + 20 * 60_000);
    expect((await undo(2)).status).toBe(200);
    expect(w.online.draining()).toBeNull();
    await call('POST', '/api/admin/drain', { minutes: 5 }, boss);
    await call('POST', '/api/admin/drain', { minutes: null }, boss);
    expect((await undo(4)).body.error).toContain('not set to restart');
    const off = await undo(5);
    expect([off.status, String(off.body.error)]).toEqual([409, undoRefusal({ what: { kind: 'drain', until: null }, undone: null })]);
    expect(w.online.draining()).toBeNull();
  });

  it('which entries an undo may be asked for, as the page and the server both read it', () => {
    const e = (what: AdminWhat, undone: number | null = null): string => undoRefusal({ what, undone });
    expect(e({ kind: 'setting', id: 'a', from: null, to: 1 })).toBe('');
    expect(e({ kind: 'ban', name: 'A', until: null, reason: 'x', created: 1 })).toBe('');
    expect(e({ kind: 'rename', from: 'A', to: 'B' })).toBe('');
    expect(e({ kind: 'report', report: 1, handled: true, about: 'A' })).toBe('');
    expect(e({ kind: 'report', report: 1, handled: false, about: 'A' })).toBe('');
    expect(e({ kind: 'drain', until: 5 })).toBe('');
    expect(e({ kind: 'drain', until: null })).not.toBe('');
    expect(e({ kind: 'unban', name: 'A', until: null, reason: 'x' })).not.toBe('');
    expect(e({ kind: 'undo', of: 1, what: { kind: 'drain', until: 5 } })).not.toBe('');
    expect(e({ kind: 'setting', id: 'a', from: null, to: 1 }, 7)).toBe('undone already');
  });
});
