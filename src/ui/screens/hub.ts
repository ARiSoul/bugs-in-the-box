import type { AccountClient, GoalsPage as GoalsData, GoalView, Me } from '../../net/account';
import type { OnlineSession } from '../../net/onlineSession';
import { FriendsPanel } from './friendsPanel';
import { friendsLabel, inviteLine, type Friends, type InviteIn } from '../../online/friends';
import { roomLine } from '../../online/lobbyView';
import { drainLine, failText } from '../../online/texts';
import type { AccountPane } from '../accountPane';
import { GoalsPage, lookName } from '../goalsPage';
import { RankingsPage } from '../rankingsPage';
import { AccountPage } from './accountPage';
import { AdminPage } from './adminPage';
import { FriendsPage } from './friendsPage';
import { button, el } from './dom';
import { GUEST_LINE, guestWhy } from './gate';
import { LobbyPage, type LobbyHooks } from './lobby';
import { PlayPage, type PlayHooks } from './playPage';

/** The hub's pages (`room`: the lobby of the room the player is in). */
export type HubPage = 'room' | 'play' | 'goals' | 'rankings' | 'friends' | 'account' | 'admin';

export interface HubHooks extends Omit<PlayHooks, 'rooms' | 'today' | 'guest' | 'room' | 'onReturn' | 'mayRank' | 'onAccount' | 'computer' | 'first' | 'ratedCap' | 'serverNow' | 'mayFriends'>, Omit<LobbyHooks, 'ahead' | 'signedIn' | 'onFriends' | 'invite'> {
  /** The guest's name kept in the client's data ('': none). */
  guestName(): string;
  setGuest(name: string): void;
  /** Back to the first page. */
  onBack(): void;
  /** The page is loaded again (the game was updated). */
  onReload(): void;
  /** In development: how the server is started, said with "does not answer". */
  dev: boolean;
}

const PAGES: readonly (readonly [HubPage, string, string])[] = [
  ['play', 'Play', 'rooms, a code, the computer'],
  ['goals', 'Goals', "today's, this week's, quests, rewards"],
  ['rankings', 'Rankings', 'the best players, by creature'],
  ['friends', 'Friends', 'who is online, requests, invites'],
  ['account', 'Account', 'your name, your email'],
];
/** An admin's account has one more (the server refuses its calls to anyone else, whatever the menu shows). */
const ADMIN_PAGE: readonly [HubPage, string, string] = ['admin', 'Admin', 'reports, players, the server, its settings'];
/** The pages a guest has no use for: they lead to signing in. */
const NEEDS_ACCOUNT: readonly HubPage[] = ['goals', 'friends'];

/**
 * The online side's frame (online plan, §3.3): a full screen with a top bar (Back, the player's card, how the
 * connection stands), a side menu (Room while in one, Play, Goals, Rankings, Friends, Account) and the chosen page.
 * The room the player is in is a page of the hub (D57): on any other page a bar says how the room stands, with the
 * way back to it. How the connection stands is the online session's to know; the hub shows it, and words what stopped it.
 */
