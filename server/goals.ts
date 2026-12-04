import type { Config } from './config';
import type { Store, User } from './store';

/**
 * Goals: what a player is asked to do in matches the server keeps (solo ones too; casual and ranked), and what it
 * gives. Four kinds:
 * - daily: a few a UTC day, picked for each player from a pool by a seed (its account and the day); one may be swapped
 *   a day for another of the pool;
 * - weekly: the same, a UTC week (from Monday), bigger;
 * - quests: a chain of steps for each creature, one after another;
 * - achievements: for good, counted over every match.
 * Each counts one of the numbers a room keeps of a side (`stats`), or a win, or a match, in matches that pass its
 * filter (a creature, a map, ranked). Only a seat with an account that played to the end counts. All are data.
 */

/** What a goal counts: a number of the side's stats, a win, or a match played. */
export type Count = 'matches' | 'wins' | 'damage' | 'kills' | 'blocked' | 'boxes' | 'shots' | 'balloons' | 'sneezes' | 'gotchas' | 'specials' | 'builds' | 'offMap';

export type GoalKind = 'daily' | 'weekly' | 'quest' | 'achievement';

/** What a goal gives: a title, a badge, a name colour (owned for good), or a boon for some games. */
export interface Reward {
  readonly kind: 'title' | 'badge' | 'colour' | 'boon';
  readonly id: string;
}

export interface Goal {
  readonly id: string;
  readonly kind: GoalKind;
  readonly text: string;
  readonly count: Count;
  readonly need: number;
  /** Only matches with this creature, on this map, or ranked. */
  readonly species?: string;
  readonly scenario?: string;
  readonly ranked?: boolean;
  /** A quest's: its creature's chain, and its place in it (from 0). */
  readonly quest?: string;
  readonly step?: number;
  readonly reward?: Reward;
}

/** A title, a badge or a colour a player may own and show; a boon, and how many games it lasts (the server's setting for each kind). */
export interface RewardDef {
  readonly kind: Reward['kind'];
  readonly id: string;
  readonly text: string;
  /** A colour's (CSS), a badge's (a short sign). */
  readonly look?: string;
}

export const REWARDS: readonly RewardDef[] = [
  { kind: 'boon', id: 'extra-gag', text: 'One more use of each gag' },
  { kind: 'boon', id: 'extra-item', text: 'A Flux Patch more to start with' },
  { kind: 'boon', id: 'twice', text: 'Two builds in one turn, once more a match' },
  { kind: 'title', id: 'colony-captain', text: 'Colony Captain' },
  { kind: 'title', id: 'web-master', text: 'Web Master' },
  { kind: 'title', id: 'survivor', text: 'The Survivor' },
  { kind: 'title', id: 'queens-own', text: "The Queen's Own" },
  { kind: 'title', id: 'prankster', text: 'Prankster' },
  { kind: 'title', id: 'bouncer', text: 'Bouncer' },
  { kind: 'title', id: 'veteran', text: 'Veteran' },
  { kind: 'colour', id: 'ant-red', text: 'Ant red', look: '#e0533c' },
  { kind: 'colour', id: 'silk-violet', text: 'Silk violet', look: '#a07de0' },
  { kind: 'colour', id: 'shell-amber', text: 'Shell amber', look: '#d19a3a' },
  { kind: 'colour', id: 'honey-gold', text: 'Honey gold', look: '#f2c230' },
  { kind: 'colour', id: 'ranked-teal', text: 'Ranked teal', look: '#2fc4b2' },
  { kind: 'badge', id: 'first-win', text: 'First win', look: '★' },
  { kind: 'badge', id: 'hundred', text: 'A hundred knocked out', look: '✚' },
  { kind: 'badge', id: 'balloonist', text: 'Balloonist', look: '◯' },
  { kind: 'badge', id: 'off-the-edge', text: 'Off the edge', look: '↧' },
  { kind: 'badge', id: 'ranked-ten', text: 'Ten ranked wins', look: '♛' },
  { kind: 'badge', id: 'builder', text: 'Builder', look: '▦' },
];

