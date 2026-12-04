/**
 * Online, end to end: the room server and a headless Chrome for every seat, each page playing its seat by the computer
 * (`?bot=normal`, dev only), through the game's own online path (the hub's connection, the room's lobby, the page, the
 * lockstep, the server's checks). For each map, the first page makes a room, the others enter it by its link, they say
 * Ready, the host starts, and they play; it says, match by match, whether every page went on to the end (or to `TURNS`
 * turns), whether the server told any of a desync, or a page stood still, and what the pages threw. The dev server
 * must be running.
 *
 *   npm run e2e:online -- [game port, 5174] [maps: all, or ids by commas] [teams: 2] [turns: 12]
 *
 * `LEAVE=40` closes the last seat's page 40 s into the last match and opens it again 25 s later on the room's link,
 * with its token: the server has the computer play its turns meanwhile, and it plays on from there.
 *
 * `ROUNDS=2` plays two matches in the same room and the same pages: the first to its end (one bug a team), then the
 * results, back to the lobby by the end screen's own button, Ready and Start again. A page that was loaded again fails it.
 */
import { spawn } from 'node:child_process';
import { seatKey } from '../src/net/session';
import { SCENARIOS } from '../src/terrain/scenarios';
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
/** The most a match may take (ms). */
const ROOM_MS = 10 * 60 * 1000;
/** Seconds into the last match when the last seat's page is closed (0: never), and how long it stays away. */
const LEAVE = Number(process.env.LEAVE ?? 0);
const AWAY = 25;
/** How many matches the same room and the same pages play, one after another. */
const ROUNDS = Number(process.env.ROUNDS ?? 1);

const server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env: { ...process.env, PORT: String(SERVER_PORT), DB: ':memory:' }, stdio: ['ignore', 'pipe', 'pipe'] });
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
const game = `http://localhost:${gamePort}/`;
const query = `server=${encodeURIComponent(url)}&bot=normal&nointro=1`;

type State = { tick: number; turn: number; phase: string; desync: number; here: boolean[]; error: string; stood: string };
const look = async (p: Page | null): Promise<State | null> => {
  if (!p) return null;
  // (a page that does not answer in 5 s: none)
  const r = await Promise.race([sleep(5000).then(() => null), p.run(`JSON.stringify((()=>{try{const o=__debug.online(),m=__debug.match();return {tick:o&&o.lock?o.lock.tick:-1,turn:o?m.turnNumber:-1,phase:o?m.phase:'',desync:o?o.desync:-1,here:o?o.here:[],error:'',stood:o?o.standIn.map((x,i)=>x?i:-1).filter(i=>i>=0).join(','):''}}catch(e){return {tick:-1,turn:-1,phase:'',desync:-1,here:[],error:String(e)}}})())`)]);
  return typeof r === 'string' ? (JSON.parse(r) as State) : null;
};
/** What `expr` gives in the page, as soon as it gives something (null: it never did, in `ms`). */
async function until(p: Page | null | undefined, expr: string, ms = 60000): Promise<unknown> {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(400)) {
    const v = await Promise.race([sleep(5000).then(() => null), p ? p.run(`(()=>{try{return ${expr}}catch(e){return null}})()`) : null]);
    if (v !== null && v !== undefined && v !== false && v !== '') return v;
  }
  return null;
}
/** Ask the server from the page, as the lobby does: 'ok', or the code it was refused with. */
const ask = async (p: Page | null | undefined, m: Record<string, unknown>): Promise<string> => String(await p?.run(`__debug.session.request(${JSON.stringify(m)}).then((a)=>a.ok?'ok':a.code)`));
const page = async (address: string): Promise<Page> => {
  const p = await open('about:blank', { size: '960,540', instrument: false });
  open_.push(p);
  await p.send('Page.navigate', { url: address });
  return p;
};

