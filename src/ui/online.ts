import { CODE_CHARS, isCode, type RoomListed } from '../net/protocol';

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};

/** What the online menu asks of the page. */
export interface OnlineHooks {
  /** Make a room with the setup as it is (the page goes to it). `listed`: anyone may find it in the list of rooms. */
  create(name: string, ranked: boolean, listed: boolean): Promise<void>;
  join(code: string, name: string): void;
  name(name: string): void;
  /** The rooms that wait for players (a string: why there is no list). */
  rooms(): Promise<readonly RoomListed[] | string>;
  /** Who is signed in (null: nobody, or the server does not answer). */
  who(): Promise<string | null>;
  /** A room's map and teams, in words. */
  words(room: RoomListed): { map: string; teams: string };
  goals(): void;
  rankings(): void;
  account(): void;
}

/**
 * Playing online, the page's part: the online menu (make a room with the setup as it is, join one by its code or from
 * the list of rooms that wait for players; the goals, the rankings and the account, which are the server's), the box a
 * room waits in for its other players (its code and its link), and a line in a match: the room, who is there, whose
 * turn, who it waits for.
 */
export class OnlineBox {
  private readonly root = make('div');
  private readonly name: HTMLInputElement;
  private readonly code: HTMLInputElement;
  private readonly note = make('p', 'online-note');
  private readonly who = make('p', 'online-who');
  private readonly list = make('div', 'online-rooms');
  private readonly accountButton = make('button', 'online-item');

