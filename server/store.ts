import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { ConfigStore } from './config';

/** A player's account, as the server keeps it (never with its password). */
export interface User {
  readonly id: number;
  readonly name: string;
  /** When it was made (ms). */
  readonly created: number;
  /** Its Discord account, if it signed in with one (Discord's id). */
  readonly discord: string | null;
  /** Its email (lowercase; none for one made by Discord), and whether its owner confirmed it (Discord's: yes). */
  readonly email: string | null;
  readonly confirmed: boolean;
  /** An admin may change the server's settings (the back office). */
  readonly admin: boolean;
}

/** What a player shows of themselves: the names they give their bugs, by species (in the order their team takes them). */
export interface Profile {
  readonly teams: Readonly<Record<string, readonly string[]>>;
  /** What it shows by its name: a title, a name colour, up to three badges (ids of rewards it owns). */
  readonly look?: Look;
}

export interface Look {
  readonly title?: string;
  readonly colour?: string;
  readonly badges?: readonly string[];
}

export const EMPTY_PROFILE: Profile = Object.freeze({ teams: Object.freeze({}) });

/** A rating as kept: Glicko-2's three numbers, the games it is of, the ones won, when it last changed (ms). */
export interface Kept {
  readonly rating: number;
  readonly rd: number;
  readonly vol: number;
  readonly games: number;
  readonly wins: number;
  readonly last: number;
}

/** A player of a match, as kept: its seat, account (none: a guest), name, species, place, what it did, its ratings before and after. */
export interface PlayerRecord {
  readonly seat: number;
  readonly user: number | null;
  readonly name: string;
  readonly species: string;
  readonly place: number;
  readonly left: boolean;
  readonly stats: Readonly<Record<string, number>>;
  /** By scope ('all', a species): the rating shown before and after (none: not rated). */
  readonly ratings: Readonly<Record<string, { before: number; after: number }>>;
}

/** A match as kept: its room, whether rated, when, its map, its players. */
export interface MatchRecordRow {
  readonly id: number;
  readonly code: string;
  readonly ranked: boolean;
  readonly started: number;
  readonly ended: number;
  readonly scenario: string;
  readonly players: readonly PlayerRecord[];
}

/** A row of the rankings. */
export interface RankRow {
  readonly user: number;
  readonly name: string;
  readonly rating: number;
  readonly rd: number;
  /** The rating shown: less its deviation, so many times. */
  readonly shown: number;
  readonly games: number;
  readonly wins: number;
}

/** What a one-time link is for: to confirm an email, or to set a new password. */
export type LinkKind = 'confirm' | 'reset';

/**
 * What the server keeps, behind one interface: accounts, their sessions, their profiles, and one-time links. `SqliteStore`
 * keeps them in one file (Node's own SQLite); another store (PostgreSQL) can take its place without the rest changing.
 * Tokens (sessions, links) are kept only as their hashes: a copy of the file signs nobody in.
 */
