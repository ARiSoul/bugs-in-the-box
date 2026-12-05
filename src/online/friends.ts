import type { Answer } from '../net/account';
import type { RoomRow, ToClient2, ToClient2Of } from '../net/protocol2';
import { NO_SUCH_NAME, REPORT_REASONS, SOCIAL, type FriendsData, type FriendView, type InviteState, type InvitesFrom, type Presence, type ReportReason } from '../net/social';
import type { Kept, Social } from './finding';

/**
 * Friends on the game's side (docs/ONLINE_PLAN.md, §7): what the server last said of the signed-in account's friends,
 * requests and blocks; how each friend stands as the connection tells it; the invites that came in and how those sent
 * stand; the players met in the last online matches (kept on this device, §7.6); the emails typed into requests (the
 * server does not keep them, so this device does, to show them in the list of what was sent). And the words of all
 * that. It asks the server through the accounts' calls and decides nothing. Pure: no DOM.
 */

/** The accounts' calls the friends need (`AccountClient` has them). */
export interface FriendsRemote {
  readonly signedIn: boolean;
  friends(): Promise<Answer<FriendsData>>;
  friendRequest(to: string): Promise<Answer<{ id?: number; friend?: boolean; message: string }>>;
  friendAnswer(id: number, how: 'accept' | 'decline' | 'block'): Promise<Answer<unknown>>;
  friendCancel(id: number): Promise<Answer<unknown>>;
  friendRemove(name: string): Promise<Answer<unknown>>;
  block(name: string, on: boolean): Promise<Answer<{ blocked: string[] }>>;
  importBlocks(names: readonly string[]): Promise<Answer<{ blocked: string[] }>>;
  report(name: string, reason: ReportReason, room: string, match: number | null): Promise<Answer<unknown>>;
  savePrefs(prefs: { offline?: boolean; invites?: InvitesFrom }): Promise<Answer<{ prefs: FriendsData['prefs'] }>>;
}

/** An invite that came in: who invites, into which room, till when (the server's clock). */
export interface InviteIn {
  readonly from: string;
  readonly code: string;
  readonly room: RoomRow;
  readonly until: number;
  /** Its notice was shown (the inviter was told so). */
  shown: boolean;
}

/** How a friend stands, in the page's words (§7.2). `map`: a scenario's name by its id. */
export function presenceLine(p: Presence, map: (id: string) => string): string {
  switch (p.status) {
    case 'online':
      return 'In the menus';
    case 'lobby':
      return `In a lobby · ${map(p.scenario)} · ${p.players[0]}/${p.players[1]}`;
    case 'match':
      return `In a match · ${p.ranked ? 'Ranked' : 'Casual'} · ${map(p.scenario)}`;
    default:
      return p.days === null ? 'Offline' : p.days === 0 ? 'Last online today' : `Last online ${p.days} day${p.days === 1 ? '' : 's'} ago`;
  }
}

/** The code of the room a friend may be joined in from its row ('': none: §7.2). */
export const joinCode = (p: Presence): string => (p.status === 'lobby' ? (p.code ?? '') : '');

/** An invite's state on the friend's row (§7.3). */
export function inviteWord(state: InviteState): string {
  return state === 'sent' ? 'invite sent' : state === 'seen' ? 'invite seen' : state === 'joined' ? 'joined' : 'invite expired';
}

/** An invite's summary, for its notice: who invites, and the room in a line. */
export function inviteLine(i: Pick<InviteIn, 'from' | 'room'>, map: (id: string) => string): string {
  const r = i.room;
  return `${i.from} invites you: ${map(r.scenario)} · ${r.ranked ? 'Ranked' : 'Casual'} · ${r.players[0]}/${r.players[1]} players · ${r.bugs} bug${r.bugs === 1 ? '' : 's'} a team`;
}

/** The Friends button's words: how many friends are online. */
export const friendsLabel = (online: number): string => (online > 0 ? `Friends · ${online}` : 'Friends');

export const EMPTY_LINE = 'No friends yet. Add one by their account name or email, or add the players you meet from the results screen.';
export const BY_EMAIL_LINE = 'found you by your email address: accepting tells them this account is yours';
export { REPORT_REASONS };

const RECENT = 'recentPlayers';
const EMAILS = 'requestEmails';

export class Friends {
  /** What the server last said (null: not asked yet, or signed out). */
  data: FriendsData | null = null;
  /** The invites that came in and still stand. */
  invites: InviteIn[] = [];
  /** How the invites sent stand, by the friendship's id. */
  private readonly sent = new Map<number, InviteState>();
  private readonly watchers: (() => void)[] = [];
  private asked = 0;
  private imported = false;

  constructor(
    private readonly remote: FriendsRemote,
    private readonly kept: Kept,
    private readonly social: Social,
  ) {}

