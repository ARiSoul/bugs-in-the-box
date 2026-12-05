import { classesOf } from '../game/classes';
import { computerGrowth, type Growth } from '../game/progress';
import { SIDES } from '../game/sides';
import { SPECIES } from '../game/species';
import { TUNING } from '../game/tuning';
import { specialsAt } from '../game/weapons';
import type { MatchSetup } from '../sim/record';
import { createRng } from '../terrain/noise';
import { SCENARIOS } from '../terrain/scenarios';
import { BUGS_MOST, SKILL_IDS, TEAMS_LEAST, TEAMS_MOST, TURN_SECONDS, VISIBILITIES, WINDS, type ClosedCode, type CreateOptions, type Look, type OptionsChange, type RoomMember, type RoomOptions, type RoomPhase, type RoomSlot, type RoomState, type Skill, type SlotState, type TeamPick, type ToServer2, type Visibility } from './protocol2';

/**
 * A room's lobby as a state machine (docs/ONLINE_PLAN.md, §4 and §10): who is in the room, who sits where, what each
 * slot plays, the room's options, and every rule of who may change what and when. Pure and deterministic: the state,
 * who acts, the action and the time give the next state, or a refusal with its code. No clock and no chance in here:
 * the time comes in, and so does whatever the server draws (a seed, a map, the seats of a ranked match). The server
 * decides with it; the client asks it why a button would be refused (`whyNot`). One code, one set of tests.
 *
 * The slots are always `TEAMS_MOST`, the closed ones last: a team's place in the match is its slot's index, and its
 * side too (D40).
 */

// ---- the room's settings (the server's; the defaults are the local setup's) ----

/** The rules a match is played by, apart from its map. */
export interface Rules {
  readonly bugs: number;
  readonly turnSeconds: number;
  readonly wind: number;
  readonly boxes: boolean;
  readonly levels: boolean;
}

export interface LobbyConfig {
  /** From Start to the match (D21). */
  readonly countdownMs: number;
  /** A host changes the map or its seed at most once in this long (D53). */
  readonly mapEveryMs: number;
  /** What a room is made with when nothing else is asked. */
  readonly hosted: Rules;
  /** A Quick Match room's (D16; levels off: O18). */
  readonly quick: Rules;
  /** The ranked preset (D34; played level: O2). */
  readonly ranked: Rules;
}

export const DEFAULT_CONFIG: LobbyConfig = {
  countdownMs: 3000,
  mapEveryMs: 2000,
  hosted: { bugs: 3, turnSeconds: 30, wind: 1, boxes: true, levels: true },
  quick: { bugs: 3, turnSeconds: 30, wind: 1, boxes: true, levels: false },
  ranked: { bugs: 3, turnSeconds: 30, wind: 1, boxes: true, levels: false },
};

/** Who acts when it is the server itself (a timer, the match's end). */
export const SYSTEM = -1;

// ---- the state ----

/** Who a member is, as the server knows it (none of it comes from the member's own messages but a guest's name). */
export interface Identity {
  /** What tells it from any other, and stays the same when it comes back (an account, or a guest's key): never shown. */
  readonly key: string;
  readonly name: string;
  readonly guest: boolean;
  /** An account with a confirmed email (ranked needs it). */
  readonly confirmed: boolean;
  readonly look?: Look;
  /** The player level. */
  readonly level?: number;
  /** Its creature levels, by species (none: 1). */
  readonly levels?: Readonly<Record<string, number>>;
  /** The names it gives its bugs, by species (an account's profile). */
  readonly names?: Readonly<Record<string, readonly string[]>>;
  /** Its boons in effect (casual only). */
  readonly boons?: readonly string[];
}

export interface LobbyMember {
  readonly id: number;
  readonly key: string;
  readonly name: string;
  readonly guest: boolean;
  readonly confirmed: boolean;
  readonly look?: Look;
  readonly level?: number;
  readonly levels: Readonly<Record<string, number>>;
  readonly names: Readonly<Record<string, readonly string[]>>;
  readonly boons: readonly string[];
  readonly here: boolean;
  readonly at: RoomMember['at'];
}

export interface LobbySlot {
  readonly state: SlotState;
  /** Who sits here (-1: nobody). */
  readonly member: number;
  /** The computer's skill (null: not the computer's). */
  readonly skill: Skill | null;
  readonly species: string;
  readonly special: string;
  readonly classes: readonly string[];
  readonly ready: boolean;
  readonly warm: boolean;
}

/** A room, whole: what the server keeps. Its members see it through `viewOf`. */
export interface Lobby {
  readonly code: string;
  readonly state: RoomPhase;
  /** Why it closed (null: it is open). A closed room takes nothing. */
  readonly closed: ClosedCode | null;
  /** Grows with every change. */
  readonly rev: number;
  /** The revision its map (scenario and seed) is of, and when a host last changed it. */
  readonly mapRev: number;
  readonly mapAt: number;
  readonly host: number;
  readonly auto: boolean;
  /** A Quick Match room whose player chose to play the computer (D56): it may look for a player again (§3.8). */
  readonly soloed: boolean;
  readonly ranked: boolean;
  /**
   * What the room played before it turned ranked (the map and the rules the ranked preset wrote over): they come back
   * when it turns casual again. Null: it is casual, or it was made ranked (what is there is then its casual start).
   */
  readonly casual: (Rules & { readonly scenario: string }) | null;
  readonly rated: { readonly on: boolean; readonly why?: string };
  readonly visibility: Visibility;
  /** The host locked it (a match locks it by itself: see `viewOf`). */
  readonly hostLocked: boolean;
  readonly invites: boolean;
  readonly options: RoomOptions;
  readonly slots: readonly LobbySlot[];
  readonly members: readonly LobbyMember[];
  /** When the countdown ends (null: none). */
  readonly countdown: number | null;
  readonly nextId: number;
  /** The keys of those the host removed: they may not join again. */
  readonly kicked: readonly string[];
  readonly cfg: LobbyConfig;
}

/** What the server drew, for the actions that need it (absent: what is there stays). */
export interface Draw {
  /** A seed for the map (made, shuffled, the map changed, after a match). */
  readonly seed?: number;
  /** A map (a ranked room's: made, turned ranked, after a match; a Quick Match room's when made). */
  readonly scenario?: string;
  /** Any number: who sits where in a ranked match, as it starts (D37). */
  readonly seats?: number;
}

// ---- actions ----