export interface Store extends ConfigStore {
  /** Make an account an admin, or not (by its name). False: no such account. */
  setAdmin(name: string, on: boolean): boolean;
  /** A new account (`pass`: its password's hash, none for one made by Discord). Null: the name, or the email, is taken. */
  createUser(name: string, email: string | null, pass: string | null, discord: string | null, now: number): User | null;
  /** An account by its name (any case), with its password's hash. */
  userByName(name: string): (User & { readonly pass: string | null }) | null;
  userByEmail(email: string): User | null;
  userById(id: number): User | null;
  userByDiscord(discord: string): User | null;
  setConfirmed(user: number): void;
  setPassword(user: number, pass: string): void;
  /** A new session for a user, good till `expires` (ms): its token. */
  newSession(user: number, expires: number): string;
  /** Whose session `token` is, if it is good at `now`. */
  session(token: string, now: number): number | null;
  endSession(token: string): void;
  /** Every session of a user ended (its password changed). */
  endSessions(user: number): void;
  /** A one-time link for a user, good till `expires`: its token (`back`: the game's address to go back to). */
  newLink(user: number, kind: LinkKind, back: string, expires: number): string;
  /** A link's user and where it goes back to, if it is good at `now` and of that kind; it is used up. */
  useLink(token: string, kind: LinkKind, now: number): { user: number; back: string } | null;
  profile(user: number): Profile;
  setProfile(user: number, p: Profile): void;
  /** A user's experience with a species (0: none yet). */
  xpOf(user: number, species: string): number;
  addXp(user: number, species: string, xp: number): void;
  /** A user's rating in a scope ('all', or a species), if it has one. */
  rating(user: number, scope: string): Kept | null;
  setRating(user: number, scope: string, r: Kept): void;
  /** Rated games two accounts played against each other on a day (days since 1970). */
  pairGames(a: number, b: number, day: number): number;
  addPairGame(a: number, b: number, day: number): void;
  /** A match ended: kept, with its setup and inputs (JSON). Its id. */
  addMatch(m: Omit<MatchRecordRow, 'id'>, setup: string, inputs: string): number;
  matchById(id: number): MatchRecordRow | null;
  /** A user's last matches, the latest first. */
  matchesOf(user: number, limit: number): MatchRecordRow[];
  /** A player's daily or weekly goals for a period (`d<day>`, `w<week>`), by slot; one set in its slot. */
  goalSlots(user: number, period: string): string[];
  setGoalSlot(user: number, period: string, slot: number, goal: string): void;
  /** How far a goal is (its key: a period's goal, or a goal for good), and when it was done (null: not yet). */
  goalProgress(user: number, key: string): { value: number; done: number | null };
  setGoalProgress(user: number, key: string, value: number, done: number | null): void;
  /** Daily goals swapped on a day. */
  rerolls(user: number, day: number): number;
  addReroll(user: number, day: number): void;
  /** Titles, badges and colours a player owns, and the one of each it shows. */
  rewardsOf(user: number): { kind: string; id: string; got: number }[];
  giveReward(user: number, kind: string, id: string, now: number): void;
  /** Boons a player has, and the games each has left. */
  boonsOf(user: number): { id: string; games: number }[];
  addBoon(user: number, id: string, games: number): void;
  /** A game played with its boons: each has one less (gone at none). */
  spendBoons(user: number): void;
  /** The rankings of a scope: those with minGames or more, by their shown rating (rating less spread deviations). */
  rankings(scope: string, minGames: number, spread: number, offset: number, limit: number): RankRow[];
  /** Where a user stands in them (1: first), if listed. */
  rankOf(user: number, scope: string, minGames: number, spread: number): number | null;
  close(): void;
}

/** What is kept of a token: its hash. */
const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');

