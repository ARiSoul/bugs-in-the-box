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
   * An account's personal data read by an admin (its email shown; or an email searched for): which account (''
   * with `by` 'email': the email searched for is no account's). Never the email itself.
   */
  | { readonly kind: 'lookup'; readonly name: string; readonly by: 'name' | 'email' }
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
 * How long (ms) the same admin's look-up of the same account, found the same way, writes no second entry in the
 * history: the admin page reads a player again after each thing done to it.
 */
export const LOOKUP_ONCE_MS = 10 * 60_000;

/** What is searched for is an email (it holds an `@`), not a name. */
export const isEmailQuery = (find: string): boolean => find.includes('@');

/**
 * What an admin may know of a player (docs/ONLINE_PLAN.md, §11.7, D70: an admin sees an account's email here, for
 * support and security, and nowhere else; each time is written in the history): the name, the email (null: an account
 * made by Discord has none), whether it is confirmed, since when, whether it is an admin, whether it is connected now,
 * its ban, the reports about it. No account id.
 */
export interface AdminPlayer {
  readonly name: string;
  readonly email: string | null;
  readonly created: number;
  readonly confirmed: boolean;
  readonly admin: boolean;
  readonly online: boolean;
  readonly ban: Omit<AdminBan, 'name'> | null;
  readonly reports: readonly AdminReport[];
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
