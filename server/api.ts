import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { SPECIES } from '../src/game/species';
import { emailWhy, nameWhy, passwordWhy, readTeams } from '../src/net/accounts';
import { levelOf } from '../src/game/progress';
import type { RoomListed } from '../src/net/protocol';
import type { RoomRow } from '../src/net/protocol2';
import { Config } from './config';
import { Goals, playerLevel } from './goals';
import { computerXp } from './results';
import { LogMailer, mailOf, type Mail, type Mailer } from './mail';
import { Social, type Reply } from './social';
import type { MatchRecordRow, Store, User } from './store';

/** A session lasts this long (ms); a link to confirm an email, and one to set a new password. */
export const SESSION_MS = 30 * 24 * 3600 * 1000;
export const CONFIRM_MS = 24 * 3600 * 1000;
export const RESET_MS = 3600 * 1000;
/** A body bigger than this is not read. */
const BODY_MOST = 16 * 1024;
/** Tries at signing in or up (or asking for a new password), a minute, from one address. */
const TRIES = 12;
/** Accounts not confirmed yet, made a day from one address, at most; a link sent again at most this often (ms). */
export const UNCONFIRMED_A_DAY = 3;
const AGAIN_MS = 60_000;

/** Passwords hashed at once, at most; more wait in a line this long, and beyond it are refused. */
export const HASH_AT_ONCE = 2;
export const HASH_WAITING = 20;
/** Wrong passwords for one name, within this long (ms), before further tries for it are slowed, each by this (ms). */
export const NAME_TRIES = 10;
export const NAME_TRIES_MS = 15 * 60_000;
export const NAME_SLOW_MS = 3000;

/** scrypt on Node's thread pool, never on the event loop: the rooms' clocks go on while a password is hashed. */
const scryptOf = (pass: string, salt: Buffer, length: number): Promise<Buffer> =>
  new Promise((done, fail) => scrypt(pass, salt, length, (e, key) => (e ? fail(e) : done(key))));

/** A password kept as `scrypt$salt$hash` (hex): never the password itself. */
export async function hashPassword(pass: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${(await scryptOf(pass, salt, 32)).toString('hex')}`;
}

export async function passwordIs(pass: string, kept: string | null): Promise<boolean> {
  if (!kept) return false;
  const [kind, salt, hash] = kept.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'hex');
  const got = await scryptOf(pass, Buffer.from(salt, 'hex'), want.length);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Thrown by a `Line` that is full. */
export class Busy extends Error {}

/**
 * A line for costly work (the passwords' hashing): `atOnce` jobs run at a time, `waiting` more wait their turn in
 * order, and one more is refused (`Busy`): what the server spends on it is bounded whatever is asked of it.
 */
export class Line {
  private running = 0;
  private readonly queue: (() => void)[] = [];

  constructor(
    private readonly atOnce = HASH_AT_ONCE,
    private readonly waiting = HASH_WAITING,
  ) {}

  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.running < this.atOnce) this.running++;
    else if (this.queue.length >= this.waiting) throw new Busy();
    // (its turn is handed to it by the job that ends: the count of those running stays as it is)
    else await new Promise<void>((turn) => this.queue.push(turn));
    try {
      return await job();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.running--;
    }
  }
}

/** Discord, if the server is set up for it (its application's id and secret, and where it sends players back). */
export interface DiscordApp {
  readonly id: string;
  readonly secret: string;
  /** This server's callback, as registered with Discord: `https://…/api/auth/discord/callback`. */
  readonly callback: string;
}

