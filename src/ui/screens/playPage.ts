import type { GoalView } from '../../net/account';
import { CODE_CHARS, isCode, type RoomListed } from '../../net/protocol';
import { button, el, tile } from './dom';
import { MakeRoomPane, type MakeRoomHooks } from './makeRoom';

export interface PlayHooks extends Omit<MakeRoomHooks, 'onClose'> {
  /** The rooms that wait for players (null: the server did not answer). */
  rooms(): Promise<readonly RoomListed[] | null>;
  /** Into room `code` (the page goes to it). */
  join(code: string): void;
  /** A room's map and teams, in words. */
  words(room: RoomListed): { map: string; teams: string };
  /** Today's goals, when the day ends and the boons in effect (null: a guest, or not known yet). */
  today(): { goals: readonly GoalView[]; dayEnds: number; boons: readonly { text: string; games: number }[] } | null;
  /** Nobody is signed in. */
  guest(): boolean;
}

type Filter = 'all' | 'casual' | 'ranked';

/** The characters of a room's code out of what was typed: lower case raised, the others dropped; at most four. */
export function codeTyped(text: string): string {
  return [...text.toUpperCase()].filter((c) => CODE_CHARS.includes(c)).join('').slice(0, 4);
}

/** A room's row in words: who made it and where, and the rest in a smaller line. */
export function roomLines(r: RoomListed, w: { map: string; teams: string }): [string, string] {
  return [`${r.by || 'A player'} · ${w.map}${r.ranked ? ' · ranked' : ''}`, `${w.teams} · ${r.size} bugs a team${r.turnSeconds > 0 ? ` · ${r.turnSeconds} s a turn` : ''} · ${r.taken} of ${r.seats} players`];
}

/** How long till `at`, in a few words. */
export function until(at: number, now: number): string {
  const m = Math.max(0, Math.round((at - now) / 60_000));
  const h = Math.floor(m / 60);
  return h > 0 ? `${h} h ${m % 60} min` : `${m} min`;
}

/** How often the list of rooms is asked for while the page is up (ms): protocol 1 has no connection to keep it by. */
const ASK_EVERY = 5000;

/**
 * The hub's Play page (online plan, §3.4, as P1 has it): make a room or a solo room (the temporary pane), join by
 * code, the list of rooms that wait for players, and today's goals. Ranked is not offered here yet.
 */
export class PlayPage {
  readonly root = el('div', 'hub-part play-page');
  private readonly main = el('div', 'play-main');
  private readonly truth = el('p', 'play-truth');
  private readonly note = el('p', 'hub-note');
  private readonly list = el('div', 'play-rooms');
  private readonly today = el('div', 'play-today');
  private readonly code = el('input');
  private readonly filters = el('div', 'play-filters');
  private readonly make: MakeRoomPane;
  private readonly makeTile: HTMLButtonElement;
  private filter: Filter = 'all';
  private rooms: readonly RoomListed[] | null | undefined = undefined;
  private timer = 0;
  private asked = 0;
  /** What the list shows now (it is drawn again only when it changes). */
  private drawn = '';

  constructor(private readonly hooks: PlayHooks) {
    this.make = new MakeRoomPane({ ...hooks, onClose: () => this.making(false) });
    this.make.root.hidden = true;
    this.truth.setAttribute('role', 'status');
    this.note.setAttribute('role', 'alert');
    const tiles = el('div', 'play-tiles');
    this.makeTile = tile('Make a Room', 'your map, your rules; others join by the list, a code or a link', 'play-tile', () => this.making(true, false));
    tiles.append(
      this.makeTile,
      tile('Solo against the computer', 'played on the server: counts for goals and experience, not for rankings', 'play-tile', () => this.making(true, true)),
    );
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
        hooks.join(code);
      } else this.say('A room code is four letters and digits.');
    });
    // ---- the rooms that wait for players
    const head = el('div', 'play-head');
    this.filters.setAttribute('role', 'group');
    this.filters.setAttribute('aria-label', 'Which rooms');
    head.append(el('b', '', 'Rooms'), this.filters, button('Refresh', 'hub-small', () => this.ask()));
    this.main.append(this.truth, tiles, join, this.note, head, this.list, this.today);
    this.root.append(this.main, this.make.root);
  }

  /** The page is shown (with a line to say: why the last join failed). */
  open(note = ''): void {
    this.making(false);
    this.say(note);
    this.rooms = undefined;
    this.draw();
    this.drawToday();
    this.ask();
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => {
      // (a hidden tab does not ask)
      if (!document.hidden && this.make.root.hidden) this.ask();
    }, ASK_EVERY);
    this.makeTile.focus({ preventScroll: true });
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

  private making(on: boolean, solo = false): void {
    this.make.root.hidden = !on;
    this.main.hidden = on;
    if (on) this.make.open(solo);
    else if (this.root.isConnected) this.makeTile.focus({ preventScroll: true });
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
    const shown = (all ?? []).filter((r) => this.filter === 'all' || (this.filter === 'ranked') === r.ranked).slice(0, 100);
    const key = JSON.stringify([all === undefined ? 0 : all === null ? 1 : 2, this.filter, shown]);
    if (key === this.drawn) return;
    this.drawn = key;
    this.filters.replaceChildren(
      ...(['all', 'casual', 'ranked'] as const).map((f) => {
        const b = button(f === 'all' ? 'All' : f === 'casual' ? 'Casual' : 'Ranked', this.filter === f ? 'on' : '', () => {
          this.filter = f;
          this.draw();
        });
        b.setAttribute('aria-pressed', String(this.filter === f));
        return b;
      }),
    );
    // (a line of truth: what is there now)
    this.truth.textContent = all === undefined ? 'Asking the server…' : all === null ? '' : all.length === 0 ? 'No room is waiting right now.' : `${all.length} room${all.length === 1 ? '' : 's'} waiting`;
    this.list.replaceChildren();
    if (all === undefined) {
      for (let i = 0; i < 3; i++) this.list.append(el('div', 'play-room skeleton'));
      return;
    }
    if (all === null) return void this.list.append(el('p', 'settings-note', 'The game server does not answer.'));
    if (all.length === 0) return void this.list.append(el('p', 'settings-note', 'No room is waiting right now. Make one: it shows here, and your friends can join it.'));
    if (shown.length === 0) return void this.list.append(el('p', 'settings-note', `No ${this.filter} room is waiting right now.`));
    for (const r of shown) {
      const [top, sub] = roomLines(r, this.hooks.words(r));
      const row = el('div', 'play-room');
      const text = el('div');
      text.append(el('b', '', top), el('small', '', sub));
      const join = button('Join', 'hub-small', () => this.hooks.join(r.code));
      join.setAttribute('aria-label', `Join ${r.by || 'a player'}'s room`);
      row.append(text, join);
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
