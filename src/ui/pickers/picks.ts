import type { BugSpecies } from '../../game/species';
import { SPECIES } from '../../game/species';
import { classesOf, mixedSquad } from '../../game/classes';
import { specialsAt } from '../../game/weapons';
import { MAX_TEAMS } from '../../game/sides';

/** What a match is set up with. */
export interface SetupChoice {
  scenario: string;
  /** How many teams (2 to MAX_TEAMS); the lists below hold MAX_TEAMS, the first `teams` of them play. */
  teams: number;
  species: BugSpecies[];
  /** Which of its species' special attacks each side takes (a weapon id; '': the first). */
  specials: string[];
  /** Each side's bugs' classes, in order (class ids; missing ones: the plain class). */
  members: string[][];
  players: string[];
  size: number;
  seconds: number;
  wind: number;
  seed: number;
  /** Nobody has levels in this match. */
  equal: boolean;
}

/** Who may play a side: a player at this PC, or the computer at a skill. */
export const PLAYERS: readonly (readonly [string, string])[] = [['human', 'You'], ['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard']];
/** The turn lengths one may pick, in seconds. */
export const SECONDS: readonly number[] = [15, 30, 45, 60];
/** The winds one may pick: how strong, and its name. */
export const WINDS: readonly (readonly [number, string])[] = [[0, 'Off'], [0.5, 'Breeze'], [1, 'Windy'], [1.6, 'Gale']];
/** The most bugs a team has. */
export const MOST_BUGS = 5;

/** The value `d` steps on from `now` in `list`, round and round (a value not in it counts as the first). */
export function turn(list: readonly number[], now: number, d: number): number {
  const i = Math.max(0, list.indexOf(now));
  return list[(i + d + list.length) % list.length];
}

/** How many teams `d` steps on from `teams` (2 to MAX_TEAMS, round and round). */
export const stepTeams = (teams: number, d: number): number => 2 + ((teams - 2 + d + (MAX_TEAMS - 1)) % (MAX_TEAMS - 1));

/** How many bugs a team `d` steps on from `size` (1 to MOST_BUGS, round and round). */
export const stepSize = (size: number, d: number): number => 1 + ((size - 1 + d + MOST_BUGS) % MOST_BUGS);

/** A side's bugs' classes, as many as it has bugs (missing or unknown ones: as a squad nobody changed has them). */
export function squadOf(species: string, size: number, members: readonly string[]): string[] {
  const own = classesOf(species).map((q) => q.id);
  // (a squad nobody changed: a mix of its species' classes, as the match gives it)
  const mix = mixedSquad(species, size);
  if (members.length === 0) return mix;
  const out: string[] = [];
  for (let k = 0; k < size; k++) out.push(own.includes(members[k]) ? members[k] : (mix[k] ?? own[0]));
  return out;
}

/** Side `i` takes another species (the `k`th, round and round): its special and its classes start anew. False: it had it. */
export function pickSpecies(c: SetupChoice, i: number, k: number): boolean {
  const s = SPECIES[((k % SPECIES.length) + SPECIES.length) % SPECIES.length];
  if (s === c.species[i]) return false;
  c.species[i] = s;
  c.specials[i] = '';
  c.members[i] = [];
  return true;
}

/** Side `i` takes the next of its species' special attacks it has played to (`reach`: its level; Infinity with no levels). */
export function nextSpecial(c: SetupChoice, i: number, reach: number): void {
  const own = specialsAt(c.species[i].id, reach);
  if (own.length === 0) return;
  const k = own.findIndex((w) => w.id === c.specials[i]);
  c.specials[i] = own[(Math.max(0, k) + 1) % own.length].id;
}

/** Side `i`'s bug `k` takes the next class of its species. */
export function nextClass(c: SetupChoice, i: number, k: number): void {
  const list = classesOf(c.species[i].id);
  const squad = squadOf(c.species[i].id, c.size, c.members[i]);
  const at = list.findIndex((q) => q.id === squad[k]);
  squad[k] = list[(at + 1) % list.length].id;
  c.members[i] = squad;
}
