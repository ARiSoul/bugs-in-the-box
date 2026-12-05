import { describe, expect, it } from 'vitest';
import { SEARCH_ROWS, undoRefusal, type AdminAccounts, type AdminEntry, type AdminPlayer, type AdminPlayerRow, type AdminReport, type AdminSetting, type AdminStats } from '../src/net/admin';
import { accountRows, ADMIN_TABS, banDays, banTill, banWhy, dayBars, decimalsOf, drainMinutes, entryLine, groupName, pageOf, playerLines, playerMay, playerRow, searchLine, searchWhy, seenLine, reasonText, reportLine, reportsShown, reportTarget, settingGroups, settingHelp, span, statRows, sureOf, undoOf, whatLine, when } from '../src/online/admin';
import { CONFIG_DEFS } from '../server/config';

/** The admin page's pure part: what each row says, what may be pressed, which actions ask first. */

const T = Date.UTC(2026, 11, 5, 9, 30);
const DAY = 24 * 3600 * 1000;
const setting = (id: string, more: Partial<AdminSetting> = {}): AdminSetting => ({ id, label: id, unit: '', min: 0, max: 10, step: 1, value: 3, help: 'what it does', now: 3, changed: false, ...more });
const report = (more: Partial<AdminReport> = {}): AdminReport => ({ id: 1, by: 'Ana', about: 'Eva', now: 'Eva', room: 'ABCD', match: null, reason: 'name', created: T, handled: false, ...more });

describe('the settings tab', () => {
  it('every setting of the server has a group with a name of its own', () => {
    const all = CONFIG_DEFS.map((d) => ({ ...d, now: d.value, changed: false }));
    const groups = settingGroups(all);
    expect(groups.reduce((n, g) => n + g.settings.length, 0)).toBe(CONFIG_DEFS.length);
    for (const g of groups) expect(g.name, g.id).not.toBe(g.id);
    expect(groups.map((g) => g.id)).toEqual(['ranked', 'quick', 'rankings', 'glicko', 'goals', 'computer', 'away', 'guests', 'limits']);
  });

  it('search looks in the group, the label, the id and the help; changed only; what is changed is counted over the whole group', () => {
    const all = [setting('goals.daily', { label: 'Daily goals', changed: true, now: 4 }), setting('goals.weekly', { label: 'Weekly goals' }), setting('limits.rooms', { label: 'Rooms', help: 'how many at once' }), setting('odd.one')];
    expect(settingGroups(all).map((g) => [g.id, g.settings.length, g.changed])).toEqual([['goals', 2, 1], ['limits', 1, 0], ['odd', 1, 0]]);
    expect(settingGroups(all, '  WEEKLY ').map((g) => [g.id, g.settings.map((s) => s.id), g.changed])).toEqual([['goals', ['goals.weekly'], 1]]);
    expect(settingGroups(all, 'at once').map((g) => g.id)).toEqual(['limits']);
    expect(settingGroups(all, 'limits.').map((g) => g.id)).toEqual(['limits']);
    expect(settingGroups(all, '', true).map((g) => g.settings.map((s) => s.id))).toEqual([['goals.daily']]);
    expect(settingGroups(all, 'rooms', true)).toEqual([]);
    expect(groupName('odd')).toBe('odd');
  });

  it('how many decimals a step shows; the help line', () => {
    expect([decimalsOf(1), decimalsOf(15), decimalsOf(0.1), decimalsOf(0.05), decimalsOf(0.005)]).toEqual([0, 0, 1, 2, 3]);
    expect(settingHelp(setting('a.b', { min: 1, max: 5, unit: 'bugs', help: 'How many.' }))).toBe('1 to 5 bugs · as shipped: 3 · How many.');
  });
});

