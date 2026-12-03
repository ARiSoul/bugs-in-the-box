/** The screens of the menus: the first page, the local setup, the online side's gate and its hub. */
export type Screen = 'home' | 'local' | 'gate' | 'hub';

const SCREENS: readonly Screen[] = ['home', 'local', 'gate', 'hub'];

/** What the browser's history is to the router (the page's `history`; a fake one in tests). */
export interface HistoryLike {
  readonly state: unknown;
  pushState(state: unknown, unused: string): void;
  replaceState(state: unknown, unused: string): void;
  back(): void;
}

/** The screen a history entry was left on (null: none of the router's). */
export function screenOf(state: unknown): Screen | null {
  const s = (state as { screen?: unknown } | null)?.screen;
  return typeof s === 'string' && (SCREENS as readonly string[]).includes(s) ? (s as Screen) : null;
}

/** How many of the router's entries lie under a history entry (0: none, or not the router's). */
const depthOf = (state: unknown): number => {
  const d = (state as { depth?: unknown } | null)?.depth;
  return screenOf(state) !== null && typeof d === 'number' && d > 0 ? Math.floor(d) : 0;
};

/**
 * Which menu screen is up, and the way back. The address does not change between screens (online plan, D5): each move
 * forward is an entry of the browser's history with the screen in its state, so the browser's Back and Esc go one
 * screen back. It only says which screen; whoever made it shows and hides them (`show`).
 */
export class Router {
  private up = false;
  private at: Screen;

  constructor(
    first: Screen,
    private readonly history: HistoryLike,
    /** Show `screen` and hide the others (`from`: the one that was up; null: the menus were not). */
    private readonly show: (screen: Screen, from: Screen | null) => void,
    /** Whether `screen` may be shown now (the hub needs someone to be; the online side, a server): else the first page is. */
    private readonly may: (screen: Screen) => boolean = () => true,
  ) {
    this.at = first;
  }

  get screen(): Screen {
    return this.at;
  }

  /** The menus are up. */
  get open(): boolean {
    return this.up;
  }

  /** The menus come up, on `screen` (none: the one they were on). */
  enter(screen: Screen = this.at): void {
    const from = this.up ? this.at : null;
    this.up = true;
    this.at = this.may(screen) ? screen : 'home';
    this.history.replaceState({ screen: this.at, depth: depthOf(this.history.state) }, '');
    this.show(this.at, from);
  }

  /** The menus go away (a match starts): what the history holds stays, and is not listened to. */
  leave(): void {
    this.up = false;
  }

  /** On to `screen` (`replace`: in the place of this one, which Back will not come to again). */
  go(screen: Screen, replace = false): void {
    if (!this.up || !this.may(screen)) return;
    const from = this.at;
    if (screen === from) return;
    this.at = screen;
    const depth = depthOf(this.history.state);
    if (replace) this.history.replaceState({ screen, depth }, '');
    else this.history.pushState({ screen, depth: depth + 1 }, '');
    this.show(screen, from);
  }

  /** One screen back: the browser's own Back where the router has an entry under this one, else straight to the first page. */
  back(): void {
    if (!this.up || this.at === 'home') return;
    if (depthOf(this.history.state) > 0) this.history.back();
    else this.go('home', true);
  }

  /** The browser went back or forward to an entry with `state` (the page's `popstate`). */
  popped(state: unknown): void {
    if (!this.up) return;
    const to = screenOf(state) ?? 'home';
    const screen = this.may(to) ? to : 'home';
    if (screen === this.at) return;
    const from = this.at;
    this.at = screen;
    this.show(screen, from);
  }
}
