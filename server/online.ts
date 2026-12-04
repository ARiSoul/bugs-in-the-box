import { randomBytes, randomInt } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { BOONS, levelOf } from '../src/game/progress';
import { SPECIES } from '../src/game/species';
import { TUNING } from '../src/game/tuning';
import { chatLine } from '../src/net/chat';
import { actionOf, createLobby, mayRank, DEFAULT_CONFIG, type Identity, type LobbyConfig, type Refusal } from '../src/net/lobby';
import { CODE_CHARS } from '../src/net/protocol';
import { MAX_TO_SERVER, N_MOST, PROTOCOL2, readToServer2, TURN_SECONDS, WINDS, type ByeCode, type GuestId, type Look, type RoomRow, type ToServer2, type ToServer2Of, type You } from '../src/net/protocol2';
import { SOCIAL, type InviteState, type Presence } from '../src/net/social';
import { SCENARIOS } from '../src/terrain/scenarios';
import { banLine } from './api';
import { Config } from './config';
import { playerLevel } from './goals';
import { Bucket, DRAIN_LAST_MS, LIMITS, Window } from './limits';
import { bugNameOk, NAME_REFUSED, playerNameWhy } from './names';
import { LobbyRoom, type Entered, type RoomConn, type RoomHost, type Who, type Wire } from './lobbyRoom';
import type { HeldMatch, Results } from './results';
import { Social } from './social';
import type { Store, User } from './store';

export type { Wire } from './lobbyRoom';

const DAY = 24 * 3600 * 1000;
/** The value of `list` nearest to `v` (a setting an admin typed, taken as one the game has). */
const nearest = (list: readonly number[], v: number): number => list.reduce((best, x) => (Math.abs(x - v) < Math.abs(best - v) ? x : best), list[0]);

/** A connection on protocol 2: who it is (once it said `hello`), the room it is in, and its own limits. */
interface Conn extends RoomConn {
  readonly id: number;
  /** When it opened, or was last refused at `hello` (ms): it says who it is within a while of that. */
  since: number;
  /** The last ping sent (its number, when), and when it was last heard. */
  pingN: number;
  pingAt: number;
  heardAt: number;
  readonly bucket: Bucket;
  readonly lobbyBucket: Bucket;
  closed: boolean;
  /** It watches the list of rooms (the Play page is open): what it was last sent, and when. */
  watching: boolean;
  roomsKey: string;
  roomsAt: number;
  /** The session it said who it is with (null: a guest): when that session ends, it is that account no longer. */
  session: string | null;
  /** An account's: the friends it is shown as there (for the order of its list of rooms), and what it was last told of each friend (by the friendship's id). */
  friendUsers: Set<number>;
  presenceSent: Map<number, { key: string; at: number }>;
}

/** An invite on its way (§7.3): not kept beyond its two minutes, or its room's start or end. */
interface Invite {
  readonly from: number;
  readonly to: number;
  /** The friendship's id: what the inviter is told it by. */
  readonly friend: number;
  readonly code: string;
  readonly until: number;
  state: InviteState;
}

export interface OnlineOptions {
  /** The time now (ms). A test brings its own. */
  readonly clock?: () => number;
  /** A seed for a map (the server's draw, D33). */
  readonly seed?: () => number;
  /** A map for a ranked room (the server's draw, D35); `not`: another than this one. */
  readonly scenario?: (not?: string) => string;
  /** Any number, for who sits where in a ranked match (the server's draw, D37). */
  readonly seats?: () => number;
  readonly log?: (line: string) => void;
  /** The lobby's own settings (the countdown, the rooms' defaults). */
  readonly lobby?: LobbyConfig;
  /** Whether a room code is taken elsewhere (protocol 1's rooms, while they live). */
  readonly taken?: (code: string) => boolean;
  /** Friends, blocks and what players chose (the accounts' API has the same one; none: its own, over the same store). */
  readonly social?: Social;
}

const MINUTE = 60_000;
/** How an identity's key is made: an account's by its id, a guest's by its own key. Never sent to anyone. */
const accountKey = (user: number): string => `a:${user}`;
const guestKey = (key: string): string => `g:${key}`;

/**
 * The online side on protocol 2 (docs/ONLINE_PLAN.md, §10 and §11): every connection that said `hello`, who each is,
 * and every room with a lobby. A connection says who it is once (a session, or a guest's key and name) and the server
 * remembers it: no later message is asked who sent it. An identity has one live connection (a newer one replaces the
 * older, and takes its place in its room); a connection is in one room at most. Every message is read by the
 * protocol's reader, counted against the connection's limits, and answered by its number (`ok`, or `no` with a code).
 */
export class Online implements RoomHost {
  readonly rooms = new Map<string, LobbyRoom>();
  private readonly conns = new Map<Wire, Conn>();
  /** The live connection of each identity, and the room each identity is a member of. */
  private readonly byKey = new Map<string, Conn>();
  private readonly roomOf = new Map<string, LobbyRoom>();
  readonly config: Config;
  clock: () => number;
  seed: () => number;
  scenario: (not?: string) => string;
  seats: () => number;
  log: (line: string) => void;
  /** When each account left a ranked match, in the last day (§11.4). In memory, as the rooms are. */
  private readonly leaves = new Map<number, number[]>();
  /** A guest's last match, held for the account it may become on that connection (D65): by the guest's key. */
  private readonly heldGuests = new Map<string, { held: HeldMatch; until: number }>();
  private readonly lobbyConfig: LobbyConfig;
  private readonly taken: (code: string) => boolean;
  private nextConn = 1;
  /** Rooms made by each address and by each identity, in the last minute and the last hour (how many may be: the server's settings). */
  /** Whether a room made its match in the pulse that runs (see `RoomHost.mayStart`). */
  private startedThisPulse = false;
  private readonly madeMinute = new Window(Number.MAX_SAFE_INTEGER, MINUTE);
  private readonly madeHour = new Window(Number.MAX_SAFE_INTEGER, 60 * MINUTE);
  private readonly joinFails = new Window(LIMITS.joinFails, MINUTE);
  private sweptAt = 0;
  /** The list of rooms as made for those that watch it, in one turn of the clock (null: to be made). */
  private rows: { list: RoomRow[]; waiting: number; key: string } | null = null;
  readonly social: Social;
  /** The invites on their way, when each was last sent (by inviter, friend and room), and how many an account sent this hour. */
  private invites: Invite[] = [];
  private readonly invitedAt = new Map<string, number>();
  private readonly invitedHour = new Window(SOCIAL.invitesHourly, 60 * MINUTE);
  /** Accounts whose connection was lost a moment ago: when, and how they stood (a reload is not "offline": §7.2). */
  private readonly goneAt = new Map<number, { at: number; was: Presence }>();
  private presenceAt = Number.NEGATIVE_INFINITY;
  /** Draining (D45): when the server restarts (ms; null: it does not), and whether that time has come (nobody is let in till it starts again). */
  private drainAt: number | null = null;
  private drained = false;
  /** What the server measures of itself: how long the loop stalled, how long each match took to make (ms), since when. */
  private loop: ReturnType<typeof monitorEventLoopDelay> | null = null;
  private starts: number[] = [];
  private measuredAt = 0;
  private cpuAt = process.cpuUsage();