const g = (q: Goal): Goal => Object.freeze(q);
const boon = (id: string): Reward => ({ kind: 'boon', id });

/** The daily pool: each a match or two's worth. */
const DAILY: readonly Goal[] = [
  g({ id: 'd-play', kind: 'daily', text: 'Play 3 matches', count: 'matches', need: 3, reward: boon('extra-item') }),
  g({ id: 'd-win', kind: 'daily', text: 'Win a match', count: 'wins', need: 1, reward: boon('twice') }),
  g({ id: 'd-damage', kind: 'daily', text: 'Deal 300 damage', count: 'damage', need: 300, reward: boon('extra-item') }),
  g({ id: 'd-kills', kind: 'daily', text: 'Knock out 3 bugs', count: 'kills', need: 3, reward: boon('twice') }),
  g({ id: 'd-boxes', kind: 'daily', text: 'Open 3 boxes', count: 'boxes', need: 3, reward: boon('extra-gag') }),
  g({ id: 'd-balloons', kind: 'daily', text: 'Tie 2 balloons on enemies', count: 'balloons', need: 2, reward: boon('extra-gag') }),
  g({ id: 'd-sneezes', kind: 'daily', text: 'Make enemies sneeze twice', count: 'sneezes', need: 2, reward: boon('extra-gag') }),
  g({ id: 'd-gotcha', kind: 'daily', text: 'Catch an enemy with a decoy box', count: 'gotchas', need: 1, reward: boon('extra-gag') }),
  g({ id: 'd-specials', kind: 'daily', text: 'Use 2 special attacks', count: 'specials', need: 2, reward: boon('twice') }),
  g({ id: 'd-builds', kind: 'daily', text: 'Build 3 times', count: 'builds', need: 3, reward: boon('extra-item') }),
  g({ id: 'd-off', kind: 'daily', text: 'Throw an enemy off the map', count: 'offMap', need: 1, reward: boon('twice') }),
  g({ id: 'd-desk', kind: 'daily', text: 'Play a match on the Desk', count: 'matches', need: 1, scenario: 'desk', reward: boon('extra-item') }),
  g({ id: 'd-car', kind: 'daily', text: 'Play a match on the Car Dashboard', count: 'matches', need: 1, scenario: 'car', reward: boon('extra-item') }),
  g({ id: 'd-ant', kind: 'daily', text: 'Win a match with ants', count: 'wins', need: 1, species: 'ant', reward: boon('twice') }),
  g({ id: 'd-spider', kind: 'daily', text: 'Win a match with spiders', count: 'wins', need: 1, species: 'spider', reward: boon('twice') }),
  g({ id: 'd-cockroach', kind: 'daily', text: 'Win a match with cockroaches', count: 'wins', need: 1, species: 'cockroach', reward: boon('twice') }),
  g({ id: 'd-bee', kind: 'daily', text: 'Win a match with bees', count: 'wins', need: 1, species: 'bee', reward: boon('twice') }),
];

/** The weekly pool: bigger. */
const WEEKLY: readonly Goal[] = [
  g({ id: 'w-play', kind: 'weekly', text: 'Play 12 matches', count: 'matches', need: 12, reward: boon('twice') }),
  g({ id: 'w-win', kind: 'weekly', text: 'Win 5 matches', count: 'wins', need: 5, reward: boon('twice') }),
  g({ id: 'w-damage', kind: 'weekly', text: 'Deal 2500 damage', count: 'damage', need: 2500, reward: boon('extra-item') }),
  g({ id: 'w-kills', kind: 'weekly', text: 'Knock out 20 bugs', count: 'kills', need: 20, reward: boon('extra-item') }),
  g({ id: 'w-specials', kind: 'weekly', text: 'Use 10 special attacks', count: 'specials', need: 10, reward: boon('twice') }),
  g({ id: 'w-gags', kind: 'weekly', text: 'Tie 8 balloons on enemies', count: 'balloons', need: 8, reward: boon('extra-gag') }),
  g({ id: 'w-boxes', kind: 'weekly', text: 'Open 15 boxes', count: 'boxes', need: 15, reward: boon('extra-gag') }),
  g({ id: 'w-off', kind: 'weekly', text: 'Throw 5 enemies off the map', count: 'offMap', need: 5, reward: boon('extra-item') }),
  g({ id: 'w-ranked', kind: 'weekly', text: 'Win 2 ranked matches', count: 'wins', need: 2, ranked: true, reward: boon('extra-item') }),
];

