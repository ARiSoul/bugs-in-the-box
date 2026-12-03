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

const RETURN = 'online:return';

/** Where the online side opens after a page load that came out of a room: its Play page, with a line to say (why a join failed). */
export interface Return {
  readonly note: string;
}

/** The page leaves a room, or could not enter one: the next load lands on the online side (P1 only: a room is a page load). */
export function markReturn(tab: TabStore, note = ''): void {
  tab.setItem(RETURN, JSON.stringify({ note }));
}

/** The mark `markReturn` left, taken (null: none). */
export function takeReturn(tab: TabStore): Return | null {
  const raw = tab.getItem(RETURN);
  if (raw === null) return null;
  tab.removeItem(RETURN);
  try {
    const v = JSON.parse(raw) as { note?: unknown };
    return { note: typeof v.note === 'string' ? v.note.slice(0, 200) : '' };
  } catch {
    return { note: '' };
  }
}

/** The text a player reads for what the room server said (protocol 1 says it in its own words; online plan, §12). */
export function failureText(message: string): string {
  const m = message.toLowerCase();
  if (/^no room server|out of reach|did not answer/.test(m)) return 'The game server does not answer.';
  if (/^no room /.test(m)) return 'No room with that code. It may have started or closed.';
  if (/ is full$/.test(m)) return 'That room is full.';
  if (/ranked room needs/.test(m)) return 'Ranked needs an account with a confirmed email.';
  if (/not understood \(protocol/.test(m)) return 'The game was updated. Reload to play online.';
  if (/already has a seat|already in a room/.test(m)) return 'You are already in that room in another window.';
  if (/cannot start/.test(m)) return 'This match could not be made.';
  return message.endsWith('.') ? message : `${message}.`;
}
