import type { GoalView } from '../../net/account';
import { CODE_CHARS, isCode } from '../../net/protocol';
import type { RoomRow } from '../../net/protocol2';
import { capLine, filterRows, ratedTileLine, ROOM_FILTERS, rowLines, truthLine, type RoomFilter } from '../../online/finding';
import { button, el, tile } from './dom';
import { MakeRoomPane, RANKED_NEEDS, type MakeRoomHooks } from './makeRoom';

/** The list of rooms as the connection has it: its rows, how many are online, how many rooms wait, whether a rated opponent is there. */
export interface RoomsNow {
  readonly list: readonly RoomRow[];
  readonly online: number;
  readonly waiting: number;
  readonly rated?: boolean;
}

export interface PlayHooks extends Omit<MakeRoomHooks, 'onClose'> {
  /** The rooms that wait, as the server last pushed them (null: not told yet). */
  rooms(): RoomsNow | null;
  /** Quick Match: into the best room that waits, or one made for it; what it resolves with says why not ('': in a lobby). */
  quick(ranked: boolean): Promise<string>;
  /** Into room `code`'s lobby; what it resolves with says why not ('': in). */
  join(code: string): Promise<string>;
  /** A map's name. */
  mapName(scenario: string): string;
  /** Today's goals, when the day ends and the boons in effect (null: a guest, or not known yet). */
  today(): { goals: readonly GoalView[]; dayEnds: number; boons: readonly { text: string; games: number }[] } | null;
  /** Experience against the computer today and the day's cap (null: a guest, or not known yet). */
  computer(): { today: number; cap: number } | null;
  /** An account with no online match yet. */
  first(): boolean;
  /** How many rated games a day count against the same player (0: not known). */
  ratedCap(): number;
  /** The server's time now (ms). */
  serverNow(): number;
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

/** How long till `at`, in a few words. */
export function until(at: number, now: number): string {
  const m = Math.max(0, Math.round((at - now) / 60_000));
  const h = Math.floor(m / 60);
  return h > 0 ? `${h} h ${m % 60} min` : `${m} min`;
}

/**
 * The hub's Play page (online plan, §3.4): a line of truth (how many are online, how many rooms wait: D55), Quick
 * Match (casual or ranked, then one button: the best room that waits, or one made for it), Make a Room, a solo room
 * against the computer (with the day's cap of experience, and a word for a first match), join by code, the list of
 * rooms that wait, pushed by the connection, with its filters, and today's goals. In a room, the room's card stands
 * in the place of the tiles.
 */
export class PlayPage {
  readonly root = el('div', 'hub-part play-page');
  private readonly main = el('div', 'play-main');
  private readonly truth = el('p', 'play-truth');
  private readonly note = el('p', 'hub-note');
  private readonly list = el('div', 'play-rooms');
  private readonly filters = el('div', 'play-filters');
  private readonly today = el('div', 'play-today');
  private readonly code = el('input');
  private readonly inRoom = el('div', 'play-inroom');
  private readonly out = el('div', 'play-out');
  private readonly make: MakeRoomPane;
  private readonly quickTile = el('div', 'play-tile play-quick');
  private readonly quickKind = el('div', 'make-join');
  private readonly quickNote = el('small', 'play-quick-note');
  private readonly quickGo: HTMLButtonElement;
  private readonly makeTile: HTMLButtonElement;
  private readonly soloTile: HTMLButtonElement;
  private readonly soloCap = el('small', 'play-cap');
  private readonly soloFirst = el('i', 'play-first', 'A good first match');
  private ranked = false;
  private filter: RoomFilter = 'all';
  private timer = 0;
  private busy = false;
  /** What the list shows now (it is drawn again only when it changes). */
  private drawn = '';