/** A creature's chain of five steps; the last gives its title and colour (the colour, one step before). */
function chain(species: string, name: string, title: string, colour: string): Goal[] {
  const steps: Omit<Goal, 'id' | 'kind' | 'quest' | 'step' | 'species'>[] = [
    { text: `Play 3 matches with ${name}`, count: 'matches', need: 3 },
    { text: `Knock out 8 bugs with ${name}`, count: 'kills', need: 8 },
    { text: `Use 4 special attacks with ${name}`, count: 'specials', need: 4 },
    { text: `Deal 1500 damage with ${name}`, count: 'damage', need: 1500, reward: { kind: 'colour', id: colour } },
    { text: `Win 5 matches with ${name}`, count: 'wins', need: 5, reward: { kind: 'title', id: title } },
  ];
  return steps.map((s, i) => g({ ...s, id: `q-${species}-${i + 1}`, kind: 'quest', quest: species, step: i, species }));
}

const QUESTS: readonly Goal[] = [
  ...chain('ant', 'ants', 'colony-captain', 'ant-red'),
  ...chain('spider', 'spiders', 'web-master', 'silk-violet'),
  ...chain('cockroach', 'cockroaches', 'survivor', 'shell-amber'),
  ...chain('bee', 'bees', 'queens-own', 'honey-gold'),
];

const ACHIEVEMENTS: readonly Goal[] = [
  g({ id: 'a-first-win', kind: 'achievement', text: 'Win your first match', count: 'wins', need: 1, reward: { kind: 'badge', id: 'first-win' } }),
  g({ id: 'a-hundred', kind: 'achievement', text: 'Knock out 100 bugs', count: 'kills', need: 100, reward: { kind: 'badge', id: 'hundred' } }),
  g({ id: 'a-balloonist', kind: 'achievement', text: 'Tie 25 balloons on enemies', count: 'balloons', need: 25, reward: { kind: 'badge', id: 'balloonist' } }),
  g({ id: 'a-prankster', kind: 'achievement', text: 'Catch 10 enemies with decoy boxes', count: 'gotchas', need: 10, reward: { kind: 'title', id: 'prankster' } }),
  g({ id: 'a-bouncer', kind: 'achievement', text: 'Throw 25 enemies off the map', count: 'offMap', need: 25, reward: { kind: 'title', id: 'bouncer' } }),
  g({ id: 'a-off', kind: 'achievement', text: 'Throw an enemy off the map', count: 'offMap', need: 1, reward: { kind: 'badge', id: 'off-the-edge' } }),
  g({ id: 'a-builder', kind: 'achievement', text: 'Build 50 times', count: 'builds', need: 50, reward: { kind: 'badge', id: 'builder' } }),
  g({ id: 'a-veteran', kind: 'achievement', text: 'Play 100 matches', count: 'matches', need: 100, reward: { kind: 'title', id: 'veteran' } }),
  g({ id: 'a-ranked-ten', kind: 'achievement', text: 'Win 10 ranked matches', count: 'wins', need: 10, ranked: true, reward: { kind: 'badge', id: 'ranked-ten' } }),
  g({ id: 'a-ranked-colour', kind: 'achievement', text: 'Win 25 ranked matches', count: 'wins', need: 25, ranked: true, reward: { kind: 'colour', id: 'ranked-teal' } }),
];

export const GOALS: readonly Goal[] = [...DAILY, ...WEEKLY, ...QUESTS, ...ACHIEVEMENTS];
const BY_ID = new Map(GOALS.map((q) => [q.id, q]));
export const goalById = (id: string): Goal | undefined => BY_ID.get(id);
export const rewardById = (kind: Reward['kind'], id: string): RewardDef | undefined => REWARDS.find((r) => r.kind === kind && r.id === id);

