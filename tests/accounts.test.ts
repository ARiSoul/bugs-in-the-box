import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { nameWhy, passwordWhy, readTeams } from '../src/net/accounts';
import { Api, hashPassword, passwordIs, SESSION_MS } from '../server/api';
import { SqliteStore } from '../server/store';

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

/** The API on a port of its own, its store in memory, its clock and Discord its own. */
async function api(opts: { discordFetch?: typeof fetch } = {}): Promise<{ call: (method: string, path: string, body?: unknown, token?: string) => Promise<{ status: number; body: Record<string, unknown>; location: string | null }>; store: SqliteStore; time: { now: number } }> {
  const store = new SqliteStore(':memory:');
  const time = { now: 1_000_000 };
  const a = new Api(store, { id: 'app', secret: 'shh', callback: 'http://localhost/api/auth/discord/callback' }, () => time.now, opts.discordFetch ?? fetch);
  server = createServer((req, res) => {
    if (!a.handles(req, res)) res.end('not the api');
  });
  await new Promise<void>((r) => server?.listen(0, r));
  const port = (server.address() as AddressInfo).port;
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, redirect: 'manual', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {}, location: r.headers.get('location') };
  };
  return { call, store, time };
}

describe('account rules', () => {
  it('names, passwords, and the names given to bugs', () => {
    expect(nameWhy('Ricardo')).toBeNull();
    expect(nameWhy('ab')).not.toBeNull();
    expect(nameWhy(' Ana')).not.toBeNull();
    expect(nameWhy('a@b')).not.toBeNull();
    expect(passwordWhy('short')).not.toBeNull();
    expect(passwordWhy('long enough')).toBeNull();
    expect(readTeams({ ant: ['Zé', 'Formiga-mor', ''] }, ['ant'])).toEqual({ ant: ['Zé', 'Formiga-mor', ''] });
    expect(readTeams({ ant: ['<script>'] }, ['ant'])).toBeNull();
    expect(readTeams({ dragon: ['X'] }, ['ant'])).toBeNull();
    expect(readTeams({ ant: Array(7).fill('A') }, ['ant'])).toBeNull();
  });

  it('a password is kept hashed, salted: it is checked, never stored', () => {
    const h = hashPassword('correct horse');
    expect(h).not.toContain('correct horse');
    expect(hashPassword('correct horse')).not.toBe(h);
    expect(passwordIs('correct horse', h)).toBe(true);
    expect(passwordIs('wrong horse', h)).toBe(false);
    expect(passwordIs('x', null)).toBe(false);
  });
});

describe('the accounts API', () => {
  it('signs up, signs in, says who it is, keeps a profile, signs out', async () => {
    const { call } = await api();
    const up = await call('POST', '/api/signup', { name: 'Ricardo', password: 'a good password' });
    expect(up.status).toBe(200);
    expect(up.body.user).toMatchObject({ name: 'Ricardo', discord: false });
    expect((await call('POST', '/api/signup', { name: 'ricardo', password: 'another one!' })).status).toBe(409);
    expect((await call('POST', '/api/login', { name: 'RICARDO', password: 'not it' })).status).toBe(401);
    const login = await call('POST', '/api/login', { name: 'RICARDO', password: 'a good password' });
    expect(login.status).toBe(200);
    const token = login.body.token as string;
    const me = await call('GET', '/api/me', undefined, token);
    expect(me.body).toMatchObject({ user: { name: 'Ricardo' }, profile: { teams: {} } });
    const set = await call('PUT', '/api/profile', { teams: { spider: ['Aranhiço', 'Teia'] } }, token);
    expect(set.body).toEqual({ profile: { teams: { spider: ['Aranhiço', 'Teia'] } } });
    expect((await call('PUT', '/api/profile', { teams: { spider: ['<b>'] } }, token)).status).toBe(400);
    expect((await call('GET', '/api/me', undefined, token)).body.profile).toEqual({ teams: { spider: ['Aranhiço', 'Teia'] } });
    expect((await call('POST', '/api/logout', undefined, token)).status).toBe(200);
    expect((await call('GET', '/api/me', undefined, token)).status).toBe(401);
  });

  it('a session ends after its time; bad names and passwords are said why', async () => {
    const { call, time } = await api();
    const up = await call('POST', '/api/signup', { name: 'Ana', password: '12345678' });
    const token = up.body.token as string;
    expect((await call('GET', '/api/me', undefined, token)).status).toBe(200);
    time.now += SESSION_MS + 1;
    expect((await call('GET', '/api/me', undefined, token)).status).toBe(401);
    expect((await call('POST', '/api/signup', { name: 'x', password: '12345678' })).body.error).toContain('3 to 20');
    expect((await call('POST', '/api/signup', { name: 'Rui', password: '123' })).body.error).toContain('at least 8');
  });

  it('too many tries from one place in a minute are refused', async () => {
    const { call, time } = await api();
    let last = 0;
    for (let k = 0; k < 14; k++) last = (await call('POST', '/api/login', { name: 'Nobody', password: '12345678' })).status;
    expect(last).toBe(429);
    time.now += 61_000;
    expect((await call('POST', '/api/login', { name: 'Nobody', password: '12345678' })).status).toBe(401);
  });

  it('Discord: to its page with a state of ours; back with a session, its account made once, by its Discord name', async () => {
    const fake = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/oauth2/token')) return new Response(JSON.stringify({ access_token: 'at' }), { status: 200 });
      if (u.endsWith('/users/@me')) return new Response(JSON.stringify({ id: '42', username: 'ricardo.pt' }), { status: 200 });
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const { call } = await api({ discordFetch: fake });
    expect((await call('GET', '/api/info')).body).toEqual({ discord: true });
    const go = await call('GET', `/api/auth/discord?back=${encodeURIComponent('http://localhost:5173/?x=1')}`);
    expect(go.status).toBe(302);
    const to = new URL(go.location ?? '');
    expect(to.host).toBe('discord.com');
    expect(to.searchParams.get('scope')).toBe('identify');
    const state = to.searchParams.get('state') ?? '';
    // (a state we did not give: no)
    expect((await call('GET', '/api/auth/discord/callback?code=c&state=forged')).status).toBe(400);
    const back = await call('GET', `/api/auth/discord/callback?code=c&state=${state}`);
    expect(back.status).toBe(302);
    const home = new URL(back.location ?? '');
    expect(home.searchParams.get('x')).toBe('1');
    const token = home.hash.replace('#session=', '');
    const me = await call('GET', '/api/me', undefined, token);
    expect(me.body.user).toMatchObject({ name: 'ricardopt', discord: true });
    // (the same Discord account again: the same account, not a new one)
    const again = await call('GET', `/api/auth/discord?back=${encodeURIComponent('http://localhost:5173/')}`);
    const s2 = new URL(again.location ?? '').searchParams.get('state') ?? '';
    const back2 = await call('GET', `/api/auth/discord/callback?code=c&state=${s2}`);
    const t2 = new URL(back2.location ?? '').hash.replace('#session=', '');
    expect(((await call('GET', '/api/me', undefined, t2)).body.user as { id: number }).id).toBe((me.body.user as { id: number }).id);
  });
});
