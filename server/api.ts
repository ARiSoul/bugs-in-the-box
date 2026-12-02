import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { SPECIES } from '../src/game/species';
import { nameWhy, passwordWhy, readTeams } from '../src/net/accounts';
import type { Store, User } from './store';

/** A session lasts this long (ms). */
export const SESSION_MS = 30 * 24 * 3600 * 1000;
/** A body bigger than this is not read. */
const BODY_MOST = 16 * 1024;
/** Tries at signing in or up, a minute, from one address. */
const TRIES = 12;

/** A password kept as `scrypt$salt$hash` (hex): never the password itself. */
export function hashPassword(pass: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${scryptSync(pass, salt, 32).toString('hex')}`;
}

export function passwordIs(pass: string, kept: string | null): boolean {
  if (!kept) return false;
  const [kind, salt, hash] = kept.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'hex');
  const got = scryptSync(pass, Buffer.from(salt, 'hex'), want.length);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Discord, if the server is set up for it (its application's id and secret, and where it sends players back). */
export interface DiscordApp {
  readonly id: string;
  readonly secret: string;
  /** This server's callback, as registered with Discord: `https://…/api/auth/discord/callback`. */
  readonly callback: string;
}

/**
 * The accounts' API, over plain HTTP (JSON; the session's token in `Authorization: Bearer`):
 * - `POST /api/signup` `{ name, password }`, `POST /api/login` the same: `{ token, user }`;
 * - `POST /api/logout`; `GET /api/me`: `{ user, profile }`; `PUT /api/profile` `{ teams }`: `{ profile }`;
 * - `GET /api/auth/discord?back=<the game's address>`: to Discord, and back to the game with `#session=<token>`;
 *   `GET /api/info`: `{ discord }`, whether this server signs in with Discord.
 * Any origin may call it (the game may be served from elsewhere): no cookies, only the token.
 */
export class Api {
  private readonly tries = new Map<string, { n: number; since: number }>();
  /** Discord sign-ins on their way: the state sent, where to go back to, till when (ms). */
  private readonly states = new Map<string, { back: string; until: number }>();

  constructor(
    private readonly store: Store,
    private readonly discord: DiscordApp | null = null,
    private readonly clock: () => number = () => Date.now(),
    /** What fetches from Discord (a test gives its own). */
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  /** Whether this request is the API's: then it answers it. */
  handles(req: IncomingMessage, res: ServerResponse): boolean {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!url.pathname.startsWith('/api/')) return false;
    void this.answer(req, res, url).catch(() => send(res, 500, { error: 'something went wrong' }));
    return true;
  }

  private async answer(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (req.method === 'OPTIONS') return send(res, 204, null);
    const route = `${req.method} ${url.pathname}`;
    const who = req.socket.remoteAddress ?? '';
    if (route === 'POST /api/signup' || route === 'POST /api/login') {
      if (!this.mayTry(who)) return send(res, 429, { error: 'too many tries: wait a minute' });
      const body = await readBody(req);
      const name = typeof body?.name === 'string' ? body.name : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      if (route === 'POST /api/signup') {
        const why = nameWhy(name) ?? passwordWhy(password);
        if (why) return send(res, 400, { error: why });
        const u = this.store.createUser(name, hashPassword(password), null, this.clock());
        if (!u) return send(res, 409, { error: 'that name is taken' });
        return send(res, 200, this.signedIn(u));
      }
      const u = this.store.userByName(name);
      if (!u || !passwordIs(password, u.pass)) return send(res, 401, { error: 'no such name, or not its password' });
      const { pass: _, ...plain } = u;
      return send(res, 200, this.signedIn(plain));
    }
    if (route === 'GET /api/info') return send(res, 200, { discord: this.discord !== null });
    if (route === 'GET /api/auth/discord') return this.toDiscord(res, url);
    if (route === 'GET /api/auth/discord/callback') return this.fromDiscord(res, url);
    // (the rest is a signed-in player's)
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const id = token ? this.store.session(token, this.clock()) : null;
    const user = id === null ? null : this.store.userById(id);
    if (!user) return send(res, 401, { error: 'not signed in' });
    if (route === 'POST /api/logout') {
      this.store.endSession(token);
      return send(res, 200, { ok: true });
    }
    if (route === 'GET /api/me') return send(res, 200, { user: plainUser(user), profile: this.store.profile(user.id) });
    if (route === 'PUT /api/profile') {
      const body = await readBody(req);
      const teams = readTeams(body?.teams, SPECIES.map((s) => s.id));
      if (!teams) return send(res, 400, { error: 'names: up to 16 letters or digits each, six a creature' });
      this.store.setProfile(user.id, { teams });
      return send(res, 200, { profile: this.store.profile(user.id) });
    }
    return send(res, 404, { error: 'no such call' });
  }

