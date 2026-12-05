import { randomUUID } from 'node:crypto';
import type { Growth } from '../src/game/progress';
import { buildSetup, reduce, startWhy, SYSTEM, viewOf, type Draw, type Identity, type Lobby, type LobbyAction, type LobbyEvent, type LobbyResult, type Refusal } from '../src/net/lobby';
import { ChatLimit } from '../src/net/chat';
import type { ToClient } from '../src/net/protocol';
import type { Result2, RoomRow, RoomState, ToClient2, ToServer2 } from '../src/net/protocol2';
import type { Presence } from '../src/net/social';
import type { Config } from './config';
import { Bucket, LIMITS, ROOM_MS } from './limits';
import { MatchRun } from './matchRun';
import type { HeldMatch, Results } from './results';
import type { Peer, Seat } from './matchRun';
import type { Store, User } from './store';

/** One end of a protocol 2 connection, as the server sees it: what it is sent, how it is closed, where it is from. */
export interface Wire {
  send(m: ToClient2): void;
  close(): void;
  readonly address: string;
}

/** Who a connection is, as the server made it out (never read from a later message). */
export interface Who {
  readonly identity: Identity;
  /** Its account (null: a guest). */
  readonly user: User | null;
}

/** A connection in a room: its wire, who it is, and which member of the room it is. */
export interface RoomConn {
  readonly wire: Wire;
  who: Who | null;
  room: LobbyRoom | null;
  member: number;
  /** The names it blocks, in lower case (the client's own list: a guest's, and the guests an account blocks; an account's blocks of accounts are the store's). */
  blocks: ReadonlySet<string>;
}

/** What a room needs of the server around it. */
export interface RoomHost {
  readonly results: Results;
  readonly store: Store;
  /** The server's settings. */
  readonly config: Config;
  /** The time now (ms). */
  clock(): number;
  /** A seed, drawn by the server (D33). */
  seed(): number;
  /** A map, drawn by the server for a ranked room (D35); `not`: another than this one. */
  scenario(not?: string): string;
  /** Any number: who sits where in a ranked match (D37). */
  seats(): number;
  /** Why an account may not play ranked now (null: it may): it left too many ranked matches today (§11.4). */
  stopped(user: number, now: number): Refusal | null;
  /** An account left a ranked match (it said so, or it was waited for and did not come back). */
  leftRanked(user: number, now: number): void;
  /** A guest played a match to its end: held for the account it may become (D65). */
  holdGuest(key: string, held: HeldMatch, now: number): void;
  log(line: string): void;
  /** A match was made in so many ms (its map generated): what the server measures of itself. */
  made(ms: number): void;
  /**
   * Whether a room whose countdown is over may make its match in this pulse: one a pulse, so that the matches of
   * several rooms that start together are made one after another with the others' messages served between (§11.6:
   * starts are spaced). A room told no asks again at the next pulse, a tenth of a second later.
   */
  mayStart(): boolean;
  /** Whether account `a` blocks account `b` (one way; the store's: §7.4). */
  blocks(a: number, b: number): boolean;
  /** Who an account is now (its levels, names and boons as the store has them). */
  whoOf(user: User): Who;
  /** A member is one no longer (it left, was removed, or is someone else now), or is one now. */
  left(room: LobbyRoom, key: string, conn: RoomConn | null): void;
  entered(room: LobbyRoom, key: string): void;
  /** The room closed. */
  closed(room: LobbyRoom): void;
}

type Ok = Extract<LobbyResult, { ok: true }>;
type Result1 = Extract<ToClient, { t: 'result' }>;
type MatchMessage = Extract<ToServer2, { t: 'inputs' | 'check' | 'hold' | 'loaded' }>;

/** What a member is told as it enters a room (`room`, or inside `welcome`). */
export interface Entered {
  readonly rev: number;
  readonly state: RoomState;
  readonly you: number;
  readonly token: string;
}

/**
 * A room on protocol 2 (docs/ONLINE_PLAN.md, §4 and §10): its lobby (the pure state machine of `net/lobby.ts`, which
 * decides everything), its members' connections, the match being played (a `MatchRun`, a new one for each match) and
 * the room's clocks (the countdown, the results, who is gone, a room left empty or idle). Every request goes through
 * `reduce`; what it gives is told to each member as that member may see it (`viewOf`). The match's setup is built here
 * (`buildSetup`), with the growth and the names the server's own store keeps: nothing of it comes from a client.
 */
