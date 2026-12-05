import { CLASSES } from '../game/classes';
import { MAX_TEAMS } from '../game/sides';
import { SPECIES } from '../game/species';
import { specialsOf } from '../game/weapons';
import type { InputChange, MatchSetup } from '../sim/record';
import { SCENARIOS } from '../terrain/scenarios';
import { BUG_NAME_RULE, NAME_RULE, TEAM_MOST } from './accounts';
import { isCode, readInputs, type GoalMoved, type Hold, type Inputs, type ToClient } from './protocol';
import type { InviteState, Presence } from './social';

/**
 * Protocol 2: what clients and the room server say to each other once a room has a lobby (docs/ONLINE_PLAN.md, §10).
 * One connection for the whole online side, which says who it is once (`hello`); rooms with members and slots; the
 * lobby's requests; and the match's own messages, which are `protocol.ts`'s (their types are taken from there, not made
 * again). Pure data and its readers, shared by the game and the server. A reader gives a typed value or nothing: every
 * field checked, every length bounded, what is not known dropped, nothing a client sent ever taken as it came.
 */
export const PROTOCOL2 = 2;

/** The most a client may send in one message (characters of JSON): §11.3. */
export const MAX_TO_SERVER = 16 * 1024;
/** The most the number of a request (`n`) may be. */
export const N_MOST = 0x7fffffff;
/** The most a member's id in a room may be (small, per room; never an account's id). */
export const MEMBER_MOST = 0xffff;
/** The most a room's revision may be. */
export const REV_MOST = 0x7fffffff;

// ---- the options' lists and ranges (what the local setup offers) ----

/** Bugs a team: 1 to this many. */
export const BUGS_MOST = 5;
/** Seconds a turn. */
export const TURN_SECONDS: readonly number[] = [15, 30, 45, 60];
/** The wind's strength (Off, Breeze, Windy, Gale). */
export const WINDS: readonly number[] = [0, 0.5, 1, 1.6];
/** How well the computer plays a slot. */
export const SKILL_IDS = ['easy', 'normal', 'hard'] as const;
export type Skill = (typeof SKILL_IDS)[number];
export const VISIBILITIES = ['public', 'friends', 'private'] as const;
export type Visibility = (typeof VISIBILITIES)[number];
/** The least and the most teams a room has. */
export const TEAMS_LEAST = 2;
export const TEAMS_MOST = MAX_TEAMS;

const SCENARIO_IDS: readonly string[] = SCENARIOS.map((s) => s.id);
const SPECIES_IDS: readonly string[] = SPECIES.map((s) => s.id);
const CLASS_IDS: readonly string[] = CLASSES.map((q) => q.id);
const SPECIAL_IDS: readonly string[] = SPECIES_IDS.flatMap((s) => specialsOf(s).map((w) => w.id));

// ---- a room, as its members see it ----

/** What a room's next match is played with. The seed is the server's, always (D33). */
export interface RoomOptions {
  readonly scenario: string;
  readonly seed: number;
  readonly bugs: number;
  readonly turnSeconds: number;
  readonly wind: number;
  readonly boxes: boolean;
  /** Creature levels apply (D17). */
  readonly levels: boolean;
}
/** The options a host may ask to change (never the seed). */
export type OptionsChange = { readonly [K in Exclude<keyof RoomOptions, 'seed'>]?: RoomOptions[K] };

export type SlotState = 'open' | 'closed' | 'player' | 'computer';

/** A player's look, as others see it (§8.1). */
export interface Look {
  readonly title?: string;
  readonly color?: string;
  readonly badges?: readonly string[];
}

export interface RoomSlot {
  readonly state: SlotState;
  /** For `player`: the member who sits here. */
  readonly member?: number;
  /** For `computer`. */
  readonly skill?: Skill;
  /** Its index, for now (D40). */
  readonly side: number;
  /** Empty for another's slot in a ranked room until the match starts (D62). */
  readonly species: string;
  readonly special: string;
  readonly classes: readonly string[];
  /** The creature level it will play at, if levels are on. */
  readonly level?: number;
  /** Casual only. */
  readonly boons?: readonly string[];
  readonly ready: boolean;
  readonly warm: boolean;
}

