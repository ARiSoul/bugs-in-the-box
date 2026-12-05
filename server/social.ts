import { createHmac } from 'node:crypto';
import { emailWhy, NAME_RULE } from '../src/net/accounts';
import { isCode } from '../src/net/protocol';
import { EMAIL_SENT, isReason, NAME_SENT, NO_SUCH_NAME, OFFLINE, SOCIAL, type FriendsData, type InvitesFrom, type Presence } from '../src/net/social';
import { Window } from './limits';
import type { Prefs, RequestRow, Store, User } from './store';

const DAY = 24 * 3600 * 1000;

/** What a friends' call came to: taken (with what it may say), or refused with a status and a sentence. */
export type Reply = { readonly ok: true; readonly body: Readonly<Record<string, unknown>> } | { readonly ok: false; readonly status: number; readonly error: string };
const no = (status: number, error: string): Reply => ({ ok: false, status, error });
const yes = (body: Record<string, unknown> = {}): Reply => ({ ok: true, body: { ok: true, ...body } });

/**
 * Friends, requests, blocks and reports (docs/ONLINE_PLAN.md, §7, §11.4, §11.7): the rules, over the store. The
 * accounts' API calls it for a signed-in account; the online side reads it (who are friends, who blocks whom, what a
 * player chose) and is told what changed (`onChange`), so that it may tell the connections of the accounts concerned.
 *
 * What it must never do is say more than §7.1 allows. A request **by email** is answered with one sentence after one
 * write, whatever the email is (nobody's, an account's, confirmed or not, a friend's, one that blocks the sender, one
 * at its limit): the row kept is the sender's and the keyed hash of the email (never the email, never an account), and
 * whose it is comes out only when the email's owner reads its own list. Names are public: a request by name may say
 * that no player has that name, and nothing else about its target.
 */
export class Social {
  /** Accounts whose lists changed (told only to themselves; never the one a block is about). */
  onChange: (users: readonly number[], what: 'request' | 'friends') => void = () => {};
  /** How an account stands now, as its friends may see it (the online side's to know; none: offline). */
  presence: (user: number) => Presence = () => OFFLINE;
  private readonly byName = new Window(SOCIAL.byNameDaily, DAY);
  private readonly byEmail = new Window(SOCIAL.byEmailDaily, DAY);
  private readonly reported = new Window(SOCIAL.reportsDaily, DAY);
  private readonly key: string;

  constructor(
    private readonly store: Store,
    private readonly clock: () => number = () => Date.now(),
    /** The key the emails of requests are hashed with (none: one the store makes once and keeps). */
    secret?: string,
  ) {
    this.key = secret || store.secret('email-key');
  }

  /** An email as a request keeps it: its keyed hash. */
  hashOf(email: string): string {
    return createHmac('sha256', this.key).update(email.trim().toLowerCase()).digest('hex');
  }

  /** Whether either of two accounts blocks the other. */
  blockedEither(a: number, b: number): boolean {
    return this.store.blocks(a, b) || this.store.blocks(b, a);
  }

  /** What an account chose: to appear offline, and who may invite it. */
  prefsOf(user: number): { offline: boolean; invites: InvitesFrom } {
    const p: Prefs = this.store.profile(user).prefs ?? {};
    return { offline: p.offline === true, invites: p.invites === 'nobody' ? 'nobody' : 'friends' };
  }

  /**
   * The requests an account may see: sent to it by name, or to the email it confirmed; not its own, not from one it
   * blocks or who blocks it, not from a friend. One a sender (the one by name first).
   */
  private incoming(me: User, now: number): RequestRow[] {
    const hash = me.confirmed && me.email ? this.hashOf(me.email) : null;
    const out: RequestRow[] = [];
    for (const r of this.store.requestsTo(me.id, hash, now).sort((a, b) => Number(a.byEmail) - Number(b.byEmail) || a.id - b.id)) {
      if (r.from === me.id || out.some((q) => q.from === r.from) || this.blockedEither(me.id, r.from) || this.store.friendship(me.id, r.from) !== null) continue;
      out.push(r);
    }
    return out;
  }

