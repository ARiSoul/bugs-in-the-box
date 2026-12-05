import type { FriendView } from '../../net/social';
import { inviteWord, joinCode, presenceLine, type Friends } from '../../online/friends';
import { button, el } from './dom';

export interface FriendsPanelHooks {
  mapName(id: string): string;
  /** Join a friend's room by its code (the hub asks first if the player is in a room). */
  join(code: string): void;
  /** Whether this player is in a room's lobby and may invite into it. */
  mayInvite(): boolean;
  /** Invite a friend into the room this player is in; what it resolves with says why not ('': sent). */
  invite(name: string): Promise<string>;
  /** The Friends page (requests, adding, removing and blocking are there). */
  page(): void;
  onPick(strong: boolean): void;
}

/**
 * The Friends button's panel (docs/ONLINE_PLAN.md, §7.2): how each friend stands, dropped down under the button, with
 * Invite (from a lobby this player may invite into) and Join (where the friend's room may be joined). Those who are
 * online first, then the others; what waits (requests, invites) in one line; the rest is the Friends page's, a press
 * away. It draws what `Friends` holds while it is open, and decides nothing.
 */
export class FriendsPanel {
  readonly root = el('div', 'friends-panel');
  private readonly why = el('p', 'hub-note');
  private readonly list = el('div', 'friends-panel-list');
  private off: (() => void) | null = null;

  constructor(
    private readonly friends: Friends,
    private readonly hooks: FriendsPanelHooks,
  ) {
    this.root.hidden = true;
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', 'Friends');
    this.why.setAttribute('role', 'status');
  }

  get open(): boolean {
    return !this.root.hidden;
  }

  show(): void {
    this.why.textContent = '';
    this.root.hidden = false;
    this.off ??= this.friends.watch(() => this.draw());
    this.draw();
    void this.friends.load();
  }

  close(): void {
    this.root.hidden = true;
    this.off?.();
    this.off = null;
  }

  private small(text: string, label: string, act: () => void): HTMLButtonElement {
    const b = button(text, 'lobby-small', () => {
      this.hooks.onPick(false);
      act();
    });
    b.setAttribute('aria-label', label);
    return b;
  }

  private row(f: FriendView): HTMLElement {
    const row = el('div', `friend-row ${f.presence.status}`);
    row.append(el('b', '', f.name), el('span', '', presenceLine(f.presence, this.hooks.mapName)));
    const sent = this.friends.inviteOf(f.id);
    if (sent) row.append(el('i', `invite-state ${sent}`, inviteWord(sent)));
    const code = joinCode(f.presence);
    if (code)
      row.append(
        this.small('Join', `Join ${f.name}'s room`, () => {
          this.close();
          this.hooks.join(code);
        }),
      );
    if (f.presence.status !== 'offline' && this.hooks.mayInvite() && sent !== 'sent' && sent !== 'seen' && sent !== 'joined')
      row.append(
        this.small('Invite', `Invite ${f.name} into your room`, () => {
          void this.hooks.invite(f.name).then((why) => {
            if (why) this.why.textContent = why;
          });
        }),
      );
    return row;
  }

  private draw(): void {
    const f = this.friends;
    const parts: HTMLElement[] = [];
    if (!f.data) parts.push(el('p', 'settings-note', 'Asking the server…'));
    else {
      const waiting = f.pending;
      if (waiting > 0) parts.push(el('p', 'friends-panel-waiting', `${waiting} waiting: requests and invites`));
      if (f.data.friends.length === 0) parts.push(el('p', 'settings-note', 'No friends yet.'));
      this.list.replaceChildren(...f.online.map((q) => this.row(q)), ...f.offline.map((q) => this.row(q)));
      parts.push(this.list);
    }
    const all = button('Friends page', 'hub-small', () => {
      this.hooks.onPick(false);
      this.close();
      this.hooks.page();
    });
    all.setAttribute('aria-label', 'The Friends page: requests, adding a friend, removing, blocking');
    this.root.replaceChildren(...parts, this.why, all);
  }
}
