import type { Visibility } from '../../net/protocol2';
import { button, el } from './dom';

export interface MakeRoomHooks {
  /** Make the room and enter its lobby; what it resolves with says why not ('': it is made). */
  create(visibility: Visibility, solo: boolean, ranked: boolean): Promise<string>;
  /** Whether this player may make a ranked room: an account with a confirmed email (D39). */
  mayRank(): boolean;
  /** Whether this player has friends to make a room for: an account (a guest has none). */
  mayFriends(): boolean;
  /** To the Account page (where an account is made, and its email confirmed). */
  onAccount(): void;
  onPick(strong: boolean): void;
  onClose(): void;
}

/** Who may join a room made here (`friends`: an account's alone to choose, D23). */
export const WAYS: readonly (readonly [Visibility, string, string])[] = [
  ['public', 'Public', 'in the list of rooms, till it is full'],
  ['friends', 'Friends', 'not in the list: your friends see Join by your name; and by its code or its link'],
  ['private', 'Private', 'only who has its code, its link or an invite'],
];

/** What each kind of match is, in a line; why Ranked cannot be chosen. */
export const CASUAL_ABOUT = "the host's map, teams and rules; experience and goals, no rating";
export const RANKED_ABOUT = "two players, rated; the server's rules and map; each team hidden from the other until the match starts";
export const RANKED_NEEDS = 'Ranked needs an account with a confirmed email.';

/**
 * Make a Room (online plan, §3.4): a small pane with only what must be right before the room exists, who may join
 * and whether it is casual or ranked. Then Create, into the lobby with the default options: the map, the teams and the
 * rules are chosen there, by the host (in a ranked room they are the server's), and each player picks its own team.
 * Ranked is off, with the reason and the way to the Account page, for a guest or an account whose email is not confirmed.
 */
export class MakeRoomPane {
  readonly root = el('div', 'make-room');
  private readonly joinBox = el('div', 'make-join');
  private readonly kindBox = el('div', 'make-join make-kind');
  private readonly note = el('p', 'hub-note');
  private readonly go: HTMLButtonElement;
  private visibility: Visibility = 'public';
  private ranked = false;
  private busy = false;

  constructor(private readonly hooks: MakeRoomHooks) {
    const head = el('div', 'make-head');
    head.append(
      button('‹ Back', 'hub-back', () => hooks.onClose()),
      el('h3', '', 'Make a Room'),
    );
    this.go = button('Create', 'hub-go', () => this.create());
    this.note.setAttribute('role', 'status');
    this.joinBox.setAttribute('role', 'group');
    this.joinBox.setAttribute('aria-label', 'Who may join');
    const foot = el('div', 'make-foot');
    this.kindBox.setAttribute('role', 'group');
    this.kindBox.setAttribute('aria-label', 'Casual or ranked');
    foot.append(this.joinBox, this.kindBox, this.note, this.go);
    this.root.append(head, el('p', 'settings-note', 'Say who may join and what the match counts for, then Create. The map, the teams and the rules are chosen in the room; each player picks its own team.'), foot);
  }

  /** Open it anew. */
  open(): void {
    this.visibility = 'public';
    this.ranked = false;
    this.busy = false;
    this.say('');
    this.refresh();
    this.go.focus({ preventScroll: true });
  }

  private refresh(): void {
    this.joinBox.replaceChildren(el('em', '', 'Who may join'));
    for (const [id, name, about] of WAYS) {
      if (id === 'friends' && !this.hooks.mayFriends()) continue;
      const b = button(name, this.visibility === id ? 'on' : '', () => {
        this.visibility = id;
        this.hooks.onPick(false);
        this.refresh();
      });
      b.title = about;
      b.setAttribute('aria-pressed', String(this.visibility === id));
      this.joinBox.append(b);
    }
    this.joinBox.append(el('small', '', WAYS.find((w) => w[0] === this.visibility)?.[2] ?? ''));
    // ---- casual or ranked
    const may = this.hooks.mayRank();
    if (!may) this.ranked = false;
    this.kindBox.replaceChildren(el('em', '', 'Match'));
    for (const [on, name] of [[false, 'Casual'], [true, 'Ranked']] as const) {
      const b = button(name, this.ranked === on ? 'on' : '', () => {
        this.ranked = on;
        this.hooks.onPick(false);
        this.refresh();
      });
      b.disabled = on && !may;
      b.setAttribute('aria-pressed', String(this.ranked === on));
      this.kindBox.append(b);
    }
    this.kindBox.append(el('small', '', this.ranked ? RANKED_ABOUT : CASUAL_ABOUT));
    if (!may) {
      const why = el('p', 'make-why');
      why.append(el('span', '', RANKED_NEEDS), button('Account', 'hub-small', () => this.hooks.onAccount()));
      this.kindBox.append(why);
    }
    this.go.disabled = this.busy;
  }

  private create(): void {
    if (this.busy) return;
    this.busy = true;
    this.go.disabled = true;
    this.say('Making the room…');
    void this.hooks.create(this.visibility, false, this.ranked).then((why) => {
      this.busy = false;
      this.go.disabled = false;
      this.say(why, why !== '');
    });
  }

  private say(text: string, bad = false): void {
    this.note.textContent = text;
    this.note.classList.toggle('bad', bad);
  }
}
