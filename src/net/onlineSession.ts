import { PROTOCOL2, readToClient2, type Build, type GuestId, type RoomState, type ToClient2, type ToClient2Of, type ToServer2, type You } from './protocol2';
import { seatKey, type TabStore } from './session';

/**
 * The online side's one connection (docs/ONLINE_PLAN.md, §10.2, D28, D51): opened when the player enters the online
 * side, closed when they go back to the first page. It says who it is once (`hello`: a session, or a guest's key and
 * name), answers the server's pings from the message handler (D68), numbers its requests and gives each its answer,
 * keeps the room it is in as the server last told it, and comes back by itself when the connection is lost (at once,
 * then after 1, 2, 4, 8 and every 15 s), into the same room (`resume`). It knows no screen and no timer of the page:
 * the socket is handed in, and so are the clock and its tick (a worker's, each second: a hidden tab's timers are slow).
 */

/** One end of a socket, as the session uses it. */
export interface Socket {
  send(data: string): void;
  close(): void;
}
/** What a socket tells whoever opened it. After `close` it tells nothing more. */
export interface SocketEvents {
  open(): void;
  message(data: string): void;
  close(): void;
}
export type OpenSocket = (url: string, on: SocketEvents) => Socket;

/**
 * How the connection stands. `off`: not asked for. `connecting`: being opened, for the first time since it was asked
 * for. `on`: the server said `welcome`. `lost`: it was on, and is being opened again. `unreachable`: the server does
 * not answer (it is still tried, every so often). `stopped`: the server said why not (`stop`), and nothing is tried
 * until `retry`.
 */
export type Link = 'off' | 'connecting' | 'on' | 'lost' | 'unreachable' | 'stopped';

/** The answer to a request: taken, or refused with the server's code (`lost`: no connection to ask over; `offline`: no answer came). */
export type Answer = { readonly ok: true } | { readonly ok: false; readonly code: string; readonly message: string; readonly slot?: number };

/** The room this connection is in, as it was last told. */
export interface InRoom {
  readonly rev: number;
  readonly state: RoomState;
  /** Which of its members this is. */
  readonly me: number;
}

/** Who the player is, for `hello`: the session kept for this server, a guest's key and name, or both (a guest if the session has ended). */
export type Who = { readonly session?: string; readonly guest?: GuestId };

type Body = ToServer2 extends infer M ? (M extends unknown ? Omit<M, 'n'> : never) : never;

/** The waits before the next try, in seconds (the last one goes on). */
export const RETRY_S: readonly number[] = [1, 2, 4, 8, 15];
/** A try that is not welcomed in this long has failed (ms). */
const TRY_MS = 8000;
/** A request with no answer in this long has none (ms). */
const ANSWER_MS = 10_000;
/** The server pings every 15 s: silent this long, the connection is taken for lost (ms). */
const SILENT_MS = 45_000;
/** Lost this long, the server is taken for out of reach (it is still tried). */
const LOST_MS = 120_000;
/** What the server says goodbye with that is tried again by itself. */
const AGAIN: readonly string[] = ['idle', 'flood', 'restart'];

export class OnlineSession {
  link: Link = 'off';
  /** Why it stopped: the server's `bye` (`protocol`, `build`, `full`, `banned`, `replaced`), or what `hello` was refused with (`session`, `name-taken`). */
  stop: string | null = null;
  /** What the server said with it, in its own words (a ban: till when, and why; '': nothing). */
  stopNote = '';
  /** When the server restarts, by this side's clock (ms; null: it is not draining: D45). */
  draining: number | null = null;
  you: You | null = null;
  room: InRoom | null = null;
  /** When the room's countdown ends, by this side's clock (ms; null: none). */
  countdown: number | null = null;
  /** The server's clock less this side's (ms). */
  offset = 0;
  /** The server's limits and numbers, as `welcome` said them (how many rated games a day against one player, how long a ranked match waits). */
  limits: Readonly<Record<string, number>> = {};
  /** The list of rooms as the server last pushed it, with how many are online and how many rooms wait (null: not told on this connection). */
  rooms: ToClient2Of<'rooms'> | null = null;
  /** Whether the list is watched (the server is told so on every connection), and the names this player blocks. */
  private watching = false;
  private blocks: readonly string[] = [];
  private socket: Socket | null = null;
  /** Which socket is the live one (an older one's events are dropped). */
  private live = 0;
  private n = 0;
  private readonly pending = new Map<number, { done: (a: Answer) => void; at: number }>();
  private helloN = -1;
  /** The live socket was welcomed already (a later `welcome` answers `identify`: who the player is, not where). */
  private greeted = false;
  private readonly listeners: ((m: ToClient2) => void)[] = [];
  private readonly watchers: (() => void)[] = [];
  /** A room to come back to that this page was not told of (the address named it): its code. */
  private resume: string | null = null;
  private tries = 0;
  private triedAt = 0;
  private nextTry = 0;
  private lostAt = 0;
  private heardAt = 0;
  /** It was welcomed since it was asked for. */
  private everOn = false;

