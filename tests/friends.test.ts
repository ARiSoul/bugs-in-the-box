import { describe, expect, it } from 'vitest';
import type { Answer } from '../src/net/account';
import type { RoomRow } from '../src/net/protocol2';
import { EMAIL_SENT, NO_SUCH_NAME, SOCIAL, type FriendsData, type Presence } from '../src/net/social';
import { Social } from '../src/online/finding';
import { friendsLabel, Friends, inviteLine, inviteWord, joinCode, presenceLine, type FriendsRemote } from '../src/online/friends';
import { failText } from '../src/online/texts';

function kept(): { get<T>(key: string): T | undefined; set(key: string, value: unknown): void; all: Map<string, unknown> } {
  const all = new Map<string, unknown>();
  return { all, get: <T>(key: string) => all.get(key) as T | undefined, set: (key, value) => void all.set(key, value) };
}

const ok = <T>(value: T): Promise<Answer<T>> => Promise.resolve({ ok: true, value });
const no = (why: string): Promise<Answer<never>> => Promise.resolve({ ok: false, why });

/** A server of friends, as far as the game's side asks it: what it holds, and every call made. */
function remote(start: Partial<FriendsData> = {}): FriendsRemote & { data: FriendsData; calls: string[]; signedIn: boolean; accounts: string[] } {
  const r = {
    signedIn: true,
    accounts: ['Rui', 'Eva', 'Zed'],
    calls: [] as string[],
    data: { friends: [], incoming: [], outgoing: [], blocked: [], prefs: { offline: false, invites: 'friends' }, ...start } as FriendsData,
    friends: () => {
      r.calls.push('friends');
      return r.signedIn ? ok(r.data) : no('not signed in');
    },
    friendRequest: (to: string) => {
      r.calls.push(`request ${to}`);
      if (to.includes('@')) {
        const id = 50 + r.data.outgoing.length;
        r.data = { ...r.data, outgoing: [...r.data.outgoing, { id, byEmail: true }] };
        return ok({ id, message: EMAIL_SENT });
      }
      if (!r.accounts.includes(to)) return no(NO_SUCH_NAME);
      r.data = { ...r.data, outgoing: [...r.data.outgoing, { id: 9, name: to, byEmail: false }] };
      return ok({ id: 9, message: 'Request sent.' });
    },
    friendAnswer: (id: number, how: string) => {
      r.calls.push(`answer ${id} ${how}`);
      const q = r.data.incoming.find((i) => i.id === id);
      if (!q) return no('No such request.');
      r.data = { ...r.data, incoming: r.data.incoming.filter((i) => i.id !== id), friends: how === 'accept' ? [...r.data.friends, { id: 70, name: q.name, presence: { status: 'online' } }] : r.data.friends };
      return ok({});
    },
    friendCancel: (id: number) => {
      r.calls.push(`cancel ${id}`);
      if (!r.data.outgoing.some((o) => o.id === id)) return no('No such request.');
      r.data = { ...r.data, outgoing: r.data.outgoing.filter((o) => o.id !== id) };
      return ok({});
    },
    friendRemove: (name: string) => {
      r.calls.push(`remove ${name}`);
      if (!r.data.friends.some((f) => f.name === name)) return no('No friend with that name.');
      r.data = { ...r.data, friends: r.data.friends.filter((f) => f.name !== name) };
      return ok({});
    },
    block: (name: string, on: boolean) => {
      r.calls.push(`block ${name} ${on}`);
      if (!r.accounts.includes(name)) return no(NO_SUCH_NAME);
      r.data = { ...r.data, blocked: on ? [name, ...r.data.blocked] : r.data.blocked.filter((b) => b !== name), friends: r.data.friends.filter((f) => f.name !== name) };
      return ok({ blocked: [...r.data.blocked] });
    },
    importBlocks: (names: readonly string[]) => {
      r.calls.push(`import ${names.join()}`);
      r.data = { ...r.data, blocked: [...names.filter((n) => r.accounts.includes(n)), ...r.data.blocked] };
      return ok({ blocked: [...r.data.blocked] });
    },
    report: (name: string, reason: string, room: string, match: number | null) => {
      r.calls.push(`report ${name} ${reason} ${room} ${match}`);
      return ok({});
    },
    savePrefs: (p: { offline?: boolean; invites?: 'friends' | 'nobody' }) => {
      r.calls.push('prefs');
      r.data = { ...r.data, prefs: { ...r.data.prefs, ...p } };
      return ok({ prefs: r.data.prefs });
    },
  };
  return r;
}