export interface RoomMember {
  /** Small, per room; never the account's id. */
  readonly id: number;
  readonly name: string;
  readonly guest: boolean;
  readonly look?: Look;
  /** The player level. */
  readonly level?: number;
  /** Connected. */
  readonly here: boolean;
  readonly at: 'lobby' | 'results' | 'match';
  readonly role: 'player' | 'spectator';
}

export type RoomPhase = 'lobby' | 'countdown' | 'match' | 'results';

/** A room's state: all of it public to the room's members (a ranked room's picks apart: D62). */
export interface RoomState {
  readonly code: string;
  readonly state: RoomPhase;
  /** A member id. */
  readonly host: number;
  /** Made by Quick Match: the last Ready starts it. */
  readonly auto: boolean;
  /** A Quick Match room whose player plays the computer (D56): its host may look for a player again (§3.8). */
  readonly soloed?: true;
  readonly ranked: boolean;
  /** Whether the next match will be rated, and why not. */
  readonly rated: { readonly on: boolean; readonly why?: string };
  readonly visibility: Visibility;
  readonly locked: boolean;
  /** Players may invite. */
  readonly invites: boolean;
  /** Later: '2v2', 'coop'. */
  readonly mode: 'ffa';
  readonly options: RoomOptions;
  readonly slots: readonly RoomSlot[];
  readonly members: readonly RoomMember[];
}

/** A room that waits for players, as the browser's row shows it. */
export interface RoomRow {
  readonly code: string;
  readonly host: { readonly name: string; readonly look?: Look };
  readonly scenario: string;
  readonly mode: 'ffa';
  /** Seats for players: taken, of how many. */
  readonly players: readonly [number, number];
  readonly computers: number;
  readonly bugs: number;
  readonly turnSeconds: number;
  readonly ranked: boolean;
  /** When it was made (server ms). */
  readonly since: number;
}

/** How many names a client may block (§7's limit for an account's). */
export const BLOCKS_MOST = 200;

// ---- client to server ----

/** The client's game: its tuning (version and hash: the rules) and its build's id (§10.6). */
export interface Build {
  readonly tuning: { readonly version: number; readonly hash: string };
  readonly id: string;
}
/** A player with no account: a key the client keeps (128 random bits, as 32 hex digits) and the name it chose. */
export interface GuestId {
  readonly key: string;
  readonly name: string;
}
/** What a room is made with: its options (what is absent: the default), and how many teams. */
export interface CreateOptions extends OptionsChange {
  readonly teams?: number;
}
/** What a slot plays, as picked (`slot`: the host, for a computer's; `names`: its bugs', a guest's). */
export interface TeamPick {
  readonly slot?: number;
  readonly species?: string;
  readonly special?: string;
  readonly classes?: readonly string[];
  readonly names?: readonly string[];
}

type ToServerBody =
  // the connection
  /** The first message: who this is (a session, or a guest; both: a guest if the session has ended), and a room to come back to. */
  | { readonly t: 'hello'; readonly protocol: number; readonly build: Build; readonly session?: string; readonly guest?: GuestId; readonly resume?: { readonly code: string; readonly token: string } }
  | { readonly t: 'pong' }
  | { readonly t: 'bye' }
  /** The connection changes who it is without closing (D61). */
  | { readonly t: 'identify'; readonly session?: string; readonly guest?: GuestId }
  // rooms
  | { readonly t: 'rooms.watch'; readonly on: boolean }
  | { readonly t: 'room.create'; readonly options: CreateOptions; readonly visibility: Visibility; readonly ranked: boolean; readonly solo?: Skill }
  | { readonly t: 'room.quick'; readonly ranked: boolean }
  | { readonly t: 'room.join'; readonly code: string }
  | { readonly t: 'room.leave' }
  /** The names this client blocks (kept on the client until accounts keep them): the whole list, each time it changes. */
  | { readonly t: 'blocks'; readonly names: readonly string[] }
  // the lobby
  | { readonly t: 'lobby.options'; readonly options: OptionsChange }
  | { readonly t: 'lobby.shuffle' }
  | { readonly t: 'lobby.visibility'; readonly visibility?: Visibility; readonly locked?: boolean; readonly invites?: boolean }
  | { readonly t: 'lobby.ranked'; readonly on: boolean }
  | { readonly t: 'lobby.slot'; readonly slot: number; readonly set: 'open' | 'closed' | { readonly computer: Skill } }
  | { readonly t: 'lobby.sit'; readonly slot: number }
  | { readonly t: 'lobby.swap'; readonly a: number; readonly b: number }
  | ({ readonly t: 'lobby.pick' } & TeamPick)
  | { readonly t: 'lobby.ready'; readonly on: boolean }
  | { readonly t: 'lobby.warm'; readonly rev: number }
  | { readonly t: 'lobby.start' }
  | { readonly t: 'lobby.cancel' }
  | { readonly t: 'lobby.kick'; readonly member: number }
  | { readonly t: 'lobby.host'; readonly member: number }
  /** `user`: a friend's account name. */
  | { readonly t: 'lobby.invite'; readonly user: string }
  | { readonly t: 'lobby.back' }
  | { readonly t: 'lobby.solo' }
  | { readonly t: 'lobby.casual' }
  /** After "Play the computer now": listed again, a Quick Match room with its seat open (§3.8). */
  | { readonly t: 'lobby.again' }
  | { readonly t: 'here' }
  | { readonly t: 'invite.seen'; readonly code: string; readonly how: 'seen' | 'dismissed' }
  /** A quick chat line, by its id. */
  | { readonly t: 'say'; readonly line: string }
  // the match (`protocol.ts`'s, but for names: §10.4)
  | Inputs
  | { readonly t: 'check'; readonly tick: number; readonly digest: string }
  | Hold
  /** This seat's match is made (its map loaded): the clock may count it now. */
  | { readonly t: 'loaded' };

