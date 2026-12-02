/**
 * Weapons as data. Every weapon is original (see docs/IDEAS.md); do not copy Worms weapons.
 *
 * Units: world units, seconds (fuse in ticks). Damage is in health points (a bug has 100).
 */
export type WeaponKind =
  /** The bug itself is thrown, fast, along its aim (Burst). */
  | 'burst'
  /** Projectile that explodes on the first contact with terrain or a bug. */
  | 'shell'
  /** Projectile that bounces and explodes when its fuse runs out. */
  | 'grenade'
  /** No projectile: digs a straight tunnel along the aim, right away. */
  | 'tunnel'
  /** Ants only: it digs along its aim and runs through what it dug, at once; the turn goes on. */
  | 'burrow'
  /** Projectile that spreads a sticky web where it lands (no blast, the terrain stays). */
  | 'web'
  /** Projectile that hurts only the bug it hits, the more the faster it flies, and opens a web where it ends. */
  | 'arrow'
  /** A column of small ants that charges over the surfaces, steered, and swarms the first enemy it meets. */
  | 'column'
  /** A block torn out of the ground before the bug and thrown from over its head: it crushes where it lands. */
  | 'lift'
  /** No projectile: the bug beats up a gale before it, at once; it throws every bug in a cone away, and hurts a little. */
  | 'gale'
  /** A swarm called in the dark, from everywhere, onto a marked spot: it covers every enemy near it. */
  | 'brood'
  /** A comb dropped from above onto a marked spot: it hurts every enemy near it and leaves a puddle of honey that holds them. */
  | 'comb'
  /** A swarm the player flies through the air, through rings that make it stronger, into whatever it meets. */
  | 'flock'
  /** Laid where the bug stands: it holds whoever of the other teams steps on it. */
  | 'trap'
  /** Built of solder, at once, and the turn goes on: a wall before the bug, or a bridge along its aim. */
  | 'wall'
  | 'bridge'
  /** The bug hides until its next turn, in the way of its species (instead of a shot). */
  | 'shelter'
  /** No projectile: the bug grabs an enemy right before it, bites, and throws it over its back, at once. */
  | 'melee'
  /** Its team's wall or bridge near it is mended: what was blown or burnt away grows back, its fire goes out; the turn goes on. */
  | 'mend'
  /** The enemy nearest its aim is marked by scent: its team sees it through walls a while, and its next blow on it hurts more; the turn goes on. */
  | 'scent'
  /** A thread strung across the ground just before the bug: the first enemy that walks over it in its own turn is held there. The turn goes on. */
  | 'wire'
  /** The bug leaps onto an enemy before it and bites it. Ends the turn. */
  | 'pounce'
  /** A thread shot at what the aim points to: the bug pulls itself there, and holds on. The turn goes on. */
  | 'dragline'
  /** A thread shot up at what the aim points to: the bug swings on it (the player steers, reels and lets go) and bites what it hits. */
  | 'swing'
  /** Thrown like a shot; where it lands it bursts into a brood that runs over the surfaces to the enemies near it and bites. */
  | 'sac'
  /** A balloon shot: it ties a balloon to the bug it hits, which floats up till the balloon is popped. */
  | 'balloon'
  /** A puff of pollen: every bug in its cloud sneezes in its next turn, when it cannot help it. */
  | 'pollen'
  /** A decoy box put down before the bug: an enemy that opens it gets a boxing glove on a spring, or a bite. */
  | 'decoy'
  /** The bug lies on its back till its next turn, instead of a shot: nobody aims at it, and the first blow hurts half. */
  | 'dead'
  /** The ally nearest it (within `reach`): the first blow on it till the bug's next turn is taken by the bug instead. The turn goes on. */
  | 'ward'
  /** The bug opens its wings and glides along its aim, slowly, carried by the wind; it lands softly. The turn goes on. */
  | 'glide'
  /** The ally nearest it (within `reach`) is healed. The turn goes on. */
  | 'heal'
  /** The bug and its allies near it (within `reach`) hit harder with their next blow. The turn goes on. */
  | 'alarm'
  /** Every bug near it (within `reach`) is pushed away, unhurt. The turn goes on. */
  | 'hum';