describe('reports', () => {
  it('the filter; a row\'s line; the reason in words; whom Ban and Rename are for', () => {
    const all = [report(), report({ id: 2, handled: true }), report({ id: 3, about: 'Eva', now: 'Evita', match: 12 }), report({ id: 4, by: null, now: null })];
    expect(reportsShown(all, 'open').map((r) => r.id)).toEqual([1, 3, 4]);
    expect(reportsShown(all, 'handled').map((r) => r.id)).toEqual([2]);
    expect(reportLine(all[0])).toBe('Ana reported Eva · room ABCD · 2026-12-05 09:30 UTC');
    expect(reportLine(all[2])).toBe('Ana reported Eva (now Evita) · room ABCD, match 12 · 2026-12-05 09:30 UTC');
    expect(reportLine(all[3])).toBe('A deleted account reported Eva (no such account now) · room ABCD · 2026-12-05 09:30 UTC');
    expect([reasonText('name'), reasonText('cheating'), reasonText('something new')]).toEqual(['An offensive or misleading name', 'Cheating', 'something new']);
    expect([reportTarget(all[0]), reportTarget(all[2]), reportTarget(all[3])]).toEqual(['Eva', 'Evita', null]);
  });
});

describe('a player', () => {
  const p: AdminPlayer = { name: 'Eva', email: 'eva@example.pt', created: T, seen: T, confirmed: true, admin: false, online: true, discord: false, reset: false, ban: null, reports: [] };

  it('what an admin reads: since when, confirmed, online, the ban, the reports; nothing else', () => {
    expect(playerLines(p)).toEqual(['Email: eva@example.pt (confirmed)', 'Account since 2026-12-05 09:30 UTC', 'Online now', 'Not banned', 'No reports about them']);
    expect(playerLines({ ...p, email: null })[0]).toBe('No email (an account made with Discord)');
    const q: AdminPlayer = { ...p, confirmed: false, online: false, admin: true, ban: { until: T + DAY, reason: 'spoiling', by: 'Boss', created: T }, reports: [report(), report({ id: 2, handled: true })] };
    expect(playerLines(q)).toEqual(['Email: eva@example.pt (not confirmed)', 'Account since 2026-12-05 09:30 UTC', 'Not online (last 2026-12-05 09:30 UTC)', 'An admin', 'Banned until 2026-12-06 09:30 UTC: spoiling (by Boss, 2026-12-05 09:30 UTC)', '2 reports about them (1 not handled)']);
    expect(playerLines({ ...p, online: false, seen: null })[2]).toBe('Not online (never was)');
    expect(playerLines({ ...p, reset: true })[3]).toBe('Password reset by an admin: the player has not set a new one yet');
    expect(playerLines({ ...p, ban: { until: null, reason: 'x', by: null, created: T }, reports: [report()] }).slice(3)).toEqual(['Banned for good: x', '1 report about them (1 not handled)']);
  });

  it('what may be pressed: not a ban of an admin or of oneself; a lift only of a ban', () => {
    expect(playerMay(p, 'Boss')).toEqual({ ban: '', lift: 'not banned', rename: '', reset: '' });
    // (a password reset: not of an account with no password, of oneself, of an admin, of one reset already)
    expect(playerMay({ ...p, discord: true }, 'Boss').reset).toBe('an account made with Discord has no password');
    expect(playerMay({ ...p, name: 'boss', admin: true }, 'Boss').reset).toContain('your own password');
    expect(playerMay({ ...p, admin: true }, 'Boss').reset).toBe('an admin’s password is not reset by another');
    expect(playerMay({ ...p, reset: true }, 'Boss').reset).toContain('reset already');
    expect(playerMay({ ...p, admin: true }, 'Boss').ban).toBe('an admin cannot be banned');
    expect(playerMay({ ...p, name: 'BOSS', admin: true }, 'Boss').ban).toBe('you cannot ban yourself');
    expect(playerMay({ ...p, ban: { until: null, reason: 'x', by: null, created: T } }, 'Boss').lift).toBe('');
  });

  it('a search: what it takes, a row, what it came to', () => {
    expect([searchWhy(''), searchWhy(' e '), searchWhy('ev'), searchWhy('@e')].map((w) => w === '')).toEqual([false, false, true, true]);
    expect(searchWhy('e')).toBe('Type 2 characters or more: a part of a name or of an email.');
    const r: AdminPlayerRow = { name: 'Eva', email: 'eva@example.pt', confirmed: true, banned: false, online: false, seen: T };
    expect(playerRow(r)).toEqual({ name: 'Eva', rest: 'eva@example.pt · last online 2026-12-05 09:30 UTC' });
    expect(playerRow({ ...r, confirmed: false, banned: true, online: true }).rest).toBe('eva@example.pt (not confirmed) · banned · online now');
    expect(playerRow({ ...r, email: null, seen: null }).rest).toBe('no email (Discord) · never online');
    expect(seenLine({ online: true, seen: null })).toBe('online now');
    expect(searchLine({ rows: [], more: false })).toBe('No player’s name or email holds that.');
    expect(searchLine({ rows: [r], more: false })).toBe('1 player matches.');
    expect(searchLine({ rows: [r, r], more: false })).toBe('2 players match.');
    expect(searchLine({ rows: [r, r], more: true })).toBe(`More than ${SEARCH_ROWS} players match: the first ${SEARCH_ROWS} are shown. Narrow the search.`);
  });

  it('a ban\'s form: a reason, days or nothing for good', () => {
    expect(banWhy('', '1')).toContain('reason');
    expect(banWhy('   ', '')).toContain('reason');
    expect(banWhy('x'.repeat(201), '')).toContain('200');
    expect([banWhy('x', ''), banWhy('x', '1'), banWhy('x', '0,5'), banWhy('x', ' 3650 ')]).toEqual(['', '', '', '']);
    for (const d of ['0', '-1', 'x', '3651', 'Infinity']) expect(banWhy('x', d), d).toContain('Days');
    expect([banDays(''), banDays(' '), banDays('2'), banDays('0,5')]).toEqual([null, null, 2, 0.5]);
    expect([banTill(null), banTill(T)]).toEqual(['for good', 'until 2026-12-05 09:30 UTC']);
  });
});

