/**
 * Online, end to end: the room server and a headless Chrome for every seat, each page playing its seat by the computer
 * (`?bot=normal`, dev only), through the game's own online path (the page, the lockstep, the server's checks). For each
 * map, a room is made, its pages join and play; it says, room by room, whether every page went on to the end (or to
 * `TURNS` turns), whether the server told any of a desync, refused anything, or a page stood still, and what the pages
 * threw. The dev server must be running.
 *
 *   npm run e2e:online -- [game port, 5174] [maps: all, or ids by commas] [teams: 2] [turns: 12]
 *
 * `LEAVE=40` closes the last seat's page 40 s into each room and opens it again 25 s later with its token: the server
 * has the computer play its turns meanwhile, and it plays on from there.
 *
 * `ROUNDS=2` plays a second room in the same pages, entered inside the page: a page that was loaded again fails it.
 */
import { spawn } from 'node:child_process';
import { TUNING } from '../src/game/tuning';
import type { MatchSetup } from '../src/sim';
import { NetClient } from '../src/net/client';
import { seatKey } from '../src/net/session';
import { SCENARIOS } from '../src/terrain/scenarios';
import { SIDES } from '../src/game/sides';
import { open, sleep, type Page } from './perf/cdp.mjs';

const gamePort = process.argv[2] ?? '5174';
const only = process.argv[3] && process.argv[3] !== 'all' ? process.argv[3].split(',') : null;
const teams = Number(process.argv[4] ?? 2);
const TURNS = Number(process.argv[5] ?? 12);
/** A port of its own each run (one left over from a run that was stopped would hold the last one). */
const SERVER_PORT = 8800 + Math.floor(Math.random() * 400);
const SPECIES = ['ant', 'spider', 'cockroach', 'bee'];
/** A page that has not moved its match on for this long (ms) is stuck. */
const STUCK = 45000;
/** The most a room may take (ms). */
const ROOM_MS = 10 * 60 * 1000;
/** Seconds into a room when the last seat's page is closed (0: never), and how long it stays away. */
const LEAVE = Number(process.env.LEAVE ?? 0);
const AWAY = 25;
/** How many rooms the same pages play, one after another (the later ones entered inside the page, with no page load). */
const ROUNDS = Number(process.env.ROUNDS ?? 1);

