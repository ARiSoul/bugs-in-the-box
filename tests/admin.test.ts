import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HISTORY_PAGE, LOOKUP_ONCE_MS, undoRefusal, type AdminEntry, type AdminPlayer, type AdminWhat } from '../src/net/admin';
import { Api } from '../server/api';
import { LogMailer } from '../server/mail';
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

async function apiOf(w: World): Promise<{ call: Call; api: Api }> {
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
  return { call, api };
}

/** A world with an admin (Boss) and two players, and its API. */
async function office(): Promise<{ w: World; call: Call; boss: string; ana: string; history: () => Promise<AdminEntry[]>; undo: (id: number) => Promise<Answer> }> {
  const w = world('Boss', 'Ana', 'Eva');
  w.store.setAdmin('Boss', true);
  const { call } = await apiOf(w);
  const [boss, ana] = w.sessions;
  const history = async (): Promise<AdminEntry[]> => (await call('GET', '/api/admin/history', undefined, boss)).body.entries as AdminEntry[];
  return { w, call, boss, ana, history, undo: (id) => call('POST', '/api/admin/undo', { id }, boss) };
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
  ['POST', '/api/admin/player', { find: 'Eva' }],
  ['POST', '/api/admin/player', { find: 'eva@example.pt' }],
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
    expect(w.store.configValues()).toEqual({});
    expect(w.online.draining()).toBeNull();
    expect(w.store.reports(10)[0].handled).toBe(false);
    // (and the admin does get them)
    expect((await call('POST', '/api/admin/player', { find: 'Eva' }, boss)).status).toBe(200);
  });
});