export type LobbyAction =
  /** Someone enters the room (`who` of `reduce` is not read), or comes back to it (the same key). */
  | { readonly t: 'join'; readonly who: Identity }
  | { readonly t: 'leave' }
  /** Its connection is lost, or back. */
  | { readonly t: 'conn'; readonly here: boolean }
  /** It is someone else now (a guest signed in, an account goes on as a guest: D61). */
  | { readonly t: 'identify'; readonly who: Identity }
  | { readonly t: 'options'; readonly options: OptionsChange }
  | { readonly t: 'shuffle' }
  | { readonly t: 'visibility'; readonly visibility?: Visibility; readonly locked?: boolean; readonly invites?: boolean }
  | { readonly t: 'ranked'; readonly on: boolean }
  | { readonly t: 'slot'; readonly slot: number; readonly set: 'open' | 'closed' | { readonly computer: Skill } }
  | { readonly t: 'sit'; readonly slot: number }
  | { readonly t: 'swap'; readonly a: number; readonly b: number }
  | ({ readonly t: 'pick' } & TeamPick)
  | { readonly t: 'ready'; readonly on: boolean }
  | { readonly t: 'warm'; readonly rev: number }
  | { readonly t: 'start' }
  | { readonly t: 'cancel' }
  | { readonly t: 'kick'; readonly member: number }
  | { readonly t: 'host'; readonly member: number }
  | { readonly t: 'back' }
  | { readonly t: 'solo' }
  | { readonly t: 'casual' }
  /** After "Play the computer now": the room is listed again, a Quick Match room with its seat open (§3.8). */
  | { readonly t: 'again' }
  // the server's own (`who` is SYSTEM)
  /** Time went by: a countdown that is over starts the match. */
  | { readonly t: 'tick' }
  /** The match is over. */
  | { readonly t: 'over' }
  /** Long enough on the results: back to the lobby. */
  | { readonly t: 'lobby' }
  /** A member is taken out (gone too long, away, never back from the results). */
  | { readonly t: 'remove'; readonly member: number; readonly why: 'gone' | 'away' | 'results' }
  /** The host role passes on (its host gone too long, or idle: D22, D66). */
  | { readonly t: 'pass' }
  /** Whether the next match will be rated, and why not (the daily cap: §4.9). */
  | { readonly t: 'rated'; readonly on: boolean; readonly why?: string }
  | { readonly t: 'close'; readonly code: ClosedCode };

export type LobbyCode =
  | 'no-room'
  | 'state'
  | 'not-system'
  | 'not-member'
  | 'not-host'
  | 'not-seated'
  | 'not-yours'
  | 'ranked'
  | 'room-locked'
  | 'room-full'
  | 'room-started'
  | 'room-ranked'
  | 'kicked'
  | 'seated'
  | 'slot'
  | 'teams'
  | 'self'
  | 'member'
  | 'away'
  | 'species'
  | 'special'
  | 'classes'
  | 'option'
  | 'pick-locked'
  | 'flood'
  | 'start-teams'
  | 'start-open'
  | 'start-ready'
  | 'ranked-members'
  | 'ranked-computers'
  | 'ranked-teams'
  | 'ranked-leaves'
  | 'not-alone'
  | 'not-auto'
  | 'friends-guest'
  | 'not-soloed';

/** A refusal: `code` is a fixed word the client words; `message` is English, for logs; `slot`: the one it is about. */
export interface Refusal {
  readonly ok: false;
  readonly code: LobbyCode;
  readonly message: string;
  readonly slot?: number;
}

/** What an action did, beyond the new state: what the server tells, or does next. */
export type LobbyEvent =
  | { readonly e: 'joined'; readonly member: number; readonly back: boolean }
  /** `slot`: the seat it had (-1: none); `inMatch`: its team plays on without it (or the match ends: D64). */
  | { readonly e: 'left'; readonly member: number; readonly key: string; readonly name: string; readonly slot: number; readonly why: 'leave' | 'kick' | 'gone' | 'away' | 'results'; readonly inMatch: boolean }
  | { readonly e: 'host'; readonly member: number }
  | { readonly e: 'renamed'; readonly member: number; readonly was: string }
  /** Which options changed (the line of D11). */
  | { readonly e: 'changed'; readonly what: readonly string[] }
  | { readonly e: 'countdown'; readonly endsAt: number | null }
  /** The match starts: build its setup now (`buildSetup`). */
  | { readonly e: 'match' }
  | { readonly e: 'results' }
  | { readonly e: 'lobby' }
  | { readonly e: 'closed'; readonly code: ClosedCode };

export type LobbyResult = { readonly ok: true; readonly lobby: Lobby; readonly events: readonly LobbyEvent[]; readonly member?: number } | Refusal;

// ---- small things ----

type Mut<T> = { -readonly [K in keyof T]: T[K] };
type DSlot = Mut<LobbySlot>;
type DMember = Mut<LobbyMember>;
interface Draft extends Mut<Omit<Lobby, 'slots' | 'members' | 'options' | 'kicked'>> {
  slots: DSlot[];
  members: DMember[];
  options: Mut<RoomOptions>;
  kicked: string[];
  /** Its map changed in this action. */
  mapChanged: boolean;
}

