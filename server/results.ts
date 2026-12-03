import { BOONS, levelAt, levelOf, passivesOf, worth, type Growth } from '../src/game/progress';
import { Config } from './config';
import { Goals, type GoalView } from './goals';
import { idle, pairs, rate, type Rating } from './glicko';
import type { Kept, PlayerRecord, Store, User } from './store';

const DAY = 24 * 3600 * 1000;

/** A seat as a match ended: whose (an account, or none), its name and species, where it finished, whether it had left, what it did. */
export interface SeatEnd {
  readonly seat: number;
  readonly user: User | null;
  readonly name: string;
  readonly species: string;
  readonly place: number;
  readonly left: boolean;
  readonly stats: Readonly<Record<string, number>>;
  /** Whether it played with boons (they are spent: one game less). */
  readonly boons?: boolean;
}

/** A match that ended, as its room has it. */
export interface Ended {
  readonly code: string;
  readonly ranked: boolean;
  readonly started: number;
  readonly ended: number;
  readonly scenario: string;
  readonly setup: unknown;
  readonly inputs: unknown;
  readonly seats: readonly SeatEnd[];
}

/**
 * What a match comes to once it ends: kept (with its setup and inputs, to play it again), and, a ranked one, its
 * ratings: Glicko-2 for each account, overall and for the species it played, every pair of players a game by where
 * each finished (one who left and did not come back: last). Against the same opponent only the first games of a day
 * count (`rankings.sameOpponentDaily`); the rest are kept, not rated. Every number is the server's settings'.
 */
export class Results {
  readonly goals: Goals;

  constructor(
    private readonly store: Store,
    private readonly config: Config,
  ) {
    this.goals = new Goals(store, config);
  }

  /** Who a session is (none, or out of date: nobody). */
  userOf(session: string | undefined, now: number): User | null {
    if (!session) return null;
    const id = this.store.session(session, now);
    return id === null ? null : this.store.userById(id);
  }

  /** The rating shown for a rating (less so many deviations). */
  shown(r: { rating: number; rd: number }): number {
    return Math.round(r.rating - this.config.get('shownSpread') * r.rd);
  }

  /** A user's rating in a scope as it stands at `now` (a new player's, if none; grown less sure for each idle period). */
  current(user: number, scope: string, now: number): Kept {
    const c = this.config;
    const k = this.store.rating(user, scope);
    if (!k) return { rating: c.get('start'), rd: c.get('startDeviation'), vol: c.get('startVolatility'), games: 0, wins: 0, last: now };
    const periods = Math.floor((now - k.last) / (c.get('periodDays') * DAY));
    return { ...k, ...idle(k, periods, c.get('startDeviation')) };
  }

  /**
   * An account's growth with a species, as the server keeps it: its level from the experience the server gave it; the
   * passives its player brought, only those of the species and as many as that level allows; no items (online, what is
   * carried is not the server's to check yet); the boons its goals gave it, if the match is not ranked.
   */
  growthOf(user: number, species: string, brought?: Growth, ranked = false): Growth {
    const l = levelOf(this.store.xpOf(user, species));
    const may = Math.min(levelAt(l.level).actives, levelAt(l.level).points);
    const known = new Set(passivesOf(species).map((q) => q.id));
    const passives = [...new Set(brought?.passives ?? [])].filter((p) => known.has(p)).slice(0, may);
    const boons = ranked ? [] : this.store.boonsOf(user).map((b) => b.id).filter((b) => (BOONS as readonly string[]).includes(b));
    return { level: l.level, passives, items: {}, ...(boons.length > 0 ? { boons } : {}) };
  }

  /** A match ended: kept, and rated if it was ranked. Its id, each seat's ratings before and after, the experience each account got, and its goals that moved. */
  finish(e: Ended): { id: number; players: PlayerRecord[]; xp: number[]; goals: GoalView[][] } {
    // (experience, as the game counts it, for every account that played to the end)
    const xp = e.seats.map((s) => (s.user && !s.left ? worth({ damage: s.stats.damage ?? 0, kills: s.stats.kills ?? 0, blocked: s.stats.blocked ?? 0, boxes: s.stats.boxes ?? 0 }, s.place === 1, 'human').xp : 0));
    e.seats.forEach((s, i) => {
      if (s.user && xp[i] > 0) this.store.addXp(s.user.id, s.species, xp[i]);
    });
    // (a match not ranked was played with the boons each account had: one game less of each, before its goals give any)
    if (!e.ranked) for (const s of e.seats) if (s.user && s.boons) this.store.spendBoons(s.user.id);
    const ratings: Record<string, { before: number; after: number }>[] = e.seats.map(() => ({}));
    if (e.ranked && e.seats.every((s) => s.user !== null)) this.rate(e, ratings);
    const players: PlayerRecord[] = e.seats.map((s, i) => ({ seat: s.seat, user: s.user?.id ?? null, name: s.name, species: s.species, place: s.place, left: s.left, stats: s.stats, ratings: ratings[i] }));
    const id = this.store.addMatch({ code: e.code, ranked: e.ranked, started: e.started, ended: e.ended, scenario: e.scenario, players }, JSON.stringify(e.setup), JSON.stringify(e.inputs));
    // (goals: every account that played to the end, solo matches too)
    const goals = e.seats.map((s) => (s.user && !s.left ? this.goals.count(s.user, { species: s.species, scenario: e.scenario, ranked: e.ranked, won: s.place === 1, stats: s.stats }, e.ended) : []));
    return { id, players, xp, goals };
  }

  private rate(e: Ended, out: Record<string, { before: number; after: number }>[]): void {
    const users = e.seats.map((s) => (s.user as User).id);
    const day = Math.floor(e.ended / DAY);
    const cap = this.config.get('sameOpponentDaily');
    // (which pairs count: the first so many of a day against each other)
    const counts = e.seats.map((_, i) => e.seats.map((_, j) => i !== j && users[i] !== users[j] && (cap <= 0 || this.store.pairGames(users[i], users[j], day) < cap)));
    const score = pairs(e.seats.map((s) => s.place));
    const tau = this.config.get('tau');
    // (overall, then each one's species: the ratings of all before any is changed)
    for (const scopeOf of [(): string => 'all', (i: number): string => e.seats[i].species]) {
      const before = e.seats.map((_, i) => this.current(users[i], scopeOf(i), e.ended));
      e.seats.forEach((s, i) => {
        const games = e.seats.flatMap((_, j) => (counts[i][j] ? [{ rating: before[j].rating, rd: before[j].rd, score: score[i][j] }] : []));
        const b = before[i];
        const r: Rating = games.length > 0 ? rate(b, games, tau) : b;
        const after: Kept = { ...r, games: b.games + (games.length > 0 ? 1 : 0), wins: b.wins + (games.length > 0 && s.place === 1 ? 1 : 0), last: e.ended };
        this.store.setRating(users[i], scopeOf(i), after);
        out[i][scopeOf(i) === 'all' ? 'all' : 'species'] = { before: this.shown(b), after: this.shown(after) };
      });
    }
    for (let i = 0; i < users.length; i++) for (let j = i + 1; j < users.length; j++) if (counts[i][j]) this.store.addPairGame(users[i], users[j], day);
  }
}
