import { BOONS, levelAt, levelOf, passivesOf, worth, type Growth } from '../src/game/progress';
import { Config } from './config';
import { Goals, type GoalView } from './goals';
import { idle, pairs, rate, type Rating } from './glicko';
import { DELETED_NAME, type Kept, type PlayerRecord, type Store, type User } from './store';

const DAY = 24 * 3600 * 1000;
/** Where an account's experience of a day against the computer is kept (beside its goals' progress, by this key). */
const computerKey = (now: number): string => `xp-computer:${Math.floor(now / DAY)}`;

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
  /** Its rating does not move, whatever the others' do (who stayed when a ranked match was left early: D38). */
  readonly still?: boolean;
  /** A computer's own seat: its skill (absent: a player's, whoever plays it at the end). */
  readonly computer?: string;
}

/** Whether a seat's match was rated, and why not (`daily-cap`, `early-leave`, `no-result`). */
export interface Rated {
  readonly on: boolean;
  readonly why?: string;
}

/** A match a guest played to its end, as it is held for the account that may claim it (D65): what goals and experience read. */
export interface HeldMatch {
  readonly species: string;
  readonly scenario: string;
  readonly won: boolean;
  readonly stats: Readonly<Record<string, number>>;
  /** The experience it is worth. */
  readonly xp: number;
  /** Played against the computer alone: the day's cap applies as it is claimed (O7). */
  readonly computer?: boolean;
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
  /** Kept, and rated for nobody: why (`no-result`: a ranked match both players left). */
  readonly unrated?: string;
}