describe('what asks first', () => {
  it('a ban for good, a rename, a restart, a group back as shipped; not a ban with an end, nor a group with nothing changed', () => {
    expect(sureOf({ t: 'ban', name: 'Eva', days: 1 })).toBe('');
    expect(sureOf({ t: 'ban', name: 'Eva', days: null })).toContain('Ban Eva for good?');
    expect(sureOf({ t: 'rename', name: 'Eva', to: 'Evita' })).toContain('Rename Eva to Evita?');
    expect(sureOf({ t: 'rename', name: 'Eva', to: '' })).toContain('Player NNNNN');
    expect(sureOf({ t: 'drain', minutes: 1 })).toContain('in 1 minute?');
    expect(sureOf({ t: 'drain', minutes: 10 })).toContain('in 10 minutes?');
    expect(sureOf({ t: 'shipped-group', group: 'goals', n: 2 })).toContain('Put 2 settings of "Goals" back as shipped?');
    expect(sureOf({ t: 'shipped-group', group: 'goals', n: 0 })).toBe('');
    expect([drainMinutes('10'), drainMinutes('0'), drainMinutes('0,5'), drainMinutes('1440'), drainMinutes('1441'), drainMinutes('-1'), drainMinutes(''), drainMinutes('x')]).toEqual([10, 0, 0.5, 1440, null, null, null, null]);
  });
});

describe('the server tab', () => {
  it('the numbers as rows; a restart with the time it has left', () => {
    const s: AdminStats = { seconds: 80, uptime: 7200, connections: 4, online: 3, rooms: 2, matches: 1, draining: null, loop: { p50: 0.1, p95: 1.2, p99: 3, max: 40, samples: 100 }, starts: { n: 0, p50: 0, p95: 0, max: 0 }, memory: { rss: 80, heap: 20, buffers: 2 }, cpu: 1.5 };
    const rows = Object.fromEntries(statRows(s, T));
    expect(rows).toMatchObject({ Connections: '4 (3 identified)', Rooms: '2', 'Matches in play': '1', Restart: 'not set', 'Making a match': 'none yet', Memory: '80 MB in all · heap 20 MB · buffers 2 MB', Processor: '1.5% of one core', 'Measured over': '80 s', 'Up for': '2.0 h' });
    expect(rows["The loop's stall"]).toBe('p50 0.1 ms · p95 1.2 ms · p99 3 ms · worst 40 ms');
    expect(Object.fromEntries(statRows({ ...s, draining: T + 7 * 60_000, starts: { n: 3, p50: 40, p95: 90, max: 120 } }, T))).toMatchObject({ Restart: 'at 2026-12-05 09:37 UTC (in 7 min)', 'Making a match': '3 made · p50 40 ms · p95 90 ms · worst 120 ms' });
    expect([span(0), span(89), span(90), span(3600), span(5400), span(86400 * 3), span(-5)]).toEqual(['0 s', '89 s', '2 min', '60 min', '1.5 h', '3.0 days', '0 s']);
    expect(when(0)).toBe('1970-01-01 00:00 UTC');
  });
});

