import type { FriendsData, InvitesFrom } from '../../net/social';
import type { AccountPane } from '../accountPane';
import { el } from './dom';
import { GUEST_LINE, guestWhy } from './gate';

export interface AccountPageHooks {
  /** The guest's name kept in the client's data ('': none). */
  guest(): string;
  setGuest(name: string): void;
  /** What the account chose is changed; '': done, else why not. */
  setPrefs(prefs: { offline?: boolean; invites?: InvitesFrom }): Promise<string>;
}

/**
 * The hub's Account page (online plan, §8.5, as P1 has it): it hosts the account pane (sign in, sign up, Discord,
 * sign out, the email and its confirmation, a new password, the names of the bugs for online play). For a guest: the
 * guest's name, to change, over the sign-in and sign-up forms. For an account: what its friends see and who may
 * invite it (§7.2, §7.3): Appear offline, and "Invites: from friends" or "nobody".
 */
export class AccountPage {
  readonly root = el('div', 'hub-part');
  private readonly guestBox = el('div', 'account-guest');
  private readonly inner = el('div', 'account-inner');
  private readonly prefsBox = el('div', 'account-prefs');

  constructor(
    private readonly pane: AccountPane,
    private readonly hooks: AccountPageHooks,
  ) {
    this.prefsBox.hidden = true;
    this.root.append(this.guestBox, this.inner, this.prefsBox);
  }

  /** What the account chose, as the server last said (null: a guest, or not known yet: nothing is shown). */
  prefs(p: FriendsData['prefs'] | null): void {
    this.prefsBox.hidden = p === null;
    if (!p) return;
    const why = el('p', 'account-why');
    why.setAttribute('role', 'status');
    const set = (next: { offline?: boolean; invites?: InvitesFrom }): void => {
      void this.hooks.setPrefs(next).then((bad) => {
        if (bad) why.textContent = bad;
        else this.prefs({ ...p, ...next });
      });
    };
    const offline = el('label', 'account-check');
    const box = el('input');
    box.type = 'checkbox';
    box.name = 'offline';
    box.checked = p.offline;
    box.addEventListener('change', () => set({ offline: box.checked }));
    offline.append(box, el('span', '', 'Appear offline: your friends see you as offline; invites still arrive'));
    const row = el('div', 'make-join');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Invites');
    row.append(el('em', '', 'Invites'));
    for (const [id, name] of [['friends', 'From friends'], ['nobody', 'Nobody']] as const) {
      const b = el('button', p.invites === id ? 'on' : '', name);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(p.invites === id));
      b.addEventListener('click', () => set({ invites: id }));
      row.append(b);
    }
    this.prefsBox.replaceChildren(el('h4', '', 'Friends'), offline, row, why);
  }

  /** The page is shown (`signedIn`: as the hub knows it now). */
  open(signedIn: boolean): void {
    this.guestBox.replaceChildren();
    this.signed(signedIn);
    this.pane.fill(this.inner);
  }

  /** Who is signed in is known anew: a guest's name is a guest's alone. */
  signed(signedIn: boolean): void {
    this.guestBox.hidden = signedIn;
    if (!signedIn) this.prefsBox.hidden = true;
    if (signedIn || this.guestBox.childElementCount > 0) return;
    const form = el('form', 'account-form');
    const label = el('label');
    const input = el('input');
    input.name = 'guest';
    input.maxLength = 20;
    input.setAttribute('autocomplete', 'nickname');
    input.spellcheck = false;
    input.value = this.hooks.guest();
    label.append(el('span', '', 'Guest name'), input);
    const why = el('p', 'account-why');
    const row = el('div', 'account-row');
    const keep = el('button', 'settings-small', 'Keep this name');
    keep.type = 'submit';
    row.append(keep, why);
    form.append(label, row);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = input.value.trim();
      const bad = guestWhy(name);
      if (bad) return void (why.textContent = bad);
      this.hooks.setGuest(name);
      why.textContent = 'Kept.';
    });
    this.guestBox.append(el('h4', '', 'Playing as a guest'), el('p', 'settings-note', GUEST_LINE), form);
  }
}
