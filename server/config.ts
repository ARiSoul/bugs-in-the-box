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
  rankedBugs: def({ id: 'ranked.bugs', label: 'Ranked: bugs a team', unit: 'bugs', min: 1, max: 5, step: 1, value: 3, help: 'The ranked preset (a ranked room plays these rules, whatever its host asks): how many bugs each team has.' }),
  rankedTurnSeconds: def({ id: 'ranked.turnSeconds', label: 'Ranked: turn time', unit: 's', min: 15, max: 60, step: 15, value: 30, help: 'The ranked preset: seconds a turn (15, 30, 45 or 60; another value is taken as the nearest of them).' }),
  rankedWind: def({ id: 'ranked.wind', label: 'Ranked: wind', unit: '', min: 0, max: 1.6, step: 0.1, value: 1, help: 'The ranked preset: the wind (0 off, 0.5 breeze, 1 windy, 1.6 gale; another value is taken as the nearest of them).' }),
  rankedBoxes: def({ id: 'ranked.boxes', label: 'Ranked: boxes', unit: '0 or 1', min: 0, max: 1, step: 1, value: 1, help: 'The ranked preset: whether boxes with items turn up on the map (1) or not (0).' }),
  rankedMinTurns: def({ id: 'ranked.minTurns', label: 'Ranked: turns before a leave pays the stayer', unit: 'turns', min: 0, max: 50, step: 1, value: 4, help: 'A ranked match that ends by a leave before this many turns: the one who left takes the full loss, the one who stayed wins but their rating does not move (so an instant win cannot be traded).' }),
  rankedWait: def({ id: 'ranked.waitSeconds', label: 'Ranked: wait for a lost connection', unit: 's', min: 5, max: 600, step: 5, value: 60, help: 'A ranked match waits this long for a player whose connection was lost (or who went silent); not back by then, the match ends as their leave. The computer never plays a ranked seat.' }),
  rankedWaitMatch: def({ id: 'ranked.waitMatchSeconds', label: 'Ranked: waiting a match, in all', unit: 's', min: 5, max: 1800, step: 5, value: 120, help: 'How long, in all, one ranked match waits for the same player.' }),
  rankedLeaves: def({ id: 'ranked.leavesDaily', label: 'Ranked: leaves a day before a stop', unit: 'leaves', min: 0, max: 50, step: 1, value: 3, help: 'An account that left this many ranked matches in a UTC day plays no ranked for a while (0: no stop).' }),
  rankedLeaveStop: def({ id: 'ranked.leaveStopMinutes', label: 'Ranked: how long the stop lasts', unit: 'min', min: 1, max: 1440, step: 1, value: 60, help: 'How long an account that left too many ranked matches today plays no ranked, counted from its last leave.' }),
  awayHost: def({ id: 'away.hostSeconds', label: 'Public room: an idle host is asked after', unit: 's', min: 10, max: 3600, step: 5, value: 60, help: 'In a public room where everyone else is ready, a host who does nothing this long is asked once, alone, to start or lose the role.' }),
  awayReady: def({ id: 'away.readySeconds', label: 'Public ranked room: "Still there?" after', unit: 's', min: 10, max: 3600, step: 5, value: 90, help: 'In a full public ranked room, a player who is not ready this long is asked "Still there?", alone.' }),
  awayAnswer: def({ id: 'away.answerSeconds', label: 'Public room: time to answer', unit: 's', min: 5, max: 600, step: 5, value: 30, help: 'With no answer this long after being asked: the host role passes on; a player who was not ready is moved out of the room. No number is ever shown to anyone.' }),
  guestHold: def({ id: 'guests.holdMinutes', label: "A guest's match is held", unit: 'min', min: 0, max: 240, step: 1, value: 30, help: "A guest's last match is held this long: signing in or up on that connection within it counts the match for the account (experience and the goals it moves), once." }),
  quickBugs: def({ id: 'quick.bugs', label: 'Quick Match: bugs a team', unit: 'bugs', min: 1, max: 5, step: 1, value: 3, help: 'A casual room made by Quick Match starts with these rules (its host may change them, which makes it a hosted room): how many bugs each team has.' }),
  quickTurnSeconds: def({ id: 'quick.turnSeconds', label: 'Quick Match: turn time', unit: 's', min: 15, max: 60, step: 15, value: 30, help: 'A casual Quick Match room: seconds a turn (15, 30, 45 or 60; another value is taken as the nearest of these).' }),
  quickWind: def({ id: 'quick.wind', label: 'Quick Match: wind', unit: '', min: 0, max: 1.6, step: 0.1, value: 1, help: 'A casual Quick Match room: the wind (0 off, 0.5 breeze, 1 windy, 1.6 gale; another value is taken as the nearest of these).' }),
  quickBoxes: def({ id: 'quick.boxes', label: 'Quick Match: boxes', unit: '0 or 1', min: 0, max: 1, step: 1, value: 1, help: 'A casual Quick Match room: whether boxes with items turn up on the map (1) or not (0).' }),
  quickLevels: def({ id: 'quick.levels', label: 'Quick Match: creature levels', unit: '0 or 1', min: 0, max: 1, step: 1, value: 0, help: 'A casual Quick Match room: whether creature levels apply (1) or not (0). Off as shipped: a first match against a person is on equal terms.' }),
  quickLeft: def({ id: 'quick.leftMinutes', label: 'Quick Match: not back into a room left', unit: 'min', min: 0, max: 120, step: 1, value: 5, help: 'Quick Match does not put a player back into a room that player left less than this long ago.' }),
  computerEasy: def({ id: 'computer.xpEasy', label: 'Experience against an easy computer', unit: '×', min: 0, max: 1, step: 0.05, value: 0.5, help: 'A match played against the computer alone gives this share of its experience when the weakest computer in it is easy.' }),
  computerNormal: def({ id: 'computer.xpNormal', label: 'Experience against a normal computer', unit: '×', min: 0, max: 1, step: 0.05, value: 0.8, help: 'The same, when the weakest computer in the match is normal.' }),
  computerHard: def({ id: 'computer.xpHard', label: 'Experience against a hard computer', unit: '×', min: 0, max: 1, step: 0.05, value: 1, help: 'The same, when every computer in the match is hard.' }),
  computerDaily: def({ id: 'computer.xpDaily', label: 'Experience against the computer a day', unit: 'xp', min: 0, max: 100000, step: 50, value: 500, help: 'An account gets no more experience than this in a UTC day from matches played against the computer alone (goals count in full). The solo tile and the results show it.' }),
  perAddress: def({ id: 'limits.perAddress', label: 'Connections an address', unit: 'connections', min: 1, max: 1000, step: 1, value: 8, help: 'How many connections (protocol 2) one address may have open at once; one more is told the server is full.' }),
  connections: def({ id: 'limits.connections', label: 'Connections in all', unit: 'connections', min: 1, max: 100000, step: 1, value: 500, help: 'How many connections (protocol 2) the server takes at once; one more is told the server is full.' }),
  rooms: def({ id: 'limits.rooms', label: 'Rooms', unit: 'rooms', min: 1, max: 10000, step: 1, value: 200, help: 'How many rooms (protocol 2) there may be at once; one more is refused: the server is full.' }),
  matches: def({ id: 'limits.matches', label: 'Matches in play', unit: 'matches', min: 1, max: 10000, step: 1, value: 100, help: 'How many matches (protocol 2) may be in play at once; a Start beyond that is refused: the server is full.' }),
  createMinute: def({ id: 'limits.roomsMinute', label: 'Rooms made a minute', unit: 'rooms', min: 1, max: 100000, step: 1, value: 6, help: 'How many rooms one address, and one account or guest, may make in a minute (Quick Match rooms too); one more is told to wait.' }),
  createHour: def({ id: 'limits.roomsHour', label: 'Rooms made an hour', unit: 'rooms', min: 1, max: 1000000, step: 1, value: 30, help: 'How many rooms one address, and one account or guest, may make in an hour; one more is told to wait.' }),
  httpMinute: def({ id: 'limits.httpMinute', label: 'HTTP calls a minute, an address', unit: 'calls', min: 12, max: 100000, step: 1, value: 120, help: "How many calls of the accounts' API one address may make in a minute (the sign-in routes have their own, smaller, limit); one more is told to wait." }),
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