describe('the history tab', () => {
  const labels = new Map([['goals.daily', 'Daily goals']]);
  const entry = (what: AdminEntry['what'], undone: number | null = null): AdminEntry => ({ id: 5, at: T, by: 'Boss', what, undone });

  it('what was done, in words', () => {
    expect(whatLine({ kind: 'setting', id: 'goals.daily', from: null, to: 4 }, labels)).toBe('Setting "Daily goals": as shipped → 4');
    expect(whatLine({ kind: 'setting', id: 'gone.one', from: 4, to: null }, labels)).toBe('Setting "gone.one": 4 → as shipped');
    expect(whatLine({ kind: 'ban', name: 'Eva', until: T + DAY, reason: 'spoiling', created: T })).toBe('Banned Eva until 2026-12-06 09:30 UTC: spoiling');
    expect(whatLine({ kind: 'ban', name: 'Eva', until: null, reason: 'spoiling', created: T })).toBe('Banned Eva for good: spoiling');
    expect(whatLine({ kind: 'unban', name: 'Eva', until: null, reason: 'spoiling' })).toBe('Lifted the ban of Eva (for good: spoiling)');
    expect(whatLine({ kind: 'rename', from: 'Eva', to: 'Evita' })).toBe('Renamed Eva → Evita');
    expect(whatLine({ kind: 'drain', until: T })).toBe('Set the server to restart at 2026-12-05 09:30 UTC');
    expect(whatLine({ kind: 'drain', until: null })).toBe('Called the restart off');
    expect(whatLine({ kind: 'report', report: 3, handled: true, about: 'Eva' })).toBe('Handled report 3 (about Eva)');
    expect(whatLine({ kind: 'report', report: 3, handled: false, about: 'Eva' })).toBe('Opened report 3 again (about Eva)');
    expect(whatLine({ kind: 'undo', of: 2, what: { kind: 'rename', from: 'Eva', to: 'Evita' } })).toBe('Undid entry 2: Renamed Eva → Evita');
    expect(whatLine({ kind: 'lookup', name: 'Eva', by: 'name' })).toBe('Looked Eva up, and saw its email');
    expect(whatLine({ kind: 'lookup', name: 'Eva', by: 'email' })).toBe('Found Eva by its email');
    expect(whatLine({ kind: 'lookup', name: '', by: 'email' })).toBe('Looked for an email that is no account’s');
    expect(whatLine({ kind: 'search', searches: 1, rows: 1 })).toBe('Searched the players once: 1 row shown, emails with them');
    expect(whatLine({ kind: 'search', searches: 4, rows: 31 })).toBe('Searched the players 4 times: 31 rows shown, emails with them');
    expect(whatLine({ kind: 'reset', name: 'Eva' })).toBe('Reset the password of Eva');
    expect(entryLine(entry({ kind: 'drain', until: null }, 9))).toEqual({ head: '2026-12-05 09:30 UTC · Boss', text: 'Called the restart off', undone: 'undone (entry 9)' });
  });

  it('which rows have Undo, and what the others say', () => {
    expect(undoOf(entry({ kind: 'setting', id: 'a', from: null, to: 1 }))).toEqual({ may: true, why: '' });
    expect(undoOf(entry({ kind: 'ban', name: 'Eva', until: null, reason: 'x', created: T })).may).toBe(true);
    expect(undoOf(entry({ kind: 'rename', from: 'a', to: 'b' })).may).toBe(true);
    expect(undoOf(entry({ kind: 'report', report: 1, handled: true, about: 'Eva' })).may).toBe(true);
    expect(undoOf(entry({ kind: 'drain', until: T })).may).toBe(true);
    const lift = undoOf(entry({ kind: 'unban', name: 'Eva', until: null, reason: 'x' }));
    expect([lift.may, lift.why]).toEqual([false, expect.stringContaining('a new ban, which an admin gives on purpose')]);
    expect(undoOf(entry({ kind: 'drain', until: null })).may).toBe(false);
    expect(undoOf(entry({ kind: 'lookup', name: 'Eva', by: 'email' }))).toEqual({ may: false, why: 'a look-up is not undone' });
    expect(undoOf(entry({ kind: 'search', searches: 2, rows: 9 }))).toEqual({ may: false, why: 'a search is not undone' });
    const reset = undoOf(entry({ kind: 'reset', name: 'Eva' }));
    expect([reset.may, reset.why]).toEqual([false, 'a password reset is not undone: the old password does not come back, the player sets a new one by their own email']);
    expect(undoRefusal({ what: { kind: 'reset', name: 'Eva' }, undone: null })).toBe(reset.why);
    expect(undoOf(entry({ kind: 'undo', of: 1, what: { kind: 'drain', until: T } })).may).toBe(false);
    // (one undone already: no button, and its row says by which entry, not why)
    expect(undoOf(entry({ kind: 'rename', from: 'a', to: 'b' }, 7))).toEqual({ may: false, why: '' });
  });

  it('the pages', () => {
    expect(pageOf(0, 0, 50)).toEqual({ page: 1, pages: 1, newer: null, older: null });
    expect(pageOf(0, 50, 50)).toEqual({ page: 1, pages: 1, newer: null, older: null });
    expect(pageOf(0, 120, 50)).toEqual({ page: 1, pages: 3, newer: null, older: 50 });
    expect(pageOf(50, 120, 50)).toEqual({ page: 2, pages: 3, newer: 0, older: 100 });
    expect(pageOf(100, 120, 50)).toEqual({ page: 3, pages: 3, newer: 50, older: null });
  });
});