  /** Told whenever anything here changed. */
  watch(l: () => void): () => void {
    this.watchers.push(l);
    return () => void this.watchers.splice(this.watchers.indexOf(l) >>> 0, 1);
  }

  private changed(): void {
    for (const l of [...this.watchers]) l();
  }

  // ---- what the server says ----

  /** The account's friends page is asked for (signed out: all of it is forgotten). The blocks an older client kept go to the account once. */
  async load(): Promise<void> {
    if (!this.remote.signedIn) return this.clear();
    const asked = ++this.asked;
    let r = await this.remote.friends();
    if (asked !== this.asked) return;
    if (!r.ok) {
      if (!this.remote.signedIn) this.clear();
      return;
    }
    if (!this.imported && this.social.kept.length > 0) {
      const done = await this.remote.importBlocks(this.social.kept);
      if (asked !== this.asked) return;
      if (done.ok) {
        this.imported = true;
        this.social.forget();
        r = { ok: true, value: { ...r.value, blocked: done.value.blocked } };
      }
    }
    this.take(r.value);
  }

  private take(data: FriendsData): void {
    // (how a friend stands may have been told since by the connection: the page asked for is not older than that, so it wins)
    this.data = data;
    this.social.setAccount(data.blocked);
    for (const id of [...this.sent.keys()]) if (!data.friends.some((f) => f.id === id)) this.sent.delete(id);
    this.changed();
  }

  /** Signed out: nothing of the account stays. */
  clear(): void {
    this.asked++;
    if (this.data === null && this.invites.length === 0) return;
    this.data = null;
    this.invites = [];
    this.sent.clear();
    this.social.setAccount([]);
    this.changed();
  }

  /** A message of the connection: a friend's presence, a nudge to ask again, an invite, how a sent one stands. True: it was one of these. */
  hear(m: ToClient2): boolean {
    if (m.t === 'presence') {
      if (!this.data) return true;
      this.data = { ...this.data, friends: this.data.friends.map((f) => (f.id === m.friend ? { ...f, presence: m.p } : f)) };
    } else if (m.t === 'social') {
      void this.load();
      return true;
    } else if (m.t === 'invite') this.invited(m);
    else if (m.t === 'invite.state') this.sent.set(m.friend, m.state);
    else return false;
    this.changed();
    return true;
  }

  private invited(m: ToClient2Of<'invite'>): void {
    this.invites = [...this.invites.filter((i) => !(i.code === m.code && i.from === m.from.name)), { from: m.from.name, code: m.code, room: m.room, until: m.until, shown: false }];
  }

  /** The invites whose time is over go (`now`: the server's clock). True: some went. */
  sweep(now: number): boolean {
    const had = this.invites.length;
    this.invites = this.invites.filter((i) => now < i.until);
    if (this.invites.length !== had) this.changed();
    return this.invites.length !== had;
  }

  /** An invite is answered here (joined or dismissed), or its room is where the player is: it stands no more. */
  dropInvite(code: string): void {
    const had = this.invites.length;
    this.invites = this.invites.filter((i) => i.code !== code);
    if (this.invites.length !== had) this.changed();
  }

  // ---- what the pages read ----

  private byName(a: FriendView, b: FriendView): number {
    return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1;
  }

  /** The friends who are online (in the menus, a lobby or a match), by name. */
  get online(): FriendView[] {
    return (this.data?.friends ?? []).filter((f) => f.presence.status !== 'offline').sort(this.byName);
  }

  get offline(): FriendView[] {
    return (this.data?.friends ?? []).filter((f) => f.presence.status === 'offline').sort(this.byName);
  }

  friend(name: string): FriendView | undefined {
    const n = name.toLowerCase();
    return this.data?.friends.find((f) => f.name.toLowerCase() === n);
  }

  /** Whether a request to that name waits already. */
  asked_(name: string): boolean {
    const n = name.toLowerCase();
    return this.data?.outgoing.some((r) => r.name?.toLowerCase() === n) ?? false;
  }

  /** What waits for the player: requests that came in, invites that stand (the dot on the Friends button, the badge over a match). */
  get pending(): number {
    return (this.data?.incoming.length ?? 0) + this.invites.length;
  }

  /** How an invite sent to a friend stands (undefined: none sent). */
  inviteOf(friend: number): InviteState | undefined {
    return this.sent.get(friend);
  }

  /**
   * A friend who took an invite is not in the room (it left, or was put out): the invite it took is over, and it may
   * be asked again. (`joined` is the last thing the server says of an invite: nothing clears it otherwise.)
   */
  notHere(friend: number): void {
    if (this.sent.get(friend) === 'joined') this.sent.delete(friend);
  }