/** A player's level, from all the experience the server gave it (every creature's): 1 to 50, each a hundred more than the last. */
export const PLAYER_LEVELS = 50;
export function playerLevel(xp: number): { level: number; into: number; next: number } {
  let level = 1;
  let left = Math.max(0, Math.floor(xp));
  for (let need = 200; level < PLAYER_LEVELS && left >= need; need += 100) {
    left -= need;
    level++;
  }
  return { level, into: left, next: level >= PLAYER_LEVELS ? 0 : 200 + (level - 1) * 100 };
}

/** A look as others see it: the title's text, the colour's CSS, the badges' signs and names; only what is owned. */
export interface LookView {
  readonly title: string | null;
  readonly colour: string | null;
  readonly badges: readonly { readonly id: string; readonly look: string; readonly text: string }[];
}

/** The badges a player may show at once. */
export const BADGES_SHOWN = 3;

const DAY = 24 * 3600 * 1000;
/** The UTC day of a time (days since 1970), and its UTC week (weeks since the Monday before 1970: 1 January 1970 was a Thursday). */
export const dayOf = (t: number): number => Math.floor(t / DAY);
export const weekOf = (t: number): number => Math.floor((dayOf(t) + 3) / 7);
/** When the day and the week that hold `t` end (ms), for the page's countdown. */
export const dayEnds = (t: number): number => (dayOf(t) + 1) * DAY;
export const weekEnds = (t: number): number => ((weekOf(t) + 1) * 7 - 3) * DAY;

/** A goal as a player sees it: how far, whether done (when), what it gives; a daily or weekly one, its slot. */
export interface GoalView {
  readonly id: string;
  readonly kind: GoalKind;
  readonly text: string;
  readonly value: number;
  readonly need: number;
  readonly done: boolean;
  readonly reward: (RewardDef & { games?: number }) | null;
  readonly slot?: number;
}

/** An open goal, and how far a player already is with it. */
export interface Ahead {
  readonly goal: Goal;
  readonly value: number;
}

/** A seat's part of a match, as goals read it. */
export interface Played {
  readonly species: string;
  readonly scenario: string;
  /** A ranked match that was rated for this seat (one that was not is, to the goals, a match like any other). */
  readonly ranked: boolean;
  readonly won: boolean;
  readonly stats: Readonly<Record<string, number>>;
}

/** A small, fixed hash (FNV-1a) for the seeds: the same pick on every server. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/** What a goal counts in one match (0: the match does not pass its filter). */
export function countOf(q: Goal, p: Played): number {
  if (q.species && q.species !== p.species) return 0;
  if (q.scenario && q.scenario !== p.scenario) return 0;
  if (q.ranked && !p.ranked) return 0;
  if (q.count === 'matches') return 1;
  if (q.count === 'wins') return p.won ? 1 : 0;
  return Math.max(0, Math.floor(p.stats[q.count] ?? 0));
}

/** The keys progress is kept under: a daily or weekly goal's for its period, a quest's or achievement's for good. */
const keyOf = (q: Goal, now: number): string => (q.kind === 'daily' ? `d${dayOf(now)}:${q.id}` : q.kind === 'weekly' ? `w${weekOf(now)}:${q.id}` : q.id);
const periodOf = (kind: 'daily' | 'weekly', now: number): string => (kind === 'daily' ? `d${dayOf(now)}` : `w${weekOf(now)}`);

export class Goals {
  constructor(
    private readonly store: Store,
    private readonly config: Config,
  ) {}

  /** What a player shows: what it chose, only as far as it owns it. */
  lookOf(user: number): LookView {
    const look = this.store.profile(user).look ?? {};
    const owned = new Set(this.store.rewardsOf(user).map((r) => `${r.kind}:${r.id}`));
    const has = (kind: string, id: string | undefined): id is string => id !== undefined && owned.has(`${kind}:${id}`);
    return {
      title: has('title', look.title) ? (rewardById('title', look.title)?.text ?? null) : null,
      colour: has('colour', look.colour) ? (rewardById('colour', look.colour)?.look ?? null) : null,
      badges: (look.badges ?? [])
        .filter((b) => has('badge', b))
        .slice(0, BADGES_SHOWN)
        .map((b) => rewardById('badge', b) as RewardDef)
        .map((d) => ({ id: d.id, look: d.look ?? '', text: d.text })),
    };
  }

