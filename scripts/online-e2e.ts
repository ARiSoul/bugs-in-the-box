/**
 * Online, end to end: the room server and a headless Chrome for every seat, each page playing its seat by the computer
 * (`?bot=normal`, dev only), through the game's own online path (the page, the lockstep, the server's checks). For each
 * map, a room is made, its pages join and play; it says, room by room, whether every page went on to the end (or to
 * `TURNS` turns), whether the server told any of a desync, refused anything, or a page stood still, and what the pages
 * threw. The dev server must be running.
 *
 *   npm run e2e:online -- [game port, 5174] [maps: all, or ids by commas] [teams: 2] [turns: 12]
 */
import { spawn } from 'node:child_process';
import { TUNING } from '../src/game/tuning';
import type { MatchSetup } from '../src/sim';
import { NetClient, tokenKey } from '../src/net/client';
import { SCENARIOS } from '../src/terrain/scenarios';
import { SIDES } from '../src/game/sides';
import { open, sleep, type Page } from './perf/cdp.mjs';

const gamePort = process.argv[2] ?? '5174';
const only = process.argv[3] && process.argv[3] !== 'all' ? process.argv[3].split(',') : null;
const teams = Number(process.argv[4] ?? 2);
const TURNS = Number(process.argv[5] ?? 12);
const SERVER_PORT = 8799;
const SPECIES = ['ant', 'spider', 'cockroach', 'bee'];
/** A page that has not moved its match on for this long (ms) is stuck. */
const STUCK = 45000;
/** The most a room may take (ms). */
const ROOM_MS = 10 * 60 * 1000;

const server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env: { ...process.env, PORT: String(SERVER_PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
await sleep(2500);
const url = `ws://localhost:${SERVER_PORT}`;

type State = { tick: number; turn: number; phase: string; desync: number; here: boolean[]; error: string };
const look = async (p: Page): Promise<State | null> => {
  const r = await p.run(`JSON.stringify((()=>{try{const o=__debug.online(),m=__debug.match();return {tick:o&&o.lock?o.lock.tick:-1,turn:m.turnNumber,phase:m.phase,desync:o?o.desync:-1,here:o?o.here:[],error:''}}catch(e){return {tick:-1,turn:-1,phase:'',desync:-1,here:[],error:String(e)}}})())`);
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
  const maker = new NetClient(url);
  await maker.open();
  const { code, token } = await maker.create('maker', setup);
  maker.close();
  const pages: Page[] = [];
  const t0 = Date.now();
  for (let s = 0; s < teams; s++) {
    const p = await open('about:blank', { size: '960,540', instrument: false });
    const room = `http://localhost:${gamePort}/?room=${code}&server=${encodeURIComponent(url)}&bot=normal&nointro=1`;
    if (s === 0) {
      // (the maker's seat: its token, as the setup screen keeps it, in this tab's session)
      await p.send('Page.navigate', { url: `http://localhost:${gamePort}/textures/screen-game.jpg` });
      await sleep(800);
      await p.run(`sessionStorage.setItem(${JSON.stringify(tokenKey(code))}, ${JSON.stringify(token)})`);
    }
    await p.send('Page.navigate', { url: room });
    pages.push(p);
  }
  // (each page's match moves on, or the room's time is up)
  const last = pages.map(() => ({ tick: -1, at: Date.now() }));
  let verdict = '';
  let states: (State | null)[] = [];
  while (!verdict) {
    await sleep(3000);
    states = await Promise.all(pages.map((p) => look(p).catch(() => null)));
    const now = Date.now();
    states.forEach((st, i) => {
      if (st && st.tick > last[i].tick) last[i] = { tick: st.tick, at: now };
    });
    if (states.some((st) => st && st.desync >= 0)) verdict = 'DESYNC';
    else if (states.every((st) => st && (st.phase === 'over' || st.turn > TURNS))) verdict = 'ok';
    else if (now - t0 > 60000 && last.some((l) => now - l.at > STUCK)) verdict = 'STUCK';
    else if (now - t0 > ROOM_MS) verdict = 'TIMEOUT';
  }
  if (verdict !== 'ok') failed++;
  const said = states.map((st, i) => (st ? `seat ${i}: turn ${st.turn}, tick ${st.tick}, ${st.phase}${st.desync >= 0 ? `, desync at ${st.desync}` : ''}${st.error ? `, ${st.error}` : ''}` : `seat ${i}: no answer`)).join(' · ');
  console.log(`${verdict.padEnd(7)} ${sc.id.padEnd(10)} ${teams} teams · ${Math.round((Date.now() - t0) / 1000)} s · ${said}`);
  for (const p of pages) p.close();
  await sleep(1500);
}
server.kill();
console.log(failed ? `${failed} room(s) went wrong` : 'every room played through');
process.exit(failed ? 1 : 0);
