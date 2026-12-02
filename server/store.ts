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
}

export const EMPTY_PROFILE: Profile = Object.freeze({ teams: Object.freeze({}) });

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
      CREATE TABLE IF NOT EXISTS settings (
        id TEXT PRIMARY KEY,
        value REAL NOT NULL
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
