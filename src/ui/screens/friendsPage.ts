import type { FriendView } from '../../net/social';
import { BY_EMAIL_LINE, EMPTY_LINE, inviteWord, joinCode, presenceLine, type Friends } from '../../online/friends';
import { button, el } from './dom';
import { personActs, type PersonHooks } from './people';

export interface FriendsPageHooks extends Pick<PersonHooks, 'signedIn' | 'say' | 'where'> {
  mapName(id: string): string;
  /** Join a friend's room by its code (the hub asks first if the player is in a room). */
  join(code: string): void;
  /** Whether this player is in a room's lobby and may invite into it. */
  mayInvite(): boolean;
  /** Invite a friend into the room this player is in; what it resolves with says why not ('': sent). */
  invite(name: string): Promise<string>;
  onPick(strong: boolean): void;
  /** Ask before something that is not taken back by a press (a friend removed). */
  sure(question: string): boolean;
}

/**
 * The hub's Friends page (docs/ONLINE_PLAN.md, §7.6): the add field on top ("Account name or email"), then Requests
 * (in, out), Online, Offline, Recent players (met in the last online matches, kept on this device), Blocked (folded).
 * It draws what `Friends` holds and asks through it; it decides nothing.
 */
export class FriendsPage {
  readonly root = el('div', 'hub-part friends');
  private readonly why = el('p', 'hub-note');
  private readonly body = el('div', 'friends-body');
  private readonly input = el('input');
  private off: (() => void) | null = null;
  private blockedOpen = false;

  constructor(
    private readonly friends: Friends,
    private readonly hooks: FriendsPageHooks,
  ) {
    const form = el('form', 'friends-add');
    const label = el('label');
    this.input.name = 'friend';
    this.input.maxLength = 254;
    this.input.spellcheck = false;
    this.input.setAttribute('autocomplete', 'off');
    this.input.placeholder = 'Account name or email';
    label.append(el('span', '', 'Add a friend'), this.input);
    const go = el('button', 'hub-go', 'Send request');
    go.type = 'submit';
    form.append(label, go);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const to = this.input.value.trim();
      if (to === '') return;
      go.disabled = true;
      this.hooks.onPick(true);
      void this.friends.add(to).then((r) => {
        go.disabled = false;
        this.why.textContent = r.text;
        if (r.ok) this.input.value = '';
      });
    });
    this.why.setAttribute('role', 'status');
    this.root.append(el('h3', '', 'Friends'), form, this.why, this.body);
  }

  open(): void {
    this.why.textContent = '';
    this.off ??= this.friends.watch(() => this.draw());
    this.draw();
    void this.friends.load();
  }

  close(): void {
    this.off?.();
    this.off = null;
  }

  private small(text: string, label: string, act: () => void, cls = 'lobby-small'): HTMLButtonElement {
    const b = button(text, cls, () => {
      this.hooks.onPick(false);
      act();
    });
    b.setAttribute('aria-label', label);
    return b;
  }

  private said(text: string): void {
    if (text) this.why.textContent = text;
  }

  private section(title: string, rows: HTMLElement[]): HTMLElement[] {
    return rows.length === 0 ? [] : [el('em', 'friends-title', title), ...rows];
  }

  private friendRow(f: FriendView): HTMLElement {
    const row = el('div', `friend-row ${f.presence.status}`);
    row.append(el('b', '', f.name), el('span', '', presenceLine(f.presence, this.hooks.mapName)));
    const sent = this.friends.inviteOf(f.id);
    if (sent) row.append(el('i', `invite-state ${sent}`, inviteWord(sent)));
    const code = joinCode(f.presence);
    if (code) row.append(this.small('Join', `Join ${f.name}'s room`, () => this.hooks.join(code)));
    // (an invite: to one who is online, from a lobby this player may invite into; "sent" and "seen" still stand)
    if (f.presence.status !== 'offline' && this.hooks.mayInvite() && sent !== 'sent' && sent !== 'seen' && sent !== 'joined')
      row.append(this.small('Invite', `Invite ${f.name} into your room`, () => void this.hooks.invite(f.name).then((why) => this.said(why))));
    row.append(
      this.small('Remove', `Remove ${f.name} from your friends: they are not told`, () => {
        if (this.hooks.sure(`Remove ${f.name} from your friends? They are not told.`)) void this.friends.remove(f.name).then((t) => this.said(t));
      }),
    );
    row.append(this.small('Block', `Block ${f.name}: they are no friend any more, and are not told`, () => void this.friends.block(f.name, true).then((t) => this.said(t))));
    return row;
  }

  private draw(): void {
    const f = this.friends;
    const d = f.data;
    if (!d) return void this.body.replaceChildren(el('p', 'settings-note', 'Asking the server…'));
    const acts: PersonHooks = { friends: f, signedIn: this.hooks.signedIn, say: (t) => this.said(t), redraw: () => this.draw(), where: this.hooks.where, onPick: () => this.hooks.onPick(false) };
    const incoming = d.incoming.map((r) => {
      const row = el('div', 'friend-row request');
      row.append(el('b', '', r.name), el('span', '', r.byEmail ? BY_EMAIL_LINE : 'wants to be your friend'));
      for (const [how, text] of [['accept', 'Accept'], ['decline', 'Decline'], ['block', 'Block']] as const) row.append(this.small(text, `${text} ${r.name}'s request`, () => void f.answer(r.id, how).then((why) => this.said(why)), how === 'accept' ? 'lobby-small on' : 'lobby-small'));
      return row;
    });
    const outgoing = f.outgoing.map((r) => {
      const row = el('div', 'friend-row request out');
      row.append(el('b', '', r.to), el('span', '', r.byEmail ? 'request sent by email: if a player uses it, they will see it' : 'request sent'), this.small('Cancel', `Cancel your request to ${r.to}`, () => void f.cancel(r.id).then((t) => this.said(t))));
      return row;
    });
    const recent = f.recent.map((name) => {
      const row = el('div', 'friend-row recent');
      row.append(el('b', '', name), el('span', '', 'played with you'), ...personActs(name, false, 'lobby-small', acts));
      return row;
    });
    const blocks = f.blocks;
    const parts: HTMLElement[] = [];
    if (d.friends.length === 0 && incoming.length === 0 && outgoing.length === 0) parts.push(el('p', 'settings-note friends-empty', EMPTY_LINE));
    parts.push(...this.section('Requests', [...incoming, ...outgoing]), ...this.section(`Online · ${f.online.length}`, f.online.map((q) => this.friendRow(q))), ...this.section('Offline', f.offline.map((q) => this.friendRow(q))), ...this.section('Recent players', recent));
    if (blocks.length > 0) {
      const fold = button(`Blocked · ${blocks.length} ${this.blockedOpen ? '▾' : '▸'}`, 'friends-fold', () => {
        this.blockedOpen = !this.blockedOpen;
        this.draw();
      });
      fold.setAttribute('aria-expanded', String(this.blockedOpen));
      parts.push(fold);
      if (this.blockedOpen)
        parts.push(
          ...blocks.map((name) => {
            const row = el('div', 'friend-row blocked');
            row.append(el('b', '', name), el('span', '', d.blocked.includes(name) ? 'blocked' : 'blocked for this visit'), this.small('Unblock', `Unblock ${name}`, () => void f.block(name, false).then((t) => this.said(t))));
            return row;
          }),
        );
    }
    this.body.replaceChildren(...parts);
  }
}
