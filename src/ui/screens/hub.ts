import type { AccountClient, GoalsPage as GoalsData, Me } from '../../net/account';
import type { AccountPane } from '../accountPane';
import { GoalsPage, lookName } from '../goalsPage';
import { RankingsPage } from '../rankingsPage';
import { AccountPage } from './accountPage';
import { button, el } from './dom';
import { GUEST_LINE, guestWhy } from './gate';
import { PlayPage, type PlayHooks } from './playPage';

/** The hub's pages. */
export type HubPage = 'play' | 'goals' | 'rankings' | 'friends' | 'account';

export interface HubHooks extends Omit<PlayHooks, 'rooms' | 'today' | 'guest'> {
  /** The guest's name kept in the client's data ('': none). */
  guestName(): string;
  setGuest(name: string): void;
  /** Back to the first page. */
  onBack(): void;
  /** In development: how the server is started, said with "does not answer". */
  dev: boolean;
}

/** How the hub stands with the server. */
type Link = 'connecting' | 'on' | 'off';

const PAGES: readonly (readonly [HubPage, string, string])[] = [
  ['play', 'Play', 'rooms, a code, the computer'],
  ['goals', 'Goals', "today's, this week's, quests, rewards"],
  ['rankings', 'Rankings', 'the best players, by creature'],
  ['friends', 'Friends', 'to come'],
  ['account', 'Account', 'your name, your email'],
];
/** The pages a guest has no use for: they lead to signing in. */
const NEEDS_ACCOUNT: readonly HubPage[] = ['goals', 'friends'];
/** The waits before the server is asked again by itself, in seconds (the last one goes on). */
export const RETRY_AFTER: readonly number[] = [1, 2, 4, 8, 15];

/**
 * The online side's frame (online plan, §3.3): a full screen with a top bar (Back, the player's card, how the server
 * stands), a side menu (Play, Goals, Rankings, Friends, Account) and the chosen page. Everything of the server is
 * here and nowhere else: it is asked nothing until the hub (or the gate) is up. In this phase the hub has no
 * connection of its own (protocol 1 has none outside a room): its light says whether the server answers.
 */
export class Hub {
  readonly root = el('div');
  private readonly card = el('button', 'hub-card');
  private readonly light = el('span', 'hub-light');
  private readonly menu = el('nav', 'hub-menu');
  private readonly slot = el('div', 'hub-page');
  private readonly toasts = el('div', 'hub-toasts');
  private readonly block = el('div', 'hub-block');
  private readonly play: PlayPage;
  private readonly goalsPage: GoalsPage;
  private readonly rankings: RankingsPage;
  private readonly account: AccountPage;
  private readonly friends = el('div', 'hub-part');
  private page: HubPage = 'play';
  private open = false;
  private link: Link = 'connecting';
  private me: Me | null = null;
  private goals: GoalsData | null = null;
  /** The server is being asked now. */
  private asking = false;
  private retries = 0;
  /** The line the Play page says (why the last join failed), till the player goes to another page. */
  private note = '';
  private timer = 0;
  /** Which asking of the server the hub waits for (an older answer is dropped). */
  private asked = 0;
  private toldUnconfirmed = false;

  constructor(
    private readonly client: AccountClient,
    private readonly pane: AccountPane,
    private readonly hooks: HubHooks,
  ) {
    this.root.id = 'hub';
    this.root.setAttribute('role', 'main');
    this.root.setAttribute('aria-label', 'Online');
    this.play = new PlayPage({
      ...hooks,
      rooms: () => this.client.rooms().then((r) => (r.ok ? r.value.rooms : null)),
      today: () => (this.goals ? { goals: this.goals.daily, dayEnds: this.goals.dayEnds, boons: this.goals.boons } : null),
      guest: () => !this.signedIn,
    });
    this.goalsPage = new GoalsPage(client);
    this.rankings = new RankingsPage(client, () => this.me?.user.name ?? null);
    this.account = new AccountPage(pane, { guest: () => hooks.guestName(), setGuest: (n) => this.setGuest(n) });
    this.friends.append(el('h3', '', 'Friends'), el('p', 'settings-note', 'To come: who is online, friend requests, invites to a room.'));
    // ---- the top bar
    const top = el('div', 'hub-top');
    this.card.type = 'button';
    this.card.addEventListener('click', () => this.show_(this.signedIn ? 'goals' : 'account', 'rewards'));
    this.light.setAttribute('role', 'status');
    const friends = button('Friends', 'hub-friends', () => this.go('friends'));
    friends.title = 'to come';
    top.append(
      button('‹ Home', 'hub-back', () => hooks.onBack()),
      this.card,
      this.light,
      friends,
    );
    this.menu.setAttribute('aria-label', 'Online pages');
    const main = el('div', 'hub-main');
    main.append(this.menu, this.slot);
    this.toasts.setAttribute('role', 'status');
    this.block.hidden = true;
    this.block.setAttribute('role', 'alertdialog');
    this.root.append(top, main, this.toasts, this.block);
    this.root.hidden = true;
    document.body.append(this.root);
    window.addEventListener('keydown', (e) => {
      if (!this.open || e.code !== 'Escape' || e.defaultPrevented || !this.block.hidden || document.querySelector('.page:not([hidden])')) return;
      e.preventDefault();
      // (out of the room pane first, then out of the online side)
      if (this.page === 'play' && this.play.back()) return;
      hooks.onBack();
    });
  }

