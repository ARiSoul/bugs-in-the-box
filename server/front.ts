import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { LIMITS } from './limits';
import type { Online, Wire } from './online';

/** A message bigger than this closes its connection (protocol 2's own reader takes 16 KB at most, and drops the rest). */
const MAX_BYTES = 256 * 1024;

/** Where a connection comes from: the socket's address, or behind a proxy (`TRUST_PROXY=1`) the last one it appended (D47). */
export function addressOf(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const header = req.headers['x-forwarded-for'];
    const last = (Array.isArray(header) ? header.join(',') : (header ?? '')).split(',').map((a) => a.trim()).filter(Boolean).pop();
    if (last) return last;
  }
  return req.socket.remoteAddress ?? '';
}

/**
 * Whether a WebSocket may open from a page of `origin` (§11.6): with the game's origins given (`GAME_ORIGINS`), only
 * from one of them, and a tool that names none only if that is allowed (`ALLOW_NO_ORIGIN=1`); with none given
 * (development), from anywhere.
 */
export function originOk(origin: string | undefined, origins: readonly string[], allowNone: boolean): boolean {
  if (origins.length === 0) return true;
  if (origin === undefined || origin === '') return allowNone;
  return origins.includes(origin);
}

/**
 * The WebSockets of an HTTP server, each given to the online side (`online`, protocol 2: the only one the server
 * speaks), which counts it from the moment it opens (its caps, its `hello` in time). Whatever one connection sends, the
 * server goes on: an error is its own, not everyone's.
 */
export function attach(http: Server, online: Online, options: { readonly trustProxy?: boolean; readonly origins?: readonly string[]; readonly allowNoOrigin?: boolean } = {}): WebSocketServer {
  // (a page that is not the game's gets no socket: refused at the upgrade, with 403)
  const wss = new WebSocketServer({ server: http, maxPayload: MAX_BYTES, verifyClient: (info: { origin?: string }) => originOk(info.origin, options.origins ?? [], options.allowNoOrigin === true) });
  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    const send = (m: unknown): void => {
      if (ws.readyState !== ws.OPEN) return;
      // (one that does not read what it is sent: closed)
      if (ws.bufferedAmount > LIMITS.bufferMost) return ws.terminate();
      ws.send(JSON.stringify(m));
    };
    const wire: Wire = { send, close: () => ws.close(), address: addressOf(req, options.trustProxy === true) };
    if (!online.open(wire)) return;
    ws.on('message', (data) => {
      try {
        online.hear(wire, String(data));
      } catch (e) {
        console.warn(`[rooms] ${e instanceof Error ? e.message : String(e)}`);
      }
    });
    const gone = (): void => online.gone(wire);
    ws.on('close', gone);
    ws.on('error', gone);
  });
  return wss;
}