export interface ApiOptions {
  readonly discord?: DiscordApp | null;
  /** What sends the emails (none: the server's log). */
  readonly mailer?: Mailer;
  /**
   * The game's own addresses (origins) that links and Discord may send a player back to; none: only this computer's
   * (localhost), for development. Anything else is refused: no link of ours sends anyone elsewhere.
   */
  readonly origins?: readonly string[];
  readonly clock?: () => number;
  /** The line the passwords' hashing waits in (a test gives a shorter one). */
  readonly line?: Line;
  /** What waits (ms) before a slowed sign-in is looked at (a test gives its own). */
  readonly wait?: (ms: number) => Promise<void>;
  /** What fetches from Discord (a test gives its own). */
  readonly fetcher?: typeof fetch;
  /** The key the emails of friend requests are hashed with (none: one the store makes and keeps). */
  readonly emailSecret?: string;
}

/**
 * The accounts' API, over plain HTTP (JSON; the session's token in `Authorization: Bearer`):
 * - `POST /api/signup` `{ name, email, password, back }`: the account, and a link to confirm its email sent to it;
 *   `{ ok: true }` and no session, the same whether or not that email had an account (which then gets a mail saying
 *   so instead): the game signs in next, with the name and the password;
 *   `POST /api/login` `{ name, password }`: `{ token, user }`;
 * - `POST /api/confirm` `{ token }` (the link's); `POST /api/confirm/again` `{ back }`: the link sent again;
 * - `POST /api/forgot` `{ email, back }`: a link to set a new password (an answer the same whether or not there is such an
 *   account); `POST /api/reset` `{ token, password }`: the new password, every other session ended;
 * - `POST /api/logout`; `GET /api/me`: `{ user, profile }`; `PUT /api/profile` `{ teams }`: `{ profile }`;
 * - `GET /api/goals`: the player's goals page (with what they own, their boons, their level); `POST /api/goals/reroll`
 *   `{ slot }`: a daily goal swapped; `PUT /api/look` `{ title, colour, badges }`: what they show by their name;
 * - friends (docs/ONLINE_PLAN.md, §7; `server/social.ts`): `GET /api/friends`: the account's own friends, requests in
 *   and out, blocks and choices; `POST /api/friends/request` `{ to }` (a name, or an email: then one sentence whatever
 *   the email is); `POST /api/friends/answer` `{ id, how: accept | decline | block }`; `POST /api/blocks/add`,
 *   `/api/blocks/remove` `{ name }`, `/api/blocks/import` `{ names }`; `POST /api/reports` `{ name, reason, room,
 *   match }`; `PUT /api/prefs` `{ offline, invites }`;
 * - `GET`, `PUT /api/admin/config` `{ id, value }` (an admin's: the server's settings, `value` null for as shipped);
 * - anyone's: `GET /api/rankings?scope=all|<species>&offset&limit` (and where one signed in stands),
 *   `GET /api/players/<name>` (ratings, places, levels, last matches), `GET /api/matches/<id>`;
 * - `GET /api/auth/discord?back=<the game's address>`: to Discord, and back to the game with `#session=<token>`;
 *   `GET /api/info`: `{ discord }`, whether this server signs in with Discord.
 * The emails' links go to the game (`back#confirm=…`, `back#reset=…`), which sends their token here: a link opened by a
 * mail scanner does nothing. Any origin may call it: no cookies, only the token.
 */
export class Api {
  private readonly tries = new Map<string, { n: number; since: number }>();
  /** Accounts not yet confirmed made from each address today: how many, since when. */
  private readonly made = new Map<string, { n: number; since: number }>();
  /** When each account last had its link sent again. */
  private readonly again = new Map<number, number>();
  /** Discord sign-ins on their way: the state sent, where to go back to, till when (ms). */
  private readonly states = new Map<string, { back: string; until: number }>();
  /** Wrong passwords for each name (in lower case, whether or not there is such an account): how many, since when. */
  private readonly wrong = new Map<string, { n: number; since: number }>();
  private readonly line: Line;
  private readonly wait: (ms: number) => Promise<void>;
  private readonly discord: DiscordApp | null;
  private readonly mailer: Mailer;
  private readonly origins: readonly string[];
  private readonly clock: () => number;
  private readonly fetcher: typeof fetch;
  /** The server's settings (the rankings' numbers), changed by an admin. */
  readonly config: Config;
  /** The rooms that wait for players, as the lobby lists them (set by the server; none: no list). */
  rooms: () => readonly RoomListed[] = () => [];
  /** The public rooms that wait in their lobby (protocol 2), as the room browser's rows (set by the server; none: no list). */
  rows: () => readonly RoomRow[] = () => [];
  /** A player's goals (daily, weekly, quests, achievements). */
  readonly goals: Goals;
  /** Friends, requests, blocks and reports. */
  readonly social: Social;

