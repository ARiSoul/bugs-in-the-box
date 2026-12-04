/**
 * Online rooms in a loop, hunting a desync: a room server of its own, a headless Chrome for each of two seats, each
 * played by the page's computer (`?bot=normal`). Each room's streams (every page's inputs and checkpoints, the setup)
 * are taken at the end and played again in Node, with no computer thinking, as the server plays them: the first
 * checkpoint that differs is said. A room that desyncs is written to captures/desync/room-<n>.json.
 *
 *   npx tsx scripts/online-hunt.ts <game port> <rooms: "pc-case:325679,fridge:135623" or "random:N"> [turns: 14]
 *
 * The dev server must be running on the game port. `TOGETHER=2` plays the rooms two at a time on the one server. A
 * seed that `scripts/apart.ts` finds to play apart in Node is a room to try here (the page's computer plays as that
 * script's does). A room whose pages agree with the server but not with each other,
 * or whose stream plays another way in Node, is counted too, though no seat was told of a desync. To see which part of
 * the state differs first, play the room's file again tick by tick (its `pages[i].setup` and `history` are all a
 * replay needs: `setUp`, `withChange`, `matchDigest` in `src/sim`).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { NO_INPUT, type MatchInput } from '../src/game/match';
import { TUNING } from '../src/game/tuning';
import { NetClient } from '../src/net/client';
import { seatKey } from '../src/net/session';
import { EVERY, matchDigest, setUp, withChange, type InputChange, type MatchSetup } from '../src/sim';
import { open, sleep, type Page } from './perf/cdp.mjs';

const gamePort = process.argv[2] ?? '5186';
const spec = process.argv[3] ?? 'pc-case:325679';
const TURNS = Number(process.argv[4] ?? 14);
const SERVER_PORT = 8900 + Math.floor(Math.random() * 300);
const ROOM_MS = 12 * 60 * 1000;
const CLASSES: Record<string, string[]> = { ant: ['soldier', 'scout', 'worker'], spider: ['hunter', 'jumper', 'weaver'] };
const rooms: [string, number][] = spec.startsWith('random:')
  ? Array.from({ length: Number(spec.slice(7)) }, (_, i) => [i % 2 ? 'fridge' : 'pc-case', 1 + Math.floor(Math.random() * 60000)] as [string, number])
  : spec.split(',').map((s) => [s.split(':')[0], Number(s.split(':')[1])] as [string, number]);

const server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env: { ...process.env, PORT: String(SERVER_PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
const pagesOpen: Page[] = [];
const cleanUp = (): void => {
  for (const p of pagesOpen) p.close();
  server.kill();
};
process.on('exit', cleanUp);
for (const sig of ['SIGINT', 'SIGTERM'] as const)
  process.on(sig, () => {
    cleanUp();
    process.exit(1);
  });
await sleep(2500);
mkdirSync('captures/desync', { recursive: true });
const url = `ws://localhost:${SERVER_PORT}`;
console.log(`room server on ${SERVER_PORT} (pid ${server.pid}), game on ${gamePort}, ${rooms.length} room(s)`);

type Taken = { seat: number; tick: number; desync: number; turn: number; phase: string; setup: MatchSetup; history: InputChange[]; digests: string[] };
const take = async (p: Page): Promise<Taken | null> => {
  const r = await Promise.race([sleep(8000).then(() => null), p.run(`JSON.stringify((()=>{try{const o=__debug.online(),m=__debug.match();return {seat:o.seat,tick:o.lock.tick,desync:o.desync,turn:m.turnNumber,phase:m.phase,setup:o.setup,history:o.lock.history,digests:o.lock.digests}}catch(e){return null}})())`)]);
  return typeof r === 'string' ? (JSON.parse(r) as Taken | null) : null;
};
const look = async (p: Page): Promise<{ tick: number; turn: number; phase: string; desync: number } | null> => {
  const r = await Promise.race([sleep(5000).then(() => null), p.run(`JSON.stringify((()=>{try{const o=__debug.online(),m=__debug.match();return {tick:o&&o.lock?o.lock.tick:-1,turn:m.turnNumber,phase:m.phase,desync:o?o.desync:-1}}catch(e){return null}})())`)]);
  return typeof r === 'string' ? JSON.parse(r) : null;
};
/** A page's stream played again here, with no computer thinking: the first checkpoint that differs from the page's (a tick; -1: none). */
const again = (t: Taken): number => {
  const { match } = setUp(t.setup);
  const changes = new Map<number, Readonly<Record<string, unknown>>>(t.history);
  let input: MatchInput = { ...NO_INPUT };
  let events = '';
  let n = 0;
  for (let k = 0; k < t.tick; k++) {
    const c = changes.get(k);
    if (c) input = withChange(input, c);
    match.step(input);
    if (match.events.length) events += JSON.stringify(match.events);
    if ((k + 1) % EVERY === 0) {
      if (matchDigest(match, events) !== t.digests[n++]) return k + 1;
      events = '';
    }
  }
  return -1;
};