export interface Weapon {
  readonly id: string;
  readonly name: string;
  readonly kind: WeaponKind;
  /** Launch speed at full power (projectiles only). */
  readonly maxSpeed: number;
  /** How much of the wind acceleration the projectile feels (0 = none). */
  readonly windFactor: number;
  /** How much of gravity the projectile feels (1 = all). */
  readonly gravityFactor: number;
  /** Ticks until a grenade goes off. */
  readonly fuseTicks: number;
  /** Fraction of the speed kept along the normal after a bounce (grenade). */
  readonly bounce: number;
  /** Terrain removed by the explosion (also the reach of the damage, see BLAST_REACH). */
  readonly blastRadius: number;
  /** Damage at the centre of the blast. */
  readonly damage: number;
  /** Short Circuit: how many extra bugs an arc can jump to, how far, and how much each takes. */
  readonly arcs: number;
  readonly arcRange: number;
  readonly arcDamage: number;
  /** Tunnel: length and radius. */
  readonly tunnelLength: number;
  readonly tunnelRadius: number;
  /** Brood, comb: how far from the caller it can be marked, and how far round the mark it covers (it hurts less at the edge). */
  readonly markRange: number;
  readonly coverRadius: number;
  /** Web: its radius, and how many turns it lasts. */
  readonly webRadius: number;
  readonly webTurns: number;
  /** A special attack: its scene (ticks) plays when it is picked; then the bug stands, aims and fires. 0: none. */
  readonly sceneTicks: number;
  /** The only species that has it (none: every bug). */
  readonly species?: string;
  /** The only class of that species that has it (none: every bug of the species). */
  readonly cls?: string;
  /**
   * A use at a time (see Match.stock): from a box on the map, or, for what is built and where bugs hide, the uses a team
   * has in a match (`start`). Those share a total too (WORKS).
   */
  readonly found?: boolean;
  readonly start?: number;
  /** Its uses are its own: not part of WORKS. */
  readonly alone?: boolean;
  /** Shelter: how much of a blow it keeps off (0..1), and how much in all before it breaks. */
  readonly cover?: number;
  readonly coverHealth?: number;
  /** Built, hidden in: how far from the bug it may be put. A gale: how far it reaches. */
  readonly reach: number;
  /** A gale: how hard it throws a bug right before the bug (60% of that at its far end), and how wide its cone is (the cosine of half its angle). */
  readonly push?: number;
  readonly cone?: number;
  /** A special put aside: it is not offered (a team may still name it, for testing). */
  readonly off?: boolean;
  /** An egg sac: how many hatch from it. */
  readonly brood?: number;
  /** An egg sac rolled along the ground: the thread it is wound of (units: it bursts where that runs out), and how much speed it loses rolling (units/s²). */
  readonly thread?: number;
  readonly rub?: number;
  /** Render only. */
  readonly color: number;
}

const BASE = {
  maxSpeed: 0,
  windFactor: 0,
  gravityFactor: 1,
  fuseTicks: 0,
  bounce: 0,
  blastRadius: 0,
  damage: 0,
  arcs: 0,
  arcRange: 0,
  arcDamage: 0,
  tunnelLength: 0,
  tunnelRadius: 0,
  markRange: 0,
  coverRadius: 0,
  webRadius: 0,
  webTurns: 0,
  sceneTicks: 0,
  reach: 0,
} as const;

/** A drop of molten solder, flung hard. Explodes on impact; the wind pushes it. */
export const SOLDER_BLOB: Weapon = {
  ...BASE,
  id: 'solder-blob',
  name: 'Solder Blob',
  kind: 'shell',
  maxSpeed: 34,
  windFactor: 1,
  blastRadius: 5,
  damage: 42,
  color: 0xc8ccd4,
};

