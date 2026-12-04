import { describe, expect, it } from 'vitest';
import { CHAT_LINES } from '../src/net/chat';
import type { ToClient2Of } from '../src/net/protocol2';
import { SOCIAL, type Presence } from '../src/net/social';
import type { User } from '../server/store';
import { Client, idle, makeRoom, world, type World } from './helpers/online';

const MINUTE = 60_000;
let guests = 0;
/** A client that said who it is: an account of the world (by its place), or a guest by its name. */
function hi(w: World, who: number | string): Client {
  const c = new Client(w);
  expect(c.hello(typeof who === 'number' ? { session: w.sessions[who] } : { guest: { key: `f${(++guests).toString(16).padStart(31, '0')}`, name: who } })).toBe('ok');
  return c;
}
/** Two accounts of the world are friends: the friendship's id. */
const friends = (w: World, a: number, b: number): number => w.store.addFriend(w.users[a].id, w.users[b].id, 1);
const of = <T extends 'presence' | 'invite' | 'invite.state' | 'social' | 'rooms' | 'said'>(c: Client, t: T): ToClient2Of<T>[] => {
  c.read();
  return c.got.filter((m): m is ToClient2Of<T> => m.t === t);
};
/** How a client was last told a friend stands (null: never told). */
const told = (c: Client, friend: number): Presence | null => of(c, 'presence').filter((m) => m.friend === friend).at(-1)?.p ?? null;
const prefs = (w: World, user: User, p: Record<string, unknown>): void => void w.online.social.setPrefs(user, p);