  constructor(
    readonly url: string,
    private readonly open: OpenSocket,
    private readonly who: () => Who,
    private readonly build: Build,
    /** This tab's store: a room's token is kept there, to come back to its seat with. */
    private readonly tab: TabStore,
    private readonly now: () => number = () => Date.now(),
  ) {}

  // ---- who listens ----

  /** Every message of the server's, after the session took what is its own from it. */
  on(l: (m: ToClient2) => void): () => void {
    this.listeners.push(l);
    return () => void this.listeners.splice(this.listeners.indexOf(l) >>> 0, 1);
  }

  /** Told whenever the link, who the player is, the room or its countdown changed. */
  watch(l: () => void): () => void {
    this.watchers.push(l);
    return () => void this.watchers.splice(this.watchers.indexOf(l) >>> 0, 1);
  }

  private changed(): void {
    for (const l of [...this.watchers]) l();
  }

  private tell(m: ToClient2): void {
    for (const l of [...this.listeners]) l(m);
  }

  // ---- the connection ----

  /** Asked for: it opens (`resume`: a room's code to come back to, with the token this tab kept for it). Already asked for: nothing. */
  start(resume: string | null = null): void {
    if (this.link !== 'off') return;
    this.resume = resume;
    this.everOn = false;
    this.tries = 0;
    this.stop = null;
    this.link = 'connecting';
    this.connect();
    this.changed();
  }

  /** The player leaves the online side: the server is told (the room is left), and the connection closed. */
  end(): void {
    if (this.link === 'off') return;
    this.sendRaw({ t: 'bye' });
    this.shut();
    this.link = 'off';
    this.stop = null;
    this.you = null;
    this.setRoom(null);
    this.changed();
  }

  /** Try again now: after it stopped (as who the player is now), or without waiting for the next try. */
  retry(): void {
    if (this.link === 'off' || this.link === 'on') return;
    if (this.link === 'stopped') {
      this.stop = null;
      this.link = this.everOn ? 'lost' : 'connecting';
      this.lostAt = this.now();
    }
    this.tries = 0;
    this.connect();
    this.changed();
  }

  /** The page is seen again, or the browser is online again: a try that waits is made now. */
  wake(): void {
    if ((this.link === 'lost' || this.link === 'unreachable' || this.link === 'connecting') && !this.socket) this.connect();
  }

  /**
   * Close the connection and open it again at once, into the same room: how a seat that lost its place in a match, or
   * that the server plays for it, gets the match again from the room's own inputs.
   */
  again(): void {
    if (this.link !== 'on') return;
    this.shut();
    this.lose();
  }

  /** The clock, each second or so (a worker's tick): the next try, a try or a request that got no answer, a server gone silent. */
  tick(): void {
    const now = this.now();
    for (const [n, p] of [...this.pending]) {
      if (now - p.at < ANSWER_MS) continue;
      this.pending.delete(n);
      p.done({ ok: false, code: 'offline', message: 'no answer' });
    }
    if (this.link === 'on') {
      if (now - this.heardAt >= SILENT_MS) {
        this.shut();
        this.lose();
      }
      return;
    }
    if (this.link !== 'connecting' && this.link !== 'lost' && this.link !== 'unreachable') return;
    if (this.socket) {
      if (now - this.triedAt >= TRY_MS) {
        this.shut();
        this.failed();
      }
    } else if (now >= this.nextTry) this.connect();
  }

