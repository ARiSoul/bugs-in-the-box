/**
 * The load test of the room server (docs/ONLINE_PLAN.md, §11.6 D67 and §15 P5): so many connections, so many rooms
 * whose matches are played by the computer opponent at the game's own pace, as pages play them, and the server's
 * event loop measured meanwhile.
 *
 *   npm run load:online                      (200 connections, 50 rooms; about four minutes)
 *   ROOMS=50 CONNS=200 RAMP=50 STEADY=120 WORKERS=6 npm run load:online
 *   BUGS=1 TURN=15 STEADY=300 npm run load:online      (short matches: they end and begin again while it is measured)
 *
 * It starts a room server of its own (its store a scratch file, the cap of connections an address lifted, since
 * every client here comes from this computer) and stops it at the end, with every process it started. The clients run
 * in `WORKERS` processes of their own, so that playing them does not take the server's processor: each plays a share
 * of the rooms (two players a room, each simulating the match as a page does) and holds a share of the idle
 * connections (a hub with the list of rooms watched).
 *
 * Two windows are measured, by the server itself (`GET /api/admin/stats`): the ramp (every room made and started, one
 * each `RAMP / ROOMS` seconds: the maps being generated on the loop), then the steady state (every match in play). For
 * each: how late the loop ran (percentiles of the delay of a 10 ms timer), how long a match took to make, the
 * processor's time and the memory. The numbers go into docs/ONLINE_PLAN.md, §11.6.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { cpus } from 'node:os';
import { SCENARIOS } from '../src/terrain/scenarios';
import { call, guestKey, NetClient, scratchServer, sleep } from './online/client';

interface Job {
  readonly ws: string;
  readonly worker: number;
  /** The rooms this process plays (their numbers), and how many idle connections it holds. */
  readonly rooms: readonly number[];
  readonly idle: number;
  readonly total: number;
  /** When the first room is made, how long the ramp is, when everything ends (ms, this computer's clock). */
  readonly startAt: number;
  readonly rampMs: number;
  readonly endAt: number;
  /** Each match: how many bugs a team, how long a turn (s). Small and short: matches end and begin again in the run. */
  readonly bugs: number;
  readonly turn: number;
}

interface Tally {
  connections: number;
  welcomed: number;
  roomsMade: number;
  started: number;
  finished: number;
  desyncs: number;
  refused: number;
  faults: number;
  lost: number;
  /** The furthest a client fell behind its match's clock (ticks), and the longest this process's own loop stalled (ms). */
  behind: number;
  stall: number;
  /** How many ticks of its rooms' matches this process stepped (each match counted once, by its host). */
  ticks: number;
  errors: string[];
}

const num = (name: string, fallback: number): number => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

// ---- a worker: its share of the rooms and of the idle connections ----

/** A client's room as it stands now (read through a call: the compiler does not know a request changed it). */
const roomOf = (c: NetClient): NetClient['state'] => c.state;

