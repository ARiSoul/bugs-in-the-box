import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { SPECIES } from '../src/game/species';
import { TUNING } from '../src/game/tuning';
import { emailWhy, NAME_RULE, passwordWhy, readTeams } from '../src/net/accounts';
import { ACCOUNT_DAYS, HISTORY_PAGE, LOOKUP_ONCE_MS, PASSWORD_WAS_RESET, SEARCH_LEAST, SEARCH_ROWS, undoRefusal, type AdminAccounts, type AdminPlayers, type AdminEntry, type AdminHistory, type AdminPlayer, type AdminReport, type AdminReports, type AdminWhat } from '../src/net/admin';
import { levelOf } from '../src/game/progress';
import { PROTOCOL2 } from '../src/net/protocol2';
import type { RoomRow } from '../src/net/protocol2';
import { Config } from './config';
import { Goals, playerLevel } from './goals';
import { computerXp } from './results';
import { Window } from './limits';
import { LogMailer, mailOf, type Mail, type Mailer } from './mail';
import { bugNameOk, NAME_REFUSED, playerNameWhy, spareName } from './names';
import { Social, type Reply } from './social';
import { DELETED_NAME, passwordReset, SESSION_MS, type AdminLogRow, type MatchRecordRow, type ReportRow, type Store, type User } from './store';

/** How long a link to confirm an email lasts (ms), and one to set a new password. */
export { SESSION_MS };
export const CONFIRM_MS = 24 * 3600 * 1000;
export const RESET_MS = 3600 * 1000;
/** A body bigger than this is not read, nor one that takes longer than this to come (ms). */
const BODY_MOST = 16 * 1024;
export const BODY_MS = 10_000;
/** A ban's reason: at most so many characters. Reports from so many different accounts in so long put an account on the admin's list (§11.4). */
const REASON_MOST = 200;
export const REPORTS_LEAST = 3;
export const REPORTS_MS = 7 * 24 * 3600 * 1000;
/** What an account that may not play online reads when it asks what only players may. */
const BANNED = 'this account cannot play online';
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
  /** Where a request comes from (none: its socket's address; behind a proxy the server gives `addressOf`, D47). */
  readonly address?: (req: IncomingMessage) => string;
  /** How long a body may take to come (ms; a test gives a shorter one). */
  readonly bodyMs?: number;
}

/**
 * What the online side does when an account's standing changes, and what it says of itself (set by the server; as
 * shipped here: nothing is live, nothing drains).
 */
export interface Live {
  /** A session of an account ended (`token`), or all of them (null): its live connection is no longer that account's. */
  sessionEnded(user: number, token: string | null): void;
  /** An account may not play online from now: its live connection is told so and closed. */
  banned(user: number, message: string): void;
  /** An account has another name: its live connection is that name from now. */
  renamed(user: number): void;
  /** An account is deleted: out of its room, its connection closed. */
  deleted(user: number): void;
  /** The server is to restart at `until` (ms; null: not after all). */
  drain(until: number | null): void;
  /** When the server restarts (null: it is not draining). */
  draining(): number | null;
  /** What the server measures of itself (connections, rooms, the loop's stall, memory, how long matches took to make); `reset`: and it measures anew from now. */
  stats(reset: boolean): Record<string, unknown>;
  /** Whether an account has a connection now (an admin's to know, whatever the account shows its friends). */
  connected(user: number): boolean;
  /** How many accounts have a connection now. */
  accounts(): number;
}

const NOT_LIVE: Live = { sessionEnded: () => {}, banned: () => {}, renamed: () => {}, deleted: () => {}, drain: () => {}, draining: () => null, stats: () => ({}), connected: () => false, accounts: () => 0 };

