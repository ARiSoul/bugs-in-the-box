import { SPECIES } from '../game/species';
import type { AccountClient, MatchPage, PlayerPage, Rankings } from '../net/account';
import { lookName } from './goalsPage';
import { letters } from './lettering';

const PLURAL: Readonly<Record<string, string>> = { ant: 'Ants', spider: 'Spiders', cockroach: 'Cockroaches', bee: 'Bees' };
const MAPS: Readonly<Record<string, string>> = { 'pc-case': 'Tower Case', speaker: 'Studio Monitor', fridge: 'Mini Fridge', microwave: 'Microwave', desk: 'Desk', car: 'Car Dashboard' };
type Tab = 'all' | 'ant' | 'spider' | 'cockroach' | 'bee' | 'you';

/**
 * The rankings, over the menus: a tab each for the overall rankings and each creature's (the rated players with enough
 * games, by their rating less its doubt), where the player stands (signed in), and a player's own page (theirs, or
 * anyone's clicked: ratings and places, levels, last matches and how each went). In the settings page's style.
 */
export class RankingsPage {
  readonly root = document.createElement('div');
  private readonly body = document.createElement('div');
  private readonly tabs = document.createElement('div');
  private tab: Tab = 'all';
  /** The player whose page is shown (none: the tab's rankings). */
  private who: string | null = null;