const no = (code: LobbyCode, message: string, slot?: number): Refusal => (slot === undefined ? { ok: false, code, message } : { ok: false, code, message, slot });
const isInt = (v: unknown, least: number, most: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= least && v <= most;
const SPECIES_IDS: readonly string[] = SPECIES.map((s) => s.id);
const knownScenario = (id: unknown): id is string => typeof id === 'string' && SCENARIOS.some((s) => s.id === id);
const uint = (n: number): number => n >>> 0;

/** A squad nobody picked, a player's or the computer's: its species' classes in turn, the other ones first (as locally: each bug of three a different class). */
export function defaultSquad(species: string, size: number): string[] {
  const list = classesOf(species).map((q) => q.id);
  if (list.length === 0) return [];
  return Array.from({ length: size }, (_, k) => list[(k + 1) % list.length]);
}

const draft = (l: Lobby): Draft => ({
  ...l,
  rated: { ...l.rated },
  options: { ...l.options },
  slots: l.slots.map((s) => ({ ...s, classes: [...s.classes] })),
  members: l.members.map((m) => ({ ...m })),
  kicked: [...l.kicked],
  mapChanged: false,
});

const seatOf = (l: { readonly slots: readonly LobbySlot[] }, member: number): number => l.slots.findIndex((s) => s.state === 'player' && s.member === member);
const teamsOf = (l: { readonly slots: readonly { readonly state: SlotState }[] }): number => l.slots.filter((s) => s.state !== 'closed').length;

/** The creature level a member plays a species at (a guest: 1). */
const memberLevel = (m: LobbyMember | undefined, species: string): number => (m && !m.guest ? Math.max(1, m.levels[species] ?? 1) : 1);

/**
 * The creature level a slot plays at: with levels off, none (every special is open); a player's own with its
 * species; the computer's, as high as the highest player's in the room (as locally).
 */
export function slotLevel(l: Pick<Lobby, 'options' | 'slots' | 'members'>, slot: number): number {
  if (!l.options.levels) return Infinity;
  const s = l.slots[slot];
  if (s.state === 'player') return memberLevel(l.members.find((m) => m.id === s.member), s.species);
  let most = 1;
  for (const q of l.slots) if (q.state === 'player') most = Math.max(most, memberLevel(l.members.find((m) => m.id === q.member), q.species));
  return most;
}

/** Every slot plays something its species has: as many classes as bugs, a special open at its level. */
function fix(d: Draft): void {
  for (let i = 0; i < d.slots.length; i++) {
    const s = d.slots[i];
    // (a slot whose pick is hidden from this side: left as it is)
    if (!SPECIES_IDS.includes(s.species)) continue;
    const own = classesOf(s.species).map((q) => q.id);
    const fresh = defaultSquad(s.species, d.options.bugs);
    s.classes = Array.from({ length: d.options.bugs }, (_, k) => (own.includes(s.classes[k]) ? s.classes[k] : fresh[k]));
    const open = specialsAt(s.species, slotLevel(d, i)).map((w) => w.id);
    if (!open.includes(s.special)) s.special = open[0] ?? '';
    if (s.state !== 'player') {
      s.member = -1;
      s.ready = false;
      s.warm = false;
    }
    if (s.state !== 'computer') s.skill = null;
  }
}

const unreadyAll = (d: Draft): void => {
  for (const s of d.slots) s.ready = false;
};

function cancelCountdown(d: Draft, events: LobbyEvent[]): void {
  if (d.state !== 'countdown') return;
  d.state = 'lobby';
  d.countdown = null;
  events.push({ e: 'countdown', endsAt: null });
}

function beginCountdown(d: Draft, now: number, events: LobbyEvent[]): void {
  d.state = 'countdown';
  d.countdown = now + d.cfg.countdownMs;
  events.push({ e: 'countdown', endsAt: d.countdown });
}

/** A new map or seed: nobody has it warm yet. */
function newMap(d: Draft, now: number, byHost: boolean): void {
  d.mapChanged = true;
  if (byHost) d.mapAt = now;
  for (const s of d.slots) s.warm = false;
}

/** The host role goes to the member who has been here longest, those connected first, accounts before guests (D22). */
function passHost(d: Draft, events: LobbyEvent[]): boolean {
  const next = d.members
    .filter((m) => m.id !== d.host)
    .sort((a, b) => Number(b.here) - Number(a.here) || Number(a.guest) - Number(b.guest) || a.id - b.id)[0];
  if (!next) return false;
  // (who must be ready changes with the host: a countdown does not survive it)
  cancelCountdown(d, events);
  d.host = next.id;
  events.push({ e: 'host', member: next.id });
  return true;
}

function removeMember(d: Draft, id: number, why: Extract<LobbyEvent, { e: 'left' }>['why'], events: LobbyEvent[]): void {
  const m = d.members.find((q) => q.id === id) as DMember;
  const slot = seatOf(d, id);
  if (slot >= 0) {
    const s = d.slots[slot];
    s.state = 'open';
    s.member = -1;
    s.ready = false;
    s.warm = false;
    cancelCountdown(d, events);
  }
  events.push({ e: 'left', member: id, key: m.key, name: m.name, slot, why, inMatch: slot >= 0 && d.state === 'match' });
  if (d.members.length === 1) {
    d.members = [];
    d.closed = 'empty';
    d.countdown = null;
    events.push({ e: 'closed', code: 'empty' });
    return;
  }
  if (d.host === id) passHost(d, events);
  d.members = d.members.filter((q) => q.id !== id);
}

/** Why Start would be refused (null: it would not): D13. The host's own seat needs no Ready (D19). */
export interface StartWhy {
  readonly code: 'start-teams' | 'start-open' | 'start-ready';
  /** The slot that is in the way. */
  readonly slot?: number;
}
export function startWhy(l: { readonly host: number; readonly slots: readonly { readonly state: SlotState; readonly ready: boolean; readonly member?: number }[] }, everyone = false): StartWhy | null {
  if (teamsOf(l) < TEAMS_LEAST) return { code: 'start-teams' };
  const open = l.slots.findIndex((s) => s.state === 'open');
  if (open >= 0) return { code: 'start-open', slot: open };
  const waiting = l.slots.findIndex((s) => s.state === 'player' && !s.ready && (everyone || s.member !== l.host));
  return waiting >= 0 ? { code: 'start-ready', slot: waiting } : null;
}

const START_TEXT: Readonly<Record<StartWhy['code'], string>> = {
  'start-teams': 'a match needs two teams',
  'start-open': 'a seat is empty: close it, or give it to the computer',
  'start-ready': 'a player is not ready',
};

function member(who: Identity, id: number): DMember {
  return {
    id,
    key: who.key,
    name: who.name,
    guest: who.guest,
    confirmed: !who.guest && who.confirmed,
    ...(who.look ? { look: who.look } : {}),
    ...(who.level === undefined ? {} : { level: who.level }),
    levels: who.guest ? {} : { ...who.levels },
    names: { ...who.names },
    boons: who.guest ? [] : [...(who.boons ?? [])],
    here: true,
    at: 'lobby',
  };
}

export const mayRank = (m: { readonly guest: boolean; readonly confirmed: boolean }): boolean => !m.guest && m.confirmed;

function applyRules(d: Draft, r: Rules): string[] {
  const what: string[] = [];
  for (const k of ['bugs', 'turnSeconds', 'wind', 'boxes', 'levels'] as const) {
    if (d.options[k] === r[k]) continue;
    (d.options as Record<string, unknown>)[k] = r[k];
    what.push(k);
  }
  return what;
}

/**
 * A ranked room turns casual: the map and the rules it had before it turned ranked come back (a new seed for a map
 * that changes). A room made ranked has none: what it plays stays, as its casual start. What changed, by name.
 */
function backToCasual(d: Draft, now: number, draw: Draw): string[] {
  const was = d.casual;
  d.casual = null;
  if (!was) return [];
  const what = applyRules(d, was);
  if (knownScenario(was.scenario) && was.scenario !== d.options.scenario) {
    d.options.scenario = was.scenario;
    d.options.seed = uint(draw.seed ?? d.options.seed);
    newMap(d, now, false);
    what.push('scenario');
  }
  return what;
}

// ---- making a room ----

/** What a room is made with (`room.create`, or Quick Match: `auto`). */
export interface NewRoom {
  readonly code: string;
  readonly options?: CreateOptions;
  readonly visibility?: Visibility;
  readonly ranked?: boolean;
  /** Made by Quick Match. */
  readonly auto?: boolean;
  /** A solo room: the computer, at this skill, on every other seat. */
  readonly solo?: Skill;
}

/** A room, made: its maker its host, in the first seat. Ranked: the preset, two teams, the map the server drew. */
export function createLobby(room: NewRoom, host: Identity, now: number, draw: Draw = {}, cfg: LobbyConfig = DEFAULT_CONFIG): LobbyResult {
  const ranked = room.ranked === true;
  if (ranked && !mayRank(host)) return no('room-ranked', 'ranked needs an account with a confirmed email');
  if (ranked && room.solo !== undefined) return no('ranked-computers', 'no computers in a ranked room');
  const auto = room.auto === true;
  const asked = ranked ? {} : (room.options ?? {});
  const base = ranked ? cfg.ranked : auto ? cfg.quick : cfg.hosted;
  const options: RoomOptions = {
    scenario: !ranked && knownScenario(asked.scenario) ? asked.scenario : knownScenario(draw.scenario) ? draw.scenario : SCENARIOS[0].id,
    seed: uint(draw.seed ?? 0),
    bugs: asked.bugs ?? base.bugs,
    turnSeconds: asked.turnSeconds ?? base.turnSeconds,
    wind: asked.wind ?? base.wind,
    boxes: asked.boxes ?? base.boxes,
    levels: asked.levels ?? base.levels,
  };
  if (!isInt(options.bugs, 1, BUGS_MOST) || !TURN_SECONDS.includes(options.turnSeconds) || !WINDS.includes(options.wind) || typeof options.boxes !== 'boolean' || typeof options.levels !== 'boolean') return no('option', 'an option out of its list');
  const teams = ranked ? TEAMS_LEAST : (asked.teams ?? TEAMS_LEAST);
  if (!isInt(teams, TEAMS_LEAST, TEAMS_MOST)) return no('teams', `a room has ${TEAMS_LEAST} to ${TEAMS_MOST} teams`);
  if (room.visibility !== undefined && !VISIBILITIES.includes(room.visibility)) return no('option', 'no such visibility');
  // (a guest has no friends: a room for them needs an account, §11.2)
  if (room.visibility === 'friends' && host.guest) return no('friends-guest', 'a room for friends needs an account');
  if (room.solo !== undefined && !SKILL_IDS.includes(room.solo)) return no('option', 'no such skill');
  const d: Draft = {
    code: room.code,
    state: 'lobby',
    closed: null,
    rev: 0,
    mapRev: 1,
    mapAt: now - cfg.mapEveryMs,
    host: 0,
    auto,
    soloed: false,
    ranked,
    casual: null,
    rated: { on: ranked },
    visibility: room.solo !== undefined ? 'private' : (room.visibility ?? 'public'),
    hostLocked: false,
    invites: true,
    options,
    slots: Array.from({ length: TEAMS_MOST }, (_, i): DSlot => ({
      state: i === 0 ? 'player' : i >= teams ? 'closed' : room.solo !== undefined ? 'computer' : 'open',
      member: i === 0 ? 0 : -1,
      skill: i > 0 && i < teams && room.solo !== undefined ? room.solo : null,
      species: SPECIES[i % SPECIES.length].id,
      special: '',
      classes: [],
      ready: false,
      warm: false,
    })),
    members: [member(host, 0)],
    countdown: null,
    nextId: 1,
    kicked: [],
    cfg,
    mapChanged: false,
  };
  fix(d);
  d.rev = 1;
  return { ok: true, lobby: seal(d), events: [{ e: 'joined', member: 0, back: false }], member: 0 };
}

function seal(d: Draft): Lobby {
  const { mapChanged: _, ...l } = d;
  return l;
}

// ---- the reducer ----

/** A handler's answer: it changed the room, it changed nothing (and that is fine), or it is refused. */
type Done = boolean | Refusal;

/**
 * The room after `who` (a member's id, or SYSTEM) did `action` at `now` (ms, the server's clock), or why not. It never
 * throws and never changes `lobby`. `draw`: what the server drew, for the actions that take a seed, a map or seats.
 */
export function reduce(lobby: Lobby, who: number, action: LobbyAction, now: number, draw: Draw = {}): LobbyResult {
  if (lobby.closed !== null) return no('no-room', 'the room is closed');
  const d = draft(lobby);
  const events: LobbyEvent[] = [];
  let joined: number | undefined;
  const me = d.members.find((m) => m.id === who);
  const seat = me ? seatOf(d, me.id) : -1;
  const isHost = me !== undefined && d.host === me.id;
  const inLobby = d.state === 'lobby';

  const run = (): Done => {
    const a = action;
    switch (a.t) {
      // ---- the server's own ----
      case 'tick':
      case 'over':
      case 'lobby':
      case 'remove':
      case 'pass':
      case 'rated':
      case 'close':
        if (who !== SYSTEM) return no('not-system', 'only the server does that');
        return system(a);
      case 'join':
        return join(a.who);
      default:
        break;
    }
    if (!me) return no('not-member', 'not a member of this room');
    switch (a.t) {
      case 'leave':
        removeMember(d, me.id, 'leave', events);
        return true;
      case 'conn': {
        if (me.here === a.here) return false;
        me.here = a.here;
        // (gone: not ready, so that a match cannot start on someone who is not there: §10.7)
        if (!a.here && seat >= 0 && (inLobby || d.state === 'countdown')) {
          d.slots[seat].ready = false;
          cancelCountdown(d, events);
        }
        return true;
      }
      case 'identify': {
        const to = a.who;
        if (d.members.some((m) => m.id !== me.id && m.key === to.key)) return no('seated', 'that account is in this room already');
        if (d.kicked.includes(to.key)) return no('kicked', 'that account was removed from this room');
        if (d.ranked && !mayRank(to)) return no('room-ranked', 'a ranked room needs an account with a confirmed email');
        const was = me.name;
        Object.assign(me, member(to, me.id), { here: me.here, at: me.at });
        if (!to.look) delete me.look;
        if (to.level === undefined) delete me.level;
        if (seat >= 0 && (inLobby || d.state === 'countdown')) {
          d.slots[seat].ready = false;
          cancelCountdown(d, events);
        }
        events.push({ e: 'renamed', member: me.id, was });
        return true;
      }
      case 'options': {
        if (!isHost) return no('not-host', 'only the host changes the options');
        if (!inLobby) return no('state', 'the options change only in the lobby');
        if (d.ranked) return no('ranked', 'a ranked room plays the ranked rules');
        const o = a.options;
        if (o.scenario !== undefined && !knownScenario(o.scenario)) return no('option', 'no such map');
        if (o.bugs !== undefined && !isInt(o.bugs, 1, BUGS_MOST)) return no('option', 'bugs a team out of range');
        if (o.turnSeconds !== undefined && !TURN_SECONDS.includes(o.turnSeconds)) return no('option', 'no such turn time');
        if (o.wind !== undefined && !WINDS.includes(o.wind)) return no('option', 'no such wind');
        if ((o.boxes !== undefined && typeof o.boxes !== 'boolean') || (o.levels !== undefined && typeof o.levels !== 'boolean')) return no('option', 'not on or off');
        const what: string[] = [];
        for (const k of ['scenario', 'bugs', 'turnSeconds', 'wind', 'boxes', 'levels'] as const) if (o[k] !== undefined && o[k] !== d.options[k]) what.push(k);
        if (what.length === 0) return false;
        if (what.includes('scenario')) {
          if (now - d.mapAt < d.cfg.mapEveryMs) return no('flood', 'the map was changed a moment ago');
          // (another map: another seed, the server's)
          d.options.seed = uint(draw.seed ?? d.options.seed);
          newMap(d, now, true);
        }
        for (const k of what) (d.options as Record<string, unknown>)[k] = o[k as keyof OptionsChange];
        unreadyAll(d);
        d.auto = false;
        events.push({ e: 'changed', what });
        return true;
      }
      case 'shuffle':
        if (!isHost) return no('not-host', 'only the host shuffles the map');
        if (!inLobby) return no('state', 'the map changes only in the lobby');
        if (d.ranked) return no('ranked', 'a ranked room plays the map the server drew');
        if (now - d.mapAt < d.cfg.mapEveryMs) return no('flood', 'the map was changed a moment ago');
        d.options.seed = uint(draw.seed ?? d.options.seed);
        newMap(d, now, true);
        unreadyAll(d);
        events.push({ e: 'changed', what: ['seed'] });
        return true;
      case 'visibility': {
        if (!isHost) return no('not-host', 'only the host says who may join');
        if (!inLobby) return no('state', 'who may join changes only in the lobby');
        if (a.visibility !== undefined && !VISIBILITIES.includes(a.visibility)) return no('option', 'no such visibility');
        if (a.visibility === 'friends' && d.visibility !== 'friends' && me.guest) return no('friends-guest', 'a room for friends needs an account');
        const v = a.visibility ?? d.visibility;
        const locked = a.locked ?? d.hostLocked;
        const invites = a.invites ?? d.invites;
        if (v === d.visibility && locked === d.hostLocked && invites === d.invites) return false;
        d.visibility = v;
        d.hostLocked = locked;
        d.invites = invites;
        return true;
      }
      case 'ranked': {
        if (!isHost) return no('not-host', 'only the host makes the room ranked');
        if (!inLobby) return no('state', 'the room changes only in the lobby');
        if (a.on === d.ranked) return false;
        const what = ['ranked'];
        if (a.on) {
          if (d.slots.some((s) => s.state === 'computer')) return no('ranked-computers', 'no computers in a ranked room');
          if (teamsOf(d) !== TEAMS_LEAST) return no('ranked-teams', 'a ranked room has two teams');
          if (!d.members.every(mayRank)) return no('ranked-members', 'every member needs an account with a confirmed email');
          const o = d.options;
          d.casual = { scenario: o.scenario, bugs: o.bugs, turnSeconds: o.turnSeconds, wind: o.wind, boxes: o.boxes, levels: o.levels };
          what.push(...applyRules(d, d.cfg.ranked));
          // (the map is the server's too: D35)
          const sc = knownScenario(draw.scenario) ? draw.scenario : d.options.scenario;
          if (sc !== d.options.scenario) what.push('scenario');
          d.options.scenario = sc;
          d.options.seed = uint(draw.seed ?? d.options.seed);
          newMap(d, now, false);
        } else what.push(...backToCasual(d, now, draw));
        d.ranked = a.on;
        d.rated = { on: a.on };
        unreadyAll(d);
        events.push({ e: 'changed', what });
        return true;
      }
      case 'slot': {
        if (!isHost) return no('not-host', 'only the host changes the seats');
        if (!inLobby) return no('state', 'the seats change only in the lobby');
        if (d.ranked) return no('ranked', 'a ranked room has two seats, for two players');
        if (!isInt(a.slot, 0, d.slots.length - 1)) return no('slot', 'no such seat');
        const computer = typeof a.set === 'object' && a.set !== null ? a.set.computer : null;
        if (a.set !== 'open' && a.set !== 'closed' && !SKILL_IDS.includes(computer as Skill)) return no('option', 'no such skill');
        let i = a.slot;
        if (d.slots[i].state === 'player') return no('seated', 'a player sits there: remove them first', i);
        const before = teamsOf(d);
        if (a.set === 'closed') {
          if (d.slots[i].state === 'closed') return false;
          if (before <= TEAMS_LEAST) return no('teams', 'at least two seats stay in the match');
          // (the closed ones are last: those after it move up a place)
          const [s] = d.slots.splice(i, 1);
          d.slots.push({ ...s, state: 'closed', member: -1, skill: null, ready: false, warm: false });
        } else {
          // (a closed seat that opens is the first of them: they are all the same)
          if (d.slots[i].state === 'closed') i = d.slots.findIndex((s) => s.state === 'closed');
          const s = d.slots[i];
          if (computer === null) {
            if (s.state === 'open') return false;
            s.state = 'open';
          } else {
            if (s.state === 'computer' && s.skill === computer) return false;
            // (a computer nobody picked for takes a mix of its species' classes)
            if (s.state !== 'computer') s.classes = defaultSquad(s.species, d.options.bugs);
            s.state = 'computer';
            s.skill = computer;
          }
        }
        unreadyAll(d);
        d.auto = false;
        events.push({ e: 'changed', what: [teamsOf(d) === before ? 'slot' : 'teams'] });
        return true;
      }
      case 'sit': {
        if (!inLobby) return no('state', 'seats are taken only in the lobby');
        if (!isInt(a.slot, 0, d.slots.length - 1) || d.slots[a.slot].state !== 'open') return no('slot', 'that seat is not open');
        const to = d.slots[a.slot];
        if (seat >= 0) {
          // (its team goes with it)
          const from = d.slots[seat];
          const kept = { species: to.species, special: to.special, classes: to.classes };
          Object.assign(to, { species: from.species, special: from.special, classes: from.classes, warm: from.warm });
          Object.assign(from, kept, { state: 'open', member: -1, ready: false, warm: false });
        }
        to.state = 'player';
        to.member = me.id;
        to.ready = false;
        return true;
      }
      case 'swap': {
        if (!isHost) return no('not-host', 'only the host swaps seats');
        if (!inLobby) return no('state', 'seats are swapped only in the lobby');
        if (d.ranked) return no('ranked', 'no swap of seats in a ranked room');
        if (!isInt(a.a, 0, d.slots.length - 1) || !isInt(a.b, 0, d.slots.length - 1) || a.a === a.b) return no('slot', 'no such seats');
        if (d.slots[a.a].state === 'closed' || d.slots[a.b].state === 'closed') return no('slot', 'a closed seat is not in the match');
        const x = d.slots[a.a];
        d.slots[a.a] = { ...d.slots[a.b], ready: false };
        d.slots[a.b] = { ...x, ready: false };
        return true;
      }
      case 'pick': {
        if (!inLobby) return no('state', 'picks change only in the lobby');
        const i = a.slot ?? seat;
        if (i < 0) return no('not-seated', 'no seat to pick for');
        if (!isInt(i, 0, d.slots.length - 1)) return no('slot', 'no such seat');
        const s = d.slots[i];
        const mine = s.state === 'player' && s.member === me.id;
        if (!mine && !(s.state === 'computer' && isHost)) return no('not-yours', 'each player picks its own team; the host picks the computer\'s', i);
        // (ranked: a pick locks at Ready, D62)
        if (d.ranked && s.ready) return no('pick-locked', 'the pick is locked: take Ready back first', i);
        const before = JSON.stringify([s.species, s.special, s.classes]);
        if (a.species !== undefined && a.species !== s.species) {
          if (!SPECIES_IDS.includes(a.species)) return no('species', 'no such creature');
          s.species = a.species;
          s.special = '';
          s.classes = defaultSquad(s.species, d.options.bugs);
        }
        if (a.classes !== undefined) {
          const own = classesOf(s.species).map((q) => q.id);
          if (!Array.isArray(a.classes) || a.classes.length !== d.options.bugs || !a.classes.every((q) => own.includes(q))) return no('classes', 'a class of its creature for each of its bugs', i);
          s.classes = [...a.classes];
        }
        const open = specialsAt(s.species, slotLevel(d, i)).map((w) => w.id);
        if (a.special !== undefined) {
          if (!open.includes(a.special)) return no('special', 'not a special its creature has at the level it plays at', i);
          s.special = a.special;
        } else if (!open.includes(s.special)) s.special = open[0] ?? '';
        let named = false;
        // (a guest names its bugs here; an account's names are its profile's: D31)
        if (a.names !== undefined && mine && me.guest) {
          const names = a.names.slice(0, BUGS_MOST).map((n) => String(n));
          named = JSON.stringify(me.names[s.species] ?? []) !== JSON.stringify(names);
          me.names = { ...me.names, [s.species]: names };
        }
        if (JSON.stringify([s.species, s.special, s.classes]) === before) return named;
        // (a changed pick takes Ready back: D20)
        s.ready = false;
        return true;
      }
      case 'ready': {
        if (seat < 0) return no('not-seated', 'only a seated player is ready');
        const s = d.slots[seat];
        if (a.on) {
          if (!inLobby) return no('state', 'Ready is pressed in the lobby');
          if (!me.here) return no('away', 'not connected');
          if (s.ready) return false;
          s.ready = true;
          // (a Quick Match room: the last Ready is its Start, D16)
          if (d.auto && startWhy(d, true) === null) beginCountdown(d, now, events);
          return true;
        }
        if (!inLobby && d.state !== 'countdown') return no('state', 'Ready is taken back before the match');
        if (!s.ready && d.state !== 'countdown') return false;
        s.ready = false;
        // ("wait": D21)
        cancelCountdown(d, events);
        return true;
      }
      case 'warm': {
        if (seat < 0 || d.slots[seat].warm || !isInt(a.rev, d.mapRev, d.rev)) return false;
        d.slots[seat].warm = true;
        return true;
      }
      case 'start': {
        if (!isHost) return no('not-host', 'only the host starts the match');
        if (!inLobby) return no('state', 'a match starts from the lobby');
        const why = startWhy(d);
        if (why) return no(why.code, START_TEXT[why.code], why.slot);
        beginCountdown(d, now, events);
        return true;
      }
      case 'cancel':
        if (!isHost) return no('not-host', 'only the host cancels the countdown');
        if (d.state !== 'countdown') return no('state', 'no countdown to cancel');
        // (a Quick Match room: its host's Ready was its Start)
        if (d.auto && seat >= 0) d.slots[seat].ready = false;
        cancelCountdown(d, events);
        return true;
      case 'kick': {
        if (!isHost) return no('not-host', 'only the host removes a member');
        if (!inLobby) return no('state', 'a member is removed only in the lobby');
        if (d.ranked) return no('ranked', 'no kick in a ranked room');
        if (a.member === me.id) return no('self', 'the host cannot remove itself');
        const m = d.members.find((q) => q.id === a.member);
        if (!m) return no('member', 'no such member');
        d.kicked.push(m.key);
        removeMember(d, m.id, 'kick', events);
        return true;
      }
      case 'host': {
        if (!isHost) return no('not-host', 'only the host passes the role on');
        if (a.member === me.id) return no('self', 'the host already');
        const m = d.members.find((q) => q.id === a.member);
        if (!m) return no('member', 'no such member');
        if (!m.here) return no('away', 'that member is not connected');
        cancelCountdown(d, events);
        d.host = m.id;
        events.push({ e: 'host', member: m.id });
        return true;
      }
      case 'back':
        if (d.state === 'match') return no('state', 'the match is on');
        if (me.at === 'lobby' && d.state !== 'results') return false;
        me.at = 'lobby';
        // (the first member back takes the room to its lobby: §10.1)
        if (d.state === 'results') toLobby();
        return true;
      case 'solo': {
        if (!inLobby) return no('state', 'only in the lobby');
        if (!d.auto || d.ranked) return no('not-auto', 'only in a casual Quick Match room');
        if (d.members.length !== 1) return no('not-alone', 'someone else is here');
        // (D56: the open seat is the computer's, the room private, and it starts)
        for (const s of d.slots) {
          if (s.state !== 'open') continue;
          s.state = 'computer';
          s.skill = 'normal';
          s.classes = defaultSquad(s.species, d.options.bugs);
        }
        d.visibility = 'private';
        d.auto = false;
        d.soloed = true;
        beginCountdown(d, now, events);
        return true;
      }
      case 'again': {
        if (!isHost) return no('not-host', 'only the host looks for a player again');
        if (!d.soloed) return no('not-soloed', 'only after Play the computer now');
        if (d.state !== 'lobby' && d.state !== 'results') return no('state', 'not while a match is on');
        // (§3.8: public and a Quick Match room again, the computer's seat open, the rules it was made with)
        if (d.state === 'results') {
          me.at = 'lobby';
          toLobby();
        }
        for (const s of d.slots) if (s.state === 'computer') s.state = 'open';
        d.visibility = 'public';
        d.hostLocked = false;
        applyRules(d, d.cfg.quick);
        unreadyAll(d);
        d.auto = true;
        d.soloed = false;
        events.push({ e: 'changed', what: ['visibility', 'slot'] });
        return true;
      }
      case 'casual': {
        if (!inLobby) return no('state', 'only in the lobby');
        if (!d.auto || !d.ranked) return no('not-auto', 'only in a ranked Quick Match room');
        if (d.members.length !== 1) return no('not-alone', 'someone else is here');
        d.ranked = false;
        d.rated = { on: false };
        // (a room that was casual before it was ranked plays what it played then; one made ranked, Quick Match's rules)
        const what = ['ranked', ...(d.casual ? backToCasual(d, now, draw) : applyRules(d, d.cfg.quick))];
        unreadyAll(d);
        events.push({ e: 'changed', what });
        return true;
      }
      default:
        return no('state', 'nothing the lobby knows');
    }
  };

  const join = (id: Identity): Done => {
    const back = d.members.find((m) => m.key === id.key);
    if (back) {
      joined = back.id;
      if (back.here) return false;
      back.here = true;
      events.push({ e: 'joined', member: back.id, back: true });
      return true;
    }
    if (d.kicked.includes(id.key)) return no('kicked', 'the host removed you from the room');
    if (d.state === 'match' || d.state === 'results') return no('room-started', 'that match has started');
    if (d.hostLocked) return no('room-locked', 'that room is locked');
    if (d.ranked && !mayRank(id)) return no('room-ranked', 'ranked needs an account with a confirmed email');
    const i = d.slots.findIndex((s) => s.state === 'open');
    if (i < 0 || d.state !== 'lobby') return no('room-full', 'that room is full');
    const m = member(id, d.nextId++);
    d.members.push(m);
    Object.assign(d.slots[i], { state: 'player', member: m.id, ready: false, warm: false });
    joined = m.id;
    events.push({ e: 'joined', member: m.id, back: false });
    return true;
  };

  const toLobby = (): void => {
    d.state = 'lobby';
    events.push({ e: 'lobby' });
    // (the host role matters again: it is passed on if its host is not there, D22)
    if (!d.members.find((m) => m.id === d.host)?.here && d.members.some((m) => m.here)) passHost(d, events);
  };

  const system = (a: Extract<LobbyAction, { t: 'tick' | 'over' | 'lobby' | 'remove' | 'pass' | 'rated' | 'close' }>): Done => {
    switch (a.t) {
      case 'tick': {
        if (d.state !== 'countdown' || d.countdown === null || now < d.countdown) return false;
        d.state = 'match';
        d.countdown = null;
        // (ranked: the server draws who sits where, D37)
        if (d.ranked && draw.seats !== undefined) {
          const n = teamsOf(d);
          const rng = createRng(uint(draw.seats));
          for (let i = n - 1; i > 0; i--) {
            const j = Math.min(i, Math.floor(rng() * (i + 1)));
            const x = d.slots[i];
            d.slots[i] = d.slots[j];
            d.slots[j] = x;
          }
        }
        for (const m of d.members) m.at = 'match';
        events.push({ e: 'match' });
        return true;
      }
      case 'over':
        if (d.state !== 'match') return no('state', 'no match is on');
        d.state = 'results';
        // (back to the lobby keeps everything but the seed and Ready, D25; ranked: a new map too, D35)
        unreadyAll(d);
        d.options.seed = uint(draw.seed ?? d.options.seed);
        if (d.ranked && knownScenario(draw.scenario)) d.options.scenario = draw.scenario;
        newMap(d, now, false);
        for (const m of d.members) if (m.at === 'match') m.at = 'results';
        events.push({ e: 'results' });
        return true;
      case 'lobby':
        if (d.state !== 'results') return no('state', 'not on the results');
        toLobby();
        return true;
      case 'remove':
        if (!d.members.some((m) => m.id === a.member)) return no('member', 'no such member');
        removeMember(d, a.member, a.why, events);
        return true;
      case 'pass':
        return passHost(d, events) ? true : no('member', 'nobody to pass the host role to');
      case 'rated':
        if (d.rated.on === a.on && d.rated.why === a.why) return false;
        d.rated = a.why === undefined ? { on: a.on } : { on: a.on, why: a.why };
        return true;
      case 'close':
        d.closed = a.code;
        d.countdown = null;
        events.push({ e: 'closed', code: a.code });
        return true;
    }
  };

  const done = run();
  if (typeof done === 'object') return done;
  if (!done) return joined === undefined ? { ok: true, lobby, events } : { ok: true, lobby, events, member: joined };
  fix(d);
  d.rev++;
  if (d.mapChanged) d.mapRev = d.rev;
  const next = seal(d);
  return joined === undefined ? { ok: true, lobby: next, events } : { ok: true, lobby: next, events, member: joined };
}

/** The lobby's action a client's message asks for (null: not one of the lobby's). */
export function actionOf(m: ToServer2): LobbyAction | null {
  switch (m.t) {
    case 'room.leave':
      return { t: 'leave' };
    case 'lobby.options':
      return { t: 'options', options: m.options };
    case 'lobby.shuffle':
      return { t: 'shuffle' };
    case 'lobby.visibility':
      return { t: 'visibility', visibility: m.visibility, locked: m.locked, invites: m.invites };
    case 'lobby.ranked':
      return { t: 'ranked', on: m.on };
    case 'lobby.slot':
      return { t: 'slot', slot: m.slot, set: m.set };
    case 'lobby.sit':
      return { t: 'sit', slot: m.slot };
    case 'lobby.swap':
      return { t: 'swap', a: m.a, b: m.b };
    case 'lobby.pick':
      return { t: 'pick', slot: m.slot, species: m.species, special: m.special, classes: m.classes, names: m.names };
    case 'lobby.ready':
      return { t: 'ready', on: m.on };
    case 'lobby.warm':
      return { t: 'warm', rev: m.rev };
    case 'lobby.start':
      return { t: 'start' };
    case 'lobby.cancel':
      return { t: 'cancel' };
    case 'lobby.kick':
      return { t: 'kick', member: m.member };
    case 'lobby.host':
      return { t: 'host', member: m.member };
    case 'lobby.back':
      return { t: 'back' };
    case 'lobby.solo':
      return { t: 'solo' };
    case 'lobby.casual':
      return { t: 'casual' };
    case 'lobby.again':
      return { t: 'again' };
    default:
      return null;
  }
}

// ---- what a member sees ----

/** Whether what the slots play is hidden from the others now: a ranked room, until its match starts (D62). */
export const masked = (l: Pick<Lobby, 'ranked' | 'state'>): boolean => l.ranked && (l.state === 'lobby' || l.state === 'countdown');

/**
 * The room as `viewer` (a member's id; anything else: nobody) is shown it. In a ranked room, before the match starts,
 * the slots of the others carry no species, special, classes or level: the server sends only this, so a client cannot
 * peek. Nothing the server keeps for itself (keys, confirmed emails, names, the kicked) is in it.
 */
export function viewOf(l: Lobby, viewer: number): RoomState {
  const hide = masked(l);
  const slots = l.slots.map((s, i): RoomSlot => {
    const hidden = hide && !(s.state === 'player' && s.member === viewer);
    const m = s.state === 'player' ? l.members.find((q) => q.id === s.member) : undefined;
    const level = slotLevel(l, i);
    return {
      state: s.state,
      ...(s.state === 'player' ? { member: s.member } : {}),
      ...(s.state === 'computer' && s.skill ? { skill: s.skill } : {}),
      side: i,
      species: hidden ? '' : s.species,
      special: hidden ? '' : s.special,
      classes: hidden ? [] : [...s.classes],
      ...(!hidden && l.options.levels && (s.state === 'player' || s.state === 'computer') ? { level } : {}),
      ...(!l.ranked && m && m.boons.length > 0 ? { boons: [...m.boons] } : {}),
      ready: s.ready,
      warm: s.warm,
    };
  });
  return {
    code: l.code,
    state: l.state,
    host: l.host,
    auto: l.auto,
    ...(l.soloed ? { soloed: true as const } : {}),
    ranked: l.ranked,
    rated: l.rated,
    visibility: l.visibility,
    // (a match locks the room by itself: §4.7)
    locked: l.hostLocked || l.state === 'match' || l.state === 'results',
    invites: l.invites,
    mode: 'ffa',
    options: l.options,
    slots,
    members: l.members.map((m): RoomMember => ({
      id: m.id,
      name: m.name,
      guest: m.guest,
      ...(m.look ? { look: m.look } : {}),
      ...(m.level === undefined ? {} : { level: m.level }),
      here: m.here,
      at: m.at,
      role: seatOf(l, m.id) >= 0 ? 'player' : 'spectator',
    })),
  };
}

/** What a client knows of itself that the room's state does not say. */
export interface Mine {
  readonly id: number;
  readonly confirmed?: boolean;
  readonly levels?: Readonly<Record<string, number>>;
}

/**
 * A room's state as a client has it, made into a lobby the rules can be asked about (`whyNot`). What the client does
 * not know (the others' keys, their levels with the creatures they did not pick, the kicked) is filled in harmlessly:
 * good for its own buttons, never for deciding (the server decides, on the whole state).
 */
export function lobbyOf(view: RoomState, mine?: Mine, cfg: LobbyConfig = DEFAULT_CONFIG): Lobby {
  const inRoom = view.state === 'lobby' || view.state === 'countdown';
  return {
    code: view.code,
    state: view.state,
    closed: null,
    rev: 0,
    mapRev: 0,
    mapAt: Number.MIN_SAFE_INTEGER,
    host: view.host,
    auto: view.auto,
    soloed: view.soloed === true,
    ranked: view.ranked,
    casual: null,
    rated: view.rated,
    visibility: view.visibility,
    hostLocked: inRoom && view.locked,
    invites: view.invites,
    options: view.options,
    slots: view.slots.map((s) => ({ state: s.state, member: s.state === 'player' && s.member !== undefined ? s.member : -1, skill: s.state === 'computer' ? (s.skill ?? 'normal') : null, species: s.species, special: s.special, classes: [...s.classes], ready: s.ready, warm: s.warm })),
    members: view.members.map((m) => {
      const own = mine?.id === m.id;
      const slot = view.slots.find((s) => s.state === 'player' && s.member === m.id);
      return {
        id: m.id,
        key: `member:${m.id}`,
        name: m.name,
        guest: m.guest,
        confirmed: own ? (mine.confirmed ?? !m.guest) : !m.guest,
        ...(m.look ? { look: m.look } : {}),
        ...(m.level === undefined ? {} : { level: m.level }),
        levels: own && mine.levels ? mine.levels : slot && slot.level !== undefined && slot.species !== '' ? { [slot.species]: slot.level } : {},
        names: {},
        boons: slot?.boons ?? [],
        here: m.here,
        at: m.at,
      };
    }),
    countdown: view.state === 'countdown' ? Number.MAX_SAFE_INTEGER : null,
    nextId: view.members.reduce((n, m) => Math.max(n, m.id + 1), 0),
    kicked: [],
    cfg,
  };
}

/** Why the server would refuse `action` from this client (null: it would not, as far as the client can know). */
export function whyNot(view: RoomState, mine: Mine, action: LobbyAction, now = 0): Refusal | null {
  const r = reduce(lobbyOf(view, mine), mine.id, action, now);
  return r.ok ? null : r;
}

// ---- what must always hold ----

/** What is wrong with a lobby's state (null: nothing). The server may assert it; the tests do, after every action. */
export function lobbyProblem(l: Lobby): string | null {
  if (l.slots.length !== TEAMS_MOST) return `${l.slots.length} slots`;
  const teams = teamsOf(l);
  if (teams < TEAMS_LEAST) return 'fewer than two slots in the match';
  if (l.slots.some((s, i) => s.state !== 'closed' && i >= teams)) return 'a closed slot before one in the match';
  const ids = new Set(l.members.map((m) => m.id));
  if (ids.size !== l.members.length) return 'two members with one id';
  if (new Set(l.members.map((m) => m.key)).size !== l.members.length) return 'one identity twice';
  if (l.members.some((m) => m.id >= l.nextId || m.id < 0)) return 'a member id out of range';
  if (l.members.some((m) => l.kicked.includes(m.key))) return 'a kicked member is in the room';
  if (l.closed === null ? !ids.has(l.host) : l.members.length > 0 && !ids.has(l.host)) return 'the host is not a member';
  if (l.closed === null && l.members.length === 0) return 'an open room with nobody in it';
  const o = l.options;
  if (!knownScenario(o.scenario) || !isInt(o.seed, 0, 0xffffffff) || !isInt(o.bugs, 1, BUGS_MOST) || !TURN_SECONDS.includes(o.turnSeconds) || !WINDS.includes(o.wind)) return 'an option out of its list';
  const seated = new Set<number>();
  for (let i = 0; i < l.slots.length; i++) {
    const s = l.slots[i];
    if (s.state === 'player') {
      const m = l.members.find((q) => q.id === s.member);
      if (!m) return `slot ${i}: its player is not a member`;
      if (seated.has(s.member)) return `member ${s.member} in two slots`;
      seated.add(s.member);
      if (s.ready && !m.here && (l.state === 'lobby' || l.state === 'countdown')) return `slot ${i}: ready, and not there`;
    } else {
      if (s.member !== -1) return `slot ${i}: a member in a slot that is not a player's`;
      if (s.ready || s.warm) return `slot ${i}: ready or warm with no player`;
    }
    if ((s.state === 'computer') !== (s.skill !== null)) return `slot ${i}: the computer's skill`;
    if (!SPECIES_IDS.includes(s.species)) return `slot ${i}: no such species`;
    if (s.classes.length !== o.bugs || !s.classes.every((q) => classesOf(s.species).some((k) => k.id === q))) return `slot ${i}: its classes`;
    if (!specialsAt(s.species, slotLevel(l, i)).some((w) => w.id === s.special)) return `slot ${i}: its special`;
  }
  if ((l.state === 'countdown') !== (l.countdown !== null) && l.closed === null) return 'the countdown and the state disagree';
  if (l.state === 'countdown' && startWhy(l) !== null) return 'a countdown that could not have started';
  if (l.ranked) {
    if (teams !== TEAMS_LEAST) return 'ranked: not two teams';
    if (l.slots.some((s) => s.state === 'computer')) return 'ranked: a computer';
    if (!l.members.every(mayRank)) return 'ranked: a member who may not play it';
    const r = l.cfg.ranked;
    if (o.bugs !== r.bugs || o.turnSeconds !== r.turnSeconds || o.wind !== r.wind || o.boxes !== r.boxes || o.levels !== r.levels) return 'ranked: not the preset';
  }
  if (l.mapRev > l.rev) return 'the map is of a revision to come';
  return null;
}

// ---- the match's setup ----

/** What only the server knows when a match is made. */
export interface ServerKnows {
  /** The shipped tuning (D32). Absent: this build's own. */
  readonly tuning?: MatchSetup['tuning'];
  /** What each account has grown with the species its slot plays, by member id (the store's; boons in it, casual only). */
  readonly growths?: Readonly<Record<number, Growth | undefined>>;
  /** The seed, if it is not the lobby's own. */
  readonly seed?: number;
}

/** A match, made from a lobby: its setup, and who plays each team. */
export interface Built {
  readonly setup: MatchSetup;
  /** Each team's member (null: the computer's). */
  readonly seats: readonly (number | null)[];
  /** Each team's computer skill (null: a player's). */
  readonly computers: readonly (Skill | null)[];
  /** Each team's side (D40). */
  readonly sides: readonly number[];
}

/** The tuning as shipped, as a setup carries it. */
export function shippedTuning(): MatchSetup['tuning'] {
  const t = TUNING.defaults();
  return { version: t.version, changed: {}, hash: t.hash };
}

const PLURAL: Readonly<Record<string, string>> = { ant: 'Ants', spider: 'Spiders', cockroach: 'Cockroaches', bee: 'Bees' };

/**
 * The setup of the match a lobby is about to play, built by the server alone (D31): the map and its size are the
 * scenario's own, the seed the server's, the teams the slots that are not closed, in order, each as its pick was
 * validated; names from the member's profile or a guest's pick; growth by D17 (levels off: none; an account's as the
 * server keeps it; a guest at level 1; the computer as high as the highest player); the rules from the options; the
 * tuning as shipped. Null: this lobby cannot make a match (an empty seat, fewer than two teams).
 */
export function buildSetup(l: Lobby, server: ServerKnows = {}): Built | null {
  const sc = SCENARIOS.find((s) => s.id === l.options.scenario);
  const slots = l.slots.filter((s) => s.state !== 'closed');
  if (!sc || slots.length < TEAMS_LEAST || slots.some((s) => s.state === 'open')) return null;
  const o = l.options;
  const none: Growth = { level: 1, passives: [], items: {} };
  const grown = slots.map((s): Growth | undefined => {
    if (!o.levels || s.state !== 'player') return undefined;
    const m = l.members.find((q) => q.id === s.member);
    if (!m || m.guest) return none;
    return server.growths?.[m.id] ?? { ...none, level: memberLevel(m, s.species) };
  });
  const most = grown.reduce((n, g) => Math.max(n, g?.level ?? 1), 1);
  const teams: MatchSetup['teams'][number][] = [];
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (!SPECIES_IDS.includes(s.species)) return null;
    const growth = !o.levels ? undefined : s.state === 'computer' ? computerGrowth(s.species, most) : grown[i];
    const open = specialsAt(s.species, growth ? growth.level : Infinity).map((w) => w.id);
    const own = classesOf(s.species).map((q) => q.id);
    const m = s.state === 'player' ? l.members.find((q) => q.id === s.member) : undefined;
    const names = (m?.names[s.species] ?? []).slice(0, o.bugs);
    teams.push({
      name: `${SIDES[i].name} ${PLURAL[s.species] ?? s.species}`,
      species: s.species,
      special: open.includes(s.special) ? s.special : open[0],
      members: Array.from({ length: o.bugs }, (_, k) => (own.includes(s.classes[k]) ? s.classes[k] : own[0])),
      ...(names.some((n) => n !== '') ? { names } : {}),
      color: SIDES[i].color,
      size: o.bugs,
      ...(growth ? { growth } : {}),
    });
  }
  return {
    setup: {
      scenario: sc.id,
      size: sc.mapSize ?? [5, 3, 5],
      seed: uint(server.seed ?? o.seed),
      teams,
      rules: { turnSeconds: o.turnSeconds, wind: o.wind, items: o.boxes },
      tuning: server.tuning ?? shippedTuning(),
      fresh: true,
    },
    seats: slots.map((s) => (s.state === 'player' ? s.member : null)),
    computers: slots.map((s) => (s.state === 'computer' ? s.skill : null)),
    sides: slots.map((_, i) => i),
  };
}