export class LobbyRoom {
  readonly code: string;
  lobby: Lobby;
  /** The match being played, or the last one played (null: none yet). */
  run: MatchRun | null = null;
  /** When it was made (ms). */
  readonly madeAt: number;
  /** Each member's connection (those that are there), token, account and address. */
  private readonly conns = new Map<number, RoomConn>();
  private readonly tokens = new Map<number, string>();
  private readonly users = new Map<number, User | null>();
  private readonly addresses = new Map<number, string>();
  /** The run's seats (a team each), which member plays each (null: the computer), and each team's side. */
  private seats: Seat[] = [];
  private seatMembers: (number | null)[] = [];
  private sides: number[] = [];
  /** How often each seat's checkpoints differed from the server's in this match (D36). */
  private differed: number[] = [];
  /** What the run asked for while it was stepping, done once it returns: seats out of step, the match's end. */
  private readonly outOfStep: number[] = [];
  private ending = false;
  /** Each seat's result as the run made it, kept till the room has its next revision to send with it. */
  private readonly held = new Map<number, Result1>();
  /** The last match's result, by member (for one who comes back while the results are up). */
  private readonly lastResults = new Map<number, Result2>();
  /** When each member's connection was lost; since when nobody is connected (null: someone is). */
  private readonly goneAt = new Map<number, number>();
  private emptySince: number | null = null;
  /** When a member last asked anything of the lobby; whether "Is anyone here?" was asked since. */
  private heardAt: number;
  private idleAsked = false;
  /** When the results went up (null: not on them), and when the last match ended (null: everyone is back, or out). */
  private resultsAt: number | null = null;
  private endedAt: number | null = null;
  /** Guests the host removed, by the address they came from (§4.6). */
  private readonly kickedGuests = new Map<string, number>();
  /**
   * The two person-timers (D66; public rooms only, one person at a time, no number shown to anyone): since when Start
   * has been the host's to press, and when the host last did anything; since when each seated player has not been
   * ready in a room that is full; who was asked, and when.
   */
  private startable: number | null = null;
  private readonly actedAt = new Map<number, number>();
  private readonly unready = new Map<number, number>();
  private asked: { member: number; ask: 'host' | 'ready'; at: number } | null = null;
  /** When each identity (by its key) last left the room; each member's chat limits (§4.11). */
  private readonly leftAt = new Map<string, number>();
  private readonly chat = new Map<number, ChatLimit>();

  /** A room, made: `lobby` as `createLobby` gave it, `maker` its first member. */
  constructor(
    private readonly host: RoomHost,
    lobby: Lobby,
    maker: RoomConn,
    now: number,
  ) {
    this.code = lobby.code;
    this.lobby = lobby;
    this.madeAt = now;
    this.heardAt = now;
    this.attach(maker, 0, true);
  }

  // ---- who is in it ----

  /** Made by Quick Match (its last Ready is its Start). */
  get auto(): boolean {
    return this.lobby.auto;
  }

  /** The ticks this match's players may still send (a bucket of ticks, a new one for each match). */
  private pace: Bucket | null = null;

  get state(): Lobby['state'] {
    return this.lobby.state;
  }

  /** How many members are connected. */
  get here(): number {
    return this.conns.size;
  }

  private attach(c: RoomConn, member: number, fresh: boolean): void {
    const who = c.who as Who;
    this.conns.set(member, c);
    c.room = this;
    c.member = member;
    this.users.set(member, who.user);
    this.addresses.set(member, c.wire.address);
    if (fresh) this.tokens.set(member, randomUUID());
    this.goneAt.delete(member);
    this.emptySince = null;
    this.host.entered(this, who.identity.key);
  }

  /** What `c` (a member) is told on entering. */
  entry(c: RoomConn): Entered {
    return { rev: this.lobby.rev, state: viewOf(this.lobby, c.member), you: c.member, token: this.tokens.get(c.member) ?? '' };
  }

  /** The member a token is of (undefined: none). */
  memberByToken(token: string): number | undefined {
    for (const [member, t] of this.tokens) if (t === token) return member;
    return undefined;
  }

  /** The connection of a member, if it is there. */
  connOf(member: number): RoomConn | undefined {
    return this.conns.get(member);
  }

  /** Whether `key` left this room less than `ms` ago (Quick Match does not put it back: §6.2). */
  leftSince(key: string, now: number, ms: number): boolean {
    const at = this.leftAt.get(key);
    return at !== undefined && now - at < ms;
  }

  /** Whether the host removed `key` from this room. */
  kicked(key: string): boolean {
    return this.lobby.kicked.includes(key);
  }

  /** Whether `c` blocks a member of this room, or a member blocks `c`: by account (either way), or by the names a connection blocks. */
  blockedWith(c: RoomConn): boolean {
    const who = c.who as Who;
    const name = who.identity.name.toLowerCase();
    if (this.lobby.members.some((m) => c.blocks.has(m.name.toLowerCase()))) return true;
    for (const other of this.conns.values()) if (other.blocks.has(name)) return true;
    if (who.user) for (const u of this.users.values()) if (u && u.id !== who.user.id && (this.host.blocks(who.user.id, u.id) || this.host.blocks(u.id, who.user.id))) return true;
    return false;
  }

  /** Whether the room's host blocks `who` (then a join by its code is refused as a full room, never as a block: §7.4). */
  private hostBlocks(who: Who): boolean {
    const host = this.lobby.host;
    if (this.conns.get(host)?.blocks.has(who.identity.name.toLowerCase())) return true;
    const user = this.users.get(host);
    return !!user && !!who.user && user.id !== who.user.id && this.host.blocks(user.id, who.user.id);
  }