  private connect(): void {
    this.shut();
    const id = ++this.live;
    this.triedAt = this.now();
    this.helloN = -1;
    this.greeted = false;
    try {
      this.socket = this.open(this.url, {
        open: () => {
          if (id !== this.live) return;
          const room = this.room?.state.code ?? this.resume;
          const token = room ? this.tab.getItem(seatKey(this.url, room)) : null;
          this.helloN = ++this.n;
          this.sendRaw({ t: 'hello', n: this.helloN, protocol: PROTOCOL2, build: this.build, ...this.who(), ...(room && token ? { resume: { code: room, token } } : {}) });
        },
        message: (data) => {
          if (id === this.live) this.hear(data);
        },
        close: () => {
          if (id !== this.live) return;
          this.socket = null;
          this.live++;
          if (this.link === 'on') this.lose();
          else if (this.link !== 'stopped' && this.link !== 'off') this.failed();
        },
      });
    } catch {
      this.socket = null;
      this.failed();
    }
  }

  /** The live socket is closed, and nothing more of it is heard. */
  private shut(): void {
    const s = this.socket;
    this.socket = null;
    this.live++;
    this.fail('lost');
    try {
      s?.close();
    } catch {
      // (a socket that cannot be closed is as good as closed)
    }
  }

  private fail(code: string): void {
    for (const p of this.pending.values()) p.done({ ok: false, code, message: 'the connection was lost' });
    this.pending.clear();
  }

  /** It was on, and is not: tried again at once. */
  private lose(): void {
    this.link = 'lost';
    this.lostAt = this.now();
    this.tries = 0;
    this.countdown = null;
    this.connect();
    this.changed();
  }

  /** A try failed: the next one waits. */
  private failed(): void {
    const now = this.now();
    this.nextTry = now + RETRY_S[Math.min(this.tries++, RETRY_S.length - 1)] * 1000;
    const was = this.link;
    if (this.link === 'connecting' || (this.link === 'lost' && now - this.lostAt >= LOST_MS)) this.link = 'unreachable';
    if (was !== this.link) this.changed();
  }

  private stopWith(code: string, note = ''): void {
    this.shut();
    this.link = 'stopped';
    this.stop = code;
    this.stopNote = note;
    this.countdown = null;
    this.changed();
  }

  // ---- what is said ----

  private sendRaw(m: ToServer2): void {
    try {
      this.socket?.send(JSON.stringify(m));
    } catch {
      // (a socket that is closing: what was said is lost, as on any lost connection)
    }
  }

  /** Say something that expects no answer (the match's own messages, `lobby.warm`). */
  send(m: Body): void {
    if (this.link === 'on') this.sendRaw(m as ToServer2);
  }

  /** Ask: the server's answer (never a rejection: a refusal has its code). */
  request(m: Body): Promise<Answer> {
    if (this.link !== 'on') return Promise.resolve({ ok: false, code: 'lost', message: 'not connected' });
    const n = ++this.n;
    return new Promise((done) => {
      this.pending.set(n, { done, at: this.now() });
      this.sendRaw({ ...m, n } as ToServer2);
    });
  }

  /** The player is someone else now (signed in, signed out): the connection says so, and keeps its room (D61). */
  identify(): Promise<Answer> {
    const who = this.who();
    // (one or the other: who it is now)
    return this.request(who.session !== undefined ? { t: 'identify', session: who.session } : { t: 'identify', guest: who.guest });
  }

  /** Out of the room (in a match: out of the match). */
  async leave(): Promise<Answer> {
    const code = this.room?.state.code;
    const a = await this.request({ t: 'room.leave' });
    // (left, or there is nobody to tell: either way this side is out)
    if (code && (a.ok || a.code === 'lost' || a.code === 'offline' || a.code === 'not-member')) {
      this.tab.removeItem(seatKey(this.url, code));
      if (this.room?.state.code === code) {
        this.resume = null;
        this.setRoom(null);
        this.changed();
      }
    }
    return a;
  }

  /** The server's time now (ms), as far as this side knows. */
  serverNow(): number {
    return this.now() + this.offset;
  }

  /** The list of rooms is watched, or no more (the Play page is open, or a Quick Match room's lobby: §6.3, D55). */
  watchRooms(on: boolean): void {
    if (on === this.watching) return;
    this.watching = on;
    if (!on) this.rooms = null;
    if (this.link === 'on') this.sendRaw({ t: 'rooms.watch', on });
  }

  /** The names this player blocks: the server is told the whole list, now and on every connection. */
  setBlocks(names: readonly string[]): void {
    this.blocks = [...names];
    if (this.link === 'on') this.sendRaw({ t: 'blocks', names: this.blocks });
  }

  private setRoom(room: InRoom | null): void {
    this.room = room;
    if (!room || (room.state.state !== 'countdown' && this.countdown !== null)) this.countdown = null;
  }