let failed = 0;
for (const sc of SCENARIOS) {
  if (only && !only.includes(sc.id)) continue;
  const pages: (Page | null)[] = [];
  /** When each page's life began (`performance.timeOrigin`), once it is in the room: a later match must find it unchanged. */
  const lives: (number | null)[] = [];
  const fail = (why: string): void => {
    failed++;
    console.log(`${why.padEnd(7)} ${sc.id.padEnd(10)} ${teams} teams`);
  };
  // ---- the first page makes the room, in the hub; the others enter its lobby by its link
  pages.push(await page(`${game}?${query}&menu=online`));
  if (!(await until(pages[0], "__debug.session.link==='on'"))) {
    fail('NO-HUB');
    for (const p of pages) p?.close();
    continue;
  }
  const options = (round: number): Record<string, unknown> => ({ scenario: sc.id, bugs: round < ROUNDS - 1 ? 1 : 2, turnSeconds: 15 });
  const made = await ask(pages[0], { t: 'room.create', options: { ...options(0), teams }, visibility: 'private', ranked: false });
  const code = String(await pages[0]?.run('__debug.session.room.state.code'));
  if (made !== 'ok' || !/^[A-Z0-9]{4}$/.test(code)) {
    fail(`NO-ROOM ${made}`);
    for (const p of pages) p?.close();
    continue;
  }
  const link = `${game}?room=${code}&${query}`;
  for (let s = 1; s < teams; s++) pages.push(await page(link));
  for (let round = 0; round < ROUNDS; round++) {
    // ---- the lobby: everyone in it and seated, each with a creature of its own, the others ready, the host starts
    const seated = await until(pages[0], `(()=>{const r=__debug.session.room;return !!r&&r.state.state==='lobby'&&r.state.members.length===${teams}&&r.state.members.every((m)=>m.here&&m.at==='lobby')&&r.state.slots.filter((q)=>q.state==='player').length===${teams}})()`, 90000);
    let why = seated ? '' : 'NO-LOBBY';
    if (!why && round > 0) {
      // (the host changes the rules for the next match: the lobby is the same room's)
      await sleep(2500);
      const changed = await ask(pages[0], { t: 'lobby.options', options: options(round) });
      if (changed !== 'ok') why = `OPTIONS ${changed}`;
    }
    for (let s = 0; s < teams && !why; s++) {
      if (!(await until(pages[s], "__debug.session.link==='on'&&!!__debug.session.room"))) why = `SEAT ${s} NOT IN`;
      else {
        const picked = await ask(pages[s], { t: 'lobby.pick', species: SPECIES[(s + round) % 4] });
        if (picked !== 'ok') why = `PICK ${picked}`;
        await sleep(300);
      }
    }
    for (let s = 1; s < teams && !why; s++) {
      const ready = await ask(pages[s], { t: 'lobby.ready', on: true });
      if (ready !== 'ok') why = `READY ${ready}`;
    }
    if (!why) {
      await sleep(600);
      const started = await ask(pages[0], { t: 'lobby.start' });
      if (started !== 'ok') why = `START ${started}: ${String(await pages[0]?.run("document.querySelector('.lobby-line')?.textContent"))}`;
    }
    if (why) {
      fail(why);
      break;
    }
    const t0 = Date.now();
    const lastRound = round === ROUNDS - 1;
    let left: { token: string; at: number } | null = null;
    let stoodIn = false;
    // (each page's match moves on, or the match's time is up)
    const last = pages.map(() => ({ tick: -1, at: Date.now() }));
    let verdict = '';
    let states: (State | null)[] = [];
    while (!verdict) {
      await sleep(3000);
      const into = (Date.now() - t0) / 1000;
      // (the last seat leaves, and comes back)
      if (LEAVE > 0 && lastRound && !left && into > LEAVE) {
        const k = teams - 1;
        left = { token: String(await pages[k]?.run(`sessionStorage.getItem(${JSON.stringify(seatKey(url, code))})`)), at: Date.now() };
        pages[k]?.close();
        pages[k] = null;
        lives[k] = null;
        last[k] = { tick: last[k].tick, at: Date.now() + (AWAY + 60) * 1000 };
      } else if (left && left.at > 0 && Date.now() - left.at > AWAY * 1000) {
        stoodIn ||= String(await pages[0]?.run('JSON.stringify(__debug.online().standIn)')).includes('true');
        // (its token, as the game keeps it, in the new tab's session; then the room's link)
        const p = await page(`${game}textures/screen-game.jpg`);
        await sleep(800);
        await p.run(`sessionStorage.setItem(${JSON.stringify(seatKey(url, code))}, ${JSON.stringify(left.token)})`);
        await p.send('Page.navigate', { url: link });
        pages[teams - 1] = p;
        left.at = -1;
      }
      states = await Promise.all(pages.map((p) => look(p).catch(() => null)));
      const now = Date.now();
      if (process.env.VERBOSE) console.log(`  ${Math.round((now - t0) / 1000)} s · ${states.map((st) => (st ? `${st.turn}/${st.tick}/${st.phase}${st.stood ? ` stood:${st.stood}` : ''}` : '-')).join(' · ')}`);
      states.forEach((st, i) => {
        if (st && st.tick > last[i].tick) last[i] = { tick: st.tick, at: now };
      });
      // (a page in the room: its life is noted; in a later match it must be the same one)
      for (let i = 0; i < pages.length; i++) {
        if (!pages[i]) continue;
        const life = Number(await pages[i]?.run('performance.timeOrigin'));
        if (lives[i] === null || lives[i] === undefined) lives[i] = life;
        else if (lives[i] !== life) verdict = 'RELOADED';
      }
      if (verdict) break;
      if (states.some((st) => st && st.desync >= 0)) verdict = 'DESYNC';
      else if (states.every((st) => st && st.tick >= 0 && (st.phase === 'over' || (lastRound && st.turn > TURNS)))) verdict = 'ok';
      else if (now - t0 > 60000 && last.some((l) => now - l.at > STUCK)) verdict = 'STUCK';
      else if (now - t0 > ROOM_MS) verdict = 'TIMEOUT';
    }
    const said = states.map((st, i) => (st ? `seat ${i}: turn ${st.turn}, tick ${st.tick}, ${st.phase}${st.desync >= 0 ? `, desync at ${st.desync}` : ''}${st.error ? `, ${st.error}` : ''}` : `seat ${i}: no answer`)).join(' · ');
    if (LEAVE > 0 && lastRound && !stoodIn) verdict += ' (the computer never stood in)';
    // ---- the results, and back to the lobby: by the end screen's own button, in every page
    if (verdict === 'ok' && !lastRound) {
      for (let s = 0; s < teams && verdict === 'ok'; s++) {
        const result = await until(pages[s], "(()=>{const e=document.getElementById('ending');return !!e&&!e.hidden&&__debug.session.room.state.state==='results'&&(e.querySelector('.rated')?.textContent||'')})()", 60000);
        if (!result) verdict = `NO-RESULT (seat ${s})`;
        else if (process.env.VERBOSE) console.log(`  seat ${s}: ${String(result).split('\n')[0]}`);
      }
      for (let s = 0; s < teams && verdict === 'ok'; s++) {
        await pages[s]?.run("document.querySelector('#ending button.play').click()");
        if (!(await until(pages[s], "!__debug.online()&&!document.getElementById('hub').hidden&&!!document.querySelector('.lobby')?.isConnected", 30000))) verdict = `NO-LOBBY-AGAIN (seat ${s})`;
      }
    }
    if (verdict !== 'ok') failed++;
    console.log(`${verdict.padEnd(7)} ${sc.id.padEnd(10)} ${teams} teams${ROUNDS > 1 ? ` · match ${round + 1} of the same room` : ''} · ${Math.round((Date.now() - t0) / 1000)} s · ${said}`);
    if (verdict !== 'ok') break;
  }
  for (const p of pages) p?.close();
  await sleep(1500);
}
server.kill();
console.log(failed ? `${failed} match(es) went wrong` : 'every match played through');
process.exit(failed ? 1 : 0);