  /** Whether a member may invite: the host, or anyone if the host lets players invite (§4.3). */
  mayInvite(member: number): boolean {
    return member === this.lobby.host || this.lobby.invites;
  }

  /** The accounts of its members. */
  memberUsers(): number[] {
    return [...this.users.values()].flatMap((u) => (u ? [u.id] : []));
  }

  /**
   * How a member (by its identity's key) stands, as its friends are told (§7.2): in a match, or in a lobby with the map
   * and the seats; the code only where a friend may join from there (a public room, or a `friends` room it hosts).
   */
  presenceOf(key: string): Presence {
    const l = this.lobby;
    if (l.state === 'match') return { status: 'match', ranked: l.ranked, scenario: l.options.scenario };
    const count = (state: string): number => l.slots.filter((s) => s.state === state).length;
    const hosts = l.members.find((m) => m.id === l.host)?.key === key;
    const joinable = l.state === 'lobby' && !l.hostLocked && count('open') > 0 && (l.visibility === 'public' || (l.visibility === 'friends' && hosts));
    return { status: 'lobby', scenario: l.options.scenario, players: [count('player'), count('player') + count('open')], ...(joinable ? { code: l.code } : {}) };
  }

  /** Its host's account (null: a guest, or gone). */
  hostUser(): User | null {
    return this.users.get(this.lobby.host) ?? null;
  }

  /** A member says a quick chat line: everyone connected is told, but those who block it. False: too soon, or too many (§4.11). */
  say(c: RoomConn, line: string, now: number): boolean {
    let limit = this.chat.get(c.member);
    if (!limit) this.chat.set(c.member, (limit = new ChatLimit()));
    if (!limit.take(now)) return false;
    const name = (c.who as Who).identity.name.toLowerCase();
    const user = (c.who as Who).user;
    for (const other of this.conns.values()) {
      if (other !== c && other.blocks.has(name)) continue;
      // (accounts that block each other, either way: neither is shown the other's lines)
      const u = other.who?.user;
      if (other !== c && user && u && (this.host.blocks(user.id, u.id) || this.host.blocks(u.id, user.id))) continue;
      other.wire.send({ t: 'said', member: c.member, line });
    }
    return true;
  }

  /** Whether an identity is a member. */
  has(key: string): boolean {
    return this.lobby.members.some((m) => m.key === key);
  }

  /**
   * A connection joins (a new member), or comes back to the room it is a member of (by its identity). A refusal: why
   * not. Otherwise the others are told, and what it is told itself is `entry`.
   */
  join(c: RoomConn, now: number): Refusal | null {
    const who = c.who as Who;
    const back = this.has(who.identity.key);
    // (guests the host removed who came back from one address with new keys, twice: that address, no more: §4.6)
    if (!back && who.identity.guest && (this.kickedGuests.get(c.wire.address) ?? 0) >= 2) return { ok: false, code: 'kicked', message: 'the host removed you from the room' };
    // (one who left too many ranked matches today plays no ranked for a while: §11.4)
    const stop = !back && this.lobby.ranked && who.user ? this.host.stopped(who.user.id, now) : null;
    if (stop) return stop;
    if (!back && this.hostBlocks(who)) return { ok: false, code: 'room-full', message: 'that room is full' };
    const r = reduce(this.lobby, SYSTEM, { t: 'join', who: who.identity }, now);
    if (!r.ok) return r;
    const member = r.member as number;
    this.attach(c, member, !back);
    if (back) this.backInMatch(member);
    else this.heard(now);
    this.commit(r, now, c);
    return null;
  }

  /** What a member that came back needs beyond the room's state: the match with every input so far, or the last result. */
  catchUp(c: RoomConn): void {
    if (this.state === 'match') {
      this.sendStart(c);
      // (who the match waits for now)
      this.seats.forEach((_, seat) => {
        const until = this.run?.waitingFor(seat) ?? null;
        if (until !== null) c.wire.send({ t: 'waiting', seat, until });
      });
    } else {
      const last = this.lastResults.get(c.member);
      if (last && this.lobby.members.find((m) => m.id === c.member)?.at === 'results') c.wire.send(last);
    }
  }

  /** A member is someone else now (D61): the join's checks again, the seat kept. A refusal: why not. */
  identify(member: number, who: Who, now: number): Refusal | null {
    const was = this.lobby.members.find((m) => m.id === member);
    if (!was) return { ok: false, code: 'not-member', message: 'not a member of this room' };
    // (the join's checks again for who it is now: one the host blocks does not come in by another name, D61)
    if (was.key !== who.identity.key && member !== this.lobby.host && this.hostBlocks(who)) return { ok: false, code: 'room-full', message: 'that room is full' };
    const r = reduce(this.lobby, member, { t: 'identify', who: who.identity }, now);
    if (!r.ok) return r;
    if (was.key !== who.identity.key) {
      this.host.left(this, was.key, null);
      this.host.entered(this, who.identity.key);
    }
    this.users.set(member, who.user);
    this.commit(r, now);
    return null;
  }