  /** Someone is signed in, as far as the hub knows (a kept session not yet checked counts). */
  private get signedIn(): boolean {
    return this.me !== null || this.client.signedIn;
  }

  /** The hub comes up, on `page` (with a line for its Play page: why the last join failed). */
  show(page: HubPage = 'play', note = ''): void {
    // (shown again as it stands, the menus making their entrance: what it said stays said)
    this.note = this.open ? note || this.note : note;
    this.open = true;
    this.root.hidden = false;
    this.block.hidden = true;
    this.page = page;
    this.retries = 0;
    this.link = 'connecting';
    this.connect();
  }

  hide(): void {
    this.open = false;
    this.root.hidden = true;
    window.clearTimeout(this.timer);
    this.asked++;
    this.play.close();
  }

  /** A notice at the bottom right, for a few seconds. */
  notice(text: string): void {
    const t = el('div', 'hub-toast', text);
    this.toasts.append(t);
    window.setTimeout(() => t.remove(), 9000);
  }

  /** Who is signed in is known anew (the account pane signed in or out, or asked the server). */
  told(me: Me | null): void {
    const was = this.me?.user.id ?? null;
    this.me = me;
    if (!me) this.goals = null;
    if (!this.open) return;
    this.draw();
    this.account.signed(me !== null);
    if (me && me.user.id !== was) this.askGoals();
  }

  /** Ask the server who this is; until it answers the frame stands, saying so (never a blocking wheel). */
  private connect(): void {
    window.clearTimeout(this.timer);
    const asked = ++this.asked;
    const had = this.client.signedIn;
    this.asking = true;
    // (the frame and the page at once; while the server is known not to answer, the page that says so stays)
    if (this.link === 'off') this.draw();
    else this.show_(this.page);
    const done = (ok: boolean): void => {
      if (asked !== this.asked || !this.open) return;
      const was = this.link;
      this.asking = false;
      this.link = ok ? 'on' : 'off';
      if (ok) this.retries = 0;
      else {
        // (asked again by itself: after 1, 2, 4, 8, then every 15 s)
        const wait = RETRY_AFTER[Math.min(this.retries++, RETRY_AFTER.length - 1)];
        this.timer = window.setTimeout(() => this.connect(), wait * 1000);
      }
      this.draw();
      if ((was === 'off') !== (this.link === 'off')) this.show_(this.page);
    };
    if (!had) return void this.client.reach().then(done);
    void this.client.me().then((r) => {
      if (asked !== this.asked || !this.open) return;
      if (r.ok) {
        const fresh = this.me?.user.id !== r.value.user.id || this.goals === null;
        this.me = r.value;
        done(true);
        if (fresh) this.askGoals();
        if (r.value.user.email && !r.value.user.confirmed && !this.toldUnconfirmed) {
          this.toldUnconfirmed = true;
          this.notice('Confirm your email: open the link we sent you. Till then your account is not in the rankings.');
        }
      } else if (!this.client.signedIn) {
        // (the server answered, and the session it was given no longer holds)
        this.me = null;
        this.goals = null;
        this.pane.forget();
        done(true);
        this.ended();
      } else done(false);
    });
  }

  /** The signed-in player's goals, for the card (the player level, the look) and the Play page's strip. */
  private askGoals(): void {
    const asked = this.asked;
    void this.client.goals().then((r) => {
      if (asked !== this.asked || !this.open || !r.ok) return;
      this.goals = r.value;
      this.draw();
      this.play.refreshToday();
    });
  }

  private setGuest(name: string): void {
    this.hooks.setGuest(name);
    this.draw();
  }

  private go(page: HubPage): void {
    this.note = '';
    this.show_(page);
  }

