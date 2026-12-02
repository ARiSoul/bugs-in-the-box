import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

/** A player's account, as the server keeps it (never with its password). */
export interface User {
  readonly id: number;
  readonly name: string;
  /** When it was made (ms). */
  readonly created: number;
  /** Its Discord account, if it signed in with one (Discord's id). */
  readonly discord: string | null;
}

/** What a player shows of themselves: the names they give their bugs, by species (in the order their team takes them). */
export interface Profile {
  readonly teams: Readonly<Record<string, readonly string[]>>;
}

export const EMPTY_PROFILE: Profile = Object.freeze({ teams: Object.freeze({}) });

/**
 * What the server keeps, behind one interface: accounts, their sessions, their profiles. `SqliteStore` keeps them in one
 * file (Node's own SQLite); another store (PostgreSQL) can take its place without the rest of the server changing.
 */
export interface Store {
  /** A new account (`pass`: its password's hash, none for one made by Discord). Null: the name is taken. */
  createUser(name: string, pass: string | null, discord: string | null, now: number): User | null;
  /** An account by its name (any case), with its password's hash. */
  userByName(name: string): (User & { readonly pass: string | null }) | null;
  userById(id: number): User | null;
  userByDiscord(discord: string): User | null;
  /** A new session for a user, good till `expires` (ms): its token. */
  newSession(user: number, expires: number): string;
  /** Whose session `token` is, if it is good at `now`. */
  session(token: string, now: number): number | null;
  endSession(token: string): void;
  profile(user: number): Profile;
  setProfile(user: number, p: Profile): void;
  close(): void;
}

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
    `);
  }

  createUser(name: string, pass: string | null, discord: string | null, now: number): User | null {
    if (this.userByName(name)) return null;
    const r = this.db.prepare('INSERT INTO users (name, pass, discord, created) VALUES (?, ?, ?, ?)').run(name, pass, discord, now);
    return { id: Number(r.lastInsertRowid), name, created: now, discord };
  }

  userByName(name: string): (User & { pass: string | null }) | null {
    const r = this.db.prepare('SELECT id, name, pass, discord, created FROM users WHERE name = ? COLLATE NOCASE').get(name) as Row | undefined;
    return r ? { ...user(r), pass: r.pass } : null;
  }

  userById(id: number): User | null {
    const r = this.db.prepare('SELECT id, name, pass, discord, created FROM users WHERE id = ?').get(id) as Row | undefined;
    return r ? user(r) : null;
  }

  userByDiscord(discord: string): User | null {
    const r = this.db.prepare('SELECT id, name, pass, discord, created FROM users WHERE discord = ?').get(discord) as Row | undefined;
    return r ? user(r) : null;
  }

  newSession(u: number, expires: number): string {
    const token = randomBytes(24).toString('base64url');
    this.db.prepare('INSERT INTO sessions (token, user, expires) VALUES (?, ?, ?)').run(token, u, expires);
    return token;
  }

  session(token: string, now: number): number | null {
    const r = this.db.prepare('SELECT user, expires FROM sessions WHERE token = ?').get(token) as { user: number; expires: number } | undefined;
    if (!r) return null;
    if (r.expires <= now) {
      this.endSession(token);
      return null;
    }
    return Number(r.user);
  }

  endSession(token: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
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

interface Row {
  id: number;
  name: string;
  pass: string | null;
  discord: string | null;
  created: number;
}
const user = (r: Row): User => ({ id: Number(r.id), name: r.name, created: Number(r.created), discord: r.discord ?? null });
