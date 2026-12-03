import type { Controls } from '../input/controls';
import { keyRows, keysHelp } from './keys';
import { letters } from './lettering';
import { CAMERA_SPEED, RENDER_SCALES, withSetting, type PlayerSettings } from './playerSettings';
import type { SoundMenu } from './sound';

export type Tab = 'sound' | 'keys' | 'camera' | 'display' | 'names';
const TABS: readonly (readonly [Tab, string])[] = [
  ['sound', 'Sound'],
  ['keys', 'Keys'],
  ['camera', 'Camera'],
  ['display', 'Display'],
  ['names', 'Names'],
];

export interface SettingsHooks {
  /** The player's settings changed (to keep, and to put to work). */
  changed(s: PlayerSettings): void;
  /** Whether the view sees through what is in its way (else it moves out of the way); set it. */
  seesThrough(): boolean;
  setSeesThrough(on: boolean): void;
  /** Fills the Names tab (the names the player gives its bugs, kept on this device); called each time the page opens on it. */
  names(pane: HTMLElement): void;
}

/**
 * The player's settings, outside the debug menu: a page over the menus or over the paused match, in their style, with
 * a tab each for the sound, the keys, the view and the picture. What it sets is kept in the client's data by whoever
 * hears `changed` (and the sound and the keys by their own owners, as before). Escape, or a click beside it, closes it.
 */
export class SettingsPage {
  readonly root = document.createElement('div');
  private readonly box = document.createElement('div');
  private readonly body = document.createElement('div');
  private readonly tabs = document.createElement('div');
  private readonly panes = new Map<Tab, HTMLElement>();
  private readonly drawKeys: () => void;
  private readonly redraw: (() => void)[] = [];