  private hear(data: string): void {
    const m = readToClient2(data);
    if (!m) return;
    this.heardAt = this.now();
    switch (m.t) {
      case 'ping':
        return this.sendRaw({ t: 'pong' });
      case 'ok':
      case 'no': {
        if (m.n === this.helloN) {
          this.helloN = -1;
          // (it may not be who it says: a session that ended with no guest to go on as, a guest's name that is an account's)
          if (m.t === 'no') this.stopWith(m.code);
          return;
        }
        const p = this.pending.get(m.n);
        if (!p) return;
        this.pending.delete(m.n);
        p.done(m.t === 'ok' ? { ok: true } : m.slot === undefined ? { ok: false, code: m.code, message: m.message } : { ok: false, code: m.code, message: m.message, slot: m.slot });
        return;
      }
      case 'welcome': {
        if (this.greeted) {
          // (after `identify`: who the player is now; the room is as it was, or the one that player was in)
          this.you = m.you;
          if (m.room) {
            this.setRoom({ rev: m.room.rev, state: m.room.state, me: m.room.you });
            if (m.room.token) this.tab.setItem(seatKey(this.url, m.room.state.code), m.room.token);
          }
          break;
        }
        this.greeted = true;
        const had = this.room?.state.code;
        this.you = m.you;
        this.limits = m.limits ?? {};
        this.offset = m.time - this.now();
        this.draining = m.draining === undefined ? null : m.draining - this.offset;
        this.link = 'on';
        this.stop = null;
        this.everOn = true;
        this.tries = 0;
        this.resume = null;
        if (m.room) {
          this.setRoom({ rev: m.room.rev, state: m.room.state, me: m.room.you });
          if (m.room.token) this.tab.setItem(seatKey(this.url, m.room.state.code), m.room.token);
        } else this.setRoom(null);
        // (what the server keeps for a connection only: said again on each)
        this.rooms = null;
        if (this.blocks.length > 0) this.sendRaw({ t: 'blocks', names: this.blocks });
        if (this.watching) this.sendRaw({ t: 'rooms.watch', on: true });
        this.changed();
        this.tell(m);
        // (the room it was in is not there any more: it closed while this side was away, or the server started again)
        if (!m.room && had) {
          this.tab.removeItem(seatKey(this.url, had));
          this.tell({ t: 'closed', code: 'restart' });
        }
        return;
      }
      case 'bye':
        if (AGAIN.includes(m.code)) {
          // (not for good: the connection opens again by itself)
          this.shut();
          this.link = this.everOn ? 'lost' : 'connecting';
          this.lostAt = this.now();
          this.countdown = null;
          this.failed();
          this.changed();
        } else this.stopWith(m.code, m.code === 'banned' ? m.message : '');
        return this.tell(m);
      case 'room':
        this.setRoom({ rev: m.rev, state: m.state, me: m.you });
        if (m.token) this.tab.setItem(seatKey(this.url, m.state.code), m.token);
        break;
      case 'room.changed':
        // (an older state than the one it has is dropped)
        if (!this.room || m.rev < this.room.rev) return;
        this.setRoom({ rev: m.rev, state: m.state, me: this.room.me });
        break;
      case 'countdown':
        this.countdown = m.endsAt === null ? null : m.endsAt - this.offset;
        break;
      case 'rooms':
        this.rooms = m;
        break;
      case 'result':
        // (an account's first online match is played: it is new no more, §5)
        if (this.you?.first) {
          const { first: _, ...you } = this.you;
          this.you = you;
          this.changed();
        }
        return this.tell(m);
      case 'closed':
      case 'kicked':
        if (this.room) this.tab.removeItem(seatKey(this.url, this.room.state.code));
        this.setRoom(null);
        break;
      case 'notice':
        // (the server is to restart, or not after all)
        if (m.code === 'draining') this.draining = m.until === undefined ? null : m.until - this.offset;
        if (m.code === 'room-left') {
          if (this.room) this.tab.removeItem(seatKey(this.url, this.room.state.code));
          this.setRoom(null);
        }
        break;
      default:
        // (the match's own: nothing of the session's changes)
        return this.tell(m);
    }
    this.changed();
    this.tell(m);
  }
}

/** A guest's key: 128 random bits as 32 hex digits (`bytes`: 16 of them, the browser's own random ones). */
export function guestKey(bytes: Uint8Array): string {
  return [...bytes.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
