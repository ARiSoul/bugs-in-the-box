/**
 * The server's limits on what one connection, one address or one account may ask of it (docs/ONLINE_PLAN.md, §11.4 and
 * §11.6): token buckets and counted windows, with the time given to them (no clock in here, so a test brings its own).
 */

/** A token bucket: `rate` a second, at most `burst` at once. */
export class Bucket {
  private tokens: number;
  private at: number;

  constructor(
    private readonly rate: number,
    private readonly burst: number,
    now: number,
  ) {
    this.tokens = burst;
    this.at = now;
  }

  /** One more, at `now` (ms). False: over the limit (nothing is taken). */
  take(now: number): boolean {
    if (now > this.at) {
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.at) * this.rate) / 1000);
      this.at = now;
    }
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  /** `n` more, at `now` (ms): all of them, or none (false: over the limit). */
  takeMany(n: number, now: number): boolean {
    if (now > this.at) {
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.at) * this.rate) / 1000);
      this.at = now;
    }
    if (this.tokens < n) return false;
    this.tokens -= n;
    return true;
  }
}

/** How many of something happened in the last `ms`, by key: at most `most`. */
export class Window {
  private readonly times = new Map<string, number[]>();

  constructor(
    readonly most: number,
    readonly ms: number,
  ) {}

  private recent(key: string, now: number): number[] {
    const list = (this.times.get(key) ?? []).filter((t) => now - t < this.ms);
    if (list.length > 0) this.times.set(key, list);
    else this.times.delete(key);
    return list;
  }

  /** Whether `key` is at its limit now. */
  full(key: string, now: number): boolean {
    return this.recent(key, now).length >= this.most;
  }

  /** How many `key` has now. */
  count(key: string, now: number): number {
    return this.recent(key, now).length;
  }

  /** One more for `key`. */
  add(key: string, now: number): void {
    const list = this.recent(key, now);
    list.push(now);
    this.times.set(key, list);
  }

  /** What is out of date, dropped (every so often: the keys of those long gone). */
  sweep(now: number): void {
    for (const key of [...this.times.keys()]) this.recent(key, now);
  }
}

/** The socket's limits, as numbers (ms, counts). The caps of D67 are the server's settings (`server/config.ts`). */
export const LIMITS = {
  /** A connection says `hello` within this long. */
  helloMs: 5_000,
  /** The server pings this often; a connection that answered none for `silentMs` is closed (D68). */
  pingMs: 15_000,
  silentMs: 45_000,
  /** Messages a connection may send: a second, and at once. Over it: `bye` with `flood`. */
  perSecond: 30,
  burst: 60,
  /** Lobby messages (everything that is not the match's): a second, and at once. Over it: refused with `flood`. */
  lobbyPerSecond: 5,
  lobbyBurst: 10,
  /** Joins that failed: a minute, per connection and per address; then refused for a minute (D46). */
  joinFails: 10,
  /** The list of rooms is pushed to a connection that watches it at most once in this long (§6.3). */
  roomsEveryMs: 2_000,
  /** A connection whose send buffer grows beyond this (bytes) is closed. */
  bufferMost: 1024 * 1024,
  /**
   * The ticks of a match one batch may carry (ten seconds of play; a page sends a tenth of a second), and the ticks a
   * room's players may send: so many a second (eight times the game's pace) and at once. More is refused: no batch
   * stalls the loop, and no room has the server step its match much faster than it is played (§11.6).
   */
  batchTicks: 600,
  ticksPerSecond: 480,
  ticksBurst: 1200,
} as const;

/** Draining (D45): in the last so long before the server restarts, no room is made and no match starts (ms). */
export const DRAIN_LAST_MS = 5 * 60_000;

/** A room's own times (ms): §4.5, §4.8, §4.9, §10.8. */
export const ROOM_MS = {
  /** A host gone this long in the lobby loses the role (D22). */
  hostGone: 30_000,
  /** A member gone this long in the lobby loses its seat, in a ranked or Quick Match room (§4.8). */
  memberGone: 60_000,
  /** A room with nobody connected, in its lobby or on its results, closes after this long. */
  empty: 60_000,
  /** A match with nobody connected is played on by the computer this long, then dropped. */
  emptyMatch: 5 * 60_000,
  /** On the results: back to the lobby after this long, if no member said it is back before. */
  results: 60_000,
  /** A member who is not back from the results this long after the match ended leaves the room. */
  resultsGone: 3 * 60_000,
  /** A lobby where nothing happened this long asks "Is anyone here?"; with no answer in `idleAnswer` more, it closes. */
  idle: 20 * 60_000,
  idleAnswer: 2 * 60_000,
} as const;