/** What a client sends. `n`: it expects an answer (`ok` or `no`) with the same number. */
export type ToServer2 = ToServerBody & { readonly n?: number };
export type ToServer2Of<T extends ToServer2['t']> = Extract<ToServer2, { readonly t: T }>;

// ---- server to client ----

/** Who the server takes a connection for. */
export interface You {
  readonly kind: 'account' | 'guest';
  readonly id: number;
  readonly name: string;
  readonly look?: Look;
  /** The player level (an account's). */
  readonly level?: number;
  readonly confirmed: boolean;
  /** An account with no online match yet (§3.4, §5). */
  readonly first?: boolean;
}

export type ByeCode = 'protocol' | 'build' | 'full' | 'banned' | 'replaced' | 'idle' | 'flood' | 'restart';
export type ClosedCode = 'empty' | 'idle' | 'restart' | 'broken';

type Result1 = Extract<ToClient, { readonly t: 'result' }>;
/**
 * The match's result (`protocol.ts`), and, for each player: whether its match was rated and why not (`daily-cap`: the day's rated
 * games against that player are played; `early-leave`: the other left before the match was worth a gain, D38;
 * `no-result`: nobody was there to end it), whether it is out of the match and how (`leave`: it said so; `gone`: it
 * was waited for and did not come back; `desync`: its game went out of step twice), what a guest's would give an
 * account (D65); how the match ended (`left`: by a leave, D64); the next lobby's revision.
 */
export type Result2 = Omit<Result1, 'players'> & {
  readonly players: readonly (Result1['players'][number] & { readonly rated: boolean; readonly why?: string; readonly left?: 'leave' | 'gone' | 'desync'; readonly would?: { readonly xp: number } })[];
  readonly ended: 'over' | 'left';
  readonly next: number;
  /** For an account, after a match against the computer alone: its experience of that kind today, and the day's cap (O7). */
  readonly computer?: { readonly today: number; readonly cap: number };
};