  constructor(
    readonly store: Store,
    readonly results: Results,
    options: OnlineOptions = {},
  ) {
    this.config = new Config(store);
    this.clock = options.clock ?? ((): number => Date.now());
    this.seed = options.seed ?? ((): number => randomBytes(4).readUInt32BE(0));
    this.scenario =
      options.scenario ??
      ((not?: string): string => {
        const from = SCENARIOS.filter((s) => s.id !== not);
        return (from.length > 0 ? from : SCENARIOS)[randomInt((from.length > 0 ? from : SCENARIOS).length)].id;
      });
    this.seats = options.seats ?? ((): number => randomBytes(4).readUInt32BE(0));
    this.log = options.log ?? ((): void => {});
    this.lobbyConfig = options.lobby ?? DEFAULT_CONFIG;
    this.taken = options.taken ?? ((): boolean => false);
    this.social = options.social ?? new Social(store, () => this.clock());
    this.social.presence = (user): Presence => this.presenceOf(user, this.clock());
    // (an account whose own lists changed is told so, and nothing more: it asks for them anew)
    this.social.onChange = (users, what): void => {
      for (const u of users) this.byKey.get(accountKey(u))?.wire.send({ t: 'social', what });
    };
  }

  // ---- connections ----

  /** How many connections there are, and how many rooms. */
  get connections(): number {
    return this.conns.size;
  }
  get size(): number {
    return this.rooms.size;
  }
  /** Matches in play. */
  get matches(): number {
    let n = 0;
    for (const r of this.rooms.values()) if (r.state === 'match') n++;
    return n;
  }

  /** A connection opened. False: it is one too many (it was told so, and closed), or the server is about to start again. */
  open(wire: Wire, now = this.clock()): boolean {
    if (this.drained) {
      wire.send({ t: 'bye', code: 'restart', message: 'the server is restarting' });
      wire.close();
      return false;
    }
    let same = 0;
    for (const c of this.conns.values()) if (c.wire.address === wire.address) same++;
    if (this.conns.size >= this.config.get('connections') || same >= this.config.get('perAddress')) {
      wire.send({ t: 'bye', code: 'full', message: 'the server is full' });
      wire.close();
      return false;
    }
    this.conns.set(wire, { id: this.nextConn++, wire, who: null, session: null, room: null, member: -1, since: now, pingN: 0, pingAt: now, heardAt: now, blocks: new Set(), watching: false, roomsKey: '', roomsAt: Number.NEGATIVE_INFINITY, friendUsers: new Set(), presenceSent: new Map(), bucket: new Bucket(LIMITS.perSecond, LIMITS.burst, now), lobbyBucket: new Bucket(LIMITS.lobbyPerSecond, LIMITS.lobbyBurst, now), closed: false });
    return true;
  }

  /** A connection is not this protocol's after all (it spoke protocol 1): forgotten, not closed. */
  release(wire: Wire): void {
    const c = this.conns.get(wire);
    if (c && !c.who) this.conns.delete(wire);
  }

  /** A connection closed. */
  gone(wire: Wire, now = this.clock()): void {
    const c = this.conns.get(wire);
    if (c) this.drop(c, now);
  }

  private drop(c: Conn, now: number): void {
    if (c.closed) return;
    c.closed = true;
    this.conns.delete(c.wire);
    if (c.who && this.byKey.get(c.who.identity.key) === c) {
      // (an account: how it stood is kept a moment for its friends, and when it was last here for good)
      const user = c.who.user;
      if (user) {
        this.goneAt.set(user.id, { at: now, was: this.standing(user.id) });
        this.store.setSeen(user.id, now);
      }
      this.byKey.delete(c.who.identity.key);
    }
    c.room?.lost(c, now);
  }

  private bye(c: Conn, code: ByeCode, message: string, now: number): void {
    c.wire.send({ t: 'bye', code, message });
    this.drop(c, now);
    c.wire.close();
  }

  private ok(c: Conn, n: number | undefined): void {
    if (n !== undefined) c.wire.send({ t: 'ok', n });
  }

  private no(c: Conn, n: number | undefined, code: string, message: string, slot?: number): void {
    if (n !== undefined) c.wire.send(slot === undefined ? { t: 'no', n, code, message } : { t: 'no', n, code, message, slot });
  }

  // ---- who a connection is ----

  /** An account as the room server knows it now: its name and look, its levels, its bugs' names, its boons. */
  whoOf(user: User): Who {
    return { identity: this.identityOf(user), user };
  }

  private identityOf(user: User): Identity {
    const levels: Record<string, number> = {};
    let xp = 0;
    for (const s of SPECIES) {
      const own = this.store.xpOf(user.id, s.id);
      xp += own;
      levels[s.id] = levelOf(own).level;
    }
    const shown = this.results.goals.lookOf(user.id);
    const badges = shown.badges.map((b) => b.look).filter((b) => b.length >= 1 && b.length <= 32);
    const look: Look = { ...(shown.title ? { title: shown.title } : {}), ...(shown.colour ? { color: shown.colour } : {}), ...(badges.length > 0 ? { badges } : {}) };
    const boons = this.store.boonsOf(user.id).map((b) => b.id).filter((b) => (BOONS as readonly string[]).includes(b));
    return { key: accountKey(user.id), name: user.name, guest: false, confirmed: user.confirmed, ...(Object.keys(look).length > 0 ? { look } : {}), level: playerLevel(xp).level, levels, names: this.store.profile(user.id).teams, boons };
  }

