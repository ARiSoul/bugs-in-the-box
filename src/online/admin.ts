import { REPORT_REASONS } from '../net/social';
import { SEARCH_LEAST, SEARCH_ROWS, undoRefusal, type AdminAccounts, type AdminEntry, type AdminPlayer, type AdminPlayerRow, type AdminPlayers, type AdminReport, type AdminSetting, type AdminStats, type AdminWhat } from '../net/admin';

/**
 * The admin page as its screen shows it: the words of each row, what may be pressed and why not, which actions ask
 * first. Pure (no DOM, no server): the page draws what these say.
 */

export type AdminTab = 'reports' | 'players' | 'accounts' | 'server' | 'settings' | 'history';
export const ADMIN_TABS: readonly (readonly [AdminTab, string])[] = [
  ['reports', 'Reports'],
  ['players', 'Players'],
  ['accounts', 'Accounts'],
  ['server', 'Server'],
  ['settings', 'Settings'],
  ['history', 'History'],
];

/** A moment as an admin reads it: the day and the minute, UTC (the server's days are UTC days). */
export function when(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** Till when a ban holds. */
export const banTill = (until: number | null): string => (until === null ? 'for good' : `until ${when(until)}`);

// ---- the server's settings: groups, search, what is changed

/** The groups, by the first part of a setting's id, in the order the page shows them. */
const GROUPS: readonly (readonly [string, string])[] = [
  ['ranked', 'Ranked rooms'],
  ['quick', 'Quick Match'],
  ['rankings', 'Rankings'],
  ['glicko', 'Ratings (Glicko-2)'],
  ['goals', 'Goals'],
  ['computer', 'Against the computer'],
  ['away', 'Idle players'],
  ['guests', 'Guests'],
  ['limits', 'Limits'],
];

export const groupOf = (id: string): string => id.split('.')[0];
export const groupName = (group: string): string => GROUPS.find(([g]) => g === group)?.[1] ?? group;

export interface SettingGroup {
  readonly id: string;
  readonly name: string;
  readonly settings: readonly AdminSetting[];
  /** How many of the group's settings (all of them, shown or not) are changed. */
  readonly changed: number;
}

/**
 * The settings by group, those that match what is searched for (in the group's name, the label, the id, the help) and,
 * if asked, only those that are changed. A group with nothing to show is left out; one the list does not know comes last.
 */
export function settingGroups(all: readonly AdminSetting[], search = '', changedOnly = false): SettingGroup[] {
  const q = search.trim().toLowerCase();
  const order = [...GROUPS.map(([g]) => g), ...all.map((s) => groupOf(s.id)).filter((g) => !GROUPS.some(([k]) => k === g))];
  const out: SettingGroup[] = [];
  for (const g of new Set(order)) {
    const mine = all.filter((s) => groupOf(s.id) === g);
    const shown = mine.filter((s) => (!changedOnly || s.changed) && (!q || `${groupName(g)} ${s.label} ${s.id} ${s.help}`.toLowerCase().includes(q)));
    if (shown.length > 0) out.push({ id: g, name: groupName(g), settings: shown, changed: mine.filter((s) => s.changed).length });
  }
  return out;
}

/** How many decimals a step shows. */
export function decimalsOf(step: number): number {
  if (step >= 1) return 0;
  let k = 0;
  for (let s = step; k < 4 && Math.abs(s - Math.round(s)) > 1e-9; s *= 10) k++;
  return k;
}

/** What a setting's row says under its name: the range, the value as shipped, what it does. */
export function settingHelp(s: AdminSetting): string {
  return `${s.min} to ${s.max}${s.unit ? ` ${s.unit}` : ''} · as shipped: ${s.value.toFixed(decimalsOf(s.step))} · ${s.help}`;
}

// ---- reports

export type ReportFilter = 'open' | 'handled';

export const reportsShown = (all: readonly AdminReport[], filter: ReportFilter): AdminReport[] => all.filter((r) => r.handled === (filter === 'handled'));

/** A report in one line: who, about whom (and the name that account has now, if another), where, when. */
export function reportLine(r: AdminReport): string {
  const about = r.now === null ? `${r.about} (no such account now)` : r.now !== r.about ? `${r.about} (now ${r.now})` : r.about;
  const where = `room ${r.room}${r.match === null ? '' : `, match ${r.match}`}`;
  return `${r.by ?? 'A deleted account'} reported ${about} · ${where} · ${when(r.created)}`;
}

/** A report's reason in words (the server keeps its id; one the list does not know is written as it is). */
export const reasonText = (id: string): string => REPORT_REASONS.find((r) => r.id === id)?.text ?? id;

/** Whom the row's Ban and Rename are for (null: the report is about no account that is there now). */
export const reportTarget = (r: AdminReport): string | null => r.now;

// ---- a player

/** Why a search cannot be sent ('': it can). */
export const searchWhy = (find: string): string => (find.trim().length < SEARCH_LEAST ? `Type ${SEARCH_LEAST} characters or more: a part of a name or of an email.` : '');

/** When a player was last on the online side, in a few words. */
export const seenLine = (p: Pick<AdminPlayerRow, 'online' | 'seen'>): string => (p.online ? 'online now' : p.seen === null ? 'never online' : `last online ${when(p.seen)}`);

/** A row of a search: the name, and the rest in one line. */
export function playerRow(r: AdminPlayerRow): { readonly name: string; readonly rest: string } {
  return { name: r.name, rest: [r.email === null ? 'no email (Discord)' : `${r.email}${r.confirmed ? '' : ' (not confirmed)'}`, ...(r.banned ? ['banned'] : []), seenLine(r)].join(' · ') };
}

/** What a search came to, in one sentence. */
export function searchLine(found: AdminPlayers): string {
  const n = found.rows.length;
  if (n === 0) return 'No player’s name or email holds that.';
  if (found.more) return `More than ${SEARCH_ROWS} players match: the first ${SEARCH_ROWS} are shown. Narrow the search.`;
  return n === 1 ? '1 player matches.' : `${n} players match.`;
}

/** What an admin reads of a player, a line each. */
export function playerLines(p: AdminPlayer): string[] {
  return [
    p.email === null ? 'No email (an account made with Discord)' : `Email: ${p.email} (${p.confirmed ? 'confirmed' : 'not confirmed'})`,
    `Account since ${when(p.created)}`,
    p.online ? 'Online now' : p.seen === null ? 'Not online (never was)' : `Not online (last ${when(p.seen)})`,
    ...(p.reset ? ['Password reset by an admin: the player has not set a new one yet'] : []),
    ...(p.admin ? ['An admin'] : []),
    p.ban ? `Banned ${banTill(p.ban.until)}: ${p.ban.reason}${p.ban.by ? ` (by ${p.ban.by}, ${when(p.ban.created)})` : ''}` : 'Not banned',
    p.reports.length === 0 ? 'No reports about them' : `${p.reports.length} ${p.reports.length === 1 ? 'report' : 'reports'} about them (${p.reports.filter((r) => !r.handled).length} not handled)`,
  ];
}

/** What may be pressed for a player, and why not ('': it may). `me`: the admin's own name. */
export function playerMay(p: Pick<AdminPlayer, 'name' | 'admin' | 'ban' | 'discord' | 'reset'>, me: string): { readonly ban: string; readonly lift: string; readonly rename: string; readonly reset: string } {
  const self = p.name.toLowerCase() === me.toLowerCase();
  return {
    ban: self ? 'you cannot ban yourself' : p.admin ? 'an admin cannot be banned' : '',
    lift: p.ban ? '' : 'not banned',
    rename: '',
    reset: p.discord ? 'an account made with Discord has no password' : self ? 'your own password: "Forgot your password?" on the sign-in form' : p.admin ? 'an admin’s password is not reset by another' : p.reset ? 'reset already: the player has not set a new one yet' : '',
  };
}

/** A ban as the form has it: the reason, and the days typed ('': for good). Why it cannot be sent ('': it can). */
export function banWhy(reason: string, days: string): string {
  if (reason.trim() === '') return 'A reason is needed: the player reads it.';
  if (reason.trim().length > 200) return 'The reason: up to 200 characters.';
  if (days.trim() === '') return '';
  const d = Number(days.trim().replace(',', '.'));
  return Number.isFinite(d) && d > 0 && d <= 3650 ? '' : 'Days: a number from 0 to 3650, or nothing for good.';
}

/** The days of a ban as sent (null: for good). */
export const banDays = (days: string): number | null => (days.trim() === '' ? null : Number(days.trim().replace(',', '.')));

// ---- what asks first

export type AdminAct =
  | { readonly t: 'ban'; readonly name: string; readonly days: number | null }
  | { readonly t: 'rename'; readonly name: string; readonly to: string }
  | { readonly t: 'reset'; readonly name: string; readonly confirmed: boolean }
  | { readonly t: 'drain'; readonly minutes: number }
  | { readonly t: 'shipped-group'; readonly group: string; readonly n: number };

/**
 * The question an action asks before it is done ('': it is done at once): a ban for good, a rename, a restart, a whole
 * group back as shipped. A ban with an end, a ban lifted, a report handled and one setting changed are undone in a
 * press, and ask nothing.
 */
export function sureOf(a: AdminAct): string {
  if (a.t === 'ban') return a.days === null ? `Ban ${a.name} for good? They are put out now and cannot play online till the ban is lifted.` : '';
  if (a.t === 'rename') return `Rename ${a.name} to ${a.to === '' ? 'a spare name ("Player NNNNN")' : a.to}? Their matches and their friends show the new name at once.`;
  if (a.t === 'reset')
    return `Reset the password of ${a.name}? They are signed out everywhere now, their password works no more, and they set a new one with a link sent to their own email when they next sign in. This is not undone.${a.confirmed ? '' : ' Their email is not confirmed: if it is not theirs, they cannot come back.'}`;
  if (a.t === 'drain') return `Restart the server in ${a.minutes} ${a.minutes === 1 ? 'minute' : 'minutes'}? Every player sees a bar; no new room or match after that time.`;
  return a.n === 0 ? '' : `Put ${a.n} ${a.n === 1 ? 'setting' : 'settings'} of "${groupName(a.group)}" back as shipped? They take effect at once.`;
}

/** The minutes of a restart as typed. Null: not from 0 to 1440. */
export function drainMinutes(raw: string): number | null {
  const m = Number(raw.trim().replace(',', '.'));
  return raw.trim() !== '' && Number.isFinite(m) && m >= 0 && m <= 1440 ? m : null;
}

// ---- the server's numbers

/** A length of time in a few words. */
export function span(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 90) return `${s} s`;
  if (s < 90 * 60) return `${Math.round(s / 60)} min`;
  if (s < 36 * 3600) return `${(s / 3600).toFixed(1)} h`;
  return `${(s / 86400).toFixed(1)} days`;
}