  private show_(page: HubPage, tab?: 'rewards'): void {
    // (a guest has no goals and no friends: the way to them is an account)
    if (NEEDS_ACCOUNT.includes(page) && !this.signedIn) page = 'account';
    if (this.page === 'play' && page !== 'play') this.play.close();
    this.page = page;
    this.draw();
    if (this.link === 'off') {
      this.play.close();
      const box = el('div', 'hub-part hub-offline');
      box.append(el('h3', '', 'The game server does not answer.'));
      if (this.hooks.dev) box.append(el('p', 'settings-note', 'Start it with: npm run server'));
      const row = el('div', 'account-row');
      row.append(
        button('Retry', 'hub-go', () => {
          this.retries = 0;
          this.connect();
        }),
        button('Back to Home', 'hub-small', () => this.hooks.onBack()),
      );
      box.append(row);
      this.slot.replaceChildren(box);
      return;
    }
    if (page === 'play') {
      this.slot.replaceChildren(this.play.root);
      this.play.open(this.note);
    } else if (page === 'goals') {
      this.slot.replaceChildren(this.goalsPage.root);
      this.goalsPage.open(tab);
    } else if (page === 'rankings') {
      this.slot.replaceChildren(this.rankings.root);
      this.rankings.open();
    } else if (page === 'friends') this.slot.replaceChildren(this.friends);
    else {
      this.slot.replaceChildren(this.account.root);
      this.account.open(this.signedIn);
    }
  }

  /** The top bar and the side menu, as things stand. */
  private draw(): void {
    const guest = !this.signedIn;
    const link = this.asking && this.link !== 'on' ? 'connecting' : this.link;
    this.light.className = `hub-light ${link}`;
    this.light.textContent = link === 'on' ? 'Online' : link === 'off' ? 'Offline' : 'Connecting…';
    this.light.title = link === 'on' ? 'the game server answers' : link === 'off' ? 'the game server does not answer' : 'asking the game server';
    // ---- the player's card
    this.card.replaceChildren();
    if (guest) {
      this.card.append(el('b', '', this.hooks.guestName() || 'Guest'), el('em', '', 'guest'), el('small', '', 'Create an account to earn experience, goals and a place in the rankings'));
      this.card.title = 'Account';
    } else {
      const name = el('b');
      const who = this.me?.user.name ?? '…';
      // (the name in its colour, the title, the badges: escaped by `lookName`)
      name.innerHTML = lookName(who, this.goals?.shown);
      this.card.append(name);
      const lv = this.goals?.level;
      if (lv) {
        const bar = el('i', 'hub-xp');
        const u = el('u');
        u.style.width = `${lv.next ? Math.min(100, (lv.into / lv.next) * 100).toFixed(1) : 100}%`;
        bar.append(u);
        this.card.append(el('em', '', `Player level ${lv.level}`), bar);
      }
      this.card.title = 'What you show by your name';
    }
    // ---- the side menu
    this.menu.replaceChildren(
      ...PAGES.map(([id, name, about]) => {
        const locked = guest && NEEDS_ACCOUNT.includes(id);
        const b = button('', `hub-item${this.page === id ? ' on' : ''}${locked ? ' locked' : ''}`, () => this.go(id));
        b.append(el('b', '', name), el('span', '', locked ? 'with an account' : !guest && id === 'account' ? 'your name, your email, your bugs’ names' : guest && id === 'account' ? 'sign in, or create an account' : about));
        if (this.page === id) b.setAttribute('aria-current', 'page');
        return b;
      }),
    );
  }

  /** The session ended (it expired, or the account signed out elsewhere): said in a pane that blocks, never a silent fall. */
  private ended(): void {
    const box = el('div', 'hub-block-box');
    const why = el('p', 'account-why');
    const close = (): void => {
      this.block.hidden = true;
      this.draw();
    };
    const again = button('Sign in again', 'hub-go', () => {
      close();
      this.go('account');
    });
    const guest = button('Continue as a guest (no experience, no goals, no rankings)', 'hub-small', () => {
      // (a guest's name is the kept one, or asked for once: never the account's)
      if (this.hooks.guestName()) {
        close();
        return void this.go(this.page);
      }
      const form = el('form', 'account-form');
      const label = el('label');
      const input = el('input');
      input.maxLength = 20;
      input.spellcheck = false;
      label.append(el('span', '', 'Your name'), input);
      const go = el('button', 'account-go', 'Play as a guest');
      go.type = 'submit';
      form.append(label, go, why);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const bad = guestWhy(input.value.trim());
        if (bad) return void (why.textContent = bad);
        this.setGuest(input.value.trim());
        close();
        this.go(this.page);
      });
      box.replaceChildren(el('h3', '', 'You were signed out.'), el('p', 'settings-note', GUEST_LINE), form);
      input.focus({ preventScroll: true });
    });
    const row = el('div', 'hub-block-row');
    row.append(again, guest);
    box.append(el('h3', '', 'You were signed out.'), el('p', 'settings-note', 'Your session ended: it expired, or the account signed out somewhere else.'), row);
    this.block.replaceChildren(box);
    this.block.hidden = false;
    again.focus({ preventScroll: true });
  }
}