/** A capacitor about to burst: bounces around and goes off after 3 seconds. Heavy: ignores the wind. */
export const CAPACITOR: Weapon = {
  ...BASE,
  id: 'capacitor',
  name: 'Capacitor',
  kind: 'grenade',
  maxSpeed: 26,
  fuseTicks: 180,
  bounce: 0.45,
  blastRadius: 6,
  damage: 55,
  color: 0x2f6fd6,
};

/** Small blast on impact, then an electric arc jumps to the nearest bugs. */
export const SHORT_CIRCUIT: Weapon = {
  ...BASE,
  id: 'short-circuit',
  name: 'Short Circuit',
  kind: 'shell',
  maxSpeed: 30,
  windFactor: 0.6,
  blastRadius: 3,
  damage: 20,
  arcs: 2,
  arcRange: 14,
  arcDamage: 20,
  color: 0x8fe3ff,
};

/** Digs a thin straight tunnel along the aim. No damage: a way through, or a way down. */
export const SOLDERING_IRON: Weapon = {
  ...BASE,
  id: 'soldering-iron',
  name: 'Soldering Iron',
  kind: 'tunnel',
  tunnelLength: 14,
  tunnelRadius: 1.7,
  color: 0xff7a2f,
};

/** Spiders only: a ball of silk that opens into a web where it lands. It holds every bug but a spider. */
export const WEB_SHOT: Weapon = {
  ...BASE,
  id: 'web-shot',
  name: 'Web Shot',
  kind: 'web',
  species: 'spider',
  maxSpeed: 30,
  windFactor: 0.4,
  damage: 15,
  webRadius: 4.5,
  webTurns: 6,
  color: 0xf2f2ee,
};

/**
 * Spiders only, their special attack: it stands up, spins a bow of silk and draws it. The dart flies fast and flat and
 * hardly feels the wind; it hurts only the bug it hits, and bursts into a great web where it ends. No crater.
 */
export const WEB_BOW: Weapon = {
  ...BASE,
  id: 'web-bow',
  name: 'Web Bow',
  kind: 'arrow',
  species: 'spider',
  maxSpeed: 62,
  windFactor: 0.15,
  gravityFactor: 0.5,
  damage: 88,
  webRadius: 5.5,
  webTurns: 6,
  sceneTicks: 264,
  color: 0xf4f4ee,
};

/**
 * Ants only, their special attack: it calls its nest. A column of small ants charges over the terrain, up walls too,
 * and the player steers it (turn keys); it swarms the first enemy it meets and digs the ground away under it.
 */
export const ANT_COLUMN: Weapon = {
  ...BASE,
  id: 'ant-column',
  name: 'Ant Column',
  kind: 'column',
  species: 'ant',
  blastRadius: 3.6,
  damage: 12,
  sceneTicks: 270,
  color: 0xffb03a,
};

/**
 * Cockroaches only, their special attack: it rubs its wings and the lights fail. In the dark the player marks a spot
 * (only eyes show), cockroaches come to it from everywhere, and the light comes back on whoever they cover. No crater.
 */
export const BLACKOUT_SWARM: Weapon = {
  ...BASE,
  id: 'blackout-swarm',
  name: 'Blackout Swarm',
  kind: 'brood',
  species: 'cockroach',
  damage: 64,
  markRange: 48,
  coverRadius: 6,
  sceneTicks: 264,
  color: 0xffc46b,
};

/**
 * Bees only, their special attack: a ring of light runs round it and becomes a crown. The player flies the swarm for a
 * few seconds; every ring of pollen on the way makes it hurt more (RING_DAMAGE).
 */
export const QUEENS_FLIGHT: Weapon = {
  ...BASE,
  id: 'queens-flight',
  name: "Queen's Flight",
  kind: 'flock',
  species: 'bee',
  blastRadius: 2.4,
  damage: 46,
  sceneTicks: 204,
  color: 0xffc83a,
};
/** What each ring adds. */
export const RING_DAMAGE = 10;

/** From a box: thermal paste, smeared where the bug stands. Whoever of another team steps on it sticks. */
export const THERMAL_PASTE: Weapon = {
  ...BASE,
  id: 'thermal-paste',
  name: 'Thermal Paste',
  kind: 'trap',
  found: true,
  webRadius: 3.2,
  webTurns: 10,
  color: 0xb9c2cf,
};