async function work(job: Job): Promise<void> {
  const tally: Tally = { connections: 0, welcomed: 0, roomsMade: 0, started: 0, finished: 0, desyncs: 0, refused: 0, faults: 0, lost: 0, behind: 0, stall: 0, ticks: 0, errors: [] };
  const all: NetClient[] = [];
  const connect = async (name: string, n: number): Promise<NetClient> => {
    const c = new NetClient(job.ws);
    all.push(c);
    if (await c.ready(10_000)) tally.connections++;
    if ((await c.hello({ guest: { key: guestKey(1000 + n), name } })) === 'ok') tally.welcomed++;
    return c;
  };
  // (the idle ones: a hub, the list of rooms watched)
  const idle = await Promise.all(Array.from({ length: job.idle }, (_, i) => connect(`Idle ${job.worker} ${i}`, job.worker * 10_000 + i)));
  for (const c of idle) void c.ask({ t: 'rooms.watch', on: true });
  interface Room {
    readonly n: number;
    readonly host: NetClient;
    readonly guest: NetClient;
    /** When its players' matches began, by this clock (per client: the lock it was for, and since when). */
    readonly clocks: Map<NetClient, { lock: unknown; since: number }>;
    results: number;
    busy: boolean;
  }
  const rooms: Room[] = [];
  for (const n of job.rooms) {
    const [host, guest] = await Promise.all([connect(`Host ${n}`, 100_000 + n * 2), connect(`Guest ${n}`, 100_001 + n * 2)]);
    rooms.push({ n, host, guest, clocks: new Map(), results: 0, busy: false });
  }
  console.log(`READY ${job.worker}`);
  /** A room is made by its host, joined, and started; and started again each time its match is over. */
  const begin = async (r: Room): Promise<void> => {
    if (r.busy) return;
    r.busy = true;
    try {
      if (!r.host.state) {
        const scenario = SCENARIOS[r.n % SCENARIOS.length].id;
        const made = await r.host.ask({ t: 'room.create', options: { scenario, teams: 2, bugs: job.bugs, turnSeconds: job.turn }, visibility: r.n % 2 === 0 ? 'public' : 'private', ranked: false });
        await r.host.until(() => !!r.host.state, 3000);
        const code = roomOf(r.host)?.code;
        if (made !== 'ok' || !code) return void tally.errors.push(`room ${r.n}: create ${made}`);
        tally.roomsMade++;
        const joined = await r.guest.ask({ t: 'room.join', code });
        if (joined !== 'ok') return void tally.errors.push(`room ${r.n}: join ${joined}`);
      } else if (r.host.state.state === 'results') {
        await Promise.all([r.host.ask({ t: 'lobby.back' }), r.guest.ask({ t: 'lobby.back' })]);
        await r.host.until(() => r.host.state?.state === 'lobby', 5000);
      }
      if (r.host.state?.state !== 'lobby') return;
      for (const [i, s] of r.host.state.slots.entries()) if (s.state === 'open') await r.host.ask({ t: 'lobby.slot', slot: i, set: 'closed' });
      const ready = await r.guest.ask({ t: 'lobby.ready', on: true });
      const start = await r.host.ask({ t: 'lobby.start' });
      if (ready !== 'ok' || start !== 'ok') tally.errors.push(`room ${r.n}: ready ${ready}, start ${start}`);
      else tally.started++;
    } finally {
      r.busy = false;
    }
  };
  for (const r of rooms) {
    const at = job.startAt + (r.n / job.total) * job.rampMs;
    setTimeout(() => void begin(r), Math.max(0, at - Date.now()));
  }
  // (the clock: each client steps its match at the game's pace, sixty ticks a second, catching up if it fell behind)
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    if (now >= job.startAt) tally.stall = Math.max(tally.stall, now - last - 16);
    last = now;
    for (const r of rooms) {
      for (const c of [r.host, r.guest]) {
        if (!c.lock) continue;
        let clock = r.clocks.get(c);
        if (!clock || clock.lock !== c.lock) r.clocks.set(c, (clock = { lock: c.lock, since: now - (c.lock.tick * 1000) / 60 }));
        const due = Math.floor(((now - clock.since) * 60) / 1000) - c.lock.tick;
        if (due <= 0) continue;
        const stepped = c.play(Math.min(due, 30), 6);
        if (c === r.host) tally.ticks += stepped;
        // (waiting for the other's ticks is not being behind: the clock waits with it)
        if (stepped < Math.min(due, 30) && !c.lock?.ready) clock.since = now - (((c.lock as { tick: number } | null)?.tick ?? 0) * 1000) / 60;
        else tally.behind = Math.max(tally.behind, due - stepped);
      }
      // (a match over: counted, and the room starts another after a moment on its results)
      if (r.host.results > r.results) {
        r.results = r.host.results;
        tally.finished++;
        setTimeout(() => void begin(r), 3000);
      }
    }
  }, 16);
  await sleep(Math.max(0, job.endAt - Date.now()));
  clearInterval(timer);
  for (const c of all) {
    tally.desyncs += c.desyncs;
    tally.refused += c.refused.length;
    tally.faults += c.faults;
    if (!c.open) tally.lost++;
    for (const b of c.byes) tally.errors.push(`bye ${b}`);
    for (const why of c.refused.slice(0, 3)) tally.errors.push(`refused: ${why}`);
  }
  console.log(`RESULT ${JSON.stringify(tally)}`);
  for (const c of all) c.close();
  process.exit(0);
}

