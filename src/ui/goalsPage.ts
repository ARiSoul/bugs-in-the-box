import type { AccountClient, GoalsPage as Page, GoalView, LookView, RewardView } from '../net/account';
import { letters } from './lettering';

type Tab = 'daily' | 'weekly' | 'quests' | 'achievements' | 'rewards';
const CHAINS: readonly [string, string][] = [
  ['ant', 'Ants'],
  ['spider', 'Spiders'],
  ['cockroach', 'Cockroaches'],
  ['bee', 'Bees'],
];
const KIND: Readonly<Record<RewardView['kind'], string>> = { boon: 'Boon', title: 'Title', badge: 'Badge', colour: 'Name colour' };

const escape = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const cssColour = (c: string | null | undefined): string | null => (c && /^#[0-9a-f]{3,8}$/i.test(c) ? c : null);

/** A player's name as others see it: in their colour, their title after it, their badges. HTML. */
export function lookName(name: string, look: LookView | undefined): string {
  const c = cssColour(look?.colour);
  const badges = (look?.badges ?? []).map((b) => `<i class="look-badge" title="${escape(b.text)}">${escape(b.look)}</i>`).join('');
  return `<span class="look-name"${c ? ` style="color:${c}"` : ''}>${escape(name)}</span>${look?.title ? ` <small class="look-title">${escape(look.title)}</small>` : ''}${badges ? ` <span class="look-badges">${badges}</span>` : ''}`;
}

/** How long till `at`, in a few words. */
function until(at: number): string {
  const m = Math.max(0, Math.round((at - Date.now()) / 60_000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return d > 0 ? `${d} d ${h} h` : h > 0 ? `${h} h ${m % 60} min` : `${m % 60} min`;
}

const rewardText = (r: RewardView | null): string => (r ? `${KIND[r.kind]}: ${r.text}${r.kind === 'boon' && r.games ? ` (${r.games} games)` : ''}` : '');

/**
 * The goals, over the menus (the signed-in player's, kept by the server): today's and this week's goals (UTC; a daily
 * one may be swapped once a day), each creature's quest, the achievements, and the rewards: the player's level, the
 * boons they have (for matches that are not ranked), and what they show by their name (a title, a colour, badges).
 * In the settings page's style.
 */
export class GoalsPage {
  readonly root = document.createElement('div');
  private readonly body = document.createElement('div');
  private readonly tabs = document.createElement('div');
  private tab: Tab = 'daily';
  private page: Page | null = null;

  constructor(private readonly client: AccountClient) {
    this.root.id = 'goals';
    this.root.className = 'page';
    this.root.hidden = true;
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', 'Goals');
    const box = document.createElement('div');
    box.className = 'settings-box';
    const title = document.createElement('div');
    title.className = 'settings-title';
    title.innerHTML = letters('Goals', { fill: '#ffb547', each: 'slam1' });
    this.tabs.className = 'settings-tabs';
    const tabs: [Tab, string][] = [
      ['daily', 'Daily'],
      ['weekly', 'Weekly'],
      ['quests', 'Quests'],
      ['achievements', 'Achievements'],
      ['rewards', 'Rewards'],
    ];
    for (const [t, name] of tabs) {
      const b = document.createElement('button');
      b.textContent = name;
      b.dataset.tab = t;
      b.addEventListener('click', () => this.show(t));
      this.tabs.append(b);
    }
    this.body.className = 'settings-body rank-body goals-body';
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

  open(tab?: Tab): void {
    this.root.hidden = false;
    this.page = null;
    this.say('Asking the server…');
    this.tab = tab ?? this.tab;
    this.mark();
    void this.client.goals().then((r) => {
      if (this.root.hidden) return;
      if (!r.ok) return this.say(this.client.signedIn ? r.why : 'Sign in (the Account tab of the settings) to have goals: the server keeps them, from the matches you play online.');
      this.page = r.value;
      this.show(this.tab);
    });
  }

  close(): void {
    this.root.hidden = true;
  }

  private mark(): void {
    for (const b of this.tabs.children) (b as HTMLElement).classList.toggle('on', (b as HTMLElement).dataset.tab === this.tab);
  }

  private show(t: Tab): void {
    this.tab = t;
    this.mark();
    const p = this.page;
    if (!p) return;
    this.body.innerHTML = '';
    if (t === 'daily') {
      const open = p.daily.some((q) => !q.done);
      this.body.append(note(`New ones in ${until(p.dayEnds)} (at midnight UTC).${!open ? ' All done for today.' : p.rerolls > 0 ? ' You may swap one today.' : ' No more swaps today.'}`));
      for (const q of p.daily) this.body.append(this.card(q, p.rerolls > 0 && !q.done ? q.slot : undefined));
    } else if (t === 'weekly') {
      this.body.append(note(`New ones in ${until(p.weekEnds)} (Monday, midnight UTC).`));
      for (const q of p.weekly) this.body.append(this.card(q));
    } else if (t === 'quests') {
      this.body.append(note('A quest for each creature: one step after another, in any match you play with it.'));
      for (const [id, name] of CHAINS) {
        const steps = p.quests.filter((q) => q.id.startsWith(`q-${id}-`));
        const h = document.createElement('h4');
        h.className = 'goals-chain';
        h.textContent = `${name} · ${steps.filter((q) => q.done).length} / ${steps.length}`;
        this.body.append(h);
        const next = steps.findIndex((q) => !q.done);
        steps.forEach((q, i) => this.body.append(this.card(q, undefined, next >= 0 && i > next)));
      }
    } else if (t === 'achievements') {
      this.body.append(note('For good: counted over every match you play online.'));
      for (const q of [...p.achievements].sort((a, b) => Number(a.done) - Number(b.done) || b.value / b.need - a.value / a.need)) this.body.append(this.card(q));
    } else this.drawRewards(p);
  }

  /** A goal: its text, how far, what it gives; a swap button (a daily one), or locked (a quest's later step). */
  private card(q: GoalView, swap?: number, locked = false): HTMLElement {
    const d = document.createElement('div');
    d.className = `goal${q.done ? ' done' : ''}${locked ? ' locked' : ''}${swap !== undefined ? ' swappable' : ''}`;
    const pc = Math.min(100, (q.value / q.need) * 100);
    d.innerHTML = `<div class="goal-top"><b>${q.done ? '✓ ' : ''}${escape(q.text)}</b><span>${locked ? 'later' : `${q.value} / ${q.need}`}</span></div><div class="goal-bar"><u style="width:${pc.toFixed(1)}%"></u></div>${q.reward ? `<small class="goal-reward">${escape(rewardText(q.reward))}</small>` : ''}`;
    if (swap !== undefined) {
      const b = document.createElement('button');
      b.className = 'goal-swap';
      b.textContent = 'Swap';
      b.title = 'Swap this goal for another (once a day)';
      b.addEventListener('click', () => {
        b.disabled = true;
        void this.client.reroll(swap).then((r) => {
          if (r.ok) {
            this.page = r.value;
            this.show('daily');
          } else {
            b.disabled = false;
            b.textContent = r.why;
          }
        });
      });
      d.append(b);
    }
    return d;
  }

  private drawRewards(p: Page): void {
    const lv = p.level;
    const level = document.createElement('div');
    level.className = 'goal';
    level.innerHTML = `<div class="goal-top"><b>Player level ${lv.level}</b><span>${lv.next ? `${lv.into} / ${lv.next} xp` : 'the top'}</span></div><div class="goal-bar"><u style="width:${lv.next ? ((lv.into / lv.next) * 100).toFixed(1) : 100}%"></u></div><small class="goal-reward">From all the experience your creatures got online.</small>`;
    this.body.append(level);
    const h = (text: string): void => {
      const e = document.createElement('h4');
      e.className = 'goals-chain';
      e.textContent = text;
      this.body.append(e);
    };
    h('Boons');
    if (p.boons.length === 0) this.body.append(note('None now. Daily and weekly goals give them.'));
    else {
      this.body.append(note('In your next matches that are not ranked (solo and casual), each for so many games.'));
      for (const b of p.boons) this.body.append(note(`${b.text}: ${b.games} game${b.games === 1 ? '' : 's'} left.`));
    }
    h('Shown by your name');
    const titles = p.owned.filter((r) => r.kind === 'title');
    const colours = p.owned.filter((r) => r.kind === 'colour');
    const badges = p.owned.filter((r) => r.kind === 'badge');
    if (titles.length + colours.length + badges.length === 0) {
      this.body.append(note('Nothing yet. Quests and achievements give titles, name colours and badges.'));
      return;
    }
    const chosen = { title: p.look.title ?? '', colour: p.look.colour ?? '', badges: new Set(p.look.badges ?? []) };
    const preview = document.createElement('p');
    preview.className = 'goal-preview';
    const draw = (): void => {
      const c = colours.find((q) => q.id === chosen.colour);
      const t = titles.find((q) => q.id === chosen.title);
      preview.innerHTML = lookName('You', { title: t?.text ?? null, colour: c?.look ?? null, badges: badges.filter((b) => chosen.badges.has(b.id)).map((b) => ({ id: b.id, look: b.look ?? '', text: b.text })) });
    };
    const row = (label: string, el: HTMLElement): void => {
      const r = document.createElement('label');
      r.className = 'goal-pick';
      r.append(label, el);
      this.body.append(r);
    };
    const select = (list: readonly RewardView[], now: string, set: (v: string) => void): HTMLSelectElement => {
      const s = document.createElement('select');
      s.innerHTML = `<option value="">None</option>${list.map((q) => `<option value="${escape(q.id)}"${q.id === now ? ' selected' : ''}>${escape(q.text)}</option>`).join('')}`;
      s.addEventListener('change', () => {
        set(s.value);
        draw();
      });
      return s;
    };
    if (titles.length > 0) row('Title', select(titles, chosen.title, (v) => (chosen.title = v)));
    if (colours.length > 0) row('Name colour', select(colours, chosen.colour, (v) => (chosen.colour = v)));
    if (badges.length > 0) {
      const box = document.createElement('div');
      box.className = 'goal-badges';
      for (const b of badges) {
        const l = document.createElement('label');
        const c = document.createElement('input');
        c.type = 'checkbox';
        c.checked = chosen.badges.has(b.id);
        c.addEventListener('change', () => {
          if (c.checked && chosen.badges.size >= 3) {
            c.checked = false;
            return;
          }
          if (c.checked) chosen.badges.add(b.id);
          else chosen.badges.delete(b.id);
          draw();
        });
        l.append(c, ` ${b.look ?? ''} ${b.text}`);
        box.append(l);
      }
      row('Badges (up to 3)', box);
    }
    draw();
    const save = document.createElement('button');
    save.className = 'goal-save';
    save.textContent = 'Save';
    save.addEventListener('click', () => {
      save.disabled = true;
      void this.client.saveLook({ title: chosen.title || undefined, colour: chosen.colour || undefined, badges: [...chosen.badges] }).then((r) => {
        save.disabled = false;
        if (r.ok) this.page = r.value;
        save.textContent = r.ok ? 'Saved' : r.why;
      });
    });
    this.body.append(preview, save);
  }

  private say(text: string): void {
    this.body.innerHTML = '';
    this.body.append(note(text));
  }
}

function note(text: string): HTMLElement {
  const p = document.createElement('p');
  p.className = 'settings-note';
  p.textContent = text;
  return p;
}