let bad = 0;
/** One room, from its making to its pages' streams played again here. */
async function playRoom(scenario: string, seed: number, n: number): Promise<void> {
  const tuning = TUNING.make({});
  const setup: MatchSetup = {
    scenario,
    size: [5, 3, 5],
    seed,
    teams: ['ant', 'spider'].map((s, k) => ({ name: `${s} ${k}`, species: s, members: CLASSES[s].slice(0, 2), color: k ? 6271231 : 16739166, size: 2, growth: { level: 1, passives: [], items: {} } })),
    rules: { turnSeconds: 30, wind: 1 },
    tuning: { version: tuning.version, changed: {}, hash: tuning.hash },
    fresh: true,
  };
  let maker = new NetClient(url);
  for (let tries = 0; ; tries++) {
    try {
      await maker.open();
      break;
    } catch (e) {
      if (tries >= 5) throw e;
      await sleep(3000);
      maker = new NetClient(url);
    }
  }
  const { code, token } = await maker.create('maker', setup);
  maker.close();
  const t0 = Date.now();
  const room = `http://localhost:${gamePort}/?room=${code}&server=${encodeURIComponent(url)}&bot=normal&nointro=1`;
  const pages: Page[] = [];
  for (let s = 0; s < 2; s++) {
    // (cdp.mjs takes a debugging port at random: one that another script's Chrome already holds gives that Chrome's page, not a new one)
    let p = await open('about:blank', { size: '960,540', instrument: false });
    for (let tries = 0; tries < 5 && (await p.run('location.href')) !== 'about:blank'; tries++) p = await open('about:blank', { size: '960,540', instrument: false });
    pagesOpen.push(p);
    if (s === 0) {
      await p.send('Page.navigate', { url: `http://localhost:${gamePort}/textures/screen-game.jpg` });
      await sleep(800);
      await p.run(`sessionStorage.setItem(${JSON.stringify(seatKey(url, code))}, ${JSON.stringify(token)})`);
    }
    await p.send('Page.navigate', { url: room });
    pages.push(p);
  }
  let verdict = '';
  const last = pages.map(() => ({ tick: -1, at: Date.now() }));
  while (!verdict) {
    await sleep(3000);
    const states = await Promise.all(pages.map((p) => look(p).catch(() => null)));
    const now = Date.now();
    states.forEach((st, i) => {
      if (st && st.tick > last[i].tick) last[i] = { tick: st.tick, at: now };
    });
    if (states.some((st) => st && st.desync >= 0)) verdict = 'DESYNC';
    else if (states.every((st) => st && st.tick >= 0 && (st.phase === 'over' || st.turn > TURNS))) verdict = 'ok';
    else if (now - t0 > 90000 && last.some((l) => now - l.at > 45000)) verdict = 'STUCK';
    else if (now - t0 > ROOM_MS) verdict = 'TIMEOUT';
  }
  // (a little more, so that both pages are past the checkpoint)
  if (verdict === 'DESYNC') await sleep(2500);
  const taken = await Promise.all(pages.map((p) => take(p).catch(() => null)));
  // (a page that is no longer in this room, driven elsewhere by another script that took its debugging port: not the game's doing)
  const hrefs = await Promise.all(pages.map((p) => Promise.race([sleep(5000).then(() => ''), p.run('location.href')]).catch(() => '')));
  if (hrefs.some((h) => h !== '' && !String(h).startsWith(`http://localhost:${gamePort}/`)) || taken.some((t) => t && t.setup.seed !== seed)) verdict = `ELSEWHERE (was ${verdict}: a page is not this room's, ${hrefs.map((h) => String(h).slice(0, 60)).join(' | ')})`;
  const firsts = taken.map((t) => (t ? again(t) : -2));
  const [a, b] = taken;
  let ab = -1;
  if (a && b) for (let i = 0; i < Math.min(a.digests.length, b.digests.length) && ab < 0; i++) if (a.digests[i] !== b.digests[i]) ab = (i + 1) * EVERY;
  const nodeDiffers = firsts.some((f) => f >= 0);
  if (verdict !== 'ok' || nodeDiffers || ab >= 0) {
    bad++;
    writeFileSync(`captures/desync/room-${Date.now()}.json`, JSON.stringify({ verdict, scenario, seed, pages: taken }));
  }
  console.log(
    `${String(n).padStart(3)} ${verdict.padEnd(7)} ${scenario.padEnd(8)} seed ${String(seed).padEnd(6)} · ${Math.round((Date.now() - t0) / 1000)} s · ` +
      taken.map((t, i) => (t ? `seat ${i}: turn ${t.turn}, tick ${t.tick}, ${t.phase}${t.desync >= 0 ? `, told of a desync at ${t.desync}` : ''}; played again in Node: ${firsts[i] < 0 ? 'the same' : `differs at ${firsts[i]}`}` : `seat ${i}: no answer`)).join(' · ') +
      ` · page against page: ${ab < 0 ? 'the same' : `differ at ${ab}`}`,
  );
  for (const p of pages) {
    p.close();
    pagesOpen.splice(pagesOpen.indexOf(p), 1);
  }
  await sleep(1500);
}
// (`TOGETHER` rooms at a time on the one server: it steps their matches a batch each in turn)
const TOGETHER = Number(process.env.TOGETHER ?? 1);
for (let i = 0; i < rooms.length; i += TOGETHER) await Promise.all(rooms.slice(i, i + TOGETHER).map(([scenario, seed], k) => playRoom(scenario, seed, i + k + 1)));
server.kill();
console.log(bad ? `${bad} of ${rooms.length} room(s) went wrong` : `all ${rooms.length} room(s) in step`);
process.exit(bad ? 1 : 0);
