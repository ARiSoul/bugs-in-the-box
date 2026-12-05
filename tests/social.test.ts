import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EMAIL_SENT, NAME_SENT, NO_SUCH_NAME, REPORT_REASONS, SOCIAL, type FriendsData } from '../src/net/social';
import { Api } from '../server/api';
import { SqliteStore, type User } from '../server/store';

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

const DAY = 24 * 3600 * 1000;
type Answer = { status: number; body: Record<string, unknown> };
interface Kit {
  store: SqliteStore;
  time: { now: number };
  api: Api;
  /** An account, confirmed unless told otherwise, and its session. */
  make(name: string, confirmed?: boolean): { user: User; token: string };
  call(method: string, path: string, body?: unknown, token?: string): Promise<Answer>;
  page(token: string): Promise<FriendsData>;
  ask(token: string, to: string): Promise<Answer>;
}

/** The API on a port of its own, its store in memory, its clock a test's. */
async function kit(): Promise<Kit> {
  const store = new SqliteStore(':memory:');
  const time = { now: 600 * DAY };
  const api = new Api(store, { clock: () => time.now });
  server = createServer((req, res) => {
    if (!api.handles(req, res)) res.end('not the api');
  });
  await new Promise<void>((r) => server?.listen(0, r));
  const port = (server.address() as AddressInfo).port;
  const call: Kit['call'] = async (method, path, body, token) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  };
  const make: Kit['make'] = (name, confirmed = true) => {
    const u = store.createUser(name, `${name.toLowerCase()}@mail.test`, 'h', null, 0) as User;
    if (confirmed) store.setConfirmed(u.id);
    return { user: store.userById(u.id) as User, token: store.newSession(u.id, time.now + 1000 * DAY) };
  };
  return { store, time, api, make, call, page: async (token) => (await call('GET', '/api/friends', undefined, token)).body as unknown as FriendsData, ask: (token, to) => call('POST', '/api/friends/request', { to }, token) };
}
/** An answer without what differs by design from one call to the next (the request's own number). */
const shape = (a: Answer): unknown => ({ status: a.status, keys: Object.keys(a.body).sort(), message: a.body.message, ok: a.body.ok });
/** The end of the turn: what a call left for after its answer has run. */
const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('friends: requests by name (§7.1)', () => {
  it('a name nobody has is said so; a request shows to its target with the name, and to its sender; accepted, they are friends', async () => {
    const k = await kit();
    const [ana, rui] = [k.make('Ana'), k.make('Rui')];
    expect(await k.ask(ana.token, 'Nobody')).toEqual({ status: 404, body: { error: NO_SUCH_NAME } });
    expect(await k.ask(ana.token, 'x')).toEqual({ status: 404, body: { error: NO_SUCH_NAME } });
    expect((await k.ask(ana.token, 'Ana')).status).toBe(400);
    const sent = await k.ask(ana.token, 'rui');
    expect(sent).toMatchObject({ status: 200, body: { ok: true, message: NAME_SENT } });
    expect((await k.page(ana.token)).outgoing).toEqual([{ id: sent.body.id, name: 'Rui', byEmail: false }]);
    const mine = await k.page(rui.token);
    expect(mine.incoming).toEqual([{ id: sent.body.id, name: 'Ana', byEmail: false }]);
    expect(mine.friends).toEqual([]);
    // (asked again: the same request)
    expect((await k.ask(ana.token, 'Rui')).body.id).toBe(sent.body.id);
    // (only the one it was sent to may answer it)
    const eva = k.make('Eva');
    expect((await k.call('POST', '/api/friends/answer', { id: sent.body.id, how: 'accept' }, eva.token)).status).toBe(404);
    expect((await k.call('POST', '/api/friends/answer', { id: sent.body.id, how: 'accept' }, ana.token)).status).toBe(404);
    expect(await k.call('POST', '/api/friends/answer', { id: sent.body.id, how: 'accept' }, rui.token)).toEqual({ status: 200, body: { ok: true } });
    const [a, r] = [await k.page(ana.token), await k.page(rui.token)];
    expect(a.friends.map((f) => f.name)).toEqual(['Rui']);
    expect(r.friends.map((f) => f.name)).toEqual(['Ana']);
    // (a friendship has an id of its own, the same for the two: never an account's)
    expect(a.friends[0].id).toBe(r.friends[0].id);
    expect([a.outgoing, a.incoming, r.outgoing, r.incoming]).toEqual([[], [], [], []]);
    expect((await k.ask(ana.token, 'Rui')).status).toBe(409);
  });

  it('by name to one who asked first: friends at once', async () => {
    const k = await kit();
    const [ana, rui] = [k.make('Ana'), k.make('Rui')];
    await k.ask(rui.token, 'Ana');
    expect(await k.ask(ana.token, 'Rui')).toMatchObject({ status: 200, body: { ok: true, friend: true } });
    expect((await k.page(rui.token)).friends.map((f) => f.name)).toEqual(['Ana']);
    expect((await k.page(rui.token)).outgoing).toEqual([]);
  });

  it('to one who blocks the sender it looks sent, and is dropped for good', async () => {
    const k = await kit();
    const [ana, rui, eva] = [k.make('Ana'), k.make('Rui'), k.make('Eva')];
    const plain = await k.ask(ana.token, 'Eva');
    expect((await k.call('POST', '/api/blocks/add', { name: 'Ana' }, rui.token)).status).toBe(200);
    const dropped = await k.ask(ana.token, 'Rui');
    expect(shape(dropped)).toEqual(shape(plain));
    expect((await k.page(ana.token)).outgoing.map((o) => o.name)).toEqual(['Eva', 'Rui']);
    expect((await k.page(rui.token)).incoming).toEqual([]);
    expect((await k.call('POST', '/api/blocks/remove', { name: 'Ana' }, rui.token)).status).toBe(200);
    expect((await k.page(rui.token)).incoming).toEqual([]);
    expect((await k.page(eva.token)).incoming.map((r) => r.name)).toEqual(['Ana']);
  });

  it('declined in silence: the sender still sees it waiting, and cannot ask that account again for 30 days', async () => {
    const k = await kit();
    const [ana, rui] = [k.make('Ana'), k.make('Rui')];
    const sent = await k.ask(ana.token, 'Rui');
    expect(await k.call('POST', '/api/friends/answer', { id: sent.body.id, how: 'decline' }, rui.token)).toEqual({ status: 200, body: { ok: true } });
    expect((await k.page(rui.token)).incoming).toEqual([]);
    expect((await k.page(ana.token)).outgoing).toEqual([{ id: sent.body.id, name: 'Rui', byEmail: false }]);
    k.time.now += 29 * DAY;
    expect(shape(await k.ask(ana.token, 'Rui'))).toEqual(shape(sent));
    expect((await k.page(rui.token)).incoming).toEqual([]);
    // (the 30 days over: it is gone from the sender's list, and may be asked again)
    k.time.now += 2 * DAY;
    expect((await k.page(ana.token)).outgoing).toEqual([]);
    await k.ask(ana.token, 'Rui');
    k.time.now += 1;
    expect((await k.page(ana.token)).outgoing.length).toBe(1);
  });
});