/** What the server measures, as rows of a name and a value. `now`: the admin's clock (ms), for the minutes a drain has left. */
export function statRows(s: AdminStats, now: number): (readonly [string, string])[] {
  return [
    ['Connections', `${s.connections} (${s.online} identified)`],
    ['Rooms', String(s.rooms)],
    ['Matches in play', String(s.matches)],
    ['Restart', s.draining === null ? 'not set' : `at ${when(s.draining)} (in ${span((s.draining - now) / 1000)})`],
    ["The loop's stall", `p50 ${s.loop.p50} ms · p95 ${s.loop.p95} ms · p99 ${s.loop.p99} ms · worst ${s.loop.max} ms`],
    ['Making a match', s.starts.n === 0 ? 'none yet' : `${s.starts.n} made · p50 ${s.starts.p50} ms · p95 ${s.starts.p95} ms · worst ${s.starts.max} ms`],
    ['Memory', `${s.memory.rss} MB in all · heap ${s.memory.heap} MB · buffers ${s.memory.buffers} MB`],
    ['Processor', `${s.cpu}% of one core`],
    ['Measured over', span(s.seconds)],
    ['Up for', span(s.uptime)],
  ];
}

// ---- the accounts in numbers

const share = (n: number, of: number): string => (of === 0 ? String(n) : `${n} (${Math.round((100 * n) / of)}%)`);

