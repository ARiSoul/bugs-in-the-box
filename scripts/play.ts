/**
 * The whole online game on this machine with one command: the room server, the game's dev server, and one browser
 * window for each player, every window a player of its own (its own browser profile, so its own guest or account).
 *
 *   npm run play                 two players, on the online side
 *   npm run play -- 3            three players
 *   npm run play -- 2 --fresh    with new, empty profiles (new guests, nobody signed in)
 *   npm run play -- 1 --page=local --mute
 *
 * Options: `--page=online|local|home` (where each window opens; online), `--fresh` (empty profiles), `--mute`,
 * `--screen=1920x1040` (the space the windows are laid out in), `--port=5173` (the game), `--server-port=8787` (the
 * room server), `--db=path` (the server's accounts; its own default), `--browser=path` (Chrome or Edge; else found).
 *
 * A server already listening on a port is used as it is, and left running at the end. What this script started ends
 * with it (Ctrl+C). The room server's log is printed here: in development the links of its emails (confirm an account,
 * a new password) come in it. The profiles are kept in `node_modules/.play/` between runs, so an account stays signed in.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const option = (name: string): string | undefined => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const flag = (name: string): boolean => args.includes(`--${name}`);
const count = Math.max(1, Math.min(8, Number(args.find((a) => /^\d+$/.test(a)) ?? 2)));
const page = option('page') ?? 'online';
const gamePort = Number(option('port') ?? 5173);
const serverPort = Number(option('server-port') ?? 8787);
const [screenW, screenH] = (option('screen') ?? '1920x1040').split('x').map(Number);
if (!['online', 'local', 'home'].includes(page) || !(gamePort > 0) || !(serverPort > 0) || !(screenW > 0) || !(screenH > 0)) {
  console.error('npm run play -- [players] [--page=online|local|home] [--fresh] [--mute] [--screen=1920x1040] [--port=5173] [--server-port=8787] [--db=path] [--browser=path]');
  process.exit(1);
}

const root = resolve(import.meta.dirname, '..');
const started: ChildProcess[] = [];
let ending = false;
const end = (code: number): void => {
  if (ending) return;
  ending = true;
  for (const c of started) c.kill();
  process.exit(code);
};
process.on('SIGINT', () => end(0));
process.on('SIGTERM', () => end(0));

/** Whether something listens on a port of this machine. */
const listening = (port: number): Promise<boolean> =>
  new Promise((done) => {
    const s = connect({ port, host: 'localhost' });
    s.once('connect', () => {
      s.destroy();
      done(true);
    });
    s.once('error', () => done(false));
  });

const until = async (port: number, what: string): Promise<void> => {
  for (let i = 0; i < 240; i++) {
    if (await listening(port)) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  console.error(`[play] ${what} did not come up on port ${port}`);
  end(1);
};

/** A child of this script whose lines are printed here under a name; if it ends by itself, so does the script. */
const run = (name: string, file: string, params: string[], env: Record<string, string>): void => {
  const child = spawn(process.execPath, [file, ...params], { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  const print = (chunk: Buffer): void => {
    for (const line of chunk.toString().split(/\r?\n/)) if (line.trim()) console.log(`[${name}] ${line}`);
  };
  child.stdout?.on('data', print);
  child.stderr?.on('data', print);
  child.on('exit', (code) => {
    if (ending) return;
    console.error(`[play] the ${name} ended (${code ?? 'stopped'})`);
    end(1);
  });
};

const browser = [option('browser'), process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => p && existsSync(p));
if (!browser) {
  console.error('[play] no Chrome or Edge found: name one with --browser=path');
  process.exit(1);
}

// ---- the room server
if (await listening(serverPort)) console.log(`[play] a room server is already on port ${serverPort}: used as it is`);
else {
  const db = option('db');
  run('server', 'server/index.ts', [], { PORT: String(serverPort), ...(db ? { DB: db } : {}), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import tsx`.trim() });
  await until(serverPort, 'the room server');
}

// ---- the game
if (await listening(gamePort)) console.log(`[play] a dev server is already on port ${gamePort}: used as it is${serverPort === 8787 ? '' : ' (it must have been started for this room server)'}`);
else {
  // (in development the game looks for the room server on port 8787 of its own host; another port is named to it)
  run('game', 'node_modules/vite/bin/vite.js', ['--port', String(gamePort), '--strictPort'], serverPort === 8787 ? {} : { VITE_ONLINE_SERVER: `ws://localhost:${serverPort}` });
  await until(gamePort, 'the game');
}

// ---- the players' windows: side by side, in two rows from the third on
// (under node_modules: not watched by the dev server, which would trip over a browser's locked files, and not in git)
const profiles = resolve(root, 'node_modules/.play');
const cols = count === 1 ? 1 : count <= 4 ? 2 : Math.ceil(count / 2);
const rows = Math.ceil(count / cols);
const w = Math.floor(screenW / cols);
const h = Math.floor(screenH / rows);
const url = `http://localhost:${gamePort}/${page === 'home' ? '' : `?menu=${page}`}`;
for (let i = 0; i < count; i++) {
  const profile = resolve(profiles, `player-${i + 1}`);
  if (flag('fresh')) rmSync(profile, { recursive: true, force: true });
  mkdirSync(profile, { recursive: true });
  const child = spawn(browser, [`--user-data-dir=${profile}`, '--new-window', '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', `--window-position=${(i % cols) * w},${Math.floor(i / cols) * h}`, `--window-size=${w},${h}`, ...(flag('mute') ? ['--mute-audio'] : []), url], { stdio: 'ignore' });
  started.push(child);
}

console.log(`[play] ${count} player${count === 1 ? '' : 's'} at ${url} · room server on ${serverPort} · Ctrl+C ends what this started`);