/** What a box's dud does. */
export const DUD: Weapon = { ...BASE, id: 'dud', name: 'Dud', kind: 'shell', blastRadius: 3, damage: 24, color: 0xff7a2f };

/** How much a team builds and hides in a match, all kinds together (each has its own limit too). */
export const WORKS = 4;

const WORK = { ...BASE, found: true, start: 2 } as const;

/**
 * What each species builds and where it hides. Walls stop shots until they are blown away, bridges (and ramps) run along
 * the aim; building does not end the turn. Every species' wall and bridge are the same shape (see `build.ts`); they look
 * their own. Hiding takes the shot's place.
 */
export const RAMPART: Weapon = { ...WORK, id: 'rampart', name: 'Rampart', kind: 'wall', reach: 13, species: 'ant', color: 0xd9a85c };
export const LIVING_BRIDGE: Weapon = { ...WORK, id: 'living-bridge', name: 'Living Bridge', kind: 'bridge', reach: 9, species: 'ant', color: 0xd9774a };
export const ANTHILL: Weapon = { ...WORK, id: 'anthill', name: 'Anthill', kind: 'shelter', reach: 9, species: 'ant', cover: 0.65, coverHealth: 45, color: 0xc98a4a };

/** A spider's wall also catches the first CATCHES shots of the others that get to it. */
export const SILK_CURTAIN: Weapon = { ...WORK, id: 'silk-curtain', name: 'Silk Curtain', kind: 'wall', reach: 13, species: 'spider', color: 0xf2f2ee };
export const SILK_SPAN: Weapon = { ...WORK, id: 'silk-span', name: 'Silk Span', kind: 'bridge', reach: 9, species: 'spider', color: 0xe2e6ea };
export const SILK_FUNNEL: Weapon = { ...WORK, id: 'silk-funnel', name: 'Silk Funnel', kind: 'shelter', reach: 9, species: 'spider', cover: 0.55, coverHealth: 50, color: 0xd6dce2 };
export const CATCHES = 2;

export const SHIELD_WALL: Weapon = { ...WORK, id: 'shield-wall', name: 'Shield Wall', kind: 'wall', reach: 13, species: 'cockroach', color: 0xe0863c };
export const SCALE_WALK: Weapon = { ...WORK, id: 'scale-walk', name: 'Scale Walk', kind: 'bridge', reach: 9, species: 'cockroach', color: 0xc9702c };
export const HUSK: Weapon = { ...WORK, id: 'husk', name: 'Husk', kind: 'shelter', reach: 9, species: 'cockroach', cover: 0.5, coverHealth: 60, color: 0xb8622a };

export const COMB_WALL: Weapon = { ...WORK, id: 'comb-wall', name: 'Comb Wall', kind: 'wall', reach: 13, species: 'bee', color: 0xffc04a };
export const COMB_SPAN: Weapon = { ...WORK, id: 'comb-span', name: 'Comb Span', kind: 'bridge', reach: 9, species: 'bee', color: 0xffb02a };
export const WAX_NEST: Weapon = { ...WORK, id: 'wax-nest', name: 'Wax Nest', kind: 'shelter', reach: 9, species: 'bee', cover: 0.6, coverHealth: 50, color: 0xffd070 };

/** Every bug, a few times a match: it throws itself along its aim, far and fast, and lands softly. Also while it gets away. */
export const BURST: Weapon = { ...BASE, id: 'burst', name: 'Burst', kind: 'burst', found: true, start: 2, alone: true, maxSpeed: 21, color: 0x9fe8ff };

/**
 * Ants only, a special attack (the other one a team of ants may take): it tears a block out of the ground before it,
 * fifty times its weight, lifts it over its head and throws it. A hole where it stood, a crush where it lands.
 */
