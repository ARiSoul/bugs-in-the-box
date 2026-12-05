import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { ConfigStore } from './config';
import { hasBadWord, isReserved, nameKey, spareKey } from './names';

/** A session lasts this long (ms); used within its last `SESSION_SLIDE_MS`, it lasts that long again (§11.1). */
export const SESSION_MS = 30 * 24 * 3600 * 1000;
export const SESSION_SLIDE_MS = 15 * 24 * 3600 * 1000;
/** The name a deleted account's rows in kept matches carry (§11.7). */
const DAY_MS = 24 * 3600 * 1000;
export const DELETED_NAME = 'Deleted player';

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
  /** What it chose for the friends' side: to appear offline to its friends, and who may invite it (none: its friends). */
  readonly prefs?: Prefs;
}

export interface Prefs {
  readonly offline?: boolean;
  readonly invites?: 'friends' | 'nobody';
}

/** A friendship, as one of the two sees it: its id (what the two are told it by), the other account, since when. */
export interface FriendRow {
  readonly id: number;
  readonly user: number;
  readonly since: number;
}

/**
 * A friend request as kept: who sent it, and to whom: an account (by its name), or the keyed hash of an email (never
 * the email, and never the account it may be of: that is looked up when a list is read). `declined`: when it was
 * answered no, or dropped (the sender is never told; it keeps the pair from asking again till it expires).
 */
export interface RequestRow {
  readonly id: number;
  readonly from: number;
  readonly to: number | null;
  readonly hash: string | null;
  readonly byEmail: boolean;
  readonly created: number;
  readonly expires: number;
  readonly declined: number | null;
  /** Its sender took it back after it was declined: it stays (the pair may not ask again till it ends), out of the sender's list. */
  readonly cancelled: boolean;
}

/** A report as kept (§11.4): who made it, about whom (the account, if the name is one's), where, why; whether an admin dealt with it. */
export interface ReportRow {
  readonly id: number;
  readonly by: number;
  readonly about: number | null;
  readonly aboutName: string;
  readonly room: string;
  readonly match: number | null;
  readonly reason: string;
  readonly created: number;
  readonly handled: boolean;
}

/** What marks a kept password as reset by an admin: what follows it is the password that signs in no more. */
export const PASS_RESET = 'reset:';

/** Whether a kept password is one an admin reset, and the password it was (null: it is not). */
export const passwordReset = (kept: string | null): string | null => (kept !== null && kept.startsWith(PASS_RESET) ? kept.slice(PASS_RESET.length) : null);

/**
 * What an admin did, as kept (the history): who, when, what (JSON: `AdminWhat` of `src/net/admin.ts`), the account it
 * was done to (if one: its names are not shown once it is deleted), and the entry that undid it (null: it stands).
 */
export interface AdminLogRow {
  readonly id: number;
  readonly at: number;
  readonly by: number;
  readonly target: number | null;
  readonly what: string;
  readonly undone: number | null;
}