/** The experience an account got today (UTC) from matches against the computer alone, and the day's cap (O7). */
export function computerXp(store: Pick<Store, 'goalProgress'>, config: Config, user: number, now: number): { today: number; cap: number } {
  return { today: store.goalProgress(user, computerKey(now)).value, cap: config.get('computerDaily') };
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

  /** Whether a match between two accounts would be rated now: against the same player only the first games of a day are. */
  wouldRate(a: number, b: number, now: number): boolean {
    const cap = this.config.get('sameOpponentDaily');
    return a !== b && (cap <= 0 || this.store.pairGames(a, b, Math.floor(now / DAY)) < cap);
  }

  /**
   * What a seat's match was played against: `human`, or, when every other seat was a computer's own, the weakest of
   * them (O7: experience against the computer is scaled by its skill).
   */
  versusOf(seats: readonly Pick<SeatEnd, 'computer'>[], seat: number): string {
    const others = seats.filter((_, i) => i !== seat);
    if (others.length === 0 || others.some((s) => s.computer === undefined)) return 'human';
    return ['easy', 'normal', 'hard'].find((k) => others.some((s) => s.computer === k)) ?? 'hard';
  }

  /** The experience a seat's match is worth to whoever played it to the end (it depends only on the match, and on what it was against). */
  worthOf(s: Pick<SeatEnd, 'stats' | 'place'>, versus = 'human'): number {
    const xp = worth({ damage: s.stats.damage ?? 0, kills: s.stats.kills ?? 0, blocked: s.stats.blocked ?? 0, boxes: s.stats.boxes ?? 0 }, s.place === 1, 'human').xp;
    const c = this.config;
    const k = versus === 'human' ? 1 : versus === 'easy' ? c.get('computerEasy') : versus === 'normal' ? c.get('computerNormal') : c.get('computerHard');
    return Math.round(xp * k);
  }

  /** The experience an account got today (UTC) from matches against the computer alone, and the day's cap (O7). */
  computerXp(user: number, now: number): { today: number; cap: number } {
    return computerXp(this.store, this.config, user, now);
  }

  /** Experience from a match against the computer alone, given to an account: what is left of the day's cap of it. */
  private capped(user: number, xp: number, now: number): number {
    const { today, cap } = this.computerXp(user, now);
    const got = Math.max(0, Math.min(xp, cap - today));
    if (got > 0) this.store.setGoalProgress(user, computerKey(now), today + got, null);
    return got;
  }

  /** Whether an account has a match kept (one it played online). */
  played(user: number): boolean {
    return this.store.matchesOf(user, 1).length > 0;
  }

  /** A guest's held match, counted for the account it became (D65): its experience (once), and the goals it moves. */
  claim(user: User, held: HeldMatch, now: number): { xp: number; goals: GoalView[] } {
    const xp = held.computer ? this.capped(user.id, held.xp, now) : held.xp;
    if (xp > 0) this.store.addXp(user.id, held.species, xp);
    return { xp, goals: this.goals.count(user, { species: held.species, scenario: held.scenario, ranked: false, won: held.won, stats: held.stats }, now) };
  }

  /** A match ended: kept, and rated if it was ranked. Its id, each seat's ratings before and after, whether each was rated, the experience each account got, and its goals that moved. */
  finish(ended: Ended): { id: number; players: PlayerRecord[]; xp: number[]; goals: GoalView[][]; rated: Rated[] } {
    // (an account deleted while its match went on: nobody's seat now, under the name a deleted account's rows carry)
    const e: Ended = { ...ended, seats: ended.seats.map((s) => (s.user && !this.store.userById(s.user.id) ? { ...s, user: null, name: DELETED_NAME } : s)) };
    // (experience, as the game counts it, for every account that played to the end)
    // (against the computer alone: scaled by its skill, and no more than the day's cap of it, O7)
    const xp = e.seats.map((s, i) => {
      if (!s.user || s.left) return 0;
      const versus = this.versusOf(e.seats, i);
      const raw = this.worthOf(s, versus);
      return versus === 'human' ? raw : this.capped(s.user.id, raw, e.ended);
    });
    e.seats.forEach((s, i) => {
      if (s.user && xp[i] > 0) this.store.addXp(s.user.id, s.species, xp[i]);
    });
    // (a match not ranked was played with the boons each account had: one game less of each, before its goals give any)
    if (!e.ranked) for (const s of e.seats) if (s.user && s.boons) this.store.spendBoons(s.user.id);
    const ratings: Record<string, { before: number; after: number }>[] = e.seats.map(() => ({}));
    let rated: Rated[] = e.seats.map(() => (e.unrated ? { on: false, why: e.unrated } : { on: false }));
    if (e.ranked && !e.unrated && e.seats.every((s) => s.user !== null)) rated = this.rate(e, ratings);
    const players: PlayerRecord[] = e.seats.map((s, i) => ({ seat: s.seat, user: s.user?.id ?? null, name: s.name, species: s.species, place: s.place, left: s.left, stats: s.stats, ratings: ratings[i] }));
    const id = this.store.addMatch({ code: e.code, ranked: e.ranked, started: e.started, ended: e.ended, scenario: e.scenario, players }, JSON.stringify(e.setup), JSON.stringify(e.inputs));
    // (goals: every account that played to the end, solo matches too. The goals that ask for a ranked match count it
    // only for a seat it was rated for: a win whose rating stays, D38, or one past the day's cap against the same
    // player, is a match like any other to them, so that neither can be traded for what they give)
    const goals = e.seats.map((s, i) => (s.user && !s.left ? this.goals.count(s.user, { species: s.species, scenario: e.scenario, ranked: e.ranked && rated[i].on, won: s.place === 1, stats: s.stats }, e.ended) : []));
    return { id, players, xp, goals, rated };
  }

  private rate(e: Ended, out: Record<string, { before: number; after: number }>[]): Rated[] {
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
        // (one whose rating stays: no game of this match is its own, though it is the others': D38)
        const games = s.still ? [] : e.seats.flatMap((_, j) => (counts[i][j] ? [{ rating: before[j].rating, rd: before[j].rd, score: score[i][j] }] : []));
        const b = before[i];
        const r: Rating = games.length > 0 ? rate(b, games, tau) : b;
        const after: Kept = { ...r, games: b.games + (games.length > 0 ? 1 : 0), wins: b.wins + (games.length > 0 && s.place === 1 ? 1 : 0), last: e.ended };
        this.store.setRating(users[i], scopeOf(i), after);
        out[i][scopeOf(i) === 'all' ? 'all' : 'species'] = { before: this.shown(b), after: this.shown(after) };
      });
    }
    for (let i = 0; i < users.length; i++) for (let j = i + 1; j < users.length; j++) if (counts[i][j]) this.store.addPairGame(users[i], users[j], day);
    return e.seats.map((s, i): Rated => (!counts[i].some(Boolean) ? { on: false, why: 'daily-cap' } : s.still ? { on: false, why: 'early-leave' } : { on: true }));
  }
}