export const TITAN_LIFT: Weapon = {
  ...BASE,
  id: 'titan-lift',
  name: 'Titan Lift',
  kind: 'lift',
  species: 'ant',
  maxSpeed: 26,
  gravityFactor: 1.15,
  blastRadius: 5,
  damage: 55,
  tunnelRadius: 1.9,
  sceneTicks: 252,
  color: 0x9a7a52,
};

/** Ants only, a few times a match: it digs a tunnel as wide as it along its aim and runs out through it. Once a turn. */
export const BURROW: Weapon = { ...BASE, id: 'burrow', name: 'Burrow', kind: 'burrow', species: 'ant', found: true, start: 3, alone: true, tunnelRadius: 1.8, color: 0xc98a4a };

/** The cockroach's second special: it opens its wings and beats up a gale; little harm, but it sweeps bugs away, off the map if they stand badly. */
export const WING_STORM: Weapon = {
  ...BASE,
  id: 'wing-storm',
  name: 'Wing Storm',
  kind: 'gale',
  species: 'cockroach',
  damage: 18,
  reach: 28,
  push: 44,
  cone: 0.8,
  sceneTicks: 60,
  color: 0x9fd8ff,
};

/**
 * The bee's second special: it flies up and marks a spot; a great comb falls there from above and breaks. It hurts every
 * enemy near the spot (less at the edge) and leaves a wide puddle of honey that holds them (`webRadius`, `webTurns`: turns of
 * every team). Fire on honey turns it into a lump of caramel, solid ground.
 */
export const HONEY_FALL: Weapon = {
  ...BASE,
  id: 'honey-fall',
  name: 'Honey Fall',
  kind: 'comb',
  species: 'bee',
  damage: 55,
  markRange: 46,
  coverRadius: 6,
  webRadius: 6.5,
  webTurns: 2,
  sceneTicks: 150,
  color: 0xffb21e,
};

/** The soldier ant's skill: it grabs an enemy right before it in its jaws, bites, and throws it over its back. Ends the turn. */
export const GRIP: Weapon = { ...BASE, id: 'grip', name: 'Grip', kind: 'melee', species: 'ant', cls: 'soldier', damage: 20, reach: 2.4, push: 9, color: 0xc0583a };

/** The worker ant's skill: a wall or bridge of its team's near it is mended. Twice a match for each worker, once a turn; the turn goes on. */
export const SCAFFOLD: Weapon = { ...BASE, id: 'scaffold', name: 'Scaffold', kind: 'mend', species: 'ant', cls: 'worker', found: true, start: 2, alone: true, reach: 10, color: 0xd9a85c };

/** The scout ant's skill: the enemy nearest its aim is marked by scent. Twice a match for each scout, once a turn; the turn goes on. */
export const SCENT_TRAIL: Weapon = { ...BASE, id: 'scent-trail', name: 'Scent Trail', kind: 'scent', species: 'ant', cls: 'scout', found: true, start: 2, alone: true, reach: 60, cone: 0.9, color: 0xffc94a };

/** The weaver spider's skill: a tripwire across the way it faces, a little before it (up to `reach` wide); the enemy that walks over it is held (a web of `webRadius`, `webTurns`). */
export const TRIPWIRE: Weapon = { ...BASE, id: 'tripwire', name: 'Tripwire', kind: 'wire', species: 'spider', cls: 'weaver', found: true, start: 2, alone: true, reach: 12, webRadius: 2.2, webTurns: 1, color: 0xf2f2ee };

/** The hunter spider's skill: it leaps onto an enemy before it (within `reach`, in its `cone`, nothing between) and bites. */
export const POUNCE: Weapon = { ...BASE, id: 'pounce', name: 'Pounce', kind: 'pounce', species: 'spider', cls: 'hunter', damage: 22, reach: 12, cone: 0.9, color: 0x9a3cff };

/** The jumper spider's skill: a thread to the wall or ceiling its aim points to (within `reach`); it pulls itself there. */
export const DRAGLINE: Weapon = { ...BASE, id: 'dragline', name: 'Dragline', kind: 'dragline', species: 'spider', cls: 'jumper', found: true, start: 3, alone: true, reach: 25, color: 0xe2e6ea };

