import type { Growth } from '../game/progress';
import { readTeams } from './accounts';
import { GONE, type InputChange, type MatchSetup } from '../sim/record';
import { MAX_TEAMS } from '../game/sides';
import { SPECIES } from '../game/species';

/** The species a player may name bugs of. */
const SPECIES_IDS = SPECIES.map((s) => s.id);

/**
 * What clients and the room server say to each other (JSON over a WebSocket). A match goes over the wire as its setup
 * and its inputs: each client simulates it, and the server too, to check. Pure data, shared by both sides.
 */
export const PROTOCOL = 1;

/** A batch of inputs of the ticks `from` to `upTo` (not included), from the player whose turn they are. */
export interface Inputs {
  readonly t: 'inputs';
  readonly from: number;
  readonly upTo: number;
  readonly changes: readonly InputChange[];
}

export type ToServer =
  | { readonly t: 'create'; readonly protocol: number; readonly name: string; readonly setup: MatchSetup; readonly session?: string; readonly ranked?: boolean; readonly computers?: readonly (string | null)[]; readonly listed?: boolean }
  /** `growths`: what its player has grown with each species (the room's creator chose which it plays). */
  | { readonly t: 'join'; readonly protocol: number; readonly code: string; readonly name: string; readonly token?: string; readonly growths?: Readonly<Record<string, Growth>>; readonly names?: Readonly<Record<string, readonly string[]>>; readonly session?: string }
  | Inputs
  /** A checkpoint of the match as this client has it (see `sim/record.ts`). */
  | { readonly t: 'check'; readonly tick: number; readonly digest: string }
  /** On its own turn, this client holds the match (reading, or paused), with so many seconds of it left; null: no more. */
  | Hold
  | { readonly t: 'leave' }
  /** This seat's match is made (its map loaded): the clock may count it now. */
  | { readonly t: 'ready' };

/** Why a player holds the match on its own turn. */
export type HoldWhy = 'reading' | 'paused';
export interface Hold {
  readonly t: 'hold';
  readonly why: HoldWhy | null;
  readonly left: number;
}

/** A room that waits for players, as the list of rooms shows it (only rooms made to be listed). */
export interface RoomListed {
  readonly code: string;
  /** Who made it. */
  readonly by: string;
  readonly scenario: string;
  /** Each team's creature, in seat order. */
  readonly species: readonly string[];
  /** Seats for players: how many are taken, how many there are (the computer's seats are not counted). */
  readonly taken: number;
  readonly seats: number;
  readonly ranked: boolean;
  readonly size: number;
  readonly turnSeconds: number;
}

/** A goal a match moved, as its player is told at the end: how far it is, whether done, what it gives. */
export interface GoalMoved {
  readonly id: string;
  readonly kind: string;
  readonly text: string;
  readonly value: number;
  readonly need: number;
  readonly done: boolean;
  readonly reward: { readonly kind: string; readonly id: string; readonly text: string; readonly look?: string; readonly games?: number } | null;
}

export type ToClient =
  /** The room is made, or joined: this client's seat (its team), and the token to come back with. */
  | { readonly t: 'seat'; readonly code: string; readonly seat: number; readonly token: string }
  /** Every seat is taken: the match, as every seat plays it, and every input so far (for one that comes back). */
  | { readonly t: 'start'; readonly setup: MatchSetup; readonly inputs: readonly InputChange[]; readonly known: number }
  | Inputs
  /** The other holds the match on its turn: why, and how long it still may (null: it goes on). */
  | { readonly t: 'held'; readonly seat: number; readonly why: HoldWhy | null; readonly left: number }
  /** Who is there, by seat, and their names. */
  | { readonly t: 'presence'; readonly here: readonly boolean[]; readonly names: readonly string[] }
  /** A client's match went another way from the server's at this checkpoint. */
  | { readonly t: 'desync'; readonly tick: number; readonly seat: number }
  /** The match ended and the server kept it (`id`): where each seat finished, and its ratings before and after (a ranked one). */
  | { readonly t: 'result'; readonly id: number; readonly ranked: boolean; readonly players: readonly { readonly seat: number; readonly place: number; readonly xp: number; readonly ratings: Readonly<Record<string, { before: number; after: number }>> }[]; readonly goals?: readonly GoalMoved[] }
  /** One of this seat's goals the match has just finished (it is kept if the match is played to the end). */
  | { readonly t: 'goal'; readonly goal: GoalMoved }
  /** The server plays `seat` itself (`on`), its player gone or holding the match too long; or no longer. */
  | { readonly t: 'standIn'; readonly seat: number; readonly on: boolean }
  /** What was sent was not taken (not its turn, a tick out of order...). */
  | { readonly t: 'refused'; readonly why: string }
  | { readonly t: 'error'; readonly message: string };

/** Room codes: four letters and digits that cannot be mistaken for each other. */
export const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const isCode = (s: unknown): s is string => typeof s === 'string' && s.length === 4 && [...s].every((c) => CODE_CHARS.includes(c));

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

