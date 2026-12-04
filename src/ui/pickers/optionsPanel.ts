import { SCENARIOS } from '../../terrain/scenarios';
import { SECONDS, stepSize, stepTeams, turn, WINDS, type SetupChoice } from './picks';

/** What the panel tells whoever made it. */
export interface OptionsHooks {
  /** Another map, or another seed for it. */
  onMap(): void;
  /** How many teams now (2 to MAX_TEAMS). */
  onTeams?(n: number): void;
  /** Levels were switched on or off by hand. */
  onEqual?(): void;
  /** A control was used (a sound). */
  onPick(strong: boolean): void;
  /** Something changed: everything that shows the choice is drawn again (the panel too, by `refresh`). */
  onChange(): void;
  /** A new seed. */
  random(): number;
}

/** What a room's panel has that the local one has not: the seed is the server's (Shuffle asks for another), teams are its seats, and boxes may be off. */
export interface RoomRules {
  boxes(): boolean;
  /** Boxes on, or off. */
  onBoxes(): void;
  /** Another seed, asked of the server. */
  onShuffle(): void;
}

/** A line for each device, and its colour. */
export const PLACES: Record<string, [string, string]> = {
  'pc-case': ['Fans, cables and a hot graphics card', '#b06cff'],
  speaker: ['Cones and coils, opened up', '#ffb347'],
  fridge: ['Cold shelves, sticky bottles', '#8fd8f0'],
  microwave: ['The plate turns each turn', '#ffd84d'],
  desk: ['Screens on, nobody home', '#7fd0a0'],
  car: ['Ignition on, glove box open', '#ff7a4d'],
};
const ICONS: Record<string, string> = {
  'pc-case': '<path class="a" d="M10 3h28v42H10z"/><path class="b" d="M15 8h18v4H15zM15 15h18v3H15z"/><circle class="b" cx="24" cy="31.5" r="10"/><g class="spin"><path class="a" d="M24 31.5l-2.6-8.6h5.2zM24 31.5l8.7 2-2.6 4.6zM24 31.5l-6.1 6.6-2.6-4.6z"/><circle class="a" cx="24" cy="31.5" r="2.6"/></g>',
  speaker: '<path class="a" d="M10 3h28v42H10z"/><circle class="b" cx="24" cy="12.5" r="5.5"/><circle class="a" cx="24" cy="12.5" r="2"/><g class="thump"><circle class="b" cx="24" cy="31" r="11"/><circle class="a" cx="24" cy="31" r="6.4"/><circle class="b" cx="24" cy="31" r="2.8"/></g>',
  fridge: '<path class="a" d="M11 3h26v42H11z"/><path class="b" d="M11 17h26v2.6H11z"/><path class="b swing" d="M15 8h2.8v7H15zM15 22.5h2.8V33H15z"/>',
  microwave: '<path class="a" d="M3 10h42v29H3z"/><path class="b" d="M8 15h24v19H8z"/><path class="a slide" d="M11 28h18v2.6H11zM16 22h8v5h-8z"/><path class="b" d="M36 16h5v3h-5zM36 22h5v3h-5zM36 28h5v3h-5z"/>',
  desk: '<path class="a" d="M3 31h42v4H3zM7 35h4v10H7zM37 35h4v10h-4z"/><path class="a" d="M11 6h26v19H11zM22 25h4v6h-4z"/><path class="b" d="M14 9h20v13H14z"/><path class="a blink" d="M17 12h9v2H17zM17 16h13v2H17z"/>',
  car: '<path class="a" d="M3 43V30C6 8 42 8 45 30v13z"/><circle class="b" cx="15" cy="31" r="7.5"/><circle class="b" cx="33" cy="31" r="7.5"/><path class="a needle" d="M15 31l-5-4 1.4-1.6z"/><path class="a needle" d="M33 31l-5-4 1.4-1.6z"/>',
};

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};

/**
 * A match's options: the map (a shelf of devices, and the name of the one picked or under the pointer), how many
 * teams, bugs each, the turn's length, the wind, levels and the map's seed (steppers). It writes into the choice it is
 * given and says so through its hooks. Its three parts are laid out by whoever uses it: the local setup puts them in
 * its bar; the online side's room pane, in its own. Not `editable`, it only shows the choice.
 */
export class OptionsPanel {
  readonly shelf = make('div', 'shelf');
  readonly place = make('div', 'place');
  readonly rules = make('div', 'rules');
  private readonly devices: HTMLButtonElement[] = [];
  private readonly editable: boolean;
  private readonly room: RoomRules | null;

  constructor(
    private readonly choice: SetupChoice,
    private readonly hooks: OptionsHooks,
    options: { editable?: boolean; room?: RoomRules } = {},
  ) {
    this.editable = options.editable ?? true;
    this.room = options.room ?? null;
    for (const s of SCENARIOS) {
      const b = make('button', 'device', `<svg viewBox="0 0 48 48" aria-hidden="true">${ICONS[s.id] ?? ''}</svg><span>${s.name}</span>`);
      b.style.setProperty('--d', PLACES[s.id]?.[1] ?? '#ffb547');
      b.disabled = !this.editable;
      b.addEventListener('click', () => this.pickMap(s.id));
      b.addEventListener('pointerenter', () => this.placeName(s.id));
      b.addEventListener('pointerleave', () => this.placeName(this.choice.scenario));
      this.devices.push(b);
      this.shelf.append(b);
    }
  }