export type ToClient2 =
  // the connection
  | { readonly t: 'welcome'; readonly you: You; readonly time: number; readonly limits: Readonly<Record<string, number>>; readonly room?: { readonly rev: number; readonly state: RoomState; readonly you: number; readonly token: string }; readonly draining?: number }
  | { readonly t: 'bye'; readonly code: ByeCode; readonly message: string }
  | { readonly t: 'ping'; readonly n: number }
  /** `until`: with `draining`, when the server restarts (server ms; none: not after all). */
  | { readonly t: 'notice'; readonly code: string; readonly message: string; readonly until?: number }
  /** The answers to a request with `n`. `code`: a fixed word the client words; `message`: English, for logs. */
  | { readonly t: 'ok'; readonly n: number }
  | { readonly t: 'no'; readonly n: number; readonly code: string; readonly message: string; readonly slot?: number }
  // rooms and the lobby
  | { readonly t: 'rooms'; readonly list: readonly RoomRow[]; readonly online: number; readonly waiting: number; readonly rated?: boolean }
  /** On entering a room: its state, which member this is, the token to come back with. */
  | { readonly t: 'room'; readonly rev: number; readonly state: RoomState; readonly you: number; readonly token?: string }
  /** `what`: which options changed (D11). */
  | { readonly t: 'room.changed'; readonly rev: number; readonly state: RoomState; readonly what?: readonly string[] }
  /** When the countdown ends (server ms); null: cancelled. */
  | { readonly t: 'countdown'; readonly endsAt: number | null }
  /** `seat`: this member's team (-1: a spectator); `sides`: each team's side. */
  | { readonly t: 'start'; readonly setup: MatchSetup; readonly inputs: readonly InputChange[]; readonly known: number; readonly seat: number; readonly sides: readonly number[] }
  | { readonly t: 'closed'; readonly code: ClosedCode }
  | { readonly t: 'kicked' }
  | { readonly t: 'said'; readonly member: number; readonly line: string }
  | { readonly t: 'invite'; readonly from: { readonly name: string; readonly look?: Look }; readonly code: string; readonly room: RoomRow; readonly until: number }
  /** To the inviter: how its invite to a friend (by the friendship's id) stands (§7.3). */
  | { readonly t: 'invite.state'; readonly friend: number; readonly state: InviteState }
  /** To a friend only: how a friend (by the friendship's id) stands now (§7.2). */
  | { readonly t: 'presence'; readonly friend: number; readonly p: Presence }
  /** The account's own friends' lists changed (a request came, a friendship began or ended): to be asked for anew. It says nothing else. */
  | { readonly t: 'social'; readonly what: 'request' | 'friends' }
  | { readonly t: 'away'; readonly ask: 'host' | 'ready' }
  /** A guest's held match was counted for the account this connection is now (D65): its experience, the goals it moved. */
  | { readonly t: 'claimed'; readonly xp: number; readonly goals: readonly GoalMoved[] }
  /** A ranked match waits for `seat`'s player, gone or silent, until `until` (server ms); null: it is back (D64). */
  | { readonly t: 'waiting'; readonly seat: number; readonly until: number | null }
  // the match (`protocol.ts`'s)
  | Extract<ToClient, { readonly t: 'inputs' | 'held' | 'standIn' | 'desync' | 'goal' | 'refused' }>
  | Result2
  /** A fault of the server's own simulation: the match does not count (D36). */
  | { readonly t: 'fault'; readonly tick: number };
export type ToClient2Of<T extends ToClient2['t']> = Extract<ToClient2, { readonly t: T }>;