export class Hub {
  readonly root = el('div');
  private readonly card = el('button', 'hub-card');
  private readonly light = el('span', 'hub-light');
  private readonly menu = el('nav', 'hub-menu');
  private readonly slot = el('div', 'hub-page');
  private readonly lostBar = el('div', 'hub-bar lost');
  /** The server is to restart (D45): said on every page of the hub till it does. */
  private readonly drainBar = el('div', 'hub-bar drain');
  private readonly roomBar = el('div', 'hub-bar');
  private readonly toasts = el('div', 'hub-toasts');
  private readonly block = el('div', 'hub-block');
  /** The server asks whether the player is still there (the person-timers, O13): a small pane, till it is answered or moot. */
  private readonly askBox = el('div', 'hub-ask');
  private asking: 'host' | 'ready' | '' = '';
  private readonly play: PlayPage;
  private readonly lobby: LobbyPage;
  private readonly goalsPage: GoalsPage;
  private readonly rankings: RankingsPage;
  private readonly account: AccountPage;
  private readonly friendsPage: FriendsPage;
  private readonly adminPage: AdminPage;
  private readonly friends: Friends;
  private readonly friendsButton: HTMLButtonElement;
  private readonly friendsPanel: FriendsPanel;
  /** Over a match (the hub is away): how many invites and requests wait, a count and no more (§3.7). */
  private readonly badge = el('div');
  /** The notices of the invites that stand, by room and inviter; the requests already said. */
  private readonly inviteToasts = new Map<string, HTMLElement>();
  private readonly toldRequests = new Set<number>();
  private page: HubPage = 'play';
  private open = false;
  private me: Me | null = null;
  private goals: GoalsData | null = null;
  /** The line the Play page says (why the last join failed), till the player goes to another page. */
  private note = '';
  /** Which asking of the server the hub waits for (an older answer is dropped). */
  private asked = 0;
  private toldUnconfirmed = false;
  /** How the connection stood, and which room the player was in, when the hub last looked. */
  private wasLink = '';
  private wasRoom = '';
  /** What the blocking pane is up for ('': it is not up). */
  private blocked = '';

  constructor(
    private readonly client: AccountClient,
    private readonly pane: AccountPane,
    private readonly hooks: HubHooks,
    private readonly session: OnlineSession,
  ) {
    this.root.id = 'hub';
    this.root.setAttribute('role', 'main');
    this.root.setAttribute('aria-label', 'Online');
    this.play = new PlayPage({
      ...hooks,
      rooms: () => this.session.rooms,
      computer: () => this.goals?.computer ?? null,
      first: () => this.session.you?.first ?? false,
      ratedCap: () => this.session.limits.sameOpponentDaily ?? 0,
      serverNow: () => this.session.serverNow(),
      today: () => (this.goals ? { goals: this.goals.daily, dayEnds: this.goals.dayEnds, boons: this.goals.boons } : null),
      guest: () => !this.signedIn,
      room: () => (this.session.room ? { code: this.session.room.state.code, line: roomLine(this.session.room.state) } : null),
      onReturn: () => this.go('room'),
      mayRank: () => this.session.you?.confirmed ?? false,
      mayFriends: () => this.signedIn,
      onAccount: () => this.go('account'),
    });
    this.friends = hooks.friends;
    this.lobby = new LobbyPage(session, { ...hooks, ahead: () => this.ahead(), signedIn: () => this.signedIn, onFriends: () => this.go('friends'), invite: (name) => this.invite(name) });
    this.goalsPage = new GoalsPage(client);
    this.rankings = new RankingsPage(client, () => this.me?.user.name ?? null);
    this.account = new AccountPage(pane, { guest: () => hooks.guestName(), setGuest: (n) => this.setGuest(n), setPrefs: (p) => this.friends.setPrefs(p) });
    this.friendsPage = new FriendsPage(this.friends, {
      signedIn: () => this.signedIn,
      say: (text) => this.notice(text),
      where: () => ({ room: this.session.room?.state.code ?? '', match: null }),
      mapName: hooks.mapName,
      join: (code) => {
        // (in a room: leaving it is asked first, §7.3)
        const room = this.session.room;
        if (room && room.state.code !== code && !window.confirm(`Leave room ${room.state.code} and join your friend's room?`)) return;
        void this.joinRoom(code);
      },
      mayInvite: () => this.mayInvite(),
      invite: (name) => this.invite(name),
      sure: (question) => window.confirm(question),
      onPick: hooks.onPick,
    });
    this.adminPage = new AdminPage(client, { me: () => this.me?.user.name ?? '', onPick: hooks.onPick });
    // ---- the top bar
    const top = el('div', 'hub-top');
    this.card.type = 'button';
    this.card.addEventListener('click', () => this.show_(this.signedIn ? 'goals' : 'account', 'rewards'));
    this.light.setAttribute('role', 'status');
    // (the Friends button drops its panel, §7.2; a guest has no friends: the button is the way to an account)
    const join = (code: string): void => {
      // (in a room: leaving it is asked first, §7.3)
      const room = this.session.room;
      if (room && room.state.code !== code && !window.confirm(`Leave room ${room.state.code} and join your friend's room?`)) return;
      void this.joinRoom(code);
    };
    this.friendsPanel = new FriendsPanel(this.friends, { mapName: hooks.mapName, join, mayInvite: () => this.mayInvite(), invite: (name) => this.invite(name), page: () => this.go('friends'), onPick: hooks.onPick });
    const friends = button('Friends', 'hub-friends', () => {
      if (!this.signedIn) return this.go('friends');
      hooks.onPick(false);
      if (this.friendsPanel.open) this.friendsPanel.close();
      else this.friendsPanel.show();
      friends.setAttribute('aria-expanded', String(this.friendsPanel.open));
    });
    friends.setAttribute('aria-haspopup', 'dialog');
    this.friendsButton = friends;
    // (a press anywhere else closes it)
    window.addEventListener('pointerdown', (e) => {
      if (!this.friendsPanel.open || !(e.target instanceof Node) || this.friendsPanel.root.contains(e.target) || friends.contains(e.target)) return;
      this.closePanel();
    });
    top.append(
      button('‹ Home', 'hub-back', () => hooks.onBack()),
      this.card,
      this.light,
      friends,
    );
    this.menu.setAttribute('aria-label', 'Online pages');
    const main = el('div', 'hub-main');
    const right = el('div', 'hub-right');
    this.lostBar.setAttribute('role', 'status');
    this.lostBar.hidden = true;
    this.drainBar.setAttribute('role', 'status');
    this.drainBar.hidden = true;
    this.roomBar.hidden = true;
    right.append(this.lostBar, this.drainBar, this.roomBar, this.slot);
    main.append(this.menu, right);
    this.toasts.setAttribute('role', 'status');
    this.block.hidden = true;
    this.block.setAttribute('role', 'alertdialog');
    this.askBox.hidden = true;
    this.askBox.setAttribute('role', 'alertdialog');
    this.askBox.setAttribute('aria-label', 'Still there?');
    this.root.append(top, main, this.friendsPanel.root, this.toasts, this.askBox, this.block);
    this.root.hidden = true;
    this.badge.id = 'social-badge';
    this.badge.hidden = true;
    this.badge.setAttribute('role', 'status');
    document.body.append(this.root, this.badge);
    window.addEventListener('keydown', (e) => {
      if (!this.open || e.code !== 'Escape' || e.defaultPrevented || !this.block.hidden || document.querySelector('.page:not([hidden])')) return;
      e.preventDefault();
      if (this.friendsPanel.open) return this.closePanel();
      // (out of the room pane first, then out of the online side)
      if (this.page === 'play' && this.play.back()) return;
      hooks.onBack();
    });
    session.watch(() => this.heard());
    this.friends.watch(() => this.social());
    // (an invite lives two minutes: its notice goes with it)
    window.setInterval(() => {
      if (this.friends.invites.length > 0) this.friends.sweep(this.session.serverNow());
      if (this.open) this.drawDrain();
    }, 1000);
  }