/** The accounts in numbers, as rows of a name and a value. */
export function accountRows(a: AdminAccounts): (readonly [string, string])[] {
  const t = a.total;
  return [
    ['Accounts', String(t)],
    ['Email confirmed', share(a.confirmed, t)],
    ['Email not confirmed', share(t - a.confirmed, t)],
    ['Sign in with a password', share(a.email, t)],
    ['Sign in with Discord', share(a.discord, t)],
    ['Online now', String(a.online)],
    ['Banned now', String(a.banned)],
    ['Active in the last day', share(a.active.d1, t)],
    ['Active in the last 7 days', share(a.active.d7, t)],
    ['Active in the last 30 days', share(a.active.d30, t)],
    ['Not active for more than 30 days', share(a.inactive.d30, t)],
    ['Not active for more than 90 days', share(a.inactive.d90, t)],
    ['Not active for more than a year', share(a.inactive.d365, t)],
    ['Never online', share(a.never, t)],
  ];
}

/** The new accounts of each day as bars: the day (UTC), how many, and the bar's length as a share of the longest. */
export function dayBars(days: AdminAccounts['days']): { readonly day: string; readonly n: number; readonly share: number }[] {
  const most = days.reduce((m, d) => Math.max(m, d.n), 0);
  return days.map((d) => ({ day: new Date(d.day).toISOString().slice(0, 10), n: d.n, share: most === 0 ? 0 : d.n / most }));
}