/** A ban as kept: the account, till when (null: for good), why, which admin, since when. */
export interface BanRow {
  readonly user: number;
  readonly until: number | null;
  readonly reason: string;
  readonly by: number;
  readonly created: number;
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
  /** A new account (`pass`: its password's hash, none for one made by Discord). Null: the name (by its key, D48), or the email, is taken. */
  createUser(name: string, email: string | null, pass: string | null, discord: string | null, now: number): User | null;
  /** An account by its name (any case), with its password's hash. */
  userByName(name: string): (User & { readonly pass: string | null }) | null;
  /** The account a name reads as (D48: by its folded key), if any: "ana l" finds "Ana_1". */
  userByKey(name: string): User | null;
  /** An account takes another name (an admin's doing): in its kept matches too. False: the name reads as another account's. */
  renameUser(user: number, name: string): boolean;
  /** Accounts whose name reads as an older account's (a file made before keys): for an admin to rename. */
  nameClashes(): User[];
  /**
   * An account is deleted (§11.7): its email, password, sessions, links, profile, experience, goals, rewards, boons,
   * friends, requests (`hash`: those sent to its email too), blocks, ratings and bans go, and the reports about it;
   * its rows in kept matches keep their result under the name "Deleted player". Its number stays, with nothing by it.
   */
  deleteUser(user: number, hash: string | null, now: number): void;
  /** What is kept of an account, table by table as rows (never a token, never a password): for its owner (§11.7). */
  keptOf(user: number): Record<string, unknown[]>;
  userByEmail(email: string): User | null;
  userById(id: number): User | null;
  userByDiscord(discord: string): User | null;
  setConfirmed(user: number): void;
  setPassword(user: number, pass: string): void;
  /** A new session for a user, good till `expires` (ms): its token. */
  newSession(user: number, expires: number): string;
  /** Whose session `token` is, if it is good at `now`. Used within its last 15 days, it is good for 30 more (§11.1). */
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
  // ---- friends, requests, blocks, reports (docs/ONLINE_PLAN.md, §7 and §10.9)
  /** An account's friends. */
  friendsOf(user: number): FriendRow[];
  /** The friendship of two accounts (its id), if they are friends. */
  friendship(a: number, b: number): number | null;
  /** Two accounts become friends (they stay so if they were): the friendship's id. */
  addFriend(a: number, b: number, now: number): number;
  removeFriend(a: number, b: number): void;
  /**
   * A request is kept: one from an account to an account, or to an email's hash, at most (asked again, it is the same
   * row: its dates move on, unless it was declined, which stays as it is). Its id.
   */
  putRequest(from: number, to: number | null, hash: string | null, now: number, expires: number): number;
  requestById(id: number): RequestRow | null;
  /** The requests an account sent that still wait at `now` (the declined too: their sender is not told). */
  requestsFrom(user: number, now: number): RequestRow[];
  /** The requests to an account, or to an email's hash (null: none), that wait at `now` and were not declined. */
  requestsTo(user: number, hash: string | null, now: number): RequestRow[];
  /** A request is answered no, or dropped: it stays, declined, till `expires`. */
  declineRequest(id: number, now: number, expires: number): void;
  /** A request is out of its sender's list and stays as it is otherwise (asked again, it is back in the list). */
  hideRequest(id: number, now: number): void;
  deleteRequest(id: number): void;
  /** The accounts an account blocks, the newest first. */
  blocksOf(user: number): { user: number; since: number }[];
  /** Whether `user` blocks `other` (one way). */
  blocks(user: number, other: number): boolean;
  setBlock(user: number, other: number, on: boolean, now: number): void;
  /** A report is kept (one from an account about a name in a room and match: made again, it is the same one). */
  addReport(r: Omit<ReportRow, 'id' | 'handled'>): void;
  reports(limit: number): ReportRow[];
  reportById(id: number): ReportRow | null;
  /** The reports about an account, the newest first. */
  reportsAbout(user: number, limit: number): ReportRow[];
  /** An admin dealt with a report (or not, after all). False: no such report. */
  setReportHandled(id: number, on: boolean): boolean;
  /** The accounts that `least` or more different accounts reported since `since`, in reports not dealt with: the most reported first. */
  reportedOften(since: number, least: number): { user: number; by: number }[];
  /** A ban (one an account: a new one takes the last one's place). `until` null: for good. */
  setBan(user: number, until: number | null, reason: string, by: number, now: number): void;
  endBan(user: number): void;
  /** An account's ban, if it holds at `now`. */
  banOf(user: number, now: number): BanRow | null;
  bans(now: number): BanRow[];
  /** What an admin did is written down; its id. */
  addAdminLog(e: Omit<AdminLogRow, 'id' | 'undone'>): number;
  /** The history, the newest first. */
  adminLog(offset: number, limit: number): AdminLogRow[];
  adminLogCount(): number;
  adminLogById(id: number): AdminLogRow | null;
  /** Whether `by` wrote this very entry (`what`, about `target`) since `since`. */
  adminLogHas(by: number, target: number | null, what: string, since: number): boolean;
  /** The last entry `by` wrote since `since` whose text begins with `start` (null: none). */
  adminLogLast(by: number, start: string, since: number): AdminLogRow | null;
  /** An entry's text is another (an entry that counts: the searches of its time). */
  setAdminLogWhat(id: number, what: string): void;
  /**
   * The accounts whose name or email holds `text` (lower case; its `%`, `_` and `\` are letters like any other), `limit`
   * at most: those that are it whole first, then those that begin with it, then the rest; by name. With when each was
   * last on the online side. No index helps a search by a part: every account's name and email are read.
   */
  findUsers(text: string, limit: number): (User & { seen: number | null })[];
  /**
   * The accounts counted (deleted ones are not): `seen[i]`, how many were last on the online side at `since[i]` or
   * after (one that never was: made then or after); `days`, how many were made each UTC day from `from` on.
   */
  countUsers(since: readonly number[], from: number): { total: number; confirmed: number; discord: number; never: number; seen: number[]; days: { day: number; n: number }[] };
  /**
   * An account's password is reset: the one it has signs in no more (it is kept, marked, only to know its owner by:
   * `passwordReset`); a new one is set as any is. False: it has none (made by Discord), or it is reset already.
   */
  resetPassword(user: number): boolean;
  /** An entry was undone, by the entry `by`. */
  setAdminLogUndone(id: number, by: number): void;
  /** An account left a ranked match (§11.4). */
  rankedLeft(user: number, at: number): void;
  /** When an account left ranked matches, from `since` on, the oldest first. */
  rankedLeaves(user: number, since: number): number[];
  /**
   * What is out of date goes (§10.8): sessions, links, requests and bans whose time is over, and the ranked leaves of
   * the days before `now`'s (UTC). How many rows went.
   */
  sweep(now: number): number;
  /** When an account was last on the online side (null: never). */
  seenOf(user: number): number | null;
  setSeen(user: number, now: number): void;
  /** A secret of the server's own, made once and kept (the key the emails of friend requests are hashed with). */
  secret(id: string): string;
  close(): void;
}