// ---- readers ----

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const intIn = (v: unknown, least: number, most: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= least && v <= most;
const bool = (v: unknown): v is boolean => v === true || v === false;
/** A string of 1 to `most` characters that `rule` takes. */
const text = (v: unknown, most: number, rule?: RegExp): v is string => typeof v === 'string' && v.length >= 1 && v.length <= most && (!rule || rule.test(v));
const oneOf = <T extends string | number>(v: unknown, list: readonly T[]): v is T => (typeof v === 'string' || typeof v === 'number') && list.includes(v as T);

/** A session's token, a room's token: letters, digits, `-`, `_`, `.`. */
const TOKEN_RULE = /^[A-Za-z0-9._-]+$/;
const TOKEN_MOST = 64;
/** A guest's key: 128 bits as 32 hex digits. */
const GUEST_KEY_RULE = /^[0-9a-f]{32}$/;
/** An id of the game's own (a chat line, a notice's code): lower case, digits, `-`, `.`. */
const ID_RULE = /^[a-z0-9][a-z0-9.-]*$/;
const ID_MOST = 32;

/** Whether a name will do for a guest or an account, by its form (the word list and who has it are the server's: D48). */
export const isName = (v: unknown): v is string => typeof v === 'string' && NAME_RULE.test(v) && v.trim() === v;

function readGuest(v: unknown): GuestId | null {
  return isObj(v) && text(v.key, 32, GUEST_KEY_RULE) && isName(v.name) ? { key: v.key, name: v.name } : null;
}

/** Who a connection says it is: a session, a guest, or both; null: neither, or one of them ill-formed. */
function readWho(m: Obj): { session?: string; guest?: GuestId } | null {
  const out: { session?: string; guest?: GuestId } = {};
  if (m.session !== undefined) {
    if (!text(m.session, TOKEN_MOST, TOKEN_RULE)) return null;
    out.session = m.session;
  }
  if (m.guest !== undefined) {
    const g = readGuest(m.guest);
    if (!g) return null;
    out.guest = g;
  }
  return out.session === undefined && out.guest === undefined ? null : out;
}

/** The options asked for: only known fields, each from its list. Null: one of them will not do. */
export function readOptions(v: unknown): OptionsChange | null {
  if (!isObj(v)) return null;
  const out: { -readonly [K in keyof OptionsChange]: OptionsChange[K] } = {};
  if (v.scenario !== undefined) {
    if (!oneOf(v.scenario, SCENARIO_IDS)) return null;
    out.scenario = v.scenario;
  }
  if (v.bugs !== undefined) {
    if (!intIn(v.bugs, 1, BUGS_MOST)) return null;
    out.bugs = v.bugs;
  }
  if (v.turnSeconds !== undefined) {
    if (!oneOf(v.turnSeconds, TURN_SECONDS)) return null;
    out.turnSeconds = v.turnSeconds;
  }
  if (v.wind !== undefined) {
    if (!oneOf(v.wind, WINDS)) return null;
    out.wind = v.wind;
  }
  if (v.boxes !== undefined) {
    if (!bool(v.boxes)) return null;
    out.boxes = v.boxes;
  }
  if (v.levels !== undefined) {
    if (!bool(v.levels)) return null;
    out.levels = v.levels;
  }
  return out;
}

/** A pick: ids of the game's own lists, as many classes and names as a team may have bugs. Whether they go together is the lobby's to say. */
function readPick(m: Obj): TeamPick | null {
  const out: { -readonly [K in keyof TeamPick]: TeamPick[K] } = {};
  if (m.slot !== undefined) {
    if (!intIn(m.slot, 0, TEAMS_MOST - 1)) return null;
    out.slot = m.slot;
  }
  if (m.species !== undefined) {
    if (!oneOf(m.species, SPECIES_IDS)) return null;
    out.species = m.species;
  }
  if (m.special !== undefined) {
    if (!oneOf(m.special, SPECIAL_IDS)) return null;
    out.special = m.special;
  }
  if (m.classes !== undefined) {
    if (!Array.isArray(m.classes) || m.classes.length < 1 || m.classes.length > BUGS_MOST || !m.classes.every((q) => oneOf(q, CLASS_IDS))) return null;
    out.classes = [...(m.classes as string[])];
  }
  if (m.names !== undefined) {
    if (!Array.isArray(m.names) || m.names.length > TEAM_MOST || !m.names.every((q) => q === '' || text(q, 16, BUG_NAME_RULE))) return null;
    out.names = [...(m.names as string[])];
  }
  return out.species === undefined && out.special === undefined && out.classes === undefined && out.names === undefined ? null : out;
}

function readBody(m: Obj): ToServerBody | null {
  switch (m.t) {
    case 'hello': {
      const who = readWho(m);
      const b = m.build;
      if (!who || !intIn(m.protocol, 0, 0xffff) || !isObj(b) || !isObj(b.tuning) || !intIn(b.tuning.version, 0, 0x7fffffff) || !text(b.tuning.hash, 32, TOKEN_RULE) || !text(b.id, 64, TOKEN_RULE)) return null;
      let resume: { code: string; token: string } | undefined;
      if (m.resume !== undefined) {
        if (!isObj(m.resume) || !isCode(m.resume.code) || !text(m.resume.token, TOKEN_MOST, TOKEN_RULE)) return null;
        resume = { code: m.resume.code, token: m.resume.token };
      }
      return { t: 'hello', protocol: m.protocol, build: { tuning: { version: b.tuning.version, hash: b.tuning.hash }, id: b.id }, ...who, ...(resume ? { resume } : {}) };
    }
    case 'pong':
    case 'bye':
    case 'room.leave':
    case 'lobby.shuffle':
    case 'lobby.start':
    case 'lobby.cancel':
    case 'lobby.back':
    case 'lobby.solo':
    case 'lobby.casual':
    case 'lobby.again':
    case 'here':
    case 'loaded':
      return { t: m.t };
    case 'identify': {
      const who = readWho(m);
      // (one or the other: it says who it is now)
      return who && (who.session === undefined) !== (who.guest === undefined) ? { t: 'identify', ...who } : null;
    }
    case 'rooms.watch':
      return bool(m.on) ? { t: 'rooms.watch', on: m.on } : null;
    case 'room.create': {
      const o = readOptions(m.options);
      if (!o || !isObj(m.options) || !oneOf(m.visibility, VISIBILITIES) || !bool(m.ranked)) return null;
      if (m.options.teams !== undefined && !intIn(m.options.teams, TEAMS_LEAST, TEAMS_MOST)) return null;
      if (m.solo !== undefined && !oneOf(m.solo, SKILL_IDS)) return null;
      const options: CreateOptions = m.options.teams === undefined ? o : { ...o, teams: m.options.teams as number };
      return { t: 'room.create', options, visibility: m.visibility, ranked: m.ranked, ...(m.solo === undefined ? {} : { solo: m.solo as Skill }) };
    }
    case 'room.quick':
      return bool(m.ranked) ? { t: 'room.quick', ranked: m.ranked } : null;
    case 'room.join':
      return isCode(m.code) ? { t: 'room.join', code: m.code } : null;
    case 'lobby.options': {
      const o = readOptions(m.options);
      return o && Object.keys(o).length > 0 ? { t: 'lobby.options', options: o } : null;
    }
    case 'lobby.visibility': {
      if (m.visibility !== undefined && !oneOf(m.visibility, VISIBILITIES)) return null;
      if (m.locked !== undefined && !bool(m.locked)) return null;
      if (m.invites !== undefined && !bool(m.invites)) return null;
      if (m.visibility === undefined && m.locked === undefined && m.invites === undefined) return null;
      return { t: 'lobby.visibility', ...(m.visibility === undefined ? {} : { visibility: m.visibility as Visibility }), ...(m.locked === undefined ? {} : { locked: m.locked as boolean }), ...(m.invites === undefined ? {} : { invites: m.invites as boolean }) };
    }
    case 'lobby.ranked':
      return bool(m.on) ? { t: 'lobby.ranked', on: m.on } : null;
    case 'lobby.slot': {
      if (!intIn(m.slot, 0, TEAMS_MOST - 1)) return null;
      if (m.set === 'open' || m.set === 'closed') return { t: 'lobby.slot', slot: m.slot, set: m.set };
      return isObj(m.set) && oneOf(m.set.computer, SKILL_IDS) ? { t: 'lobby.slot', slot: m.slot, set: { computer: m.set.computer } } : null;
    }
    case 'lobby.sit':
      return intIn(m.slot, 0, TEAMS_MOST - 1) ? { t: 'lobby.sit', slot: m.slot } : null;
    case 'lobby.swap':
      return intIn(m.a, 0, TEAMS_MOST - 1) && intIn(m.b, 0, TEAMS_MOST - 1) && m.a !== m.b ? { t: 'lobby.swap', a: m.a, b: m.b } : null;
    case 'lobby.pick': {
      const p = readPick(m);
      return p ? { t: 'lobby.pick', ...p } : null;
    }
    case 'lobby.ready':
      return bool(m.on) ? { t: 'lobby.ready', on: m.on } : null;
    case 'lobby.warm':
      return intIn(m.rev, 0, REV_MOST) ? { t: 'lobby.warm', rev: m.rev } : null;
    case 'lobby.kick':
    case 'lobby.host':
      return intIn(m.member, 0, MEMBER_MOST) ? { t: m.t, member: m.member } : null;
    case 'lobby.invite':
      return isName(m.user) ? { t: 'lobby.invite', user: m.user } : null;
    case 'invite.seen':
      return isCode(m.code) && (m.how === 'seen' || m.how === 'dismissed') ? { t: 'invite.seen', code: m.code, how: m.how } : null;
    case 'blocks':
      return Array.isArray(m.names) && m.names.length <= BLOCKS_MOST && m.names.every((q) => isName(q)) ? { t: 'blocks', names: [...(m.names as string[])] } : null;
    case 'say':
      return text(m.line, ID_MOST, ID_RULE) ? { t: 'say', line: m.line } : null;
    case 'inputs':
      return readInputs(m);
    case 'check':
      return intIn(m.tick, 0, Number.MAX_SAFE_INTEGER) && text(m.digest, 16, TOKEN_RULE) ? { t: 'check', tick: m.tick, digest: m.digest } : null;
    case 'hold':
      return m.why === null || m.why === 'reading' || m.why === 'paused' ? { t: 'hold', why: m.why, left: typeof m.left === 'number' && Number.isFinite(m.left) ? Math.max(0, Math.min(3600, m.left)) : 0 } : null;
    default:
      return null;
  }
}

/** What a client sent, if it is something the server takes (anything else: null). It never throws. */
export function readToServer2(raw: string): ToServer2 | null {
  if (typeof raw !== 'string' || raw.length > MAX_TO_SERVER) return null;
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(m)) return null;
  if (m.n !== undefined && !intIn(m.n, 0, N_MOST)) return null;
  const body = readBody(m);
  if (!body) return null;
  return m.n === undefined ? body : { ...body, n: m.n as number };
}

