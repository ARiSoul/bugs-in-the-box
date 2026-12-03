import type { Modifier } from './engine';
import { specialsAt } from './weapons';

/**
 * Classes as data: what a bug of a species may be within its team (a worker, a soldier...). A team is of one species; each
 * of its bugs is of a class of that species. A class changes the bug's attributes (modifiers on its `stats`, in the
 * engine's fixed order) and may bring a special attack of its own; more (its own abilities, passives, its look) comes as
 * the classes are filled in. Health is changed by whole points (`add`: a bug has 100), so it stays a whole number. A species' first class is its plain one: no modifiers, the team's special, as before classes.
 */
export interface ClassDef {
  readonly id: string;
  readonly species: string;
  readonly name: string;
  readonly about: string;
  readonly modifiers: readonly Omit<Modifier, 'id'>[];
  /** Its own special attack (a weapon id of its species'); none: the one its team took. */
  readonly special?: string;
  /** Its own skill (a weapon id: only a bug of this class has it). */
  readonly skill?: string;
  /** What it always does (see `Perk`). */
  readonly perks?: readonly Perk[];
  /** Render only: how big it is beside the plain one, and a colour for its marks (none: the species'). */
  readonly look?: { readonly scale?: number; readonly accent?: number };
}

/**
 * What a class always does, without being used:
 * - `free-works`: what it builds does not count in its team's works (each build's own uses still do);
 * - `pocket`: its team carries one more item (one, however many of it there are);
 * - `guard`: its allies near it take less from blasts (RULE.guard, within RULE.guardReach);
 * - `spare-burst`: its team has one more Burst;
 * - `wide-webs`: its webs are wider (RULE.wideWebs);
 * - `venom`: an enemy it hurts loses health as its next turns start (RULE.venom, RULE.venomTurns; never the last point);
 * - `clinging`: blasts throw it less far (RULE.clinging);
 * - `scavenger`: a box it opens heals it too (RULE.scavenger);
 * - `heavy`: gales do not move it, and blasts throw it less far (RULE.heavy);
 * - `soft-landing`: falls hurt it less (RULE.softLanding);
 * - `gatherer`: a box it opens loads its team's special too (RULE.gatherer);
 * - `last-stand`: weak (below RULE.lastStandBelow), its blows hurt more (RULE.lastStand);
 * - `quick-wings`: it flies faster (RULE.quickWings).
 * And on the mini-map (what its side sees there, or what the others see of it: `MapSight`; none of them is a rule):
 * - `trail-map`: what is in each box, and the enemies' decoys; `guard-post`, `far-sight`, `buzz`: hidden enemies near
 *   it (and, far sight, whose side has its special loaded); `lookout`: hidden enemies under it, from up high;
 * - `web-sense`: the webs, and any enemy held in one; `tremor-sense`: a hidden enemy that moved in its last turn, and
 *   its way; `alarm-map`: an enemy that hurt one of its side, for two of that side's turns; `waggle-dance`: the boxes on
 *   their way, where they will be put;
 * - `under-radar`: off the enemies' maps while it did not shoot in its last turn; `low-flight`: after a glide, till its
 *   next turn; `double-blip`: a false blip beside it on theirs.
 */
export type Perk = 'free-works' | 'pocket' | 'guard' | 'spare-burst' | 'wide-webs' | 'venom' | 'clinging' | 'scavenger' | 'heavy' | 'soft-landing' | 'gatherer' | 'last-stand' | 'quick-wings' | MapPerk;
/** The mini-map's perks (see `Perk`). */
export type MapPerk = 'trail-map' | 'guard-post' | 'far-sight' | 'web-sense' | 'tremor-sense' | 'lookout' | 'under-radar' | 'double-blip' | 'low-flight' | 'waggle-dance' | 'alarm-map' | 'buzz';

/** What a perk does, in a line (the setup, the HUD). */
export const PERK_TEXT: Readonly<Record<Perk, string>> = {
  'free-works': 'builds without using up the works',
  pocket: 'carries one more item',
  guard: 'allies near it take 15% less from blasts',
  'spare-burst': 'one more Burst',
  'wide-webs': 'its webs are a quarter wider',
  venom: 'who it hurts loses 4 as its next 2 turns start',
  clinging: 'blasts throw it half as far',
  scavenger: 'a box it opens heals it 10',
  heavy: 'gales do not move it; blasts throw it a fifth less far',
  'soft-landing': 'falls hurt it half',
  gatherer: 'a box it opens loads the special too',
  'last-stand': 'below 30 health, its blows hurt a fifth more',
  'quick-wings': 'it flies a fifth faster',
  'trail-map': "map: what is in each box, and the enemy's decoys",
  'guard-post': 'map: hidden enemies within 15 of it show',
  'far-sight': 'map: hidden enemies within 25 show, and whose special is loaded',
  'web-sense': 'map: the webs, and any enemy held in one',
  'tremor-sense': 'map: a hidden enemy that moved shows, and the way it went',
  lookout: 'map: from 10 up, hidden enemies under it (within 30) show',
  'under-radar': "map: off the enemy's while it did not shoot in its last turn",
  'double-blip': "map: two blips on the enemy's, one of them false",
  'low-flight': "map: off the enemy's after a glide, till its next turn",
  'waggle-dance': 'map: boxes on their way, where they will be put',
  'alarm-map': 'map: an enemy that hurts one of its side stays marked 2 turns',
  buzz: 'map: hidden enemies within 12 of it show',
};

