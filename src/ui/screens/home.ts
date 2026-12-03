import { logo } from '../setup';
import { el, tile } from './dom';

/** The two ways in. */
export type HomeChoice = 'local' | 'online';

export interface HomeHooks {
  onLocal(): void;
  onOnline(): void;
  /** The mute key. */
  onMute(): void;
}

/** Which choice has the focus as the first page opens (online plan, D59): the one made last time, never Play Online where there is none; a first visit: Play Local. */
export function homeFocus(last: unknown, online: boolean): HomeChoice {
  return last === 'online' && online ? 'online' : 'local';
}

/**
 * The first page: the game's name and two large choices, Play Local and Play Online. Nothing of the server is here
 * (online plan, D2): whether there is an online side is a fact of the build (`online`), known with no request; a
 * build with none shows Play Online disabled, with a line.
 */
export class HomeScreen {
  readonly root = el('div');
  private readonly local: HTMLButtonElement;
  private readonly online: HTMLButtonElement;
  private open = false;

  constructor(
    private readonly hasOnline: boolean,
    private readonly hooks: HomeHooks,
  ) {
    this.root.id = 'home';
    const title = el('h1', 'logo');
    title.innerHTML = logo();
    title.setAttribute('aria-label', 'Bugs in the Box');
    const choices = el('div', 'home-choices');
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', 'How to play');
    this.local = tile('Play Local', 'at this computer: against the computer, or taking turns', 'home-choice local', () => hooks.onLocal());
    this.online = tile('Play Online', hasOnline ? 'rooms with other players, goals, rankings' : 'Online play is coming soon.', 'home-choice online', () => hooks.onOnline());
    // (a build with no server: not a way in, and never a button that leads to an error)
    this.online.disabled = !hasOnline;
    choices.append(this.local, this.online);
    this.root.append(title, choices);
    this.root.hidden = true;
    document.body.append(this.root);
    window.addEventListener('keydown', (e) => this.key(e));
  }

  show(focus: HomeChoice): void {
    this.open = true;
    this.root.hidden = false;
    (focus === 'online' && this.hasOnline ? this.online : this.local).focus({ preventScroll: true });
  }

  hide(): void {
    this.open = false;
    this.root.hidden = true;
  }

  private key(e: KeyboardEvent): void {
    // (a page over it, as the settings, takes its own keys)
    if (!this.open || e.defaultPrevented || e.target instanceof HTMLInputElement || document.querySelector('.page:not([hidden])')) return;
    if (e.code === 'KeyM') this.hooks.onMute();
    else if (e.code === 'ArrowLeft' || e.code === 'ArrowUp') this.local.focus();
    else if ((e.code === 'ArrowRight' || e.code === 'ArrowDown') && this.hasOnline) this.online.focus();
    else if (e.code === 'Enter' && !(e.target instanceof HTMLButtonElement)) (document.activeElement === this.online ? this.online : this.local).click();
    else return;
    e.preventDefault();
  }
}
