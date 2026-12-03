/**
 * The server's own settings (what is not the match's: the rankings' numbers), as a registry: each with its id, value
 * as shipped, unit, range and what it does. They are kept in the store (`settings`, by id) and changed by an admin
 * (`/api/admin/config`, the back office's): what is changed takes effect at once, what is not keeps its shipped value.
 */
export interface ConfigDef {
  readonly id: string;
  readonly label: string;
  readonly unit: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly value: number;
  readonly help: string;
}

const def = (d: ConfigDef): ConfigDef => Object.freeze(d);

export const CONFIG = {
  minGames: def({ id: 'rankings.minGames', label: 'Games before the rankings', unit: 'games', min: 0, max: 100, step: 1, value: 5, help: 'A player is listed in the rankings once they have played this many rated games.' }),
  sameOpponentDaily: def({ id: 'rankings.sameOpponentDaily', label: 'Rated games a day against the same player', unit: 'games', min: 0, max: 50, step: 1, value: 3, help: 'Against the same opponent, only the first so many games of a day count for the ratings (0: no limit); the rest are kept in the history.' }),
  shownSpread: def({ id: 'rankings.shownSpread', label: 'How sure a shown rating is', unit: '× deviation', min: 0, max: 3, step: 0.1, value: 2, help: 'The rankings show the rating less this many times its deviation: a player the system is not sure of yet is not put above one it is.' }),
  start: def({ id: 'glicko.start', label: 'Starting rating', unit: 'points', min: 0, max: 3000, step: 10, value: 1500, help: "A new player's rating." }),
  startDeviation: def({ id: 'glicko.startDeviation', label: 'Starting deviation', unit: 'points', min: 30, max: 500, step: 10, value: 350, help: 'How unsure the system is of a new player (Glicko-2 RD).' }),
  startVolatility: def({ id: 'glicko.startVolatility', label: 'Starting volatility', unit: '', min: 0.01, max: 0.2, step: 0.005, value: 0.06, help: "How much a new player's level is taken to change (Glicko-2 sigma)." }),
  tau: def({ id: 'glicko.tau', label: 'Volatility change', unit: '', min: 0.2, max: 1.5, step: 0.05, value: 0.5, help: 'How fast volatility itself may change (Glicko-2 tau): lower is steadier.' }),
  periodDays: def({ id: 'glicko.periodDays', label: 'Rating period', unit: 'days', min: 1, max: 60, step: 1, value: 7, help: "Each period a player does not play, the system grows less sure of their rating (its deviation grows), up to the starting one." }),
  dailyGoals: def({ id: 'goals.daily', label: 'Daily goals', unit: 'goals', min: 0, max: 6, step: 1, value: 3, help: 'How many goals a player has each UTC day.' }),
  weeklyGoals: def({ id: 'goals.weekly', label: 'Weekly goals', unit: 'goals', min: 0, max: 6, step: 1, value: 3, help: 'How many goals a player has each UTC week (from Monday).' }),
  dailyRerolls: def({ id: 'goals.rerolls', label: 'Daily goal swaps', unit: 'a day', min: 0, max: 5, step: 1, value: 1, help: 'How many times a day a player may swap a daily goal (not done yet) for another.' }),
  boonGames: def({ id: 'goals.boonGames', label: 'Games a boon lasts', unit: 'games', min: 1, max: 20, step: 1, value: 3, help: 'A boon a goal gives lasts this many solo or casual matches (never in ranked ones).' }),
  perAddress: def({ id: 'limits.perAddress', label: 'Connections an address', unit: 'connections', min: 1, max: 1000, step: 1, value: 8, help: 'How many connections (protocol 2) one address may have open at once; one more is told the server is full.' }),
  connections: def({ id: 'limits.connections', label: 'Connections in all', unit: 'connections', min: 1, max: 100000, step: 1, value: 500, help: 'How many connections (protocol 2) the server takes at once; one more is told the server is full.' }),
  rooms: def({ id: 'limits.rooms', label: 'Rooms', unit: 'rooms', min: 1, max: 10000, step: 1, value: 200, help: 'How many rooms (protocol 2) there may be at once; one more is refused: the server is full.' }),
  matches: def({ id: 'limits.matches', label: 'Matches in play', unit: 'matches', min: 1, max: 10000, step: 1, value: 100, help: 'How many matches (protocol 2) may be in play at once; a Start beyond that is refused: the server is full.' }),
} as const;

export type ConfigKey = keyof typeof CONFIG;
export const CONFIG_DEFS: readonly ConfigDef[] = Object.values(CONFIG);

/** Where the values are kept (the store). */
export interface ConfigStore {
  configValues(): Record<string, number>;
  setConfigValue(id: string, value: number | null): void;
}

/** The settings as they are now: the kept ones over the shipped ones. */
export class Config {
  constructor(private readonly store: ConfigStore) {}

  get(key: ConfigKey): number {
    const d = CONFIG[key];
    const v = this.store.configValues()[d.id];
    return typeof v === 'number' && Number.isFinite(v) ? v : d.value;
  }

  /** Every setting, with its value now and whether it was changed (for the back office). */
  all(): (ConfigDef & { now: number; changed: boolean })[] {
    const kept = this.store.configValues();
    return CONFIG_DEFS.map((d) => ({ ...d, now: kept[d.id] ?? d.value, changed: kept[d.id] !== undefined }));
  }

  /** Change one (null: back as shipped). Why not (null: done): no such setting, or out of its range. */
  set(id: string, value: number | null): string | null {
    const d = CONFIG_DEFS.find((q) => q.id === id);
    if (!d) return `no setting ${id}`;
    if (value !== null && (!Number.isFinite(value) || value < d.min || value > d.max)) return `${d.label}: from ${d.min} to ${d.max}`;
    this.store.setConfigValue(id, value);
    return null;
  }
}
