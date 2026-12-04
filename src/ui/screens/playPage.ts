import type { GoalView } from '../../net/account';
import { CODE_CHARS, isCode } from '../../net/protocol';
import type { RoomRow } from '../../net/protocol2';
import { button, el, tile } from './dom';
import { MakeRoomPane, type MakeRoomHooks } from './makeRoom';

export interface PlayHooks extends Omit<MakeRoomHooks, 'onClose'> {
  /** The rooms that wait for players (null: the server did not answer). */
  rooms(): Promise<readonly RoomRow[] | null>;
  /** Into room `code`'s lobby; what it resolves with says why not ('': in). */
  join(code: string): Promise<string>;
  /** A map's name. */
  mapName(scenario: string): string;
  /** Today's goals, when the day ends and the boons in effect (null: a guest, or not known yet). */
  today(): { goals: readonly GoalView[]; dayEnds: number; boons: readonly { text: string; games: number }[] } | null;
  /** Nobody is signed in. */
  guest(): boolean;
  /** The room this player is in, in a line (null: none). */
  room(): { code: string; line: string } | null;
  /** To the room's page; out of the room. */
  onReturn(): void;
  onLeave(): void;
}

/** The characters of a room's code out of what was typed: lower case raised, the others dropped; at most four. */
export function codeTyped(text: string): string {
  return [...text.toUpperCase()].filter((c) => CODE_CHARS.includes(c)).join('').slice(0, 4);
}

/** A room's row in words: who made it and where, and the rest in a smaller line. */
export function roomLines(r: RoomRow, map: string): [string, string] {
  const computers = r.computers > 0 ? ` · ${r.computers} computer${r.computers === 1 ? '' : 's'}` : '';
  return [`${r.host.name || 'A player'} · ${map}`, `${r.players[0]} of ${r.players[1]} players${computers} · ${r.bugs} bug${r.bugs === 1 ? '' : 's'} a team · ${r.turnSeconds} s a turn`];
}

/** How long till `at`, in a few words. */
export function until(at: number, now: number): string {
  const m = Math.max(0, Math.round((at - now) / 60_000));
  const h = Math.floor(m / 60);
  return h > 0 ? `${h} h ${m % 60} min` : `${m} min`;
}

/** How often the list of rooms is asked for while the page is up (ms): the server does not push it yet. */
const ASK_EVERY = 5000;

/**
 * The hub's Play page (online plan, §3.4, as P2a has it): make a room (who may join, then into its lobby), a solo
 * room against the computer, join by code, the list of rooms that wait for players, and today's goals. In a room, the
 * room's card stands in the place of all that. A ranked room says so in its row. Quick Match is not offered here yet.
 */
export class PlayPage {
  readonly root = el('div', 'hub-part play-page');
  private readonly main = el('div', 'play-main');
  private readonly truth = el('p', 'play-truth');
  private readonly note = el('p', 'hub-note');
  private readonly list = el('div', 'play-rooms');
  private readonly today = el('div', 'play-today');
  private readonly code = el('input');
  private readonly inRoom = el('div', 'play-inroom');
  private readonly out = el('div', 'play-out');
  private readonly make: MakeRoomPane;
  private readonly makeTile: HTMLButtonElement;
  private readonly soloTile: HTMLButtonElement;
  private rooms: readonly RoomRow[] | null | undefined = undefined;
  private timer = 0;
  private asked = 0;
  private busy = false;
  /** What the list shows now (it is drawn again only when it changes). */
  private drawn = '';

  constructor(private readonly hooks: PlayHooks) {
    this.make = new MakeRoomPane({ ...hooks, onClose: () => this.making(false) });
    this.make.root.hidden = true;
    this.truth.setAttribute('role', 'status');
    this.note.setAttribute('role', 'alert');
    const tiles = el('div', 'play-tiles');
    this.makeTile = tile('Make a Room', 'say who may join; the map, the teams and the rules are chosen in the room', 'play-tile', () => this.making(true));
    this.soloTile = tile('Solo against the computer', 'played on the server: counts for goals and experience, not for rankings', 'play-tile', () => this.enter(hooks.create('private', true, false)));
    tiles.append(this.makeTile, this.soloTile);
    // ---- join by code: always there
    const join = el('form', 'play-join');
    this.code.placeholder = 'CODE';
    this.code.maxLength = 4;
    this.code.autocapitalize = 'characters';
    this.code.spellcheck = false;
    this.code.autocomplete = 'off';
    this.code.setAttribute('aria-label', 'Room code');
    this.code.addEventListener('input', () => (this.code.value = codeTyped(this.code.value)));
    const go = el('button', 'hub-small', 'Join');
    go.type = 'submit';
    join.append(el('span', '', 'Join a room by its code'), this.code, go);
    join.addEventListener('submit', (e) => {
      e.preventDefault();
      if (isCode(this.code.value)) {
        // (the page lives on after that room: its code is not left in the field for the next one)
        const code = this.code.value;
        this.code.value = '';
        this.enter(hooks.join(code));
      } else this.say('A room code is four letters and digits.');
    });
    // ---- the rooms that wait for players
    const head = el('div', 'play-head');
    head.append(el('b', '', 'Rooms'), button('Refresh', 'hub-small', () => this.ask()));
    this.out.append(tiles, join);
    this.main.append(this.truth, this.inRoom, this.out, this.note, head, this.list, this.today);
    this.root.append(this.main, this.make.root);
  }