  /** The requests an account sent that wait, as it sees them: not those it took back. */
  private sent(user: number, now: number): RequestRow[] {
    return this.store.requestsFrom(user, now).filter((r) => !r.cancelled);
  }

  /**
   * A request is taken back by the one who sent it: its own, by name or by email, and no one else's (another's id is
   * "No such request", as an id nobody has). It says nothing of its target: one write and one answer whatever became
   * of the request. One that waits goes (who it was sent to by name finds its list shorter; an email's owner is not
   * looked up: the email is not kept, and its list is right when next read). One that was declined, or dropped by a
   * block, stays as it is, out of the sender's list only: the sender is not told it was declined, and may still not
   * ask that account again till it ends (§11.4).
   */
  cancel(me: User, id: number): Reply {
    const now = this.clock();
    const r = this.sent(me.id, now).find((q) => q.id === id);
    if (!r) return no(404, 'No such request.');
    if (r.declined !== null) this.store.hideRequest(r.id, now);
    else {
      this.store.deleteRequest(r.id);
      if (r.to !== null) this.onChange([r.to], 'request');
    }
    this.onChange([me.id], 'request');
    return yes();
  }

  /**
   * A friend is removed, by name. The other side is not told (as with a block): they are no longer friends when it
   * next reads its list. Nothing else changes: no block, and either may ask the other again.
   */
  unfriend(me: User, name: string): Reply {
    const target = NAME_RULE.test(name) ? this.store.userByName(name) : null;
    if (!target || this.store.friendship(me.id, target.id) === null) return no(404, 'No friend with that name.');
    this.store.removeFriend(me.id, target.id);
    this.onChange([me.id], 'friends');
    return yes();
  }

  /** A request, to a name or to an email (what holds an `@`): §7.1. */
  request(me: User, raw: string): Reply {
    const now = this.clock();
    if (!me.confirmed) return no(403, 'Friend requests need an account with a confirmed email.');
    const to = raw.trim();
    const key = String(me.id);
    const waiting = this.sent(me.id, now);
    if (to.includes('@')) {
      // ---- by email: one sentence, one write, whatever the email is
      const email = to.toLowerCase();
      if (emailWhy(email)) return no(400, 'An account name, or an email as name@example.com.');
      if (this.byEmail.full(key, now)) return no(429, 'Enough requests by email for today.');
      const hash = this.hashOf(email);
      if (waiting.length >= SOCIAL.waitingMost && !waiting.some((r) => r.hash === hash)) return no(429, 'Too many requests are waiting: wait for some to be answered.');
      this.byEmail.add(key, now);
      const id = this.store.putRequest(me.id, null, hash, now, now + SOCIAL.requestMs);
      // (its owner, if it has one, is told there is something to read: after the answer, which never waits for it)
      setImmediate(() => {
        const owner = this.store.userByEmail(email);
        if (owner && owner.confirmed && owner.id !== me.id && this.incoming(owner, this.clock()).some((r) => r.id === id)) this.onChange([owner.id], 'request');
      });
      return yes({ id, message: EMAIL_SENT });
    }
    // ---- by name: names are public
    const target = NAME_RULE.test(to) ? this.store.userByName(to) : null;
    if (!target) return no(404, NO_SUCH_NAME);
    if (target.id === me.id) return no(400, 'That is you.');
    if (this.store.friendship(me.id, target.id) !== null) return no(409, 'You are friends already.');
    if (this.store.blocks(me.id, target.id)) return no(400, 'You block that player: unblock them first.');
    if (this.byName.full(key, now)) return no(429, 'Enough friend requests for today.');
    if (this.store.friendsOf(me.id).length >= SOCIAL.friendsMost) return no(400, 'Your friends list is full.');
    const had = waiting.some((r) => r.to === target.id);
    if (waiting.length >= SOCIAL.waitingMost && !had) return no(429, 'Too many requests are waiting: wait for some to be answered.');
    this.byName.add(key, now);
    // (they asked first, by name, and this account may see it: friends at once. Never so by email, either way round:
    // not for a request sent by email (§7.1), and not for one they sent to this account's email, or they would learn
    // from the instant friendship whose that email is, without this account having accepted that)
    if (this.incoming(me, now).some((r) => r.from === target.id && !r.byEmail) && this.store.friendsOf(target.id).length < SOCIAL.friendsMost) {
      this.befriend(me, target, now, false);
      return yes({ friend: true, message: `You and ${target.name} are friends now.` });
    }
    const id = this.store.putRequest(me.id, target.id, null, now, now + SOCIAL.requestMs);
    // (to one who blocks the sender it looks sent, and is dropped)
    if (this.store.blocks(target.id, me.id)) this.store.declineRequest(id, now, now + SOCIAL.requestMs);
    else if (this.store.requestById(id)?.declined === null) this.onChange([target.id], 'request');
    return yes({ id, message: NAME_SENT });
  }

