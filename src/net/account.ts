import type { AdminHistory, AdminAccounts, AdminPlayer, AdminPlayers, AdminReports, AdminSetting, AdminStats } from './admin';
import { emailWhy, nameWhy, passwordWhy } from './accounts';
import type { RoomRow } from './protocol2';
import type { FriendsData, InvitesFrom, ReportReason } from './social';

/** Who is signed in, as the server says. */
export interface Me {
  readonly user: { readonly id: number; readonly name: string; readonly discord: boolean; readonly email: string | null; readonly confirmed: boolean; readonly admin?: boolean };
  readonly profile: { readonly teams: Readonly<Record<string, readonly string[]>> };
  /** The account may not play online: till when (ms; null: for good), and why. */
  readonly ban?: { readonly until: number | null; readonly reason: string };
}

/** What a player shows by their name: a title, a name colour (CSS), badges (a sign and a name each). */
export interface LookView {
  readonly title: string | null;
  readonly colour: string | null;
  readonly badges: readonly { readonly id: string; readonly look: string; readonly text: string }[];
}

/** A reward: a boon (for some games), a title, a badge, a name colour. */
export interface RewardView {
  readonly kind: 'boon' | 'title' | 'badge' | 'colour';
  readonly id: string;
  readonly text: string;
  readonly look?: string;
  readonly games?: number;
}

/** A goal and how far it is. */
export interface GoalView {
  readonly id: string;
  readonly kind: 'daily' | 'weekly' | 'quest' | 'achievement';
  readonly text: string;
  readonly value: number;
  readonly need: number;
  readonly done: boolean;
  readonly reward: RewardView | null;
  readonly slot?: number;
}

/** A player's goals page: goals, swaps left, when the day and the week end; what they own and show, their boons, their level. */
export interface GoalsPage {
  readonly daily: readonly GoalView[];
  readonly weekly: readonly GoalView[];
  readonly quests: readonly GoalView[];
  readonly achievements: readonly GoalView[];
  readonly rerolls: number;
  readonly dayEnds: number;
  readonly weekEnds: number;
  /** The ids of the open goals a match may move while it is played (§8.4). */
  readonly ahead?: readonly string[];
  /** Experience against the computer alone today, and the day's cap (O7). */
  readonly computer?: { readonly today: number; readonly cap: number };
  /** Whether the account has played an online match. */
  readonly played?: boolean;
  readonly owned: readonly (RewardView & { got: number })[];
  readonly boons: readonly (RewardView & { games: number })[];
  readonly level: { readonly level: number; readonly into: number; readonly next: number };
  readonly look: { readonly title?: string; readonly colour?: string; readonly badges?: readonly string[] };
  readonly shown: LookView;
}

/** A page of the rankings, as the server gives it. */
export interface Rankings {
  readonly scope: string;
  readonly minGames: number;
  readonly rows: readonly { readonly rank: number; readonly name: string; readonly rating: number; readonly games: number; readonly wins: number; readonly look?: LookView }[];
  readonly you: { readonly name: string; readonly rank: number | null; readonly rating: number; readonly games: number; readonly wins: number } | null;
}

/** A match as anyone may see it. */
export interface MatchPage {
  readonly id: number;
  readonly ranked: boolean;
  readonly ended: number;
  readonly minutes: number;
  readonly scenario: string;
  readonly players: readonly { readonly name: string; readonly species: string; readonly place: number; readonly left: boolean; readonly stats: Readonly<Record<string, number>>; readonly ratings: Readonly<Record<string, { before: number; after: number }>> }[];
}

/** A player's public page. */
export interface PlayerPage {
  readonly name: string;
  readonly since: number;
  readonly minGames: number;
  readonly ratings: Readonly<Record<string, { rating: number; games: number; wins: number; rank: number | null }>>;
  readonly growth: Readonly<Record<string, number>>;
  readonly level?: number;
  readonly look?: LookView;
  readonly matches: readonly MatchPage[];
}

/** What a call to the accounts came to: what it gave, or why not. */
export type Answer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: string };