describe('friends: requests by email say nothing (§7.1, the enumeration tests)', () => {
  it('the same status, the same body and one write, whatever the email is', async () => {
    const k = await kit();
    const ana = k.make('Ana');
    k.make('Rui');
    k.make('Unsure', false);
    const friend = k.make('Friend');
    const blocker = k.make('Blocker');
    const full = k.make('Full');
    k.store.addFriend(ana.user.id, friend.user.id, 1);
    k.store.setBlock(blocker.user.id, ana.user.id, true, 1);
    for (let i = 0; i < SOCIAL.friendsMost; i++) k.store.addFriend(full.user.id, (k.store.createUser(`Pal${i}`, null, 'h', null, 0) as User).id, 1);
    // (so that the day's five by email are not what is measured)
    const cases = ['nobody@nowhere.test', 'rui@mail.test', 'unsure@mail.test', 'friend@mail.test', 'blocker@mail.test', 'full@mail.test', 'ana@mail.test', 'RUI@MAIL.TEST '];
    const answers: Answer[] = [];
    const rows = (): number => (k.store as unknown as { db: DatabaseSync }).db.prepare('SELECT COUNT(*) AS n FROM friend_requests').get()!.n as number;
    const changes = (): number => (k.store as unknown as { db: DatabaseSync }).db.prepare('SELECT total_changes() AS n').get()!.n as number;
    const writes: number[] = [];
    for (const [i, email] of cases.entries()) {
      if (i > 0 && i % SOCIAL.byEmailDaily === 0) k.time.now += DAY + 1;
      const before = changes();
      answers.push(await k.ask(ana.token, email));
      writes.push(changes() - before);
    }
    for (const a of answers) {
      expect(a.status).toBe(200);
      expect(shape(a)).toEqual({ status: 200, keys: ['id', 'message', 'ok'], message: EMAIL_SENT, ok: true });
    }
    // (one row written each time, whatever the email; the same email, in any case, is the same row)
    expect(writes).toEqual(cases.map(() => 1));
    expect(answers[7].body.id).toBe(answers[1].body.id);
    expect(rows()).toBe(7);
    // (what is kept: the sender and a hash; no email, no account)
    for (const r of k.store.requestsFrom(ana.user.id, 0)) {
      expect(r).toMatchObject({ from: ana.user.id, to: null, byEmail: true, declined: null });
      expect(r.hash).toMatch(/^[0-9a-f]{64}$/);
    }
    const dump = JSON.stringify((k.store as unknown as { db: DatabaseSync }).db.prepare('SELECT * FROM friend_requests').all());
    expect(dump).not.toContain('@');
    // (the sender's list says "by email" for each, and never a name)
    const out = (await k.page(ana.token)).outgoing;
    expect(out.length).toBe(7);
    for (const o of out) expect(o).toEqual({ id: o.id, byEmail: true });
  });

  it('only a confirmed email matches; its owner is told how it was found; one confirmed later sees it then', async () => {
    const k = await kit();
    const [ana, rui, late] = [k.make('Ana'), k.make('Rui'), k.make('Late', false)];
    const sent = await k.ask(ana.token, 'rui@mail.test');
    await k.ask(ana.token, 'late@mail.test');
    expect((await k.page(rui.token)).incoming).toEqual([{ id: sent.body.id, name: 'Ana', byEmail: true }]);
    expect((await k.page(late.token)).incoming).toEqual([]);
    k.store.setConfirmed(late.user.id);
    expect((await k.page(late.token)).incoming.map((r) => [r.name, r.byEmail])).toEqual([['Ana', true]]);
    // (after 30 days it is gone)
    k.time.now += SOCIAL.requestMs + 1;
    expect((await k.page(rui.token)).incoming).toEqual([]);
    expect((await k.page(ana.token)).outgoing).toEqual([]);
  });

  it('never friends at once by email, even to one who asked first; accepted by a person, the name shows', async () => {
    const k = await kit();
    const [ana, rui] = [k.make('Ana'), k.make('Rui')];
    await k.ask(rui.token, 'Ana');
    const sent = await k.ask(ana.token, 'rui@mail.test');
    expect(shape(sent)).toEqual({ status: 200, keys: ['id', 'message', 'ok'], message: EMAIL_SENT, ok: true });
    expect((await k.page(ana.token)).friends).toEqual([]);
    expect((await k.page(ana.token)).outgoing).toEqual([{ id: sent.body.id, byEmail: true }]);
    expect((await k.call('POST', '/api/friends/answer', { id: sent.body.id, how: 'accept' }, rui.token)).status).toBe(200);
    expect((await k.page(ana.token)).friends.map((f) => f.name)).toEqual(['Rui']);
    expect([(await k.page(ana.token)).outgoing, (await k.page(ana.token)).incoming, (await k.page(rui.token)).outgoing]).toEqual([[], [], []]);
  });

  it('a request by name to one who asked by this account\'s email never makes friends at once, and their request by email stays as it was', async () => {
    const k = await kit();
    const [ana, rui] = [k.make('Ana'), k.make('Rui')];
    // (Rui typed an email, which is Ana's; Ana, who may not have looked, asks Rui by name)
    const byEmail = await k.ask(rui.token, 'ana@mail.test');
    const byName = await k.ask(ana.token, 'Rui');
    expect(shape(byName)).toEqual({ status: 200, keys: ['id', 'message', 'ok'], message: NAME_SENT, ok: true });
    expect([(await k.page(ana.token)).friends, (await k.page(rui.token)).friends]).toEqual([[], []]);
    // (Rui accepts the request by name: friends; what Rui sent by email is still in Rui's list, as it was, and says nothing)
    expect((await k.call('POST', '/api/friends/answer', { id: byName.body.id, how: 'accept' }, rui.token)).status).toBe(200);
    expect((await k.page(rui.token)).friends.map((q) => q.name)).toEqual(['Ana']);
    expect((await k.page(rui.token)).outgoing).toEqual([{ id: byEmail.body.id, byEmail: true }]);
    expect([(await k.page(ana.token)).incoming, (await k.page(ana.token)).outgoing]).toEqual([[], []]);
    // (it ends when it was to end)
    k.time.now += SOCIAL.requestMs + 1;
    expect((await k.page(rui.token)).outgoing).toEqual([]);
  });

  it('blocking an account does not take away what was asked of it by email (its going would say whose email it was)', async () => {
    const k = await kit();
    const [ana, rui] = [k.make('Ana'), k.make('Rui')];
    const sent = await k.ask(ana.token, 'rui@mail.test');
    await k.call('POST', '/api/blocks/add', { name: 'Rui' }, ana.token);
    expect((await k.page(ana.token)).outgoing).toEqual([{ id: sent.body.id, byEmail: true }]);
    // (and the one blocked does not see it, then or after)
    expect((await k.page(rui.token)).incoming).toEqual([]);
    await k.call('POST', '/api/blocks/remove', { name: 'Rui' }, ana.token);
    expect((await k.page(rui.token)).incoming.length).toBe(1);
  });

  it('whose email it is is told to its owner only, after the answer, and only if they may see it', async () => {
    const k = await kit();
    const [ana, rui, eva] = [k.make('Ana'), k.make('Rui'), k.make('Eva')];
    k.store.setBlock(eva.user.id, ana.user.id, true, 1);
    const told: [readonly number[], string][] = [];
    k.api.social.onChange = (users, what) => void told.push([users, what]);
    await k.ask(ana.token, 'rui@mail.test');
    await k.ask(ana.token, 'eva@mail.test');
    await k.ask(ana.token, 'nobody@mail.test');
    await settle();
    expect(told).toEqual([[[rui.user.id], 'request']]);
  });
});