  /** The page is shown (with a line to say: why the last join failed). */
  open(note = ''): void {
    this.making(false);
    this.busy = false;
    this.say(note);
    this.rooms = undefined;
    this.refresh();
    this.drawToday();
    this.ask();
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => {
      // (a hidden tab does not ask)
      if (!document.hidden && this.make.root.hidden) this.ask();
    }, ASK_EVERY);
    (this.hooks.room() ? this.inRoom.querySelector('button') : this.makeTile)?.focus({ preventScroll: true });
  }

  /** The page is put away: nothing more is asked of the server. */
  close(): void {
    window.clearInterval(this.timer);
    this.timer = 0;
    this.asked++;
  }

  /** The room pane is open: Esc closes it first. True: it was, and is closed now. */
  back(): boolean {
    if (this.make.root.hidden) return false;
    this.making(false);
    return true;
  }

  /** Today's goals are known anew. */
  refreshToday(): void {
    this.drawToday();
  }

  /** The room this player is in changed (entered, left, its state): its card, in the place of the tiles. */
  refresh(): void {
    const room = this.hooks.room();
    this.inRoom.hidden = !room;
    this.out.hidden = !!room;
    if (room) {
      if (!this.make.root.hidden) this.making(false);
      const text = el('div');
      text.append(el('b', '', `You are in room ${room.code}`), el('small', '', room.line));
      this.inRoom.replaceChildren(
        text,
        button('Return', 'hub-go', () => this.hooks.onReturn()),
        button('Leave', 'hub-small', () => this.hooks.onLeave()),
      );
    }
    this.drawn = '';
    this.draw();
  }

  /** A room is being made or joined: what it answers with is said, if it is a refusal. */
  private enter(asked: Promise<string>): void {
    if (this.busy) return;
    this.busy = true;
    this.say('');
    void asked.then((why) => {
      this.busy = false;
      this.say(why);
    });
  }

  private making(on: boolean): void {
    this.make.root.hidden = !on;
    this.main.hidden = on;
    if (on) this.make.open();
    else if (this.root.isConnected && !this.hooks.room()) this.makeTile.focus({ preventScroll: true });
  }

  private ask(): void {
    const asked = ++this.asked;
    void this.hooks.rooms().then((rooms) => {
      if (asked !== this.asked) return;
      this.rooms = rooms;
      this.draw();
    });
  }

  private draw(): void {
    const all = this.rooms;
    const mine = this.hooks.room()?.code ?? '';
    const shown = (all ?? []).filter((r) => r.code !== mine).slice(0, 100);
    const key = JSON.stringify([all === undefined ? 0 : all === null ? 1 : 2, mine, shown]);
    if (key === this.drawn) return;
    this.drawn = key;
    // (a line of truth: what is there now)
    this.truth.textContent = all === undefined ? 'Asking the server…' : all === null ? '' : shown.length === 0 ? (mine ? '' : 'No room is waiting right now.') : `${shown.length} ${mine ? 'other ' : ''}room${shown.length === 1 ? '' : 's'} waiting`;
    this.list.replaceChildren();
    if (all === undefined) {
      for (let i = 0; i < 3; i++) this.list.append(el('div', 'play-room skeleton'));
      return;
    }
    if (all === null) return void this.list.append(el('p', 'settings-note', 'The game server does not answer.'));
    if (shown.length === 0) return void this.list.append(el('p', 'settings-note', mine ? 'No other room is waiting right now.' : 'No room is waiting right now. Make one: it shows here, and your friends can join it.'));
    for (const r of shown) {
      const [top, sub] = roomLines(r, this.hooks.mapName(r.scenario));
      const row = el('div', 'play-room');
      const text = el('div');
      const head = el('b', '', top);
      if (r.ranked) head.append(el('i', '', 'Ranked'));
      text.append(head, el('small', '', sub));
      row.append(text);
      if (!mine) {
        const join = button('Join', 'hub-small', () => this.enter(this.hooks.join(r.code)));
        join.setAttribute('aria-label', `Join ${r.host.name || 'a player'}'s ${r.ranked ? 'ranked ' : ''}room`);
        row.append(join);
      }
      this.list.append(row);
    }
  }

  private drawToday(): void {
    this.today.replaceChildren(el('b', '', 'Today'));
    if (this.hooks.guest()) return void this.today.append(el('p', 'settings-note', 'With an account: daily goals, experience, boons and a place in the rankings.'));
    const t = this.hooks.today();
    if (!t) return;
    this.today.append(el('small', '', `resets in ${until(t.dayEnds, Date.now())} (00:00 UTC)`));
    const row = el('div', 'play-goals');
    for (const g of t.goals) {
      const d = el('div', `goal${g.done ? ' done' : ''}`);
      const top = el('div', 'goal-top');
      top.append(el('b', '', `${g.done ? '✓ ' : ''}${g.text}`), el('span', '', `${g.value} / ${g.need}`));
      const bar = el('div', 'goal-bar');
      const u = el('u');
      u.style.width = `${Math.min(100, (g.value / g.need) * 100).toFixed(1)}%`;
      bar.append(u);
      d.append(top, bar);
      row.append(d);
    }
    this.today.append(row);
    if (t.boons.length > 0) this.today.append(el('p', 'settings-note', `Boons in effect: ${t.boons.map((b) => `${b.text} (${b.games} game${b.games === 1 ? '' : 's'} left)`).join(' · ')}`));
  }

  private say(text: string): void {
    this.note.textContent = text;
    this.note.hidden = text === '';
  }
}
