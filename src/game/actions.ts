import { ITEM_KINDS, type ItemKind } from './items';
import { WEAPONS, type Weapon } from './weapons';

/**
 * Everything a bug can do, as one list of data: what its weapons, special attacks, builds, shelters and kept items have in
 * common. The hand, the quick slots and the inventory are made of it, so an action added here (or a weapon added there)
 * shows up by itself.
 */

/** Every bug's; only its creature's; its scenes, which load; what it builds and where it hides; jokes; what it keeps from boxes. */
export const CATEGORIES = ['common', 'special', 'skill', 'defence', 'gag', 'item'] as const;
export type Category = (typeof CATEGORIES)[number];

/** What it is of, or works by: rules will look at these, not at names. */
export type Tag = 'fire' | 'electric' | 'metal' | 'silk' | 'wax' | 'honey' | 'wood' | 'earth' | 'chitin' | 'alive' | 'sticky' | 'heal' | 'swarm' | 'blast' | 'dig' | 'air';

export interface Action {
  readonly id: string;
  readonly name: string;
  readonly category: Category;
  /** What picks it: a weapon (its index), or an item used at once. */
  readonly weapon: number;
  readonly item: ItemKind | null;
  readonly species?: string;
  readonly text: string;
  readonly tags: readonly Tag[];
}

/** Quick slots, and spaces for items: what a level will change. */
export const QUICK_SLOTS = 5;
export const BAG_SPACES = 5;

/** The boxes whose content is kept (the rest takes effect at once). */
export const KEPT: readonly ItemKind[] = ['patch', 'fuse', 'overclock', 'spring', 'crystal', 'magnet'];

const ABOUT: Readonly<Record<string, readonly [string, ...Tag[]]>> = {
  'solder-blob': ['A drop of molten solder. The wind pushes it.', 'fire', 'metal', 'blast'],
  capacitor: ['Bounces, and goes off after three seconds.', 'electric', 'blast'],
  'short-circuit': ['A small blast; arcs jump to who is near.', 'electric'],
  'soldering-iron': ['Digs a straight tunnel. No damage.', 'fire', 'dig'],
  'web-shot': ['Opens into a web that holds whoever is in it.', 'silk', 'sticky'],
  'web-bow': ['Fast and flat; hurts only the bug it hits.', 'silk'],
  'ant-column': ['A column you steer swarms the first enemy it meets.', 'alive', 'swarm'],
  'blackout-swarm': ['In the dark they come to the spot you mark.', 'alive', 'swarm'],
  'queens-flight': ['You fly the swarm; every ring makes it hurt more.', 'alive', 'swarm'],
  rampart: ['A wall of splinters and soil. Fire burns the splinters; the soil puts it out.', 'wood', 'earth'],
  'living-bridge': ['A bridge of workers: it closes a gap a turn while over half of it stands.', 'alive'],
  anthill: ['Keeps off 65% until it breaks.', 'earth'],
  'silk-curtain': ['Catches the first two enemy shots. Fire burns it; swarms stick to it.', 'silk'],
  'silk-span': ['A bridge of threads. Fire burns it; swarms stick to it.', 'silk'],
  'silk-funnel': ['Keeps off 55% until it breaks.', 'silk'],
  'shield-wall': ['A wall of moulted shields. No fire, no arcs; blasts tear more out of it.', 'chitin'],
  'scale-walk': ['A bridge of plates. No fire; blasts tear more out of it.', 'chitin'],
  husk: ['Keeps off 50% until it breaks; holds most.', 'chitin'],
  'comb-wall': ['A wall of comb. Fire melts it into a puddle that holds the others.', 'wax', 'honey'],
  'comb-span': ['A bridge of comb. Fire melts it into a puddle that holds the others.', 'wax', 'honey'],
  'wax-nest': ['Keeps off 60% until it breaks.', 'wax'],
  'titan-lift': ['A block torn out of the ground, thrown from over its head: it crushes where it lands.', 'earth'],
  'wing-storm': ['A gale beaten up before it: little harm, but it sweeps away every bug in its cone, off the map if they stand badly.', 'air'],
  'honey-fall': ['A comb dropped on the spot you mark: it hurts who is near and leaves honey that holds them. Fire turns the honey to caramel.', 'honey', 'wax', 'sticky'],
  'silk-swing': ['A thread shot up to a ceiling or a high wall (up to 40): it swings on it, you reel it in or out, lean it and let go; it bites the first enemy it hits, the harder the faster. A miss lands softly.', 'silk', 'alive'],
  'egg-sac': ['Thrown like a shot: where it lands it bursts into six spiderlings that run to the enemies near it (up to 20) and bite, with venom. The nearest first; what finds nobody is gone.', 'silk', 'alive', 'swarm'],
  grip: ['Soldiers only: it grabs an enemy right before it, bites (20) and throws it over its back.', 'alive'],
  scaffold: ['Workers only: a wall or bridge of your team near it grows back whole, and its fire goes out. Twice a match for each worker, once a turn; the turn goes on.', 'alive'],
  'scent-trail': ['Scouts only: the enemy nearest your aim is marked. For two of your turns you see it through walls, and your next blow on it hurts a quarter more. The turn goes on.', 'alive'],
  tripwire: ['Weavers only: a thread across the ground just before it. The first enemy that walks over it in its own turn is held there; it may still shoot. Twice a match for each weaver, once a turn; the turn goes on.', 'silk', 'sticky'],
  pounce: ['Hunters only: it leaps onto an enemy before it (up to 12) and bites (22).', 'alive'],
  dragline: ['Jumpers only: a thread to the wall or ceiling you aim at (up to 25); it pulls itself there and holds on. Three a match for each jumper, once a turn; the turn goes on.', 'silk'],
  'play-dead': ['Scuttlers only: it lies on its back till its next turn, instead of a shot. Nobody aims at it, and the first blow hurts half. Twice a match for each scuttler.', 'alive'],
  bodyguard: ['Shields only: the ally nearest it (up to 6): the first blow on it till its next turn hits the shield instead. Twice a match for each shield, once a turn; the turn goes on.', 'chitin'],
  glide: ['Flyers only: it opens its wings and glides along your aim, slowly, carried by the wind, and lands softly. Three a match for each flyer, once a turn; the turn goes on.', 'air'],
  'nectar-share': ['Foragers only: the hurt ally nearest it (up to 6) is healed (15). Twice a match for each forager, once a turn; the turn goes on.', 'honey', 'heal'],
  alarm: ['Guards only: an alarm scent; it and its allies near it (up to 10) hit a fifth harder with their next blow. Twice a match for each guard, once a turn; the turn goes on.', 'alive'],
  hum: ['Drones only: a loud hum pushes every bug near it (up to 7) away, unhurt. Twice a match for each drone, once a turn; the turn goes on.', 'air'],
  burrow: ['It digs along its aim and runs out through it. Three a match, once a turn; the turn goes on.', 'earth'],
  burst: ['It throws itself along its aim, far and fast, and lands softly. Twice a match; also while it gets away.', 'alive'],
  balloon: ['Shot like a blob: the bug it hits floats up under a balloon, the wind carrying it. A blast near it, or the end of its next turn, pops it: it falls from where it is. Under one, in its own turn: jump to pop it (the fall hurts, the turn goes on), or shoot from up there. One a match, more from gag boxes.'],
  'pollen-puff': ['Shot like a blob: a cloud of pollen where it lands (no harm). Every bug in it sneezes in its next turn: thrown backwards, and a shot it was charging goes off as a dribble. One a match, more from gag boxes.'],
  'decoy-box': ['Put down before the bug: a box like any other. The enemy that opens it gets a boxing glove in the face (thrown, dizzy) or a bite. Your own bugs pass it by; the turn goes on. One a match, more from gag boxes.'],
  'thermal-paste': ['Smeared where you stand: others stick in it. It conducts shocks to all in it.', 'metal', 'sticky'],
  patch: ['Heals 35% of its health.', 'heal'],
  fuse: ['The next blow hurts half; a shock not at all.', 'electric'],
  overclock: ['The next shot hits half as hard again.', 'electric', 'fire'],
  spring: ['Jumps high for its next turns.', 'metal'],
  crystal: ['Fifteen seconds more.', 'electric'],
  magnet: ['Pulls the nearest enemy over.', 'metal'],
};
const ITEM_NAMES: Partial<Record<ItemKind, string>> = { patch: 'Flux Patch', fuse: 'Fuse', overclock: 'Overclock', spring: 'Springs', crystal: 'Spare Crystal', magnet: 'Magnet' };