describe('friends: the limits (§7.5)', () => {
  it('a request needs a confirmed email; a guest has no friends at all', async () => {
    const k = await kit();
    const unsure = k.make('Unsure', false);
    k.make('Rui');
    expect((await k.ask(unsure.token, 'Rui')).status).toBe(403);
    expect((await k.ask(unsure.token, 'rui@mail.test')).status).toBe(403);
    for (const [method, path] of [['GET', '/api/friends'], ['POST', '/api/friends/request'], ['POST', '/api/friends/answer'], ['POST', '/api/blocks/add'], ['POST', '/api/blocks/remove'], ['POST', '/api/blocks/import'], ['POST', '/api/reports'], ['PUT', '/api/prefs']] as const) expect((await k.call(method, path, method === 'GET' ? undefined : {})).status, path).toBe(401);
  });

  it('20 by name and 5 by email a day; 20 waiting; 100 friends', async () => {
    const k = await kit();
    const ana = k.make('Ana');
    for (let i = 0; i < 45; i++) k.make(`Pal${i}`);
    for (let i = 0; i < SOCIAL.byEmailDaily; i++) expect((await k.ask(ana.token, `e${i}@mail.test`)).status).toBe(200);
    expect((await k.ask(ana.token, 'e9@mail.test')).status).toBe(429);
    for (let i = 0; i < SOCIAL.waitingMost - SOCIAL.byEmailDaily; i++) expect((await k.ask(ana.token, `Pal${i}`)).status).toBe(200);
    // (20 wait now: no new one, by name or by email, but one that waits may be asked again)
    expect((await k.ask(ana.token, 'Pal20')).status).toBe(429);
    expect((await k.ask(ana.token, 'Pal0')).status).toBe(200);
    k.time.now += DAY + 1;
    expect((await k.ask(ana.token, 'new@mail.test')).status).toBe(429);
    // (the day's 20 by name: the waiting ones answered meanwhile)
    const eva = k.make('Eva');
    for (let i = 0; i < 40; i++) k.make(`Kin${i}`);
    for (let i = 0; i < SOCIAL.byNameDaily; i++) expect((await k.ask(eva.token, `Kin${i}`)).status, String(i)).toBe(200);
    expect((await k.ask(eva.token, 'Kin30')).status).toBe(429);
    // (100 friends: no more asked for, none more accepted)
    const full = k.make('Full');
    for (let i = 0; i < SOCIAL.friendsMost; i++) k.store.addFriend(full.user.id, (k.store.createUser(`Old${i}`, null, 'h', null, 0) as User).id, 1);
    expect(await k.ask(full.token, 'Pal40')).toMatchObject({ status: 400 });
    const rui = k.make('Rui');
    const sent = await k.ask(rui.token, 'Full');
    expect(sent.status).toBe(200);
    expect((await k.call('POST', '/api/friends/answer', { id: sent.body.id, how: 'accept' }, full.token)).status).toBe(400);
  });
});