  /**
   * `a` and `b` are friends. What either asked of the other by name is answered by that. What `b` asked by `a`'s email
   * goes only when `a` accepted that very request (`byEmail`): otherwise it stays as it is till it ends, unseen by `a`
   * (a friend's request is not listed), or its going would tell `b` whose email it was.
   */
  private befriend(a: User, b: User, now: number, byEmail: boolean): void {
    this.store.addFriend(a.id, b.id, now);
    const hash = byEmail && a.confirmed && a.email ? this.hashOf(a.email) : null;
    for (const r of this.store.requestsFrom(a.id, 0)) if (r.to === b.id) this.store.deleteRequest(r.id);
    for (const r of this.store.requestsFrom(b.id, 0)) if (r.to === a.id || (hash !== null && r.hash === hash)) this.store.deleteRequest(r.id);
    this.onChange([a.id, b.id], 'friends');
  }

  /** A request is answered: accept, decline (silent: the sender is not told) or block. */
  answer(me: User, id: number, how: string): Reply {
    const now = this.clock();
    const r = this.incoming(me, now).find((q) => q.id === id);
    const from = r ? this.store.userById(r.from) : null;
    if (!r || !from) return no(404, 'No such request.');
    if (how === 'accept') {
      if (this.store.friendsOf(me.id).length >= SOCIAL.friendsMost) return no(400, 'Your friends list is full.');
      if (this.store.friendsOf(from.id).length >= SOCIAL.friendsMost) return no(400, 'That request cannot be accepted right now.');
      this.befriend(me, from, now, r.byEmail);
      return yes();
    }
    if (how === 'decline') {
      this.drop(me, from.id, now);
      return yes();
    }
    if (how === 'block') return this.block(me, from.name, true);
    return no(400, 'accept, decline or block');
  }

  /** Every request of `from` that `me` may see is declined: kept till it ends, so that it is not asked again; nobody is told. */
  private drop(me: User, from: number, now: number): void {
    const hash = me.confirmed && me.email ? this.hashOf(me.email) : null;
    for (const r of this.store.requestsTo(me.id, hash, now)) if (r.from === from) this.store.declineRequest(r.id, now, now + SOCIAL.requestMs);
  }

  /** Block an account by its name, or take the block back (§7.4). The other side is never told. */
  block(me: User, name: string, on: boolean): Reply {
    const now = this.clock();
    const target = NAME_RULE.test(name) ? this.store.userByName(name) : null;
    if (!target) return no(404, NO_SUCH_NAME);
    if (target.id === me.id) return no(400, 'That is you.');
    if (on && !this.store.blocks(me.id, target.id) && this.store.blocksOf(me.id).length >= SOCIAL.blocksMost) return no(400, 'Your block list is full.');
    this.setBlock(me, target, on, now);
    return yes({ blocked: this.blockedNames(me.id) });
  }

  private setBlock(me: User, target: User, on: boolean, now: number): void {
    this.store.setBlock(me.id, target.id, on, now);
    // (what they asked of this account is dropped, now and when the block is taken back; what this account asked of
    // them by name goes; what it asked by email stays as it is, or its going would say whose email that was)
    this.drop(me, target.id, now);
    if (on) {
      this.store.removeFriend(me.id, target.id);
      for (const r of this.store.requestsFrom(me.id, 0)) if (r.to === target.id) this.store.deleteRequest(r.id);
    }
    this.onChange([me.id], 'friends');
  }