const ROW: RoomRow = { code: 'K7QF', host: { name: 'Rui' }, scenario: 'desk', mode: 'ffa', players: [1, 2], computers: 0, bugs: 3, turnSeconds: 30, ranked: false, since: 0 };
const map = (id: string): string => (id === 'desk' ? 'Desk' : 'Tower Case');

describe("friends, on the game's side", () => {
  it('says how a friend stands, in days and never hours; a room is joined only where its code was told', () => {
    const lines = ([{ status: 'offline', days: null }, { status: 'offline', days: 0 }, { status: 'offline', days: 1 }, { status: 'offline', days: 3 }, { status: 'online' }, { status: 'lobby', scenario: 'pc-case', players: [1, 2] }, { status: 'match', ranked: false, scenario: 'desk' }, { status: 'match', ranked: true, scenario: 'desk' }] as Presence[]).map((p) => presenceLine(p, map));
    expect(lines).toEqual(['Offline', 'Last online today', 'Last online 1 day ago', 'Last online 3 days ago', 'In the menus', 'In a lobby · Tower Case · 1/2', 'In a match · Casual · Desk', 'In a match · Ranked · Desk']);
    expect([joinCode({ status: 'lobby', scenario: 'desk', players: [1, 2] }), joinCode({ status: 'lobby', scenario: 'desk', players: [1, 2], code: 'K7QF' }), joinCode({ status: 'online' })]).toEqual(['', 'K7QF', '']);
    expect([friendsLabel(0), friendsLabel(2)]).toEqual(['Friends', 'Friends · 2']);
    expect((['sent', 'seen', 'joined', 'expired'] as const).map(inviteWord)).toEqual(['invite sent', 'invite seen', 'joined', 'invite expired']);
    expect(inviteLine({ from: 'Rui', room: ROW }, map)).toBe('Rui invites you: Desk · Casual · 1/2 players · 3 bugs a team');
  });

  it('holds what the server said, follows presence as the connection tells it, and forgets it all when signed out', async () => {
    const r = remote({ friends: [{ id: 1, name: 'rui', presence: { status: 'offline', days: 2 } }, { id: 2, name: 'Eva', presence: { status: 'online' } }, { id: 3, name: 'Ana', presence: { status: 'online' } }], incoming: [{ id: 5, name: 'Zed', byEmail: true }] });
    const f = new Friends(r, kept(), new Social(kept()));
    let told = 0;
    f.watch(() => told++);
    expect([f.data, f.pending, f.online]).toEqual([null, 0, []]);
    await f.load();
    expect([f.online.map((q) => q.name), f.offline.map((q) => q.name), f.pending]).toEqual([['Ana', 'Eva'], ['rui'], 1]);
    expect([f.friend('RUI')?.id, f.friend('Nobody')]).toEqual([1, undefined]);
    const before = told;
    expect(f.hear({ t: 'presence', friend: 1, p: { status: 'lobby', scenario: 'desk', players: [1, 2], code: 'K7QF' } })).toBe(true);
    expect([f.online.map((q) => q.name), joinCode(f.friend('rui')?.presence ?? { status: 'online' }), told]).toEqual([['Ana', 'Eva', 'rui'], 'K7QF', before + 1]);
    // (a message that is not the friends' is not taken)
    expect(f.hear({ t: 'ping', n: 1 })).toBe(false);
    // (a nudge: the page is asked for again)
    r.data = { ...r.data, incoming: [] };
    expect(f.hear({ t: 'social', what: 'request' })).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(f.pending).toBe(0);
    r.signedIn = false;
    await f.load();
    expect([f.data, f.online, f.invites]).toEqual([null, [], []]);
  });

  it('a request by email keeps the typed email on this device, by the request, and shows no name for it', async () => {
    const r = remote();
    const k = kept();
    const f = new Friends(r, k, new Social(kept()));
    await f.load();
    expect(await f.add('  ')).toEqual({ ok: false, text: 'An account name, or an email.' });
    expect(await f.add('who@example.com')).toEqual({ ok: true, text: EMAIL_SENT });
    expect(await f.add('Rui')).toEqual({ ok: true, text: 'Request sent.' });
    expect(await f.add('Nobody')).toEqual({ ok: false, text: NO_SUCH_NAME });
    expect(f.outgoing).toEqual([{ id: 50, to: 'who@example.com', byEmail: true }, { id: 9, to: 'Rui', byEmail: false }]);
    expect([f.asked_('rui'), f.asked_('Eva')]).toEqual([true, false]);
    // (another device, or the email forgotten: only that it was by email)
    expect(new Friends(r, kept(), new Social(kept())).outgoing).toEqual([]);
    const other = new Friends(r, kept(), new Social(kept()));
    await other.load();
    expect(other.outgoing[0]).toEqual({ id: 50, to: 'an email address', byEmail: true });
    // (a request that waits no more does not keep its email)
    r.data = { ...r.data, outgoing: [] };
    await f.load();
    await f.add('new@example.com');
    expect(k.get('requestEmails')).toEqual({ '50': 'new@example.com' });
  });

  it('answers requests, and blocks: an account by the server, a guest (no such account) on this client for the visit', async () => {
    const r = remote({ incoming: [{ id: 5, name: 'Zed', byEmail: false }], friends: [{ id: 1, name: 'Rui', presence: { status: 'online' } }] });
    const told: string[][] = [];
    const social = new Social(kept(), (names) => told.push([...names]));
    const f = new Friends(r, kept(), social);
    await f.load();
    expect(await f.answer(5, 'accept')).toBe('');
    expect(f.online.map((q) => q.name)).toEqual(['Rui', 'Zed']);
    expect(await f.answer(5, 'accept')).toBe('No such request.');
    // ---- an account: the server's, and the friendship goes with it
    expect(await f.block('Rui', true)).toContain('Rui is blocked');
    expect([f.blocked('rui'), social.hears('Rui'), f.friend('Rui'), social.blocks, f.blocks]).toEqual([true, false, undefined, [], ['Rui']]);
    // ---- a guest: this client's, told to the connection
    expect(await f.block('A Guest', true)).toContain('A Guest is blocked');
    expect([f.blocked('a guest'), social.blocks, told[told.length - 1], f.blocks]).toEqual([true, ['A Guest'], ['A Guest'], ['Rui', 'A Guest']]);
    expect(await f.block('A Guest', false)).toBe('A Guest is not blocked any more.');
    expect(await f.block('Rui', false)).toBe('Rui is not blocked any more.');
    expect([f.blocked('Rui'), f.blocked('A Guest'), f.blocks]).toEqual([false, false, []]);
    // ---- a guest of this client blocks without the server
    r.signedIn = false;
    r.calls.length = 0;
    await f.block('Eva', true);
    expect([r.calls, social.blocks]).toEqual([[], ['Eva']]);
  });

  it('takes a request it sent back, and removes a friend: the lists are asked for anew, and each has its line', async () => {
    const r = remote({ friends: [{ id: 1, name: 'Rui', presence: { status: 'online' } }], incoming: [], outgoing: [{ id: 9, name: 'Eva', byEmail: false }], blocked: [], prefs: { offline: false, invites: 'friends' } });
    const f = new Friends(r, kept(), new Social(kept()));
    await f.load();
    expect(await f.cancel(9)).toBe('Request cancelled.');
    expect(f.outgoing).toEqual([]);
    expect(await f.cancel(9)).toBe('No such request.');
    // (an invite sent to a friend who is then removed: nothing of it stays)
    f.hear({ t: 'invite.state', friend: 1, state: 'sent' });
    expect(await f.remove('Rui')).toBe('Rui is not your friend any more.');
    expect([f.online, f.inviteOf(1)]).toEqual([[], undefined]);
    expect(await f.remove('Rui')).toBe('No friend with that name.');
    expect(r.calls.filter((c) => c.startsWith('cancel') || c.startsWith('remove'))).toEqual(['cancel 9', 'cancel 9', 'remove Rui', 'remove Rui']);
  });

  it('gives the account the blocks an older client kept, once, and keeps them no more', async () => {
    const k = kept();
    k.set('blocks', ['Eva', 'Some Guest']);
    const social = new Social(k);
    expect(social.blocked('eva')).toBe(true);
    const r = remote();
    const f = new Friends(r, kept(), social);
    await f.load();
    expect(r.calls).toEqual(['friends', 'import Eva,Some Guest']);
    expect([f.data?.blocked, social.accountBlocks, social.blocks, k.get('blocks')]).toEqual([['Eva'], ['Eva'], ['Some Guest'], []]);
    await f.load();
    expect(r.calls.filter((c) => c.startsWith('import'))).toHaveLength(1);
    // (the next visit starts with none of them on this client)
    expect(new Social(k).blocks).toEqual([]);
  });

  it('keeps the invites that came in till they are answered or over, and how each sent one stands', async () => {
    const r = remote({ friends: [{ id: 1, name: 'Rui', presence: { status: 'online' } }] });
    const f = new Friends(r, kept(), new Social(kept()));
    await f.load();
    f.hear({ t: 'invite', from: { name: 'Rui' }, code: 'K7QF', room: ROW, until: 120_000 });
    f.hear({ t: 'invite', from: { name: 'Rui' }, code: 'K7QF', room: ROW, until: 150_000 });
    expect([f.invites.length, f.invites[0].until, f.pending]).toEqual([1, 150_000, 1]);
    expect([f.sweep(100_000), f.invites.length, f.sweep(150_000), f.invites.length]).toEqual([false, 1, true, 0]);
    f.hear({ t: 'invite', from: { name: 'Rui' }, code: 'K7QF', room: ROW, until: 400_000 });
    f.dropInvite('K7QF');
    expect(f.invites).toEqual([]);
    expect(f.inviteOf(1)).toBeUndefined();
    for (const state of ['sent', 'seen', 'expired'] as const) {
      f.hear({ t: 'invite.state', friend: 1, state });
      expect(f.inviteOf(1)).toBe(state);
    }
    // (taken: `joined` while the friend is in the room; once it is not, the invite is over and it may be asked again)
    f.hear({ t: 'invite.state', friend: 1, state: 'joined' });
    expect(f.inviteOf(1)).toBe('joined');
    f.notHere(1);
    expect(f.inviteOf(1)).toBeUndefined();
    f.hear({ t: 'invite.state', friend: 1, state: 'sent' });
    f.notHere(1);
    expect(f.inviteOf(1)).toBe('sent');
    // (no friend any more: nothing of its invite stays)
    await f.block('Rui', true);
    expect(f.inviteOf(1)).toBeUndefined();
  });

  it('keeps the accounts met in the last matches as recent players: each once, not the friends, not the blocked', async () => {
    const r = remote({ friends: [{ id: 1, name: 'Rui', presence: { status: 'online' } }] });
    const k = kept();
    const f = new Friends(r, k, new Social(kept()));
    await f.load();
    f.met([]);
    f.met(['Rui', 'Eva']);
    f.met(['Zed']);
    f.met(['eva', 'Zed']);
    expect(f.recent).toEqual(['eva', 'Zed']);
    await f.block('Zed', true);
    expect(f.recent).toEqual(['eva']);
    for (let i = 0; i < SOCIAL.recentMatches; i++) f.met([`P${i}`]);
    expect([f.recent.length, f.recent.includes('eva'), (k.get('recentPlayers') as unknown[]).length]).toEqual([SOCIAL.recentMatches, false, SOCIAL.recentMatches]);
    // (what is kept is not trusted to be lists of names)
    k.set('recentPlayers', [['Ana'], 'x', [1]]);
    expect(f.recent).toEqual(['Ana']);
  });

  it('reports with a reason, where it happened; changes what the account chose', async () => {
    const r = remote();
    const f = new Friends(r, kept(), new Social(kept()));
    await f.load();
    expect(await f.report('Rui', 'stalling', 'K7QF', 12)).toBe('Your report of Rui was sent.');
    expect(r.calls[r.calls.length - 1]).toBe('report Rui stalling K7QF 12');
    expect(await f.setPrefs({ offline: true })).toBe('');
    expect(f.data?.prefs).toEqual({ offline: true, invites: 'friends' });
  });

  it('the refusals of this phase have words', () => {
    for (const code of ['guest', 'no-invites', 'not-friend', 'invite-fast', 'invite-limit']) expect(failText(code), code).not.toBe('That could not be done.');
  });
});