  private signedIn(u: User): { token: string; user: ReturnType<typeof plainUser> } {
    return { token: this.store.newSession(u.id, this.clock() + SESSION_MS), user: plainUser(u) };
  }

  /** At most `TRIES` sign-ins or sign-ups a minute from one address. */
  private mayTry(who: string): boolean {
    const now = this.clock();
    const t = this.tries.get(who);
    if (!t || now - t.since > 60_000) {
      this.tries.set(who, { n: 1, since: now });
      return true;
    }
    return ++t.n <= TRIES;
  }

  private toDiscord(res: ServerResponse, url: URL): void {
    const d = this.discord;
    const back = url.searchParams.get('back') ?? '';
    if (!d) return send(res, 404, { error: 'Discord is not set up on this server' });
    if (!/^https?:\/\//.test(back)) return send(res, 400, { error: 'where to go back to?' });
    const state = randomBytes(16).toString('base64url');
    this.states.set(state, { back, until: this.clock() + 10 * 60_000 });
    const to = new URL('https://discord.com/oauth2/authorize');
    to.searchParams.set('client_id', d.id);
    to.searchParams.set('response_type', 'code');
    to.searchParams.set('redirect_uri', d.callback);
    to.searchParams.set('scope', 'identify');
    to.searchParams.set('state', state);
    res.writeHead(302, { location: to.toString() });
    res.end();
  }

  private async fromDiscord(res: ServerResponse, url: URL): Promise<void> {
    const d = this.discord;
    const state = url.searchParams.get('state') ?? '';
    const code = url.searchParams.get('code') ?? '';
    const s = this.states.get(state);
    this.states.delete(state);
    if (!d || !s || s.until < this.clock() || !code) return send(res, 400, { error: 'that sign-in is not one this server began, or it is too old' });
    // (the code for a token; the token for who it is)
    const tok = await this.fetcher('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: d.id, client_secret: d.secret, grant_type: 'authorization_code', code, redirect_uri: d.callback }).toString(),
    });
    const t = (await tok.json()) as { access_token?: string };
    if (!tok.ok || !t.access_token) return send(res, 502, { error: 'Discord did not sign you in' });
    const me = await this.fetcher('https://discord.com/api/users/@me', { headers: { authorization: `Bearer ${t.access_token}` } });
    const du = (await me.json()) as { id?: string; username?: string };
    if (!me.ok || !du.id) return send(res, 502, { error: 'Discord did not say who you are' });
    let user = this.store.userByDiscord(du.id);
    if (!user) {
      // (a new account, named after its Discord name, made free if taken)
      const base = (du.username ?? 'player').replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 16).padEnd(3, '0');
      for (let k = 0; k < 50 && !user; k++) user = this.store.createUser(k === 0 ? base : `${base.slice(0, 16)}${k + 1}`, null, du.id, this.clock());
      if (!user) return send(res, 500, { error: 'no name left for this account' });
    }
    const { token } = this.signedIn(user);
    const back = new URL(s.back);
    back.hash = `session=${token}`;
    res.writeHead(302, { location: back.toString() });
    res.end();
  }
}

const plainUser = (u: User): { id: number; name: string; discord: boolean } => ({ id: u.id, name: u.name, discord: u.discord !== null });

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
  });
  res.end(body === null ? '' : JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > BODY_MOST) return null;
    parts.push(c as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