  /** A member's connection is gone (not its leaving: its seat is kept). */
  lost(c: RoomConn, now: number): void {
    if (this.conns.get(c.member) !== c) return;
    this.conns.delete(c.member);
    c.room = null;
    this.goneAt.set(c.member, now);
    if (this.conns.size === 0) this.emptySince = now;
    const seat = this.seatMembers.indexOf(c.member);
    if (seat >= 0) this.seats[seat].peer = null;
    const r = reduce(this.lobby, c.member, { t: 'conn', here: false }, now);
    if (r.ok) this.commit(r, now);
  }

  // ---- what its members ask ----

  /** A request of the lobby's, from a member: refused (why), or taken: `taken` is called (the answer goes first), then everyone is told. */
  act(c: RoomConn, action: LobbyAction, now: number, taken: () => void = () => {}): Refusal | null {
    this.heard(now);
    this.actedAt.set(c.member, now);
    if (this.asked?.member === c.member) this.asked = null;
    // (a room turns ranked only if none of its members is stopped from it)
    if (action.t === 'ranked' && action.on && !this.lobby.ranked) {
      for (const m of this.lobby.members) {
        const user = this.users.get(m.id);
        if (user && this.host.stopped(user.id, now)) return { ok: false, code: 'ranked-members', message: 'a member may not play ranked now' };
      }
    }
    const r = reduce(this.lobby, c.member, action, now, this.draw());
    if (!r.ok) return r;
    taken();
    this.commit(r, now);
    return null;
  }

  /** A member answered "Is anyone here?", or did anything at all. */
  heard(now: number): void {
    this.heardAt = now;
    this.idleAsked = false;
  }

  /** A member said it is here (the answer to `away`, or to "Is anyone here?"): its own timer starts again. */
  here_(c: RoomConn, now: number): void {
    this.heard(now);
    this.actedAt.set(c.member, now);
    if (this.unready.has(c.member)) this.unready.set(c.member, now);
    if (this.asked?.member === c.member) this.asked = null;
  }

  /** What the server draws for an action: a seed, and a map (a ranked room's: D35). */
  private draw(another = false): Draw {
    return { seed: this.host.seed(), scenario: this.host.scenario(another ? this.lobby.options.scenario : undefined) };
  }

  /**
   * Whether the next match will be rated, and why not, as the lobby says it before Start (§4.9): against the same
   * player only the first games of a day are. Kept in the room's state whenever who is in it changes.
   */
  private rated(now: number): Lobby['rated'] {
    const l = this.lobby;
    if (!l.ranked) return { on: false };
    const users = l.slots.flatMap((s) => (s.state === 'player' ? [this.users.get(s.member)?.id ?? -1] : []));
    if (users.length === 2 && users[0] >= 0 && users[1] >= 0 && !this.host.results.wouldRate(users[0], users[1], now)) return { on: false, why: 'daily-cap' };
    return { on: true };
  }

  /** The person-timers' own clocks, kept as the room changes (D66). */
  private track(now: number): void {
    const l = this.lobby;
    const inLobby = l.state === 'lobby' && l.closed === null;
    const others = l.slots.some((s) => s.state === 'player' && s.member !== l.host);
    const can = inLobby && l.visibility === 'public' && others && startWhy(l) === null;
    if (!can) this.startable = null;
    else if (this.startable === null) this.startable = now;
    // (a public ranked room that is full: who is seated, not the host, and not ready)
    const full = inLobby && l.visibility === 'public' && l.ranked && l.slots.every((s) => s.state !== 'open');
    const waited = new Set<number>();
    if (full) for (const s of l.slots) if (s.state === 'player' && s.member !== l.host && !s.ready) waited.add(s.member);
    for (const m of [...this.unready.keys()]) if (!waited.has(m)) this.unready.delete(m);
    for (const m of waited) if (!this.unready.has(m)) this.unready.set(m, now);
    const a = this.asked;
    if (a && (a.ask === 'host' ? this.startable === null || l.host !== a.member : !this.unready.has(a.member))) this.asked = null;
  }

