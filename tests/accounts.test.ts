import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { emailWhy, nameWhy, passwordWhy, readTeams } from '../src/net/accounts';
import { randomBytes, scryptSync } from 'node:crypto';
import { Api, Busy, CONFIRM_MS, HASH_AT_ONCE, HASH_WAITING, hashPassword, Line, NAME_SLOW_MS, NAME_TRIES, NAME_TRIES_MS, passwordIs, RESET_MS, SESSION_MS, UNCONFIRMED_A_DAY } from '../server/api';
import { LogMailer, ResendMailer } from '../server/mail';
import { SqliteStore } from '../server/store';

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

const BACK = 'http://localhost:5173/?x=1';
type Call = (method: string, path: string, body?: unknown, token?: string) => Promise<{ status: number; body: Record<string, unknown>; location: string | null }>;

/** The API on a port of its own, its store in memory, its clock, its mail and its Discord its own. */
async function api(opts: { discordFetch?: typeof fetch; origins?: string[]; line?: Line; wait?: (ms: number) => Promise<void> } = {}): Promise<{ call: Call; store: SqliteStore; time: { now: number }; mail: LogMailer }> {
  const store = new SqliteStore(':memory:');
  const time = { now: 1_000_000 };
  const mail = new LogMailer();
  mail.send = (m) => (mail.sent.push(m), Promise.resolve(true));
  const a = new Api(store, { discord: { id: 'app', secret: 'shh', callback: 'http://localhost/api/auth/discord/callback' }, mailer: mail, origins: opts.origins, clock: () => time.now, fetcher: opts.discordFetch ?? fetch, line: opts.line, wait: opts.wait });
  server = createServer((req, res) => {
    if (!a.handles(req, res)) res.end('not the api');
  });
  await new Promise<void>((r) => server?.listen(0, r));
  const port = (server.address() as AddressInfo).port;
  const call: Call = async (method, path, body, token) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, redirect: 'manual', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {}, location: r.headers.get('location') };
  };
  return { call, store, time, mail };
}
/** A new account, and its session (signing up gives none: signing in does). */
const signUp = async (call: Call, name: string, email: string, password: string): Promise<string> => {
  const up = await call('POST', '/api/signup', { name, email, password, back: BACK });
  expect([up.status, up.body]).toEqual([200, { ok: true }]);
  return (await call('POST', '/api/login', { name, password })).body.token as string;
};
/** The token at the end of the last email's link, for `kind`. */
const linkIn = (mail: LogMailer, kind: string): string => {
  const m = mail.sent.at(-1)?.text.match(new RegExp(`#${kind}=([A-Za-z0-9_-]+)`));
  return m ? m[1] : '';
};