  // ---- friends: the button, the notices, the invites ----

  private closePanel(): void {
    this.friendsPanel.close();
    this.friendsButton.setAttribute('aria-expanded', 'false');
  }

  /** Whether this player may invite into the room it is in: an account, in a lobby whose host lets players invite. */
  private mayInvite(): boolean {
    const r = this.session.room;
    return !!r && this.signedIn && (r.state.state === 'lobby' || r.state.state === 'countdown') && (r.state.invites || r.state.host === r.me);
  }

  /** A friend is invited into this room; '': sent, else why not. */
  private async invite(name: string): Promise<string> {
    const a = await this.session.request({ t: 'lobby.invite', user: name });
    return a.ok ? '' : failText(a.code, a.message);
  }

  /** Into a room by its code (an invite's, a friend's): out of the room the player is in first, which was asked. */
  private async joinRoom(code: string): Promise<void> {
    const room = this.session.room;
    if (room?.state.code === code) return this.go('room');
    if (room) this.hooks.onLeave();
    this.friends.dropInvite(code);
    const why = await this.hooks.join(code);
    if (why) this.notice(why);
  }

  /** The friends changed (a request, an invite, how a friend stands): the button, the notices, the badge over a match. */
  private social(): void {
    const f = this.friends;
    const pending = f.pending;
    this.friendsButton.textContent = friendsLabel(f.online.length);
    this.friendsButton.classList.toggle('dot', pending > 0);
    this.friendsButton.title = pending > 0 ? `${pending} waiting: requests and invites` : 'who is online, requests, invites';
    // ---- over a match: a count, never a notice
    const away = !this.open && this.session.link === 'on' && this.session.room !== null;
    this.badge.hidden = !away || pending === 0;
    this.badge.textContent = pending > 0 ? `${pending} waiting in Friends` : '';
    // ---- the notices of invites that stand no more go
    for (const [key, t] of this.inviteToasts) {
      if (f.invites.some((i) => `${i.code} ${i.from}` === key)) continue;
      t.remove();
      this.inviteToasts.delete(key);
    }
    if (!this.open) return;
    for (const i of f.invites) {
      // (the room the player is in already needs no invite)
      if (this.session.room?.state.code === i.code) {
        f.dropInvite(i.code);
        return;
      }
      if (!this.inviteToasts.has(`${i.code} ${i.from}`)) this.inviteToast(i);
    }
    for (const r of f.data?.incoming ?? []) {
      if (this.toldRequests.has(r.id)) continue;
      this.toldRequests.add(r.id);
      if (this.page !== 'friends') this.notice(`${r.name} sent you a friend request.`, ['See it', () => this.go('friends')]);
    }
  }