  /** The names a client blocked before its account kept them (§15, P2a): those that are accounts are blocked by the account. */
  importBlocks(me: User, names: readonly unknown[]): Reply {
    const now = this.clock();
    for (const n of names.slice(0, SOCIAL.blocksMost)) {
      const target = typeof n === 'string' && NAME_RULE.test(n) ? this.store.userByName(n) : null;
      if (!target || target.id === me.id || this.store.blocks(me.id, target.id) || this.store.blocksOf(me.id).length >= SOCIAL.blocksMost) continue;
      this.setBlock(me, target, true, now);
    }
    return yes({ blocked: this.blockedNames(me.id) });
  }

  private blockedNames(user: number): string[] {
    return this.store.blocksOf(user).flatMap((b) => this.store.userById(b.user)?.name ?? []);
  }

  /** A report (§11.4): a reason from the list, the name, the room and the match; the same answer whoever the name is. */
  report(me: User, body: Readonly<Record<string, unknown>>): Reply {
    const now = this.clock();
    const name = typeof body.name === 'string' ? body.name : '';
    if (!NAME_RULE.test(name) || !isReason(body.reason)) return no(400, 'A player, and a reason from the list.');
    if (name.toLowerCase() === me.name.toLowerCase()) return no(400, 'That is you.');
    if (this.reported.full(String(me.id), now)) return no(429, 'Enough reports for today.');
    this.reported.add(String(me.id), now);
    const match = typeof body.match === 'number' && Number.isInteger(body.match) && body.match > 0 ? body.match : null;
    this.store.addReport({ by: me.id, about: this.store.userByName(name)?.id ?? null, aboutName: name, room: isCode(body.room) ? body.room : '', match, reason: body.reason, created: now });
    return yes();
  }

  /** What an account chose is changed: only what is named. */
  setPrefs(me: User, body: Readonly<Record<string, unknown>>): Reply {
    if ((body.offline !== undefined && typeof body.offline !== 'boolean') || (body.invites !== undefined && body.invites !== 'friends' && body.invites !== 'nobody')) return no(400, 'offline: true or false; invites: friends or nobody');
    const p = this.store.profile(me.id);
    const prefs = { ...this.prefsOf(me.id), ...(body.offline === undefined ? {} : { offline: body.offline }), ...(body.invites === undefined ? {} : { invites: body.invites as InvitesFrom }) };
    this.store.setProfile(me.id, { ...p, prefs });
    return yes({ prefs });
  }

  /** An account's own friends page: its friends and how each stands, the requests in and out, whom it blocks, what it chose. */
  page(me: User): FriendsData {
    const now = this.clock();
    const friends = this.store.friendsOf(me.id).flatMap((f) => {
      const u = this.store.userById(f.user);
      return u ? [{ id: f.id, name: u.name, presence: this.presence(u.id) }] : [];
    });
    friends.sort((a, b) => a.name.localeCompare(b.name));
    return {
      friends,
      incoming: this.incoming(me, now).flatMap((r) => {
        const u = this.store.userById(r.from);
        return u ? [{ id: r.id, name: u.name, byEmail: r.byEmail }] : [];
      }),
      // (one sent by email says only that: the email is not kept, and whose it is is never said)
      outgoing: this.sent(me.id, now).map((r) => {
        const u = r.to === null ? null : this.store.userById(r.to);
        return u ? { id: r.id, name: u.name, byEmail: false } : { id: r.id, byEmail: true };
      }),
      blocked: this.blockedNames(me.id),
      prefs: this.prefsOf(me.id),
    };
  }

  /** Days whole since an account was last online (null: never). */
  daysSince(user: number, now: number): number | null {
    const seen = this.store.seenOf(user);
    return seen === null ? null : Math.max(0, Math.floor((now - seen) / DAY));
  }
}
