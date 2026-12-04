import { SPECIES } from '../game/species';
import { brings, type Gain, type Level } from '../game/progress';
import { SCENARIOS } from '../terrain/scenarios';
import { letters } from './lettering';
import { BUGS } from './emblems';
import { Marchers } from './marchers';
import { MAX_TEAMS, SIDES as TEAM_SIDES } from '../game/sides';
import { OptionsPanel, PLACES } from './pickers/optionsPanel';
import { nextClass, nextSpecial, pickSpecies, type SetupChoice } from './pickers/picks';
import { PLURAL, TeamCard } from './pickers/teamCard';

export type { SetupChoice } from './pickers/picks';

export interface SetupHooks {
  /** A side's level with its species (0: none to show), and its page. */
  level(side: number): number;
  onSpeciesPage(side: number): void;
  /** Another map, or another seed for it. */
  onMap(): void;
  onSpecies(side: number): void;
  /** How many teams now (2 to MAX_TEAMS). */
  onTeams?(n: number): void;
  onPlay(): void;
  /** Play may start the match now (the map under the menu is ready); otherwise the request is ignored. */
  canPlay?(): boolean;
  /** Back to the first page. */
  onBack?(): void;
  /** The pointer is on a side's fighter. */
  onHover(side: number): void;
  /** The pointer is on Play (or left it). */
  onReady(on: boolean): void;
  /** A control was used (a sound). */
  onPick(strong: boolean): void;
  random(): number;
  /** The mute key. */
  onMute(): void;
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};

/** The game's name: BUGS over BOX, feelers on the U, a fan in the O, a small plate between them. */
export function logo(): string {
  const ink = '#130f0c';
  const feelers = `<g class="feel"><path d="M20-6C14-26 4-30-8-30" stroke="${ink}" stroke-width="15"/><path d="M60-6C66-26 76-30 88-30" stroke="${ink}" stroke-width="15"/><path d="M20-2C14-26 4-30-8-30M60-2C66-26 76-30 88-30" stroke="#ff5a45" stroke-width="7"/><circle cx="-9" cy="-30" r="7" fill="#ff5a45" stroke="${ink}" stroke-width="4"/><circle cx="89" cy="-30" r="7" fill="#ff5a45" stroke="${ink}" stroke-width="4"/></g>`;
  const blade = (a: number): string => `<path transform="rotate(${a} 40 50)" d="M40 50 32 24Q44 18 48 28z" fill="#5fb4ff"/>`;
  const fan = `<rect x="22" y="23" width="36" height="54" fill="${ink}"/><g class="fan">${[0, 72, 144, 216, 288].map(blade).join('')}<circle cx="40" cy="50" r="5.5" fill="#f6efdf"/></g>`;
  const bugs = letters('Bugs', { fill: '#ff5a45', each: 'slam1', extra: { 1: feelers } });
  const box = letters('Box', { fill: '#5fb4ff', each: 'slam1', extra: { 1: fan } });
  return `<span class="l1">${bugs}</span><span class="l2">${letters('in the', { fill: '#ffb547', drop: 5, outline: 10 })}</span><span class="l3">${box}</span>`;
}

/**
 * The local setup screen: the two teams face to face (the fighters are drawn by the render, `gpu/heroes.ts`), the devices
 * and the rules under them. Nothing of the server is here: playing online is the first page's other choice. It is made of the pickers (`pickers/`: a card each team, the options panel); it writes the
 * player's choice into `choice` and tells the game through the hooks.
 */
export class SetupScreen {
  readonly root = make('div');
  private readonly cards: TeamCard[] = [];
  private readonly zones: HTMLElement[] = [];
  private readonly options: OptionsPanel;
  private readonly marchers = new Marchers();
  private readonly called = make('div', 'called');
  private readonly play = make('button', 'play', `<span>${letters('Play', { fill: '#1b1206', ink: 'none', shadow: 'none', outline: 0, drop: 0 })}</span>`);
  private open = false;
  /** The player chose whether the match is equal. */
  private equalPicked = false;

