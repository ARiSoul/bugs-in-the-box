import { describe, expect, it } from 'vitest';
import { beginSignIn, endSignIn, failureText, markReturn, onlineServer, originOf, seatKey, Sessions, takeReturn, type Kept, type TabStore } from '../src/net/session';

const kept = (first: Record<string, unknown> = {}): Kept & { all: Record<string, unknown> } => {
  const all: Record<string, unknown> = { ...first };
  return { all, get: <T>(name: string) => all[name] as T | undefined, set: (name, value) => void (all[name] = value) };
};
const tab = (): TabStore & { all: Map<string, string> } => {
  const all = new Map<string, string>();
  return { all, getItem: (k) => all.get(k) ?? null, setItem: (k, v) => void all.set(k, v), removeItem: (k) => void all.delete(k) };
};
const here = { protocol: 'http:', hostname: 'localhost' };
const q = (s: string): URLSearchParams => new URLSearchParams(s);
const A = 'wss://play.example.com';
const B = 'wss://test.example.com:8443';
const TOKEN = 'abcDEF123_-abcDEF123';

describe('where the online side is (D58)', () => {
  it('a production build with no address has no online side', () => {
    expect(onlineServer(q(''), here, { dev: false })).toEqual({ url: null, ignored: false });
    expect(onlineServer(q(''), here, { dev: false, server: '' })).toEqual({ url: null, ignored: false });
    // (not an address: none)
    expect(onlineServer(q(''), here, { dev: false, server: 'play.example.com' }).url).toBeNull();
  });

  it("the build's address is the server, with no request", () => {
    expect(onlineServer(q(''), here, { dev: false, server: A })).toEqual({ url: A, ignored: false });
    expect(onlineServer(q(''), here, { dev: true, server: A }).url).toBe(A);
  });

  it('in development only, with no address, it is this host on port 8787', () => {
    expect(onlineServer(q(''), here, { dev: true }).url).toBe('ws://localhost:8787');
    expect(onlineServer(q(''), { protocol: 'https:', hostname: 'box.test' }, { dev: true }).url).toBe('wss://box.test:8787');
  });
});

describe('a link cannot choose the server (D69)', () => {
  it('?server= is honoured in development', () => {
    expect(onlineServer(q('server=ws://localhost:8795'), here, { dev: true })).toEqual({ url: 'ws://localhost:8795', ignored: false });
    expect(onlineServer(q('server=ws://localhost:8795'), here, { dev: true, server: A }).url).toBe('ws://localhost:8795');
  });

  it('in a production build it is ignored, and that is said, unless the build lists it', () => {
    expect(onlineServer(q('room=K7QF&server=wss://evil.example.net'), here, { dev: false, server: A })).toEqual({ url: A, ignored: true });
    expect(onlineServer(q('server=wss://evil.example.net'), here, { dev: false })).toEqual({ url: null, ignored: true });
    expect(onlineServer(q(`server=${B}`), here, { dev: false, server: A, servers: `wss://other.example.com, ${B}` })).toEqual({ url: B, ignored: false });
    // (the build's own server, named: itself)
    expect(onlineServer(q(`server=${A}`), here, { dev: false, server: A })).toEqual({ url: A, ignored: false });
    // (a listed host on another port, or a longer name that starts the same, is not listed)
    expect(onlineServer(q('server=wss://test.example.com:9999'), here, { dev: false, server: A, servers: B }).ignored).toBe(true);
    expect(onlineServer(q('server=wss://play.example.com.evil.net'), here, { dev: false, server: A }).ignored).toBe(true);
  });

  it('what is not a WebSocket address is never used, in development either', () => {
    for (const bad of ['javascript:alert(1)', 'http://localhost:8795', 'localhost:8795', '']) {
      const r = onlineServer(q(`server=${encodeURIComponent(bad)}`), here, { dev: true });
      expect(r).toEqual({ url: 'ws://localhost:8787', ignored: true });
    }
  });
});

describe("a server's origin", () => {
  it('is the same for its WebSocket and its HTTP addresses, whatever follows the host', () => {
    expect(originOf('ws://localhost:8787')).toBe('http://localhost:8787');
    expect(originOf('http://localhost:8787/api/me')).toBe('http://localhost:8787');
    expect(originOf('wss://Play.Example.com/room?x=1')).toBe('https://play.example.com');
    expect(originOf('https://play.example.com')).toBe('https://play.example.com');
    expect(originOf('ws://localhost:8787')).not.toBe(originOf('ws://localhost:8795'));
    expect(originOf('ws://localhost:8787')).not.toBe(originOf('wss://localhost:8787'));
    expect(originOf('nonsense')).toBe('');
  });
});

