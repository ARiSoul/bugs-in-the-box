/**
 * A client of the room server (protocol 2) for scripts, in Node: a real WebSocket, the room's state as it is told it,
 * and its seat of a match played in lockstep by the computer opponent (`Brain`), as a page plays it. Used by the load
 * test (`scripts/online-load.ts`) and by the hostile client (`scripts/online-hostile.ts`), which also sends what no
 * page would.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { Brain, SKILLS } from '../../src/game/brain';
import { NO_INPUT } from '../../src/game/match';
import { TUNING } from '../../src/game/tuning';
import { Lockstep } from '../../src/net/lockstep';
import { PROTOCOL2, type RoomState, type ToClient2, type ToClient2Of } from '../../src/net/protocol2';
import { EVERY, setUp } from '../../src/sim';
import { SqliteStore } from '../../server/store';

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const shipped = TUNING.defaults();
/** This build, as a client says it in `hello`. */
export const BUILD = { tuning: { version: shipped.version, hash: shipped.hash }, id: 'script' };

/** A guest's key (32 hex digits) from a number. */
export const guestKey = (n: number): string => n.toString(16).padStart(32, '0');

export type Who = { session: string } | { guest: { key: string; name: string } };

/** What a request came to: 'ok', the code it was refused with, 'none' (no answer in time), 'closed' (the connection went). */
export type Code = string;

export class NetClient {
  readonly ws: WebSocket;
  readonly got: ToClient2[] = [];
  /** How the connection closed (the WebSocket's code; null: it is open, or never opened). */
  closed: number | null = null;
  opened = false;
  byes: string[] = [];
  state: RoomState | null = null;
  me = -1;
  token = '';
  seat = -1;
  lock: Lockstep | null = null;
  brain: Brain | null = null;
  results = 0;
  desyncs = 0;
  refused: string[] = [];
  faults = 0;
  /** Messages that were not JSON, or had no type (a server never sends one). */
  junk = 0;
  private n = 0;
  private sentChecks = 0;
  private readonly waiting = new Map<number, (code: Code) => void>();
  private watchers: (() => void)[] = [];
  /** Whether it plays its match by itself as messages come (the load test steps it by the clock instead). */
  auto = false;

  constructor(
    readonly url: string,
    /** Headers of the upgrade (an `Origin`, for the tests of it). */
    headers: Record<string, string> = {},
  ) {
    this.ws = new WebSocket(url, { headers, perMessageDeflate: false });
    this.ws.on('open', () => {
      this.opened = true;
      this.wake();
    });
    this.ws.on('message', (data) => this.hear(String(data)));
    this.ws.on('close', (code) => {
      this.closed = code;
      for (const done of this.waiting.values()) done('closed');
      this.waiting.clear();
      this.wake();
    });
    this.ws.on('error', () => {
      if (this.closed === null) this.closed = -1;
      this.wake();
    });
    this.ws.on('unexpected-response', (_req, res) => {
      this.closed = -(res.statusCode ?? 1);
      this.wake();
    });
  }

  private wake(): void {
    for (const w of this.watchers.splice(0)) w();
  }

  /** Wait until `test` holds (true), or `ms` went by (false). */
  async until(test: () => boolean, ms = 5000): Promise<boolean> {
    const end = Date.now() + ms;
    while (!test()) {
      const left = end - Date.now();
      if (left <= 0) return false;
      await Promise.race([new Promise<void>((r) => this.watchers.push(r)), sleep(Math.min(left, 250))]);
    }
    return true;
  }

  /** Open (true), or refused or failed (false). */
  ready(ms = 5000): Promise<boolean> {
    return this.until(() => this.opened || this.closed !== null, ms).then(() => this.opened);
  }

  get open(): boolean {
    return this.opened && this.closed === null && this.ws.readyState === WebSocket.OPEN;
  }