  private youOf(who: Who): You {
    const i = who.identity;
    return { kind: who.user ? 'account' : 'guest', id: who.user?.id ?? 0, name: i.name, ...(i.look ? { look: i.look } : {}), ...(i.level === undefined ? {} : { level: i.level }), confirmed: i.confirmed, ...(who.user && !this.results.played(who.user.id) ? { first: true } : {}) };
  }

  /**
   * Who a connection says it is: its session's account; a guest, with no session or with one that has ended (`ended`).
   * A refusal: a session that has ended and no guest to go on as (`session`), a guest's name that is an account's (`name-taken`, D8).
   */
  private whoIs(m: { readonly session?: string; readonly guest?: GuestId }, now: number): (Who & { readonly ended: boolean }) | { readonly code: string; readonly message: string } {
    let ended = false;
    if (m.session !== undefined) {
      const user = this.results.userOf(m.session, now);
      if (user) return { ...this.whoOf(user), ended: false };
      if (!m.guest) return { code: 'session', message: 'that session has ended' };
      ended = true;
    }
    const g = m.guest as GuestId;
    // (a guest's name passes the check every name does, and reads as no account's: D8, D48)
    if (playerNameWhy(g.name)) return { code: 'name-refused', message: NAME_REFUSED };
    if (this.store.userByName(g.name) || this.store.userByKey(g.name)) return { code: 'name-taken', message: 'that name belongs to an account' };
    return { identity: { key: guestKey(g.key), name: g.name, guest: true, confirmed: false }, user: null, ended };
  }

  private welcome(c: Conn, now: number, room?: Entered): void {
    c.wire.send({ t: 'welcome', ...(this.drainAt === null ? {} : { draining: this.drainAt }), you: this.youOf(c.who as Who), time: now, limits: { message: MAX_TO_SERVER, perSecond: LIMITS.perSecond, lobbyPerSecond: LIMITS.lobbyPerSecond, pingMs: LIMITS.pingMs, silentMs: LIMITS.silentMs, countdownMs: this.lobbyConfig.countdownMs, sameOpponentDaily: this.config.get('sameOpponentDaily'), rankedWaitMs: this.config.get('rankedWait') * 1000, ...this.quickLimits() }, ...(room ? { room } : {}) });
  }

  /** The rules a Quick Match room is made with, as numbers a client is told (so that its lobby can say what is not standard: §6.2). */
  private quickLimits(): Record<string, number> {
    const q = this.lobbyNow().quick;
    return { quickBugs: q.bugs, quickTurnSeconds: q.turnSeconds, quickWind: q.wind, quickBoxes: q.boxes ? 1 : 0, quickLevels: q.levels ? 1 : 0 };
  }

  /** The lobby's settings as a room is made with them: the ranked preset is the server's settings' (D34). */
  private lobbyNow(): LobbyConfig {
    const c = this.config;
    const bugs = Math.max(1, Math.min(5, Math.round(c.get('rankedBugs'))));
    const quick = { bugs: Math.max(1, Math.min(5, Math.round(c.get('quickBugs')))), turnSeconds: nearest(TURN_SECONDS, c.get('quickTurnSeconds')), wind: nearest(WINDS, c.get('quickWind')), boxes: c.get('quickBoxes') >= 0.5, levels: c.get('quickLevels') >= 0.5 };
    return { ...this.lobbyConfig, quick, ranked: { ...this.lobbyConfig.ranked, bugs, turnSeconds: nearest(TURN_SECONDS, c.get('rankedTurnSeconds')), wind: nearest(WINDS, c.get('rankedWind')), boxes: c.get('rankedBoxes') >= 0.5 } };
  }

  // ---- ranked: who left too often (§11.4) ----

  private leavesToday(user: number, now: number): number[] {
    const day = Math.floor(now / DAY);
    const list = (this.leaves.get(user) ?? []).filter((t) => Math.floor(t / DAY) === day);
    if (list.length > 0) this.leaves.set(user, list);
    else this.leaves.delete(user);
    return list;
  }

  leftRanked(user: number, now: number): void {
    this.leaves.set(user, [...this.leavesToday(user, now), now]);
    this.log(`[leave] account ${user} left a ranked match (${this.leavesToday(user, now).length} today)`);
  }

  /** Why an account plays no ranked now (null: it may): so many ranked matches left this UTC day, the last one less than the stop ago. */
  stopped(user: number, now: number): Refusal | null {
    const most = this.config.get('rankedLeaves');
    const list = this.leavesToday(user, now);
    if (most <= 0 || list.length < most || now - list[list.length - 1] >= this.config.get('rankedLeaveStop') * MINUTE) return null;
    return { ok: false, code: 'ranked-leaves', message: `${list.length} ranked matches left today: no ranked for a while` };
  }

  // ---- a guest's held match (D65) ----

  holdGuest(key: string, held: HeldMatch, now: number): void {
    const ms = this.config.get('guestHold') * MINUTE;
    if (ms > 0) this.heldGuests.set(key, { held, until: now + ms });
  }

  /**
   * A connection that was a guest is an account now: the match held for that guest is counted for the account, now
   * (its experience, and whatever of the account's open goals it moves), once, and the account is told.
   */
  private claim(c: Conn, was: Who | null, now: number): void {
    const who = c.who;
    if (!was || was.user || !who?.user) return;
    const kept = this.heldGuests.get(was.identity.key);
    this.heldGuests.delete(was.identity.key);
    if (!kept || now >= kept.until) return;
    const got = this.results.claim(who.user, kept.held, now);
    this.log(`[claim] account ${who.user.id} takes a guest's match: ${got.xp} xp, ${got.goals.length} goals moved`);
    c.wire.send({ t: 'claimed', xp: got.xp, goals: got.goals });
    // (who it is, with what the match gave: its levels)
    c.who = this.whoOf(who.user);
  }

  /** A connection is `who` from now: the older connection of that identity is replaced, and its room is this one's. */
  private become(c: Conn, who: Who, now: number): void {
    const key = who.identity.key;
    const old = this.byKey.get(key);
    if (old && old !== c) this.bye(old, 'replaced', 'this player is now connected from somewhere else', now);
    if (c.who && c.who.identity.key !== key && this.byKey.get(c.who.identity.key) === c) this.byKey.delete(c.who.identity.key);
    c.who = who;
    this.byKey.set(key, c);
    c.friendUsers = new Set();
    c.presenceSent = new Map();
    if (who.user) {
      this.goneAt.delete(who.user.id);
      this.store.setSeen(who.user.id, now);
    }
  }

