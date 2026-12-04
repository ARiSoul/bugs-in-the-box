import type { Visibility } from '../../net/protocol2';
import { button, el } from './dom';

export interface MakeRoomHooks {
  /** Make the room and enter its lobby; what it resolves with says why not ('': it is made). */
  create(visibility: Visibility, solo: boolean): Promise<string>;
  onPick(strong: boolean): void;
  onClose(): void;
}

/** Who may join a room made here (a room for friends comes with friends). */
const WAYS: readonly (readonly [Visibility, string, string])[] = [
  ['public', 'Public', 'in the list of rooms, till it is full'],
  ['private', 'Private', 'only who has its code or its link'],
];

/**
 * Make a Room (online plan, §3.4): a small pane with only what must be right before the room exists, who may join.
 * Then Create, into the lobby with the default options: the map, the teams and the rules are chosen there, by the
 * host, and each player picks its own team. (Ranked is the pane's second control; it comes with ranked rooms.)
 */
export class MakeRoomPane {
  readonly root = el('div', 'make-room');
  private readonly joinBox = el('div', 'make-join');
  private readonly note = el('p', 'hub-note');
  private readonly go: HTMLButtonElement;
  private visibility: Visibility = 'public';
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
    foot.append(this.joinBox, this.note, this.go);
    this.root.append(head, el('p', 'settings-note', 'Say who may join, then Create. The map, the teams and the rules are chosen in the room; each player picks its own team.'), foot);
  }

  /** Open it anew. */
  open(): void {
    this.visibility = 'public';
    this.busy = false;
    this.say('');
    this.refresh();
    this.go.focus({ preventScroll: true });
  }

  private refresh(): void {
    this.joinBox.replaceChildren(el('em', '', 'Who may join'));
    for (const [id, name, about] of WAYS) {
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
    this.go.disabled = this.busy;
  }

  private create(): void {
    if (this.busy) return;
    this.busy = true;
    this.go.disabled = true;
    this.say('Making the room…');
    void this.hooks.create(this.visibility, false).then((why) => {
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