  /** Send anything, as it is (a string, or bytes). */
  raw(data: string | Buffer): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(data);
  }

  tell(m: Record<string, unknown>): void {
    this.raw(JSON.stringify(m));
  }

  /** Ask, with a number: what the server answered. */
  ask(m: Record<string, unknown>, ms = 4000): Promise<Code> {
    if (!this.open) return Promise.resolve('closed');
    const n = ++this.n;
    return new Promise((done) => {
      const timer = setTimeout(() => {
        this.waiting.delete(n);
        done('none');
      }, ms);
      this.waiting.set(n, (code) => {
        clearTimeout(timer);
        // (out of its room by its own asking: the server says no more about it)
        if (m.t === 'room.leave' && code === 'ok') this.state = null;
        done(code);
      });
      this.tell({ ...m, n });
    });
  }

  hello(who: Who, more: Record<string, unknown> = {}): Promise<Code> {
    return this.ask({ t: 'hello', protocol: PROTOCOL2, build: BUILD, ...who, ...more });
  }

  private hear(raw: string): void {
    let m: ToClient2;
    try {
      m = JSON.parse(raw) as ToClient2;
    } catch {
      this.junk++;
      return;
    }
    if (!m || typeof m !== 'object' || typeof m.t !== 'string') return void this.junk++;
    this.got.push(m);
    if (this.got.length > 4000) this.got.splice(0, 2000);
    if (m.t === 'ping') this.tell({ t: 'pong' });
    else if (m.t === 'ok' || m.t === 'no') {
      const done = this.waiting.get(m.n);
      this.waiting.delete(m.n);
      done?.(m.t === 'ok' ? 'ok' : m.code);
    } else if (m.t === 'bye') this.byes.push(m.code);
    else if (m.t === 'welcome') {
      if (m.room) this.enter(m.room.state, m.room.you, m.room.token);
    } else if (m.t === 'room') this.enter(m.state, m.you, m.token);
    else if (m.t === 'room.changed') this.state = m.state;
    else if (m.t === 'closed' || m.t === 'kicked') this.state = null;
    else if (m.t === 'notice' && m.code === 'room-left') this.state = null;
    else if (m.t === 'start') this.started(m);
    else if (m.t === 'inputs') {
      if (this.lock && !this.lock.take(m)) this.desyncs++;
      if (this.auto) this.play(600);
    } else if (m.t === 'refused') this.refused.push(m.why);
    else if (m.t === 'desync') this.desyncs++;
    else if (m.t === 'fault') this.faults++;
    else if (m.t === 'result') {
      this.results++;
      this.lock = null;
    }
    this.wake();
  }

  private enter(state: RoomState, you: number, token?: string): void {
    this.state = state;
    this.me = you;
    if (token) this.token = token;
  }

  /** The match is told: made here too (its map generated), and the room told so. */
  private started(m: ToClient2Of<'start'>): void {
    this.seat = m.seat;
    this.lock = new Lockstep(setUp(m.setup).match, m.seat);
    this.brain = new Brain(SKILLS[1], 100 + m.seat + this.n);
    this.sentChecks = 0;
    if (m.known > 0) this.lock.take({ t: 'inputs', from: 0, upTo: m.known, changes: m.inputs });
    this.tell({ t: 'loaded' });
    if (this.auto) this.play(600);
  }

  /** Whether its match is over on this side. */
  get over(): boolean {
    return this.lock?.match.phase === 'over';
  }

  /**
   * Up to `n` ticks of its match, as far as it can (its own by the computer opponent), then what is due is sent: its
   * inputs, in batches of at most `batch` ticks, and its checkpoints. How many ticks it stepped.
   */
  play(n: number, batch = 120): number {
    const l = this.lock;
    const done = (): boolean => l?.match.phase === 'over';
    if (!l || done()) return 0;
    let stepped = 0;
    let own = 0;
    const send = (now: boolean): void => {
      const b = l.batch(now);
      if (b) this.tell(b as unknown as Record<string, unknown>);
      own = 0;
    };
    for (; stepped < n && l.ready && !done(); stepped++) {
      const mine = l.tick >= l.knownUpTo && l.own;
      l.step(mine ? (this.brain as Brain).next(l.match) : NO_INPUT);
      if (mine && ++own >= batch) send(true);
    }
    send(n === 0 || done() || !l.own);
    for (; this.sentChecks < l.digests.length; this.sentChecks++) this.tell({ t: 'check', tick: (this.sentChecks + 1) * EVERY, digest: l.digests[this.sentChecks] });
    return stepped;
  }

  /** Its own slot in the room, as it was last told. */
  get slot(): RoomState['slots'][number] | undefined {
    return this.state?.slots.find((s) => s.state === 'player' && s.member === this.me);
  }

  close(): void {
    try {
      this.ws.terminate();
    } catch {
      // (already gone)
    }
  }
}