  /** An invite's notice: the room in a line, Join and Dismiss (§7.3). The inviter is told it was shown. */
  private inviteToast(i: InviteIn): void {
    const key = `${i.code} ${i.from}`;
    const t = el('div', 'hub-toast invite');
    const row = el('div', 'toast-row');
    const dismiss = button('Dismiss', 'hub-small', () => {
      void this.session.request({ t: 'invite.seen', code: i.code, how: 'dismissed' });
      this.friends.dropInvite(i.code);
    });
    const join = button('Join', 'hub-go', () => {
      const room = this.session.room;
      // (in a room: leaving it is asked first)
      if (room && room.state.code !== i.code && join.textContent === 'Join') {
        text.textContent = `Leave room ${room.state.code} and join ${i.from}?`;
        join.textContent = 'Leave and join';
        dismiss.textContent = 'Stay';
        return;
      }
      void this.joinRoom(i.code);
    });
    const text = el('span', '', inviteLine(i, this.hooks.mapName));
    row.append(join, dismiss);
    t.append(text, row);
    this.toasts.append(t);
    this.inviteToasts.set(key, t);
    if (!i.shown) {
      i.shown = true;
      void this.session.request({ t: 'invite.seen', code: i.code, how: 'seen' });
    }
  }

  /** The signed-in player's open goals that a match may move (§8.4): today's first, then the week's, then the rest. */
  private ahead(): readonly GoalView[] {
    const g = this.goals;
    if (!g || !g.ahead) return [];
    const ids = new Set(g.ahead);
    return [...g.daily, ...g.weekly, ...g.quests, ...g.achievements].filter((q) => ids.has(q.id) && !q.done);
  }

  /** Someone is signed in, as far as the hub knows (a kept session not yet checked counts). */
  private get signedIn(): boolean {
    return this.me !== null || this.client.signedIn;
  }

  /** The hub is up. */
  get shown(): boolean {
    return this.open;
  }

  /** The page the hub is on (null: it is not up). */
  get onPage(): HubPage | null {
    return this.open ? this.page : null;
  }

  /** The hub comes up, on `page` (with a line for its Play page: why the last join failed). */
  show(page: HubPage = 'play', note = ''): void {
    // (shown again as it stands, the menus making their entrance: what it said stays said)
    this.note = this.open ? note || this.note : note;
    this.open = true;
    this.root.hidden = false;
    this.wasLink = this.session.link;
    this.wasRoom = this.session.room?.state.code ?? '';
    this.show_(page);
    this.social();
    this.blockFor(this.session.link === 'stopped' ? (this.session.stop ?? '') : '');
    if (this.session.link === 'on') this.askMe();
  }

