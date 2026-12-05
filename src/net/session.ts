/**
 * Which server the online side talks to, and what the client keeps for it. A session belongs to the server that issued
 * it (online plan, D69): sessions are kept by server origin, a token is given only to the origin it is kept under, and
 * a link cannot choose the server but in development or for a server the build lists. Pure: the build's facts and the
 * stores are handed in (the page's are `import.meta.env`, the client's data and `sessionStorage`).
 */

/** What the build knows (D58): its server's address, the other servers a link may name, whether it is a development build. */
export interface OnlineEnv {
  readonly dev: boolean;
  /** The build's own server (`VITE_ONLINE_SERVER`: ws:// or wss://). */
  readonly server?: string;
  /** Other servers `?server=` may name (`VITE_ONLINE_SERVERS`: addresses by commas). */
  readonly servers?: string;
}

/** Where the online side is: its WebSocket address (null: this build has no online side), and whether the link named a server that was not used. */
export interface OnlineServer {
  readonly url: string | null;
  readonly ignored: boolean;
}

/** A server's origin (`http://host:port`, or `https://`) from any of its addresses (ws, wss, http, https); '': not an address. */
export function originOf(address: string): string {
  const m = address.trim().match(/^(ws|wss|http|https):\/\/([^/?#\s]+)/i);
  if (!m) return '';
  const secure = m[1].toLowerCase() === 'wss' || m[1].toLowerCase() === 'https';
  return `${secure ? 'https' : 'http'}://${m[2].toLowerCase()}`;
}

/**
 * The server of the online side, known with no request (D58), in order: `?server=` in the address, only in development
 * or when the build lists it (D69; otherwise it is ignored, and that is said); else the build's address; else, in
 * development only, this host on port 8787; else there is no online side.
 */
export function onlineServer(params: URLSearchParams, loc: { protocol: string; hostname: string }, env: OnlineEnv): OnlineServer {
  const own = env.server && /^wss?:\/\//.test(env.server.trim()) ? env.server.trim() : null;
  const asked = params.get('server');
  let ignored = false;
  if (asked !== null) {
    const o = /^wss?:\/\//.test(asked) ? originOf(asked) : '';
    const listed = [own ?? '', ...(env.servers ?? '').split(',')].map(originOf).filter((x) => x !== '');
    if (o !== '' && (env.dev || listed.includes(o))) return { url: asked, ignored: false };
    ignored = true;
  }
  if (own) return { url: own, ignored };
  if (env.dev) return { url: `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.hostname}:8787`, ignored };
  return { url: null, ignored };
}

/**
 * The Content-Security-Policy of a hosted build's page (online plan, §11.5): everything from the page's own origin,
 * no script that is not a file of the build, workers from the build (and from a blob), and connections only to the
 * servers the build names (`VITE_ONLINE_SERVER`, `VITE_ONLINE_SERVERS`): each one's socket and its API. Styles may
 * be inline (the page's own sheet, and the styles its code sets); pictures may be data and blobs (the page makes
 * them). A build that names no server connects to nothing but its own origin.
 */
export function contentSecurityPolicy(env: Pick<OnlineEnv, 'server' | 'servers'>): string {
  const connect: string[] = [];
  for (const address of [env.server ?? '', ...(env.servers ?? '').split(',')]) {
    const origin = originOf(address);
    if (origin === '') continue;
    for (const o of [origin, origin.replace(/^http/, 'ws')]) if (!connect.includes(o)) connect.push(o);
  }
  return [
    "default-src 'self'",
    "script-src 'self'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    `connect-src ${["'self'", ...connect].join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

/** Where the client's data keeps a value by name (the page's `data.settings`). */
export interface Kept {
  get<T>(name: string): T | undefined;
  set(name: string, value: unknown): void;
}

/** A tab's own store (the page's `sessionStorage`). */
export interface TabStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const TOKEN = /^[A-Za-z0-9_-]{8,200}$/;

/**
 * The sessions the client keeps, by server origin. The only reader of a session's token: whoever talks to a server asks
 * for that server's, and a server with none kept gets none (the player is a guest there until they sign in to it).
 */
export class Sessions {
  constructor(private readonly kept: Kept) {}

  private all(): Record<string, string> {
    const v = this.kept.get<unknown>('sessions');
    const out: Record<string, string> = {};
    if (v && typeof v === 'object') for (const [k, t] of Object.entries(v)) if (typeof t === 'string' && TOKEN.test(t) && originOf(k) === k) out[k] = t;
    return out;
  }

  /** The session kept for the server at `address` (null: none, or not an address). */
  token(address: string | null): string | null {
    const o = address ? originOf(address) : '';
    return o === '' ? null : (this.all()[o] ?? null);
  }

  /** Keep `token` for the server at `address` (null: forget it). */
  keep(address: string | null, token: string | null): void {
    const o = address ? originOf(address) : '';
    if (o === '') return;
    const all = this.all();
    if (token !== null && TOKEN.test(token)) all[o] = token;
    else delete all[o];
    this.kept.set('sessions', all);
  }

  /** The one session kept before sessions were by server: moved under the build's own server (`address`; none: dropped), once. */
  moveOld(address: string | null): void {
    const old = this.kept.get<unknown>('session');
    if (old === undefined || old === null) return;
    if (typeof old === 'string' && address && this.token(address) === null) this.keep(address, old);
    this.kept.set('session', null);
  }
}

const SIGN_IN = 'online:signin';

/** A sign-in that leaves the page (Discord) begins with the server at `address`: remembered in this tab. */
export function beginSignIn(tab: TabStore, address: string): void {
  tab.setItem(SIGN_IN, originOf(address));
}

/**
 * The page came back with a session in its address (`#session=`): it is kept under the server the sign-in began with,
 * and only there; with nothing remembered it is dropped. True: kept.
 */
export function endSignIn(tab: TabStore, sessions: Sessions, token: string): boolean {
  const o = tab.getItem(SIGN_IN);
  tab.removeItem(SIGN_IN);
  if (!o || originOf(o) !== o || !TOKEN.test(token)) return false;
  sessions.keep(o, token);
  return true;
}

/** The key a seat's token in room `code` of the server at `address` is kept under (for this tab only). */
export const seatKey = (address: string, code: string): string => `room:${originOf(address)}:${code}`;