function readLook(v: unknown): Look | null {
  if (!isObj(v)) return null;
  if (v.title !== undefined && !text(v.title, 40)) return null;
  if (v.color !== undefined && !text(v.color, 24)) return null;
  if (v.badges !== undefined && !(Array.isArray(v.badges) && v.badges.length <= 3 && v.badges.every((b) => text(b, 32)))) return null;
  return { ...(v.title === undefined ? {} : { title: v.title as string }), ...(v.color === undefined ? {} : { color: v.color as string }), ...(v.badges === undefined ? {} : { badges: [...(v.badges as string[])] }) };
}

function readSlot(v: unknown, index: number, bugs: number): RoomSlot | null {
  if (!isObj(v) || !oneOf(v.state, ['open', 'closed', 'player', 'computer'] as const) || v.side !== index || !bool(v.ready) || !bool(v.warm)) return null;
  // (what it plays: the game's own ids, or nothing at all, where it is hidden: D62)
  const hidden = v.species === '';
  if (!hidden && !oneOf(v.species, SPECIES_IDS)) return null;
  if (!Array.isArray(v.classes)) return null;
  if (hidden ? v.special !== '' || v.classes.length !== 0 : !oneOf(v.special, SPECIAL_IDS) || v.classes.length !== bugs || !v.classes.every((q) => oneOf(q, CLASS_IDS))) return null;
  if ((v.state === 'player') !== intIn(v.member, 0, MEMBER_MOST) || (v.state !== 'player' && v.member !== undefined)) return null;
  if ((v.state === 'computer') !== oneOf(v.skill, SKILL_IDS) || (v.state !== 'computer' && v.skill !== undefined)) return null;
  if (v.level !== undefined && !intIn(v.level, 1, 999)) return null;
  if (v.boons !== undefined && !(Array.isArray(v.boons) && v.boons.length <= 8 && v.boons.every((b) => text(b, ID_MOST, ID_RULE)))) return null;
  return {
    state: v.state,
    ...(v.state === 'player' ? { member: v.member as number } : {}),
    ...(v.state === 'computer' ? { skill: v.skill as Skill } : {}),
    side: index,
    species: v.species as string,
    special: v.special as string,
    classes: [...(v.classes as string[])],
    ...(v.level === undefined ? {} : { level: v.level }),
    ...(v.boons === undefined ? {} : { boons: [...(v.boons as string[])] }),
    ready: v.ready,
    warm: v.warm,
  };
}