describe('account rules', () => {
  it('names, emails, passwords, and the names given to bugs', () => {
    expect(nameWhy('Ricardo')).toBeNull();
    expect(nameWhy('ab')).not.toBeNull();
    expect(nameWhy(' Ana')).not.toBeNull();
    expect(nameWhy('a@b')).not.toBeNull();
    expect(emailWhy('ana@example.pt')).toBeNull();
    expect(emailWhy('ana@example')).not.toBeNull();
    expect(emailWhy('ana example.pt')).not.toBeNull();
    expect(passwordWhy('short')).not.toBeNull();
    expect(passwordWhy('long enough')).toBeNull();
    expect(readTeams({ ant: ['Zé', 'Formiga-mor', ''] }, ['ant'])).toEqual({ ant: ['Zé', 'Formiga-mor', ''] });
    expect(readTeams({ ant: ['<script>'] }, ['ant'])).toBeNull();
    expect(readTeams({ dragon: ['X'] }, ['ant'])).toBeNull();
    expect(readTeams({ ant: Array(7).fill('A') }, ['ant'])).toBeNull();
  });

  it('a password is kept hashed, salted: it is checked, never stored; tokens are kept as their hashes', async () => {
    const h = await hashPassword('correct horse');
    expect(h).not.toContain('correct horse');
    expect(await hashPassword('correct horse')).not.toBe(h);
    expect(await passwordIs('correct horse', h)).toBe(true);
    expect(await passwordIs('wrong horse', h)).toBe(false);
    expect(await passwordIs('x', null)).toBe(false);
    const s = new SqliteStore(':memory:');
    const u = s.createUser('Ana', 'ana@example.pt', h, null, 0);
    const token = s.newSession(u?.id ?? 0, 10);
    const kept = (s as unknown as { db: DatabaseSync }).db.prepare('SELECT token FROM sessions').get() as { token: string };
    expect(kept.token).not.toBe(token);
    expect(s.session(token, 1)).toBe(u?.id);
  });

  it('a password kept before hashing left the event loop still opens its account', async () => {
    // (as the server made them till now: scryptSync, a salt of 16 bytes, 32 of hash, in hex)
    const salt = randomBytes(16);
    const kept = `scrypt$${salt.toString('hex')}$${scryptSync('an old password', salt, 32).toString('hex')}`;
    expect(await passwordIs('an old password', kept)).toBe(true);
    expect(await passwordIs('another password', kept)).toBe(false);
    // (and one written down for good, so the format itself cannot drift)
    expect(await passwordIs('correct horse', 'scrypt$000102030405060708090a0b0c0d0e0f$' + scryptSync('correct horse', Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex'), 32).toString('hex'))).toBe(true);
    expect(await passwordIs('x', 'plain$00$00')).toBe(false);
  });

  it('hashing a password leaves the event loop free: other work goes on while it is made', async () => {
    let turns = 0;
    let going = true;
    const spin = (): void => {
      turns++;
      if (going) setImmediate(spin);
    };
    setImmediate(spin);
    const h = await hashPassword('correct horse');
    const ok = await passwordIs('correct horse', h);
    going = false;
    expect(ok).toBe(true);
    // (on the loop, as before, not one turn would pass before the two were done)
    expect(turns).toBeGreaterThan(2);
  });

  it('the line: so many at once, so many waiting in order, the next refused; a place freed is taken', async () => {
    const line = new Line();
    const ends: (() => void)[] = [];
    const began: number[] = [];
    const job = (k: number) => (): Promise<number> => (began.push(k), new Promise<number>((r) => ends.push(() => r(k))));
    const all = Array.from({ length: HASH_AT_ONCE + HASH_WAITING }, (_, k) => line.run(job(k)));
    await Promise.resolve();
    expect(began).toEqual(Array.from({ length: HASH_AT_ONCE }, (_, k) => k));
    await expect(line.run(job(99))).rejects.toBeInstanceOf(Busy);
    // (each that ends lets the next in, in order; never more than so many at once)
    for (let k = 0; k < all.length; k++) {
      expect(began.length).toBe(Math.min(all.length, k + HASH_AT_ONCE));
      ends[k]();
      expect(await all[k]).toBe(k);
      await new Promise((r) => setImmediate(r));
    }
    expect(began).toEqual(all.map((_, k) => k));
    // (empty again: it takes a full load anew, and a job that fails frees its place too)
    await expect(line.run(() => Promise.reject(new Error('no')))).rejects.toThrow('no');
    const more = Array.from({ length: HASH_AT_ONCE }, (_, k) => line.run(job(200 + k)));
    await Promise.resolve();
    expect(began.slice(-HASH_AT_ONCE)).toEqual([200, 201].slice(0, HASH_AT_ONCE));
    ends.slice(-HASH_AT_ONCE).forEach((e) => e());
    await Promise.all(more);
  });

  it('a file made before emails takes them in: its accounts kept, Discord ones confirmed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bugs-db-'));
    const path = join(dir, 'old.db');
    const old = new DatabaseSync(path);
    old.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, pass TEXT, discord TEXT UNIQUE, created INTEGER NOT NULL);');
    old.exec("INSERT INTO users (name, pass, discord, created) VALUES ('Ana', 'x', NULL, 1), ('Rui', NULL, '42', 2);");
    old.close();
    const s = new SqliteStore(path);
    expect(s.userByName('ana')).toMatchObject({ name: 'Ana', email: null, confirmed: false });
    expect(s.userByDiscord('42')).toMatchObject({ name: 'Rui', confirmed: true });
    expect(s.createUser('Eva', 'eva@example.pt', 'h', null, 3)?.confirmed).toBe(false);
    s.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('Resend gets the email as its API wants it', async () => {
    const got: { url: string; init: RequestInit }[] = [];
    const m = new ResendMailer('re_key', 'Bugs <no-reply@example.org>', (async (url: string | URL | Request, init?: RequestInit) => {
      got.push({ url: String(url), init: init ?? {} });
      return new Response('{"id":"1"}', { status: 200 });
    }) as typeof fetch);
    expect(await m.send({ to: 'ana@example.pt', subject: 'Hi', text: 't', html: '<p>h</p>' })).toBe(true);
    expect(got[0].url).toBe('https://api.resend.com/emails');
    expect((got[0].init.headers as Record<string, string>).authorization).toBe('Bearer re_key');
    expect(JSON.parse(String(got[0].init.body))).toEqual({ from: 'Bugs <no-reply@example.org>', to: ['ana@example.pt'], subject: 'Hi', text: 't', html: '<p>h</p>' });
  });
});

describe('the accounts API', () => {
  it('signs up (with an email, a link to confirm it sent), signs in, confirms, keeps a profile, signs out', async () => {
    const { call, mail } = await api();
    const up = await call('POST', '/api/signup', { name: 'Ricardo', email: 'Ricardo@Example.pt', password: 'a good password', back: BACK });
    expect([up.status, up.body]).toEqual([200, { ok: true }]);
    expect(mail.sent.map((m) => m.to)).toEqual(['ricardo@example.pt']);
    expect(mail.sent[0].text).toContain('http://localhost:5173/?x=1#confirm=');
    // (the name taken: said, names are anyone's to see)
    expect((await call('POST', '/api/signup', { name: 'ricardo', email: 'other@example.pt', password: 'another one!', back: BACK })).status).toBe(409);
    const login = await call('POST', '/api/login', { name: 'RICARDO', password: 'a good password' });
    expect(login.status).toBe(200);
    expect(login.body.user).toMatchObject({ name: 'Ricardo', email: 'ricardo@example.pt', confirmed: false, discord: false });
    const token = login.body.token as string;
    expect((await call('POST', '/api/confirm', { token: 'forged' })).status).toBe(400);
    expect((await call('POST', '/api/confirm', { token: linkIn(mail, 'confirm') })).status).toBe(200);
    expect(((await call('GET', '/api/me', undefined, token)).body.user as { confirmed: boolean }).confirmed).toBe(true);
    // (a link works once)
    expect((await call('POST', '/api/confirm', { token: linkIn(mail, 'confirm') })).status).toBe(400);
    const set = await call('PUT', '/api/profile', { teams: { spider: ['Aranhiço', 'Teia'] } }, token);
    expect(set.body).toEqual({ profile: { teams: { spider: ['Aranhiço', 'Teia'] } } });
    expect((await call('PUT', '/api/profile', { teams: { spider: ['<b>'] } }, token)).status).toBe(400);
    expect((await call('POST', '/api/logout', undefined, token)).status).toBe(200);
    expect((await call('GET', '/api/me', undefined, token)).status).toBe(401);
  });

  it('a confirming link is good for a day; sent again on asking, at most once a minute', async () => {
    const { call, mail, time } = await api();
    const token = await signUp(call, 'Ana', 'ana@example.pt', '12345678');
    const first = linkIn(mail, 'confirm');
    time.now += CONFIRM_MS + 1;
    expect((await call('POST', '/api/confirm', { token: first })).status).toBe(400);
    expect((await call('POST', '/api/confirm/again', { back: BACK }, token)).status).toBe(200);
    expect((await call('POST', '/api/confirm/again', { back: BACK }, token)).status).toBe(429);
    expect((await call('POST', '/api/confirm', { token: linkIn(mail, 'confirm') })).status).toBe(200);
    time.now += 61_000;
    expect((await call('POST', '/api/confirm/again', { back: BACK }, token)).status).toBe(400);
  });

  it('a forgotten password: a link by email, the same answer whether or not there is such an account; the new one ends every session', async () => {
    const { call, mail, time } = await api();
    const old = await signUp(call, 'Ana', 'ana@example.pt', 'old password');
    const before = mail.sent.length;
    const none = await call('POST', '/api/forgot', { email: 'nobody@example.pt', back: BACK });
    const some = await call('POST', '/api/forgot', { email: 'ANA@example.pt', back: BACK });
    expect([none.status, none.body, some.status, some.body]).toEqual([200, { ok: true }, 200, { ok: true }]);
    expect(mail.sent.length).toBe(before + 1);
    const link = linkIn(mail, 'reset');
    expect((await call('POST', '/api/reset', { token: link, password: 'short' })).status).toBe(400);
    const r = await call('POST', '/api/reset', { token: link, password: 'a new password' });
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ name: 'Ana', confirmed: true });
    expect((await call('GET', '/api/me', undefined, old)).status).toBe(401);
    expect((await call('POST', '/api/login', { name: 'Ana', password: 'old password' })).status).toBe(401);
    expect((await call('POST', '/api/login', { name: 'Ana', password: 'a new password' })).status).toBe(200);
    // (an hour, once)
    expect((await call('POST', '/api/reset', { token: link, password: 'again and again' })).status).toBe(400);
    await call('POST', '/api/forgot', { email: 'ana@example.pt', back: BACK });
    time.now += RESET_MS + 1;
    expect((await call('POST', '/api/reset', { token: linkIn(mail, 'reset'), password: 'too late now' })).status).toBe(400);
  });

  it('an email that has an account: signing up answers as for a new one, makes none, and tells the email; it counts the same', async () => {
    const { call, mail, store } = await api();
    const first = await call('POST', '/api/signup', { name: 'Ana', email: 'ana@example.pt', password: '12345678', back: BACK });
    const taken = await call('POST', '/api/signup', { name: 'Other', email: 'ANA@example.pt', password: 'another one!', back: BACK });
    expect([taken.status, taken.body]).toEqual([first.status, first.body]);
    expect(taken.body).toEqual({ ok: true });
    // (no account, no session, no link: a mail to the email's owner that only says so)
    expect(store.userByName('Other')).toBeNull();
    expect((await call('POST', '/api/login', { name: 'Other', password: 'another one!' })).status).toBe(401);
    expect(mail.sent.map((m) => m.to)).toEqual(['ana@example.pt', 'ana@example.pt']);
    expect(mail.sent[1].subject).toBe('Someone tried to make an account with your email');
    expect(mail.sent[1].text).toContain('sign in');
    expect(mail.sent[1].text).not.toMatch(/#(confirm|reset)=/);
    expect(mail.sent[1].text).not.toContain('Other');
    // (it counts as a new account of the day from that address, so the day's limit says nothing either)
    for (let k = 2; k < UNCONFIRMED_A_DAY; k++) expect((await call('POST', '/api/signup', { name: `Try${k}`, email: 'ana@example.pt', password: '12345678', back: BACK })).status).toBe(200);
    expect((await call('POST', '/api/signup', { name: 'OneMore', email: 'ana@example.pt', password: '12345678', back: BACK })).status).toBe(429);
    expect((await call('POST', '/api/signup', { name: 'OneMore', email: 'new@example.pt', password: '12345678', back: BACK })).status).toBe(429);
  });

  it('no answer waits for its mail: signing up and a forgotten password take the same time with or without an account', async () => {
    const { call, mail } = await api();
    // (a mailer that never answers: an answer that waited for it would never come)
    let asked = 0;
    mail.send = (m) => (asked++, mail.sent.push(m), new Promise<boolean>(() => {}));
    expect((await call('POST', '/api/signup', { name: 'Ana', email: 'ana@example.pt', password: '12345678', back: BACK })).body).toEqual({ ok: true });
    expect((await call('POST', '/api/signup', { name: 'Other', email: 'ana@example.pt', password: '12345678', back: BACK })).body).toEqual({ ok: true });
    expect((await call('POST', '/api/forgot', { email: 'ana@example.pt', back: BACK })).body).toEqual({ ok: true });
    expect((await call('POST', '/api/forgot', { email: 'nobody@example.pt', back: BACK })).body).toEqual({ ok: true });
    expect(asked).toBe(3);
    // (a mailer that fails takes nothing down)
    mail.send = () => Promise.reject(new Error('down'));
    expect((await call('POST', '/api/forgot', { email: 'ana@example.pt', back: BACK })).body).toEqual({ ok: true });
  });

  it('signing in while the line is full is refused as busy, and the others are answered', async () => {
    const { call } = await api({ line: new Line(1, 1) });
    await signUp(call, 'Ana', 'ana@example.pt', '12345678');
    const got = await Promise.all(Array.from({ length: 5 }, () => call('POST', '/api/login', { name: 'Ana', password: '12345678' })));
    const by = (s: number): number => got.filter((g) => g.status === s).length;
    expect(by(200) + by(429)).toBe(5);
    expect(by(200)).toBeGreaterThanOrEqual(2);
    expect(by(429)).toBeGreaterThanOrEqual(1);
    expect(got.find((g) => g.status === 429)?.body.error).toContain('busy');
    // (and it is open again once they are done)
    expect((await call('POST', '/api/login', { name: 'Ana', password: '12345678' })).status).toBe(200);
  });

  it('many wrong passwords for one name: further tries for it wait, with the same sentence; another name does not; time and a right one clear it', async () => {
    const waits: number[] = [];
    const { call, time } = await api({ wait: (ms) => (waits.push(ms), Promise.resolve()) });
    await signUp(call, 'Ana', 'ana@example.pt', '12345678');
    const wrong = async (name: string): Promise<unknown> => {
      time.now += 6000; // (under the address's tries a minute)
      const r = await call('POST', '/api/login', { name, password: 'not this one' });
      expect(r.status).toBe(401);
      return r.body;
    };
    const said = await wrong('Nobody');
    for (let k = 0; k < NAME_TRIES; k++) expect(await wrong('ANA')).toEqual(said);
    expect(waits).toEqual([]);
    expect(await wrong('ana')).toEqual(said);
    expect(waits).toEqual([NAME_SLOW_MS]);
    // (a name with no account is counted the same: the wait says nothing of who has one)
    for (let k = 0; k < NAME_TRIES; k++) await wrong('Ghost');
    expect(waits.length).toBe(1);
    expect(await wrong('ghost')).toEqual(said);
    expect(waits.length).toBe(2);
    // (the right password waits too, then clears the count)
    time.now += 6000;
    expect((await call('POST', '/api/login', { name: 'Ana', password: '12345678' })).status).toBe(200);
    expect(waits.length).toBe(3);
    await wrong('Ana');
    expect(waits.length).toBe(3);
    // (and the count is forgotten after its time)
    time.now += NAME_TRIES_MS;
    await wrong('Ghost');
    expect(waits.length).toBe(3);
  });

  it('links and Discord send players back only to the game: this computer, or the addresses it is given', async () => {
    const local = await api();
    expect((await local.call('POST', '/api/signup', { name: 'Ana', email: 'a@example.pt', password: '12345678', back: 'https://evil.example/' })).status).toBe(400);
    expect((await local.call('GET', `/api/auth/discord?back=${encodeURIComponent('https://evil.example/')}`)).status).toBe(400);
    server?.close();
    const hosted = await api({ origins: ['https://bugs.example.org'] });
    expect((await hosted.call('POST', '/api/signup', { name: 'Ana', email: 'a@example.pt', password: '12345678', back: BACK })).status).toBe(400);
    expect((await hosted.call('POST', '/api/signup', { name: 'Ana', email: 'a@example.pt', password: '12345678', back: 'https://bugs.example.org/play' })).status).toBe(200);
  });

  it('a session ends after its time; a few new accounts a day from one address; too many tries a minute refused', async () => {
    const { call, time } = await api();
    const token = await signUp(call, 'Ana', 'ana@example.pt', '12345678');
    for (let k = 1; k < UNCONFIRMED_A_DAY; k++) expect((await call('POST', '/api/signup', { name: `Ana${k}`, email: `ana${k}@example.pt`, password: '12345678', back: BACK })).status).toBe(200);
    expect((await call('POST', '/api/signup', { name: 'AnaMore', email: 'more@example.pt', password: '12345678', back: BACK })).body.error).toContain('enough new accounts');
    time.now += SESSION_MS + 1;
    expect((await call('GET', '/api/me', undefined, token)).status).toBe(401);
    let last = 0;
    for (let k = 0; k < 14; k++) last = (await call('POST', '/api/login', { name: `Nobody${k}`, password: '12345678' })).status;
    expect(last).toBe(429);
  });

  it('Discord: to its page with a state of ours; back with a session, its account made once, by its Discord name, confirmed', async () => {
    const fake = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/oauth2/token')) return new Response(JSON.stringify({ access_token: 'at' }), { status: 200 });
      if (u.endsWith('/users/@me')) return new Response(JSON.stringify({ id: '42', username: 'ricardo.pt' }), { status: 200 });
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const { call } = await api({ discordFetch: fake });
    expect((await call('GET', '/api/info')).body).toMatchObject({ discord: true });
    const go = await call('GET', `/api/auth/discord?back=${encodeURIComponent(BACK)}`);
    expect(go.status).toBe(302);
    const to = new URL(go.location ?? '');
    expect(to.host).toBe('discord.com');
    expect(to.searchParams.get('scope')).toBe('identify');
    const state = to.searchParams.get('state') ?? '';
    expect((await call('GET', '/api/auth/discord/callback?code=c&state=forged')).status).toBe(400);
    const back = await call('GET', `/api/auth/discord/callback?code=c&state=${state}`);
    expect(back.status).toBe(302);
    const home = new URL(back.location ?? '');
    expect(home.searchParams.get('x')).toBe('1');
    const token = home.hash.replace('#session=', '');
    const me = await call('GET', '/api/me', undefined, token);
    expect(me.body.user).toMatchObject({ name: 'ricardopt', discord: true, confirmed: true });
    const again = await call('GET', `/api/auth/discord?back=${encodeURIComponent(BACK)}`);
    const s2 = new URL(again.location ?? '').searchParams.get('state') ?? '';
    const back2 = await call('GET', `/api/auth/discord/callback?code=c&state=${s2}`);
    const t2 = new URL(back2.location ?? '').hash.replace('#session=', '');
    expect(((await call('GET', '/api/me', undefined, t2)).body.user as { id: number }).id).toBe((me.body.user as { id: number }).id);
  });
});