  private hello(c: Conn, m: ToServer2Of<'hello'>, now: number): void {
    if (c.who) return this.no(c, m.n, 'state', 'hello was said already');
    if (m.protocol !== PROTOCOL2) return this.bye(c, 'protocol', `this server speaks protocol ${PROTOCOL2}`, now);
    const shipped = TUNING.defaults();
    if (m.build.tuning.version !== shipped.version || m.build.tuning.hash !== shipped.hash) return this.bye(c, 'build', 'another build of the game', now);
    const who = this.whoIs(m, now);
    if ('code' in who) {
      // (it may say hello again, as someone else: the gate asks, D61)
      c.since = now;
      return this.no(c, m.n ?? 0, who.code, who.message);
    }
    // (an account that may not play online: told so, with till when and why)
    const ban = who.user ? this.store.banOf(who.user.id, now) : null;
    if (ban) return this.bye(c, 'banned', banLine(ban), now);
    if (who.ended) c.wire.send({ t: 'notice', code: 'session', message: 'that session has ended: going on as a guest' });
    this.become(c, who, now);
    c.session = who.user ? (m.session ?? null) : null;
    // (a room it is a member of: by who it is, or by the token it kept, D61)
    let room = this.roomOf.get(who.identity.key);
    if (!room && m.resume) {
      const r = this.rooms.get(m.resume.code);
      const member = r?.memberByToken(m.resume.token);
      if (r && member !== undefined) {
        const live = r.connOf(member) as Conn | undefined;
        if (live) this.bye(live, 'replaced', 'this seat is now taken from somewhere else', now);
        if (r.identify(member, who, now) === null) room = r;
      }
    }
    const entered = room && room.join(c, now) === null ? room : undefined;
    this.ok(c, m.n);
    this.welcome(c, now, entered?.entry(c));
    entered?.catchUp(c);
  }

  private identify(c: Conn, m: ToServer2Of<'identify'>, now: number): void {
    const who = this.whoIs(m, now);
    if ('code' in who) return this.no(c, m.n, who.code, who.message);
    if (who.user && this.store.banOf(who.user.id, now)) return this.no(c, m.n, 'banned', 'this account cannot play online');
    const key = who.identity.key;
    const theirs = this.roomOf.get(key);
    if (c.room) {
      // (the join's checks again, for who it is now: D61)
      if (theirs && theirs !== c.room) return this.no(c, m.n, 'seated', 'that player is in another room');
      const why = c.room.identify(c.member, who, now);
      if (why) return this.no(c, m.n, why.code, why.message);
    }
    const was = c.who;
    this.become(c, who, now);
    c.session = who.user ? (m.session ?? null) : null;
    this.claim(c, was, now);
    const entered = !c.room && theirs && theirs.join(c, now) === null ? theirs : undefined;
    this.ok(c, m.n);
    this.welcome(c, now, entered?.entry(c));
    entered?.catchUp(c);
  }

  // ---- what the accounts' API tells of (`Live`): sessions that end, bans, names, deleted accounts, draining ----

  /**
   * A session of an account ended (`token`; null: all of them): its live connection, if it said who it is with that
   * session, is that account no longer. It is closed as a lost connection is: the client comes back by itself, its
   * session no longer holds, and it is told so there (D61: the seat is kept, as a guest's). In a match it is left as
   * it is: the seat is the account's to the end, and the pane comes at the results (D61).
   */
  sessionEnded(user: number, token: string | null, now = this.clock()): void {
    const c = this.byKey.get(accountKey(user));
    if (!c || (token !== null && c.session !== token) || c.room?.state === 'match') return;
    this.drop(c, now);
    c.wire.close();
  }

  /** An account may not play online from now: its live connection is told so (till when, why) and closed. */
  banned(user: number, message: string, now = this.clock()): void {
    const c = this.byKey.get(accountKey(user));
    if (c) this.bye(c, 'banned', message, now);
    this.log(`[ban] account ${user}`);
  }

  /** An account has another name: its live connection is that name from now, in its room too (the others see it change). */
  renamed(user: number, now = this.clock()): void {
    const c = this.byKey.get(accountKey(user));
    const u = this.store.userById(user);
    this.log(`[rename] account ${user}`);
    if (!c || !u) return;
    c.who = this.whoOf(u);
    if (c.room) c.room.identify(c.member, c.who, now);
    c.wire.send({ t: 'notice', code: 'renamed', message: `your name is now ${u.name}` });
    this.welcome(c, now);
  }

  /** An account is being deleted: out of its room (a match it is in is left), its connection closed. */
  deleted(user: number, now = this.clock()): void {
    const key = accountKey(user);
    const c = this.byKey.get(key);
    if (c) {
      if (c.room) c.room.act(c, { t: 'leave' }, now);
      this.drop(c, now);
      c.wire.close();
    }
    this.goneAt.delete(user);
    this.leaves.delete(user);
    this.invites = this.invites.filter((q) => q.from !== user && q.to !== user);
    this.log(`[delete] account ${user}`);
  }

  /**
   * Draining (D45): the server restarts at `until` (null: not after all). Every connection is told (a bar on every
   * hub), and whoever connects later is told in its `welcome`. In the last minutes no room is made and no match
   * starts; at the end every connection is told `restart` and none is let in till the server has started again.
   */
  drain(until: number | null, now = this.clock()): void {
    this.drainAt = until;
    this.drained = false;
    this.log(until === null ? '[drain] not after all' : `[drain] the server restarts in ${Math.max(0, Math.round((until - now) / 60_000))} min`);
    for (const c of this.conns.values()) if (c.who) c.wire.send({ t: 'notice', code: 'draining', message: until === null ? 'the server does not restart after all' : 'the server restarts soon', ...(until === null ? {} : { until }) });
    if (until !== null && now >= until) this.drainEnd(now);
  }

  draining(): number | null {
    return this.drainAt;
  }

  /** Whether the server restarts too soon for a new room or a new match (the last minutes of draining). */
  private closing(now: number): boolean {
    return this.drainAt !== null && this.drainAt - now <= DRAIN_LAST_MS;
  }

  private drainEnd(now: number): void {
    if (this.drained) return;
    this.drained = true;
    this.log(`[drain] done: ${this.conns.size} connections told, ${this.matches} matches lost; restart the server now`);
    for (const c of [...this.conns.values()]) this.bye(c, 'restart', 'the server is restarting', now);
  }

  /** A match was made in `ms` (the map generated, on the loop): kept for `stats`. */
  mayStart(): boolean {
    if (this.startedThisPulse) return false;
    this.startedThisPulse = true;
    return true;
  }