describe('a request taken back, a friend removed', () => {
  const cancel = (k: Kit, token: string, id: unknown): Promise<Answer> => k.call('POST', '/api/friends/cancel', { id }, token);

  it('only its sender cancels a request; it goes from both lists, and may be sent again', async () => {
    const k = await kit();
    const [ana, rui, eva] = [k.make('Ana'), k.make('Rui'), k.make('Eva')];
    const sent = await k.ask(ana.token, 'Rui');
    // (not the one it was sent to, not a third account, not a number nobody has, not without a session: the same answer)
    const none = { status: 404, body: { error: 'No such request.' } };
    expect(await cancel(k, rui.token, sent.body.id)).toEqual(none);
    expect(await cancel(k, eva.token, sent.body.id)).toEqual(none);
    expect(await cancel(k, ana.token, 99999)).toEqual(none);
    expect(await cancel(k, ana.token, 'x')).toEqual(none);
    expect((await k.call('POST', '/api/friends/cancel', { id: sent.body.id })).status).toBe(401);
    expect((await k.page(rui.token)).incoming.length).toBe(1);
    const told: number[] = [];
    k.api.social.onChange = (users) => void told.push(...users);
    expect(await cancel(k, ana.token, sent.body.id)).toEqual({ status: 200, body: { ok: true } });
    expect(told.sort()).toEqual([ana.user.id, rui.user.id].sort());
    expect([(await k.page(ana.token)).outgoing, (await k.page(rui.token)).incoming]).toEqual([[], []]);
    expect(await cancel(k, ana.token, sent.body.id)).toEqual(none);
    // (sent again: it waits again, and may be accepted)
    const again = await k.ask(ana.token, 'Rui');
    expect((await k.page(rui.token)).incoming).toEqual([{ id: again.body.id, name: 'Ana', byEmail: false }]);
  });

  it('a declined request cancelled looks the same to its sender, and still may not be asked again for 30 days', async () => {
    const k = await kit();
    const [ana, rui, eva] = [k.make('Ana'), k.make('Rui'), k.make('Eva')];
    const [toRui, toEva] = [await k.ask(ana.token, 'Rui'), await k.ask(ana.token, 'Eva')];
    await k.call('POST', '/api/friends/answer', { id: toRui.body.id, how: 'decline' }, rui.token);
    const told: number[] = [];
    k.api.social.onChange = (users) => void told.push(...users);
    // (the declined one and the one that waits: the same answer; the one who declined is not told anything)
    expect(await cancel(k, ana.token, toRui.body.id)).toEqual(await cancel(k, ana.token, toEva.body.id));
    expect(told.filter((u) => u === rui.user.id)).toEqual([]);
    expect((await k.page(ana.token)).outgoing).toEqual([]);
    expect(await cancel(k, ana.token, toRui.body.id)).toEqual({ status: 404, body: { error: 'No such request.' } });
    // (asked again: it looks sent, to both; Eva sees hers, Rui does not, till the 30 days are over)
    expect(shape(await k.ask(ana.token, 'Rui'))).toEqual(shape(await k.ask(ana.token, 'Eva')));
    expect((await k.page(ana.token)).outgoing.map((o) => o.name).sort()).toEqual(['Eva', 'Rui']);
    expect([(await k.page(rui.token)).incoming.length, (await k.page(eva.token)).incoming.length]).toEqual([0, 1]);
    k.time.now += 31 * DAY;
    await k.ask(ana.token, 'Rui');
    expect((await k.page(rui.token)).incoming.length).toBe(1);
  });

  it('a request by email is cancelled the same whatever the email is, and nobody is looked up for it', async () => {
    const k = await kit();
    const [ana, rui, eva] = [k.make('Ana'), k.make('Rui'), k.make('Eva', false)];
    const cases = [await k.ask(ana.token, 'rui@mail.test'), await k.ask(ana.token, 'eva@mail.test'), await k.ask(ana.token, 'nobody@mail.test')];
    await settle();
    expect((await k.page(rui.token)).incoming.length).toBe(1);
    // (not another's to cancel: Rui, whom it found, may answer it, not take it back)
    expect((await cancel(k, rui.token, cases[0].body.id)).status).toBe(404);
    const told: number[] = [];
    k.api.social.onChange = (users) => void told.push(...users);
    const answers = [];
    for (const c of cases) answers.push(await cancel(k, ana.token, c.body.id));
    await settle();
    expect(answers).toEqual([answers[0], answers[0], answers[0]]);
    expect(answers[0]).toEqual({ status: 200, body: { ok: true } });
    // (only the sender is told its list changed: never the email's owner)
    expect([...new Set(told)]).toEqual([ana.user.id]);
    expect([(await k.page(ana.token)).outgoing, (await k.page(rui.token)).incoming]).toEqual([[], []]);
    expect(eva.user.confirmed).toBe(false);
  });

  it('a friend is removed by name: the other is told nothing and is no friend at its next read; either may ask again', async () => {
    const k = await kit();
    const [ana, rui, eva] = [k.make('Ana'), k.make('Rui'), k.make('Eva')];
    k.store.addFriend(ana.user.id, rui.user.id, 1);
    const told: number[] = [];
    k.api.social.onChange = (users) => void told.push(...users);
    const remove = (token: string, name: string): Promise<Answer> => k.call('POST', '/api/friends/remove', { name }, token);
    // (not a friend, nobody, oneself: one answer, which says nothing of who has an account)
    const none = { status: 404, body: { error: 'No friend with that name.' } };
    expect([await remove(ana.token, 'Eva'), await remove(ana.token, 'Nobody'), await remove(ana.token, 'Ana'), await remove(eva.token, 'Rui')]).toEqual([none, none, none, none]);
    expect((await k.page(rui.token)).friends.length).toBe(1);
    expect(await remove(ana.token, 'rui')).toEqual({ status: 200, body: { ok: true } });
    expect(told).toEqual([ana.user.id]);
    const [mine, theirs] = [await k.page(ana.token), await k.page(rui.token)];
    expect([mine.friends, mine.blocked, theirs.friends, theirs.blocked]).toEqual([[], [], [], []]);
    expect(await remove(ana.token, 'Rui')).toEqual(none);
    expect((await k.ask(rui.token, 'Ana')).status).toBe(200);
    expect((await k.page(ana.token)).incoming.map((r) => r.name)).toEqual(['Rui']);
  });
});