  constructor(
    private settings: PlayerSettings,
    sound: SoundMenu,
    controls: Controls,
    private readonly hooks: SettingsHooks,
  ) {
    this.root.id = 'settings';
    this.root.className = 'page';
    this.root.hidden = true;
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', 'Settings');
    this.box.className = 'settings-box';
    const title = document.createElement('div');
    title.className = 'settings-title';
    title.innerHTML = letters('Settings', { fill: '#ffb547', each: 'slam1' });
    this.tabs.className = 'settings-tabs';
    for (const [t, name] of TABS) {
      const b = document.createElement('button');
      b.textContent = name;
      b.dataset.tab = t;
      b.addEventListener('click', () => this.show(t));
      this.tabs.append(b);
      const pane = document.createElement('div');
      pane.className = `settings-pane pane-${t}`;
      this.panes.set(t, pane);
      this.body.append(pane);
    }
    this.body.className = 'settings-body';
    const done = document.createElement('button');
    done.className = 'settings-done';
    done.innerHTML = `<span>${letters('Done', { fill: '#1b1206', ink: 'none', shadow: 'none', outline: 0, drop: 0 })}</span><kbd>Esc</kbd>`;
    done.setAttribute('aria-label', 'Done');
    done.addEventListener('click', () => this.close());
    this.box.append(title, this.tabs, this.body, done);
    this.root.append(this.box);
    document.body.append(this.root);

    // sound: the same sliders as the setup screen's, in step with them
    const soundPane = this.pane('sound');
    soundPane.append(note('Kept in this browser.'));
    const rows = document.createElement('div');
    rows.className = 'settings-sound';
    soundPane.append(rows);
    sound.rows(rows);

    // keys: one row an action; the help line under them; back as shipped
    const keys = this.pane('keys');
    const list = document.createElement('div');
    list.className = 'settings-keys';
    const help = note('');
    this.drawKeys = keyRows(controls, list, () => (help.textContent = keysHelp(controls)));
    const reset = document.createElement('button');
    reset.className = 'settings-small';
    reset.textContent = 'Keys as shipped';
    reset.addEventListener('click', () => {
      controls.resetKeys();
      this.drawKeys();
    });
    keys.append(list, reset, help);
    keys.append(this.toggle('Turn the mouse aim round', 'moving the mouse up aims lower', () => this.settings.invertAim, (on) => this.set('invertAim', on)));

    // camera
    const cam = this.pane('camera');
    cam.append(
      this.choice('A wall in the way', [['See through it', true], ['Move out of its way', false]], () => this.hooks.seesThrough(), (on) => this.hooks.setSeesThrough(on), 'V in a match'),
      this.slider('Turning speed', 'as you drag with the right button', CAMERA_SPEED, 0.05, () => this.settings.cameraSpeed, (v) => this.set('cameraSpeed', v), (v) => `${Math.round(v * 100)}%`),
      this.toggle('Shaking', 'the view shakes with blasts and hard landings', () => this.settings.shake, (on) => this.set('shake', on)),
      this.toggle('Gags up close', 'a balloon, a sneeze, a decoy, a dizzy turn: the view goes to them', () => this.settings.closeUps, (on) => this.set('closeUps', on)),
    );

    // display
    const show = this.pane('display');
    show.append(
      this.choice('Resolution', RENDER_SCALES.map((k) => [`${Math.round(k * 100)}%`, k] as const), () => this.settings.renderScale, (k) => this.set('renderScale', k), 'less is faster on a slower computer'),
      this.toggle('Full screen', 'the whole screen for the game', () => document.fullscreenElement !== null, (on) => void (on ? document.documentElement.requestFullscreen?.() : document.exitFullscreen?.())?.catch(() => {})),
      this.toggle('Frames a second', 'in the corner', () => this.settings.showFps, (on) => this.set('showFps', on)),
    );
    document.addEventListener('fullscreenchange', () => this.draw());

    // (Escape closes it, before anything under it hears the key; a click beside the box too)
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'Escape' || this.root.hidden || e.defaultPrevented) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.close();
    });
    this.root.addEventListener('pointerdown', (e) => {
      if (e.target === this.root) this.close();
    });
    this.show('sound');
    hooks.names(this.pane('names'));
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  /** Open it (on a tab of its own choosing, or the one it was on). */
  open(tab?: Tab): void {
    if (tab) this.show(tab);
    if (tab === 'names' || this.panes.get('names')?.hidden === false) this.hooks.names(this.pane('names'));
    this.root.hidden = false;
    this.drawKeys();
    this.draw();
  }

  close(): void {
    this.root.hidden = true;
    (document.activeElement as HTMLElement | null)?.blur?.();
  }

  private show(t: Tab): void {
    for (const b of this.tabs.children) (b as HTMLElement).classList.toggle('on', (b as HTMLElement).dataset.tab === t);
    for (const [k, p] of this.panes) p.hidden = k !== t;
  }

  private pane(t: Tab): HTMLElement {
    return this.panes.get(t) as HTMLElement;
  }

  private set<K extends keyof PlayerSettings>(key: K, value: PlayerSettings[K]): void {
    this.settings = withSetting(this.settings, key, value);
    this.hooks.changed(this.settings);
    this.draw();
  }

  private draw(): void {
    for (const f of this.redraw) f();
  }

  /** A row with a name, what it does, and a switch. */
  private toggle(name: string, what: string, get: () => boolean, put: (on: boolean) => void): HTMLElement {
    const row = rowOf(name, what);
    const b = document.createElement('button');
    b.className = 'settings-switch';
    b.setAttribute('role', 'switch');
    b.addEventListener('click', () => {
      put(!get());
      this.draw();
      b.blur();
    });
    row.append(b);
    this.redraw.push(() => {
      const on = get();
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
      b.textContent = on ? 'On' : 'Off';
    });
    return row;
  }

  /** A row with a name and a choice between a few (buttons side by side). */
  private choice<T>(name: string, options: readonly (readonly [string, T])[], get: () => T, put: (v: T) => void, what = ''): HTMLElement {
    const row = rowOf(name, what);
    const group = document.createElement('div');
    group.className = 'settings-choice';
    const buttons = options.map(([label, v]) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.addEventListener('click', () => {
        put(v);
        this.draw();
        b.blur();
      });
      group.append(b);
      return [b, v] as const;
    });
    row.append(group);
    this.redraw.push(() => {
      const now = get();
      for (const [b, v] of buttons) b.classList.toggle('on', v === now);
    });
    return row;
  }

  /** A row with a name and a slider. */
  private slider(name: string, what: string, [min, max]: readonly [number, number], step: number, get: () => number, put: (v: number) => void, label: (v: number) => string): HTMLElement {
    const row = rowOf(name, what);
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.setAttribute('aria-label', name);
    const out = document.createElement('output');
    input.addEventListener('input', () => put(Number(input.value)));
    input.addEventListener('change', () => input.blur());
    row.append(input, out);
    this.redraw.push(() => {
      const v = get();
      input.value = String(v);
      input.style.setProperty('--at', `${((v - min) / (max - min)) * 100}%`);
      out.textContent = label(v);
    });
    return row;
  }
}

function rowOf(name: string, what: string): HTMLElement {
  const row = document.createElement('div');
  row.className = 'settings-row';
  row.innerHTML = `<span><b>${name}</b>${what ? `<small>${what}</small>` : ''}</span>`;
  return row;
}

function note(text: string): HTMLElement {
  const p = document.createElement('p');
  p.className = 'settings-note';
  p.textContent = text;
  return p;
}