function categoryOf(w: Weapon): Category {
  if (w.kind === 'trap') return 'item';
  if (w.kind === 'balloon' || w.kind === 'pollen' || w.kind === 'decoy') return 'gag';
  if (w.cls) return 'skill';
  if (w.kind === 'burst' || w.kind === 'burrow') return 'skill';
  if (w.start !== undefined) return 'defence';
  if (w.sceneTicks > 0) return 'skill';
  return w.species ? 'special' : 'common';
}

export const ACTIONS: readonly Action[] = [
  ...WEAPONS.map((w, weapon): Action => {
    const [text, ...tags] = ABOUT[w.id] ?? [''];
    return { id: w.id, name: w.name, category: categoryOf(w), weapon, item: null, species: w.species, text, tags };
  }),
  ...KEPT.map((item): Action => {
    const [text, ...tags] = ABOUT[item];
    return { id: item, name: ITEM_NAMES[item] ?? item, category: 'item', weapon: -1, item, text, tags };
  }),
];

/** The action a weapon is. */
export const actionOf = (weapon: number): Action => ACTIONS[weapon];
export const itemIndex = (k: ItemKind): number => ITEM_KINDS.indexOf(k);

/** What a creature has in its quick slots to begin with: its skill, its wall, its bridge, its shelter. */
export function firstSlots(species: string, special?: string): string[] {
  const own = (f: (a: Action) => boolean): string => ACTIONS.find((a) => a.species === species && f(a))?.id ?? '';
  const kind = (k: string) => (a: Action): boolean => a.weapon >= 0 && WEAPONS[a.weapon].kind === k;
  return [special ?? own((a) => a.category === 'skill' && WEAPONS[a.weapon].sceneTicks > 0), own(kind('wall')), own(kind('bridge')), own(kind('shelter')), 'burst'];
}