/** A room server of a script's own: its process, its address, what it wrote, and how it is stopped. */
export interface ScratchServer {
  readonly port: number;
  readonly http: string;
  readonly ws: string;
  readonly proc: ChildProcess;
  /** What it wrote: its log (stdout) and what went wrong (stderr). */
  readonly out: { log: string; err: string };
  /** Whether its process is still there. */
  alive(): boolean;
  /** Stopped, its files removed. */
  stop(): Promise<void>;
  /** A session of the admin account the store was seeded with. */
  readonly admin: string;
  /** Sessions of accounts the store was seeded with (confirmed), by name. */
  readonly sessions: Readonly<Record<string, string>>;
}

/**
 * A room server started for a script, on a port of its own, its store a file in the system's temporary folder, seeded
 * before it starts: an admin ("Overseer"), the accounts named (confirmed, a session each) and the settings given. It is
 * stopped with the script, however the script ends (`stop`, and on exit and on a signal; killed outright, the server
 * ends by itself: see `serve.ts`).
 */
export async function scratchServer(options: { accounts?: readonly string[]; settings?: Readonly<Record<string, number>>; env?: Readonly<Record<string, string>> } = {}): Promise<ScratchServer> {
  const port = 8900 + Math.floor(Math.random() * 300);
  const dir = mkdtempSync(join(tmpdir(), 'bugs-script-'));
  const db = join(dir, 'server.db');
  const store = new SqliteStore(db);
  const sessions: Record<string, string> = {};
  const far = Date.now() + 24 * 3600 * 1000;
  const boss = store.createUser('Overseer', 'overseer@example.test', null, null, Date.now());
  if (!boss) throw new Error('no admin');
  store.setConfirmed(boss.id);
  store.setAdmin('Overseer', true);
  const admin = store.newSession(boss.id, far);
  for (const name of options.accounts ?? []) {
    const u = store.createUser(name, `${name.toLowerCase().replace(/[^a-z0-9]/g, '')}@example.test`, null, null, Date.now());
    if (!u) throw new Error(`no account ${name}`);
    store.setConfirmed(u.id);
    sessions[name] = store.newSession(u.id, far);
  }
  for (const [id, value] of Object.entries(options.settings ?? {})) store.setConfigValue(id, value);
  store.close();
  const out = { log: '', err: '' };
  const proc = spawn(process.execPath, ['--import', 'tsx', 'scripts/online/serve.ts'], { env: { ...process.env, GAME_ORIGINS: '', TRUST_PROXY: '', ALLOW_NO_ORIGIN: '', ...options.env, PORT: String(port), DB: db }, stdio: ['pipe', 'pipe', 'pipe'] });
  proc.stdout?.on('data', (d) => (out.log += String(d)));
  proc.stderr?.on('data', (d) => (out.err += String(d)));
  let gone = false;
  proc.on('exit', () => (gone = true));
  const kill = (): void => {
    if (!gone) proc.kill();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // (the server may still hold its file for a moment: the folder is the system's temporary one)
    }
  };
  process.on('exit', kill);
  for (const sig of ['SIGINT', 'SIGTERM'] as const)
    process.on(sig, () => {
      kill();
      process.exit(1);
    });
  const http = `http://127.0.0.1:${port}`;
  for (let k = 0; k < 100 && !out.log.includes('[boot] listening'); k++) {
    if (gone) throw new Error(`the server did not start: ${out.err}`);
    await sleep(100);
  }
  if (!out.log.includes('[boot] listening')) {
    kill();
    throw new Error(`the server did not start in time: ${out.err}`);
  }
  return {
    port,
    http,
    ws: `ws://127.0.0.1:${port}`,
    proc,
    out,
    admin,
    sessions,
    alive: () => !gone,
    stop: async () => {
      if (!gone) {
        proc.kill();
        for (let k = 0; k < 50 && !gone; k++) await sleep(100);
      }
      kill();
    },
  };
}

/** A call of the accounts' API: its status and its body. */
export async function call(base: string, method: string, path: string, body?: unknown, token?: string, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown>; headers: Headers }> {
  const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  const text = await r.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { text };
  }
  return { status: r.status, body: json, headers: r.headers };
}