/** The store in one SQLite file (`:memory:` for tests). */
export class SqliteStore implements Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        pass TEXT,
        discord TEXT UNIQUE,
        created INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user INTEGER NOT NULL REFERENCES users(id),
        expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS profiles (
        user INTEGER PRIMARY KEY REFERENCES users(id),
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS growth (
        user INTEGER NOT NULL REFERENCES users(id),
        species TEXT NOT NULL,
        xp INTEGER NOT NULL,
        PRIMARY KEY (user, species)
      );
      CREATE TABLE IF NOT EXISTS ratings (
        user INTEGER NOT NULL REFERENCES users(id),
        scope TEXT NOT NULL,
        rating REAL NOT NULL, rd REAL NOT NULL, vol REAL NOT NULL,
        games INTEGER NOT NULL, wins INTEGER NOT NULL, last INTEGER NOT NULL,
        PRIMARY KEY (user, scope)
      );
      CREATE TABLE IF NOT EXISTS pair_days (
        a INTEGER NOT NULL, b INTEGER NOT NULL, day INTEGER NOT NULL, n INTEGER NOT NULL,
        PRIMARY KEY (a, b, day)
      );
      CREATE TABLE IF NOT EXISTS matches (
        id INTEGER PRIMARY KEY,
        code TEXT NOT NULL, ranked INTEGER NOT NULL, started INTEGER NOT NULL, ended INTEGER NOT NULL,
        scenario TEXT NOT NULL, setup TEXT NOT NULL, inputs TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS match_players (
        match INTEGER NOT NULL REFERENCES matches(id),
        seat INTEGER NOT NULL, user INTEGER, name TEXT NOT NULL, species TEXT NOT NULL,
        place INTEGER NOT NULL, left INTEGER NOT NULL, stats TEXT NOT NULL, ratings TEXT NOT NULL,
        PRIMARY KEY (match, seat)
      );
      CREATE INDEX IF NOT EXISTS match_players_user ON match_players(user, match);
      CREATE TABLE IF NOT EXISTS settings (
        id TEXT PRIMARY KEY,
        value REAL NOT NULL
      );
      CREATE TABLE IF NOT EXISTS goal_slots (
        user INTEGER NOT NULL REFERENCES users(id), period TEXT NOT NULL, slot INTEGER NOT NULL, goal TEXT NOT NULL,
        PRIMARY KEY (user, period, slot)
      );
      CREATE TABLE IF NOT EXISTS goal_progress (
        user INTEGER NOT NULL REFERENCES users(id), key TEXT NOT NULL, value INTEGER NOT NULL, done INTEGER,
        PRIMARY KEY (user, key)
      );
      CREATE TABLE IF NOT EXISTS rerolls (
        user INTEGER NOT NULL REFERENCES users(id), day INTEGER NOT NULL, n INTEGER NOT NULL,
        PRIMARY KEY (user, day)
      );
      CREATE TABLE IF NOT EXISTS rewards (
        user INTEGER NOT NULL REFERENCES users(id), kind TEXT NOT NULL, id TEXT NOT NULL, got INTEGER NOT NULL,
        PRIMARY KEY (user, kind, id)
      );
      CREATE TABLE IF NOT EXISTS boons (
        user INTEGER NOT NULL REFERENCES users(id), id TEXT NOT NULL, games INTEGER NOT NULL,
        PRIMARY KEY (user, id)
      );
      CREATE TABLE IF NOT EXISTS links (
        token TEXT PRIMARY KEY,
        user INTEGER NOT NULL REFERENCES users(id),
        kind TEXT NOT NULL,
        back TEXT NOT NULL,
        expires INTEGER NOT NULL
      );
    `);
    // (a file made before accounts had emails: they come in, none confirmed but Discord's)
    const cols = (this.db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes('email')) {
      this.db.exec('ALTER TABLE users ADD COLUMN email TEXT; ALTER TABLE users ADD COLUMN confirmed INTEGER NOT NULL DEFAULT 0;');
      this.db.exec('UPDATE users SET confirmed = 1 WHERE discord IS NOT NULL;');
    }
    if (!(this.db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).some((c) => c.name === 'admin')) this.db.exec('ALTER TABLE users ADD COLUMN admin INTEGER NOT NULL DEFAULT 0;');
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(email);');
  }

  setAdmin(name: string, on: boolean): boolean {
    return Number(this.db.prepare('UPDATE users SET admin = ? WHERE name = ? COLLATE NOCASE').run(on ? 1 : 0, name).changes) > 0;
  }

  configValues(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.db.prepare('SELECT id, value FROM settings').all() as { id: string; value: number }[]) out[r.id] = Number(r.value);
    return out;
  }

  setConfigValue(id: string, value: number | null): void {
    if (value === null) this.db.prepare('DELETE FROM settings WHERE id = ?').run(id);
    else this.db.prepare('INSERT INTO settings (id, value) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value').run(id, value);
  }

  createUser(name: string, email: string | null, pass: string | null, discord: string | null, now: number): User | null {
    if (this.userByName(name) || (email && this.userByEmail(email))) return null;
    const confirmed = discord !== null;
    const r = this.db.prepare('INSERT INTO users (name, email, pass, discord, created, confirmed) VALUES (?, ?, ?, ?, ?, ?)').run(name, email, pass, discord, now, confirmed ? 1 : 0);
    return { id: Number(r.lastInsertRowid), name, created: now, discord, email, confirmed, admin: false };
  }

  userByName(name: string): (User & { pass: string | null }) | null {
    const r = this.db.prepare(`SELECT ${COLS} FROM users WHERE name = ? COLLATE NOCASE`).get(name) as Row | undefined;
    return r ? { ...user(r), pass: r.pass } : null;
  }

  userByEmail(email: string): User | null {
    const r = this.db.prepare(`SELECT ${COLS} FROM users WHERE email = ?`).get(email) as Row | undefined;
    return r ? user(r) : null;
  }

  userById(id: number): User | null {
    const r = this.db.prepare(`SELECT ${COLS} FROM users WHERE id = ?`).get(id) as Row | undefined;
    return r ? user(r) : null;
  }

  userByDiscord(discord: string): User | null {
    const r = this.db.prepare(`SELECT ${COLS} FROM users WHERE discord = ?`).get(discord) as Row | undefined;
    return r ? user(r) : null;
  }

  setConfirmed(u: number): void {
    this.db.prepare('UPDATE users SET confirmed = 1 WHERE id = ?').run(u);
  }

  setPassword(u: number, pass: string): void {
    this.db.prepare('UPDATE users SET pass = ? WHERE id = ?').run(pass, u);
  }

  newSession(u: number, expires: number): string {
    const token = randomBytes(24).toString('base64url');
    this.db.prepare('INSERT INTO sessions (token, user, expires) VALUES (?, ?, ?)').run(hashOf(token), u, expires);
    return token;
  }

  session(token: string, now: number): number | null {
    const r = this.db.prepare('SELECT user, expires FROM sessions WHERE token = ?').get(hashOf(token)) as { user: number; expires: number } | undefined;
    if (!r) return null;
    if (r.expires <= now) {
      this.endSession(token);
      return null;
    }
    return Number(r.user);
  }

  endSession(token: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(hashOf(token));
  }

  endSessions(u: number): void {
    this.db.prepare('DELETE FROM sessions WHERE user = ?').run(u);
  }

  newLink(u: number, kind: LinkKind, back: string, expires: number): string {
    const token = randomBytes(24).toString('base64url');
    // (one link of a kind at a time: a new one does away with the last)
    this.db.prepare('DELETE FROM links WHERE user = ? AND kind = ?').run(u, kind);
    this.db.prepare('INSERT INTO links (token, user, kind, back, expires) VALUES (?, ?, ?, ?, ?)').run(hashOf(token), u, kind, back, expires);
    return token;
  }

  useLink(token: string, kind: LinkKind, now: number): { user: number; back: string } | null {
    const h = hashOf(token);
    const r = this.db.prepare('SELECT user, kind, back, expires FROM links WHERE token = ?').get(h) as { user: number; kind: string; back: string; expires: number } | undefined;
    if (!r || r.kind !== kind) return null;
    this.db.prepare('DELETE FROM links WHERE token = ?').run(h);
    return r.expires > now ? { user: Number(r.user), back: r.back } : null;
  }

  profile(u: number): Profile {
    const r = this.db.prepare('SELECT json FROM profiles WHERE user = ?').get(u) as { json: string } | undefined;
    return r ? (JSON.parse(r.json) as Profile) : EMPTY_PROFILE;
  }

  setProfile(u: number, p: Profile): void {
    this.db.prepare('INSERT INTO profiles (user, json) VALUES (?, ?) ON CONFLICT(user) DO UPDATE SET json = excluded.json').run(u, JSON.stringify(p));
  }

  xpOf(u: number, species: string): number {
    const r = this.db.prepare('SELECT xp FROM growth WHERE user = ? AND species = ?').get(u, species) as { xp: number } | undefined;
    return r ? Number(r.xp) : 0;
  }

  addXp(u: number, species: string, xp: number): void {
    this.db.prepare('INSERT INTO growth (user, species, xp) VALUES (?, ?, ?) ON CONFLICT(user, species) DO UPDATE SET xp = xp + excluded.xp').run(u, species, xp);
  }

  rating(u: number, scope: string): Kept | null {
    const r = this.db.prepare('SELECT rating, rd, vol, games, wins, last FROM ratings WHERE user = ? AND scope = ?').get(u, scope) as Record<string, number> | undefined;
    return r ? { rating: Number(r.rating), rd: Number(r.rd), vol: Number(r.vol), games: Number(r.games), wins: Number(r.wins), last: Number(r.last) } : null;
  }

  setRating(u: number, scope: string, r: Kept): void {
    this.db
      .prepare('INSERT INTO ratings (user, scope, rating, rd, vol, games, wins, last) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user, scope) DO UPDATE SET rating = excluded.rating, rd = excluded.rd, vol = excluded.vol, games = excluded.games, wins = excluded.wins, last = excluded.last')
      .run(u, scope, r.rating, r.rd, r.vol, r.games, r.wins, r.last);
  }

  pairGames(a: number, b: number, day: number): number {
    const r = this.db.prepare('SELECT n FROM pair_days WHERE a = ? AND b = ? AND day = ?').get(Math.min(a, b), Math.max(a, b), day) as { n: number } | undefined;
    return r ? Number(r.n) : 0;
  }

  addPairGame(a: number, b: number, day: number): void {
    this.db.prepare('INSERT INTO pair_days (a, b, day, n) VALUES (?, ?, ?, 1) ON CONFLICT(a, b, day) DO UPDATE SET n = n + 1').run(Math.min(a, b), Math.max(a, b), day);
  }

  addMatch(m: Omit<MatchRecordRow, 'id'>, setup: string, inputs: string): number {
    const r = this.db.prepare('INSERT INTO matches (code, ranked, started, ended, scenario, setup, inputs) VALUES (?, ?, ?, ?, ?, ?, ?)').run(m.code, m.ranked ? 1 : 0, m.started, m.ended, m.scenario, setup, inputs);
    const id = Number(r.lastInsertRowid);
    const add = this.db.prepare('INSERT INTO match_players (match, seat, user, name, species, place, left, stats, ratings) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const p of m.players) add.run(id, p.seat, p.user, p.name, p.species, p.place, p.left ? 1 : 0, JSON.stringify(p.stats), JSON.stringify(p.ratings));
    return id;
  }

  matchById(id: number): MatchRecordRow | null {
    const m = this.db.prepare('SELECT id, code, ranked, started, ended, scenario FROM matches WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!m) return null;
    const players = (this.db.prepare('SELECT seat, user, name, species, place, left, stats, ratings FROM match_players WHERE match = ? ORDER BY seat').all(id) as Record<string, unknown>[]).map((p) => ({
      seat: Number(p.seat),
      user: p.user === null ? null : Number(p.user),
      name: String(p.name),
      species: String(p.species),
      place: Number(p.place),
      left: Number(p.left) === 1,
      stats: JSON.parse(String(p.stats)) as Record<string, number>,
      ratings: JSON.parse(String(p.ratings)) as PlayerRecord['ratings'],
    }));
    return { id: Number(m.id), code: String(m.code), ranked: Number(m.ranked) === 1, started: Number(m.started), ended: Number(m.ended), scenario: String(m.scenario), players };
  }

  matchesOf(u: number, limit: number): MatchRecordRow[] {
    const ids = this.db.prepare('SELECT match FROM match_players WHERE user = ? ORDER BY match DESC LIMIT ?').all(u, limit) as { match: number }[];
    return ids.map((r) => this.matchById(Number(r.match))).filter((m): m is MatchRecordRow => m !== null);
  }

  goalSlots(u: number, period: string): string[] {
    return (this.db.prepare('SELECT goal FROM goal_slots WHERE user = ? AND period = ? ORDER BY slot').all(u, period) as { goal: string }[]).map((r) => String(r.goal));
  }

  setGoalSlot(u: number, period: string, slot: number, goal: string): void {
    this.db.prepare('INSERT INTO goal_slots (user, period, slot, goal) VALUES (?, ?, ?, ?) ON CONFLICT(user, period, slot) DO UPDATE SET goal = excluded.goal').run(u, period, slot, goal);
  }

  goalProgress(u: number, key: string): { value: number; done: number | null } {
    const r = this.db.prepare('SELECT value, done FROM goal_progress WHERE user = ? AND key = ?').get(u, key) as { value: number; done: number | null } | undefined;
    return r ? { value: Number(r.value), done: r.done === null ? null : Number(r.done) } : { value: 0, done: null };
  }

  setGoalProgress(u: number, key: string, value: number, done: number | null): void {
    this.db.prepare('INSERT INTO goal_progress (user, key, value, done) VALUES (?, ?, ?, ?) ON CONFLICT(user, key) DO UPDATE SET value = excluded.value, done = excluded.done').run(u, key, value, done);
  }

  rerolls(u: number, day: number): number {
    const r = this.db.prepare('SELECT n FROM rerolls WHERE user = ? AND day = ?').get(u, day) as { n: number } | undefined;
    return r ? Number(r.n) : 0;
  }

  addReroll(u: number, day: number): void {
    this.db.prepare('INSERT INTO rerolls (user, day, n) VALUES (?, ?, 1) ON CONFLICT(user, day) DO UPDATE SET n = n + 1').run(u, day);
  }

  rewardsOf(u: number): { kind: string; id: string; got: number }[] {
    return (this.db.prepare('SELECT kind, id, got FROM rewards WHERE user = ? ORDER BY got').all(u) as Record<string, unknown>[]).map((r) => ({ kind: String(r.kind), id: String(r.id), got: Number(r.got) }));
  }

  giveReward(u: number, kind: string, id: string, now: number): void {
    this.db.prepare('INSERT OR IGNORE INTO rewards (user, kind, id, got) VALUES (?, ?, ?, ?)').run(u, kind, id, now);
  }

  boonsOf(u: number): { id: string; games: number }[] {
    return (this.db.prepare('SELECT id, games FROM boons WHERE user = ? AND games > 0 ORDER BY id').all(u) as Record<string, unknown>[]).map((r) => ({ id: String(r.id), games: Number(r.games) }));
  }

  addBoon(u: number, id: string, games: number): void {
    this.db.prepare('INSERT INTO boons (user, id, games) VALUES (?, ?, ?) ON CONFLICT(user, id) DO UPDATE SET games = games + excluded.games').run(u, id, games);
  }

  spendBoons(u: number): void {
    this.db.prepare('UPDATE boons SET games = games - 1 WHERE user = ? AND games > 0').run(u);
    this.db.prepare('DELETE FROM boons WHERE user = ? AND games <= 0').run(u);
  }

  rankings(scope: string, minGames: number, spread: number, offset: number, limit: number): RankRow[] {
    const rows = this.db
      .prepare('SELECT r.user, u.name, r.rating, r.rd, r.games, r.wins, r.rating - ? * r.rd AS shown FROM ratings r JOIN users u ON u.id = r.user WHERE r.scope = ? AND r.games >= ? ORDER BY shown DESC, r.games DESC, u.id LIMIT ? OFFSET ?')
      .all(spread, scope, minGames, limit, offset) as Record<string, unknown>[];
    return rows.map((r) => ({ user: Number(r.user), name: String(r.name), rating: Number(r.rating), rd: Number(r.rd), shown: Number(r.shown), games: Number(r.games), wins: Number(r.wins) }));
  }

  rankOf(u: number, scope: string, minGames: number, spread: number): number | null {
    const me = this.rating(u, scope);
    if (!me || me.games < minGames) return null;
    const shown = me.rating - spread * me.rd;
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM ratings WHERE scope = ? AND games >= ? AND rating - ? * rd > ?').get(scope, minGames, spread, shown) as { n: number };
    return Number(r.n) + 1;
  }

  close(): void {
    this.db.close();
  }
}

const COLS = 'id, name, pass, discord, created, email, confirmed, admin';
interface Row {
  id: number;
  name: string;
  pass: string | null;
  discord: string | null;
  created: number;
  email: string | null;
  confirmed: number;
  admin: number;
}
const user = (r: Row): User => ({ id: Number(r.id), name: r.name, created: Number(r.created), discord: r.discord ?? null, email: r.email ?? null, confirmed: Number(r.confirmed) === 1, admin: Number(r.admin) === 1 });