  made(ms: number): void {
    this.starts.push(ms);
    if (this.starts.length > 5000) this.starts.splice(0, this.starts.length - 5000);
  }

  /**
   * What the server measures of itself (§11.6): who is there, how long the event loop stalled (how late a 10 ms timer
   * ran: its percentiles, ms), how long matches took to make, memory, the processor's time it took (percent of one
   * core). `reset`: and it measures anew from now.
   */
  stats(reset = false, now = this.clock()): Record<string, unknown> {
    if (!this.loop) {
      this.loop = monitorEventLoopDelay({ resolution: 10 });
      this.loop.enable();
      this.measuredAt = now;
      this.cpuAt = process.cpuUsage();
    }
    // (the processor's time this process took since it began to measure, as a share of one core)
    const cpu = process.cpuUsage(this.cpuAt);
    const wall = Math.max(1, now - this.measuredAt);
    const ms = (ns: number): number => Math.max(0, Math.round((ns / 1e6 - 10) * 10) / 10);
    const sorted = [...this.starts].sort((a, b) => a - b);
    const at = (p: number): number => (sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]);
    const mem = process.memoryUsage();
    const mb = (b: number): number => Math.round(b / 1024 / 1024);
    let online = 0;
    for (const c of this.conns.values()) if (c.who) online++;
    const out = {
      seconds: Math.round((now - this.measuredAt) / 1000),
      uptime: Math.round(process.uptime()),
      connections: this.conns.size,
      online,
      rooms: this.rooms.size,
      matches: this.matches,
      draining: this.drainAt,
      loop: { p50: ms(this.loop.percentile(50)), p95: ms(this.loop.percentile(95)), p99: ms(this.loop.percentile(99)), max: ms(this.loop.max), samples: this.loop.count },
      starts: { n: sorted.length, p50: at(0.5), p95: at(0.95), max: sorted.length > 0 ? sorted[sorted.length - 1] : 0 },
      memory: { rss: mb(mem.rss), heap: mb(mem.heapUsed), buffers: mb(mem.arrayBuffers) },
      cpu: Math.round(((cpu.user + cpu.system) / 1000 / wall) * 1000) / 10,
    };
    if (reset) {
      this.cpuAt = process.cpuUsage();
      this.loop.reset();
      this.starts = [];
      this.measuredAt = now;
    }
    return out;
  }

  // ---- what a room needs of the server (RoomHost) ----

  blocks(a: number, b: number): boolean {
    return this.store.blocks(a, b);
  }

  left(room: LobbyRoom, key: string): void {
    if (this.roomOf.get(key) === room) this.roomOf.delete(key);
  }

  entered(room: LobbyRoom, key: string): void {
    this.roomOf.set(key, room);
  }

  closed(room: LobbyRoom): void {
    if (this.rooms.get(room.code) === room) this.rooms.delete(room.code);
    for (const [key, r] of this.roomOf) if (r === room) this.roomOf.delete(key);
  }

  // ---- messages ----

  /** A message from a connection. It never throws for what a client sent. */
  hear(wire: Wire, raw: string, now = this.clock()): void {
    const c = this.conns.get(wire);
    if (!c || c.closed) return;
    c.heardAt = now;
    if (!c.bucket.take(now)) return this.bye(c, 'flood', 'too many messages', now);
    const m = readToServer2(raw);
    if (!m) {
      // (not understood: answered, if it has a number to answer by)
      const n = looseN(raw);
      if (!c.who) return this.bye(c, 'protocol', 'hello comes first', now);
      return this.no(c, n, 'bad', 'not understood');
    }
    if (m.t === 'pong') return;
    if (m.t === 'bye') {
      // (leaving the online side leaves the room)
      if (c.room) c.room.act(c, { t: 'leave' }, now);
      this.drop(c, now);
      return c.wire.close();
    }
    if (m.t === 'hello') return this.hello(c, m, now);
    if (!c.who) return this.bye(c, 'protocol', 'hello comes first', now);
    // (the match's own: as many as a turn sends)
    if (m.t === 'inputs' || m.t === 'check' || m.t === 'hold' || m.t === 'loaded') {
      if (c.room) c.room.hearMatch(c, m, now);
      else if (m.t === 'inputs') c.wire.send({ t: 'refused', why: 'not in a room' });
      return;
    }
    if (!c.lobbyBucket.take(now)) return this.no(c, m.n, 'flood', 'too many requests: wait a moment');
    switch (m.t) {
      case 'identify':
        return this.identify(c, m, now);
      case 'room.create':
        return this.create(c, m, now);
      case 'room.join':
        return this.join(c, m, now);
      case 'room.quick':
        return this.quick(c, m, now);
      case 'rooms.watch':
        c.watching = m.on;
        c.roomsKey = '';
        this.ok(c, m.n);
        this.rows = null;
        if (m.on) this.pushRooms(c, now);
        this.rows = null;
        return;
      case 'blocks':
        c.blocks = new Set(m.names.map((q) => q.toLowerCase()));
        return this.ok(c, m.n);
      case 'say':
        if (!c.room) return this.no(c, m.n, 'not-member', 'not in a room');
        if (!chatLine(m.line)) return this.no(c, m.n, 'bad', 'no such line');
        if (!c.room.say(c, m.line, now)) return this.no(c, m.n, 'chat-fast', 'one line each 2 s, 10 a minute');
        return this.ok(c, m.n);
      case 'lobby.invite':
        return this.invite(c, m, now);
      case 'invite.seen':
        return this.inviteSeen(c, m, now);
      case 'here':
        if (!c.room) return this.no(c, m.n, 'not-member', 'not in a room');
        c.room.here_(c, now);
        return this.ok(c, m.n);
      default:
        return this.lobby(c, m, now);
    }
  }

  /** Whether an address or an identity (`keys`) made as many rooms as it may, this minute or this hour (§11.4). */
  private madeTooMany(keys: readonly string[], now: number): boolean {
    const minute = this.config.get('createMinute');
    const hour = this.config.get('createHour');
    return keys.some((k) => this.madeMinute.count(k, now) >= minute || this.madeHour.count(k, now) >= hour);
  }

  private create(c: Conn, m: ToServer2Of<'room.create'>, now: number): void {
    const who = c.who as Who;
    if (c.room) return this.no(c, m.n, 'in-room', 'already in a room');
    // (one who left too many ranked matches today makes no ranked room for a while: §11.4)
    const stop = m.ranked && who.user ? this.stopped(who.user.id, now) : null;
    if (stop) return this.no(c, m.n, stop.code, stop.message);
    const keys = [`addr:${c.wire.address}`, who.identity.key];
    if (this.closing(now)) return this.no(c, m.n, 'restart', 'the server restarts soon: no new room now');
    if (this.madeTooMany(keys, now)) return this.no(c, m.n, 'flood', 'too many rooms made: wait a moment');
    if (this.rooms.size >= this.config.get('rooms')) return this.no(c, m.n, 'full', 'the server is full');
    // (a ranked room: the preset and the map are the server's, D34 and D35)
    const r = createLobby({ code: this.newCode(), options: m.options, visibility: m.visibility, ranked: m.ranked, ...(m.solo === undefined ? {} : { solo: m.solo }) }, who.identity, now, { seed: this.seed(), ...(m.ranked ? { scenario: this.scenario() } : {}) }, this.lobbyNow());
    if (!r.ok) return this.no(c, m.n, r.code, r.message, r.slot);
    for (const k of keys) {
      this.madeMinute.add(k, now);
      this.madeHour.add(k, now);
    }
    const room = new LobbyRoom(this, r.lobby, c, now);
    this.rooms.set(room.code, room);
    this.ok(c, m.n);
    c.wire.send({ t: 'room', ...room.entry(c) });
  }

  /**
   * Quick Match (§6.2), in one step: the best room of that kind that waits (public, in its lobby, not locked, with an
   * open seat, nobody in it blocked by or blocking this player, not one this player was removed from or left a moment
   * ago): the fullest, then the oldest; ranked: the one whose host's rating is nearest. None: a public room made here,
   * `auto`, with the Quick Match rules (ranked: the preset), this player its host. Either way it ends in a lobby.
   */
  private quick(c: Conn, m: ToServer2Of<'room.quick'>, now: number): void {
    const who = c.who as Who;
    if (c.room) return this.no(c, m.n, 'in-room', 'already in a room');
    if (m.ranked && !mayRank(who.identity)) return this.no(c, m.n, 'room-ranked', 'ranked needs an account with a confirmed email');
    const stop = m.ranked && who.user ? this.stopped(who.user.id, now) : null;
    if (stop) return this.no(c, m.n, stop.code, stop.message);
    const key = who.identity.key;
    const leftMs = this.config.get('quickLeft') * MINUTE;
    const mine = m.ranked && who.user ? this.results.current(who.user.id, 'all', now).rating : 0;
    const found: { room: LobbyRoom; open: number; far: number }[] = [];
    for (const room of this.rooms.values()) {
      const row = room.row();
      if (!row || row.ranked !== m.ranked || room.kicked(key) || room.leftSince(key, now, leftMs) || room.blockedWith(c)) continue;
      const host = m.ranked ? room.hostUser() : null;
      found.push({ room, open: row.players[1] - row.players[0], far: host ? Math.abs(this.results.current(host.id, 'all', now).rating - mine) : 0 });
    }
    found.sort((a, b) => (m.ranked ? a.far - b.far : 0) || a.open - b.open || a.room.madeAt - b.room.madeAt || (a.room.code < b.room.code ? -1 : 1));
    for (const q of found) {
      if (q.room.join(c, now) !== null) continue;
      this.joinedBy(c, q.room.code);
      this.ok(c, m.n);
      c.wire.send({ t: 'room', ...q.room.entry(c) });
      return q.room.catchUp(c);
    }
    const keys = [`addr:${c.wire.address}`, key];
    if (this.closing(now)) return this.no(c, m.n, 'restart', 'the server restarts soon: no new room now');
    if (this.madeTooMany(keys, now)) return this.no(c, m.n, 'flood', 'too many rooms made: wait a moment');
    if (this.rooms.size >= this.config.get('rooms')) return this.no(c, m.n, 'full', 'the server is full');
    // (the map is the server's draw, D16)
    const r = createLobby({ code: this.newCode(), visibility: 'public', ranked: m.ranked, auto: true }, who.identity, now, { seed: this.seed(), scenario: this.scenario() }, this.lobbyNow());
    if (!r.ok) return this.no(c, m.n, r.code, r.message, r.slot);
    for (const k of keys) {
      this.madeMinute.add(k, now);
      this.madeHour.add(k, now);
    }
    const room = new LobbyRoom(this, r.lobby, c, now);
    this.rooms.set(room.code, room);
    this.ok(c, m.n);
    c.wire.send({ t: 'room', ...room.entry(c) });
  }

  private join(c: Conn, m: ToServer2Of<'room.join'>, now: number): void {
    if (c.room) {
      // (the room it is in: told again; another: one room a connection)
      if (c.room.code !== m.code) return this.no(c, m.n, 'in-room', 'already in a room');
      this.ok(c, m.n);
      return c.wire.send({ t: 'room', ...c.room.entry(c) });
    }
    const keys = [`conn:${c.id}`, `addr:${c.wire.address}`];
    if (keys.some((k) => this.joinFails.full(k, now))) return this.no(c, m.n, 'flood', 'too many tries: wait a moment');
    const room = this.rooms.get(m.code);
    const why = room ? room.join(c, now) : ({ code: 'no-room', message: `no room ${m.code}` } as const);
    if (why || !room) {
      for (const k of keys) this.joinFails.add(k, now);
      return this.no(c, m.n, why?.code ?? 'no-room', why?.message ?? '');
    }
    this.joinedBy(c, room.code);
    this.ok(c, m.n);
    c.wire.send({ t: 'room', ...room.entry(c) });
    room.catchUp(c);
  }

  // ---- invites (§7.3) ----

  /**
   * A member invites a friend into its room's lobby: the room's code given to one person, for two minutes. The answer
   * is the same whether the friend is online, appears offline, or takes no invites: `sent`, and then, if nothing comes
   * of it, `expired`: the inviter never learns which. Only friends; one to the same friend for the same room each
   * 30 s; 20 an hour.
   */
  private invite(c: Conn, m: ToServer2Of<'lobby.invite'>, now: number): void {
    const user = c.who?.user;
    const room = c.room;
    if (!user) return this.no(c, m.n, 'guest', 'invites need an account');
    if (!room) return this.no(c, m.n, 'not-member', 'not in a room');
    if (room.state !== 'lobby') return this.no(c, m.n, 'state', 'not in the lobby');
    if (!room.mayInvite(c.member)) return this.no(c, m.n, 'no-invites', 'the host does not let players invite');
    const target = this.store.userByName(m.user);
    const friend = target ? this.store.friendship(user.id, target.id) : null;
    if (!target || friend === null) return this.no(c, m.n, 'not-friend', 'only friends are invited');
    const key = `${user.id}|${target.id}|${room.code}`;
    if (now - (this.invitedAt.get(key) ?? Number.NEGATIVE_INFINITY) < SOCIAL.inviteAgainMs) return this.no(c, m.n, 'invite-fast', 'that friend was invited a moment ago');
    if (this.invitedHour.full(String(user.id), now)) return this.no(c, m.n, 'invite-limit', 'enough invites for this hour');
    this.invitedAt.set(key, now);
    this.invitedHour.add(String(user.id), now);
    const until = now + SOCIAL.inviteMs;
    this.invites = this.invites.filter((q) => !(q.from === user.id && q.to === target.id && q.code === room.code));
    this.invites.push({ from: user.id, to: target.id, friend, code: room.code, until, state: 'sent' });
    this.ok(c, m.n);
    c.wire.send({ t: 'invite.state', friend, state: 'sent' });
    // (it arrives if the friend is there, takes invites, and is not in that room already; appearing offline does not stop it)
    const to = this.byKey.get(accountKey(target.id));
    const row = room.summary();
    const look = (c.who as Who).identity.look;
    if (to && row && to.room !== room && this.social.prefsOf(target.id).invites !== 'nobody' && !this.social.blockedEither(user.id, target.id)) to.wire.send({ t: 'invite', from: { name: user.name, ...(look ? { look } : {}) }, code: room.code, room: row, until });
  }

  /**
   * The invited says its notice was shown, or that it was dismissed (which the inviter sees as `expired`, a silent no).
   * Of one who appears offline the inviter is told neither: the invite stays `sent` till its time is over, as it would
   * for one who is not there (§7.2: invites still arrive, and the choice to appear offline holds).
   */
  private inviteSeen(c: Conn, m: ToServer2Of<'invite.seen'>, now: number): void {
    const user = c.who?.user;
    this.ok(c, m.n);
    if (!user || this.social.prefsOf(user.id).offline) return;
    for (const q of this.invites) if (q.to === user.id && q.code === m.code && now < q.until && (q.state === 'sent' || q.state === 'seen')) this.inviteIs(q, m.how === 'seen' ? 'seen' : 'expired');
    this.invites = this.invites.filter((q) => q.state === 'sent' || q.state === 'seen');
  }

  /** An invite stands otherwise: its sender is told, if it is there. */
  private inviteIs(q: Invite, state: InviteState): void {
    if (q.state === state) return;
    q.state = state;
    this.byKey.get(accountKey(q.from))?.wire.send({ t: 'invite.state', friend: q.friend, state });
  }

  /** A connection entered a room: an invite it had to that room is `joined`. */
  private joinedBy(c: Conn, code: string): void {
    const user = c.who?.user;
    if (!user || this.invites.length === 0) return;
    for (const q of this.invites) if (q.to === user.id && q.code === code) this.inviteIs(q, 'joined');
    this.invites = this.invites.filter((q) => q.state === 'sent' || q.state === 'seen');
  }

  // ---- presence (§7.2) ----

  /** How an account that is connected stands: in the menus, or as its room says. */
  private standing(user: number): Presence {
    const key = accountKey(user);
    return this.roomOf.get(key)?.presenceOf(key) ?? { status: 'online' };
  }

  /**
   * How an account stands, as its friends are told: offline if it chose to appear so, or is not connected (for 10 s
   * after its connection is lost, as it stood); with the days since it was last here, never the hour.
   */
  presenceOf(user: number, now: number): Presence {
    if (!this.social.prefsOf(user).offline) {
      if (this.byKey.has(accountKey(user))) return this.standing(user);
      const gone = this.goneAt.get(user);
      if (gone && now - gone.at < SOCIAL.presenceGraceMs) return gone.was;
    }
    return { status: 'offline', days: this.social.daysSince(user, now) };
  }

  /**
   * Each account that is connected is told how its friends stand: only its friends (the store's list, read now), only
   * what changed since it was last told, at most once each 5 s a friend. A friend that is offline when first looked at
   * is not told (the account's own list, asked over HTTP, says it).
   */
  private pushPresence(now: number): void {
    const known = new Map<number, Presence>();
    for (const c of this.conns.values()) {
      const user = c.who?.user;
      if (!user) continue;
      const friends = this.store.friendsOf(user.id);
      const shown = new Set<number>();
      for (const f of friends) {
        let p = known.get(f.user);
        if (!p) known.set(f.user, (p = this.presenceOf(f.user, now)));
        if (p.status !== 'offline') shown.add(f.user);
        const key = JSON.stringify(p);
        let sent = c.presenceSent.get(f.id);
        if (!sent) c.presenceSent.set(f.id, (sent = { key: p.status === 'offline' ? key : '', at: Number.NEGATIVE_INFINITY }));
        if (sent.key === key || now - sent.at < SOCIAL.presenceEveryMs) continue;
        sent.key = key;
        sent.at = now;
        c.wire.send({ t: 'presence', friend: f.id, p });
      }
      c.friendUsers = shown;
      if (c.presenceSent.size > friends.length) for (const id of [...c.presenceSent.keys()]) if (!friends.some((f) => f.id === id)) c.presenceSent.delete(id);
    }
    for (const [user, gone] of this.goneAt) if (now - gone.at >= SOCIAL.presenceGraceMs) this.goneAt.delete(user);
  }

  private lobby(c: Conn, m: ToServer2, now: number): void {
    const a = actionOf(m);
    if (!a) return this.no(c, m.n, 'bad', 'not understood');
    if (!c.room) return this.no(c, m.n, 'not-member', 'not in a room');
    if (a.t === 'start' && this.matches >= this.config.get('matches')) return this.no(c, m.n, 'full', 'the server is full: try in a moment');
    // (the server restarts too soon for a match: none starts, by Start or by a Quick Match room's last Ready)
    if (this.closing(now) && (a.t === 'start' || (a.t === 'ready' && a.on && c.room.auto))) return this.no(c, m.n, 'restart', 'the server restarts soon: no new match now');
    // (the names a guest gives its bugs pass the word list as every name does, D48)
    if (a.t === 'pick' && a.names !== undefined && !a.names.every((q) => typeof q === 'string' && bugNameOk(q))) return this.no(c, m.n, 'name-refused', `a bug's name: ${NAME_REFUSED}`);
    // (the answer first, then the room as it is now)
    const why = c.room.act(c, a, now, () => this.ok(c, m.n));
    if (why) this.no(c, m.n, why.code, why.message, why.slot);
  }

  // ---- the clock ----

  /** The clock, every tenth of a second or so: connections that said nothing, the pings, the rooms' own clocks. */
  pulse(now = this.clock()): void {
    for (const c of [...this.conns.values()]) {
      if (!c.who && now - c.since >= LIMITS.helloMs) this.bye(c, 'idle', 'no hello', now);
      else if (now - c.heardAt >= LIMITS.silentMs) this.bye(c, 'idle', 'no answer', now);
      else if (now - c.pingAt >= LIMITS.pingMs) {
        c.pingAt = now;
        c.pingN = c.pingN >= N_MOST ? 1 : c.pingN + 1;
        c.wire.send({ t: 'ping', n: c.pingN });
      }
    }
    // (one room's match made a pulse; the room that waited longest for it first)
    this.startedThisPulse = false;
    const rooms = [...this.rooms.values()];
    const due = rooms.filter((r) => r.startDue(now) > 0).sort((a, b) => b.startDue(now) - a.startDue(now));
    for (const r of due) r.pulse(now);
    for (const r of rooms) if (!due.includes(r)) r.pulse(now);
    if (this.drainAt !== null && now >= this.drainAt) this.drainEnd(now);
    // (invites end with their two minutes, or with their room's lobby)
    if (this.invites.length > 0) {
      for (const q of this.invites) {
        const room = this.rooms.get(q.code);
        if (now >= q.until || !room || (room.state !== 'lobby' && room.state !== 'countdown')) this.inviteIs(q, 'expired');
      }
      this.invites = this.invites.filter((q) => q.state === 'sent' || q.state === 'seen');
    }
    if (now - this.presenceAt >= 1000) {
      this.presenceAt = now;
      this.pushPresence(now);
    }
    this.rows = null;
    for (const c of this.conns.values()) if (c.watching) this.pushRooms(c, now);
    this.rows = null;
    if (now - this.sweptAt >= MINUTE) {
      this.sweptAt = now;
      this.madeMinute.sweep(now);
      this.madeHour.sweep(now);
      this.joinFails.sweep(now);
      this.invitedHour.sweep(now);
      for (const [key, at] of this.invitedAt) if (now - at >= SOCIAL.inviteAgainMs) this.invitedAt.delete(key);
      for (const [key, kept] of this.heldGuests) if (now >= kept.until) this.heldGuests.delete(key);
      for (const user of [...this.leaves.keys()]) this.leavesToday(user, now);
    }
  }

  // ---- the list of rooms ----

  /** The public rooms that wait for players in their lobby: the fullest first, then the newest (at most `max`; §6.3). */
  listed(max = 50): RoomRow[] {
    return this.waitingRows().slice(0, max);
  }

  private waitingRows(): RoomRow[] {
    const out: RoomRow[] = [];
    for (const r of this.rooms.values()) {
      const row = r.row();
      if (row) out.push(row);
    }
    const open = (r: RoomRow): number => r.players[1] - r.players[0];
    return out.sort((a, b) => open(a) - open(b) || b.since - a.since || (a.code < b.code ? -1 : 1));
  }

  /** How many connections are on the online side (they said who they are), and how many public rooms wait (D55). */
  counts(): { online: number; waiting: number } {
    let online = 0;
    for (const c of this.conns.values()) if (c.who) online++;
    return { online, waiting: this.waitingRows().length };
  }

  /**
   * Whether a rated opponent is there for an account today (§3.4): someone else online who may play ranked and against
   * whom a match would still be rated. Undefined: not an account that may play ranked, or nobody else of the kind is there.
   */
  private ratedFor(c: Conn, now: number): boolean | undefined {
    const user = c.who?.user;
    if (!user || !c.who || !mayRank(c.who.identity)) return undefined;
    let any = false;
    for (const other of this.conns.values()) {
      const u = other.who?.user;
      if (!u || u.id === user.id || !other.who || !mayRank(other.who.identity)) continue;
      if (this.results.wouldRate(user.id, u.id, now)) return true;
      any = true;
    }
    return any ? false : undefined;
  }

  /**
   * The list of rooms, with how many are online and how many rooms wait, to a connection that watches it: only when it
   * differs from what that connection was last sent, and at most once in a while (§6.3).
   */
  private pushRooms(c: Conn, now: number): void {
    if (!c.who || now - c.roomsAt < LIMITS.roomsEveryMs) return;
    if (!this.rows) {
      const all = this.waitingRows();
      const list = all.slice(0, 50);
      this.rows = { list, waiting: all.length, key: JSON.stringify(list) };
    }
    let online = 0;
    for (const q of this.conns.values()) if (q.who) online++;
    const rated = this.ratedFor(c, now);
    // (the rooms with this account's friends in them come first, then the rest as they were: §6.3; friends who appear offline do not count)
    let list = this.rows.list;
    let order = '';
    if (c.friendUsers.size > 0) {
      const withFriend = (r: RoomRow): boolean => this.rooms.get(r.code)?.memberUsers().some((u) => c.friendUsers.has(u)) ?? false;
      const first = list.filter(withFriend);
      if (first.length > 0) {
        list = [...first, ...list.filter((r) => !first.includes(r))];
        order = list.map((r) => r.code).join(',');
      }
    }
    const key = `${online}|${this.rows.waiting}|${rated}|${order}|${this.rows.key}`;
    if (key === c.roomsKey) return;
    c.roomsKey = key;
    c.roomsAt = now;
    c.wire.send({ t: 'rooms', list, online, waiting: this.rows.waiting, ...(rated === undefined ? {} : { rated }) });
  }

  private newCode(): string {
    for (;;) {
      const b = randomBytes(4);
      const code = [...b].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
      if (!this.rooms.has(code) && !this.taken(code)) return code;
    }
  }
}

/** The number of a message that was not understood, if it has one to answer by. */
function looseN(raw: string): number | undefined {
  if (typeof raw !== 'string' || raw.length > MAX_TO_SERVER) return undefined;
  try {
    const m: unknown = JSON.parse(raw);
    const n = typeof m === 'object' && m !== null ? (m as { n?: unknown }).n : undefined;
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= N_MOST ? n : undefined;
  } catch {
    return undefined;
  }
}
