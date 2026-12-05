/**
 * The admin's side of the accounts' API, as data the server and the game share: what an admin did (the history's
 * entries), which of it an undo has a meaning for, and what the calls answer. Pure: no DOM, no server.
 */

/** What an admin did. A name is the account's as it was then; an account deleted since reads "Deleted player". */
export type AdminWhat =
  /** A setting of the server's changed (`null`: as shipped). */
  | { readonly kind: 'setting'; readonly id: string; readonly from: number | null; readonly to: number | null }
  /** An account banned till `until` (ms; null: for good). `created`: the ban's own time, by which an undo knows it. */
  | { readonly kind: 'ban'; readonly name: string; readonly until: number | null; readonly reason: string; readonly created: number }
  /** A ban lifted: the one that stood. */
  | { readonly kind: 'unban'; readonly name: string; readonly until: number | null; readonly reason: string }
  | { readonly kind: 'rename'; readonly from: string; readonly to: string }
  /** The server set to restart at `until` (ms), or not after all (null). */
  | { readonly kind: 'drain'; readonly until: number | null }
  /** A report dealt with (`handled`), or open again. */
  | { readonly kind: 'report'; readonly report: number; readonly handled: boolean; readonly about: string }
  /**
   * An account's card opened by an admin, its email shown: which account. Never the email itself. (`by` 'email', and
   * a name of '', are entries written before the search took parts: an account found by its whole email, and an
   * email searched for that was no account's.)
   */
  | { readonly kind: 'lookup'; readonly name: string; readonly by: 'name' | 'email' }
  /**
   * Players searched for by a part of a name or of an email, emails shown in the rows: how many searches of this
   * admin's the entry stands for (those of `LOOKUP_ONCE_MS` from its time), and how many rows they showed in all.
   * Never what was typed, never an email.
   */
  | { readonly kind: 'search'; readonly searches: number; readonly rows: number }
  /** An account's password reset: its sessions ended, a new password to be set by its own email. */
  | { readonly kind: 'reset'; readonly name: string }
  /** An entry undone: which, and what it was. */
  | { readonly kind: 'undo'; readonly of: number; readonly what: AdminWhat };

export type AdminKind = AdminWhat['kind'];

export interface AdminEntry {
  readonly id: number;
  /** When (ms). */
  readonly at: number;
  /** The admin's name (as it is now). */
  readonly by: string;
  readonly what: AdminWhat;
  /** The entry that undid this one (null: it stands). */
  readonly undone: number | null;
}

export interface AdminHistory {
  readonly entries: readonly AdminEntry[];
  readonly total: number;
  readonly offset: number;
}

/** How many entries a page of the history has, at most. */
export const HISTORY_PAGE = 50;

/**
 * Why an entry cannot be undone, whatever the server's state ('': an undo may be asked; the server may still refuse it,
 * if things changed since). An undo puts back what was there before; it never does anew something an admin must mean.
 */
export function undoRefusal(e: Pick<AdminEntry, 'what' | 'undone'>): string {
  if (e.undone !== null) return 'undone already';
  const w = e.what;
  if (w.kind === 'undo') return 'an undo is not undone: do the thing again';
  if (w.kind === 'lookup') return 'a look-up is not undone';
  if (w.kind === 'search') return 'a search is not undone';
  if (w.kind === 'reset') return 'a password reset is not undone: the old password does not come back, the player sets a new one by their own email';
  if (w.kind === 'unban') return 'a lifted ban is not put back by an undo: that is a new ban, which an admin gives on purpose';
  if (w.kind === 'drain' && w.until === null) return 'a restart called off is not set again by an undo: set it again, with its minutes';
  return '';
}

/** A report as an admin reads it. */
export interface AdminReport {
  readonly id: number;
  /** Who made it (null: an account deleted since). */
  readonly by: string | null;
  /** The name it is about, as written; and that account's name now (null: no such account). */
  readonly about: string;
  readonly now: string | null;
  readonly room: string;
  readonly match: number | null;
  readonly reason: string;
  readonly created: number;
  readonly handled: boolean;
}

export interface AdminBan {
  readonly name: string;
  readonly until: number | null;
  readonly reason: string;
  readonly by: string | null;
  readonly created: number;
}

export interface AdminReports {
  readonly reports: readonly AdminReport[];
  /** The accounts several different accounts reported in a week (reports not handled). */
  readonly often: readonly { readonly name: string; readonly by: number }[];
  /** The names that read as an older account's: for an admin to rename. */
  readonly clashes: readonly string[];
  readonly bans: readonly AdminBan[];
}