  constructor(private readonly hooks: PlayHooks) {
    this.make = new MakeRoomPane({ ...hooks, onClose: () => this.making(false) });
    this.make.root.hidden = true;
    this.truth.setAttribute('role', 'status');
    this.note.setAttribute('role', 'alert');
    const tiles = el('div', 'play-tiles');
    // ---- Quick Match: casual or ranked, then one button
    this.quickKind.setAttribute('role', 'group');
    this.quickKind.setAttribute('aria-label', 'Casual or ranked');
    this.quickGo = button('Find a match', 'hub-go', () => {
      hooks.onPick(true);
      this.enter(hooks.quick(this.ranked));
    });
    this.quickTile.append(el('b', '', 'Quick Match'), el('span', '', 'into the best room that waits, or a room of your own that the next player lands in'), this.quickKind, this.quickNote, this.quickGo);
    this.makeTile = tile('Make a Room', 'say who may join; the map, the teams and the rules are chosen in the room', 'play-tile', () => this.making(true));
    this.soloTile = tile('Solo against the computer', 'played on the server: counts for goals and experience, not for rankings', 'play-tile', () => this.enter(hooks.create('private', true, false)));
    this.soloTile.append(this.soloCap, this.soloFirst);
    tiles.append(this.quickTile, this.makeTile, this.soloTile);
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
    this.filters.setAttribute('role', 'group');
    this.filters.setAttribute('aria-label', 'Which rooms');
    head.append(el('b', '', 'Rooms'), this.filters);
    this.out.append(tiles, join);
    this.main.append(this.truth, this.inRoom, this.out, this.note, head, this.list, this.today);
    this.root.append(this.main, this.make.root);
  }

  /** The page is shown (with a line to say: why the last join failed). */
  open(note = ''): void {
    this.making(false);
    this.busy = false;
    this.say(note);
    this.refresh();
    this.drawToday();
    window.clearInterval(this.timer);
    // (how long each room has waited)
    this.timer = window.setInterval(() => {
      if (!document.hidden && this.make.root.hidden) this.draw();
    }, 20_000);
    (this.hooks.room() ? this.inRoom.querySelector('button') : this.quickGo)?.focus({ preventScroll: true });
  }

  /** The page is put away. */
  close(): void {
    window.clearInterval(this.timer);
    this.timer = 0;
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
    this.drawTiles();
  }

  /** The room this player is in, the list of rooms or who the player is changed. */
  refresh(): void {
    const room = this.hooks.room();
    this.inRoom.hidden = !room;
    this.out.hidden = !!room;
    if (room) {
      if (!this.make.root.hidden) this.making(false);
      const text = el('div');
      text.append(el('b', '', `You are in room ${room.code}`), el('small', '', room.line));
      const key = `${room.code}|${room.line}`;
      if (this.inRoom.dataset.key !== key) {
        this.inRoom.dataset.key = key;
        this.inRoom.replaceChildren(
          text,
          button('Return', 'hub-go', () => this.hooks.onReturn()),
          button('Leave', 'hub-small', () => this.hooks.onLeave()),
        );
      }
    } else delete this.inRoom.dataset.key;
    this.drawTiles();
    this.draw();
  }

  /** The Quick Match tile's switch and its line; the solo tile's cap and its word for a first match. */
  private drawTiles(): void {
    const may = this.hooks.mayRank();
    if (!may) this.ranked = false;
    const rooms = this.hooks.rooms();
    const line = !may ? RANKED_NEEDS : this.ranked ? ratedTileLine(rooms?.rated, this.hooks.ratedCap()) || 'two players, rated; the ranked rules and a map the server draws' : 'two players, the standard rules; experience and goals, no rating';
    const key = `${may}|${this.ranked}|${line}`;
    if (this.quickKind.dataset.key !== key) {
      this.quickKind.dataset.key = key;
      this.quickKind.replaceChildren();
      for (const [on, name] of [[false, 'Casual'], [true, 'Ranked']] as const) {
        const b = button(name, this.ranked === on ? 'on' : '', () => {
          this.ranked = on;
          this.hooks.onPick(false);
          this.drawTiles();
        });
        b.disabled = on && !may;
        b.setAttribute('aria-pressed', String(this.ranked === on));
        this.quickKind.append(b);
      }
      if (!may) this.quickKind.append(button('Account', 'hub-small', () => this.hooks.onAccount()));
      this.quickNote.textContent = line;
    }
    const c = this.hooks.computer();
    this.soloCap.textContent = c ? capLine(c) : '';
    this.soloCap.hidden = !c;
    this.soloFirst.hidden = !this.hooks.first();
  }