/** The scuttler cockroach's skill: it plays dead till its next turn. Twice a match for each scuttler; ends the turn. */
export const PLAY_DEAD: Weapon = { ...BASE, id: 'play-dead', name: 'Play Dead', kind: 'dead', species: 'cockroach', cls: 'scuttler', found: true, start: 2, alone: true, color: 0x8a5a3a };

/** The shield cockroach's skill: it guards the ally nearest it (within `reach`), taking the first blow on it. Twice a match for each shield, once a turn. */
export const BODYGUARD: Weapon = { ...BASE, id: 'bodyguard', name: 'Bodyguard', kind: 'ward', species: 'cockroach', cls: 'shield', found: true, start: 2, alone: true, reach: 6, color: 0x7fc8ff };

/** The flyer cockroach's skill: a long, slow glide along its aim (up to about `reach`), carried by the wind. Three a match for each flyer, once a turn. */
export const GLIDE: Weapon = { ...BASE, id: 'glide', name: 'Glide', kind: 'glide', species: 'cockroach', cls: 'flyer', found: true, start: 3, alone: true, reach: 30, maxSpeed: 12, windFactor: 0.8, color: 0xc9a27a };

/** The forager bee's skill: nectar for the hurt ally nearest it (within `reach`). Twice a match for each forager, once a turn. */
export const NECTAR_SHARE: Weapon = { ...BASE, id: 'nectar-share', name: 'Nectar Share', kind: 'heal', species: 'bee', cls: 'forager', found: true, start: 2, alone: true, reach: 6, color: 0xff7fa5 };

/** The guard bee's skill: an alarm scent; it and its allies within `reach` hit harder with their next blow. Twice a match for each guard, once a turn. */
export const ALARM: Weapon = { ...BASE, id: 'alarm', name: 'Alarm', kind: 'alarm', species: 'bee', cls: 'guard', found: true, start: 2, alone: true, reach: 10, color: 0xff8c3a };

/** The drone bee's skill: a loud hum that pushes every bug within `reach` away (`push`: how hard, right beside it), unhurt. Twice a match for each drone, once a turn. */
export const HUM: Weapon = { ...BASE, id: 'hum', name: 'Hum', kind: 'hum', species: 'bee', cls: 'drone', found: true, start: 2, alone: true, reach: 7, push: 15, color: 0xffe07a };

/**
 * The spider's second special: a thread shot up to a ceiling or a high wall; the spider is yanked up and swings on it, the
 * player reels it in or out, leans it aside and lets go, and it bites the first enemy it hits, the harder the faster it
 * goes (`damage` at SWING_FAST, 40% of it slow). A miss lands softly.
 */
export const SILK_SWING: Weapon = {
  ...BASE,
  id: 'silk-swing',
  name: 'Silk Swing',
  kind: 'swing',
  species: 'spider',
  damage: 75,
  reach: 40,
  push: 16,
  sceneTicks: 96,
  color: 0xe8eef2,
  // (put aside: it needs a ceiling or a ledge over the enemy, and too often there is none; kept for later, see IDEAS)
  off: true,
};

/**
 * The spider's second special: an egg sac bowled along the ground (its way, and how hard: no arc, no wind). It rolls over
 * what is there, down slopes, off edges and back off walls, unwinding as it goes, and the player steers it as it rolls
 * (the turn keys, as an ant column); it bursts on the first enemy it meets, or
 * where its `thread` runs out or it stops. Then `brood` spiderlings run over the surfaces to the enemies within
 * `coverRadius` of it (the nearest first, shared out), each biting once (`damage`), with venom. What finds no enemy, or no
 * way to it in time, is gone.
 */
export const EGG_SAC: Weapon = {
  ...BASE,
  id: 'egg-sac',
  name: 'Egg Sac',
  kind: 'sac',
  species: 'spider',
  maxSpeed: 22,
  windFactor: 0,
  bounce: 0.3,
  thread: 44,
  rub: 5.5,
  damage: 14,
  coverRadius: 20,
  brood: 6,
  sceneTicks: 150,
  color: 0xf0e6c8,
};