  hide(): void {
    this.open = false;
    this.root.hidden = true;
    this.session.watchRooms(false);
    this.asked++;
    this.play.close();
    this.lobby.close();
    this.friendsPage.close();
    this.adminPage.close();
    this.closePanel();
    this.social();
  }

  /** A notice at the bottom right, for a few seconds; `act`: a button on it (its words, what it does). */
  notice(text: string, act?: readonly [string, () => void]): void {
    const t = el('div', 'hub-toast', text);
    if (act) {
      t.classList.add('invite');
      const row = el('div', 'toast-row');
      row.append(
        button(act[0], 'hub-small', () => {
          t.remove();
          act[1]();
        }),
      );
      t.append(row);
    }
    this.toasts.append(t);
    window.setTimeout(() => t.remove(), 9000);
  }

  /**
   * The server asks whether the player is still there (O13): the host, with everyone else ready and no Start; a player
   * of a full ranked room who is not ready. One button answers; the pane goes when what it asked about is no more.
   */
  away(ask: 'host' | 'ready'): void {
    this.asking = ask;
    const here = button('I am here', 'hub-go', () => {
      void this.session.request({ t: 'here' });
      this.awayOff();
    });
    this.askBox.replaceChildren(
      el('h3', '', 'Still there?'),
      el('p', '', ask === 'host' ? 'Everyone is ready. Start the match, or the host role passes on.' : 'The room is full and waits for you. Press Ready, or your seat goes to someone else.'),
      here,
    );
    this.askBox.hidden = false;
    if (this.open) here.focus({ preventScroll: true });
  }

  private awayOff(): void {
    this.asking = '';
    this.askBox.hidden = true;
  }

  /** A guest's held match now counts for the account that signed in (D65): said, and the goals asked for anew. */
  claimed(xp: number): void {
    this.notice(`${failText('claimed')}${xp > 0 ? ` +${xp} experience.` : ''}`);
    if (this.open) this.askGoals();
  }

  /**
   * A match of the account's ended: its experience, its player level and its goals moved on the server. What the card
   * and the Play page's strip show is asked for anew (now if the hub is up, else when it next comes up; what is shown
   * stays till the answer comes).
   */
  played(): void {
    this.stale = true;
    if (this.open && this.signedIn) this.askGoals();
  }
  private stale = false;

  /** Who is signed in is known anew (the account pane signed in or out, or asked the server). */
  told(me: Me | null): void {
    const was = this.me?.user.id ?? null;
    this.me = me;
    if (!me) this.goals = null;
    // (the friends are an account's: asked for anew, or forgotten)
    if (!me) this.friends.clear();
    else if (me.user.id !== was) void this.friends.load();
    if (!this.open) return;
    this.draw();
    this.account.signed(me !== null);
    if (me && me.user.id !== was) this.askGoals();
  }

  /** The connection, who the player is or the room changed. */
  private heard(): void {
    const link = this.session.link;
    const room = this.session.room?.state.code ?? '';
    const [wasLink, wasRoom] = [this.wasLink, this.wasRoom];
    this.wasLink = link;
    this.wasRoom = room;
    // (what the server asked about is no more: out of the room, the match started, the host role passed, Ready pressed)
    if (this.asking) {
      const r = this.session.room;
      const mine = r?.state.slots.find((q) => q.state === 'player' && q.member === r.me);
      if (!r || link !== 'on' || r.state.state !== 'lobby' || (this.asking === 'host' ? r.state.host !== r.me : !mine || mine.ready)) this.awayOff();
    }
    if (!this.open) return;
    if (link !== wasLink || room !== wasRoom) this.social();
    if (link !== wasLink) {
      // (how the friends stand was told to the connection that is gone: asked anew on the next)
      if (link === 'on' && this.client.signedIn) void this.friends.load();
      this.blockFor(link === 'stopped' ? (this.session.stop ?? '') : '');
      if (link === 'on') this.askMe();
      // (the page that says the server does not answer comes, and goes)
      if ((link === 'unreachable') !== (wasLink === 'unreachable')) return this.show_(this.page);
    }
    // (into a room: its page; out of it: the Play page)
    if (room !== wasRoom) return this.show_(room ? 'room' : this.page === 'room' ? 'play' : this.page);
    this.draw();
    if (this.page === 'play') this.play.refresh();
  }