  /** The choice changed from outside, or here: show it. */
  refresh(): void {
    const c = this.choice;
    SCENARIOS.forEach((s, i) => {
      this.devices[i].classList.toggle('on', s.id === c.scenario);
      this.devices[i].setAttribute('aria-pressed', String(s.id === c.scenario));
    });
    this.placeName(c.scenario);
    const room = this.room;
    this.rules.replaceChildren(
      // (a room's teams are its seats: opened and closed there)
      ...(room
        ? []
        : [
            this.stepper('Teams', String(c.teams), (d) => {
              c.teams = stepTeams(c.teams, d);
              this.hooks.onTeams?.(c.teams);
            }),
          ]),
      this.stepper('Bugs each', String(c.size), (d) => (c.size = stepSize(c.size, d))),
      this.stepper('Turn', `${c.seconds} s`, (d) => (c.seconds = turn(SECONDS, c.seconds, d))),
      this.stepper('Wind', WINDS.find((w) => w[0] === c.wind)?.[1] ?? 'Windy', (d) => (c.wind = turn(WINDS.map((w) => w[0]), c.wind, d))),
      this.stepper('Levels', c.equal ? 'Equal' : 'On', () => {
        c.equal = !c.equal;
        this.hooks.onEqual?.();
      }),
      ...(room ? [this.stepper('Boxes', room.boxes() ? 'On' : 'Off', () => room.onBoxes()), ...(this.editable ? [this.shuffle(room)] : [])] : [this.seed()]),
    );
  }

  /** Another map (the one it has: nothing). */
  pickMap(id: string): void {
    if (id === this.choice.scenario || !this.editable) return;
    this.choice.scenario = id;
    this.hooks.onPick(true);
    this.hooks.onChange();
    this.hooks.onMap();
  }

  private placeName(id: string): void {
    const s = SCENARIOS.find((q) => q.id === id) ?? SCENARIOS[0];
    this.place.innerHTML = `<b style="color:${PLACES[s.id]?.[1] ?? ''}">${s.name}</b><span>${PLACES[s.id]?.[0] ?? ''}</span>`;
  }

  private stepper(label: string, value: string, step: (d: number) => void): HTMLElement {
    const e = make('div', 'rule', `<em>${label}</em>`);
    const row = make('div', 'row2');
    if (!this.editable) {
      row.append(make('strong', '', value));
      e.append(row);
      return e;
    }
    for (const d of [-1, 1]) {
      const b = make('button', 'step', d < 0 ? '‹' : '›');
      b.setAttribute('aria-label', `${label}: ${d < 0 ? 'less' : 'more'}`);
      b.addEventListener('click', () => {
        step(d);
        this.hooks.onPick(false);
        this.hooks.onChange();
      });
      row.append(b);
      if (d < 0) row.append(make('strong', '', value));
    }
    e.append(row);
    return e;
  }

  /** Another seed for the room's map: the server draws it. */
  private shuffle(room: RoomRules): HTMLElement {
    const e = make('div', 'rule', '<em>Map</em>');
    const row = make('div', 'row2');
    const b = make('button', 'step shuffle', 'Shuffle');
    b.setAttribute('aria-label', 'another map of this device');
    b.addEventListener('click', () => {
      this.hooks.onPick(false);
      room.onShuffle();
    });
    row.append(b);
    e.append(row);
    return e;
  }

  private seed(): HTMLElement {
    const e = make('div', 'rule', '<em>Map seed</em>');
    const row = make('div', 'row2');
    if (!this.editable) {
      row.append(make('strong', '', String(this.choice.seed)));
      e.append(row);
      return e;
    }
    const input = make('input');
    input.type = 'text';
    input.inputMode = 'numeric';
    input.maxLength = 6;
    input.value = String(this.choice.seed);
    input.setAttribute('aria-label', 'map seed');
    const apply = (s: number): void => {
      this.choice.seed = s;
      this.hooks.onPick(false);
      this.hooks.onMap();
      this.hooks.onChange();
    };
    input.addEventListener('change', () => apply(Number(input.value.replace(/\D/g, '')) | 0));
    const dice = make('button', 'step dice', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3h18v18H3z"/><circle cx="8" cy="8" r="1.4"/><circle cx="16" cy="16" r="1.4"/><circle cx="16" cy="8" r="1.4"/><circle cx="8" cy="16" r="1.4"/></svg>');
    dice.setAttribute('aria-label', 'another map');
    dice.addEventListener('click', () => apply(this.hooks.random()));
    row.append(input, dice);
    e.append(row);
    return e;
  }
}
