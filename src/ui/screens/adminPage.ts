import type { AccountClient, Answer } from '../../net/account';
import { HISTORY_PAGE, type AdminAccounts, type AdminHistory, type AdminPlayer, type AdminPlayers, type AdminReport, type AdminReports, type AdminSetting, type AdminStats } from '../../net/admin';
import { accountRows, ADMIN_TABS, banDays, banTill, banWhy, drainMinutes, entryLine, groupOf, dayBars, pageOf, playerLines, playerMay, playerRow, searchLine, searchWhy, reasonText, reportLine, reportsShown, reportTarget, settingGroups, settingHelp, statRows, sureOf, undoOf, when, type AdminAct, type AdminTab, type ReportFilter } from '../../online/admin';
import { settingRow } from '../tuning';
import { button, el } from './dom';

export interface AdminPageHooks {
  /** The admin's own name. */
  me(): string;
  onPick(strong: boolean): void;
}

/** How often the Server tab asks for the numbers again while it is up and the page is seen (ms). */
const STATS_EVERY = 5000;

/**
 * The hub's Admin page, there only for an account the server says is an admin (the server refuses everyone else
 * whatever the page shows): Reports, Players, Accounts, Server, Settings and History, over the admin's calls. It draws what the
 * server answers and what `online/admin.ts` words; what is not taken back by a press asks first, in the page.
 */
export class AdminPage {
  readonly root = el('div', 'hub-part admin');
  private readonly tabs = el('div', 'admin-tabs');
  private readonly note = el('p', 'hub-note');
  private readonly asking = el('div', 'admin-ask');
  private readonly body = el('div', 'admin-body');
  private tab: AdminTab = 'reports';
  private up = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  // (what the server last said, a tab each)
  private reports: AdminReports | null = null;
  private filter: ReportFilter = 'open';
  private player: AdminPlayer | null = null;
  /** What the last search found (null: none made). */
  private found: AdminPlayers | null = null;
  private accounts: AdminAccounts | null = null;
  private stats: AdminStats | null = null;
  private settings: AdminSetting[] | null = null;
  private search = '';
  private changedOnly = false;
  private history: AdminHistory | null = null;
  /** What is typed and not yet sent, kept over a redraw. */
  private readonly typed = { find: '', reason: '', days: '', to: '', minutes: '10' };