describe('sessions are kept by server (D69)', () => {
  it('a token kept under one server is never given for another', () => {
    const s = new Sessions(kept());
    s.keep(A, TOKEN);
    expect(s.token(A)).toBe(TOKEN);
    // (the same server by its HTTP address: the calls' bearer)
    expect(s.token('https://play.example.com/api/me')).toBe(TOKEN);
    expect(s.token(B)).toBeNull();
    expect(s.token('ws://play.example.com')).toBeNull();
    expect(s.token('wss://play.example.com:444')).toBeNull();
    expect(s.token(null)).toBeNull();
    expect(s.token('nonsense')).toBeNull();
  });

  it('each server has its own; signing out of one leaves the other', () => {
    const s = new Sessions(kept());
    s.keep(A, TOKEN);
    s.keep(B, `${TOKEN}B`);
    expect(s.token(B)).toBe(`${TOKEN}B`);
    s.keep(A, null);
    expect(s.token(A)).toBeNull();
    expect(s.token(B)).toBe(`${TOKEN}B`);
  });

  it('with no server there is nothing to keep, and what is kept badly is not read', () => {
    const k = kept({ sessions: { 'https://play.example.com': 12, nonsense: TOKEN, 'https://ok.example.com': TOKEN, 'https://bad.example.com': 'has spaces in it' } });
    const s = new Sessions(k);
    s.keep(null, TOKEN);
    expect(s.token(A)).toBeNull();
    expect(s.token('wss://ok.example.com')).toBe(TOKEN);
    expect(s.token('wss://bad.example.com')).toBeNull();
    expect(new Sessions(kept({ sessions: 'nonsense' })).token(A)).toBeNull();
  });

  it("today's one kept session moves under the build's own server, once, and is deleted", () => {
    const k = kept({ session: TOKEN });
    const s = new Sessions(k);
    s.moveOld(A);
    expect(s.token(A)).toBe(TOKEN);
    expect(s.token(B)).toBeNull();
    expect(k.all.session).toBeNull();
    // (again: nothing more to move; a session signed in since is not overwritten)
    s.keep(A, `${TOKEN}2`);
    k.all.session = TOKEN;
    s.moveOld(A);
    expect(s.token(A)).toBe(`${TOKEN}2`);
    expect(k.all.session).toBeNull();
  });

  it('a build with no server drops the old session', () => {
    const k = kept({ session: TOKEN });
    const s = new Sessions(k);
    s.moveOld(null);
    expect(k.all.session).toBeNull();
    expect(k.all.sessions).toBeUndefined();
  });
});

describe('a sign-in that leaves the page (Discord, D69)', () => {
  it('its session is kept under the server it began with, and only there', () => {
    const t = tab();
    const s = new Sessions(kept());
    beginSignIn(t, B);
    expect(endSignIn(t, s, TOKEN)).toBe(true);
    expect(s.token(B)).toBe(TOKEN);
    expect(s.token(A)).toBeNull();
    // (used once)
    expect(endSignIn(t, s, `${TOKEN}2`)).toBe(false);
    expect(s.token(B)).toBe(TOKEN);
  });

  it('a #session= with no sign-in remembered is dropped', () => {
    const s = new Sessions(kept());
    expect(endSignIn(tab(), s, TOKEN)).toBe(false);
    expect(s.token(A)).toBeNull();
    const t = tab();
    t.setItem('online:signin', 'nonsense');
    expect(endSignIn(t, s, TOKEN)).toBe(false);
  });
});

describe('seats and the way back', () => {
  it("a seat's token is kept by server and room", () => {
    expect(seatKey('ws://localhost:8787', 'K7QF')).not.toBe(seatKey('ws://localhost:8795', 'K7QF'));
    expect(seatKey('ws://localhost:8787', 'K7QF')).not.toBe(seatKey('ws://localhost:8787', 'K7QG'));
    expect(seatKey('ws://localhost:8787', 'K7QF')).toBe(seatKey('http://localhost:8787', 'K7QF'));
  });

  it('a page that left a room lands on the online side once, with its line', () => {
    const t = tab();
    expect(takeReturn(t)).toBeNull();
    markReturn(t, 'That room is full.');
    expect(takeReturn(t)).toEqual({ note: 'That room is full.' });
    expect(takeReturn(t)).toBeNull();
    markReturn(t);
    expect(takeReturn(t)).toEqual({ note: '' });
    t.setItem('online:return', 'not json');
    expect(takeReturn(t)).toEqual({ note: '' });
  });
});

describe('what a failure says (§12)', () => {
  it("the room server's words become the player's", () => {
    expect(failureText('no room ZZZZ')).toBe('No room with that code. It may have started or closed.');
    expect(failureText('room K7QF is full')).toBe('That room is full.');
    expect(failureText('a ranked room needs an account with its email confirmed')).toBe('Ranked needs an account with a confirmed email.');
    expect(failureText('no room server at ws://localhost:8795')).toBe('The game server does not answer.');
    expect(failureText('the room server did not answer')).toBe('The game server does not answer.');
    expect(failureText('not understood (protocol 1)')).toBe('The game was updated. Reload to play online.');
    expect(failureText('this room cannot start: no map')).toBe('This match could not be made.');
    expect(failureText('something else')).toBe('something else.');
  });
});