function readMember(v: unknown): RoomMember | null {
  if (!isObj(v) || !intIn(v.id, 0, MEMBER_MOST) || !isName(v.name) || !bool(v.guest) || !bool(v.here)) return null;
  if (!oneOf(v.at, ['lobby', 'results', 'match'] as const) || !oneOf(v.role, ['player', 'spectator'] as const)) return null;
  if (v.level !== undefined && !intIn(v.level, 1, 999)) return null;
  let look: Look | undefined;
  if (v.look !== undefined) {
    const l = readLook(v.look);
    if (!l) return null;
    look = l;
  }
  return { id: v.id, name: v.name, guest: v.guest, ...(look ? { look } : {}), ...(v.level === undefined ? {} : { level: v.level }), here: v.here, at: v.at, role: v.role };
}

/**
 * A room's state as received (anything), if it is one: every field of its type, its slots and members in their ranges,
 * its host one of its members, every seated member one of them and in one slot only. Null: not a room's state.
 */
export function readRoomState(v: unknown): RoomState | null {
  if (!isObj(v) || !isCode(v.code) || !oneOf(v.state, ['lobby', 'countdown', 'match', 'results'] as const)) return null;
  if (!intIn(v.host, 0, MEMBER_MOST) || !bool(v.auto) || !bool(v.ranked) || !bool(v.locked) || !bool(v.invites) || v.mode !== 'ffa' || !oneOf(v.visibility, VISIBILITIES)) return null;
  if (!isObj(v.rated) || !bool(v.rated.on) || (v.rated.why !== undefined && !text(v.rated.why, ID_MOST, ID_RULE))) return null;
  const o = v.options;
  if (!isObj(o) || !oneOf(o.scenario, SCENARIO_IDS) || !intIn(o.seed, 0, 0xffffffff) || !intIn(o.bugs, 1, BUGS_MOST) || !oneOf(o.turnSeconds, TURN_SECONDS) || !oneOf(o.wind, WINDS) || !bool(o.boxes) || !bool(o.levels)) return null;
  if (!Array.isArray(v.slots) || v.slots.length !== TEAMS_MOST || !Array.isArray(v.members) || v.members.length > 64) return null;
  const members: RoomMember[] = [];
  for (const raw of v.members) {
    const m = readMember(raw);
    if (!m || members.some((q) => q.id === m.id)) return null;
    members.push(m);
  }
  const slots: RoomSlot[] = [];
  for (let i = 0; i < v.slots.length; i++) {
    const s = readSlot(v.slots[i], i, o.bugs);
    if (!s) return null;
    if (s.member !== undefined && (!members.some((q) => q.id === s.member) || slots.some((q) => q.member === s.member))) return null;
    slots.push(s);
  }
  if (!members.some((q) => q.id === v.host)) return null;
  return {
    code: v.code,
    state: v.state,
    host: v.host,
    auto: v.auto,
    ...(v.soloed === true ? { soloed: true as const } : {}),
    ranked: v.ranked,
    rated: v.rated.why === undefined ? { on: v.rated.on } : { on: v.rated.on, why: v.rated.why },
    visibility: v.visibility,
    locked: v.locked,
    invites: v.invites,
    mode: 'ffa',
    options: { scenario: o.scenario, seed: o.seed, bugs: o.bugs, turnSeconds: o.turnSeconds, wind: o.wind, boxes: o.boxes, levels: o.levels },
    slots,
    members,
  };
}

