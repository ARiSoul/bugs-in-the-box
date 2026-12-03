import type { AccountClient } from '../../net/account';
import { nameWhy } from '../../net/accounts';
import type { AccountPane } from '../accountPane';
import { button, el, tile } from './dom';

export interface GateHooks {
  /** Someone is there now (signed in, or a guest with a name): on to the hub. */
  onIn(): void;
  onBack(): void;
  /** The guest's name is chosen: kept in the client's data, not asked for again. */
  setGuest(name: string): void;
  /** In development: how the server is started, said with "does not answer". */
  dev: boolean;
}

type Way = 'signin' | 'create' | 'guest';

/** What a guest does not get, in a line. */
export const GUEST_LINE = 'A guest plays casual rooms. No goals, no experience, no rankings, no friends.';

/** Why a guest's name will not do (null: it will): the rule of account names (online plan, D8). */
export const guestWhy = (name: string): string | null => {
  const why = nameWhy(name);
  return why ? `A name: ${why}.` : null;
};

/**
 * The online side's gate (online plan, §3.2): shown only to a visitor with no session and no guest name. Sign in,
 * create an account, or play as a guest, who is asked for a name once. Signed in, a name is never asked for (D3).
 */
export class GateScreen {
  readonly root = el('div');
  private readonly ways = el('div', 'gate-ways');
  private readonly pane = el('div', 'gate-pane hub-page');
  private readonly state = el('p', 'gate-state');
  private readonly retry: HTMLButtonElement;
  private way: Way | null = null;
  private open = false;
  private reachable = true;

  constructor(
    private readonly client: AccountClient,
    private readonly account: AccountPane,
    private readonly hooks: GateHooks,
  ) {
    this.root.id = 'gate';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', 'Play Online');
    const box = el('div', 'gate-box');
    const head = el('div', 'gate-head');
    head.append(
      button('‹ Back', 'hub-back', () => hooks.onBack()),
      el('h2', '', 'Play Online'),
    );
    this.retry = button('Retry', 'hub-small', () => this.ask());
    this.state.setAttribute('role', 'status');
    const stateRow = el('div', 'gate-state-row');
    stateRow.append(this.state, this.retry);
    box.append(head, stateRow, this.ways, this.pane);
    this.root.append(box);
    this.root.hidden = true;
    document.body.append(this.root);
    window.addEventListener('keydown', (e) => {
      if (!this.open || e.code !== 'Escape' || e.defaultPrevented || document.querySelector('.page:not([hidden])')) return;
      e.preventDefault();
      // (out of a form first, then out of the gate)
      if (this.way) this.pick(null);
      else hooks.onBack();
    });
  }

  show(): void {
    // (shown again as it stands, the menus making their entrance: what is being typed stays)
    if (this.open) return;
    this.open = true;
    this.root.hidden = false;
    this.pick(null);
    this.ask();
  }

  hide(): void {
    this.open = false;
    this.root.hidden = true;
  }

  /** The player signed in or out in the pane: signed in, the gate is done. */
  told(signedIn: boolean): void {
    if (this.open && signedIn) this.hooks.onIn();
  }

  /** Whether the server answers: guest play needs it too, so with no answer there is nothing to continue to. */
  private ask(): void {
    this.state.textContent = '';
    this.retry.hidden = true;
    void this.client.reach().then((ok) => {
      if (!this.open) return;
      this.reachable = ok;
      this.state.textContent = ok ? '' : `The game server does not answer.${this.hooks.dev ? ' Start it with: npm run server' : ''}`;
      this.retry.hidden = ok;
      this.draw();
    });
  }

  private pick(way: Way | null): void {
    this.way = way;
    this.draw();
  }

  private draw(): void {
    const ways: [Way, string, string][] = [
      ['signin', 'Sign in', 'your account: your progress, your goals, your place in the rankings'],
      ['create', 'Create an account', 'a name, an email and a password'],
      ['guest', 'Play as a guest', 'a name, and straight in'],
    ];
    this.ways.replaceChildren(
      ...ways.map(([w, name, about]) => {
        const b = tile(name, about, `gate-way${this.way === w ? ' on' : ''}`, () => this.pick(w));
        b.setAttribute('aria-pressed', String(this.way === w));
        b.disabled = !this.reachable;
        return b;
      }),
    );
    this.pane.replaceChildren();
    this.pane.hidden = this.way === null || !this.reachable;
    if (this.pane.hidden) {
      if (this.open && this.reachable) (this.ways.firstElementChild as HTMLElement | null)?.focus({ preventScroll: true });
      return;
    }
    if (this.way === 'guest') this.guest();
    else if (this.way) {
      this.account.fill(this.pane, { names: false, mode: this.way });
      this.pane.querySelector('input')?.focus({ preventScroll: true });
    }
  }

  /** A guest's name, asked once. */
  private guest(): void {
    const form = el('form', 'account-form');
    const label = el('label');
    const input = el('input');
    input.name = 'guest';
    input.maxLength = 20;
    input.setAttribute('autocomplete', 'nickname');
    input.spellcheck = false;
    label.append(el('span', '', 'Your name'), input);
    const why = el('p', 'account-why');
    const row = el('div', 'account-row');
    const go = el('button', 'account-go', 'Play as a guest');
    go.type = 'submit';
    row.append(go);
    form.append(label, row, why);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = input.value.trim();
      const bad = guestWhy(name);
      if (bad) return void (why.textContent = bad);
      this.hooks.setGuest(name);
      this.hooks.onIn();
    });
    this.pane.append(el('p', 'settings-note', GUEST_LINE), form);
    input.focus({ preventScroll: true });
  }
}