/** What is kept of a token: its hash. */
const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');

/** The store in one SQLite file (`:memory:` for tests). */
export class SqliteStore implements Store {
  private readonly db: DatabaseSync;
  /** What bringing an older file up to date found, for the server's log (names that clash, names the lists refuse now). */
  readonly notes: string[] = [];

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
    // (friends, requests, blocks and reports: new tables, made where they are missing; a file made before them is
    // carried over as it is, its accounts with no friends yet; `seen` comes into `users` as the other columns did)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS friends (
        id INTEGER PRIMARY KEY,
        a INTEGER NOT NULL REFERENCES users(id), b INTEGER NOT NULL REFERENCES users(id), since INTEGER NOT NULL,
        UNIQUE (a, b), CHECK (a < b)
      );
      CREATE INDEX IF NOT EXISTS friends_b ON friends(b);
      CREATE TABLE IF NOT EXISTS friend_requests (
        id INTEGER PRIMARY KEY,
        from_user INTEGER NOT NULL REFERENCES users(id),
        to_user INTEGER REFERENCES users(id),
        to_email_hash TEXT,
        by_email INTEGER NOT NULL,
        created INTEGER NOT NULL, expires INTEGER NOT NULL,
        declined INTEGER
      );
      CREATE UNIQUE INDEX IF NOT EXISTS friend_requests_user ON friend_requests(from_user, to_user) WHERE to_user IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS friend_requests_hash ON friend_requests(from_user, to_email_hash) WHERE to_email_hash IS NOT NULL;
      CREATE INDEX IF NOT EXISTS friend_requests_to ON friend_requests(to_user);
      CREATE INDEX IF NOT EXISTS friend_requests_to_hash ON friend_requests(to_email_hash);
      CREATE TABLE IF NOT EXISTS blocks (
        user INTEGER NOT NULL REFERENCES users(id), blocked INTEGER NOT NULL REFERENCES users(id), since INTEGER NOT NULL,
        PRIMARY KEY (user, blocked)
      );
      CREATE TABLE IF NOT EXISTS reports (
        id INTEGER PRIMARY KEY,
        by_user INTEGER NOT NULL REFERENCES users(id), about_user INTEGER, about_name TEXT NOT NULL,
        room TEXT NOT NULL, match INTEGER, reason TEXT NOT NULL, created INTEGER NOT NULL, handled INTEGER NOT NULL DEFAULT 0
      );
      CREATE UNIQUE INDEX IF NOT EXISTS reports_one ON reports(by_user, about_name COLLATE NOCASE, room, IFNULL(match, 0));
      CREATE TABLE IF NOT EXISTS secrets (
        id TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    if (!(this.db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).some((c) => c.name === 'seen')) this.db.exec('ALTER TABLE users ADD COLUMN seen INTEGER;');
    if (!(this.db.prepare('PRAGMA table_info(friend_requests)').all() as { name: string }[]).some((c) => c.name === 'cancelled')) this.db.exec('ALTER TABLE friend_requests ADD COLUMN cancelled INTEGER;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bans (
        user INTEGER PRIMARY KEY REFERENCES users(id),
        until INTEGER, reason TEXT NOT NULL, by INTEGER NOT NULL, created INTEGER NOT NULL
      );
    `);
    // (the ranked leaves of the day, §11.4: kept here, so a restart does not forgive them)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ranked_leaves (
        user INTEGER NOT NULL REFERENCES users(id), at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ranked_leaves_user ON ranked_leaves (user, at);
    `);
    // (what admins did, for the admin page's history and its undo)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS admin_log (
        id INTEGER PRIMARY KEY,
        at INTEGER NOT NULL, by INTEGER NOT NULL, target INTEGER, what TEXT NOT NULL, undone INTEGER
      );
    `);
    this.keys();
  }

  addAdminLog(e: Omit<AdminLogRow, 'id' | 'undone'>): number {
    return Number(this.db.prepare('INSERT INTO admin_log (at, by, target, what) VALUES (?, ?, ?, ?)').run(e.at, e.by, e.target, e.what).lastInsertRowid);
  }

  adminLog(offset: number, limit: number): AdminLogRow[] {
    return (this.db.prepare('SELECT id, at, by, target, what, undone FROM admin_log ORDER BY id DESC LIMIT ? OFFSET ?').all(limit, offset) as Record<string, unknown>[]).map(logRow);
  }

  adminLogCount(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM admin_log').get() as { n: number }).n);
  }

  adminLogById(id: number): AdminLogRow | null {
    const r = this.db.prepare('SELECT id, at, by, target, what, undone FROM admin_log WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? logRow(r) : null;
  }

  adminLogHas(by: number, target: number | null, what: string, since: number): boolean {
    return this.db.prepare('SELECT 1 FROM admin_log WHERE by = ? AND target IS ? AND what = ? AND at >= ? LIMIT 1').get(by, target, what, since) !== undefined;
  }

  adminLogLast(by: number, start: string, since: number): AdminLogRow | null {
    const r = this.db.prepare("SELECT id, at, by, target, what, undone FROM admin_log WHERE by = ? AND at >= ? AND substr(what, 1, ?) = ? ORDER BY id DESC LIMIT 1").get(by, since, start.length, start) as Record<string, unknown> | undefined;
    return r ? logRow(r) : null;
  }

  setAdminLogWhat(id: number, what: string): void {
    this.db.prepare('UPDATE admin_log SET what = ? WHERE id = ?').run(what, id);
  }

  findUsers(text: string, limit: number): (User & { seen: number | null })[] {
    const part = text.replace(/[\\%_]/g, '\\$&');
    const rows = this.db
      .prepare(
        `SELECT ${COLS}, seen FROM users WHERE deleted IS NULL AND (name LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\')
         ORDER BY CASE WHEN lower(name) = ? OR email = ? THEN 0 WHEN name LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' THEN 1 ELSE 2 END, name COLLATE NOCASE LIMIT ?`,
      )
      .all(`%${part}%`, `%${part}%`, text, text, `${part}%`, `${part}%`, limit) as unknown as (Row & { seen: number | null })[];
    return rows.map((r) => ({ ...user(r), seen: r.seen === null ? null : Number(r.seen) }));
  }

  countUsers(since: readonly number[], from: number): { total: number; confirmed: number; discord: number; never: number; seen: number[]; days: { day: number; n: number }[] } {
    const sums = since.map((_, i) => `SUM(COALESCE(seen, created) >= ?) AS s${i}`).join(', ');
    const r = this.db.prepare(`SELECT COUNT(*) AS total, SUM(confirmed) AS confirmed, SUM(discord IS NOT NULL) AS discord, SUM(seen IS NULL) AS never${sums ? `, ${sums}` : ''} FROM users WHERE deleted IS NULL`).get(...since) as Record<string, number | null>;
    const days = this.db.prepare('SELECT created / 86400000 AS day, COUNT(*) AS n FROM users WHERE deleted IS NULL AND created >= ? GROUP BY day ORDER BY day').all(from) as { day: number; n: number }[];
    const n = (k: string): number => Number(r[k] ?? 0);
    return { total: n('total'), confirmed: n('confirmed'), discord: n('discord'), never: n('never'), seen: since.map((_, i) => n(`s${i}`)), days: days.map((d) => ({ day: Number(d.day) * 86_400_000, n: Number(d.n) })) };
  }

  resetPassword(u: number): boolean {
    return Number(this.db.prepare("UPDATE users SET pass = ? || pass WHERE id = ? AND deleted IS NULL AND pass IS NOT NULL AND substr(pass, 1, ?) <> ?").run(PASS_RESET, u, PASS_RESET.length, PASS_RESET).changes) > 0;
  }

  setAdminLogUndone(id: number, by: number): void {
    this.db.prepare('UPDATE admin_log SET undone = ? WHERE id = ?').run(by, id);
  }

  rankedLeft(user: number, at: number): void {
    this.db.prepare('INSERT INTO ranked_leaves (user, at) VALUES (?, ?)').run(user, at);
  }

  rankedLeaves(user: number, since: number): number[] {
    return (this.db.prepare('SELECT at FROM ranked_leaves WHERE user = ? AND at >= ? ORDER BY at').all(user, since) as { at: number }[]).map((r) => r.at);
  }

  /**
   * Names by their folded key (D48), and deleted accounts: the columns come into a file made before them, and every
   * account with no key gets one, the oldest first. An account whose key an older one has keeps its name and takes a
   * key of its own no name folds to: it is noted for an admin to rename, and nobody new can take either reading. A
   * name the lists refuse now is noted too; nothing is renamed by itself.
   */
  private keys(): void {
    if (!(this.db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).some((c) => c.name === 'name_key')) this.db.exec('ALTER TABLE users ADD COLUMN name_key TEXT; ALTER TABLE users ADD COLUMN deleted INTEGER;');
    const bare = this.db.prepare('SELECT id, name FROM users WHERE name_key IS NULL ORDER BY id').all() as { id: number; name: string }[];
    const taken = this.db.prepare('SELECT id, name FROM users WHERE name_key = ?');
    const set = this.db.prepare('UPDATE users SET name_key = ? WHERE id = ?');
    for (const u of bare) {
      const key = nameKey(u.name);
      const older = taken.get(key) as { id: number; name: string } | undefined;
      if (older) this.notes.push(`[names] account ${u.id} "${u.name}" reads as account ${older.id} "${older.name}": it keeps its name till an admin renames it`);
      else if (isReserved(u.name) || hasBadWord(u.name)) this.notes.push(`[names] account ${u.id} "${u.name}" has a name the lists refuse now: for an admin to rename`);
      set.run(older ? spareKey(Number(u.id)) : key, u.id);
    }
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_name_key ON users(name_key);');
  }

  userByKey(name: string): User | null {
    const r = this.db.prepare(`SELECT ${COLS} FROM users WHERE name_key = ? AND deleted IS NULL`).get(nameKey(name)) as Row | undefined;
    return r ? user(r) : null;
  }

  renameUser(u: number, name: string): boolean {
    const has = this.userByKey(name);
    if (has && has.id !== u) return false;
    // (the name itself is unique too, whatever its case: an account whose key is a spare one may still hold it)
    const same = this.userByName(name);
    if (same && same.id !== u) return false;
    this.db.prepare('UPDATE users SET name = ?, name_key = ? WHERE id = ? AND deleted IS NULL').run(name, nameKey(name), u);
    this.db.prepare('UPDATE match_players SET name = ? WHERE user = ?').run(name, u);
    return true;
  }

  nameClashes(): User[] {
    return (this.db.prepare(`SELECT ${COLS} FROM users WHERE name_key LIKE '#%' AND deleted IS NULL ORDER BY id`).all() as unknown as Row[]).map(user);
  }

  deleteUser(u: number, hash: string | null, now: number): void {
    this.db.exec('BEGIN');
    try {
      for (const t of ['sessions', 'links', 'profiles', 'growth', 'ratings', 'goal_slots', 'goal_progress', 'rerolls', 'rewards', 'boons', 'bans', 'ranked_leaves']) this.db.prepare(`DELETE FROM ${t} WHERE user = ?`).run(u);
      this.db.prepare('DELETE FROM friends WHERE a = ? OR b = ?').run(u, u);
      this.db.prepare('DELETE FROM friend_requests WHERE from_user = ? OR to_user = ? OR (to_email_hash IS NOT NULL AND to_email_hash = ?)').run(u, u, hash);
      this.db.prepare('DELETE FROM blocks WHERE user = ? OR blocked = ?').run(u, u);
      this.db.prepare('DELETE FROM pair_days WHERE a = ? OR b = ?').run(u, u);
      this.db.prepare('DELETE FROM reports WHERE about_user = ?').run(u);
      this.db.prepare('UPDATE match_players SET name = ? WHERE user = ?').run(DELETED_NAME, u);
      this.db.prepare('UPDATE users SET name = ?, name_key = ?, pass = NULL, discord = NULL, email = NULL, confirmed = 0, admin = 0, seen = NULL, deleted = ? WHERE id = ?').run(`${DELETED_NAME} ${spareKey(u)}`, spareKey(u), now, u);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  keptOf(u: number): Record<string, unknown[]> {
    const all = (sql: string, ...args: (number | string)[]): unknown[] => this.db.prepare(sql).all(...args) as unknown[];
    return {
      account: all('SELECT id, name, email, confirmed, created, seen, discord IS NOT NULL AS discord, pass IS NOT NULL AS password FROM users WHERE id = ?', u),
      sessions: all('SELECT expires FROM sessions WHERE user = ? ORDER BY expires', u),
      profile: all('SELECT json FROM profiles WHERE user = ?', u).map((r) => JSON.parse(String((r as { json: string }).json)) as unknown),
      experience: all('SELECT species, xp FROM growth WHERE user = ? ORDER BY species', u),
      ratings: all('SELECT scope, rating, rd, vol, games, wins, last FROM ratings WHERE user = ? ORDER BY scope', u),
      goals: all('SELECT period, slot, goal FROM goal_slots WHERE user = ? ORDER BY period, slot', u),
      goalProgress: all('SELECT key, value, done FROM goal_progress WHERE user = ? ORDER BY key', u),
      goalSwaps: all('SELECT day, n FROM rerolls WHERE user = ? ORDER BY day', u),
      rewards: all('SELECT kind, id, got FROM rewards WHERE user = ? ORDER BY got', u),
      boons: all('SELECT id, games FROM boons WHERE user = ? ORDER BY id', u),
      reportsMade: all('SELECT about_name AS about, room, match, reason, created FROM reports WHERE by_user = ? ORDER BY id', u),
      ban: all('SELECT until, reason, created FROM bans WHERE user = ?', u),
      matches: all('SELECT p.match, m.code, m.ranked, m.started, m.ended, m.scenario, p.seat, p.name, p.species, p.place, p.left, p.stats, p.ratings FROM match_players p JOIN matches m ON m.id = p.match WHERE p.user = ? ORDER BY p.match', u).map((r) => {
        const q = r as Record<string, unknown>;
        return { ...q, stats: JSON.parse(String(q.stats)) as unknown, ratings: JSON.parse(String(q.ratings)) as unknown };
      }),
    };
  }

  setReportHandled(id: number, on: boolean): boolean {
    return Number(this.db.prepare('UPDATE reports SET handled = ? WHERE id = ?').run(on ? 1 : 0, id).changes) > 0;
  }

  reportedOften(since: number, least: number): { user: number; by: number }[] {
    return (this.db.prepare('SELECT about_user, COUNT(DISTINCT by_user) AS n FROM reports WHERE about_user IS NOT NULL AND handled = 0 AND created >= ? GROUP BY about_user HAVING n >= ? ORDER BY n DESC, about_user').all(since, least) as Record<string, number>[]).map((r) => ({ user: Number(r.about_user), by: Number(r.n) }));
  }

  setBan(u: number, until: number | null, reason: string, by: number, now: number): void {
    this.db.prepare('INSERT INTO bans (user, until, reason, by, created) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user) DO UPDATE SET until = excluded.until, reason = excluded.reason, by = excluded.by, created = excluded.created').run(u, until, reason, by, now);
  }

  endBan(u: number): void {
    this.db.prepare('DELETE FROM bans WHERE user = ?').run(u);
  }

  banOf(u: number, now: number): BanRow | null {
    const r = this.db.prepare('SELECT user, until, reason, by, created FROM bans WHERE user = ? AND (until IS NULL OR until > ?)').get(u, now) as Record<string, unknown> | undefined;
    return r ? ban(r) : null;
  }

  bans(now: number): BanRow[] {
    return (this.db.prepare('SELECT user, until, reason, by, created FROM bans WHERE until IS NULL OR until > ? ORDER BY created DESC').all(now) as Record<string, unknown>[]).map(ban);
  }

  sweep(now: number): number {
    let n = 0;
    for (const sql of ['DELETE FROM sessions WHERE expires <= ?', 'DELETE FROM links WHERE expires <= ?', 'DELETE FROM friend_requests WHERE expires <= ?', 'DELETE FROM bans WHERE until IS NOT NULL AND until <= ?']) n += Number(this.db.prepare(sql).run(now).changes);
    n += Number(this.db.prepare('DELETE FROM ranked_leaves WHERE at < ?').run(Math.floor(now / DAY_MS) * DAY_MS).changes);
    return n;
  }

  friendsOf(u: number): FriendRow[] {
    return (this.db.prepare('SELECT id, a, b, since FROM friends WHERE a = ? OR b = ? ORDER BY id').all(u, u) as Record<string, number>[]).map((r) => ({ id: Number(r.id), user: Number(r.a) === u ? Number(r.b) : Number(r.a), since: Number(r.since) }));
  }

  friendship(a: number, b: number): number | null {
    const r = this.db.prepare('SELECT id FROM friends WHERE a = ? AND b = ?').get(Math.min(a, b), Math.max(a, b)) as { id: number } | undefined;
    return r ? Number(r.id) : null;
  }

  addFriend(a: number, b: number, now: number): number {
    this.db.prepare('INSERT OR IGNORE INTO friends (a, b, since) VALUES (?, ?, ?)').run(Math.min(a, b), Math.max(a, b), now);
    return this.friendship(a, b) as number;
  }

  removeFriend(a: number, b: number): void {
    this.db.prepare('DELETE FROM friends WHERE a = ? AND b = ?').run(Math.min(a, b), Math.max(a, b));
  }

  putRequest(from: number, to: number | null, hash: string | null, now: number, expires: number): number {
    const had = (to !== null ? this.db.prepare('SELECT id, declined, expires FROM friend_requests WHERE from_user = ? AND to_user = ?').get(from, to) : this.db.prepare('SELECT id, declined, expires FROM friend_requests WHERE from_user = ? AND to_email_hash = ?').get(from, hash)) as { id: number; declined: number | null; expires: number } | undefined;
    if (!had) return Number(this.db.prepare('INSERT INTO friend_requests (from_user, to_user, to_email_hash, by_email, created, expires) VALUES (?, ?, ?, ?, ?, ?)').run(from, to, hash, hash !== null ? 1 : 0, now, expires).lastInsertRowid);
    // (one write either way: a declined one keeps its dates, so that it ends when it was to end; one whose time is over starts anew)
    if (Number(had.expires) <= now) this.db.prepare('UPDATE friend_requests SET created = ?, expires = ?, declined = NULL, cancelled = NULL WHERE id = ?').run(now, expires, had.id);
    else if (had.declined === null) this.db.prepare('UPDATE friend_requests SET created = ?, expires = ?, cancelled = NULL WHERE id = ?').run(now, expires, had.id);
    else this.db.prepare('UPDATE friend_requests SET cancelled = NULL WHERE id = ?').run(had.id);
    return Number(had.id);
  }

  requestById(id: number): RequestRow | null {
    const r = this.db.prepare(`SELECT ${REQUEST_COLS} FROM friend_requests WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return r ? request(r) : null;
  }

  requestsFrom(u: number, now: number): RequestRow[] {
    return (this.db.prepare(`SELECT ${REQUEST_COLS} FROM friend_requests WHERE from_user = ? AND expires > ? ORDER BY id`).all(u, now) as Record<string, unknown>[]).map(request);
  }

  requestsTo(u: number, hash: string | null, now: number): RequestRow[] {
    return (this.db.prepare(`SELECT ${REQUEST_COLS} FROM friend_requests WHERE (to_user = ? OR (to_email_hash IS NOT NULL AND to_email_hash = ?)) AND declined IS NULL AND expires > ? ORDER BY id`).all(u, hash, now) as Record<string, unknown>[]).map(request);
  }

  declineRequest(id: number, now: number, expires: number): void {
    this.db.prepare('UPDATE friend_requests SET declined = ?, expires = ? WHERE id = ? AND declined IS NULL').run(now, expires, id);
  }

  hideRequest(id: number, now: number): void {
    this.db.prepare('UPDATE friend_requests SET cancelled = ? WHERE id = ?').run(now, id);
  }

  deleteRequest(id: number): void {
    this.db.prepare('DELETE FROM friend_requests WHERE id = ?').run(id);
  }

  blocksOf(u: number): { user: number; since: number }[] {
    return (this.db.prepare('SELECT blocked, since FROM blocks WHERE user = ? ORDER BY since DESC, blocked').all(u) as Record<string, number>[]).map((r) => ({ user: Number(r.blocked), since: Number(r.since) }));
  }

  blocks(u: number, other: number): boolean {
    return this.db.prepare('SELECT 1 FROM blocks WHERE user = ? AND blocked = ?').get(u, other) !== undefined;
  }

  setBlock(u: number, other: number, on: boolean, now: number): void {
    if (on) this.db.prepare('INSERT OR IGNORE INTO blocks (user, blocked, since) VALUES (?, ?, ?)').run(u, other, now);
    else this.db.prepare('DELETE FROM blocks WHERE user = ? AND blocked = ?').run(u, other);
  }

  addReport(r: Omit<ReportRow, 'id' | 'handled'>): void {
    this.db.prepare('INSERT OR IGNORE INTO reports (by_user, about_user, about_name, room, match, reason, created) VALUES (?, ?, ?, ?, ?, ?, ?)').run(r.by, r.about, r.aboutName, r.room, r.match, r.reason, r.created);
  }

  reports(limit: number): ReportRow[] {
    return (this.db.prepare(`SELECT ${REPORT_COLS} FROM reports ORDER BY id DESC LIMIT ?`).all(limit) as Record<string, unknown>[]).map(report);
  }

  reportById(id: number): ReportRow | null {
    const r = this.db.prepare(`SELECT ${REPORT_COLS} FROM reports WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return r ? report(r) : null;
  }

  reportsAbout(u: number, limit: number): ReportRow[] {
    return (this.db.prepare(`SELECT ${REPORT_COLS} FROM reports WHERE about_user = ? ORDER BY id DESC LIMIT ?`).all(u, limit) as Record<string, unknown>[]).map(report);
  }

  seenOf(u: number): number | null {
    const r = this.db.prepare('SELECT seen FROM users WHERE id = ?').get(u) as { seen: number | null } | undefined;
    return r && r.seen !== null ? Number(r.seen) : null;
  }

  setSeen(u: number, now: number): void {
    this.db.prepare('UPDATE users SET seen = ? WHERE id = ?').run(now, u);
  }

  secret(id: string): string {
    this.db.prepare('INSERT OR IGNORE INTO secrets (id, value) VALUES (?, ?)').run(id, randomBytes(32).toString('base64url'));
    return String((this.db.prepare('SELECT value FROM secrets WHERE id = ?').get(id) as { value: string }).value);
  }

  setAdmin(name: string, on: boolean): boolean {
    return Number(this.db.prepare('UPDATE users SET admin = ? WHERE name = ? COLLATE NOCASE AND deleted IS NULL').run(on ? 1 : 0, name).changes) > 0;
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
    if (this.userByName(name) || this.userByKey(name) || (email && this.userByEmail(email))) return null;
    const confirmed = discord !== null;
    const r = this.db.prepare('INSERT INTO users (name, email, pass, discord, created, confirmed, name_key) VALUES (?, ?, ?, ?, ?, ?, ?)').run(name, email, pass, discord, now, confirmed ? 1 : 0, nameKey(name));
    return { id: Number(r.lastInsertRowid), name, created: now, discord, email, confirmed, admin: false };
  }

  userByName(name: string): (User & { pass: string | null }) | null {
    const r = this.db.prepare(`SELECT ${COLS} FROM users WHERE name = ? COLLATE NOCASE AND deleted IS NULL`).get(name) as Row | undefined;
    return r ? { ...user(r), pass: r.pass } : null;
  }

  userByEmail(email: string): User | null {
    const r = this.db.prepare(`SELECT ${COLS} FROM users WHERE email = ? AND deleted IS NULL`).get(email) as Row | undefined;
    return r ? user(r) : null;
  }

  userById(id: number): User | null {
    const r = this.db.prepare(`SELECT ${COLS} FROM users WHERE id = ? AND deleted IS NULL`).get(id) as Row | undefined;
    return r ? user(r) : null;
  }

  userByDiscord(discord: string): User | null {
    const r = this.db.prepare(`SELECT ${COLS} FROM users WHERE discord = ? AND deleted IS NULL`).get(discord) as Row | undefined;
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
    // (it slides: used in its last days, it is good for its whole time again)
    if (Number(r.expires) - now < SESSION_SLIDE_MS) this.db.prepare('UPDATE sessions SET expires = ? WHERE token = ?').run(now + SESSION_MS, hashOf(token));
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

const REPORT_COLS = 'id, by_user, about_user, about_name, room, match, reason, created, handled';
const report = (r: Record<string, unknown>): ReportRow => ({ id: Number(r.id), by: Number(r.by_user), about: r.about_user === null ? null : Number(r.about_user), aboutName: String(r.about_name), room: String(r.room), match: r.match === null ? null : Number(r.match), reason: String(r.reason), created: Number(r.created), handled: Number(r.handled) === 1 });
const logRow = (r: Record<string, unknown>): AdminLogRow => ({ id: Number(r.id), at: Number(r.at), by: Number(r.by), target: r.target === null ? null : Number(r.target), what: String(r.what), undone: r.undone === null ? null : Number(r.undone) });
const REQUEST_COLS = 'id, from_user, to_user, to_email_hash, by_email, created, expires, declined, cancelled';
const request = (r: Record<string, unknown>): RequestRow => ({ id: Number(r.id), from: Number(r.from_user), to: r.to_user === null ? null : Number(r.to_user), hash: r.to_email_hash === null ? null : String(r.to_email_hash), byEmail: Number(r.by_email) === 1, created: Number(r.created), expires: Number(r.expires), declined: r.declined === null ? null : Number(r.declined), cancelled: r.cancelled !== null && r.cancelled !== undefined });
const ban = (r: Record<string, unknown>): BanRow => ({ user: Number(r.user), until: r.until === null ? null : Number(r.until), reason: String(r.reason), by: Number(r.by), created: Number(r.created) });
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