  constructor(
    readonly choice: SetupChoice,
    private readonly hooks: SetupHooks,
  ) {
    this.root.id = 'setup';
    const title = make('h1', 'logo', logo());
    title.setAttribute('aria-label', 'Bugs in the Box');
    this.root.append(title, make('div', 'versus', letters('VS', { fill: '#ffb547' })), this.called);
    for (let i = 0; i < MAX_TEAMS; i++) this.root.append(this.zone(i), this.side(i));
    const bar = make('div', 'bar');
    this.options = new OptionsPanel(choice, {
      onMap: () => hooks.onMap(),
      onTeams: (n) => hooks.onTeams?.(n),
      onEqual: () => (this.equalPicked = true),
      onPick: (strong) => hooks.onPick(strong),
      onChange: () => this.refresh(),
      random: () => hooks.random(),
    });
    this.play.setAttribute('aria-label', 'Play');
    this.play.addEventListener('click', () => this.start());
    for (const [on, type] of [[true, 'pointerenter'], [false, 'pointerleave']] as const)
      this.play.addEventListener(type, () => {
        this.marchers.hurry = on;
        hooks.onReady(on);
      });
    bar.append(this.marchers.canvas, this.options.shelf, this.options.place, this.options.rules, this.play);
    const back = make('button', 'setup-back', '‹ Home');
    back.title = 'back to the first page (Esc)';
    back.addEventListener('click', () => hooks.onBack?.());
    this.root.append(bar, back);
    this.root.hidden = true;
    document.body.append(this.root);
    window.addEventListener('keydown', (e) => this.key(e));
    window.addEventListener('pointermove', (e) => {
      if (!this.open) return;
      // (the layers drift apart a little)
      this.root.style.setProperty('--px', ((e.clientX / innerWidth) * 2 - 1).toFixed(3));
      this.root.style.setProperty('--py', ((e.clientY / innerHeight) * 2 - 1).toFixed(3));
    });
    this.refresh();
  }

  show(): void {
    this.open = true;
    this.root.hidden = false;
    this.root.classList.remove('leave');
    this.refresh();
    this.marchers.start();
  }

  hide(): void {
    this.open = false;
    this.root.hidden = true;
    this.marchers.hurry = false;
    this.marchers.stop();
  }

  /** A map's name, large, while it is made (it moves on while the page is busy)... */
  call(): void {
    const s = SCENARIOS.find((q) => q.id === this.choice.scenario);
    // (and that it is being got ready: a new map's look is made the first time, which takes a few seconds)
    this.called.innerHTML = letters(s?.name ?? '', { fill: PLACES[this.choice.scenario]?.[1] }) + '<span class="ready">getting it ready<i></i><i></i><i></i></span>';
    this.called.classList.remove('on', 'off');
    void this.called.offsetWidth;
    this.called.classList.add('on');
  }

  /** ...until the map is there. */
  uncall(): void {
    this.called.classList.add('off');
  }

  /** The choice changed from outside, or here: show it. */
  refresh(): void {
    const c = this.choice;
    // (three or four teams: smaller cards, two on each side; the ones not in this match away)
    this.root.classList.toggle('many', c.teams > 2);
    // (the little ants along the bar in the teams' colours, in their order)
    this.marchers.colors = TEAM_SIDES.slice(0, c.teams).map((s) => s.css);
    // (left to right in the order they play, as the HUD and the fighters: the first half on the left, top to bottom)
    const left = Math.floor(c.teams / 2);
    for (let i = 0; i < MAX_TEAMS; i++) {
      const side = i < left ? 0 : 1;
      const lower = (i < left ? i : i - left) >= 1;
      const card = this.cards[i].root;
      card.className = `team-card side${side}${lower ? ' lower' : ''}`;
      this.zones[i].className = `zone side${side}${lower ? ' lower' : ''}`;
      card.hidden = i >= c.teams;
      this.zones[i].hidden = i >= c.teams;
      if (i < c.teams) this.cards[i].fill({ species: c.species[i], special: c.specials[i], members: c.members[i], player: c.players[i], size: c.size, equal: c.equal, level: this.hooks.level(i) });
    }
    this.options.refresh();
  }

  /** Where a side's fighter is drawn: it shows off when the pointer comes, or at a click. */
  private zone(i: number): HTMLElement {
    const z = make('div', `zone side${i % 2}${i >= 2 ? ' lower' : ''}`);
    this.zones.push(z);
    z.addEventListener('pointerenter', () => this.hooks.onHover(i));
    z.addEventListener('click', () => this.hooks.onHover(i));
    return z;
  }