describe('blocks on the account (§7.4)', () => {
  it('by name; it ends the friendship and the other side is told nothing; taken back, they are not friends again', async () => {
    const k = await kit();
    const [ana, rui] = [k.make('Ana'), k.make('Rui')];
    k.store.addFriend(ana.user.id, rui.user.id, 1);
    const told: number[] = [];
    k.api.social.onChange = (users) => void told.push(...users);
    expect(await k.call('POST', '/api/blocks/add', { name: 'Nobody' }, ana.token)).toEqual({ status: 404, body: { error: NO_SUCH_NAME } });
    expect((await k.call('POST', '/api/blocks/add', { name: 'Ana' }, ana.token)).status).toBe(400);
    expect(await k.call('POST', '/api/blocks/add', { name: 'rui' }, ana.token)).toEqual({ status: 200, body: { ok: true, blocked: ['Rui'] } });
    expect(told).toEqual([ana.user.id]);
    expect((await k.page(ana.token)).friends).toEqual([]);
    const theirs = await k.page(rui.token);
    expect([theirs.friends, theirs.blocked, theirs.incoming, theirs.outgoing]).toEqual([[], [], [], []]);
    // (no requests either way while it stands)
    expect((await k.ask(ana.token, 'Rui')).status).toBe(400);
    expect((await k.ask(rui.token, 'Ana')).status).toBe(200);
    expect((await k.page(ana.token)).incoming).toEqual([]);
    expect(await k.call('POST', '/api/blocks/remove', { name: 'Rui' }, ana.token)).toEqual({ status: 200, body: { ok: true, blocked: [] } });
    expect((await k.page(ana.token)).friends).toEqual([]);
  });

  it('from a request: Block; the list a client kept by name is taken in (only the names that are accounts); 200 at most', async () => {
    const k = await kit();
    const [ana, rui] = [k.make('Ana'), k.make('Rui')];
    k.make('Eva');
    const sent = await k.ask(rui.token, 'Ana');
    expect((await k.call('POST', '/api/friends/answer', { id: sent.body.id, how: 'block' }, ana.token)).body.blocked).toEqual(['Rui']);
    expect((await k.call('POST', '/api/blocks/import', { names: ['Eva', 'A guest', 'ana', 'Rui', 7, 'x'] }, ana.token)).body.blocked).toEqual(['Rui', 'Eva']);
    for (let i = 0; i < SOCIAL.blocksMost; i++) k.store.setBlock(ana.user.id, (k.store.createUser(`Foe${i}`, null, 'h', null, 0) as User).id, true, 1);
    k.make('Zed');
    expect((await k.call('POST', '/api/blocks/add', { name: 'Zed' }, ana.token)).status).toBe(400);
    expect((await k.call('POST', '/api/blocks/import', { names: ['Zed'] }, ana.token)).body.blocked).not.toContain('Zed');
  });
});