  /**
   * The two person-timers (D66, O13): in a public room where everyone else is ready, a host who does nothing is asked
   * once, alone, and then loses the role; in a full public ranked room (which has no kick), a player who is not ready
   * is asked "Still there?", alone, and then moved out. Neither starts a match; neither shows a number to anyone.
   */
  private timers(now: number, system: (a: LobbyAction) => void): void {
    const cfg = this.host.config;
    const answer = cfg.get('awayAnswer') * 1000;
    const a = this.asked;
    if (a) {
      if (now - a.at < answer) return;
      this.asked = null;
      if (a.ask === 'host') {
        this.actedAt.set(a.member, now);
        this.startable = null;
        system({ t: 'pass' });
      } else system({ t: 'remove', member: a.member, why: 'away' });
      return;
    }
    const ask = (member: number, what: 'host' | 'ready'): void => {
      const c = this.conns.get(member);
      // (one whose connection is gone is not asked: the room's other clocks take it)
      if (!c) return;
      this.asked = { member, ask: what, at: now };
      c.wire.send({ t: 'away', ask: what });
    };
    const host = this.lobby.host;
    if (this.startable !== null && now - Math.max(this.startable, this.actedAt.get(host) ?? 0) >= cfg.get('awayHost') * 1000) return ask(host, 'host');
    for (const [member, since] of this.unready) {
      // (only when everyone else is ready, and only one person at a time)
      const others = this.lobby.slots.every((s) => s.state !== 'player' || s.member === member || s.member === host || s.ready);
      if (others && now - since >= cfg.get('awayReady') * 1000) return ask(member, 'ready');
    }
  }

  /** What a member sent that is the match's. */
  hearMatch(c: RoomConn, m: MatchMessage, now: number): void {
    const run = this.run;
    const seat = this.seatMembers.indexOf(c.member);
    if (this.state !== 'match' || !run || seat < 0 || this.seats[seat].peer === null) {
      // (a match that has just ended, by a leave too: what was on its way is nobody's, and nothing to complain of)
      if (m.t === 'inputs' && this.state !== 'results') c.wire.send({ t: 'refused', why: this.state === 'match' ? 'no seat in this match' : 'the match has not started' });
      return;
    }
    if (m.t === 'loaded') run.hear(seat, { t: 'ready' });
    else if (m.t === 'inputs') {
      // (no batch stalls the loop, and the match is stepped no faster than a few times its pace: §11.6)
      const ticks = m.upTo - m.from;
      if (ticks > LIMITS.batchTicks || !this.pace?.takeMany(ticks, now)) return c.wire.send({ t: 'refused', why: 'too many ticks at once' });
      run.hear(seat, { t: 'inputs', from: m.from, upTo: m.upTo, changes: m.changes });
    }
    else if (m.t === 'check') run.hear(seat, { t: 'check', tick: m.tick, digest: m.digest });
    else run.hear(seat, { t: 'hold', why: m.why, left: m.left });
    this.afterRun(now);
  }

  // ---- the room's clocks ----

  /** The clock, every so often. */
  /** For how long its countdown has been over (ms; 0: it is not): the room that waits longest starts first. */
  startDue(now: number): number {
    return this.state === 'countdown' && this.lobby.countdown !== null && now >= this.lobby.countdown ? now - this.lobby.countdown + 1 : 0;
  }

  pulse(now: number): void {
    const closed = (): boolean => this.lobby.closed !== null;
    const system = (a: LobbyAction): void => {
      // (a ranked match: who sits where is drawn as it starts, D37)
      const r = reduce(this.lobby, SYSTEM, a, now, a.t === 'tick' ? { seats: this.host.seats() } : { seed: this.host.seed() });
      if (r.ok) this.commit(r, now);
    };
    if (this.state === 'countdown' && this.lobby.countdown !== null && now >= this.lobby.countdown && this.host.mayStart()) system({ t: 'tick' });
    if (this.state === 'match' && this.run) {
      this.run.pulse(now);
      this.afterRun(now);
    }
    if (this.state === 'results' && this.resultsAt !== null && now - this.resultsAt >= ROOM_MS.results) system({ t: 'lobby' });
    // (not back from the results in time: out of the room)
    if (this.endedAt !== null && this.state !== 'match' && now - this.endedAt >= ROOM_MS.resultsGone) {
      this.endedAt = null;
      for (const m of this.lobby.members) if (m.at === 'results' && !closed()) system({ t: 'remove', member: m.id, why: 'results' });
    }
    if (closed()) return;
    // (nobody connected: the lobby and the results wait a minute; a match is played on by the computer for five)
    if (this.emptySince !== null && now - this.emptySince >= (this.state === 'match' ? ROOM_MS.emptyMatch : ROOM_MS.empty)) return system({ t: 'close', code: 'empty' });
    if (this.state === 'lobby') {
      // (a host gone too long: the role passes to someone who is there, D22)
      const hostGone = this.goneAt.get(this.lobby.host);
      if (hostGone !== undefined && now - hostGone >= ROOM_MS.hostGone && this.conns.size > 0) system({ t: 'pass' });
      // (a member gone too long: its seat opens in a ranked or Quick Match room; in a hosted one the host frees it, §4.8)
      if (this.lobby.ranked || this.lobby.auto) for (const [member, at] of [...this.goneAt]) if (now - at >= ROOM_MS.memberGone && !closed()) system({ t: 'remove', member, why: 'gone' });
      if (closed()) return;
      if (!this.idleAsked && now - this.heardAt >= ROOM_MS.idle) {
        this.idleAsked = true;
        this.all({ t: 'notice', code: 'room-idle', message: 'is anyone here?' });
      } else if (this.idleAsked && now - this.heardAt >= ROOM_MS.idle + ROOM_MS.idleAnswer) return system({ t: 'close', code: 'idle' });
      this.timers(now, system);
    }
  }