describe('presence (§7.2): to friends only', () => {
  it('a friend is told how a friend stands: in the menus, in a lobby (the code only where it may join), in a match', () => {
    const w = world('Ana', 'Rui', 'Eva');
    const f = friends(w, 0, 1);
    const [a, e] = [hi(w, 0), hi(w, 2)];
    idle(w, [a, e], 2000);
    // (offline when first looked at: not told; the account's own list says it)
    expect(of(a, 'presence')).toEqual([]);
    const b = hi(w, 1);
    idle(w, [a, b, e], 1100);
    expect(told(a, f)).toEqual({ status: 'online' });
    expect(told(b, f)).toEqual({ status: 'online' });
    // (never to one who is not a friend)
    expect(of(e, 'presence')).toEqual([]);
    const code = makeRoom(b);
    idle(w, [a, b, e], 6000);
    expect(told(a, f)).toEqual({ status: 'lobby', scenario: 'microwave', players: [1, 2], code });
    // (a private room: where it is, but no way in from there)
    expect(b.ask({ t: 'lobby.visibility', visibility: 'private' })).toBe('ok');
    idle(w, [a, b, e], 6000);
    expect(told(a, f)).toEqual({ status: 'lobby', scenario: 'microwave', players: [1, 2] });
    // (a room for friends: its host's friends may join from the host)
    expect(b.ask({ t: 'lobby.visibility', visibility: 'friends' })).toBe('ok');
    idle(w, [a, b, e], 6000);
    expect(told(a, f)).toEqual({ status: 'lobby', scenario: 'microwave', players: [1, 2], code });
    expect(w.online.listed()).toEqual([]);
    expect(a.ask({ t: 'room.join', code })).toBe('ok');
    idle(w, [a, b, e], 6000);
    // (in a `friends` room, only its host is a way in: the other member is not)
    expect(told(b, f)).toEqual({ status: 'lobby', scenario: 'microwave', players: [2, 2] });
    expect(a.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    expect(b.ask({ t: 'lobby.start' })).toBe('ok');
    idle(w, [a, b, e], 9000);
    expect(told(a, f)).toEqual({ status: 'match', ranked: false, scenario: 'microwave' });
    expect(of(e, 'presence')).toEqual([]);
    // (nothing of it holds an email, or an account's id)
    expect(JSON.stringify([...of(a, 'presence'), ...of(b, 'presence')])).not.toMatch(/@|"(user|id|name)"/);
  });

  it('only when it changes, and at most once each 5 s a friend', () => {
    const w = world('Ana', 'Rui');
    const f = friends(w, 0, 1);
    const [a, b] = [hi(w, 0), hi(w, 1)];
    idle(w, [a, b], 1100);
    expect(of(a, 'presence').length).toBe(1);
    idle(w, [a, b], 60_000);
    expect(of(a, 'presence').length).toBe(1);
    // (three changes within the 5 s: the first told at once it may be, then the last one)
    makeRoom(b);
    w.wait(1000);
    expect(b.ask({ t: 'room.leave' })).toBe('ok');
    w.wait(1000);
    makeRoom(b, { scenario: 'fridge' });
    w.wait(1500);
    expect(of(a, 'presence').length).toBe(2);
    idle(w, [a, b], 5000);
    const all = of(a, 'presence').map((m) => m.p);
    expect(all.length).toBe(3);
    expect(all[2]).toMatchObject({ status: 'lobby', scenario: 'fridge' });
    expect(told(a, f)).toMatchObject({ status: 'lobby' });
  });

  it('a connection lost is not "offline" for 10 s; then it is, with the days since, never the hour', () => {
    const w = world('Ana', 'Rui');
    const f = friends(w, 0, 1);
    const [a, b] = [hi(w, 0), hi(w, 1)];
    idle(w, [a, b], 1100);
    b.drop();
    idle(w, [a], 8000);
    expect(told(a, f)).toEqual({ status: 'online' });
    // (back within the 10 s: nothing was ever said)
    b.again();
    expect(b.hello({ session: w.sessions[1] })).toBe('ok');
    idle(w, [a, b], 12_000);
    expect(of(a, 'presence').length).toBe(1);
    b.drop();
    idle(w, [a], 12_000);
    expect(told(a, f)).toEqual({ status: 'offline', days: 0 });
    // (three days go by, the client answering the server's pings)
    for (let k = 0; k < 3 * 24 * 120; k++) {
      w.time.now += 30_000;
      a.tell({ t: 'pong' });
      w.online.pulse(w.time.now);
    }
    idle(w, [a], 6000);
    expect(told(a, f)).toEqual({ status: 'offline', days: 3 });
    expect(w.online.social.page(w.users[0]).friends).toEqual([{ id: f, name: 'Rui', presence: { status: 'offline', days: 3 } }]);
  });

  it('Appear offline: friends see Offline, in the pushed word and in their list; taken back, they see it as it is', () => {
    const w = world('Ana', 'Rui');
    const f = friends(w, 0, 1);
    prefs(w, w.users[1], { offline: true });
    const [a, b] = [hi(w, 0), hi(w, 1)];
    makeRoom(b);
    idle(w, [a, b], 7000);
    expect(of(a, 'presence')).toEqual([]);
    expect(w.online.social.page(w.users[0]).friends[0].presence).toEqual({ status: 'offline', days: 0 });
    // (its public room is not put first for its friend either: that would say it is there)
    prefs(w, w.users[1], { offline: false });
    idle(w, [a, b], 7000);
    expect(told(a, f)).toMatchObject({ status: 'lobby' });
    prefs(w, w.users[1], { offline: true });
    idle(w, [a, b], 7000);
    expect(told(a, f)).toEqual({ status: 'offline', days: 0 });
  });

  it('never when blocked, either way: the block ends the friendship, and nothing more is told to either', () => {
    for (const blocker of [0, 1]) {
      const w = world('Ana', 'Rui');
      const f = friends(w, 0, 1);
      const [a, b] = [hi(w, 0), hi(w, 1)];
      idle(w, [a, b], 1100);
      expect(told(a, f)).toEqual({ status: 'online' });
      expect(w.online.social.block(w.users[blocker], w.users[1 - blocker].name, true).ok).toBe(true);
      const had = [of(a, 'presence').length, of(b, 'presence').length];
      makeRoom(b);
      makeRoom(a);
      idle(w, [a, b], 20_000);
      expect([of(a, 'presence').length, of(b, 'presence').length]).toEqual(had);
      // (and the one blocked was told nothing at all of it)
      expect(of(blocker === 0 ? b : a, 'social')).toEqual([]);
      expect(w.online.social.page(w.users[1 - blocker])).toMatchObject({ friends: [], blocked: [] });
    }
  });

  it('an account is told its own lists changed, and nothing else; a guest has no part in any of it', () => {
    const w = world('Ana', 'Rui');
    const [a, b, g] = [hi(w, 0), hi(w, 1), hi(w, 'Zed')];
    const sent = w.online.social.request(w.users[0], 'Rui');
    expect(sent.ok).toBe(true);
    expect(of(b, 'social')).toEqual([{ t: 'social', what: 'request' }]);
    expect(of(a, 'social')).toEqual([]);
    const id = (sent.ok ? sent.body.id : 0) as number;
    expect(w.online.social.answer(w.users[1], id, 'accept').ok).toBe(true);
    expect(of(a, 'social')).toEqual([{ t: 'social', what: 'friends' }]);
    idle(w, [a, b, g], 7000);
    expect(of(g, 'presence').length + of(g, 'social').length).toBe(0);
  });
});

describe('invites (§7.3)', () => {
  const pair = (visibility = 'private'): { w: World; a: Client; b: Client; f: number; code: string } => {
    const w = world('Ana', 'Rui', 'Eva');
    const f = friends(w, 0, 1);
    const [a, b] = [hi(w, 0), hi(w, 1)];
    const code = makeRoom(a, {}, { visibility });
    return { w, a, b, f, code };
  };
  const states = (c: Client): string[] => of(c, 'invite.state').map((m) => m.state);

  it('to a friend, from the lobby: the room\'s code and summary for two minutes; sent, seen, joined', () => {
    const { w, a, b, f, code } = pair();
    expect(a.ask({ t: 'lobby.invite', user: 'Rui' })).toBe('ok');
    const got = of(b, 'invite');
    expect(got).toEqual([{ t: 'invite', from: { name: 'Ana' }, code, room: { code, host: { name: 'Ana' }, scenario: 'microwave', mode: 'ffa', players: [1, 2], computers: 0, bugs: 1, turnSeconds: 15, ranked: false, since: expect.any(Number) }, until: w.time.now + SOCIAL.inviteMs }]);
    expect(of(a, 'invite.state')).toEqual([{ t: 'invite.state', friend: f, state: 'sent' }]);
    expect(b.ask({ t: 'invite.seen', code, how: 'seen' })).toBe('ok');
    expect(states(a)).toEqual(['sent', 'seen']);
    // (a private room needs nothing more than its code)
    expect(b.ask({ t: 'room.join', code })).toBe('ok');
    expect(states(a)).toEqual(['sent', 'seen', 'joined']);
    idle(w, [a, b], 3 * MINUTE);
    expect(states(a)).toEqual(['sent', 'seen', 'joined']);
  });

  it('dismissed shows as expired; so does one nobody answered in two minutes, and one whose room started', () => {
    const { w, a, b, code } = pair();
    expect(a.ask({ t: 'lobby.invite', user: 'Rui' })).toBe('ok');
    expect(b.ask({ t: 'invite.seen', code, how: 'dismissed' })).toBe('ok');
    expect(states(a)).toEqual(['sent', 'expired']);
    idle(w, [a, b], SOCIAL.inviteAgainMs);
    expect(a.ask({ t: 'lobby.invite', user: 'Rui' })).toBe('ok');
    idle(w, [a, b], SOCIAL.inviteMs - 5000);
    expect(states(a)).toEqual(['sent', 'expired', 'sent']);
    idle(w, [a, b], 6000);
    expect(states(a)).toEqual(['sent', 'expired', 'sent', 'expired']);
    // (seen too late: nothing comes of it)
    expect(b.ask({ t: 'invite.seen', code, how: 'seen' })).toBe('ok');
    expect(states(a).length).toBe(4);
    // (the room starts: against the computer here)
    expect(a.ask({ t: 'lobby.invite', user: 'Rui' })).toBe('ok');
    expect(a.ask({ t: 'lobby.slot', slot: 1, set: { computer: 'easy' } })).toBe('ok');
    expect(a.ask({ t: 'lobby.start' })).toBe('ok');
    idle(w, [a, b], 5000);
    expect(states(a).slice(4)).toEqual(['sent', 'expired']);
  });

  it('the same answer whether the friend is there, appears offline, is gone, or takes no invites', () => {
    const { w, a, b, f } = pair();
    const eva = friends(w, 0, 2);
    // (Eva is not connected at all; Rui takes none)
    prefs(w, w.users[1], { invites: 'nobody' });
    expect(a.ask({ t: 'lobby.invite', user: 'Eva' })).toBe('ok');
    expect(a.ask({ t: 'lobby.invite', user: 'Rui' })).toBe('ok');
    expect(of(a, 'invite.state')).toEqual([
      { t: 'invite.state', friend: eva, state: 'sent' },
      { t: 'invite.state', friend: f, state: 'sent' },
    ]);
    expect(of(b, 'invite')).toEqual([]);
    idle(w, [a, b], SOCIAL.inviteMs + 1000);
    expect(states(a)).toEqual(['sent', 'sent', 'expired', 'expired']);
    // (appearing offline does not stop an invite)
    prefs(w, w.users[1], { invites: 'friends', offline: true });
    expect(a.ask({ t: 'lobby.invite', user: 'Rui' })).toBe('ok');
    expect(of(b, 'invite').length).toBe(1);
  });

  it('of one who appears offline the inviter is told neither "seen" nor an early "expired": sent, then expired at its time', () => {
    const { w, a, b, code } = pair();
    prefs(w, w.users[1], { offline: true });
    expect(a.ask({ t: 'lobby.invite', user: 'Rui' })).toBe('ok');
    expect(of(b, 'invite').length).toBe(1);
    expect(b.ask({ t: 'invite.seen', code, how: 'seen' })).toBe('ok');
    expect(b.ask({ t: 'invite.seen', code, how: 'dismissed' })).toBe('ok');
    idle(w, [a, b], SOCIAL.inviteMs - 5000);
    expect(states(a)).toEqual(['sent']);
    idle(w, [a, b], 6000);
    expect(states(a)).toEqual(['sent', 'expired']);
  });

  it('only an account, only in a lobby, only a friend, only if the host lets players invite', () => {
    const { w, a, b, code } = pair('public');
    const [e, g] = [hi(w, 2), hi(w, 'Zed')];
    expect(a.ask({ t: 'lobby.invite', user: 'Eva' })).toBe('not-friend');
    expect(a.ask({ t: 'lobby.invite', user: 'Nobody' })).toBe('not-friend');
    expect(b.ask({ t: 'lobby.invite', user: 'Ana' })).toBe('not-member');
    expect(g.ask({ t: 'room.join', code })).toBe('ok');
    expect(g.ask({ t: 'lobby.invite', user: 'Rui' })).toBe('guest');
    expect(g.ask({ t: 'room.leave' })).toBe('ok');
    // (a member who is not the host: while the host lets players invite)
    friends(w, 1, 2);
    expect(b.ask({ t: 'room.join', code })).toBe('ok');
    expect(a.ask({ t: 'lobby.visibility', invites: false })).toBe('ok');
    expect(b.ask({ t: 'lobby.invite', user: 'Eva' })).toBe('no-invites');
    expect(a.ask({ t: 'lobby.visibility', invites: true })).toBe('ok');
    expect(b.ask({ t: 'lobby.invite', user: 'Eva' })).toBe('ok');
    expect(of(e, 'invite').map((m) => [m.from.name, m.code])).toEqual([['Rui', code]]);
    // (one who was blocked meanwhile is a friend no more)
    w.online.social.block(w.users[2], 'Rui', true);
    idle(w, [a, b, e], SOCIAL.inviteAgainMs);
    expect(b.ask({ t: 'lobby.invite', user: 'Eva' })).toBe('not-friend');
  });

  it('one to the same friend for the same room each 30 s; 20 an hour', () => {
    const { w, a, b } = pair();
    expect(a.ask({ t: 'lobby.invite', user: 'Rui' })).toBe('ok');
    expect(a.ask({ t: 'lobby.invite', user: 'Rui' })).toBe('invite-fast');
    idle(w, [a, b], SOCIAL.inviteAgainMs - 2000);
    expect(a.ask({ t: 'lobby.invite', user: 'Rui' })).toBe('invite-fast');
    for (let i = 1; i < SOCIAL.invitesHourly; i++) {
      idle(w, [a, b], SOCIAL.inviteAgainMs);
      expect(a.ask({ t: 'lobby.options', options: { bugs: 1 + (i % 2) } })).toBe('ok');
      expect(a.ask({ t: 'lobby.invite', user: 'Rui' }), String(i)).toBe('ok');
    }
    idle(w, [a, b], SOCIAL.inviteAgainMs);
    expect(a.ask({ t: 'lobby.invite', user: 'Rui' })).toBe('invite-limit');
    expect(of(b, 'invite').length).toBe(SOCIAL.invitesHourly);
  });
});

describe('blocks on the account, in rooms (§7.4)', () => {
  it('Quick Match never puts the two in one room, whoever blocks', () => {
    for (const blocker of [0, 1]) {
      const w = world('Ana', 'Rui');
      w.store.setBlock(w.users[blocker].id, w.users[1 - blocker].id, true, 1);
      const [a, b] = [hi(w, 0), hi(w, 1)];
      expect(a.ask({ t: 'room.quick', ranked: false })).toBe('ok');
      expect(b.ask({ t: 'room.quick', ranked: false })).toBe('ok');
      expect(b.state?.code).not.toBe(a.state?.code);
      // (taken back: the next search lands there)
      w.store.setBlock(w.users[blocker].id, w.users[1 - blocker].id, false, 1);
      const c = hi(w, 'Zed');
      expect(b.ask({ t: 'room.leave' })).toBe('ok');
      expect(c.ask({ t: 'room.quick', ranked: false })).toBe('ok');
      expect(c.state?.code).toBe(a.state?.code);
    }
  });

  it('by its code: into a room where the blocker is only a member; a room the blocker hosts is "full", never "you are blocked"', () => {
    const w = world('Ana', 'Rui', 'Eva');
    w.store.setBlock(w.users[0].id, w.users[1].id, true, 1);
    const [a, b, e] = [hi(w, 0), hi(w, 1), hi(w, 2)];
    const hosted = makeRoom(a, { teams: 3 });
    expect(b.ask({ t: 'room.join', code: hosted })).toBe('room-full');
    expect(b.answers.get(2)).toMatchObject({ t: 'no', code: 'room-full', message: 'that room is full' });
    // (the same words as a room that is full indeed)
    expect(a.ask({ t: 'room.leave' })).toBe('ok');
    const other = makeRoom(e, { teams: 3 });
    expect(a.ask({ t: 'room.join', code: other })).toBe('ok');
    expect(b.ask({ t: 'room.join', code: other })).toBe('ok');
    expect(b.state?.members.map((m) => m.name)).toEqual(['Eva', 'Ana', 'Rui']);
    // (a guest who becomes an account the host blocks keeps out the same way: the join's checks again, D61)
    const g = hi(w, 'Guest9');
    expect(e.ask({ t: 'room.leave' })).toBe('ok');
    a.read();
    expect(a.state?.host).toBe(a.me);
    expect(b.ask({ t: 'room.leave' })).toBe('ok');
    expect(g.ask({ t: 'room.join', code: other })).toBe('ok');
    expect(g.ask({ t: 'identify', session: w.sessions[1] })).toBe('room-full');
  });

  it('quick chat: neither is shown the other\'s lines, whoever blocks; the others are', () => {
    const w = world('Ana', 'Rui', 'Eva');
    w.store.setBlock(w.users[0].id, w.users[1].id, true, 1);
    const [a, b, e] = [hi(w, 0), hi(w, 1), hi(w, 2)];
    const code = makeRoom(e, { teams: 3 });
    expect(a.ask({ t: 'room.join', code })).toBe('ok');
    expect(b.ask({ t: 'room.join', code })).toBe('ok');
    const [hello, gl] = [CHAT_LINES[0].id, CHAT_LINES[1].id];
    expect(a.ask({ t: 'say', line: hello })).toBe('ok');
    w.time.now += 3000;
    expect(b.ask({ t: 'say', line: gl })).toBe('ok');
    const lines = (c: Client): string[] => of(c, 'said').map((m) => m.line);
    expect([lines(a), lines(b), lines(e)]).toEqual([[hello], [gl], [hello, gl]]);
  });
});

describe('rooms for friends (D23) and the list\'s order (§6.3)', () => {
  it('a `friends` room is in no list and not Quick Match\'s; anyone with its code enters', () => {
    const w = world('Ana', 'Rui');
    const [a, b, g] = [hi(w, 0), hi(w, 1), hi(w, 'Zed')];
    const code = makeRoom(a, { teams: 3 }, { visibility: 'friends' });
    expect(a.state?.visibility).toBe('friends');
    expect(w.online.listed()).toEqual([]);
    expect(b.ask({ t: 'room.quick', ranked: false })).toBe('ok');
    expect(b.state?.code).not.toBe(code);
    expect(g.ask({ t: 'room.join', code })).toBe('ok');
  });

  it('the rooms with friends in them come first, for their friends only; not those of a friend who appears offline', () => {
    const w = world('Ana', 'Rui', 'Eva', 'Ivo');
    friends(w, 0, 1);
    const [a, b, e, i] = [hi(w, 0), hi(w, 1), hi(w, 2), hi(w, 3)];
    const [g1, g2] = [hi(w, 'Guest1'), hi(w, 'Guest2')];
    // (Eva's is the fullest, Rui's has the most seats open)
    const full = makeRoom(e, { teams: 3 });
    expect(g1.ask({ t: 'room.join', code: full })).toBe('ok');
    w.time.now += 1000;
    const friendly = makeRoom(b, { teams: 4 });
    void g2;
    idle(w, [a, b, e, i, g1], 2000);
    expect(a.ask({ t: 'rooms.watch', on: true })).toBe('ok');
    expect(i.ask({ t: 'rooms.watch', on: true })).toBe('ok');
    idle(w, [a, b, e, i, g1], 3000);
    expect(of(i, 'rooms').at(-1)?.list.map((r) => r.code)).toEqual([full, friendly]);
    expect(of(a, 'rooms').at(-1)?.list.map((r) => r.code)).toEqual([friendly, full]);
    prefs(w, w.users[1], { offline: true });
    idle(w, [a, b, e, i, g1], 4000);
    expect(of(a, 'rooms').at(-1)?.list.map((r) => r.code)).toEqual([full, friendly]);
  });
});