  /** Who the signed-in player is, asked of the server over HTTP (the account's own pages need it), and their goals. */
  private askMe(): void {
    if (!this.client.signedIn) return;
    const asked = ++this.asked;
    void this.client.me().then((r) => {
      if (asked !== this.asked || !this.open) return;
      if (r.ok) {
        const fresh = this.me?.user.id !== r.value.user.id || this.goals === null || this.stale;
        this.me = r.value;
        if (this.friends.data === null) void this.friends.load();
        this.draw();
        if (fresh) this.askGoals();
        if (r.value.user.email && !r.value.user.confirmed && !this.toldUnconfirmed) {
          this.toldUnconfirmed = true;
          this.notice('Confirm your email: open the link we sent you. Till then your account is not in the rankings.');
        }
      } else if (!this.client.signedIn) this.signedOut();
    });
  }

  /** The session ended (it expired, or the account signed out elsewhere): said in a pane that blocks, never a silent fall. */
  signedOut(): void {
    this.me = null;
    this.goals = null;
    this.friends.clear();
    this.pane.forget();
    if (!this.open) return;
    this.draw();
    this.blockFor('session');
  }

  /** The signed-in player's goals, for the card (the player level, the look) and the Play page's strip. */
  private askGoals(): void {
    const asked = this.asked;
    void this.client.goals().then((r) => {
      if (asked !== this.asked || !this.open || !r.ok) return;
      this.stale = false;
      this.goals = r.value;
      this.draw();
      this.play.refreshToday();
    });
  }

  private setGuest(name: string): void {
    this.hooks.setGuest(name);
    this.draw();
  }

  /** To `page`, by the player's hand. */
  go(page: HubPage): void {
    this.note = '';
    this.show_(page);
  }

  private show_(page: HubPage, tab?: 'rewards'): void {
    // (a guest has no goals and no friends: the way to them is an account)
    if (NEEDS_ACCOUNT.includes(page) && !this.signedIn) page = 'account';
    if (page === 'room' && !this.session.room) page = 'play';
    if (page === 'admin' && !(this.signedIn && this.client.admin)) page = 'play';
    if (this.page === 'admin' && page !== 'admin') this.adminPage.close();
    if (this.page === 'play' && page !== 'play') this.play.close();
    if (this.page === 'room' && page !== 'room') this.lobby.close();
    if (this.page === 'friends' && page !== 'friends') this.friendsPage.close();
    this.closePanel();
    this.page = page;
    this.draw();
    if (this.session.link === 'unreachable') {
      this.play.close();
      this.lobby.close();
      this.friendsPage.close();
      this.adminPage.close();
      const box = el('div', 'hub-part hub-offline');
      box.append(el('h3', '', failText('offline')));
      if (this.hooks.dev) box.append(el('p', 'settings-note', 'Start it with: npm run server'));
      const row = el('div', 'account-row');
      row.append(
        button('Retry', 'hub-go', () => this.session.retry()),
        button('Back to Home', 'hub-small', () => this.hooks.onBack()),
      );
      box.append(row);
      this.slot.replaceChildren(box);
      return;
    }
    if (page === 'room') {
      this.slot.replaceChildren(this.lobby.root);
      this.lobby.open();
    } else if (page === 'play') {
      this.slot.replaceChildren(this.play.root);
      this.play.open(this.note);
    } else if (page === 'goals') {
      this.slot.replaceChildren(this.goalsPage.root);
      this.goalsPage.open(tab);
    } else if (page === 'rankings') {
      this.slot.replaceChildren(this.rankings.root);
      this.rankings.open();
    } else if (page === 'friends') {
      this.slot.replaceChildren(this.friendsPage.root);
      this.friendsPage.open();
    } else if (page === 'admin') {
      this.slot.replaceChildren(this.adminPage.root);
      this.adminPage.open();
    } else {
      this.slot.replaceChildren(this.account.root);
      this.account.open(this.signedIn);
      this.account.prefs(this.signedIn ? (this.friends.data?.prefs ?? null) : null);
    }
  }