/**
 * How long (ms) one entry of the history stands for an admin's readings of personal data: a card opened again (the
 * same admin, the same account) writes no second entry in that time, since the page reads a player again after each
 * thing done to it; and an admin's searches of that time are one entry, which counts them and their rows.
 */
export const LOOKUP_ONCE_MS = 10 * 60_000;

/** A search for players: the least characters it takes, and the most rows it answers. */
export const SEARCH_LEAST = 2;
export const SEARCH_ROWS = 25;

/**
 * What signing in answers to the old password of an account whose password an admin reset (and to nothing else: a
 * wrong password, and a name that is nobody's, get the one sentence they always got).
 */
export const PASSWORD_WAS_RESET = 'your password was reset: set a new one, by your email';

/** A player in the rows of a search (§11.7, D70): `seen`, when it was last on the online side (ms; null: never). */
export interface AdminPlayerRow {
  readonly name: string;
  readonly email: string | null;
  readonly confirmed: boolean;
  readonly banned: boolean;
  readonly online: boolean;
  readonly seen: number | null;
}

/** What a search answers: the rows (`SEARCH_ROWS` at most), and whether more accounts match than are shown. */
export interface AdminPlayers {
  readonly rows: readonly AdminPlayerRow[];
  readonly more: boolean;
}

/**
 * What an admin may know of a player, its card (docs/ONLINE_PLAN.md, §11.7, D70: an admin sees an account's email
 * here and in the rows of a search, for support and security, and nowhere else; each time is written in the history):
 * the name, the email (null: an account made by Discord has none), whether it is confirmed, since when, when it was
 * last on the online side (null: never), whether it is an admin, whether it is connected now, whether it was made by
 * Discord (no password), whether its password was reset by an admin and no new one is set yet, its ban, the reports
 * about it. No account id.
 */
export interface AdminPlayer {
  readonly name: string;
  readonly email: string | null;
  readonly created: number;
  readonly seen: number | null;
  readonly confirmed: boolean;
  readonly admin: boolean;
  readonly online: boolean;
  readonly discord: boolean;
  readonly reset: boolean;
  readonly ban: Omit<AdminBan, 'name'> | null;
  readonly reports: readonly AdminReport[];
}

/** How many days of new accounts the Accounts tab shows. */
export const ACCOUNT_DAYS = 14;

/**
 * The accounts in numbers (`GET /api/admin/accounts`): nothing of any one account. An account is active on the day it
 * was last on the online side (one that never was: the day it was made). Deleted accounts are in none of it.
 */
export interface AdminAccounts {
  /** The server's clock when it counted (ms). */
  readonly at: number;
  readonly total: number;
  readonly confirmed: number;
  /** By how they sign in: a name and a password (they have an email), or Discord. */
  readonly email: number;
  readonly discord: number;
  /** Connected now. */
  readonly online: number;
  readonly banned: number;
  /** Never on the online side. */
  readonly never: number;
  /** Active in the last day, 7 days, 30 days. */
  readonly active: { readonly d1: number; readonly d7: number; readonly d30: number };
  /** Not active for more than 30, 90, 365 days. */
  readonly inactive: { readonly d30: number; readonly d90: number; readonly d365: number };
  /** The accounts made each of the last `ACCOUNT_DAYS` days (UTC; `day`: its first ms), the oldest first. */
  readonly days: readonly { readonly day: number; readonly n: number }[];
}

/** A setting of the server's, as the admin's call lists it. */
export interface AdminSetting {
  readonly id: string;
  readonly label: string;
  readonly unit: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  /** As shipped. */
  readonly value: number;
  readonly help: string;
  readonly now: number;
  readonly changed: boolean;
}

/** What the server measures of itself (`GET /api/admin/stats`). */
export interface AdminStats {
  readonly seconds: number;
  readonly uptime: number;
  readonly connections: number;
  readonly online: number;
  readonly rooms: number;
  readonly matches: number;
  readonly draining: number | null;
  readonly loop: { readonly p50: number; readonly p95: number; readonly p99: number; readonly max: number; readonly samples: number };
  readonly starts: { readonly n: number; readonly p50: number; readonly p95: number; readonly max: number };
  readonly memory: { readonly rss: number; readonly heap: number; readonly buffers: number };
  readonly cpu: number;
}