  private side(i: number): HTMLElement {
    const c = this.choice;
    const card = new TeamCard(i, {
      onSpecies: (k) => this.pickSpecies(i, k),
      onSpecial: () => {
        nextSpecial(c, i, this.reach(i));
        this.hooks.onPick(true);
        this.refresh();
      },
      onClass: (k) => {
        nextClass(c, i, k);
        this.hooks.onPick(true);
        this.refresh();
      },
      onPlayer: (id) => {
        c.players[i] = id;
        // (two players at one PC: without levels, unless they want them)
        if (!this.equalPicked) c.equal = c.players.slice(0, c.teams).every((p) => p === 'human');
        this.hooks.onPick(false);
        this.refresh();
      },
      onLevelPage: () => this.hooks.onSpeciesPage(i),
    });
    this.cards.push(card);
    return card.root;
  }

  /** The level side `i` has played its species to (no levels: every special is open). */
  private reach(i: number): number {
    return this.choice.equal ? Infinity : this.hooks.level(i);
  }

  private pickSpecies(i: number, k: number): void {
    if (!pickSpecies(this.choice, i, k)) return;
    this.hooks.onPick(true);
    this.hooks.onSpecies(i);
    this.refresh();
  }

  private start(): void {
    if (this.root.classList.contains('leave') || this.hooks.canPlay?.() === false) return;
    this.root.classList.add('leave');
    this.hooks.onPlay();
  }

  private key(e: KeyboardEvent): void {
    if (!this.open || e.target instanceof HTMLInputElement || this.root.classList.contains('leave')) return;
    const i = SCENARIOS.findIndex((s) => s.id === this.choice.scenario);
    const at = (side: number): number => SPECIES.indexOf(this.choice.species[side]);
    if (e.code === 'Enter' && !(e.target instanceof HTMLButtonElement)) this.start();
    // (Esc: one screen back, unless something open over the setup took the key)
    else if (e.code === 'Escape') {
      if (e.defaultPrevented || document.querySelector('.page:not([hidden]), .species-page:not([hidden]), .audio-panel:not([hidden])')) return;
      this.hooks.onBack?.();
    } else if (e.code === 'KeyM') this.hooks.onMute();
    else if (e.code === 'ArrowLeft') this.options.pickMap(SCENARIOS[(i + SCENARIOS.length - 1) % SCENARIOS.length].id);
    else if (e.code === 'ArrowRight') this.options.pickMap(SCENARIOS[(i + 1) % SCENARIOS.length].id);
    else if (e.code === 'KeyA' || e.code === 'KeyD') this.pickSpecies(0, at(0) + (e.code === 'KeyA' ? -1 : 1));
    else if (e.code === 'KeyJ' || e.code === 'KeyL') this.pickSpecies(1, at(1) + (e.code === 'KeyJ' ? -1 : 1));
    else return;
    e.preventDefault();
  }
}

export interface EndGain {
  side: number;
  species: string;
  xp: number;
  lines: Gain[];
  note: string;
  before: Level;
  after: Level;
}

/** The end of a match: who won, what came of it, and what now. */
export class EndScreen {
  readonly root = make('div');
  private readonly head = make('div', 'head');
  private readonly counts = make('div', 'counts');
  private readonly gains = make('div', 'gains');
  private readonly rating = make('p', 'rated');
  private readonly maps = make('div', 'maps');
  /** Online: a line for each other player (Add friend, Block, Report: §3.8). */
  private readonly people = make('div', 'people');
  private readonly again = make('button', 'play');
  private readonly back = make('button', 'ghost');
  /** Online, after "Play the computer now": the room is listed again (§3.8). */
  private readonly look = make('button', 'ghost look', 'Look for a player again');
  /** The next match is fought on the map as this one left it. */
  keeps = false;

  /** The match was a room's (online): the ways on are back to its lobby, or out of the room; the map is the room's to choose. */
  online(on: boolean): void {
    this.again.innerHTML = `<span>${letters(on ? 'Lobby' : 'Again', { fill: '#1b1206', ink: 'none', shadow: 'none', outline: 0, drop: 0 })}</span>`;
    this.again.setAttribute('aria-label', on ? 'Back to the lobby' : 'Play again');
    this.back.textContent = on ? 'Leave the room' : 'Change setup';
    this.maps.style.display = on ? 'none' : '';
    if (!on) this.look.hidden = true;
    if (!on) this.players([]);
  }