  // ---- as the list of rooms shows it ----

  /** Its row (null: not public, not in its lobby, locked, full, or nobody in it). */
  row(): RoomRow | null {
    const l = this.lobby;
    if (l.closed !== null || l.visibility !== 'public' || l.state !== 'lobby' || l.hostLocked || this.conns.size === 0) return null;
    return this.summary(true);
  }

  /** The room in a row's words, for its list or for an invite (which is its code given to one person: §7.3); `open`: only with a seat open. */
  summary(open_ = false): RoomRow | null {
    const l = this.lobby;
    const count = (state: string): number => l.slots.filter((s) => s.state === state).length;
    const open = count('open');
    const host = l.members.find((m) => m.id === l.host);
    if ((open_ && open === 0) || !host) return null;
    const taken = count('player');
    return { code: l.code, host: { name: host.name, ...(host.look ? { look: host.look } : {}) }, scenario: l.options.scenario, mode: 'ffa', players: [taken, taken + open], computers: count('computer'), bugs: l.options.bugs, turnSeconds: l.options.turnSeconds, ranked: l.ranked, since: this.madeAt };
  }

  // ---- inside ----

  private all(m: ToClient2, but?: RoomConn): void {
    for (const c of this.conns.values()) if (c !== but) c.wire.send(m);
  }

  /** The lobby changed: its events done, and every member (but `but`, told otherwise) sent the room as it may see it. */
  private commit(r: Ok, now: number, but?: RoomConn): void {
    const changed = r.lobby !== this.lobby;
    this.lobby = r.lobby;
    // (whether the next match will be rated: said in the room's state, §4.9)
    if (this.lobby.closed === null) {
      const rated = this.rated(now);
      const q = reduce(this.lobby, SYSTEM, { t: 'rated', on: rated.on, ...(rated.why ? { why: rated.why } : {}) }, now);
      if (q.ok) this.lobby = q.lobby;
    }
    this.track(now);
    let what: readonly string[] | undefined;
    let start = false;
    const after: ToClient2[] = [];
    for (const e of r.events) {
      if (e.e === 'changed') what = e.what;
      else if (e.e === 'left') this.memberLeft(e, now);
      else if (e.e === 'countdown') after.push({ t: 'countdown', endsAt: e.endsAt });
      else if (e.e === 'match') start = true;
      else if (e.e === 'lobby') {
        this.resultsAt = null;
        this.heard(now);
      } else if (e.e === 'closed') {
        this.all({ t: 'closed', code: e.code });
        for (const c of this.conns.values()) c.room = null;
        this.conns.clear();
        this.host.closed(this);
        return;
      }
    }
    if (!changed && r.events.length === 0) return;
    for (const c of this.conns.values()) if (c !== but) c.wire.send({ t: 'room.changed', rev: this.lobby.rev, state: viewOf(this.lobby, c.member), ...(what ? { what } : {}) });
    for (const m of after) this.all(m);
    if (start) this.startMatch(now);
    // (a leave that ended the match, D64: its results now)
    if (this.ending) {
      this.ending = false;
      this.matchOver(now);
    }
  }

  private memberLeft(e: Extract<LobbyEvent, { e: 'left' }>, now: number): void {
    const c = this.conns.get(e.member);
    if (c) {
      if (e.why === 'kick') c.wire.send({ t: 'kicked' });
      else if (e.why !== 'leave') c.wire.send({ t: 'notice', code: 'room-left', message: `out of room ${this.code}: ${e.why}` });
      this.conns.delete(e.member);
      c.room = null;
      if (this.conns.size === 0) this.emptySince = now;
    }
    if (e.why === 'kick') {
      const address = this.addresses.get(e.member);
      if (e.key.startsWith('g:') && address !== undefined) this.kickedGuests.set(address, (this.kickedGuests.get(address) ?? 0) + 1);
      this.host.log(`[kick] room ${this.code}: host ${this.lobby.host} removed member ${e.member} (${e.name})`);
    }
    this.host.left(this, e.key, c ?? null);
    this.leftAt.set(e.key, now);
    this.chat.delete(e.member);
    this.tokens.delete(e.member);
    this.users.delete(e.member);
    this.addresses.delete(e.member);
    this.goneAt.delete(e.member);
    this.lastResults.delete(e.member);
    this.actedAt.delete(e.member);
    this.unready.delete(e.member);
    // (out of a match that is on: the computer plays its team from now; a ranked one ends here, and the stayer wins: D64)
    const seat = this.seatMembers.indexOf(e.member);
    if (e.inMatch && seat >= 0 && this.run) {
      this.seats[seat].peer = null;
      this.run.leave(seat);
    }
  }