  /** The requests sent, as the page lists them: a name, or the email typed on this device, never whose it is. */
  get outgoing(): { id: number; to: string; byEmail: boolean }[] {
    const emails = this.emails();
    return (this.data?.outgoing ?? []).map((r) => ({ id: r.id, to: r.name ?? emails[String(r.id)] ?? 'an email address', byEmail: r.byEmail }));
  }

  private emails(): Record<string, string> {
    const v = this.kept.get<unknown>(EMAILS);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string>) : {};
  }

  // ---- recent players (§7.6) ----

  /** An online match started with these accounts in it (not this player, not guests): kept, the last so many matches. */
  met(names: readonly string[]): void {
    if (names.length === 0) return;
    this.kept.set(RECENT, [[...names], ...this.matches()].slice(0, SOCIAL.recentMatches));
    this.changed();
  }

  private matches(): string[][] {
    const v = this.kept.get<unknown>(RECENT);
    return Array.isArray(v) ? v.filter((m): m is string[] => Array.isArray(m) && m.every((n) => typeof n === 'string')) : [];
  }

  /** The accounts met in the last matches, the latest first, each once; not the friends, not the blocked. */
  get recent(): string[] {
    const out: string[] = [];
    for (const m of this.matches()) for (const n of m) if (!out.some((o) => o.toLowerCase() === n.toLowerCase()) && !this.friend(n) && !this.social.blocked(n)) out.push(n);
    return out;
  }

  // ---- what the player does ----

  /** A request to a name or an email; the line to say of it (the server's own sentence, or why not). */
  async add(to: string): Promise<{ ok: boolean; text: string }> {
    const typed = to.trim();
    if (typed === '') return { ok: false, text: 'An account name, or an email.' };
    const r = await this.remote.friendRequest(typed);
    if (!r.ok) return { ok: false, text: r.why };
    if (typed.includes('@') && r.value.id !== undefined) {
      // (only requests that still wait keep their email here)
      const emails = this.emails();
      const live = new Set((this.data?.outgoing ?? []).map((q) => String(q.id)));
      const next: Record<string, string> = { [String(r.value.id)]: typed };
      for (const [id, email] of Object.entries(emails)) if (live.has(id) && id !== String(r.value.id)) next[id] = email;
      this.kept.set(EMAILS, next);
    }
    await this.load();
    return { ok: true, text: r.value.message };
  }

  /** A request that came in is answered; '': done, else why not. */
  async answer(id: number, how: 'accept' | 'decline' | 'block'): Promise<string> {
    const r = await this.remote.friendAnswer(id, how);
    await this.load();
    return r.ok ? '' : r.why;
  }

  /** A request this account sent is taken back; the line to say of it. */
  async cancel(id: number): Promise<string> {
    const r = await this.remote.friendCancel(id);
    await this.load();
    return r.ok ? 'Request cancelled.' : r.why;
  }

  /** A friend is removed (they are not told); the line to say of it. Nothing of an invite sent to them stays. */
  async remove(name: string): Promise<string> {
    const was = this.friend(name);
    const r = await this.remote.friendRemove(name);
    if (r.ok && was) this.sent.delete(was.id);
    await this.load();
    return r.ok ? `${name} is not your friend any more.` : r.why;
  }

  /**
   * Block a player by name, or take the block back; the line to say of it. An account's block of an account is the
   * server's; a guest's block, and a block of a guest (no account has that name), are this client's, for this visit.
   */
  async block(name: string, on: boolean): Promise<string> {
    const said = on ? `${name} is blocked: you do not see their chat, and Quick Match will not put you together.` : `${name} is not blocked any more.`;
    if (this.remote.signedIn) {
      const r = await this.remote.block(name, on);
      if (r.ok) {
        if (!on) this.social.block(name, false);
        await this.load();
        return said;
      }
      if (r.why !== NO_SUCH_NAME) return r.why;
    }
    this.social.block(name, on);
    this.changed();
    return said;
  }

  blocked(name: string): boolean {
    return this.social.blocked(name);
  }

  /** Everyone blocked: the account's, then this visit's. */
  get blocks(): string[] {
    return [...this.social.accountBlocks, ...this.social.blocks];
  }

  /** A report: a reason from the list, where it happened; the line to say of it. */
  async report(name: string, reason: ReportReason, room: string, match: number | null): Promise<string> {
    const r = await this.remote.report(name, reason, room, match);
    return r.ok ? `Your report of ${name} was sent.` : r.why;
  }

  /** What the account chose is changed; '': done, else why not. */
  async setPrefs(prefs: { offline?: boolean; invites?: InvitesFrom }): Promise<string> {
    const r = await this.remote.savePrefs(prefs);
    if (!r.ok) return r.why;
    if (this.data) {
      this.data = { ...this.data, prefs: r.value.prefs };
      this.changed();
    }
    return '';
  }
}