const c = (o: ClassDef): ClassDef => Object.freeze(o);

export const CLASSES: readonly ClassDef[] = [
  c({ id: 'worker', species: 'ant', name: 'Worker', about: 'The colony at large.', modifiers: [], skill: 'scaffold', perks: ['free-works', 'pocket', 'trail-map'] }),
  c({ id: 'soldier', species: 'ant', name: 'Soldier', about: 'Big jaws, a big head: harder to bring down, slower.', modifiers: [{ attr: 'health', add: 15 }, { attr: 'speed', mul: 0.9 }], special: 'titan-lift', skill: 'grip', perks: ['guard', 'guard-post'], look: { scale: 1.12 } }),
  c({ id: 'scout', species: 'ant', name: 'Scout', about: 'Light and quick, on long legs.', modifiers: [{ attr: 'speed', mul: 1.15 }, { attr: 'jump', mul: 1.1 }, { attr: 'health', add: -10 }], special: 'ant-column', skill: 'scent-trail', perks: ['spare-burst', 'far-sight'], look: { scale: 0.92 } }),

  c({ id: 'weaver', species: 'spider', name: 'Weaver', about: 'Spins and waits.', modifiers: [], skill: 'tripwire', perks: ['wide-webs', 'web-sense'] }),
  c({ id: 'hunter', species: 'spider', name: 'Hunter', about: 'Strikes harder, takes less.', modifiers: [{ attr: 'damage', mul: 1.1 }, { attr: 'health', add: -10 }], special: 'web-bow', skill: 'pounce', perks: ['venom', 'tremor-sense'], look: { scale: 1.05 } }),
  c({ id: 'jumper', species: 'spider', name: 'Jumper', about: 'Leaps far.', modifiers: [{ attr: 'jump', mul: 1.2 }, { attr: 'jumpForward', mul: 1.15 }], special: 'egg-sac', skill: 'dragline', perks: ['clinging', 'lookout'], look: { scale: 0.9 } }),

  c({ id: 'scuttler', species: 'cockroach', name: 'Scuttler', about: 'Everywhere at once.', modifiers: [], skill: 'play-dead', perks: ['scavenger', 'under-radar'] }),
  c({ id: 'shield', species: 'cockroach', name: 'Shield', about: 'A heavy shell, a slow walk.', modifiers: [{ attr: 'health', add: 15 }, { attr: 'speed', mul: 0.88 }], special: 'blackout-swarm', skill: 'bodyguard', perks: ['heavy', 'double-blip'], look: { scale: 1.1 } }),
  c({ id: 'flyer', species: 'cockroach', name: 'Flyer', about: 'Wings that beat a gale.', modifiers: [{ attr: 'jump', mul: 1.12 }, { attr: 'speed', mul: 1.08 }, { attr: 'health', add: -8 }], special: 'wing-storm', skill: 'glide', perks: ['soft-landing', 'low-flight'], look: { scale: 0.95 } }),

  c({ id: 'forager', species: 'bee', name: 'Forager', about: 'Out in the field all day.', modifiers: [], skill: 'nectar-share', perks: ['gatherer', 'waggle-dance'] }),
  c({ id: 'guard', species: 'bee', name: 'Guard', about: 'Stands at the hive door: tougher, stings harder.', modifiers: [{ attr: 'health', add: 10 }, { attr: 'damage', mul: 1.08 }, { attr: 'breath', mul: 0.85 }], special: 'honey-fall', skill: 'alarm', perks: ['last-stand', 'alarm-map'], look: { scale: 1.08 } }),
  c({ id: 'drone', species: 'bee', name: 'Drone', about: 'Long in the air.', modifiers: [{ attr: 'breath', mul: 1.4 }, { attr: 'speed', mul: 1.05 }, { attr: 'health', add: -8 }], special: 'queens-flight', skill: 'hum', perks: ['quick-wings', 'buzz'], look: { scale: 1.04 } }),
];

/** The classes of a species, its plain one first. */
export const classesOf = (species: string): ClassDef[] => CLASSES.filter((q) => q.species === species);

/** A species' plain class (the first). */
export const plainClass = (species: string): ClassDef => {
  const q = classesOf(species)[0];
  if (!q) throw new Error(`no class for ${species}`);
  return q;
};

/** A squad nobody picked: its species' classes in turn, the other ones first (each bug of three a different class). */
export function mixedSquad(species: string, size: number): string[] {
  const list = classesOf(species).map((q) => q.id);
  return Array.from({ length: size }, (_, k) => list[(k + 1) % list.length]);
}

/** The class `id` of `species`, or its plain one where there is none such. */
export const classOf = (species: string, id?: string): ClassDef => CLASSES.find((q) => q.species === species && q.id === id) ?? plainClass(species);

/** Whether a class has a perk. */
export const hasPerk = (q: ClassDef, p: Perk): boolean => q.perks?.includes(p) === true;

/** A class's own special, if it has one and it is played to at `level` (none: its team's). */
export function classSpecial(q: ClassDef, level: number): string | undefined {
  if (!q.special) return undefined;
  return specialsAt(q.species, level).some((w) => w.id === q.special) ? q.special : undefined;
}
