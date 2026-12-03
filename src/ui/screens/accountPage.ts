import type { AccountPane } from '../accountPane';
import { el } from './dom';
import { GUEST_LINE, guestWhy } from './gate';

export interface AccountPageHooks {
  /** The guest's name kept in the client's data ('': none). */
  guest(): string;
  setGuest(name: string): void;
}

/**
 * The hub's Account page (online plan, §8.5, as P1 has it): it hosts the account pane (sign in, sign up, Discord,
 * sign out, the email and its confirmation, a new password, the names of the bugs for online play). For a guest: the
 * guest's name, to change, over the sign-in and sign-up forms.
 */
export class AccountPage {
  readonly root = el('div', 'hub-part');
  private readonly guestBox = el('div', 'account-guest');
  private readonly inner = el('div', 'account-inner');

  constructor(
    private readonly pane: AccountPane,
    private readonly hooks: AccountPageHooks,
  ) {
    this.root.append(this.guestBox, this.inner);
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