  constructor(
    private readonly client: AccountClient,
    /** The signed-in player's name (none: not signed in). */
    private readonly me: () => string | null,
  ) {
    this.root.id = 'rankings';
    this.root.className = 'page';
    this.root.hidden = true;
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', 'Rankings');
    const box = document.createElement('div');
    box.className = 'settings-box';
    const title = document.createElement('div');
    title.className = 'settings-title';
    title.innerHTML = letters('Rankings', { fill: '#ffb547', each: 'slam1' });
    this.tabs.className = 'settings-tabs';
    const tabs: [Tab, string][] = [['all', 'Overall'], ...SPECIES.map((s) => [s.id as Tab, PLURAL[s.id] ?? s.id] as [Tab, string]), ['you', 'You']];
    for (const [t, name] of tabs) {
      const b = document.createElement('button');
      b.textContent = name;
      b.dataset.tab = t;
      b.addEventListener('click', () => {
        this.who = null;
        this.show(t);
      });
      this.tabs.append(b);
    }
    this.body.className = 'settings-body rank-body';
    const done = document.createElement('button');
    done.className = 'settings-done';
    done.innerHTML = `<span>${letters('Done', { fill: '#1b1206', ink: 'none', shadow: 'none', outline: 0, drop: 0 })}</span><kbd>Esc</kbd>`;
    done.addEventListener('click', () => this.close());
    box.append(title, this.tabs, this.body, done);
    this.root.append(box);
    document.body.append(this.root);
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'Escape' || this.root.hidden || e.defaultPrevented) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.close();
    });
    this.root.addEventListener('pointerdown', (e) => {
      if (e.target === this.root) this.close();
    });
  }

  open(): void {
    this.root.hidden = false;
    this.show(this.tab);
  }

  close(): void {
    this.root.hidden = true;
  }

  private show(t: Tab): void {
    this.tab = t;
    for (const b of this.tabs.children) (b as HTMLElement).classList.toggle('on', (b as HTMLElement).dataset.tab === t);
    this.body.innerHTML = '<p class="settings-note">Asking the server…</p>';
    const name = t === 'you' ? this.me() : this.who;
    if (name !== null) {
      void this.client.player(name).then((r) => {
        if (this.tab !== t) return;
        if (r.ok) this.drawPlayer(r.value);
        else this.say(t === 'you' && !this.me() ? 'Sign in (the Account tab of the settings) to see your own page.' : r.why);
      });
      return;
    }
    if (t === 'you') return this.say('Sign in (the Account tab of the settings) to see your own page.');
    void this.client.rankings(t).then((r) => {
      if (this.tab !== t) return;
      if (r.ok) this.drawRankings(r.value);
      else this.say(r.why);
    });
  }

  private say(text: string): void {
    this.body.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'settings-note';
    p.textContent = text;
    this.body.append(p);
  }

  private drawRankings(r: Rankings): void {
    this.body.innerHTML = '';
    const head = document.createElement('p');
    head.className = 'settings-note';
    head.textContent = `Ranked games only. Listed once you have played ${r.minGames}; the rating shown is the one the system is sure of.`;
    this.body.append(head);
    if (r.you) {
      const you = document.createElement('p');
      you.className = 'rank-you';
      you.textContent = r.you.rank ? `You are ${ordinal(r.you.rank)}, at ${r.you.rating} (${r.you.games} games, ${r.you.wins} won).` : `You have played ${r.you.games} ranked games: ${Math.max(0, r.minGames - r.you.games)} more and you are listed.`;
      this.body.append(you);
    }
    if (r.rows.length === 0) return this.body.append(note('Nobody yet: play a ranked room to be the first.'));
    const table = document.createElement('table');
    table.className = 'rank-table';
    table.innerHTML = '<thead><tr><th>#</th><th>Player</th><th>Rating</th><th>Games</th><th>Won</th></tr></thead>';
    const tb = document.createElement('tbody');
    for (const row of r.rows) {
      const tr = document.createElement('tr');
      if (r.you && row.name === r.you.name) tr.className = 'mine';
      tr.innerHTML = `<td>${row.rank}</td><td><button class="rank-name">${lookName(row.name, row.look)}</button></td><td>${row.rating}</td><td>${row.games}</td><td>${row.wins}</td>`;
      (tr.querySelector('button') as HTMLButtonElement).addEventListener('click', () => this.open_(row.name));
      tb.append(tr);
    }
    table.append(tb);
    this.body.append(table);
  }

  /** A player's page, from a name in the rankings or a match. */
  private open_(name: string): void {
    this.who = name;
    this.show(this.tab === 'you' ? 'all' : this.tab);
  }

  private drawPlayer(p: PlayerPage): void {
    this.body.innerHTML = '';
    const h = document.createElement('h4');
    h.className = 'rank-player';
    h.innerHTML = lookName(p.name, p.look);
    this.body.append(h, note(`Playing since ${new Date(p.since).toLocaleDateString()}.${p.level ? ` Player level ${p.level}.` : ''}`));
    const table = document.createElement('table');
    table.className = 'rank-table';
    table.innerHTML = '<thead><tr><th></th><th>Rating</th><th>Place</th><th>Games</th><th>Won</th><th>Level</th></tr></thead>';
    const tb = document.createElement('tbody');
    for (const scope of ['all', ...SPECIES.map((s) => s.id)]) {
      const r = p.ratings[scope];
      const tr = document.createElement('tr');
      const place = r ? (r.rank ? ordinal(r.rank) : `${Math.max(0, p.minGames - r.games)} to go`) : '–';
      tr.innerHTML = `<td>${scope === 'all' ? 'Overall' : (PLURAL[scope] ?? scope)}</td><td>${r ? r.rating : '–'}</td><td>${place}</td><td>${r?.games ?? 0}</td><td>${r?.wins ?? 0}</td><td>${scope === 'all' ? '' : (p.growth[scope] ?? 1)}</td>`;
      tb.append(tr);
    }
    table.append(tb);
    this.body.append(table);
    const last = document.createElement('h4');
    last.textContent = 'Last matches';
    this.body.append(last);
    if (p.matches.length === 0) return this.body.append(note('None yet.'));
    for (const m of p.matches) this.body.append(this.matchRow(m, p.name));
  }

  /** A match in a line: when, where, how it went for the player, and the others (their names lead to their pages). */
  private matchRow(m: MatchPage, name: string): HTMLElement {
    const row = document.createElement('div');
    row.className = 'rank-match';
    const me = m.players.find((q) => q.name === name);
    const r = me?.ratings.all;
    const sign = (n: number): string => (n >= 0 ? `+${n}` : String(n));
    const how = me ? (me.place === 1 ? 'Won' : `${ordinal(me.place)} of ${m.players.length}`) : '';
    row.innerHTML = `<span class="when">${new Date(m.ended).toLocaleDateString()} · ${MAPS[m.scenario] ?? m.scenario} · ${m.minutes} min${m.ranked ? '' : ' · casual'}</span><b class="${me?.place === 1 ? 'won' : ''}">${how}${r ? ` · ${r.before} → ${r.after} (${sign(r.after - r.before)})` : ''}</b>`;
    const who = document.createElement('span');
    who.className = 'others';
    for (const q of [...m.players].sort((a, b) => a.place - b.place)) {
      const b = document.createElement('button');
      b.className = 'rank-name';
      b.textContent = `${q.place}. ${q.name} (${PLURAL[q.species] ?? q.species})${q.left ? ' – left' : ''}`;
      b.addEventListener('click', () => this.open_(q.name));
      who.append(b);
    }
    row.append(who);
    return row;
  }
}

function note(text: string): HTMLElement {
  const p = document.createElement('p');
  p.className = 'settings-note';
  p.textContent = text;
  return p;
}

const ordinal = (n: number): string => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