// ---- the run ----

async function main(): Promise<void> {
  const ROOMS = num('ROOMS', 50);
  const CONNS = Math.max(num('CONNS', 200), ROOMS * 2);
  const RAMP = num('RAMP', 50) * 1000;
  const STEADY = num('STEADY', 120) * 1000;
  const BUGS = num('BUGS', 3);
  const TURN = num('TURN', 30);
  const WORKERS = Math.min(ROOMS, num('WORKERS', Math.max(1, Math.min(6, cpus().length - 2))));
  const SETTLE = 10_000;
  const bootAt = Date.now();
  const server = await scratchServer({ settings: { 'limits.perAddress': 1000, 'limits.httpMinute': 100_000, 'limits.roomsMinute': 100_000, 'limits.roomsHour': 100_000 } });
  const boot = /\[boot\] listening after (\d+) ms/.exec(server.out.log)?.[1] ?? '?';
  console.log(`A room server of the script's own: ${server.ws} (it listened ${boot} ms after its code was loaded, ${Date.now() - bootAt} ms after it was asked for, its store seeded in that time)`);
  console.log(`${CONNS} connections (${ROOMS * 2} playing in ${ROOMS} rooms, ${CONNS - ROOMS * 2} idle on a hub), in ${WORKERS} processes; ${cpus().length} processors here (${cpus()[0]?.model.trim()})`);
  const children: ChildProcess[] = [];
  const stopAll = (): void => {
    for (const c of children) if (c.exitCode === null) c.kill();
  };
  process.on('exit', stopAll);
  let failed = false;
  try {
    const startAt = Date.now() + 12_000 + WORKERS * 1500;
    const endAt = startAt + RAMP + SETTLE + STEADY;
    const tallies: Tally[] = [];
    let ready = 0;
    const done = Array.from({ length: WORKERS }, (_, w) => {
      const job: Job = { ws: server.ws, worker: w, rooms: Array.from({ length: ROOMS }, (_, i) => i).filter((i) => i % WORKERS === w), idle: Math.floor((CONNS - ROOMS * 2) / WORKERS) + (w < (CONNS - ROOMS * 2) % WORKERS ? 1 : 0), total: ROOMS, startAt, rampMs: RAMP, endAt, bugs: BUGS, turn: TURN };
      const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/online-load.ts'], { env: { ...process.env, LOAD_JOB: JSON.stringify(job) }, stdio: ['pipe', 'pipe', 'inherit'] });
      children.push(child);
      let buffer = '';
      child.stdout?.on('data', (d) => {
        buffer += String(d);
        for (;;) {
          const at = buffer.indexOf('\n');
          if (at < 0) break;
          const line = buffer.slice(0, at).trim();
          buffer = buffer.slice(at + 1);
          if (line.startsWith('READY')) ready++;
          else if (line.startsWith('RESULT ')) tallies.push(JSON.parse(line.slice(7)) as Tally);
          else if (line) console.log(`[worker ${w}] ${line}`);
        }
      });
      return new Promise<void>((r) => child.on('exit', () => r()));
    });
    const stats = async (reset: boolean): Promise<Record<string, unknown>> => (await call(server.http, 'GET', `/api/admin/stats${reset ? '?reset=1' : ''}`, undefined, server.admin)).body;
    await sleep(Math.max(0, startAt - 500 - Date.now()));
    if (ready < WORKERS) console.log(`  (only ${ready} of ${WORKERS} processes were ready when the rooms began)`);
    const before = await stats(true);
    console.log(`Before the rooms: ${String(before.connections)} connections, ${String(before.online)} welcomed; memory ${JSON.stringify(before.memory)}`);
    await sleep(Math.max(0, startAt + RAMP + SETTLE - Date.now()));
    const ramp = await stats(true);
    console.log(`The ramp (${RAMP / 1000} s, a room each ${(RAMP / ROOMS / 1000).toFixed(1)} s, then ${SETTLE / 1000} s): ${JSON.stringify(ramp)}`);
    await sleep(Math.max(0, endAt - 1500 - Date.now()));
    const steady = await stats(false);
    console.log(`The steady state (${Math.round(STEADY / 1000)} s): ${JSON.stringify(steady)}`);
    await Promise.race([Promise.all(done), sleep(20_000)]);
    const sum = (k: keyof Tally): number => tallies.reduce((s, t) => s + (t[k] as number), 0);
    const most = (k: keyof Tally): number => tallies.reduce((s, t) => Math.max(s, t[k] as number), 0);
    const errors = tallies.flatMap((t) => t.errors);
    const wrong = /\[rooms\]|\[broken\]|Error|fault/.test(`${server.out.log}\n${server.out.err}`);
    console.log('');
    console.log(`Clients: ${sum('connections')} connected, ${sum('welcomed')} welcomed, ${sum('roomsMade')} rooms made, ${sum('started')} matches started, ${sum('finished')} played to their end, ${sum('desyncs')} out of step, ${sum('refused')} batches refused, ${sum('faults')} faults, ${sum('lost')} connections lost; ${sum('ticks')} ticks of matches played (${(sum('ticks') / 60 / ROOMS / ((RAMP / 2 + SETTLE + STEADY) / 1000) * 100).toFixed(0)} % of the game's pace, by the time each room had); furthest behind ${most('behind')} ticks; the clients' own longest stall ${most('stall')} ms`);
    if (errors.length > 0) console.log(`  what went wrong for a client (${errors.length}): ${[...new Set(errors)].slice(0, 12).join('; ')}`);
    if (wrong) console.log(`  the server's log holds an error:\n${`${server.out.log}\n${server.out.err}`.split('\n').filter((l) => /\[rooms\]|\[broken\]|Error|fault/.test(l)).slice(0, 10).join('\n')}`);
    const row = (name: string, s: Record<string, unknown>): string => {
      const loop = s.loop as { p50: number; p95: number; p99: number; max: number };
      const starts = s.starts as { n: number; p50: number; p95: number; max: number };
      const mem = s.memory as { rss: number; heap: number; buffers: number };
      return `| ${name} | ${String(s.connections)} | ${String(s.rooms)} | ${String(s.matches)} | ${loop.p50} / ${loop.p95} / ${loop.p99} / ${loop.max} | ${starts.n}: ${starts.p50} / ${starts.p95} / ${starts.max} | ${String(s.cpu)} % | ${mem.rss} / ${mem.heap} / ${mem.buffers} |`;
    };
    console.log('');
    console.log('| Window | Connections | Rooms | Matches | Loop stall, ms: p50 / p95 / p99 / max | Matches made: ms p50 / p95 / max | One core | Memory, MB: rss / heap / buffers |');
    console.log('|---|---|---|---|---|---|---|---|');
    console.log(row(`Ramp, ${RAMP / 1000} s`, ramp));
    console.log(row(`Steady, ${Math.round(STEADY / 1000)} s`, steady));
    const p95 = Math.max((ramp.loop as { p95: number }).p95, (steady.loop as { p95: number }).p95);
    console.log('');
    console.log(`The 95th percentile of the loop's stall: ${p95} ms (worker threads are for more than 250 ms: §11.6).`);
    failed = wrong || sum('welcomed') < CONNS || sum('started') < ROOMS || sum('desyncs') > 0 || sum('faults') > 0;
    if (failed) console.log('NOT AS EXPECTED: see above.');
  } finally {
    stopAll();
    await server.stop();
    // (nothing of this run is left behind)
    await sleep(300);
    const left = children.filter((c) => c.exitCode === null && c.signalCode === null).length + (server.alive() ? 1 : 0);
    console.log(left === 0 ? 'Every process this run started has ended.' : `${left} processes of this run have not ended.`);
  }
  process.exit(failed ? 1 : 0);
}

if (process.env.LOAD_JOB) {
  // (a worker ends with the script that started it, however that went: its standard input is the script's to hold open)
  for (const e of ['end', 'close', 'error'] as const) process.stdin.on(e, () => process.exit(0));
  process.stdin.resume();
  await work(JSON.parse(process.env.LOAD_JOB) as Job);
} else await main();