  /** Choose what to show (null, or none: nothing of that). Why not (null: done): one not owned. */
  setLook(user: number, raw: Record<string, unknown>): string | null {
    const owned = new Set(this.store.rewardsOf(user).map((r) => `${r.kind}:${r.id}`));
    const one = (kind: string, v: unknown): string | undefined | false => (v === null || v === undefined || v === '' ? undefined : typeof v === 'string' && owned.has(`${kind}:${v}`) ? v : false);
    const title = one('title', raw.title);
    const colour = one('colour', raw.colour);
    const list = Array.isArray(raw.badges) ? raw.badges : [];
    const badges = list.map((b) => one('badge', b));
    if (title === false || colour === false || badges.some((b) => b === false || b === undefined)) return 'only what you own';
    if (badges.length > BADGES_SHOWN || new Set(badges).size !== badges.length) return `up to ${BADGES_SHOWN} badges, each once`;
    const p = this.store.profile(user);
    this.store.setProfile(user, { ...p, look: { ...(title ? { title } : {}), ...(colour ? { colour } : {}), ...(badges.length > 0 ? { badges: badges as string[] } : {}) } });
    return null;
  }

  /** What a player owns (titles, badges, colours), its boons and the games each has left, its level. */
  rewards(user: number, xp: number): { owned: (RewardDef & { got: number })[]; boons: (RewardDef & { games: number })[]; level: ReturnType<typeof playerLevel> } {
    return {
      owned: this.store.rewardsOf(user).flatMap((r) => {
        const d = rewardById(r.kind as Reward['kind'], r.id);
        return d ? [{ ...d, got: r.got }] : [];
      }),
      boons: this.store.boonsOf(user).flatMap((b) => {
        const d = rewardById('boon', b.id);
        return d ? [{ ...d, games: b.games }] : [];
      }),
      level: playerLevel(xp),
    };
  }

  /**
   * A player's daily (or weekly) goals now: picked the first time they are asked for in the period, by a seed, and kept
   * (a swap changes one). As many as the server's setting.
   */
  slots(user: number, kind: 'daily' | 'weekly', now: number): Goal[] {
    const period = periodOf(kind, now);
    const kept = this.store.goalSlots(user, period);
    const n = this.config.get(kind === 'daily' ? 'dailyGoals' : 'weeklyGoals');
    const pool = kind === 'daily' ? DAILY : WEEKLY;
    const out = kept.map((id) => goalById(id)).filter((q): q is Goal => q !== undefined);
    for (let slot = out.length; slot < Math.min(n, pool.length); slot++) {
      const q = this.pick(pool, out, `${user}:${period}:${slot}`);
      this.store.setGoalSlot(user, period, slot, q.id);
      out.push(q);
    }
    return out.slice(0, n);
  }

  /** One of a pool not already held, by a seed. */
  private pick(pool: readonly Goal[], held: readonly Goal[], seed: string): Goal {
    const free = pool.filter((q) => !held.includes(q));
    return free[hash(seed) % free.length];
  }

  /** Swap a daily goal (not done yet) for another, so many times a day. Why not (null: done). */
  reroll(user: number, slot: number, now: number): string | null {
    const day = dayOf(now);
    if (this.store.rerolls(user, day) >= this.config.get('dailyRerolls')) return 'no more swaps today';
    const held = this.slots(user, 'daily', now);
    const q = held[slot];
    if (!q) return 'no such goal';
    if (this.store.goalProgress(user, keyOf(q, now)).done !== null) return 'that goal is done';
    const next = this.pick(DAILY, held, `${user}:d${day}:${slot}:swap${this.store.rerolls(user, day)}`);
    this.store.setGoalSlot(user, `d${day}`, slot, next.id);
    this.store.addReroll(user, day);
    return null;
  }

