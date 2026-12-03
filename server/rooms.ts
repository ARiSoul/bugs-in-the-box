import { randomBytes } from 'node:crypto';
import { TUNING } from '../src/game/tuning';
import type { Results } from './results';
import type { User } from './store';
import { CODE_CHARS, PROTOCOL, readToServer, type RoomListed } from '../src/net/protocol';
import type { Growth } from '../src/game/progress';
import { Room, type Peer } from './room';

/**
 * Every room, by code; what comes in, to the room it is for. (Once named `Lobby`: a lobby is, from now on, only a
 * room's state before its match.)
 */
export class Rooms {
  readonly byCode = new Map<string, Room>();

  constructor(
    /** Where matches go when they end, and who a session is (none: no accounts, no rankings). */
    private readonly results: Results | null = null,
  ) {}
  /** Where each connection sits. */
  private readonly at = new Map<Peer, { room: Room; seat: number }>();

  /** A message from a connection. */
  hear(peer: Peer, raw: string): void {
    const m = readToServer(raw);
    if (!m) return peer.send({ t: 'error', message: `not understood (protocol ${PROTOCOL})` });
    const where = this.at.get(peer);
    if (m.t === 'create') {
      if (where) return peer.send({ t: 'error', message: 'already in a room' });
      const user = this.results?.userOf(m.session, Date.now()) ?? null;
      // (a ranked room: its maker signed in with a confirmed email, its rules as shipped)
      if (m.ranked) {
        if (m.computers?.some((c) => c !== null)) return peer.send({ t: 'error', message: 'a ranked room has no computer seats' });
        if (!this.results) return peer.send({ t: 'error', message: 'this server keeps no rankings' });
        if (!user?.confirmed) return peer.send({ t: 'error', message: 'a ranked room needs an account with its email confirmed' });
      }
      const shipped = TUNING.defaults();
      const setup = m.ranked ? { ...m.setup, tuning: { version: m.setup.tuning.version, changed: {}, hash: shipped.hash } } : m.setup;
      const room = new Room(this.newCode(), setup, m.ranked === true, this.results, m.computers ?? [], m.listed === true);
      this.byCode.set(room.code, room);
      this.seat(peer, room, m.name, undefined, undefined, undefined, user);
    } else if (m.t === 'join') {
      if (where) return peer.send({ t: 'error', message: 'already in a room' });
      const room = this.byCode.get(m.code);
      if (!room) return peer.send({ t: 'error', message: `no room ${m.code}` });
      const user = this.results?.userOf(m.session, Date.now()) ?? null;
      // (a ranked room: a confirmed account, and one seat an account, but for one coming back to its own)
      const back = m.token !== undefined && room.seats.some((s) => s?.token === m.token);
      if (room.ranked && !back) {
        if (!user?.confirmed) return peer.send({ t: 'error', message: 'a ranked room needs an account with its email confirmed' });
        if (room.seated(user.id)) return peer.send({ t: 'error', message: 'that account already has a seat here' });
      }
      this.seat(peer, room, m.name, m.token, m.growths, m.names, user);
    } else if (where) where.room.hear(where.seat, m);
    else peer.send({ t: 'error', message: 'not in a room' });
  }

  /** The rooms that wait for players and were made to be listed, the newest first (at most `max`). */
  open(max = 50): RoomListed[] {
    const out: RoomListed[] = [];
    for (const r of [...this.byCode.values()].reverse()) {
      const l = r.listing();
      if (l) out.push(l);
      if (out.length >= max) break;
    }
    return out;
  }

  /** The rooms' clock (every tenth of a second or so). */
  pulse(now = Date.now()): void {
    for (const r of this.byCode.values()) r.pulse(now);
  }

  /** How many rooms there are. */
  get size(): number {
    return this.byCode.size;
  }

  /** A connection closed. */
  gone(peer: Peer): void {
    const where = this.at.get(peer);
    this.at.delete(peer);
    where?.room.gone(peer);
  }

  /** Rooms nobody has been in for `ms`, cleared. */
  sweep(ms: number, now = Date.now()): void {
    for (const [code, r] of this.byCode) if (r.empty && now - r.seen > ms) this.byCode.delete(code);
  }

  private seat(peer: Peer, room: Room, name: string, token?: string, growths?: Readonly<Record<string, Growth>>, names?: Readonly<Record<string, readonly string[]>>, user: User | null = null): void {
    const seat = room.sit(peer, name, token, growths, names, user);
    // (it could not start: gone)
    if (room.broken) {
      this.byCode.delete(room.code);
      for (const [p, w] of this.at) if (w.room === room) this.at.delete(p);
      return;
    }
    if (seat === null) return peer.send({ t: 'error', message: `room ${room.code} is full` });
    this.at.set(peer, { room, seat });
  }

  private newCode(): string {
    for (;;) {
      const b = randomBytes(4);
      const code = [...b].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
      if (!this.byCode.has(code)) return code;
    }
  }
}