// ---- the history

const settingName = (id: string, labels: ReadonlyMap<string, string>): string => labels.get(id) ?? id;
const settingTo = (v: number | null): string => (v === null ? 'as shipped' : String(v));

/** What an admin did, in words. `labels`: the settings' names by id (an id the page does not know is written as it is). */
export function whatLine(w: AdminWhat, labels: ReadonlyMap<string, string> = new Map()): string {
  if (w.kind === 'setting') return `Setting "${settingName(w.id, labels)}": ${settingTo(w.from)} → ${settingTo(w.to)}`;
  if (w.kind === 'ban') return `Banned ${w.name} ${banTill(w.until)}: ${w.reason}`;
  if (w.kind === 'unban') return `Lifted the ban of ${w.name} (${banTill(w.until)}: ${w.reason})`;
  if (w.kind === 'rename') return `Renamed ${w.from} → ${w.to}`;
  if (w.kind === 'drain') return w.until === null ? 'Called the restart off' : `Set the server to restart at ${when(w.until)}`;
  if (w.kind === 'report') return w.handled ? `Handled report ${w.report} (about ${w.about})` : `Opened report ${w.report} again (about ${w.about})`;
  if (w.kind === 'lookup') return w.name === '' ? 'Looked for an email that is no account’s' : w.by === 'email' ? `Found ${w.name} by its email` : `Looked ${w.name} up, and saw its email`;
  if (w.kind === 'search') return `Searched the players ${w.searches === 1 ? 'once' : `${w.searches} times`}: ${w.rows} ${w.rows === 1 ? 'row' : 'rows'} shown, emails with them`;
  if (w.kind === 'reset') return `Reset the password of ${w.name}`;
  return `Undid entry ${w.of}: ${whatLine(w.what, labels)}`;
}

/** An entry of the history as its row shows it. */
export function entryLine(e: AdminEntry, labels: ReadonlyMap<string, string> = new Map()): { readonly head: string; readonly text: string; readonly undone: string } {
  return { head: `${when(e.at)} · ${e.by}`, text: whatLine(e.what, labels), undone: e.undone === null ? '' : `undone (entry ${e.undone})` };
}

/** Whether a row has an Undo button, and what it says if it has none (the server's own reason, the same words). */
export function undoOf(e: AdminEntry): { readonly may: boolean; readonly why: string } {
  const why = undoRefusal(e);
  return { may: why === '', why: e.undone !== null ? '' : why };
}

/** The pages of the history: which one this is, of how many. */
export function pageOf(offset: number, total: number, size: number): { readonly page: number; readonly pages: number; readonly newer: number | null; readonly older: number | null } {
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(pages, Math.floor(offset / size) + 1);
  return { page, pages, newer: offset > 0 ? Math.max(0, offset - size) : null, older: offset + size < total ? offset + size : null };
}