describe('what an admin may know of a player (§11.7, D70)', () => {
  it('the name, the email, since when, confirmed, admin, online, the ban, the reports about them: no id', async () => {
    const { w, call, boss } = await office();
    const eva = w.users[2];
    const reported = w.time.now - 5;
    w.store.addReport({ by: w.users[1].id, about: eva.id, aboutName: 'Eva', room: 'ABCD', match: 7, reason: 'rude', created: reported });
    w.store.addReport({ by: w.users[1].id, about: null, aboutName: 'Somebody', room: 'ABCD', match: null, reason: 'x', created: w.time.now });
    const c = new Client(w);
    expect(c.hello({ session: w.sessions[2] })).toBe('ok');
    await call('POST', '/api/admin/ban', { name: 'Ana', reason: 'spoiling', days: 2 }, boss);
    const r = await call('POST', '/api/admin/player', { find: 'eva' }, boss);
    expect(r.status).toBe(200);
    const p = r.body as unknown as AdminPlayer;
    expect(Object.keys(p).sort()).toEqual(['admin', 'ban', 'confirmed', 'created', 'email', 'name', 'online', 'reports']);
    expect(p).toMatchObject({ name: 'Eva', email: 'eva@example.pt', created: 0, confirmed: true, admin: false, online: true, ban: null });
    expect(p.reports).toEqual([{ id: 1, by: 'Ana', about: 'Eva', now: 'Eva', room: 'ABCD', match: 7, reason: 'rude', created: reported, handled: false }]);
    // (the account's own email, and nobody else's: not the reporter's, not the admin's)
    expect(JSON.stringify(r.body).match(/[\w.]+@[\w.]+/g)).toEqual(['eva@example.pt']);
    const ana = (await call('POST', '/api/admin/player', { find: 'Ana' }, boss)).body as unknown as AdminPlayer;
    expect(ana.online).toBe(false);
    expect(ana.ban).toEqual({ until: w.time.now + 2 * DAY, reason: 'spoiling', by: 'Boss', created: w.time.now });
    expect(((await call('POST', '/api/admin/player', { find: 'Boss' }, boss)).body as unknown as AdminPlayer).admin).toBe(true);
    // (an account made by Discord has no email)
    w.store.createUser('Dina', null, null, 'discord-1', 5);
    expect(((await call('POST', '/api/admin/player', { find: 'Dina' }, boss)).body as unknown as AdminPlayer).email).toBeNull();
  });

  it('found by the whole email, whatever its case; nobody: one answer for a name and for an email; nothing by a part', async () => {
    const { w, call, boss } = await office();
    for (const find of ['eva@example.pt', ' EVA@Example.PT ']) {
      const r = await call('POST', '/api/admin/player', { find }, boss);
      expect([r.status, r.body.name, r.body.email], find).toEqual([200, 'Eva', 'eva@example.pt']);
    }
    // (one email, one account: the store keeps emails unique, and an account made by Discord has none)
    expect(w.store.createUser('Eva Two', 'eva@example.pt', 'h', null, 5)).toBeNull();
    for (const find of ['Nobody', '', 'x', 'nobody@example.pt', 'eva@', '@example.pt', 'eva@example', 'eva', '%@example.pt', "a'; DROP", 'e_a@example.pt']) {
      if (find === 'eva') continue;
      const none = await call('POST', '/api/admin/player', { find }, boss);
      expect([none.status, none.body], find).toEqual([404, { error: 'no such player' }]);
    }
    // (the old way of asking, in the address, is no route: an email is never in an address)
    expect((await call('GET', '/api/admin/player?name=Eva', undefined, boss)).status).toBe(404);
    expect((await call('POST', '/api/admin/player', undefined, boss)).status).toBe(404);
  });

  it('an email read by an admin is written in the history: the account, never the email; once in ten minutes', async () => {
    const { w, call, boss, history, undo } = await office();
    const find = (q: string, token = boss): Promise<Answer> => call('POST', '/api/admin/player', { find: q }, token);
    const whats = async (): Promise<unknown[]> => (await history()).map((e) => e.what).reverse();
    await find('Eva');
    expect(await whats()).toEqual([{ kind: 'lookup', name: 'Eva', by: 'name' }]);
    // (the page reads the account again after each thing done: no second entry within the window)
    w.time.now += 60_000;
    await find('Eva');
    await find('eva');
    expect((await whats()).length).toBe(1);
    // (by its email: written, though it was just looked up by name; and then again by name, nothing more)
    await find('eva@example.pt');
    await find('EVA@example.pt');
    await find('Eva');
    expect(await whats()).toEqual([{ kind: 'lookup', name: 'Eva', by: 'name' }, { kind: 'lookup', name: 'Eva', by: 'email' }]);
    // (another account; an email that is nobody's: both written, the second with no name and no email)
    await find('Ana');
    await find('nobody@example.pt');
    await find('nobody-else@example.pt');
    expect((await whats()).slice(2)).toEqual([{ kind: 'lookup', name: 'Ana', by: 'name' }, { kind: 'lookup', name: '', by: 'email' }]);
    // (a name that is nobody's shows nothing: not written; nor an account with no email)
    w.store.createUser('Dina', null, null, 'discord-1', 5);
    await find('Nobody');
    await find('Dina');
    expect((await whats()).length).toBe(4);
    // (after the window: written again; another admin: its own entry)
    w.time.now += LOOKUP_ONCE_MS + 1;
    await find('Eva');
    expect((await whats()).length).toBe(5);
    w.store.setAdmin('Ana', true);
    await find('Eva', w.sessions[1]);
    const all = await history();
    expect([all.length, all[0].by, all[0].what]).toEqual([6, 'Ana', { kind: 'lookup', name: 'Eva', by: 'name' }]);
    // (no entry holds an email; none is undone)
    expect(JSON.stringify(all)).not.toContain('@');
    for (const e of all) expect((await undo(e.id)).body.error).toBe('a look-up is not undone');
    expect(undoRefusal({ what: { kind: 'lookup', name: 'Eva', by: 'email' }, undone: null })).toBe('a look-up is not undone');
    // (the account deleted: its name goes from the entries; its own export never held them)
    const mine = await call('GET', '/api/me/export', undefined, w.sessions[2]);
    expect(mine.status).toBe(200);
    expect(JSON.stringify(mine.body)).not.toMatch(/lookup|admin_log|Boss/);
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
    await call('POST', '/api/admin/player', { find: 'eva@example.pt' }, boss);
    // (as Ana, an account that is no admin: her own email only, and only where it is hers to read)
    const own = new Set(['GET /api/me', 'GET /api/me/export']);
    for (const [method, path] of [['GET', '/api/info'], ['GET', '/api/rooms'], ['GET', '/api/rankings'], ['GET', '/api/players/Eva'], ['GET', '/api/players/Boss'], ['GET', `/api/matches/${match}`], ['GET', '/api/me'], ['GET', '/api/me/export'], ['GET', '/api/goals'], ['GET', '/api/friends']] as const) {
      const r = await call(method, path, undefined, ana);
      const emails = JSON.stringify(r.body).match(/[\w.+-]+@[\w.-]+/g) ?? [];
      expect(emails.filter((e) => !(own.has(`${method} ${path}`) && e === 'ana@example.pt')), `${method} ${path}`).toEqual([]);
      expect(JSON.stringify(r.body), `${method} ${path}`).not.toContain('eva@example.pt');
    }
    // (the admin's other calls: none)
    for (const path of ['/api/admin/reports', '/api/admin/history', '/api/admin/stats', '/api/admin/config']) expect(JSON.stringify((await call('GET', path, undefined, boss)).body), path).not.toContain('@');
    // (the friends' page of the one who asked by email keeps what they typed, their own doing; the other side has none)
    expect(JSON.stringify((await call('GET', '/api/friends', undefined, w.sessions[2])).body)).not.toContain('@');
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