  /** The bar that says the server restarts, with the minutes left as they pass. */
  private drawDrain(): void {
    const at = this.session.draining;
    const on = at !== null && this.session.link === 'on';
    this.drainBar.hidden = !on;
    const text = on ? drainLine(at - Date.now()) : '';
    if (this.drainBar.textContent !== text) this.drainBar.textContent = text;
  }

  /** Whether who is signed in is an admin changed (the server said): the Admin entry comes or goes, and its page with it. */
  adminChanged(): void {
    if (!this.open) return;
    if (this.page === 'admin' && !this.client.admin) this.show_('play');
    else this.draw();
  }

  /** An admin gave the account another name: said, and who is signed in is asked anew. */
  renamed(text: string): void {
    this.notice(text);
    this.askMe();
  }

  /** The top bar, the bars under it and the side menu, as things stand. */
  private draw(): void {
    const guest = !this.signedIn;
    const link = this.session.link;
    // (the list of rooms and the counts come while the Play page is up, or a Quick Match room's lobby: §6.3, D55)
    this.session.watchRooms(this.open && (this.page === 'play' || (this.page === 'room' && (this.session.room?.state.auto ?? false))));
    const cls = link === 'on' ? 'on' : link === 'unreachable' || link === 'stopped' ? 'off' : 'connecting';
    this.light.className = `hub-light ${cls}`;
    this.light.textContent = link === 'on' ? 'Online' : link === 'unreachable' || link === 'stopped' ? 'Offline' : link === 'lost' ? 'Reconnecting…' : link === 'off' ? 'Not connected' : 'Connecting…';
    this.light.title = link === 'on' ? 'connected to the game server' : link === 'unreachable' ? 'the game server does not answer' : link === 'stopped' ? failText(this.session.stop ?? 'offline') : 'reaching the game server';
    this.lostBar.hidden = link !== 'lost';
    this.lostBar.textContent = failText('lost');
    this.drawDrain();
    // ---- the room, on every page but its own
    const room = this.session.room;
    this.roomBar.hidden = !room || this.page === 'room' || link === 'unreachable';
    if (room && !this.roomBar.hidden) {
      const s = room.state;
      const mine = s.slots.find((q) => q.state === 'player' && q.member === room.me);
      this.roomBar.replaceChildren(el('span', '', roomLine(s)));
      // (the player's own Ready: browsing never takes it back)
      if (mine && s.state === 'lobby' && (s.host !== room.me || s.auto)) {
        const ready = button(mine.ready ? 'Ready ✓' : 'Ready', `hub-small${mine.ready ? ' on' : ''}`, () => void this.session.request({ t: 'lobby.ready', on: !mine.ready }));
        ready.setAttribute('aria-pressed', String(mine.ready));
        this.roomBar.append(ready);
      }
      this.roomBar.append(button('Return', 'hub-small', () => this.go('room')));
    }
    // ---- the player's card
    this.card.replaceChildren();
    if (guest) {
      this.card.append(el('b', '', this.hooks.guestName() || 'Guest'), el('em', '', 'guest'), el('small', '', 'Create an account to earn experience, goals and a place in the rankings'));
      this.card.title = 'Account';
    } else {
      const name = el('b');
      const who = this.me?.user.name ?? this.session.you?.name ?? '…';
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
    const pages: (readonly [HubPage, string, string])[] = [...(room ? [['room', `Room ${room.state.code}`, 'the lobby: seats, teams, Ready'] as const] : []), ...PAGES, ...(!guest && this.client.admin ? [ADMIN_PAGE] : [])];
    this.menu.replaceChildren(
      ...pages.map(([id, name, about]) => {
        const locked = guest && NEEDS_ACCOUNT.includes(id);
        const b = button('', `hub-item${this.page === id ? ' on' : ''}${locked ? ' locked' : ''}`, () => this.go(id));
        b.append(el('b', '', name), el('span', '', locked ? 'with an account' : !guest && id === 'account' ? 'your name, your email, your bugs’ names' : guest && id === 'account' ? 'sign in, or create an account' : about));
        if (this.page === id) b.setAttribute('aria-current', 'page');
        return b;
      }),
    );
  }

  /** The pane that blocks, for what stopped the connection (`code`; '': it goes away). */
  private blockFor(code: string): void {
    if (code === this.blocked) return;
    this.blocked = code;
    if (code === '') return void (this.block.hidden = true);
    const box = el('div', 'hub-block-box');
    const row = el('div', 'hub-block-row');
    const home = button('Home', 'hub-small', () => this.hooks.onBack());
    let first: HTMLElement = home;
    let more = '';
    if (code === 'session') {
      // (the session the client kept holds no more: asked over HTTP, the client forgets it)
      void this.client.me().then(() => {
        if (this.client.signedIn) return;
        this.me = null;
        this.goals = null;
        this.friends.clear();
        this.pane.forget();
        if (this.open) this.draw();
      });
      return this.ended();
    }
    if (code === 'name-taken' || code === 'name-refused') return this.guestForm(box, failText(code), 'Pick another name to play as a guest.');
    if (code === 'protocol' || code === 'build') {
      first = button('Reload', 'hub-go', () => this.hooks.onReload());
      row.append(first, home);
      more = 'Local play goes on as it is: Home, then Play Local.';
    } else if (code === 'replaced') {
      first = button('Play here instead', 'hub-go', () => this.session.retry());
      row.append(first, home);
    } else if (code === 'banned') {
      // (till when, and why, in the server's words; local play goes on)
      more = [this.session.stopNote ? `${this.session.stopNote}.` : '', 'Local play goes on as it is: Home, then Play Local.'].filter(Boolean).join(' ');
      row.append(home);
    } else {
      first = button('Retry', 'hub-go', () => this.session.retry());
      row.append(first, home);
    }
    box.append(el('h3', '', failText(code)));
    if (more) box.append(el('p', 'settings-note', more));
    box.append(row);
    this.block.replaceChildren(box);
    this.block.hidden = false;
    first.focus({ preventScroll: true });
  }

  /** A guest's name, asked for in the blocking pane: kept, and the connection goes on with it. */
  private guestForm(box: HTMLElement, title: string, line: string): void {
    const why = el('p', 'account-why');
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
      this.blockFor('');
      this.setGuest(input.value.trim());
    });
    box.replaceChildren(el('h3', '', title), el('p', 'settings-note', line), form);
    this.block.replaceChildren(box);
    this.block.hidden = false;
    input.focus({ preventScroll: true });
  }

  private ended(): void {
    const box = el('div', 'hub-block-box');
    // (in a ranked room, a guest has no place: going on as one leaves it, and that is said first)
    const ranked = this.session.room?.state.ranked ?? false;
    const close = (): void => {
      this.blockFor('');
      this.draw();
    };
    const again = button('Sign in again', 'hub-go', () => {
      close();
      this.go('account');
    });
    const guest = button('Continue as a guest (no experience, no goals, no rankings)', 'hub-small', () => {
      // (a guest's name is the kept one, or asked for once: never the account's)
      if (ranked) this.hooks.onLeave();
      if (this.hooks.guestName()) {
        close();
        // (the connection goes on as that guest)
        this.setGuest(this.hooks.guestName());
        return void this.go(this.page);
      }
      this.guestForm(box, failText('session'), GUEST_LINE);
    });
    const row = el('div', 'hub-block-row');
    row.append(again, guest);
    box.append(el('h3', '', failText('session')), el('p', 'settings-note', `Your session ended: it expired, or the account signed out somewhere else.${ranked ? ' A ranked room needs your account: as a guest, you leave it.' : ''}`), row);
    this.block.replaceChildren(box);
    this.block.hidden = false;
    again.focus({ preventScroll: true });
  }
}