const server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env: { ...process.env, PORT: String(SERVER_PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
/** Every page open now: closed, with the server, however the run ends. */
const open_: Page[] = [];
const cleanUp = (): void => {
  for (const p of open_) p.close();
  server.kill();
};
process.on('exit', cleanUp);
for (const sig of ['SIGINT', 'SIGTERM'] as const)
  process.on(sig, () => {
    cleanUp();
    process.exit(1);
  });
await sleep(2500);
const url = `ws://localhost:${SERVER_PORT}`;

type State = { tick: number; turn: number; phase: string; desync: number; here: boolean[]; error: string; stood: string };
const look = async (p: Page | null): Promise<State | null> => {
  if (!p) return null;
  // (a page that does not answer in 5 s: none)
  const r = await Promise.race([sleep(5000).then(() => null), p.run(`JSON.stringify((()=>{try{const o=__debug.online(),m=__debug.match();return {tick:o&&o.lock?o.lock.tick:-1,turn:m.turnNumber,phase:m.phase,desync:o?o.desync:-1,here:o?o.here:[],error:'',stood:o?o.standIn.map((x,i)=>x?i:-1).filter(i=>i>=0).join(','):''}}catch(e){return {tick:-1,turn:-1,phase:'',desync:-1,here:[],error:String(e)}}})())`)]);
  return typeof r === 'string' ? (JSON.parse(r) as State) : null;
};

let failed = 0;
for (const sc of SCENARIOS) {
  if (only && !only.includes(sc.id)) continue;
  const tuning = TUNING.make({});
  const setup: MatchSetup = {
    scenario: sc.id,
    size: (sc.mapSize ?? [5, 3, 5]) as [number, number, number],
    seed: 11,
    teams: Array.from({ length: teams }, (_, i) => ({ name: `${SIDES[i].name} ${SPECIES[i % 4]}`, species: SPECIES[i % 4], color: SIDES[i].color, size: 2 })),
    rules: { turnSeconds: 15, wind: 1 },
    tuning: { version: tuning.version, changed: {}, hash: tuning.hash },
    fresh: true,
  };
  const pages: (Page | null)[] = [];
  /** When each page's life began (`performance.timeOrigin`), once it is in its first room: a later room must find it unchanged. */
  const lives: (number | null)[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    const maker = new NetClient(url);
    await maker.open();
    const { code, token } = await maker.create('maker', setup);
    maker.close();
    const t0 = Date.now();
    const room = `http://localhost:${gamePort}/?room=${code}&server=${encodeURIComponent(url)}&bot=normal&nointro=1`;
    /** A page for a seat (with its token, to take that seat again). */
    const seatPage = async (seatToken?: string): Promise<Page> => {
      const p = await open('about:blank', { size: '960,540', instrument: false });
      open_.push(p);
      if (seatToken) {
        // (its token, as the game keeps it, in this tab's session)
        await p.send('Page.navigate', { url: `http://localhost:${gamePort}/textures/screen-game.jpg` });
        await sleep(800);
        await p.run(`sessionStorage.setItem(${JSON.stringify(seatKey(url, code))}, ${JSON.stringify(seatToken)})`);
      }
      await p.send('Page.navigate', { url: room });
      return p;
    };
    if (round === 0) for (let s = 0; s < teams; s++) pages.push(await seatPage(s === 0 ? token : undefined));
    else {
      // (the same pages, another room: each leaves the last one for the menus, then enters this one, all inside the page)
      if (pages.some((p) => !p)) break;
      for (let s = 0; s < teams; s++) {
        if (s === 0) await pages[s]?.run(`sessionStorage.setItem(${JSON.stringify(seatKey(url, code))}, ${JSON.stringify(token)})`);
        await pages[s]?.run('__debug.leaveRoom()');
      }
      await sleep(4000);
      for (let s = 0; s < teams; s++) await pages[s]?.run(`void __debug.enterRoom(${JSON.stringify(code)})`);
    }
    let left: { token: string; at: number } | null = null;
    let stoodIn = false;
    // (each page's match moves on, or the room's time is up)
    const last = pages.map(() => ({ tick: -1, at: Date.now() }));
    let verdict = '';
    let states: (State | null)[] = [];
    while (!verdict) {
      await sleep(3000);
      const into = (Date.now() - t0) / 1000;
      // (the last seat leaves, and comes back)
      if (LEAVE > 0 && !left && into > LEAVE) {
        const k = teams - 1;
        left = { token: String(await pages[k]?.run(`sessionStorage.getItem(${JSON.stringify(seatKey(url, code))})`)), at: Date.now() };
        pages[k]?.close();
        pages[k] = null;
        lives[k] = null;
        last[k] = { tick: last[k].tick, at: Date.now() + (AWAY + 60) * 1000 };
      } else if (left && left.at > 0 && Date.now() - left.at > AWAY * 1000) {
        stoodIn ||= String(await pages[0]?.run('JSON.stringify(__debug.online().standIn)')).includes('true');
        pages[teams - 1] = await seatPage(left.token);
        left.at = -1;
      }
      states = await Promise.all(pages.map((p) => look(p).catch(() => null)));
      const now = Date.now();
      if (process.env.VERBOSE) console.log(`  ${Math.round((now - t0) / 1000)} s · ${states.map((st) => (st ? `${st.turn}/${st.tick}/${st.phase}${st.stood ? ` stood:${st.stood}` : ''}` : '-')).join(' · ')}`);
      states.forEach((st, i) => {
        if (st && st.tick > last[i].tick) last[i] = { tick: st.tick, at: now };
      });
      // (a page in a room: its life is noted; in a later room it must be the same one)
      for (let i = 0; i < pages.length; i++) {
        if (!states[i] || (states[i] as State).tick < 0) continue;
        const life = Number(await pages[i]?.run('performance.timeOrigin'));
        if (lives[i] === null || lives[i] === undefined) lives[i] = life;
        else if (lives[i] !== life) verdict = 'RELOADED';
      }
      if (verdict) break;
      if (states.some((st) => st && st.desync >= 0)) verdict = 'DESYNC';
      else if (states.every((st) => st && st.tick >= 0 && (st.phase === 'over' || st.turn > TURNS))) verdict = 'ok';
      else if (now - t0 > 60000 && last.some((l) => now - l.at > STUCK)) verdict = 'STUCK';
      else if (now - t0 > ROOM_MS) verdict = 'TIMEOUT';
    }
    if (verdict !== 'ok') failed++;
    const said = states.map((st, i) => (st ? `seat ${i}: turn ${st.turn}, tick ${st.tick}, ${st.phase}${st.desync >= 0 ? `, desync at ${st.desync}` : ''}${st.error ? `, ${st.error}` : ''}` : `seat ${i}: no answer`)).join(' · ');
    if (LEAVE > 0 && !stoodIn) verdict += ' (the computer never stood in)';
    console.log(`${verdict.padEnd(7)} ${sc.id.padEnd(10)} ${teams} teams${ROUNDS > 1 ? ` · room ${round + 1} of the same pages` : ''} · ${Math.round((Date.now() - t0) / 1000)} s · ${said}`);
  }
  for (const p of pages) p?.close();
  await sleep(1500);
}
server.kill();
console.log(failed ? `${failed} room(s) went wrong` : 'every room played through');
process.exit(failed ? 1 : 0);