  /** What the run sends a seat, passed on to its member: a result waits for the room; a desync goes only to the one that differs (D36). */
  private peerOf(seat: number): Peer {
    return {
      send: (m: ToClient): void => {
        if (m.t === 'result') return void this.held.set(seat, m);
        if (m.t === 'desync' && m.seat !== seat) return;
        const member = this.seatMembers[seat];
        const c = member === null ? undefined : this.conns.get(member);
        if (c && (m.t === 'inputs' || m.t === 'held' || m.t === 'standIn' || m.t === 'desync' || m.t === 'goal' || m.t === 'refused')) c.wire.send(m);
      },
    };
  }

  /** The countdown is over: the match is made here, from the lobby alone, and every member told. */
  private startMatch(now: number): void {
    const l = this.lobby;
    const { results, store } = this.host;
    const growths: Record<number, Growth> = {};
    if (l.options.levels) {
      for (const s of l.slots) {
        const user = s.state === 'player' ? this.users.get(s.member) : null;
        if (user) growths[s.member] = results.growthOf(user.id, s.species, undefined, l.ranked);
      }
    }
    try {
      const built = buildSetup(l, { growths });
      if (!built) throw new Error('this lobby makes no match');
      // (an account's bugs take the names its profile has now)
      const teams = built.setup.teams.map((t, i) => {
        const member = built.seats[i];
        const user = member === null ? null : this.users.get(member);
        if (!user) return t;
        const names = (store.profile(user.id).teams[t.species] ?? []).slice(0, t.size);
        const { names: _, ...bare } = t;
        return names.some((n) => n !== '') ? { ...bare, names } : bare;
      });
      const seats = built.seats.map((member, i): Seat => {
        const skill = built.computers[i];
        if (member === null) return { token: '', name: `Computer (${skill ?? 'normal'})`, peer: null, user: null, computer: skill ?? 'normal', sat: 0, made: true };
        const m = l.members.find((q) => q.id === member);
        return { token: this.tokens.get(member) ?? '', name: m?.name ?? '', peer: null, user: this.users.get(member) ?? null, sat: now, made: false };
      });
      this.seats = seats;
      this.seatMembers = [...built.seats];
      this.sides = [...built.sides];
      seats.forEach((s, i) => {
        const member = built.seats[i];
        if (member !== null && this.conns.has(member)) s.peer = this.peerOf(i);
      });
      const t0 = Date.now();
      // (a ranked match is never played against a stand-in: it waits, then ends as a leave, D64)
      const cfg = this.host.config;
      const wait = l.ranked ? { onceMs: cfg.get('rankedWait') * 1000, matchMs: cfg.get('rankedWaitMatch') * 1000, minTurns: cfg.get('rankedMinTurns') } : undefined;
      const run = new MatchRun({ code: this.code, ranked: l.ranked, seats, clock: () => this.host.clock(), ...(wait ? { wait } : {}) }, { ...built.setup, teams }, results);
      this.host.log(`[start] room ${this.code}: ${built.setup.scenario}, ${teams.length} teams${l.ranked ? ', ranked' : ''}, made in ${Date.now() - t0} ms`);
      this.host.made(Date.now() - t0);
      run.onEnd = (): void => void (this.ending = true);
      run.onDesync = (seat): void => void this.outOfStep.push(seat);
      run.onWait = (seat, until): void => this.all({ t: 'waiting', seat, until });
      this.run = run;
      this.pace = new Bucket(LIMITS.ticksPerSecond, LIMITS.ticksBurst, now);
    } catch (e) {
      // (a lobby that makes no match: everyone told, and back to the lobby, which stays open: §12, `broken`)
      const why = e instanceof Error ? e.message : String(e);
      this.host.log(`[broken] room ${this.code}: ${why}`);
      this.seats = [];
      this.seatMembers = [];
      this.all({ t: 'notice', code: 'broken', message: `this match could not be made: ${why}` });
      for (const a of [{ t: 'over' }, { t: 'lobby' }] as const) {
        const r = reduce(this.lobby, SYSTEM, a, now, this.draw());
        if (r.ok) this.commit(r, now);
      }
      return;
    }
    this.differed = this.seats.map(() => 0);
    this.outOfStep.length = 0;
    this.ending = false;
    this.held.clear();
    this.lastResults.clear();
    this.endedAt = null;
    for (const c of this.conns.values()) this.sendStart(c);
  }

  private sendStart(c: RoomConn): void {
    if (!this.run) return;
    const s = this.run.startMessage() as Extract<ToClient, { t: 'start' }>;
    c.wire.send({ t: 'start', setup: s.setup, inputs: s.inputs, known: s.known, seat: this.seatMembers.indexOf(c.member), sides: this.sides });
  }

  /** A member is connected again while its match is on: its seat is its own again, and it loads the match anew. */
  private backInMatch(member: number): void {
    const seat = this.seatMembers.indexOf(member);
    if (this.state !== 'match' || !this.run || seat < 0) return;
    this.seats[seat].peer = this.peerOf(seat);
    this.run.back(seat);
  }