  /** Whether "Look for a player again" is offered (the room's match was played against the computer for want of a player). */
  looking(on: boolean): void {
    this.look.hidden = !on;
  }

  constructor(onAgain: () => void, onSetup: () => void, onLook: () => void = () => {}) {
    this.root.id = 'ending';
    const row = make('div', 'row2');
    const { again, back, maps } = this;
    this.online(false);
    again.addEventListener('click', onAgain);
    back.addEventListener('click', onSetup);
    this.look.hidden = true;
    this.look.addEventListener('click', onLook);
    row.append(again, this.look, back);
    const of = [make('button', '', 'Fresh map'), make('button', '', 'Keep the damage')];
    const pick = (keeps: boolean): void => {
      this.keeps = keeps;
      of.forEach((b, i) => b.setAttribute('aria-pressed', String((i === 1) === keeps)));
    };
    of.forEach((b, i) =>
      b.addEventListener('click', () => {
        pick(i === 1);
        b.blur();
      }),
    );
    pick(false);
    maps.append(...of);
    this.people.hidden = true;
    this.root.append(this.head, this.counts, this.rating, this.gains, this.people, maps, row);
    this.root.hidden = true;
    document.body.append(this.root);
    window.addEventListener('keydown', (e) => {
      if (this.root.hidden || e.code !== 'Enter' || e.target instanceof HTMLButtonElement) return;
      onAgain();
    });
  }

  /** The other players of an online match, a line each with what may be done about them (none: no lines). */
  players(rows: readonly HTMLElement[]): void {
    this.people.hidden = rows.length === 0;
    this.people.replaceChildren(...rows);
  }

  /** A line of what the match was worth to the ratings (online, once the server says); '': none. */
  rated(text: string): void {
    this.rating.textContent = text;
    this.rating.hidden = text === '';
  }

  /** `numbers`: each with its label. */
  show(title: string, color: string, numbers: [number, string][], gains: EndGain[] = []): void {
    this.gains.innerHTML = gains
      .map((g) => {
        const up = g.after.level > g.before.level;
        const from = up ? 0 : (g.before.next ? g.before.into / g.before.next : 1) * 100;
        const to = (g.after.next ? g.after.into / g.after.next : 1) * 100;
        return `<div class="gain side${g.side % 2}${g.side >= 2 ? ' lower' : ''}" style="--c:${TEAM_SIDES[g.side]?.css ?? '#ffb547'}"><em class="who">${TEAM_SIDES[g.side]?.name ?? ''} ${PLURAL[g.species] ?? ''}</em><h3><svg viewBox="0 0 100 60">${BUGS[g.species]}</svg>+${g.xp} xp</h3>${g.lines.map((l, i) => `<p style="--i:${i}"><span>${l.label}</span><small>${l.detail}</small><b>+${l.xp}</b></p>`).join('')}${g.note ? `<p style="--i:${g.lines.length}"><span>${g.note}</span></p>` : ''}<div class="xpbar"><u style="--from:${from.toFixed(1)}%;--to:${to.toFixed(1)}%"></u></div><small>level ${g.after.level}${g.after.next ? ` · ${g.after.into} / ${g.after.next}` : ''}</small>${up ? `<div class="up">Level ${g.after.level}! ${brings(g.after.level).join(' · ')}</div>` : ''}</div>`;
      })
      .join('');
    this.head.innerHTML = letters(title, { fill: color, each: 'slam1' });
    this.counts.replaceChildren(
      ...numbers.map(([n, label]) => {
        const d = make('div', '', `<b>0</b><span>${label}</span>`);
        const b = d.firstElementChild as HTMLElement;
        const t0 = performance.now() + 500;
        const tick = (now: number): void => {
          const u = Math.min(1, Math.max(0, (now - t0) / 600));
          b.textContent = String(Math.round(n * u));
          if (u < 1 && !this.root.hidden) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        return d;
      }),
    );
    this.root.hidden = false;
  }

  hide(): void {
    this.root.hidden = true;
  }
}