  constructor(
    defaultName: string,
    private readonly on: OnlineHooks,
  ) {
    this.root.id = 'online';
    this.root.hidden = true;
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', 'Online');
    const box = make('div', 'online-box');
    const head = make('div', 'online-head');
    head.append(make('h2', '', 'Online'), this.who);
    // ---- playing: a room made, joined by its code, or found in the list
    const play = make('div', 'online-play');
    const who = make('label', 'online-field', '<span>Your name</span>');
    this.name = make('input');
    this.name.maxLength = 24;
    this.name.value = defaultName;
    this.name.addEventListener('change', () => this.on.name(this.name.value.trim()));
    who.append(this.name);
    const create = make('button', 'online-create', '<b>Make a room</b><span>with this map, these teams and rules; the computer teams are played by the server</span>');
    // (ranked: it counts for the rankings; every player signed in with a confirmed email, the rules as shipped)
    const ranked = make('label', 'online-ranked', '<input type="checkbox" /><span><b>Ranked</b><small>counts for the rankings: every player signed in with a confirmed email; the rules as shipped</small></span>');
    const rankedBox = ranked.querySelector('input') as HTMLInputElement;
    // (listed: anyone finds it in the list of rooms; not listed, only who has its code or its link)
    const listed = make('label', 'online-ranked', '<input type="checkbox" checked /><span><b>Open to anyone</b><small>in the list of rooms, till it is full; off: only who has its code or its link</small></span>');
    const listedBox = listed.querySelector('input') as HTMLInputElement;
    create.addEventListener('click', () => {
      this.say('Making the room…');
      create.disabled = true;
      void this.on
        .create(this.name.value.trim(), rankedBox.checked, listedBox.checked)
        .catch((e: unknown) => this.say(e instanceof Error ? e.message : String(e), true))
        .finally(() => (create.disabled = false));
    });
    const join = make('div', 'online-join');
    this.code = make('input');
    this.code.placeholder = 'CODE';
    this.code.maxLength = 4;
    this.code.autocapitalize = 'characters';
    this.code.spellcheck = false;
    this.code.addEventListener('input', () => {
      this.code.value = [...this.code.value.toUpperCase()].filter((c) => CODE_CHARS.includes(c)).join('');
    });
    const go = make('button', 'online-go', 'Join');
    const enter = (): void => {
      if (isCode(this.code.value)) this.on.join(this.code.value, this.name.value.trim());
      else this.say('A room code is four letters and digits.', true);
    };
    go.addEventListener('click', enter);
    this.code.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') enter();
    });
    join.append(make('span', '', 'Join a room by its code'), this.code, go);
    const found = make('div', 'online-found');
    const again = make('button', 'online-go', 'Refresh');
    again.addEventListener('click', () => this.fill());
    found.append(make('b', '', 'Rooms that wait for players'), again);
    play.append(who, ranked, listed, create, join, found, this.list, this.note);
    // ---- what else is the server's: the goals, the rankings, friends (to come), the account
    const menu = make('div', 'online-menu');
    const item = (b: HTMLButtonElement, name: string, about: string, act: () => void): HTMLButtonElement => {
      b.innerHTML = `<b>${name}</b><span>${about}</span>`;
      b.addEventListener('click', () => {
        act();
        b.blur();
      });
      return b;
    };
    const friends = item(make('button', 'online-item'), 'Friends', 'to come: who is online, invites', () => undefined);
    friends.disabled = true;
    const close = make('button', 'online-close', 'Close');
    close.addEventListener('click', () => this.toggle(false));
    menu.append(
      item(make('button', 'online-item'), 'Goals', "today's and this week's, quests, achievements, rewards", () => this.on.goals()),
      item(make('button', 'online-item'), 'Rankings', 'the best players, overall and by creature', () => this.on.rankings()),
      friends,
      item(this.accountButton, 'Account', 'sign in, your name, your email', () => this.on.account()),
      close,
    );
    box.append(head, play, menu);
    this.root.append(box);
    this.root.addEventListener('pointerdown', (e) => {
      if (e.target === this.root) this.toggle(false);
    });
    window.addEventListener('keydown', (e) => {
      // (a page over the menu takes the key first)
      if (e.code === 'Escape' && !this.root.hidden && !e.defaultPrevented && !document.querySelector('.page:not([hidden])')) {
        e.preventDefault();
        this.toggle(false);
      }
    });
    document.body.append(this.root);
  }

  get open(): boolean {
    return !this.root.hidden;
  }

  toggle(on = this.root.hidden): void {
    this.root.hidden = !on;
    if (on) {
      this.say('');
      this.refresh();
    }
  }

  /** Who is signed in, and the rooms, asked again (the menu open, or back from the account). */
  refresh(): void {
    if (this.root.hidden) return;
    void this.on.who().then((name) => {
      this.who.textContent = name ? `Signed in as ${name}` : 'Not signed in: matches are played, nothing is kept (no goals, no rankings)';
      this.who.classList.toggle('in', name !== null);
      const b = this.accountButton.querySelector('b');
      if (b) b.textContent = name ? 'Account' : 'Sign in';
    });
    this.fill();
  }

  /** The list of rooms that wait for players, asked of the server. */
  private fill(): void {
    this.list.textContent = 'Asking the server…';
    void this.on.rooms().then((rooms) => {
      this.list.innerHTML = '';
      if (typeof rooms === 'string') return void (this.list.textContent = rooms);
      if (rooms.length === 0) return void (this.list.textContent = 'None now. Make one: it is listed here till it is full.');
      for (const r of rooms) {
        const w = this.on.words(r);
        const row = make('div', 'online-room');
        const text = make('div');
        const top = make('b');
        top.textContent = `${r.by || 'A player'} · ${w.map}${r.ranked ? ' · ranked' : ''}`;
        const sub = make('small');
        sub.textContent = `${w.teams} · ${r.size} bugs a team${r.turnSeconds > 0 ? ` · ${r.turnSeconds} s a turn` : ''} · ${r.taken} of ${r.seats} players`;
        text.append(top, sub);
        const b = make('button', 'online-go', 'Join');
        b.addEventListener('click', () => this.on.join(r.code, this.name.value.trim()));
        row.append(text, b);
        this.list.append(row);
      }
    });
  }

  private say(text: string, bad = false): void {
    this.note.textContent = text;
    this.note.classList.toggle('bad', bad);
  }
}

/** The box a room waits in: its code, its link to send, and the way out. */
export function waitingBox(code: string, link: string, onLeave: () => void): { root: HTMLElement; say(text: string): void } {
  const root = make('div', 'online-wait');
  const text = make('p', '', 'Waiting for the other player…');
  const big = make('div', 'online-code', code);
  const copy = make('button', '', 'Copy the link');
  copy.addEventListener('click', () => {
    void navigator.clipboard?.writeText(link).then(() => (copy.textContent = 'Link copied'));
  });
  const leave = make('button', '', 'Leave');
  leave.addEventListener('click', onLeave);
  const row = make('div', 'online-row');
  row.append(copy, leave);
  root.append(make('h2', '', 'Online room'), big, make('small', '', link), text, row);
  return { root, say: (t) => (text.textContent = t) };
}

/** The line over a match played online. */
export class OnlineStatus {
  readonly root = make('div', 'online-status');

  show(text: string, warn = false): void {
    if (this.root.textContent !== text) this.root.textContent = text;
    this.root.classList.toggle('warn', warn);
  }
}