describe('the accounts in numbers', () => {
  const a: AdminAccounts = { at: T, total: 200, confirmed: 150, email: 180, discord: 20, online: 7, banned: 2, never: 10, active: { d1: 20, d7: 60, d30: 100 }, inactive: { d30: 100, d90: 40, d365: 5 }, days: [{ day: Date.UTC(2026, 11, 3), n: 0 }, { day: Date.UTC(2026, 11, 4), n: 6 }, { day: Date.UTC(2026, 11, 5), n: 3 }] };

  it('the tab is there, after Players', () => {
    expect(ADMIN_TABS.map(([id]) => id)).toEqual(['reports', 'players', 'accounts', 'server', 'settings', 'history']);
  });

  it('a row each, with its share of all the accounts', () => {
    expect(accountRows(a)).toEqual([
      ['Accounts', '200'],
      ['Email confirmed', '150 (75%)'],
      ['Email not confirmed', '50 (25%)'],
      ['Sign in with a password', '180 (90%)'],
      ['Sign in with Discord', '20 (10%)'],
      ['Online now', '7'],
      ['Banned now', '2'],
      ['Active in the last day', '20 (10%)'],
      ['Active in the last 7 days', '60 (30%)'],
      ['Active in the last 30 days', '100 (50%)'],
      ['Not active for more than 30 days', '100 (50%)'],
      ['Not active for more than 90 days', '40 (20%)'],
      ['Not active for more than a year', '5 (3%)'],
      ['Never online', '10 (5%)'],
    ]);
    // (no account at all: no share of nothing)
    expect(accountRows({ ...a, total: 0, confirmed: 0 })[1]).toEqual(['Email confirmed', '0']);
  });

  it('the new accounts of each day as bars, the longest the whole width', () => {
    expect(dayBars(a.days)).toEqual([{ day: '2026-12-03', n: 0, share: 0 }, { day: '2026-12-04', n: 6, share: 1 }, { day: '2026-12-05', n: 3, share: 0.5 }]);
    expect(dayBars([{ day: T, n: 0 }])[0].share).toBe(0);
  });

  it('a password reset asks first, and says what it does; an email not confirmed is said', () => {
    const q = sureOf({ t: 'reset', name: 'Eva', confirmed: true });
    expect(q).toContain('Reset the password of Eva?');
    expect(q).toContain('signed out everywhere');
    expect(q).toContain('their own email');
    expect(q).toContain('not undone');
    expect(q).not.toContain('not confirmed');
    expect(sureOf({ t: 'reset', name: 'Eva', confirmed: false })).toContain('Their email is not confirmed: if it is not theirs, they cannot come back.');
  });
});