const isReal = (v: unknown, most: number): v is number => typeof v === 'number' && v === v && v >= -most && v <= most;
const isStep = (v: unknown): boolean => v === -1 || v === 0 || v === 1;
const isFlag = (v: unknown): boolean => typeof v === 'boolean';
const isSpot = (v: unknown, n: number): boolean => Array.isArray(v) && v.length === n && v.every((x) => isReal(x, SPOT_MOST));
/** No direction, angle or place a player's input holds is past these (a map is some hundreds of units a side). */
const FACE_MOST = 1000;
const SPOT_MOST = 100_000;
const INDEX_MOST = 1000;
/** A match's input, field by field: what each may hold (the fields of `MatchInput`; a test holds the two together). */
const FIELDS: Readonly<Record<string, { readonly ok: (v: unknown) => boolean; readonly optional: boolean }>> = {
  move: { ok: isStep, optional: false },
  turn: { ok: isStep, optional: false },
  aim: { ok: isStep, optional: false },
  faceX: { ok: (v) => isReal(v, FACE_MOST), optional: false },
  faceZ: { ok: (v) => isReal(v, FACE_MOST), optional: false },
  jump: { ok: isFlag, optional: false },
  run: { ok: isFlag, optional: false },
  fire: { ok: isFlag, optional: false },
  weapon: { ok: (v) => Number.isInteger(v) && isReal(v, INDEX_MOST) && v >= -1, optional: false },
  pitch: { ok: (v) => isReal(v, FACE_MOST), optional: true },
  cancel: { ok: isFlag, optional: true },
  mark: { ok: (v) => v === null || isSpot(v, 3), optional: true },
  place: { ok: (v) => v === null || isSpot(v, 6), optional: true },
  item: { ok: (v) => Number.isInteger(v) && isReal(v, INDEX_MOST) && v >= -1, optional: true },
  level: { ok: isFlag, optional: true },
};
/** The fields a change of input may name. */
export const INPUT_FIELDS: readonly string[] = Object.keys(FIELDS);

/**
 * Whether a change of input is one a match may step on: only the fields of `MatchInput`, each of its own type and a
 * real number within bounds where it is a number (JSON reads `1e999` as infinity); `GONE` only for a field that may
 * be absent. Anything else never reaches a match: neither the server's nor another player's.
 */
export function isInputChange(change: unknown): boolean {
  if (!isObj(change)) return false;
  for (const k of Object.keys(change)) {
    const f = Object.prototype.hasOwnProperty.call(FIELDS, k) ? FIELDS[k] : undefined;
    if (!f) return false;
    const v = change[k];
    if (v === GONE ? !f.optional : !f.ok(v)) return false;
  }
  return true;
}

/** A batch of inputs, if `m` is a well-formed one: its changes in order, inside its ticks, each a change of input. */
export function readInputs(m: Record<string, unknown>): Inputs | null {
  if (m.t !== 'inputs' || !isInt(m.from) || !isInt(m.upTo) || m.upTo < m.from || !Array.isArray(m.changes)) return null;
  let last = -1;
  for (const c of m.changes) {
    if (!Array.isArray(c) || c.length !== 2 || !isInt(c[0]) || !isInputChange(c[1])) return null;
    if (c[0] < m.from || c[0] >= m.upTo || c[0] <= last) return null;
    last = c[0];
  }
  return { t: 'inputs', from: m.from, upTo: m.upTo, changes: m.changes as InputChange[] };
}

/** What a client sent, if it is something the server takes (anything else: null). */
/** Which seats the computer plays (a skill's id each, null: a player); never the first (its maker's), never all. */
function readComputers(raw: unknown, seats: number): (string | null)[] | undefined {
  if (!Array.isArray(raw) || raw.length !== seats) return undefined;
  const out = raw.map((x) => (x === 'easy' || x === 'normal' || x === 'hard' ? x : null));
  return out[0] === null && out.some((x) => x !== null) ? out : undefined;
}

export function readToServer(raw: string): ToServer | null {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(m)) return null;
  const name = typeof m.name === 'string' ? m.name.slice(0, 24) : '';
  switch (m.t) {
    case 'create':
      // (two to MAX_TEAMS teams: a seat each)
      return isObj(m.setup) && m.protocol === PROTOCOL && Array.isArray(m.setup.teams) && m.setup.teams.length >= 2 && m.setup.teams.length <= MAX_TEAMS
        ? { t: 'create', protocol: PROTOCOL, name, setup: m.setup as unknown as MatchSetup, session: typeof m.session === 'string' ? m.session.slice(0, 64) : undefined, ranked: m.ranked === true, computers: readComputers(m.computers, m.setup.teams.length), listed: m.listed === true }
        : null;
    case 'join':
      return isCode(m.code) && m.protocol === PROTOCOL
        ? { t: 'join', protocol: PROTOCOL, code: m.code, name, token: typeof m.token === 'string' ? m.token : undefined, growths: isObj(m.growths) ? (m.growths as unknown as Record<string, Growth>) : undefined, names: readTeams(m.names, SPECIES_IDS) ?? undefined, session: typeof m.session === 'string' ? m.session.slice(0, 64) : undefined }
        : null;
    case 'inputs':
      return readInputs(m);
    case 'check':
      return isInt(m.tick) && typeof m.digest === 'string' ? { t: 'check', tick: m.tick, digest: m.digest.slice(0, 16) } : null;
    case 'hold':
      return m.why === null || m.why === 'reading' || m.why === 'paused' ? { t: 'hold', why: m.why, left: typeof m.left === 'number' && Number.isFinite(m.left) ? Math.max(0, Math.min(3600, m.left)) : 0 } : null;
    case 'leave':
      return { t: 'leave' };
    case 'ready':
      return { t: 'ready' };
    default:
      return null;
  }
}
