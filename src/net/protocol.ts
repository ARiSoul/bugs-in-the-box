import { GONE, type InputChange, type MatchSetup } from '../sim/record';

/**
 * What a match's players and the room server say to each other while it is played (JSON over a WebSocket; protocol 2,
 * `protocol2.ts`, carries these inside its own messages). A match goes over the wire as its setup and its inputs: each
 * client simulates it, and the server too, to check. Pure data, shared by both sides.
 */

/** A batch of inputs of the ticks `from` to `upTo` (not included), from the player whose turn they are. */
export interface Inputs {
  readonly t: 'inputs';
  readonly from: number;
  readonly upTo: number;
  readonly changes: readonly InputChange[];
}

export type ToServer =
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
  /** Every seat is taken: the match, as every seat plays it, and every input so far (for one that comes back). */
  | { readonly t: 'start'; readonly setup: MatchSetup; readonly inputs: readonly InputChange[]; readonly known: number }
  | Inputs
  /** The other holds the match on its turn: why, and how long it still may (null: it goes on). */
  | { readonly t: 'held'; readonly seat: number; readonly why: HoldWhy | null; readonly left: number }
  /** A client's match went another way from the server's at this checkpoint. */
  | { readonly t: 'desync'; readonly tick: number; readonly seat: number }
  /** The match ended and the server kept it (`id`): where each seat finished, and its ratings before and after (a ranked one). */
  | { readonly t: 'result'; readonly id: number; readonly ranked: boolean; readonly players: readonly { readonly seat: number; readonly place: number; readonly xp: number; readonly ratings: Readonly<Record<string, { before: number; after: number }>> }[]; readonly goals?: readonly GoalMoved[] }
  /** One of this seat's goals the match has just finished (it is kept if the match is played to the end). */
  | { readonly t: 'goal'; readonly goal: GoalMoved }
  /** The server plays `seat` itself (`on`), its player gone or holding the match too long; or no longer. */
  | { readonly t: 'standIn'; readonly seat: number; readonly on: boolean }
  /** What was sent was not taken (not its turn, a tick out of order...). */
  | { readonly t: 'refused'; readonly why: string };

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
