import { MAX_TEAMS } from '../../game/sides';
import { OptionsPanel } from '../pickers/optionsPanel';
import { nextClass, nextSpecial, pickSpecies, PLAYERS, type SetupChoice } from '../pickers/picks';
import { TeamCard } from '../pickers/teamCard';
import { button, el } from './dom';
import { isSolo, roomChoice, type Joining } from './roomSetup';

export interface MakeRoomHooks {
  /** Make the room (the page goes to it); a rejection says why not. */
  create(choice: SetupChoice, joining: Joining): Promise<void>;
  /** The maker's level with a species (which of its specials it has played to). */
  level(species: string): number;
  onPick(strong: boolean): void;
  random(): number;
  onClose(): void;
}

/** Who may have a seat that is not the maker's: another player (the seat waits for one), or the computer at a skill. */
const SEATS: readonly (readonly [string, string])[] = [['human', 'Open seat'], ...PLAYERS.filter(([id]) => id !== 'human')];
/** The maker's own seat. */
const MINE: readonly (readonly [string, string])[] = [['human', 'You']];

/**
 * Make a Room, as the pane of one phase (online plan, P1): the options panel and a small card each team, chosen here
 * inside the online side, then "who may join" and Create. The maker picks every team's creature (protocol 1 has no
 * way for a joiner to pick). With the computer on every other seat it is a solo room. The lobby replaces it (P2a).
 */
export class MakeRoomPane {
  readonly root = el('div', 'make-room');
  private choice: SetupChoice;
  private options: OptionsPanel;
  private readonly cards: TeamCard[] = [];
  private readonly teams = el('div', 'make-teams');
  private readonly optionsBox = el('div', 'make-options');
  private readonly title = el('h3');
  private readonly about = el('p', 'settings-note');
  private readonly joinBox = el('div', 'make-join');
  private readonly note = el('p', 'hub-note');
  private readonly go: HTMLButtonElement;
  private joining: Joining = 'public';
  private busy = false;

  constructor(private readonly hooks: MakeRoomHooks) {
    this.choice = roomChoice(hooks.random(), false);
    this.options = this.panel();
    for (let i = 0; i < MAX_TEAMS; i++) {
      const card = new TeamCard(
        i,
        {
          onSpecies: (k) => this.change(pickSpecies(this.choice, i, k), true),
          onSpecial: () => {
            nextSpecial(this.choice, i, this.reach(i));
            this.change(true, true);
          },
          onClass: (k) => {
            nextClass(this.choice, i, k);
            this.change(true, true);
          },
          onPlayer: (id) => {
            this.choice.players[i] = id;
            this.change(true, false);
          },
        },
        { compact: true, players: i === 0 ? MINE : SEATS },
      );
      this.cards.push(card);
      this.teams.append(card.root);
    }
    const head = el('div', 'make-head');
    head.append(
      button('‹ Back', 'hub-back', () => hooks.onClose()),
      this.title,
    );
    this.go = button('Create', 'hub-go', () => this.create());
    this.note.setAttribute('role', 'status');
    const foot = el('div', 'make-foot');
    foot.append(this.joinBox, this.note, this.go);
    this.root.append(head, this.about, this.optionsBox, this.teams, foot);
  }

  /** Open it anew: seats for players, or (`solo`) the computer on every seat but the maker's. */
  open(solo: boolean): void {
    this.choice = roomChoice(this.hooks.random(), solo);
    this.options = this.panel();
    this.optionsBox.replaceChildren(this.options.shelf, this.options.place, this.options.rules);
    this.joining = 'public';
    this.busy = false;
    this.say('');
    this.refresh();
    this.go.focus({ preventScroll: true });
  }

  private panel(): OptionsPanel {
    return new OptionsPanel(this.choice, {
      // (the map under the menus stays as it is: the room's map is made when its match starts)
      onMap: () => undefined,
      onPick: (strong) => this.hooks.onPick(strong),
      onChange: () => this.refresh(),
      random: () => this.hooks.random(),
    });
  }

  /** The specials seat `i` has played to: the maker's own level; any other seat's, as a first level (its player brings its own). */
  private reach(i: number): number {
    return this.choice.equal ? Infinity : i === 0 ? this.hooks.level(this.choice.species[0].id) : 1;
  }

  private change(changed: boolean, strong: boolean): void {
    if (!changed) return;
    this.hooks.onPick(strong);
    this.refresh();
  }

  private refresh(): void {
    const c = this.choice;
    const solo = isSolo(c);
    this.title.textContent = solo ? 'Solo against the computer' : 'Make a Room';
    this.about.textContent = solo
      ? 'Played on the server: counts for goals and experience, not for rankings.'
      : 'Pick the map, the teams and the rules. The room waits for its players; the match starts when every seat is taken.';
    this.options.refresh();
    this.cards.forEach((card, i) => {
      card.root.hidden = i >= c.teams;
      if (i < c.teams) card.fill({ species: c.species[i], special: c.specials[i], members: c.members[i], player: c.players[i], size: c.size, equal: c.equal, level: i === 0 ? this.hooks.level(c.species[0].id) : 1 });
    });
    // (who may join: asked only where there is a seat to join)
    this.joinBox.replaceChildren();
    this.joinBox.hidden = solo;
    if (!solo) {
      this.joinBox.setAttribute('role', 'group');
      this.joinBox.setAttribute('aria-label', 'Who may join');
      this.joinBox.append(el('em', '', 'Who may join'));
      const ways: [Joining, string, string][] = [
        ['public', 'Public', 'in the list of rooms, till it is full'],
        ['private', 'Private', 'only who has its code or its link'],
      ];
      for (const [id, name, about] of ways) {
        const b = button(name, this.joining === id ? 'on' : '', () => {
          this.joining = id;
          this.hooks.onPick(false);
          this.refresh();
        });
        b.title = about;
        b.setAttribute('aria-pressed', String(this.joining === id));
        this.joinBox.append(b);
      }
      this.joinBox.append(el('small', '', ways.find((w) => w[0] === this.joining)?.[2] ?? ''));
    }
    this.go.textContent = solo ? 'Play' : 'Create';
    this.go.disabled = this.busy;
  }

  private create(): void {
    if (this.busy) return;
    this.busy = true;
    this.go.disabled = true;
    this.say('Making the room…');
    this.hooks.create(this.choice, this.joining).catch((e: unknown) => {
      this.busy = false;
      this.go.disabled = false;
      this.say(e instanceof Error ? e.message : String(e), true);
    });
  }

  private say(text: string, bad = false): void {
    this.note.textContent = text;
    this.note.classList.toggle('bad', bad);
  }
}