describe('reports (§11.4) and what a player chose', () => {
  it('a reason from the list, the name, the room and the match are kept; the answer is the same whoever the name is', async () => {
    const k = await kit();
    const [ana, rui] = [k.make('Ana'), k.make('Rui')];
    const a = await k.call('POST', '/api/reports', { name: 'Rui', reason: 'cheating', room: 'K7QF', match: 12 }, ana.token);
    const b = await k.call('POST', '/api/reports', { name: 'Some Guest', reason: REPORT_REASONS[0].id, room: 'K7QF' }, ana.token);
    expect([a, b]).toEqual([{ status: 200, body: { ok: true } }, { status: 200, body: { ok: true } }]);
    // (made again, it is the same one)
    await k.call('POST', '/api/reports', { name: 'rui', reason: 'harassment', room: 'K7QF', match: 12 }, ana.token);
    expect(k.store.reports(10).map((r) => [r.by, r.about, r.aboutName, r.room, r.match, r.reason, r.handled])).toEqual([
      [ana.user.id, null, 'Some Guest', 'K7QF', null, 'name', false],
      [ana.user.id, rui.user.id, 'Rui', 'K7QF', 12, 'cheating', false],
    ]);
    for (const bad of [{ name: 'Rui', reason: 'because' }, { name: '', reason: 'cheating' }, { name: 'Ana', reason: 'cheating' }]) expect((await k.call('POST', '/api/reports', bad, ana.token)).status).toBe(400);
    for (let i = 0; i < SOCIAL.reportsDaily; i++) await k.call('POST', '/api/reports', { name: `Guest ${i}`, reason: 'name', room: 'K7QF' }, ana.token);
    expect((await k.call('POST', '/api/reports', { name: 'One more', reason: 'name' }, ana.token)).status).toBe(429);
  });

  it('Appear offline and who may invite: kept with the profile, told to their owner only', async () => {
    const k = await kit();
    const [ana, rui] = [k.make('Ana'), k.make('Rui')];
    k.store.addFriend(ana.user.id, rui.user.id, 1);
    expect((await k.page(ana.token)).prefs).toEqual({ offline: false, invites: 'friends' });
    expect(await k.call('PUT', '/api/prefs', { offline: true }, ana.token)).toEqual({ status: 200, body: { ok: true, prefs: { offline: true, invites: 'friends' } } });
    expect((await k.call('PUT', '/api/prefs', { invites: 'nobody' }, ana.token)).body.prefs).toEqual({ offline: true, invites: 'nobody' });
    expect((await k.call('PUT', '/api/prefs', { invites: 'everyone' }, ana.token)).status).toBe(400);
    expect((await k.page(ana.token)).prefs).toEqual({ offline: true, invites: 'nobody' });
    // (a friend's page says nothing of them; the public page neither)
    expect(JSON.stringify(await k.page(rui.token))).not.toMatch(/nobody|"offline":true/);
    expect(JSON.stringify((await k.call('GET', '/api/players/Ana')).body)).not.toMatch(/prefs|nobody/);
  });

  it('no answer of a friends call holds an email or an account id of someone else (§11.7)', async () => {
    const k = await kit();
    const [ana, rui, eva] = [k.make('Ana'), k.make('Rui'), k.make('Eva')];
    for (let i = 0; i < 40; i++) k.make(`Pad${i}`);
    const zed = k.make('Zed');
    const all: Answer[] = [];
    const say = async (a: Promise<Answer>): Promise<Answer> => (all.push(await a), all[all.length - 1]);
    const r1 = await say(k.ask(ana.token, 'Zed'));
    await say(k.ask(eva.token, 'ana@mail.test'));
    await say(k.ask(ana.token, 'rui@mail.test'));
    await say(k.call('POST', '/api/friends/answer', { id: r1.body.id, how: 'accept' }, zed.token));
    await say(k.call('POST', '/api/blocks/add', { name: 'Rui' }, zed.token));
    await say(k.call('POST', '/api/reports', { name: 'Rui', reason: 'name' }, zed.token));
    for (const t of [ana, rui, eva, zed]) await say(k.call('GET', '/api/friends', undefined, t.token));
    const text = JSON.stringify(all.map((a) => a.body));
    expect(text).not.toContain('@');
    // (Zed's account id, 44, is in none of them: a friend is told by the friendship's id, a request by its own)
    expect(zed.user.id).toBe(44);
    expect(text).not.toMatch(/"(user|from|to|account|about|by)":/);
    expect(text).not.toContain('44');
  });
});