  constructor(
    private readonly client: AccountClient,
    private readonly hooks: AdminPageHooks,
  ) {
    this.tabs.setAttribute('role', 'tablist');
    for (const [id, name] of ADMIN_TABS) {
      const b = button(name, 'hub-small', () => {
        this.hooks.onPick(false);
        this.show(id);
      });
      b.dataset.tab = id;
      b.setAttribute('role', 'tab');
      this.tabs.append(b);
    }
    this.note.setAttribute('role', 'status');
    this.asking.hidden = true;
    this.asking.setAttribute('role', 'alertdialog');
    this.root.append(el('h3', '', 'Admin'), this.tabs, this.asking, this.note, this.body);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.up && this.tab === 'server') void this.load();
    });
  }

  open(): void {
    this.up = true;
    this.say('');
    this.show(this.tab);
  }

  close(): void {
    this.up = false;
    this.unask();
    this.tick(false);
  }

  private say(text: string): void {
    this.note.textContent = text;
  }

  private show(tab: AdminTab): void {
    // (what one tab said is not another's to say)
    if (tab !== this.tab) this.say('');
    this.tab = tab;
    this.unask();
    for (const b of this.tabs.children) {
      const on = (b as HTMLElement).dataset.tab === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    }
    this.tick(tab === 'server');
    this.draw();
    void this.load();
  }

  /** The Server tab's numbers, asked again each few seconds while it is up and the page is seen. */
  private tick(on: boolean): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = on && this.up ? setInterval(() => !document.hidden && this.up && this.tab === 'server' && void this.load(), STATS_EVERY) : null;
  }

  /** What an answer says when it is a refusal (and nothing, when it is not). */
  private took<T>(r: Answer<T>): r is { ok: true; value: T } {
    if (!r.ok) this.say(r.why === 'for admins' ? 'This account is not an admin.' : `Not done: ${r.why}.`);
    return r.ok;
  }

  /** The tab's data, asked anew; drawn when it comes (if the tab is still the one). */
  private async load(): Promise<void> {
    const tab = this.tab;
    if (tab === 'reports') {
      const r = await this.client.adminReports();
      if (this.took(r)) this.reports = r.value;
    } else if (tab === 'players') {
      if (this.player) await this.card(this.player.name, false);
    } else if (tab === 'accounts') {
      const r = await this.client.adminAccounts();
      if (this.took(r)) this.accounts = r.value;
    } else if (tab === 'server') {
      const r = await this.client.adminStats();
      if (this.took(r)) this.stats = r.value;
    } else if (tab === 'settings') {
      const r = await this.client.adminSettings();
      if (this.took(r)) this.settings = r.value.settings;
    } else {
      const [h, s] = await Promise.all([this.client.adminHistory(this.history?.offset ?? 0), this.settings ? null : this.client.adminSettings()]);
      if (this.took(h)) this.history = h.value;
      if (s?.ok) this.settings = s.value.settings;
    }
    if (this.up && this.tab === tab) this.draw();
  }

  /** A call that changes something: said when done (or why not), and the tab read anew. */
  private async act<T>(call: Promise<Answer<T>>, done: (v: T) => string): Promise<boolean> {
    const r = await call;
    if (this.took(r)) this.say(done(r.value));
    await this.load();
    return r.ok;
  }

  /** What is not taken back by a press asks first, here in the page ('' : done at once). */
  private sure(a: AdminAct, yes: string, go: () => void): void {
    const question = sureOf(a);
    if (question === '') return go();
    const no = button('No', 'hub-small', () => this.unask());
    this.asking.replaceChildren(
      el('p', '', question),
      button(yes, 'hub-go', () => {
        this.unask();
        go();
      }),
      no,
    );
    this.asking.hidden = false;
    no.focus();
  }

  private unask(): void {
    this.asking.hidden = true;
    this.asking.replaceChildren();
  }

  private small(text: string, label: string, act: () => void, why = ''): HTMLButtonElement {
    const b = button(text, 'lobby-small', () => {
      this.hooks.onPick(false);
      act();
    });
    b.setAttribute('aria-label', label);
    if (why) {
      b.disabled = true;
      b.title = why;
    }
    return b;
  }

  private field(name: string, placeholder: string, key: keyof AdminPage['typed'], most: number): HTMLInputElement {
    const i = el('input');
    i.name = name;
    i.placeholder = placeholder;
    i.maxLength = most;
    i.spellcheck = false;
    i.setAttribute('autocomplete', 'off');
    i.setAttribute('aria-label', placeholder);
    i.value = this.typed[key];
    i.addEventListener('input', () => (this.typed[key] = i.value));
    return i;
  }

  private draw(): void {
    // (what is being typed is not drawn over: the Server tab's numbers come each few seconds)
    const at = document.activeElement as HTMLInputElement | null;
    const typing = at && at.tagName === 'INPUT' && this.body.contains(at) ? { name: at.name, start: at.selectionStart, end: at.selectionEnd } : null;
    const parts = this.tab === 'reports' ? this.drawReports() : this.tab === 'players' ? this.drawPlayers() : this.tab === 'accounts' ? this.drawAccounts() : this.tab === 'server' ? this.drawServer() : this.tab === 'settings' ? this.drawSettings() : this.drawHistory();
    this.body.className = `admin-body admin-${this.tab}`;
    this.body.replaceChildren(...parts);
    if (typing?.name) {
      const again = this.body.querySelector<HTMLInputElement>(`input[name="${typing.name}"]`);
      again?.focus();
      if (again && again.type !== 'number' && again.type !== 'range') again.setSelectionRange(typing.start, typing.end);
    }
  }

  private waiting(): HTMLElement[] {
    return [el('p', 'settings-note', 'Asking the server…')];
  }

  // ---- Reports

  private reportRow(r: AdminReport): HTMLElement {
    const row = el('div', `admin-row report${r.handled ? ' handled' : ''}`);
    const text = el('div', 'admin-text');
    text.append(el('b', '', reportLine(r)), el('span', '', reasonText(r.reason)));
    row.append(text);
    row.append(
      this.small(r.handled ? 'Open again' : 'Handled', r.handled ? `Open report ${r.id} again` : `Report ${r.id} is handled`, () => void this.act(this.client.adminHandled(r.id, !r.handled), () => (r.handled ? 'The report is open again.' : 'The report is handled.'))),
    );
    const target = reportTarget(r);
    if (target) row.append(this.small('Ban', `Ban ${target}: to its page`, () => this.toPlayer(target, 'reason')), this.small('Rename', `Rename ${target}: to its page`, () => this.toPlayer(target, 'to')));
    return row;
  }

  private drawReports(): HTMLElement[] {
    const d = this.reports;
    if (!d) return this.waiting();
    const out: HTMLElement[] = [];
    const filter = el('div', 'admin-filter');
    for (const [id, name] of [['open', 'Not handled'], ['handled', 'Handled']] as const) {
      const b = button(`${name} · ${reportsShown(d.reports, id).length}`, `hub-small${this.filter === id ? ' on' : ''}`, () => {
        this.filter = id;
        this.draw();
      });
      b.setAttribute('aria-pressed', String(this.filter === id));
      filter.append(b);
    }
    out.push(filter);
    const shown = reportsShown(d.reports, this.filter);
    if (shown.length === 0) out.push(el('p', 'settings-note', this.filter === 'open' ? 'No report waits.' : 'No report was handled yet.'));
    out.push(...shown.map((r) => this.reportRow(r)));
    out.push(el('i', 'friends-title', 'Reported by three accounts or more in a week'));
    if (d.often.length === 0) out.push(el('p', 'settings-note', 'Nobody.'));
    for (const q of d.often) {
      const row = el('div', 'admin-row');
      row.append(el('div', 'admin-text', `${q.name} · ${q.by} different accounts`), this.small('See', `See ${q.name}`, () => this.toPlayer(q.name, '')));
      out.push(row);
    }
    out.push(el('i', 'friends-title', 'Names that read as an older account’s'));
    if (d.clashes.length === 0) out.push(el('p', 'settings-note', 'None.'));
    for (const name of d.clashes) {
      const row = el('div', 'admin-row');
      row.append(el('div', 'admin-text', name), this.small('Rename', `Rename ${name}: to its page`, () => this.toPlayer(name, 'to')));
      out.push(row);
    }
    out.push(el('i', 'friends-title', 'Banned now'));
    if (d.bans.length === 0) out.push(el('p', 'settings-note', 'Nobody.'));
    for (const b of d.bans) {
      const row = el('div', 'admin-row');
      row.append(el('div', 'admin-text', `${b.name} · ${banTill(b.until)} · ${b.reason}${b.by ? ` · by ${b.by}` : ''}`), this.small('See', `See ${b.name}`, () => this.toPlayer(b.name, '')));
      out.push(row);
    }
    return out;
  }

  // ---- Players

  /** To a player's card (from a report's row), the field to type in next focused. */
  private toPlayer(name: string, focus: 'reason' | 'to' | ''): void {
    this.typed.find = name;
    this.tab = 'players';
    this.player = null;
    this.found = null;
    this.show('players');
    void this.card(name, true).then(() => {
      if (focus) this.body.querySelector<HTMLInputElement>(`input[name="${focus}"]`)?.focus();
    });
  }

  /** A player's card, by its whole name. */
  private async card(name: string, tell: boolean): Promise<void> {
    const r = await this.client.adminPlayer(name);
    if (r.ok) this.player = r.value;
    else if (tell) {
      this.player = null;
      this.say(r.why === 'no such player' ? `No player is named "${name}".` : `Not done: ${r.why}.`);
    }
    if (tell && this.up && this.tab === 'players') this.draw();
  }

  /** The players whose name or email holds what is typed; one alone: its card at once. */
  private async find(text: string): Promise<void> {
    const r = await this.client.adminPlayers(text);
    this.player = null;
    this.found = null;
    if (this.took(r)) {
      this.found = r.value;
      this.say(searchLine(r.value));
      if (r.value.rows.length === 1) await this.card(r.value.rows[0].name, false);
    }
    if (this.up && this.tab === 'players') this.draw();
  }

  private drawPlayers(): HTMLElement[] {
    const form = el('form', 'friends-add');
    const label = el('label');
    const input = this.field('find', 'A part of a name, or of an email', 'find', 254);
    label.append(el('span', '', 'Find players'), input);
    const go = el('button', 'hub-go', 'Find');
    go.type = 'submit';
    form.append(label, go);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const why = searchWhy(input.value);
      if (why) return this.say(why);
      this.say('');
      void this.find(input.value.trim());
    });
    const p = this.player;
    const about = el('p', 'settings-note', 'Emails are shown for support and security only. Each search that shows them, and each card opened, is written in the History.');
    const head: HTMLElement[] = [form, about];
    // (the rows of the search: one is opened by its button)
    const rows = this.found?.rows ?? [];
    if (rows.length > 1 || (rows.length === 1 && !p)) {
      const list = el('div', 'admin-found');
      for (const r of rows) {
        const line = playerRow(r);
        const row = el('div', `admin-row found${p && p.name === r.name ? ' open' : ''}`);
        const text = el('div', 'admin-text');
        text.append(el('b', '', line.name), el('span', '', line.rest));
        row.append(text, this.small('Open', `Open ${r.name}`, () => void this.card(r.name, true)));
        list.append(row);
      }
      head.push(list);
    }
    if (!p) return head;
    const may = playerMay(p, this.hooks.me());
    const card = el('div', 'admin-player');
    card.append(el('h4', '', p.name), ...playerLines(p).map((line) => el('p', '', line)));
    // ---- a ban, or its lift
    const ban = el('form', 'admin-form');
    const reason = this.field('reason', 'Why (the player reads it)', 'reason', 200);
    const days = this.field('days', 'Days (nothing: for good)', 'days', 8);
    days.inputMode = 'decimal';
    const banGo = el('button', 'hub-small', 'Ban');
    banGo.type = 'submit';
    if (may.ban) {
      banGo.disabled = reason.disabled = days.disabled = true;
      banGo.title = may.ban;
    }
    ban.append(reason, days, banGo);
    if (may.ban) ban.append(el('small', '', may.ban));
    ban.addEventListener('submit', (e) => {
      e.preventDefault();
      const why = banWhy(reason.value, days.value);
      if (why) return this.say(why);
      const d = banDays(days.value);
      this.sure({ t: 'ban', name: p.name, days: d }, 'Ban for good', () => {
        void this.act(this.client.adminBan(p.name, reason.value.trim(), d), (v) => `${p.name} is banned ${banTill(v.until)}.`).then((ok) => {
          if (ok) this.typed.reason = this.typed.days = '';
          this.draw();
        });
      });
    });
    card.append(ban);
    if (!may.lift) card.append(this.small('Lift the ban', `Lift the ban of ${p.name}`, () => void this.act(this.client.adminLift(p.name), () => `The ban of ${p.name} is lifted.`)));
    // ---- another name
    const rename = el('form', 'admin-form');
    const to = this.field('to', 'New name (nothing: "Player NNNNN")', 'to', 20);
    const renameGo = el('button', 'hub-small', 'Rename');
    renameGo.type = 'submit';
    rename.append(to, renameGo);
    rename.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = to.value.trim();
      this.sure({ t: 'rename', name: p.name, to: name }, 'Rename', () => {
        void this.client.adminRename(p.name, name).then(async (r) => {
          if (this.took(r)) {
            this.say(`${p.name} is ${r.value.name} now.`);
            this.typed.to = '';
            this.typed.find = r.value.name;
            await this.card(r.value.name, false);
          }
          this.draw();
        });
      });
    });
    card.append(rename);
    // ---- the password reset (the player sets the new one, by their own email: no link is the admin's to see)
    const reset = this.small(
      'Reset password',
      `Reset the password of ${p.name}`,
      () => this.sure({ t: 'reset', name: p.name, confirmed: p.confirmed }, 'Reset the password', () => void this.act(this.client.adminResetPassword(p.name), () => `The password of ${p.name} is reset: they are signed out, and set a new one by their email when they next sign in.`)),
      may.reset,
    );
    card.append(reset);
    if (may.reset) card.append(el('small', '', `No password reset: ${may.reset}.`));
    // ---- the reports about them
    const out: HTMLElement[] = [...head, card];
    if (p.reports.length > 0) out.push(el('i', 'friends-title', `Reports about ${p.name}`), ...p.reports.map((r) => this.reportRow(r)));
    return out;
  }

  // ---- Accounts

  private drawAccounts(): HTMLElement[] {
    const a = this.accounts;
    if (!a) return this.waiting();
    const list = el('dl', 'admin-stats');
    for (const [name, value] of accountRows(a)) list.append(el('dt', '', name), el('dd', '', value));
    const days = el('div', 'admin-days');
    days.setAttribute('role', 'table');
    days.setAttribute('aria-label', 'New accounts by day');
    for (const d of dayBars(a.days)) {
      const row = el('div', 'admin-day');
      row.setAttribute('role', 'row');
      const bar = el('i');
      bar.style.width = `${Math.round(d.share * 100)}%`;
      const track = el('span', 'admin-bar');
      track.append(bar);
      row.append(el('span', '', d.day), track, el('b', '', String(d.n)));
      days.append(row);
    }
    return [
      el('p', 'settings-note', `Counted at ${when(a.at)}. An account is active on the day it was last online (one that never was: the day it was made). Deleted accounts are not counted.`),
      list,
      this.small('Refresh', 'Count the accounts again', () => void this.load()),
      el('i', 'friends-title', `New accounts by day (UTC), the last ${a.days.length} days`),
      days,
    ];
  }

  // ---- Server

  private drawServer(): HTMLElement[] {
    const s = this.stats;
    if (!s) return this.waiting();
    const list = el('dl', 'admin-stats');
    for (const [name, value] of statRows(s, Date.now())) list.append(el('dt', '', name), el('dd', '', value));
    const out: HTMLElement[] = [list, this.small('Refresh', 'Ask the server for its numbers again', () => void this.load())];
    out.push(el('i', 'friends-title', 'Restart'));
    const form = el('form', 'admin-form');
    const minutes = this.field('minutes', 'Minutes', 'minutes', 5);
    minutes.inputMode = 'decimal';
    const go = el('button', 'hub-small', s.draining === null ? 'Restart in so many minutes' : 'Set another time');
    go.type = 'submit';
    form.append(minutes, go);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const m = drainMinutes(minutes.value);
      if (m === null) return this.say('Minutes: a number from 0 to 1440.');
      this.sure({ t: 'drain', minutes: m }, 'Set the restart', () => void this.act(this.client.adminDrain(m), (v) => (v.draining === null ? 'No restart is set.' : `The server restarts at ${when(v.draining)}: every player sees the bar.`)));
    });
    out.push(el('p', 'settings-note', s.draining === null ? 'No restart is set. Setting one tells every player, with a bar; no new room or match begins after that time.' : `The server restarts at ${when(s.draining)}.`), form);
    if (s.draining !== null) out.push(this.small('Not after all', 'Call the restart off', () => void this.act(this.client.adminDrain(null), () => 'The restart is called off.')));
    return out;
  }

  // ---- Settings

  private drawSettings(): HTMLElement[] {
    const all = this.settings;
    if (!all) return this.waiting();
    const box = el('div', 'admin-tuning');
    const bar = el('div', 'tuning-bar');
    const search = el('input');
    search.type = 'search';
    search.name = 'search';
    search.placeholder = 'Search settings';
    search.setAttribute('aria-label', 'Search settings');
    search.value = this.search;
    search.addEventListener('input', () => {
      this.search = search.value;
      this.draw();
    });
    const only = button('Changed only', this.changedOnly ? 'on' : '', () => {
      this.changedOnly = !this.changedOnly;
      this.draw();
    });
    only.setAttribute('aria-pressed', String(this.changedOnly));
    const n = all.filter((s) => s.changed).length;
    bar.append(search, only, el('span', 'admin-count', n === 0 ? `${all.length} settings, all as shipped` : `${all.length} settings, ${n} changed`));
    const list = el('div', 'tuning-list');
    const put = (s: AdminSetting, value: number | null): void =>
      void this.client.adminSet(s.id, value).then((r) => {
        if (this.took(r)) {
          this.settings = r.value.settings;
          this.say(value === null ? `"${s.label}" is as shipped again.` : `"${s.label}" is ${value}${s.unit ? ` ${s.unit}` : ''} now.`);
        }
        this.draw();
      });
    for (const g of settingGroups(all, this.search, this.changedOnly)) {
      const section = el('section');
      const head = el('h3', '', g.name);
      const changed = all.filter((s) => s.changed && groupOf(s.id) === g.id);
      const back = button('Group as shipped', 'admin-group-back', () =>
        this.sure({ t: 'shipped-group', group: g.id, n: changed.length }, 'As shipped', () => {
          void (async () => {
            let done = 0;
            for (const s of changed) {
              const r = await this.client.adminSet(s.id, null);
              if (!this.took(r)) break;
              this.settings = r.value.settings;
              done++;
            }
            if (done === changed.length) this.say(`${done} ${done === 1 ? 'setting' : 'settings'} of "${g.name}" back as shipped.`);
            this.draw();
          })();
        }),
      );
      back.disabled = g.changed === 0;
      back.setAttribute('aria-label', `${g.name}: every setting back as shipped`);
      if (g.changed > 0) head.append(el('em', '', ` ${g.changed} changed`));
      head.append(back);
      section.append(head);
      for (const s of g.settings) {
        const row = settingRow(s, s.now, s.changed, (v) => put(s, v), () => put(s, null));
        row.append(el('small', 'tuning-help', settingHelp(s)));
        section.append(row);
      }
      list.append(section);
    }
    if (!list.firstChild) list.append(el('p', 'tuning-none', 'Nothing matches.'));
    box.append(bar, list);
    return [el('p', 'settings-note', 'The server’s own settings. A change takes effect at once, and is written in the History.'), box];
  }

  // ---- History

  private drawHistory(): HTMLElement[] {
    const h = this.history;
    if (!h) return this.waiting();
    const labels = new Map((this.settings ?? []).map((s) => [s.id, s.label] as const));
    const out: HTMLElement[] = [el('p', 'settings-note', 'What admins did, the newest first. Undo puts back what was there before, if nothing changed since.')];
    if (h.entries.length === 0) out.push(el('p', 'settings-note', 'Nothing yet.'));
    for (const e of h.entries) {
      const line = entryLine(e, labels);
      const row = el('div', `admin-row entry${e.undone !== null ? ' undone' : ''}`);
      row.dataset.entry = String(e.id);
      const text = el('div', 'admin-text');
      text.append(el('span', '', `${e.id} · ${line.head}`), el('b', '', line.text));
      const undo = undoOf(e);
      if (line.undone) text.append(el('small', '', line.undone));
      else if (!undo.may) text.append(el('small', '', `No undo: ${undo.why}.`));
      row.append(text);
      if (undo.may) row.append(this.small('Undo', `Undo entry ${e.id}: ${line.text}`, () => void this.act(this.client.adminUndo(e.id), () => `Entry ${e.id} is undone.`)));
      out.push(row);
    }
    const p = pageOf(h.offset, h.total, HISTORY_PAGE);
    const to = (offset: number): void => {
      this.history = { entries: [], total: h.total, offset };
      void this.load();
    };
    if (p.pages > 1) {
      const pager = el('div', 'admin-pager');
      pager.append(this.small('Newer', 'The newer entries', () => p.newer !== null && to(p.newer), p.newer === null ? 'these are the newest' : ''), el('span', '', `Page ${p.page} of ${p.pages}`), this.small('Older', 'The older entries', () => p.older !== null && to(p.older), p.older === null ? 'these are the oldest' : ''));
      out.push(pager);
    }
    return out;
  }
}
