/**
 * The room server: WebSockets on PORT (default 8787), its rooms in memory. Run it with `npm run server`; behind
 * a reverse proxy (nginx, Caddy) that ends TLS, the game connects with wss://. See docs/ARCHITECTURE.md, "Multiplayer".
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createServer } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { Api } from './api';
import { ResendMailer } from './mail';
import type { Peer } from './room';
import { Rooms } from './rooms';
import { Results } from './results';
import { SqliteStore } from './store';

const port = Number(process.env.PORT ?? 8787);
/** Rooms nobody is in are cleared after this long. */
const IDLE_MS = 30 * 60 * 1000;
/** A message bigger than this is not read (a batch of inputs is a few hundred bytes). */
const MAX_BYTES = 256 * 1024;

/** The accounts, in one SQLite file (`DB`, by default server/data/bugs.db); Discord sign-in if it is set up. */
const dbPath = process.env.DB ?? 'server/data/bugs.db';
if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
const store = new SqliteStore(dbPath);
// (the accounts named in `ADMINS`, by commas, are admins: they may change the server's settings)
for (const name of (process.env.ADMINS ?? '').split(',').map((n) => n.trim()).filter(Boolean)) if (!store.setAdmin(name, true)) console.warn(`[admin] no account named ${name} yet`);
const discord = process.env.DISCORD_ID && process.env.DISCORD_SECRET && process.env.DISCORD_CALLBACK ? { id: process.env.DISCORD_ID, secret: process.env.DISCORD_SECRET, callback: process.env.DISCORD_CALLBACK } : null;
// (emails by Resend, with `RESEND_API_KEY` and `MAIL_FROM`; else in this log; links back only to `GAME_ORIGINS`, by commas)
const mailer = process.env.RESEND_API_KEY && process.env.MAIL_FROM ? new ResendMailer(process.env.RESEND_API_KEY, process.env.MAIL_FROM) : undefined;
const origins = (process.env.GAME_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);
const api = new Api(store, { discord, mailer, origins });
/** The rooms: matches that end are kept, and the ranked ones rated. */
const rooms = new Rooms(new Results(store, api.config));
api.rooms = () => rooms.open();
/** Plain HTTP: a word for a browser that opens the address, and `/health` for whoever watches the server. */
const http = createServer((req, res) => {
  if (api.handles(req, res)) return;
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('Bugs in the Box: the room server. The game connects here by WebSocket: open the game itself (npm run dev, http://localhost:5173), then Online.');
});
const wss = new WebSocketServer({ server: http, maxPayload: MAX_BYTES });
wss.on('connection', (ws: WebSocket) => {
  const peer: Peer = { send: (m) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m)) };
  // (whatever one connection sends, the server goes on: an error is its, not everyone's)
  ws.on('message', (data) => {
    try {
      rooms.hear(peer, String(data));
    } catch (e) {
      console.warn(`[rooms] ${e instanceof Error ? e.message : String(e)}`);
      peer.send({ t: 'error', message: 'the room server could not take that' });
    }
  });
  ws.on('close', () => rooms.gone(peer));
  ws.on('error', () => rooms.gone(peer));
});
setInterval(() => rooms.sweep(IDLE_MS), 60 * 1000).unref();
// (the clock: who holds the match too long, or is gone, has the computer play for them)
setInterval(() => rooms.pulse(), 100).unref();
http.listen(port);
console.log(`Bugs in the Box rooms: ws://localhost:${port}`);