/** Why a call came to nothing when the server did not answer at all. */
export const OUT_OF_REACH = 'the room server is out of reach';

/** The room server's address for plain HTTP, from its WebSocket one. */
export const httpOf = (ws: string): string => ws.replace(/^ws(s?):\/\//, 'http$1://');

/**
 * The game's side of accounts: signing in and up, out, who it is, its profile; the session's token kept by whoever
 * makes it (`keep`). Nothing of the page: the settings page shows it.
 */
export class AccountClient {
  constructor(
    private readonly base: string,
    private token: string | null,
    private readonly keep: (token: string | null) => void,
  ) {}

  /** Whether who is signed in is an admin (as the server last said); told when it changes. */
  admin = false;
  onAdmin: (() => void) | null = null;

  get signedIn(): boolean {
    return this.token !== null;
  }

  /** Whether the server answers (asked now). */
  async reach(): Promise<boolean> {
    const r = await this.call('GET', '/api/info');
    return r.ok || r.why !== OUT_OF_REACH;
  }

  /** Whether the server signs in with Discord (asked once). */
  private discordKnown: Promise<boolean> | null = null;
  hasDiscord(): Promise<boolean> {
    this.discordKnown ??= this.call<{ discord: boolean }>('GET', '/api/info').then((r) => r.ok && r.value.discord === true);
    return this.discordKnown;
  }

  /** The address that signs in with Discord, and comes back to `back` with a session. */
  discordUrl(back: string): string {
    return `${this.base}/api/auth/discord?back=${encodeURIComponent(back)}`;
  }

  /**
   * A new account; a link to confirm its email goes to it, and comes back to `back`. The server's answer is the same
   * whether or not the email already had an account (it says so only to the email itself), and holds no session: the
   * game signs in next. Null: not signed in (the email had an account, so none was made): the email says what to do.
   */
  async signUp(name: string, email: string, password: string, back: string): Promise<Answer<Me | null>> {
    const why = nameWhy(name) ?? emailWhy(email.trim()) ?? passwordWhy(password);
    if (why) return { ok: false, why };
    const r = await this.call<{ ok: true }>('POST', '/api/signup', { name, email: email.trim(), password, back });
    if (!r.ok) return r;
    const me = await this.signIn(name, password);
    return me.ok ? me : { ok: true, value: null };
  }

  signIn(name: string, password: string): Promise<Answer<Me>> {
    return this.signWith('/api/login', { name, password });
  }

  /** The link's token (from `#confirm=`): the email confirmed. */
  confirm(token: string): Promise<Answer<{ ok: true }>> {
    return this.call('POST', '/api/confirm', { token });
  }

  confirmAgain(back: string): Promise<Answer<{ ok: true }>> {
    return this.call('POST', '/api/confirm/again', { back });
  }

  /** A link to set a new password, sent to `email` if it has an account (the answer is the same if not). */
  forgot(email: string, back: string): Promise<Answer<{ ok: true }>> {
    const why = emailWhy(email.trim());
    if (why) return Promise.resolve({ ok: false, why });
    return this.call('POST', '/api/forgot', { email: email.trim(), back });
  }

  /** The link's token (from `#reset=`) and a new password: signed in with it. */
  async reset(token: string, password: string): Promise<Answer<Me>> {
    const why = passwordWhy(password);
    if (why) return { ok: false, why };
    const r = await this.call<{ token: string }>('POST', '/api/reset', { token, password });
    if (!r.ok) return r;
    this.set(r.value.token);
    return this.me();
  }

  async signOut(): Promise<void> {
    if (this.token) await this.call('POST', '/api/logout').catch(() => null);
    this.set(null);
  }

  /** "Sign out everywhere": every session of the account ends, this one too. */
  async signOutAll(): Promise<void> {
    if (this.token) await this.call('POST', '/api/logout/all').catch(() => null);
    this.set(null);
  }

  /** What the server keeps about the account (§11.7), as it gives it. */
  exportData(): Promise<Answer<Record<string, unknown>>> {
    return this.call('GET', '/api/me/export');
  }

  /**
   * Delete the account, at once (§11.7): asked with its password again (`password`), or, for one made by Discord,
   * which has none, with its own name typed (`name`). Done: nobody is signed in here.
   */
  async deleteAccount(proof: { password: string } | { name: string }): Promise<Answer<{ ok: true }>> {
    const r = await this.call<{ ok: true }>('POST', '/api/me/delete', proof);
    if (r.ok) this.set(null);
    return r;
  }

  /** Who is signed in, and their profile (a session that no longer holds is dropped). */
  async me(): Promise<Answer<Me>> {
    if (!this.token) return { ok: false, why: 'not signed in' };
    const r = await this.call<Me>('GET', '/api/me');
    if (!r.ok && r.why === 'not signed in') this.set(null);
    if (r.ok && this.admin !== (r.value.user.admin === true)) {
      this.admin = r.value.user.admin === true;
      this.onAdmin?.();
    }
    return r;
  }

  saveTeams(teams: Readonly<Record<string, readonly string[]>>): Promise<Answer<{ profile: Me['profile'] }>> {
    return this.call('PUT', '/api/profile', { teams });
  }

  /** A page of the rankings of a scope ('all', or a species), and where this player stands, if signed in. */
  rankings(scope: string): Promise<Answer<Rankings>> {
    return this.call('GET', `/api/rankings?scope=${encodeURIComponent(scope)}`);
  }

  /** The public rooms that wait for players in their lobby. */
  rooms(): Promise<Answer<{ rows: RoomRow[] }>> {
    return this.call('GET', '/api/rooms');
  }

  /** The signed-in player's goals, what they own, their boons and level. */
  goals(): Promise<Answer<GoalsPage>> {
    return this.call('GET', '/api/goals');
  }

  /** Swap a daily goal for another (once a day). */
  reroll(slot: number): Promise<Answer<GoalsPage>> {
    return this.call('POST', '/api/goals/reroll', { slot });
  }

  /** Choose what to show by one's name (ids of what one owns). */
  saveLook(look: { title?: string; colour?: string; badges: readonly string[] }): Promise<Answer<GoalsPage>> {
    return this.call('PUT', '/api/look', look);
  }

  /** A player's public page. */
  player(name: string): Promise<Answer<PlayerPage>> {
    return this.call('GET', `/api/players/${encodeURIComponent(name)}`);
  }

  // ---- friends, blocks, reports (docs/ONLINE_PLAN.md, §7): the signed-in account's own

  /** The account's friends and how each stands, the requests in and out, whom it blocks, what it chose. */
  friends(): Promise<Answer<FriendsData>> {
    return this.call('GET', '/api/friends');
  }

  /** A friend request, to an account's name or to an email (then the answer is one sentence, whatever the email is). */
  friendRequest(to: string): Promise<Answer<{ id?: number; friend?: boolean; message: string }>> {
    return this.call('POST', '/api/friends/request', { to });
  }

  friendAnswer(id: number, how: 'accept' | 'decline' | 'block'): Promise<Answer<{ ok: true }>> {
    return this.call('POST', '/api/friends/answer', { id, how });
  }

  // ---- an admin's (the server refuses anyone else: 403)

  adminSettings(): Promise<Answer<{ settings: AdminSetting[] }>> {
    return this.call('GET', '/api/admin/config');
  }

  /** A setting of the server's changed (null: as shipped). */
  adminSet(id: string, value: number | null): Promise<Answer<{ settings: AdminSetting[] }>> {
    return this.call('PUT', '/api/admin/config', { id, value });
  }

  adminReports(): Promise<Answer<AdminReports>> {
    return this.call('GET', '/api/admin/reports');
  }

  adminHandled(id: number, handled: boolean): Promise<Answer<{ ok: true }>> {
    return this.call('POST', '/api/admin/reports', { id, handled });
  }

  /** A ban (`days` null: for good). */
  adminBan(name: string, reason: string, days: number | null): Promise<Answer<{ ok: true; until: number | null }>> {
    return this.call('POST', '/api/admin/ban', { name, reason, days });
  }

  adminLift(name: string): Promise<Answer<{ ok: true }>> {
    return this.call('POST', '/api/admin/ban', { name, off: true });
  }

  /** Another name ('': a spare one, "Player 48213"). */
  adminRename(name: string, to: string): Promise<Answer<{ ok: true; name: string }>> {
    return this.call('POST', '/api/admin/rename', to === '' ? { name } : { name, to });
  }

  /** The server restarts in so many minutes (null: not after all). */
  adminDrain(minutes: number | null): Promise<Answer<{ draining: number | null }>> {
    return this.call('POST', '/api/admin/drain', { minutes });
  }

  adminStats(reset = false): Promise<Answer<AdminStats>> {
    return this.call('GET', `/api/admin/stats${reset ? '?reset=1' : ''}`);
  }

  /** The players whose name or email holds `find` (in a body: no address in a log holds an email). */
  adminPlayers(find: string): Promise<Answer<AdminPlayers>> {
    return this.call('POST', '/api/admin/player', { find });
  }

  /** A player's card, by its whole name. */
  adminPlayer(name: string): Promise<Answer<AdminPlayer>> {
    return this.call('POST', '/api/admin/player', { name });
  }

  /** The accounts in numbers. */
  adminAccounts(): Promise<Answer<AdminAccounts>> {
    return this.call('GET', '/api/admin/accounts');
  }

  /** A player's password reset: signed out everywhere, a new one set by their own email. */
  adminResetPassword(name: string): Promise<Answer<{ ok: true }>> {
    return this.call('POST', '/api/admin/reset', { name });
  }

  adminHistory(offset = 0): Promise<Answer<AdminHistory>> {
    return this.call('GET', `/api/admin/history?offset=${offset}`);
  }

  adminUndo(id: number): Promise<Answer<{ ok: true }>> {
    return this.call('POST', '/api/admin/undo', { id });
  }

  /** A request this account sent is taken back. */
  friendCancel(id: number): Promise<Answer<{ ok: true }>> {
    return this.call('POST', '/api/friends/cancel', { id });
  }

  /** A friend is removed (the other is not told). */
  friendRemove(name: string): Promise<Answer<{ ok: true }>> {
    return this.call('POST', '/api/friends/remove', { name });
  }

  /** Block an account by its name, or take the block back. */
  block(name: string, on: boolean): Promise<Answer<{ blocked: string[] }>> {
    return this.call('POST', on ? '/api/blocks/add' : '/api/blocks/remove', { name });
  }

  /** The names this client blocked before accounts kept theirs: those that are accounts are blocked by the account. */
  importBlocks(names: readonly string[]): Promise<Answer<{ blocked: string[] }>> {
    return this.call('POST', '/api/blocks/import', { names });
  }

  report(name: string, reason: ReportReason, room: string, match: number | null): Promise<Answer<{ ok: true }>> {
    return this.call('POST', '/api/reports', { name, reason, room, ...(match === null ? {} : { match }) });
  }

  /** What the account chose: to appear offline, who may invite it. */
  savePrefs(prefs: { offline?: boolean; invites?: InvitesFrom }): Promise<Answer<{ prefs: FriendsData['prefs'] }>> {
    return this.call('PUT', '/api/prefs', prefs);
  }

  private async signWith(path: string, body: Record<string, string>): Promise<Answer<Me>> {
    const r = await this.call<{ token: string }>('POST', path, body);
    if (!r.ok) return r;
    this.set(r.value.token);
    return this.me();
  }

  private set(token: string | null): void {
    this.token = token;
    this.keep(token);
    if (token === null && this.admin) {
      this.admin = false;
      this.onAdmin?.();
    }
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<Answer<T>> {
    try {
      const r = await fetch(`${this.base}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const v = (await r.json().catch(() => ({}))) as T & { error?: string };
      return r.ok ? { ok: true, value: v } : { ok: false, why: v.error ?? `the server said ${r.status}` };
    } catch {
      return { ok: false, why: OUT_OF_REACH };
    }
  }
}