/**
 * For every species, a use a match (and more from boxes): a shot that ties a balloon to the bug it hits. The bug floats
 * up, the wind carrying it, and hangs there; a blast near the balloon pops it, and so does the end of that bug's own next
 * turn: it falls from where it is. In that turn its player may pop it with the jump key (the fall hurts, but the turn goes
 * on, down on the ground), or shoot from up there (a plain shot only).
 */
export const BALLOON: Weapon = { ...BASE, id: 'balloon', name: 'Balloon', kind: 'balloon', found: true, start: 1, alone: true, maxSpeed: 26, windFactor: 1, color: 0xff4d6d };

/**
 * For every species, a use a match (and more from boxes): a shot that bursts into a cloud of pollen (`coverRadius`), no
 * harm, no crater. Every bug in it sneezes in its next turn, a few times when it cannot help it: each sneeze throws it
 * backwards, and loses the charge of a shot it was charging.
 */
export const POLLEN_PUFF: Weapon = { ...BASE, id: 'pollen-puff', name: 'Pollen Puff', kind: 'pollen', found: true, start: 1, alone: true, maxSpeed: 26, windFactor: 1.2, coverRadius: 5, color: 0xffd23a };

/**
 * For every species, a use a match (and more from boxes): a box put down before the bug, just like those that come with
 * something in them. The enemy that opens it gets a boxing glove on a spring in the face (thrown, hurt a little, dizzy)
 * or, now and then, a cockroach that bites. The turn goes on.
 */
export const DECOY_BOX: Weapon = { ...BASE, id: 'decoy-box', name: 'Decoy Box', kind: 'decoy', found: true, start: 1, alone: true, reach: 2.6, damage: 8, color: 0xc9a46a };

export const WEAPONS: readonly Weapon[] = [SOLDER_BLOB, CAPACITOR, SHORT_CIRCUIT, SOLDERING_IRON, WEB_SHOT, WEB_BOW, ANT_COLUMN, BLACKOUT_SWARM, THERMAL_PASTE, QUEENS_FLIGHT, RAMPART, LIVING_BRIDGE, ANTHILL, SILK_CURTAIN, SILK_SPAN, SILK_FUNNEL, SHIELD_WALL, SCALE_WALK, HUSK, COMB_WALL, COMB_SPAN, WAX_NEST, BURST, BURROW, TITAN_LIFT, WING_STORM, HONEY_FALL, GRIP, SCAFFOLD, SCENT_TRAIL, TRIPWIRE, POUNCE, DRAGLINE, PLAY_DEAD, BODYGUARD, GLIDE, NECTAR_SHARE, ALARM, HUM, SILK_SWING, EGG_SAC, BALLOON, POLLEN_PUFF, DECOY_BOX];

/** The special attacks a species may take into a match (a team takes one). */
export function specialsOf(species: string): Weapon[] {
  return WEAPONS.filter((w) => w.sceneTicks > 0 && w.species === species && !w.off);
}

/** The level at which a species' 1st, 2nd... special attack can be taken into a match (played to be unlocked). */
export const SPECIAL_AT: readonly number[] = [1, 3];

/** The special attacks a species may take at `level` (all of them, with no levels: `Infinity`). */
export function specialsAt(species: string, level: number): Weapon[] {
  return specialsOf(species).filter((_, i) => level >= (SPECIAL_AT[i] ?? SPECIAL_AT[SPECIAL_AT.length - 1]));
}

/** Whether a bug of this species has the weapon. */
export function hasWeapon(species: string, w: Weapon): boolean {
  return !w.found && (w.species === undefined || w.species === species);
}

const BY_ID = new Map(WEAPONS.map((w, i) => [w.id, i]));
/** A weapon's index in `WEAPONS`, by its id (a match's tuned copy finds its place too); -1: none. */
export function weaponIndex(w: Pick<Weapon, 'id'>): number {
  return BY_ID.get(w.id) ?? -1;
}