  /** The goals a match may count for a player now: its daily and weekly ones, each creature's next quest step, every achievement not done. */
  private open(user: number, now: number): Goal[] {
    const quests = [...new Set(QUESTS.map((q) => q.quest as string))].flatMap((chainOf) => {
      const next = QUESTS.find((q) => q.quest === chainOf && this.store.goalProgress(user, q.id).done === null);
      return next ? [next] : [];
    });
    return [...this.slots(user, 'daily', now), ...this.slots(user, 'weekly', now), ...quests, ...ACHIEVEMENTS].filter((q) => this.store.goalProgress(user, keyOf(q, now)).done === null);
  }

  /**
   * A player's open goals a match may finish while it is played, each with how far it already is (not those that count
   * matches or wins: a match gives those at its end). Read once, as the match starts.
   */
  ahead(user: number, now: number): Ahead[] {
    return this.open(user, now)
      .filter((q) => q.count !== 'matches' && q.count !== 'wins')
      .map((q) => ({ goal: q, value: this.store.goalProgress(user, keyOf(q, now)).value }));
  }

  /** Which of those the match so far finishes (kept only when the player plays it to the end), as the player sees them. */
  reached(ahead: readonly Ahead[], p: Played): GoalView[] {
    const out: GoalView[] = [];
    for (const a of ahead) if (a.value + countOf(a.goal, p) >= a.goal.need) out.push(this.view(a.goal, a.goal.need, true));
    return out;
  }

  /**
   * A match a player played to the end: every open goal of theirs counts it; the ones it finished give what they give
   * (a boon, for its games). What moved, as the player sees it.
   */
  count(u: User, p: Played, now: number): GoalView[] {
    const moved: GoalView[] = [];
    for (const q of this.open(u.id, now)) {
      const add = countOf(q, p);
      if (add <= 0) continue;
      const key = keyOf(q, now);
      const value = Math.min(q.need, this.store.goalProgress(u.id, key).value + add);
      const done = value >= q.need;
      this.store.setGoalProgress(u.id, key, value, done ? now : null);
      if (done && q.reward) this.give(u.id, q.reward, now);
      moved.push(this.view(q, value, done));
    }
    return moved;
  }

  private give(user: number, r: Reward, now: number): void {
    if (r.kind === 'boon') this.store.addBoon(user, r.id, this.config.get('boonGames'));
    else this.store.giveReward(user, r.kind, r.id, now);
  }

  private view(q: Goal, value: number, done: boolean, slot?: number): GoalView {
    const def = q.reward ? rewardById(q.reward.kind, q.reward.id) : undefined;
    const reward = def ? (def.kind === 'boon' ? { ...def, games: this.config.get('boonGames') } : def) : null;
    return { id: q.id, kind: q.kind, text: q.text, value, need: q.need, done, reward, ...(slot !== undefined ? { slot } : {}) };
  }

  /** A player's goals page: its daily and weekly ones (and when they change), every quest step, every achievement, the swaps left. */
  page(user: number, now: number): { daily: GoalView[]; weekly: GoalView[]; quests: GoalView[]; achievements: GoalView[]; rerolls: number; dayEnds: number; weekEnds: number; ahead: string[] } {
    const show = (q: Goal, slot?: number): GoalView => {
      const p = this.store.goalProgress(user, keyOf(q, now));
      return this.view(q, p.value, p.done !== null, slot);
    };
    return {
      daily: this.slots(user, 'daily', now).map((q, i) => show(q, i)),
      weekly: this.slots(user, 'weekly', now).map((q, i) => show(q, i)),
      quests: QUESTS.map((q) => show(q)),
      achievements: ACHIEVEMENTS.map((q) => show(q)),
      rerolls: Math.max(0, this.config.get('dailyRerolls') - this.store.rerolls(user, dayOf(now))),
      dayEnds: dayEnds(now),
      weekEnds: weekEnds(now),
      // (the open goals a match may move while it is played: what a lobby shows on a seat card, §8.4)
      ahead: this.ahead(user, now).map((a) => a.goal.id),
    };
  }
}