/** What an account reads of its ban: till when (a day, UTC; none: for good), and why. */
export function banLine(b: { readonly until: number | null; readonly reason: string }): string {
  const till = b.until === null ? '' : `until ${new Date(b.until).toISOString().slice(0, 10)}`;
  return [till, b.reason].filter(Boolean).join(': ');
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
 * - `POST /api/logout`; `POST /api/logout/all` (every session of the account, "Sign out everywhere"); `GET /api/me`:
 *   `{ user, profile }`; `PUT /api/profile` `{ teams }`: `{ profile }`;
 * - `GET /api/me/export`: what the server keeps about the account, as JSON; `POST /api/me/delete` `{ password }` (an
 *   account made by Discord, which has none: `{ name }`, its own): the account deleted, at once (§11.7);
 * - `GET /api/goals`: the player's goals page (with what they own, their boons, their level); `POST /api/goals/reroll`
 *   `{ slot }`: a daily goal swapped; `PUT /api/look` `{ title, colour, badges }`: what they show by their name;
 * - friends (docs/ONLINE_PLAN.md, §7; `server/social.ts`): `GET /api/friends`: the account's own friends, requests in
 *   and out, blocks and choices; `POST /api/friends/request` `{ to }` (a name, or an email: then one sentence whatever
 *   the email is); `POST /api/friends/answer` `{ id, how: accept | decline | block }`; `POST /api/friends/cancel` `{ id }` (a request
 *   the account sent, taken back) and `POST /api/friends/remove` `{ name }` (a friend removed; the other is not told); `POST /api/blocks/add`,
 *   `/api/blocks/remove` `{ name }`, `/api/blocks/import` `{ names }`; `POST /api/reports` `{ name, reason, room,
 *   match }`; `PUT /api/prefs` `{ offline, invites }`;
 * - `GET`, `PUT /api/admin/config` `{ id, value }` (an admin's: the server's settings, `value` null for as shipped);
 * - an admin's too (§11.4, D45): `GET /api/admin/reports` (the reports, the accounts three different accounts reported
 *   in a week, the names that clash, the bans), `POST /api/admin/reports` `{ id, handled }`; `POST /api/admin/ban`
 *   `{ name, reason, days }` (`days` null: for good; `{ name, off: true }`: lifted); `POST /api/admin/rename`
 *   `{ name, to }` (no `to`: "Player 48213"); `POST /api/admin/drain` `{ minutes }` (null: not after all);
 *   `GET /api/admin/stats` (`?reset=1`: measured anew from now); `POST /api/admin/player` `{ find }` (the players
 *   whose name or email holds that text, `SEARCH_ROWS` at most, their emails with them: §11.7, D70; asked in a body,
 *   so that no address in a log holds an email) or `{ name }` (a player's card, by its whole name: what an admin may
 *   know of it, its email too); `GET /api/admin/accounts` (the accounts in numbers: nothing of any one);
 *   `POST /api/admin/reset` `{ name }` (an account's password reset: its sessions ended, the password signing in no
 *   more, a new one set by the account's own email as a forgotten one is; no link, no token and no password is the
 *   admin's to see); every one of those that changes something, and every reading of an email, is written down:
 *   `GET /api/admin/history?offset=&limit=` (the newest first), `POST /api/admin/undo` `{ id }` (an entry put back,
 *   where that has a meaning and nothing changed since: 409 and why, else);
 * - anyone's: `GET /api/rankings?scope=all|<species>&offset&limit` (and where one signed in stands),
 *   `GET /api/players/<name>` (ratings, places, levels, last matches), `GET /api/matches/<id>`;
 * - `GET /api/auth/discord?back=<the game's address>`: to Discord, and back to the game with `#session=<token>`;
 *   `GET /api/info`: `{ discord, protocol, tuning, draining }`: whether this server signs in with Discord, the
 *   protocol and the settings it plays by (a page may say "reload" before it connects), when it restarts (null: not).
 * The emails' links go to the game (`back#confirm=…`, `back#reset=…`), which sends their token here: a link opened by a
 * mail scanner does nothing. No cookies, only the token; with the game's origins given (`GAME_ORIGINS`), only pages of
 * theirs may read an answer (CORS); with none (development), any. Every address: so many calls a minute
 * (`limits.httpMinute`), the sign-in routes fewer; a body of 16 KB at most, that comes within 10 s.
 */
export class Api {
  private readonly tries = new Map<string, { n: number; since: number }>();
  /** Calls from each address in the last minute. */
  private readonly calls = new Window(Number.MAX_SAFE_INTEGER, 60_000);
  private callsSwept = 0;
  private readonly address: (req: IncomingMessage) => string;
  private readonly bodyMs: number;
  /** The online side, as the API tells it of what changed (set by the server). */
  live: Live = NOT_LIVE;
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
    this.address = o.address ?? ((req): string => req.socket.remoteAddress ?? '');
    this.bodyMs = o.bodyMs ?? BODY_MS;
  }

  /** A body as JSON (null: none, too big, too slow, or not JSON). */
  private body(req: IncomingMessage): Promise<Record<string, unknown> | null> {
    return readBody(req, this.bodyMs);
  }

  /**
   * Who may read the answer (§11.6): with the game's origins given, the request's own if it is one of them (another
   * page gets no header, and its browser keeps the answer from it); with none (development), anyone.
   */
  private cors(req: IncomingMessage, res: ServerResponse): void {
    const origin = req.headers.origin;
    if (this.origins.length === 0) res.setHeader('access-control-allow-origin', '*');
    else {
      if (typeof origin === 'string' && this.origins.includes(origin)) res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'origin');
    }
    res.setHeader('access-control-allow-headers', 'authorization, content-type');
    res.setHeader('access-control-allow-methods', 'GET, POST, PUT, OPTIONS');
    res.setHeader('access-control-max-age', '600');
  }

  /** At most `limits.httpMinute` calls a minute from one address (a browser's own question before a call is not counted). */
  private mayCall(who: string): boolean {
    const now = this.clock();
    if (now - this.callsSwept >= 60_000) {
      this.callsSwept = now;
      this.calls.sweep(now);
    }
    if (this.calls.count(who, now) >= this.config.get('httpMinute')) return false;
    this.calls.add(who, now);
    return true;
  }

  /** Whether this request is the API's: then it answers it. */
  handles(req: IncomingMessage, res: ServerResponse): boolean {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!url.pathname.startsWith('/api/')) return false;
    this.cors(req, res);
    if (req.method !== 'OPTIONS' && !this.mayCall(this.address(req))) {
      send(res, 429, { error: 'too many requests: wait a minute' });
      return true;
    }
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
    const who = this.address(req);
    if (route === 'GET /api/info') {
      const t = TUNING.defaults();
      return send(res, 200, { discord: this.discord !== null, protocol: PROTOCOL2, tuning: { version: t.version, hash: t.hash }, draining: this.live.draining() });
    }
    // (the rooms that wait for players and are listed: for anyone)
    if (route === 'GET /api/rooms') return send(res, 200, { rows: this.rows() });
    // (what anyone may see: the rankings, a player's public page, a match)
    if (route === 'GET /api/rankings') return send(res, 200, this.rankings(url, this.whoIs(req)));
    if (req.method === 'GET' && url.pathname.startsWith('/api/players/')) {
      // (a name as an address carries it; one that is no text at all, a broken escape, is nobody's)
      let name = '';
      try {
        name = decodeURIComponent(url.pathname.slice('/api/players/'.length));
      } catch {
        name = '';
      }
      const p = NAME_RULE.test(name) ? this.player(name) : null;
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
      const body = (await this.body(req)) ?? {};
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
      this.live.sessionEnded(u.id, null);
      return send(res, 200, this.signedIn(this.store.userById(u.id) as User));
    }
    // (the rest is a signed-in player's)
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const id = token ? this.store.session(token, this.clock()) : null;
    const user = id === null ? null : this.store.userById(id);
    if (!user) return send(res, 401, { error: 'not signed in' });
    if (route === 'POST /api/logout') {
      this.store.endSession(token);
      this.live.sessionEnded(user.id, token);
      return send(res, 200, { ok: true });
    }
    // ("Sign out everywhere": every session of the account, this one too)
    if (route === 'POST /api/logout/all') {
      this.store.endSessions(user.id);
      this.live.sessionEnded(user.id, null);
      return send(res, 200, { ok: true });
    }
    const ban = this.store.banOf(user.id, this.clock());
    if (route === 'GET /api/me/export') return send(res, 200, this.exportOf(user));
    if (route === 'POST /api/me/delete') {
      if (!this.mayTry(who)) return send(res, 429, { error: 'too many tries: wait a minute' });
      const body = (await this.body(req)) ?? {};
      return this.deleteAccount(res, user, typeof body.password === 'string' ? body.password : '', typeof body.name === 'string' ? body.name : '');
    }
    if (route === 'GET /api/me')
      return send(res, 200, {
        user: ownUser(user),
        ...(ban ? { ban: { until: ban.until, reason: ban.reason } } : {}),
        profile: this.store.profile(user.id),
        // (the experience the server gave it, by species, and the level that is)
        growth: Object.fromEntries(SPECIES.map((s) => [s.id, { xp: this.store.xpOf(user.id, s.id), level: levelOf(this.store.xpOf(user.id, s.id)).level }])),
      });
    if (route === 'POST /api/confirm/again') {
      const body = (await this.body(req)) ?? {};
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
        const body = (await this.body(req)) ?? {};
        const value = body.value === null ? null : typeof body.value === 'number' ? body.value : Number.NaN;
        const id = typeof body.id === 'string' ? body.id : '';
        const from = this.store.configValues()[id] ?? null;
        const why = this.config.set(id, value);
        if (why) return send(res, 400, { error: why });
        // (written down, unless nothing changed)
        if (from !== value) this.noted(user, null, { kind: 'setting', id, from, to: value });
        return send(res, 200, { settings: this.config.all() });
      }
    }
    if (url.pathname.startsWith('/api/admin/')) {
      if (!user.admin) return send(res, 403, { error: 'for admins' });
      return this.admin(req, res, url, route, user);
    }
    if (route === 'GET /api/goals') return send(res, 200, this.goalsPage(user.id));
    if (route === 'PUT /api/look') {
      const why = this.goals.setLook(user.id, (await this.body(req)) ?? {});
      return why ? send(res, 400, { error: why }) : send(res, 200, this.goalsPage(user.id));
    }
    if (route === 'POST /api/goals/reroll') {
      const body = (await this.body(req)) ?? {};
      const why = this.goals.reroll(user.id, typeof body.slot === 'number' ? body.slot : -1, this.clock());
      return why ? send(res, 400, { error: why }) : send(res, 200, this.goalsPage(user.id));
    }
    // ---- friends, blocks, reports (an account's own; what each may say is `Social`'s to keep)
    if (route === 'GET /api/friends') return send(res, 200, this.social.page(user));
    if (route === 'POST /api/friends/request' || route === 'POST /api/friends/answer' || route === 'POST /api/friends/cancel' || route === 'POST /api/friends/remove' || route === 'POST /api/blocks/add' || route === 'POST /api/blocks/remove' || route === 'POST /api/blocks/import' || route === 'POST /api/reports' || route === 'PUT /api/prefs') {
      // (one who may not play online asks nothing of other players, and reports nobody)
      if (ban && route !== 'PUT /api/prefs' && route !== 'POST /api/blocks/add' && route !== 'POST /api/blocks/remove' && route !== 'POST /api/friends/cancel' && route !== 'POST /api/friends/remove') return send(res, 403, { error: BANNED });
      const body = (await this.body(req)) ?? {};
      const str = (k: string): string => (typeof body[k] === 'string' ? (body[k] as string) : '');
      const reply = (r: Reply): void => (r.ok ? send(res, 200, r.body) : send(res, r.status, { error: r.error }));
      if (route === 'POST /api/friends/request') return reply(this.social.request(user, str('to')));
      if (route === 'POST /api/friends/answer') return reply(this.social.answer(user, typeof body.id === 'number' ? body.id : -1, str('how')));
      if (route === 'POST /api/friends/cancel') return reply(this.social.cancel(user, typeof body.id === 'number' ? body.id : -1));
      if (route === 'POST /api/friends/remove') return reply(this.social.unfriend(user, str('name')));
      if (route === 'POST /api/blocks/add') return reply(this.social.block(user, str('name'), true));
      if (route === 'POST /api/blocks/remove') return reply(this.social.block(user, str('name'), false));
      if (route === 'POST /api/blocks/import') return reply(this.social.importBlocks(user, Array.isArray(body.names) ? body.names : []));
      if (route === 'POST /api/reports') return reply(this.social.report(user, body));
      return reply(this.social.setPrefs(user, body));
    }
    if (route === 'PUT /api/profile') {
      const body = await this.body(req);
      const teams = readTeams(body?.teams, SPECIES.map((s) => s.id));
      if (!teams) return send(res, 400, { error: 'names: up to 16 letters or digits each, six a creature' });
      // (the names of bugs pass the word list as every name does, D48)
      if (!Object.values(teams).every((list) => list.every(bugNameOk))) return send(res, 400, { error: `a bug's name: ${NAME_REFUSED}` });
      this.store.setProfile(user.id, { ...this.store.profile(user.id), teams });
      return send(res, 200, { profile: this.store.profile(user.id) });
    }
    return send(res, 404, { error: 'no such call' });
  }

  private async signUp(res: ServerResponse, who: string, name: string, email: string, password: string, back: string): Promise<void> {
    const why = playerNameWhy(name) ?? emailWhy(email) ?? passwordWhy(password);
    if (why) return send(res, 400, { error: why });
    if (!this.backOk(back)) return send(res, 400, { error: 'where to go back to?' });
    // (a few accounts a day from one address: more wait till their emails are confirmed)
    const now = this.clock();
    const m = this.made.get(who);
    const n = m && now - m.since < 24 * 3600 * 1000 ? m.n : 0;
    if (n >= UNCONFIRMED_A_DAY) return send(res, 429, { error: 'enough new accounts from here today' });
    // (taken: by its key, so that no name reads as another account's, D48)
    const taken = (): boolean => this.store.userByName(name) !== null || this.store.userByKey(name) !== null;
    if (taken()) return send(res, 409, { error: 'that name is taken' });
    // (an email that has an account: the same answer, counted and timed the same (its password hashed too), and no
    // account made; the email's owner is told, nobody else learns that it has one)
    const hash = await this.line.run(() => hashPassword(password));
    // (the name may have gone to another while this one's password was hashed)
    if (taken()) return send(res, 409, { error: 'that name is taken' });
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
    // (a password an admin reset signs in no more. Only who types that very password is told so, and where to go: to
    // anyone else the account answers as every wrong try does, in the same time, so that nothing is learnt of it)
    const was = u ? passwordReset(u.pass) : null;
    if (was !== null) {
      if (await this.line.run(() => passwordIs(password, was))) return send(res, 403, { error: PASSWORD_WAS_RESET });
    }
    if (!u || was !== null || !(await this.line.run(() => passwordIs(password, u.pass)))) {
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

  /**
   * Delete my account (§11.7): asked with the password again (an account made by Discord has none: its own name, typed),
   * done at once. What goes and what stays is the store's (`deleteUser`); the live connection is closed.
   */
  private async deleteAccount(res: ServerResponse, user: User, password: string, name: string): Promise<void> {
    const kept = this.store.userByName(user.name);
    if (!kept) return send(res, 401, { error: 'not signed in' });
    const ok = kept.pass !== null ? await this.line.run(() => passwordIs(password, kept.pass)) : name === user.name;
    if (!ok) return send(res, 403, { error: kept.pass !== null ? 'not its password' : "type the account's name to delete it" });
    this.live.deleted(user.id);
    this.store.deleteUser(user.id, user.email ? this.social.hashOf(user.email) : null, this.clock());
    this.wrong.delete(user.name.toLowerCase());
    return send(res, 200, { ok: true });
  }

  /** What the server keeps about an account, for its owner (§11.7): its rows, with other accounts by their names only. */
  private exportOf(user: User): Record<string, unknown> {
    const now = this.clock();
    const nameOf = (id: number): string => this.store.userById(id)?.name ?? '';
    return {
      exported: new Date(now).toISOString(),
      ...this.store.keptOf(user.id),
      friends: this.store.friendsOf(user.id).map((f) => ({ name: nameOf(f.user), since: f.since })),
      // (a request sent to an email: the email is not kept, only that one was sent)
      requestsSent: this.store.requestsFrom(user.id, now).filter((r) => !r.cancelled).map((r) => ({ to: r.to === null ? 'an email' : nameOf(r.to), created: r.created, expires: r.expires })),
      requestsReceived: this.social.page(user).incoming.map((r) => ({ from: r.name })),
      blocked: this.store.blocksOf(user.id).map((b) => ({ name: nameOf(b.user), since: b.since })),
    };
  }

  /** What an admin did is written down (the history); the entry's id. */
  private noted(admin: User, target: number | null, what: AdminWhat): number {
    return this.store.addAdminLog({ at: this.clock(), by: admin.id, target, what: JSON.stringify(what) });
  }

  /** An entry of the history as an admin reads it: an account deleted since is not named. */
  private entry(r: AdminLogRow): AdminEntry {
    const gone = r.target !== null && !this.store.userById(r.target);
    const scrub = (w: AdminWhat): AdminWhat => (!gone ? w : w.kind === 'ban' || w.kind === 'unban' ? { ...w, name: DELETED_NAME } : w.kind === 'rename' ? { ...w, from: DELETED_NAME, to: DELETED_NAME } : w.kind === 'report' ? { ...w, about: DELETED_NAME } : w.kind === 'lookup' ? { ...w, name: w.name === '' ? '' : DELETED_NAME } : w.kind === 'reset' ? { ...w, name: DELETED_NAME } : w.kind === 'undo' ? { ...w, what: scrub(w.what) } : w);
    return { id: r.id, at: r.at, by: this.store.userById(r.by)?.name ?? DELETED_NAME, what: scrub(JSON.parse(r.what) as AdminWhat), undone: r.undone };
  }

  private reportOf(r: ReportRow): AdminReport {
    const nameOf = (id: number | null): string | null => (id === null ? null : (this.store.userById(id)?.name ?? null));
    return { id: r.id, by: nameOf(r.by), about: r.aboutName, now: nameOf(r.about), room: r.room, match: r.match, reason: r.reason, created: r.created, handled: r.handled };
  }

  /**
   * An entry of the history is undone, where that has a meaning (`undoRefusal`) and nothing changed since: a setting
   * goes back to what it was before if it still has the value the entry set; a ban is lifted if it is still that ban; a
   * name goes back if the account still has the one the entry gave and the old one is free and passes the check; a
   * report is as it was before; a restart is called off if it is still the one the entry set. Why not (null: done).
   */
  private undo(admin: User, r: AdminLogRow): { status: number; why: string } | null {
    const now = this.clock();
    const what = JSON.parse(r.what) as AdminWhat;
    const never = undoRefusal({ what, undone: r.undone });
    if (never) return { status: 409, why: never };
    const changed = (why: string): { status: number; why: string } => ({ status: 409, why });
    if (what.kind === 'setting') {
      if ((this.store.configValues()[what.id] ?? null) !== what.to) return changed('that setting was changed since: nothing done');
      const why = this.config.set(what.id, what.from);
      if (why) return changed(why);
    } else if (what.kind === 'ban') {
      const ban = r.target === null ? null : this.store.banOf(r.target, now);
      if (!ban) return changed('that ban is over already');
      if (ban.created !== what.created) return changed('that player was banned anew since: lift that ban instead');
      this.store.endBan(ban.user);
    } else if (what.kind === 'rename') {
      const u = r.target === null ? null : this.store.userById(r.target);
      if (!u) return changed('that account is no more');
      if (u.name !== what.to) return changed('that player has another name since: nothing done');
      const why = playerNameWhy(what.from);
      if (why) return changed(`the old name: ${why}`);
      if (!this.store.renameUser(u.id, what.from)) return changed('the old name is taken now');
      this.live.renamed(u.id);
    } else if (what.kind === 'report') {
      const report = this.store.reportById(what.report);
      if (!report) return changed('that report is no more');
      if (report.handled !== what.handled) return changed('that report was changed since: nothing done');
      this.store.setReportHandled(report.id, !what.handled);
    } else if (what.kind === 'drain') {
      if (this.live.draining() !== what.until) return changed('the server is not set to restart at that time any more');
      this.live.drain(null);
    }
    this.store.setAdminLogUndone(r.id, this.noted(admin, r.target, { kind: 'undo', of: r.id, what }));
    return null;
  }

  /** The admin's calls (§11.4, D45): reports, bans, names, draining, what the server measures; the history and its undo. */
  private async admin(req: IncomingMessage, res: ServerResponse, url: URL, route: string, admin: User): Promise<void> {
    const now = this.clock();
    const nameOf = (id: number | null): string | null => (id === null ? null : (this.store.userById(id)?.name ?? null));
    if (route === 'GET /api/admin/stats') return send(res, 200, this.live.stats(url.searchParams.get('reset') === '1'));
    if (route === 'GET /api/admin/reports')
      return send(res, 200, {
        reports: this.store.reports(200).map((r) => this.reportOf(r)),
        // (three different accounts in a week: the admin's list; nothing is done by itself)
        often: this.store.reportedOften(now - REPORTS_MS, REPORTS_LEAST).flatMap((q) => {
          const name = nameOf(q.user);
          return name ? [{ name, by: q.by }] : [];
        }),
        clashes: this.store.nameClashes().map((u) => u.name),
        bans: this.store.bans(now).flatMap((b) => {
          const name = nameOf(b.user);
          return name ? [{ name, until: b.until, reason: b.reason, by: nameOf(b.by), created: b.created }] : [];
        }),
      } satisfies AdminReports);
    if (route === 'GET /api/admin/history') {
      const int = (k: string, least: number, most: number, or: number): number => {
        const v = Number(url.searchParams.get(k) ?? or);
        return Number.isInteger(v) ? Math.max(least, Math.min(most, v)) : or;
      };
      const offset = int('offset', 0, Number.MAX_SAFE_INTEGER, 0);
      return send(res, 200, { entries: this.store.adminLog(offset, int('limit', 1, HISTORY_PAGE, HISTORY_PAGE)).map((r) => this.entry(r)), total: this.store.adminLogCount(), offset } satisfies AdminHistory);
    }
    // (the accounts in numbers: nothing of any one account, so reading it is no entry of the history)
    if (route === 'GET /api/admin/accounts') {
      const DAY = 86_400_000;
      const today = Math.floor(now / DAY) * DAY;
      const ago = [1, 7, 30, 90, 365].map((d) => now - d * DAY);
      const c = this.store.countUsers(ago, today - (ACCOUNT_DAYS - 1) * DAY);
      const made = new Map(c.days.map((d) => [d.day, d.n] as const));
      return send(res, 200, {
        at: now,
        total: c.total,
        confirmed: c.confirmed,
        email: c.total - c.discord,
        discord: c.discord,
        online: this.live.accounts(),
        banned: this.store.bans(now).length,
        never: c.never,
        active: { d1: c.seen[0], d7: c.seen[1], d30: c.seen[2] },
        inactive: { d30: c.total - c.seen[2], d90: c.total - c.seen[3], d365: c.total - c.seen[4] },
        days: Array.from({ length: ACCOUNT_DAYS }, (_, i) => today - (ACCOUNT_DAYS - 1 - i) * DAY).map((day) => ({ day, n: made.get(day) ?? 0 })),
      } satisfies AdminAccounts);
    }
    const body = (await this.body(req)) ?? {};
    const str = (k: string): string => (typeof body[k] === 'string' ? (body[k] as string) : '');
    // (players found by a part of a name or of an email, and a player's card; §11.7, D70)
    if (route === 'POST /api/admin/player') {
      if (typeof body.name === 'string') {
        const u = NAME_RULE.test(body.name) ? this.store.userByName(body.name) : null;
        if (!u) return send(res, 404, { error: 'no such player' });
        // (an admin's reading of personal data leaves a trace: a card that shows an email; the account's name, never
        // the email; once in a while for the same admin and account, since the page reads it again after each thing)
        if (u.email) {
          const what = JSON.stringify({ kind: 'lookup', name: u.name, by: 'name' } satisfies AdminWhat);
          if (!this.store.adminLogHas(admin.id, u.id, what, now - LOOKUP_ONCE_MS)) this.store.addAdminLog({ at: now, by: admin.id, target: u.id, what });
        }
        const ban = this.store.banOf(u.id, now);
        return send(res, 200, {
          name: u.name,
          email: u.email,
          created: u.created,
          seen: this.store.seenOf(u.id),
          confirmed: u.confirmed,
          admin: u.admin,
          online: this.live.connected(u.id),
          discord: u.discord !== null,
          reset: passwordReset(u.pass) !== null,
          ban: ban ? { until: ban.until, reason: ban.reason, by: nameOf(ban.by), created: ban.created } : null,
          reports: this.store.reportsAbout(u.id, 50).map((r) => this.reportOf(r)),
        } satisfies AdminPlayer);
      }
      const find = str('find').trim().toLowerCase();
      if (find.length < SEARCH_LEAST || find.length > 254) return send(res, 400, { error: `a part of a name or of an email: ${SEARCH_LEAST} characters or more` });
      const found = this.store.findUsers(find, SEARCH_ROWS + 1);
      const rows = found.slice(0, SEARCH_ROWS).map((u) => ({ name: u.name, email: u.email, confirmed: u.confirmed, banned: this.store.banOf(u.id, now) !== null, online: this.live.connected(u.id), seen: u.seen }));
      // (emails shown: written down, without what was typed and without any of them; the admin's searches of the
      // next while are this one entry, which counts them and their rows)
      if (rows.some((r) => r.email !== null)) {
        const start = '{"kind":"search"';
        const last = this.store.adminLogLast(admin.id, start, now - LOOKUP_ONCE_MS);
        const was = last ? (JSON.parse(last.what) as AdminWhat) : null;
        if (last && was?.kind === 'search') this.store.setAdminLogWhat(last.id, JSON.stringify({ kind: 'search', searches: was.searches + 1, rows: was.rows + rows.length } satisfies AdminWhat));
        else this.noted(admin, null, { kind: 'search', searches: 1, rows: rows.length });
      }
      return send(res, 200, { rows, more: found.length > SEARCH_ROWS } satisfies AdminPlayers);
    }
    // (a password reset: the owner's design, D71. Every session ends, the password signs in no more, and the account
    // sets a new one by its own email, as one forgotten; nothing is sent, and no link is anybody's to pass on)
    if (route === 'POST /api/admin/reset') {
      const target = NAME_RULE.test(str('name')) ? this.store.userByName(str('name')) : null;
      if (!target) return send(res, 404, { error: 'no such player' });
      if (target.pass === null) return send(res, 400, { error: 'an account made with Discord has no password' });
      // (nor themselves: an admin sets their own anew by "Forgot your password?", and is not locked out by another)
      if (target.admin) return send(res, 400, { error: 'not an admin' });
      const done = this.store.resetPassword(target.id);
      this.store.endSessions(target.id);
      this.live.sessionEnded(target.id, null);
      this.wrong.delete(target.name.toLowerCase());
      if (done) this.noted(admin, target.id, { kind: 'reset', name: target.name });
      return send(res, 200, { ok: true });
    }
    if (route === 'POST /api/admin/undo') {
      const r = typeof body.id === 'number' ? this.store.adminLogById(body.id) : null;
      if (!r) return send(res, 404, { error: 'no such entry' });
      const no = this.undo(admin, r);
      return no ? send(res, no.status, { error: no.why }) : send(res, 200, { ok: true });
    }
    if (route === 'POST /api/admin/reports') {
      const report = typeof body.id === 'number' ? this.store.reportById(body.id) : null;
      const handled = body.handled !== false;
      if (!report) return send(res, 404, { error: 'no such report' });
      if (report.handled !== handled) {
        this.store.setReportHandled(report.id, handled);
        this.noted(admin, report.about, { kind: 'report', report: report.id, handled, about: report.aboutName });
      }
      return send(res, 200, { ok: true });
    }
    if (route === 'POST /api/admin/drain') {
      const minutes = body.minutes === null ? null : typeof body.minutes === 'number' && Number.isFinite(body.minutes) && body.minutes >= 0 && body.minutes <= 24 * 60 ? body.minutes : Number.NaN;
      if (Number.isNaN(minutes)) return send(res, 400, { error: 'minutes: from 0 to 1440, or null for not after all' });
      const was = this.live.draining();
      this.live.drain(minutes === null ? null : now + Math.round((minutes as number) * 60_000));
      if (was !== this.live.draining()) this.noted(admin, null, { kind: 'drain', until: this.live.draining() });
      return send(res, 200, { draining: this.live.draining() });
    }
    if (route === 'POST /api/admin/ban' || route === 'POST /api/admin/rename') {
      const target = NAME_RULE.test(str('name')) ? this.store.userByName(str('name')) : null;
      if (!target) return send(res, 404, { error: 'no such player' });
      if (route === 'POST /api/admin/ban') {
        if (body.off === true) {
          const stood = this.store.banOf(target.id, now);
          this.store.endBan(target.id);
          if (stood) this.noted(admin, target.id, { kind: 'unban', name: target.name, until: stood.until, reason: stood.reason });
          return send(res, 200, { ok: true });
        }
        // (nor themselves: an admin is one)
        if (target.admin) return send(res, 400, { error: 'not an admin' });
        const days = body.days === null || body.days === undefined ? null : typeof body.days === 'number' && body.days > 0 && body.days <= 3650 ? body.days : Number.NaN;
        const reason = str('reason').trim();
        if (Number.isNaN(days) || reason === '' || reason.length > REASON_MOST) return send(res, 400, { error: `a reason (up to ${REASON_MOST} characters); days: a number, or null for good` });
        const until = days === null ? null : now + Math.round((days as number) * 24 * 3600 * 1000);
        this.store.setBan(target.id, until, reason, admin.id, now);
        this.live.banned(target.id, banLine({ until, reason }));
        this.noted(admin, target.id, { kind: 'ban', name: target.name, until, reason, created: now });
        return send(res, 200, { ok: true, until });
      }
      // (another name: the one asked for, or "Player 48213"; it passes the same check as any, and is nobody else's)
      let to = str('to');
      for (let k = 0; k < 50 && to === ''; k++) {
        const spare = spareName(randomBytes(4).readUInt32BE(0));
        if (!this.store.userByKey(spare) && !this.store.userByName(spare)) to = spare;
      }
      const why = to === '' ? 'no name left' : playerNameWhy(to);
      if (why) return send(res, 400, { error: why });
      if (!this.store.renameUser(target.id, to)) return send(res, 409, { error: 'that name is taken' });
      this.live.renamed(target.id);
      if (to !== target.name) this.noted(admin, target.id, { kind: 'rename', from: target.name, to });
      return send(res, 200, { ok: true, name: to });
    }
    return send(res, 404, { error: 'no such call' });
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
      // (a name the check refuses, D48: "Player 48213" instead)
      const asked = (du.username ?? 'player').replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 16).trim().padEnd(3, '0');
      const base = playerNameWhy(asked) === null ? asked : spareName(randomBytes(4).readUInt32BE(0));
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
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(body === null ? '' : JSON.stringify(body));
}

/** A request's body as JSON: null if there is none, if it is bigger than 16 KB, if it takes longer than `ms` to come (the request is then cut), or if it is not JSON. */
async function readBody(req: IncomingMessage, ms: number): Promise<Record<string, unknown> | null> {
  let size = 0;
  const parts: Buffer[] = [];
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    req.destroy();
  }, ms);
  try {
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > BODY_MOST) return null;
      parts.push(c as Buffer);
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
  if (late) return null;
  try {
    const v = JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