  /** A room is being made, found or joined: what it answers with is said, if it is a refusal. */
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

  private draw(): void {
    const all = this.hooks.rooms();
    const mine = this.hooks.room()?.code ?? '';
    const now = this.hooks.serverNow();
    const shown = all ? filterRows(all.list, this.filter, mine) : [];
    const lines = shown.map((r) => rowLines(r, this.hooks.mapName(r.scenario), now));
    const key = JSON.stringify([all ? [all.online, all.waiting] : 0, mine, this.filter, shown.map((r) => [r.code, r.ranked, r.host.look?.color ?? '']), lines]);
    if (key === this.drawn) return;
    this.drawn = key;
    // (a line of truth: who is there now, D55)
    this.truth.textContent = all ? truthLine(all.online, all.waiting) : 'Asking the server…';
    this.filters.replaceChildren(
      ...ROOM_FILTERS.map(([id, name]) => {
        const b = button(name, this.filter === id ? 'on' : '', () => {
          this.filter = id;
          this.hooks.onPick(false);
          this.draw();
        });
        b.setAttribute('aria-pressed', String(this.filter === id));
        return b;
      }),
    );
    this.list.replaceChildren();
    if (!all) {
      for (let i = 0; i < 3; i++) this.list.append(el('div', 'play-room skeleton'));
      return;
    }
    if (shown.length === 0) {
      const none = this.filter === 'all' ? (mine ? 'No other room is waiting right now.' : 'No room is waiting right now. Make one: it shows here, and your friends can join it.') : `No ${this.filter} room is waiting right now.`;
      return void this.list.append(el('p', 'settings-note', none));
    }
    shown.forEach((r, i) => {
      const [top, sub] = lines[i];
      const row = el('div', 'play-room');
      const text = el('div');
      const head = el('b', '', top);
      if (r.host.look?.color) head.style.color = r.host.look.color;
      head.append(el('i', r.ranked ? 'ranked' : '', r.ranked ? 'Ranked' : 'Casual'));
      text.append(head, el('small', '', sub));
      row.append(text);
      if (!mine) {
        const join = button('Join', 'hub-small', () => this.enter(this.hooks.join(r.code)));
        join.setAttribute('aria-label', `Join ${r.host.name || 'a player'}'s ${r.ranked ? 'ranked' : 'casual'} room`);
        row.append(join);
      }
      this.list.append(row);
    });
  }

  private drawToday(): void {
    this.today.replaceChildren(el('b', '', 'Today'));
    if (this.hooks.guest()) return void this.today.append(el('p', 'settings-note', 'With an account: daily goals, experience, boons and a place in the rankings.'));
    const t = this.hooks.today();
    if (!t) return;
    this.today.append(el('small', '', `resets in ${until(t.dayEnds, Date.now())} (00:00 UTC)`));
    const row = el('div', 'play-goals');
    for (const g of t.goals) row.append(goalBox(g));
    this.today.append(row);
    if (t.boons.length > 0) this.today.append(el('p', 'settings-note', `Boons in effect: ${t.boons.map((b) => `${b.text} (${b.games} game${b.games === 1 ? '' : 's'} left)`).join(' · ')}`));
  }

  private say(text: string): void {
    this.note.textContent = text;
    this.note.hidden = text === '';
  }
}

/** A goal, with how far it is: its words, its count and a bar. */
export function goalBox(g: GoalView): HTMLElement {
  const d = el('div', `goal${g.done ? ' done' : ''}`);
  const top = el('div', 'goal-top');
  top.append(el('b', '', `${g.done ? '✓ ' : ''}${g.text}`), el('span', '', `${g.value} / ${g.need}`));
  const bar = el('div', 'goal-bar');
  const u = el('u');
  u.style.width = `${Math.min(100, (g.value / g.need) * 100).toFixed(1)}%`;
  bar.append(u);
  d.append(top, bar);
  return d;
}