  constructor(
    private readonly store: Store,
    o: ApiOptions = {},
  ) {
    this.discord = o.discord ?? null;
    this.mailer = o.mailer ?? new LogMailer();
    this.origins = o.origins ?? [];
    this.clock = o.clock ?? (() => Date.now());
    this.fetcher = o.fetcher ?? fetch;
    this.line = o.line ?? new Line();
    this.wait = o.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.config = new Config(store);
    this.goals = new Goals(store, this.config);
    this.social = new Social(store, this.clock, o.emailSecret);
  }

  /** Whether this request is the API's: then it answers it. */
  handles(req: IncomingMessage, res: ServerResponse): boolean {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!url.pathname.startsWith('/api/')) return false;
    void this.answer(req, res, url).catch((e) => (e instanceof Busy ? send(res, 429, { error: 'the server is busy: try in a moment' }) : send(res, 500, { error: 'something went wrong' })));
    return true;
  }

  /** Whether a player may be sent back to `back`: one of the game's own addresses (or, with none given, this computer). */
  backOk(back: string): boolean {
    let u: URL;
    try {
      u = new URL(back);
    } catch {
      return false;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (this.origins.length === 0) return u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    return this.origins.includes(u.origin);
  }

  private async answer(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (req.method === 'OPTIONS') return send(res, 204, null);
    const route = `${req.method} ${url.pathname}`;
    const who = req.socket.remoteAddress ?? '';
    if (route === 'GET /api/info') return send(res, 200, { discord: this.discord !== null });
    // (the rooms that wait for players and are listed: for anyone)
    if (route === 'GET /api/rooms') return send(res, 200, { rooms: this.rooms(), rows: this.rows() });
    // (what anyone may see: the rankings, a player's public page, a match)
    if (route === 'GET /api/rankings') return send(res, 200, this.rankings(url, this.whoIs(req)));
    if (req.method === 'GET' && url.pathname.startsWith('/api/players/')) {
      const p = this.player(decodeURIComponent(url.pathname.slice('/api/players/'.length)));
      return p ? send(res, 200, p) : send(res, 404, { error: 'no such player' });
    }
    if (req.method === 'GET' && /^\/api\/matches\/\d+$/.test(url.pathname)) {
      const m = this.store.matchById(Number(url.pathname.slice('/api/matches/'.length)));
      return m ? send(res, 200, { match: publicMatch(m) }) : send(res, 404, { error: 'no such match' });
    }
    if (route === 'GET /api/auth/discord') return this.toDiscord(res, url);
    if (route === 'GET /api/auth/discord/callback') return this.fromDiscord(res, url);
    if (route === 'POST /api/signup' || route === 'POST /api/login' || route === 'POST /api/forgot' || route === 'POST /api/reset' || route === 'POST /api/confirm') {
      if (!this.mayTry(who)) return send(res, 429, { error: 'too many tries: wait a minute' });
      const body = (await readBody(req)) ?? {};
      const str = (k: string): string => (typeof body[k] === 'string' ? (body[k] as string) : '');
      if (route === 'POST /api/signup') return this.signUp(res, who, str('name'), str('email').trim().toLowerCase(), str('password'), str('back'));
      if (route === 'POST /api/login') return this.signIn(res, str('name'), str('password'));
      if (route === 'POST /api/forgot') return this.forgot(res, str('email').trim().toLowerCase(), str('back'));
      if (route === 'POST /api/confirm') {
        const l = this.store.useLink(str('token'), 'confirm', this.clock());
        if (!l) return send(res, 400, { error: 'that link is used, or too old: ask for another' });
        this.store.setConfirmed(l.user);
        return send(res, 200, { ok: true });
      }
      // (a new password: the link's user, every other session ended; the email is theirs, so it is confirmed too)
      const why = passwordWhy(str('password'));
      if (why) return send(res, 400, { error: why });
      // (hashed before the link is used: a line that is full then leaves the link good for another try)
      const hash = await this.line.run(() => hashPassword(str('password')));
      const l = this.store.useLink(str('token'), 'reset', this.clock());
      const u = l ? this.store.userById(l.user) : null;
      if (!u) return send(res, 400, { error: 'that link is used, or too old: ask for another' });
      this.store.setPassword(u.id, hash);
      this.store.setConfirmed(u.id);
      this.store.endSessions(u.id);
      return send(res, 200, this.signedIn(this.store.userById(u.id) as User));
    }
    // (the rest is a signed-in player's)
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const id = token ? this.store.session(token, this.clock()) : null;
    const user = id === null ? null : this.store.userById(id);
    if (!user) return send(res, 401, { error: 'not signed in' });
    if (route === 'POST /api/logout') {
      this.store.endSession(token);
      return send(res, 200, { ok: true });
    }
    if (route === 'GET /api/me')
      return send(res, 200, {
        user: ownUser(user),
        profile: this.store.profile(user.id),
        // (the experience the server gave it, by species, and the level that is)
        growth: Object.fromEntries(SPECIES.map((s) => [s.id, { xp: this.store.xpOf(user.id, s.id), level: levelOf(this.store.xpOf(user.id, s.id)).level }])),
      });
    if (route === 'POST /api/confirm/again') {
      const body = (await readBody(req)) ?? {};
      const back = typeof body.back === 'string' ? body.back : '';
      if (user.confirmed || !user.email) return send(res, 400, { error: 'nothing to confirm' });
      if (!this.backOk(back)) return send(res, 400, { error: 'where to go back to?' });
      const last = this.again.get(user.id) ?? -Infinity;
      if (this.clock() - last < AGAIN_MS) return send(res, 429, { error: 'sent a moment ago: wait a minute' });
      this.again.set(user.id, this.clock());
      await this.sendConfirm(user, back);
      return send(res, 200, { ok: true });
    }
    // (the back office: the server's settings, an admin's only)
    if (url.pathname === '/api/admin/config') {
      if (!user.admin) return send(res, 403, { error: 'for admins' });
      if (req.method === 'GET') return send(res, 200, { settings: this.config.all() });
      if (req.method === 'PUT') {
        const body = (await readBody(req)) ?? {};
        const value = body.value === null ? null : typeof body.value === 'number' ? body.value : Number.NaN;
        const why = this.config.set(typeof body.id === 'string' ? body.id : '', value);
        return why ? send(res, 400, { error: why }) : send(res, 200, { settings: this.config.all() });
      }
    }
    if (route === 'GET /api/goals') return send(res, 200, this.goalsPage(user.id));
    if (route === 'PUT /api/look') {
      const why = this.goals.setLook(user.id, (await readBody(req)) ?? {});
      return why ? send(res, 400, { error: why }) : send(res, 200, this.goalsPage(user.id));
    }
    if (route === 'POST /api/goals/reroll') {
      const body = (await readBody(req)) ?? {};
      const why = this.goals.reroll(user.id, typeof body.slot === 'number' ? body.slot : -1, this.clock());
      return why ? send(res, 400, { error: why }) : send(res, 200, this.goalsPage(user.id));
    }
    // ---- friends, blocks, reports (an account's own; what each may say is `Social`'s to keep)
    if (route === 'GET /api/friends') return send(res, 200, this.social.page(user));
    if (route === 'POST /api/friends/request' || route === 'POST /api/friends/answer' || route === 'POST /api/blocks/add' || route === 'POST /api/blocks/remove' || route === 'POST /api/blocks/import' || route === 'POST /api/reports' || route === 'PUT /api/prefs') {
      const body = (await readBody(req)) ?? {};
      const str = (k: string): string => (typeof body[k] === 'string' ? (body[k] as string) : '');
      const reply = (r: Reply): void => (r.ok ? send(res, 200, r.body) : send(res, r.status, { error: r.error }));
      if (route === 'POST /api/friends/request') return reply(this.social.request(user, str('to')));
      if (route === 'POST /api/friends/answer') return reply(this.social.answer(user, typeof body.id === 'number' ? body.id : -1, str('how')));
      if (route === 'POST /api/blocks/add') return reply(this.social.block(user, str('name'), true));
      if (route === 'POST /api/blocks/remove') return reply(this.social.block(user, str('name'), false));
      if (route === 'POST /api/blocks/import') return reply(this.social.importBlocks(user, Array.isArray(body.names) ? body.names : []));
      if (route === 'POST /api/reports') return reply(this.social.report(user, body));
      return reply(this.social.setPrefs(user, body));
    }
    if (route === 'PUT /api/profile') {
      const body = await readBody(req);
      const teams = readTeams(body?.teams, SPECIES.map((s) => s.id));
      if (!teams) return send(res, 400, { error: 'names: up to 16 letters or digits each, six a creature' });
      this.store.setProfile(user.id, { ...this.store.profile(user.id), teams });
      return send(res, 200, { profile: this.store.profile(user.id) });
    }
    return send(res, 404, { error: 'no such call' });
  }

  private async signUp(res: ServerResponse, who: string, name: string, email: string, password: string, back: string): Promise<void> {
    const why = nameWhy(name) ?? emailWhy(email) ?? passwordWhy(password);
    if (why) return send(res, 400, { error: why });
    if (!this.backOk(back)) return send(res, 400, { error: 'where to go back to?' });
    // (a few accounts a day from one address: more wait till their emails are confirmed)
    const now = this.clock();
    const m = this.made.get(who);
    const n = m && now - m.since < 24 * 3600 * 1000 ? m.n : 0;
    if (n >= UNCONFIRMED_A_DAY) return send(res, 429, { error: 'enough new accounts from here today' });
    if (this.store.userByName(name)) return send(res, 409, { error: 'that name is taken' });
    // (an email that has an account: the same answer, counted and timed the same (its password hashed too), and no
    // account made; the email's owner is told, nobody else learns that it has one)
    const hash = await this.line.run(() => hashPassword(password));
    // (the name may have gone to another while this one's password was hashed)
    if (this.store.userByName(name)) return send(res, 409, { error: 'that name is taken' });
    const u = this.store.createUser(name, email, hash, null, now);
    this.made.set(who, { n: n + 1, since: n === 0 ? now : (m as { since: number }).since });
    if (u) this.queue(this.confirmMail(u, back));
    else this.queue(mailOf(email, 'Someone tried to make an account with your email', 'Someone tried to make an account in Bugs in the Box with your email, which already has one. If it was you, sign in with your name, or ask for a new password on the sign-in form.', 'Open the game', new URL(back).toString()));
    return send(res, 200, { ok: true });
  }

  /**
   * Signing in: one sentence for a wrong name and a wrong password. After `NAME_TRIES` wrong passwords for a name in
   * `NAME_TRIES_MS`, each further try for it waits `NAME_SLOW_MS` first, whatever comes of it and whether or not
   * there is such an account: guessing one account's password from many addresses is slow, and nothing is said.
   */
  private async signIn(res: ServerResponse, name: string, password: string): Promise<void> {
    const key = name.toLowerCase();
    const now = this.clock();
    const w = this.wrong.get(key);
    if (w && now - w.since >= NAME_TRIES_MS) this.wrong.delete(key);
    else if (w && w.n >= NAME_TRIES) await this.wait(NAME_SLOW_MS);
    const u = this.store.userByName(name);
    if (!u || !(await this.line.run(() => passwordIs(password, u.pass)))) {
      // (the list is kept short: names whose time has passed go when it grows)
      if (this.wrong.size > 10_000) for (const [k, v] of this.wrong) if (now - v.since >= NAME_TRIES_MS) this.wrong.delete(k);
      const had = this.wrong.get(key);
      if (had) had.n++;
      else if (this.wrong.size <= 10_000) this.wrong.set(key, { n: 1, since: now });
      return send(res, 401, { error: 'no such name, or not its password' });
    }
    this.wrong.delete(key);
    const { pass: _, ...plain } = u;
    return send(res, 200, this.signedIn(plain));
  }

  /** An email on its way, not waited for: an answer takes the same time whether or not one goes. */
  private queue(m: Mail | null): void {
    if (m) void this.mailer.send(m).catch(() => false);
  }

  /** The email with a new link to confirm an account's address (none: an account with no email). */
  private confirmMail(u: User, back: string): Mail | null {
    if (!u.email) return null;
    const token = this.store.newLink(u.id, 'confirm', back, this.clock() + CONFIRM_MS);
    return mailOf(u.email, 'Confirm your email', `Hello ${u.name}: confirm this is your email, and your account is in the rankings and keeps your progress.`, 'Confirm my email', linkTo(back, 'confirm', token));
  }

  private async sendConfirm(u: User, back: string): Promise<void> {
    const m = this.confirmMail(u, back);
    if (m) await this.mailer.send(m);
  }

  /**
   * A link to set a new password, if there is such an account: the same answer either way, and in the same time (the
   * mail is not waited for), so nobody learns who has one.
   */
  private forgot(res: ServerResponse, email: string, back: string): void {
    if (emailWhy(email)) return send(res, 400, { error: 'that is not an email' });
    if (!this.backOk(back)) return send(res, 400, { error: 'where to go back to?' });
    const u = this.store.userByEmail(email);
    if (u && u.discord === null) {
      const token = this.store.newLink(u.id, 'reset', back, this.clock() + RESET_MS);
      this.queue(mailOf(email, 'A new password', `Hello ${u.name}: here is your link to set a new password. It works once, for an hour.`, 'Set a new password', linkTo(back, 'reset', token)));
    }
    return send(res, 200, { ok: true });
  }

  /** Who sent this request, if signed in (for the parts anyone may see, that say more to one signed in). */
  private whoIs(req: IncomingMessage): User | null {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const id = token ? this.store.session(token, this.clock()) : null;
    return id === null ? null : this.store.userById(id);
  }

  /** A page of the rankings of a scope (`all`, or a species), and where one signed in stands in them. */
  private rankings(url: URL, me: User | null): Record<string, unknown> {
    const scope = url.searchParams.get('scope') ?? 'all';
    const ok = scope === 'all' || SPECIES.some((s) => s.id === scope);
    const c = this.config;
    const min = c.get('minGames');
    const spread = c.get('shownSpread');
    const offset = Math.max(0, Math.floor(Number(url.searchParams.get('offset') ?? 0)) || 0);
    const limit = Math.min(100, Math.max(1, Math.floor(Number(url.searchParams.get('limit') ?? 100)) || 100));
    const rows = ok ? this.store.rankings(scope, min, spread, offset, limit) : [];
    const mine = me && ok ? this.store.rating(me.id, scope) : null;
    return {
      scope: ok ? scope : 'all',
      minGames: min,
      rows: rows.map((r, i) => ({ rank: offset + i + 1, name: r.name, rating: Math.round(r.shown), games: r.games, wins: r.wins, look: this.goals.lookOf(r.user) })),
      you: me && mine ? { name: me.name, rank: this.store.rankOf(me.id, scope, min, spread), rating: Math.round(mine.rating - spread * mine.rd), games: mine.games, wins: mine.wins } : null,
    };
  }

  /** A player's public page: their ratings and places, overall and by species, and their last matches. */
  private player(name: string): Record<string, unknown> | null {
    const u = this.store.userByName(name);
    if (!u) return null;
    const c = this.config;
    const min = c.get('minGames');
    const spread = c.get('shownSpread');
    const ratings = Object.fromEntries(
      ['all', ...SPECIES.map((s) => s.id)].flatMap((scope) => {
        const r = this.store.rating(u.id, scope);
        return r ? [[scope, { rating: Math.round(r.rating - spread * r.rd), games: r.games, wins: r.wins, rank: this.store.rankOf(u.id, scope, min, spread) }]] : [];
      }),
    );
    const growth = Object.fromEntries(SPECIES.map((s) => [s.id, levelOf(this.store.xpOf(u.id, s.id)).level]));
    return { name: u.name, since: u.created, minGames: min, ratings, growth, level: playerLevel(this.xpOf(u.id)).level, look: this.goals.lookOf(u.id), matches: this.store.matchesOf(u.id, 20).map(publicMatch) };
  }

  /** All the experience the server gave a player, every creature's. */
  private xpOf(user: number): number {
    return SPECIES.reduce((s, q) => s + this.store.xpOf(user, q.id), 0);
  }

  /** A player's goals page: its goals, what it owns and shows, its boons, its level. */
  private goalsPage(user: number): Record<string, unknown> {
    return { ...this.goals.page(user, this.clock()), computer: computerXp(this.store, this.config, user, this.clock()), played: this.store.matchesOf(user, 1).length > 0, ...this.goals.rewards(user, this.xpOf(user)), look: this.store.profile(user).look ?? {}, shown: this.goals.lookOf(user) };
  }

  private signedIn(u: User): { token: string; user: ReturnType<typeof ownUser> } {
    return { token: this.store.newSession(u.id, this.clock() + SESSION_MS), user: ownUser(u) };
  }

  /** At most `TRIES` tries a minute from one address. */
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
    if (!this.backOk(back)) return send(res, 400, { error: 'where to go back to?' });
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
      // (a new account, named after its Discord name, made free if taken; Discord has its email confirmed)
      const base = (du.username ?? 'player').replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 16).padEnd(3, '0');
      for (let k = 0; k < 50 && !user; k++) user = this.store.createUser(k === 0 ? base : `${base.slice(0, 16)}${k + 1}`, null, null, du.id, this.clock());
      if (!user) return send(res, 500, { error: 'no name left for this account' });
    }
    const { token } = this.signedIn(user);
    const back = new URL(s.back);
    back.hash = `session=${token}`;
    res.writeHead(302, { location: back.toString() });
    res.end();
  }
}

/** A link of ours: the game's address, with what it is for and its token at its end. */
const linkTo = (back: string, kind: 'confirm' | 'reset', token: string): string => {
  const u = new URL(back);
  u.hash = `${kind}=${token}`;
  return u.toString();
};

/** A match as anyone may see it: no accounts' ids, no setup or inputs. */
const publicMatch = (m: MatchRecordRow): Record<string, unknown> => ({
  id: m.id,
  ranked: m.ranked,
  ended: m.ended,
  minutes: Math.round((m.ended - m.started) / 60_000),
  scenario: m.scenario,
  players: m.players.map((p) => ({ name: p.name, species: p.species, place: p.place, left: p.left, stats: p.stats, ratings: p.ratings })),
});

/** What an account's owner sees of it. */
const ownUser = (u: User): { id: number; name: string; discord: boolean; email: string | null; confirmed: boolean; admin: boolean } => ({ id: u.id, name: u.name, discord: u.discord !== null, email: u.email, confirmed: u.confirmed, admin: u.admin });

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