describe('the store: a file made before friends', () => {
  it('is carried over as it is: the new tables come where they are missing, the accounts keep everything', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bugs-friends-'));
    const path = join(dir, 'old.db');
    try {
      const old = new DatabaseSync(path);
      old.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, pass TEXT, discord TEXT UNIQUE, created INTEGER NOT NULL, email TEXT, confirmed INTEGER NOT NULL DEFAULT 0, admin INTEGER NOT NULL DEFAULT 0); INSERT INTO users (name, pass, created, email, confirmed) VALUES ('Ana', 'h', 1, 'ana@mail.test', 1), ('Rui', 'h', 2, 'rui@mail.test', 1);");
      old.close();
      for (let pass = 0; pass < 2; pass++) {
        const store = new SqliteStore(path);
        const [ana, rui] = [store.userByName('Ana') as User, store.userByName('Rui') as User];
        expect([ana.email, ana.confirmed, store.seenOf(ana.id)]).toEqual(['ana@mail.test', true, pass === 0 ? null : 77]);
        expect(store.friendsOf(ana.id).length).toBe(pass);
        if (pass === 0) {
          store.addFriend(rui.id, ana.id, 5);
          store.setSeen(ana.id, 77);
          store.setBlock(ana.id, rui.id, true, 6);
        }
        expect(store.friendsOf(ana.id)).toEqual([{ id: 1, user: rui.id, since: 5 }]);
        expect([store.blocks(ana.id, rui.id), store.blocks(rui.id, ana.id)]).toEqual([true, false]);
        // (the key the emails are hashed with is made once, and kept)
        expect(store.secret('email-key')).toBe(store.secret('email-key'));
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