// (`goal` is `protocol.ts`'s, where it has it)
const TO_CLIENT: readonly string[] = ['welcome', 'bye', 'ping', 'notice', 'ok', 'no', 'rooms', 'room', 'room.changed', 'countdown', 'start', 'closed', 'kicked', 'said', 'invite', 'invite.state', 'presence', 'social', 'away', 'claimed', 'waiting', 'inputs', 'held', 'standIn', 'desync', 'goal', 'refused', 'result', 'fault'];

/**
 * What the server sent, if it is a message of this protocol: its type known, and a room's state in it (`room`,
 * `room.changed`, `welcome`) read field by field, since everything the lobby's screen draws comes from there. The
 * rest of a message is taken as the server made it (the client trusts its server; a server never trusts a client).
 */
export function readToClient2(raw: string): ToClient2 | null {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(m) || !oneOf(m.t, TO_CLIENT)) return null;
  if (m.t === 'room' || m.t === 'room.changed') {
    const state = readRoomState(m.state);
    if (!state || !intIn(m.rev, 0, REV_MOST) || (m.t === 'room' && !intIn(m.you, 0, MEMBER_MOST))) return null;
    return { ...m, state } as unknown as ToClient2;
  }
  if (m.t === 'welcome' && m.room !== undefined) {
    if (!isObj(m.room)) return null;
    const state = readRoomState(m.room.state);
    if (!state || !intIn(m.room.rev, 0, REV_MOST) || !intIn(m.room.you, 0, MEMBER_MOST)) return null;
    return { ...m, room: { ...m.room, state } } as unknown as ToClient2;
  }
  return m as unknown as ToClient2;
}