  /** What the run asked for while it stepped. */
  private afterRun(now: number): void {
    const run = this.run;
    if (!run) return;
    for (const seat of this.outOfStep.splice(0)) {
      const n = ++this.differed[seat];
      const member = this.seatMembers[seat];
      this.host.log(`[desync] room ${this.code}: seat ${seat} differs from the server (${n})`);
      const c = member === null ? undefined : this.conns.get(member);
      if (!c || run.over || this.seats[seat].peer === null) continue;
      if (n === 1) {
        // (the first: it starts again from the server's inputs, as one that lost its place)
        run.back(seat);
        this.sendStart(c);
      } else {
        // (again: its seat is taken for gone, and the computer plays it; a ranked match ends as its leave, D36)
        this.seats[seat].peer = null;
        run.leave(seat, 'desync');
      }
    }
    if (this.ending) {
      this.ending = false;
      this.matchOver(now);
    }
  }

  /** The match is over (and kept): the results, the next seed, and every member told. */
  private matchOver(now: number): void {
    const ranked = this.lobby.ranked;
    // (the next match's seed; a ranked room's next map too, another one: D25, D35)
    const r = reduce(this.lobby, SYSTEM, { t: 'over' }, now, this.draw(true));
    if (!r.ok) return;
    this.lobby = r.lobby;
    this.resultsAt = now;
    this.endedAt = now;
    const out = this.run?.outcome ?? null;
    if (out) {
      out.seats.forEach((s, seat) => {
        const member = this.seatMembers[seat];
        const why = out.quit.get(seat);
        // (a ranked match left: it counts for its player's leaves of the day, unless nobody was there at all, §11.4)
        if (ranked && s.user && (why === 'leave' || why === 'gone') && out.rated[seat]?.why !== 'no-result') this.host.leftRanked(s.user.id, now);
        // (a guest who played to the end: its match is held for the account it may become, D65)
        const m = member === null ? undefined : this.lobby.members.find((q) => q.id === member);
        const versus = this.host.results.versusOf(out.seats, seat);
        if (m?.guest && !s.left) this.host.holdGuest(m.key, { species: s.species, scenario: this.run?.setup.scenario ?? '', won: s.place === 1, stats: s.stats, xp: this.host.results.worthOf(s, versus), ...(versus === 'human' ? {} : { computer: true }) }, now);
      });
    }
    // (what the match gave an account, experience and boons, shows in the lobby that comes next)
    for (const m of this.lobby.members) {
      const user = this.users.get(m.id);
      const c = this.conns.get(m.id);
      if (!user || m.guest) continue;
      const fresh = this.host.whoOf(user);
      if (c) c.who = fresh;
      const q = reduce(this.lobby, m.id, { t: 'identify', who: fresh.identity }, now);
      if (q.ok) this.lobby = q.lobby;
    }
    const any = [...this.held.values()][0];
    if (any) {
      for (const m of this.lobby.members) {
        const seat = this.seatMembers.indexOf(m.id);
        const user = this.users.get(m.id);
        const own = this.held.get(seat) ?? { ...any, goals: [] };
        const said: Result2 = {
          ...own,
          players: own.players.map((p) => {
            const end = out?.seats[p.seat];
            const rated = out?.rated[p.seat] ?? { on: false };
            const why = out?.quit.get(p.seat);
            // (a seat nobody has an account for: what its match would give one, D65)
            const would = end && !end.user && !end.left && this.seatMembers[p.seat] !== null && out ? { would: { xp: this.host.results.worthOf(end, this.host.results.versusOf(out.seats, p.seat)) } } : {};
            return { ...p, rated: rated.on, ...(rated.why ? { why: rated.why } : {}), ...(why ? { left: why } : {}), ...would };
          }),
          ended: out?.ended ?? 'over',
          next: this.lobby.rev,
          // (against the computer alone: how much of the day's experience of that kind is had, O7)
          ...(user && out && seat >= 0 && this.host.results.versusOf(out.seats, seat) !== 'human' ? { computer: this.host.results.computerXp(user.id, now) } : {}),
        };
        this.lastResults.set(m.id, said);
        this.conns.get(m.id)?.wire.send(said);
      }
    }
    this.held.clear();
    const rated = this.rated(now);
    const q = reduce(this.lobby, SYSTEM, { t: 'rated', on: rated.on, ...(rated.why ? { why: rated.why } : {}) }, now);
    if (q.ok) this.lobby = q.lobby;
    this.track(now);
    for (const c of this.conns.values()) c.wire.send({ t: 'room.changed', rev: this.lobby.rev, state: viewOf(this.lobby, c.member) });
    // (a ranked match nobody was there to end: no result, and the room closes, §10.8)
    if (ranked && out?.rated.every((x) => x.why === 'no-result')) {
      const c = reduce(this.lobby, SYSTEM, { t: 'close', code: 'empty' }, now);
      if (c.ok) this.commit(c, now);
    }
  }
}
