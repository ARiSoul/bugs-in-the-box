import type { BugSpecies } from '../../game/species';
import { SPECIES } from '../../game/species';
import { classesOf, classSpecial, PERK_TEXT, plainClass, type ClassDef } from '../../game/classes';
import { SPECIAL_AT, specialsAt, specialsOf, WEAPONS } from '../../game/weapons';
import { SIDES as TEAM_SIDES } from '../../game/sides';
import { letters } from '../lettering';
import { BUGS } from '../emblems';
import { art } from '../skillCard';
import { PLAYERS, squadOf } from './picks';

/** What a side's card shows. */
export interface TeamModel {
  species: BugSpecies;
  /** Its special attack (a weapon id; '': its species' first). */
  special: string;
  /** Its bugs' classes as picked (none: a mix of its species'). */
  members: readonly string[];
  /** Who plays it (one of the card's `players`). */
  player: string;
  /** How many bugs it has. */
  size: number;
  /** Nobody has levels in this match. */
  equal: boolean;
  /** Its level with its species (0: none to show). */
  level: number;
}

/** What a side's card asks for; whoever made it changes the model and fills the card again. */
export interface TeamHooks {
  /** Another species: the `k`th. */
  onSpecies(k: number): void;
  /** The next of its special attacks. */
  onSpecial(): void;
  /** The next class for its bug `k`. */
  onClass(k: number): void;
  onPlayer(id: string): void;
  /** Its level's page (the full card only). */
  onLevelPage?(): void;
}

export interface TeamCardOptions {
  /** Its picks may be changed (default: yes). Not editable, it only shows them. */
  editable?: boolean;
  /** A small card: the species, the squad, the special and who plays it (no bars, no trait, no level). */
  compact?: boolean;
  /** Who may play it, each with its label (default: a player here, or the computer at a skill). */
  players?: readonly (readonly [string, string])[];
}

export const PLURAL: Record<string, string> = { ant: 'Ants', spider: 'Spiders', cockroach: 'Cockroaches', bee: 'Bees' };
/** Short enough to stand large. */
const SHORT: Record<string, string> = { ant: 'Ants', spider: 'Spiders', cockroach: 'Roaches', bee: 'Bees' };
const SIDES = TEAM_SIDES.map((s) => s.name);
/** The dark tint behind each side's card. */
const TINTS = ['rgba(96, 18, 12, 0.82)', 'rgba(10, 40, 92, 0.82)', 'rgba(10, 64, 30, 0.82)', 'rgba(84, 58, 8, 0.82)'];
/** A line for each species, its own trait, its special attack in a few words. */
const ABOUT: Record<string, [string, string, string]> = {
  ant: ['Tough. Never alone.', 'The most health of all; Burrow', 'March a column of workers at them'],
  spider: ['Patient. Hard to corner.', 'Web Shot, and hangs by a thread', 'Draw a bow of silk, let the dart fly'],
  bee: ['Sweet. Until it is not.', 'Flies: 3 seconds a turn', 'Take the crown, fly the swarm yourself'],
  cockroach: ['Fast. Refuses to die.', 'Hard Shell: outlives one blow', 'Kill the lights, send in the brood'],
};
/** A line for each special attack that is not its species' first. */
const SPECIAL_ABOUT: Record<string, string> = {
  'titan-lift': 'Tear a block out of the ground, throw it at them',
  'wing-storm': 'Beat up a gale, sweep them off their feet',
  'honey-fall': 'Drop a comb on them, glue them in honey',
  'egg-sac': 'Throw an egg sac, let the brood loose on them',
};
/** Names to show: a class's, an attribute's, a special's. */
const CLASS_NAMES: Record<string, string> = Object.fromEntries(['ant', 'spider', 'cockroach', 'bee'].flatMap((s) => classesOf(s).map((q) => [q.id, q.name])));
const ATTR_NAMES: Record<string, string> = { health: 'health', speed: 'speed', jump: 'jump', jumpForward: 'leap', damage: 'damage', defence: 'toughness', breath: 'breath', luck: 'luck' };
const SPECIAL_NAMES: Record<string, string> = Object.fromEntries(['ant', 'spider', 'cockroach', 'bee'].flatMap((s) => specialsOf(s).map((w) => [w.id, w.name])));

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};

/** What a squad is, in a line: how many of each class. */
export function squadLine(squad: readonly string[]): string {
  const n = new Map<string, number>();
  for (const id of squad) n.set(id, (n.get(id) ?? 0) + 1);
  return [...n].map(([id, k]) => `${k} ${CLASS_NAMES[id] ?? id}${k > 1 ? 's' : ''}`).join(' · ');
}

/** What a class is, in a line: what it changes, its own special. HTML. */
export function classLine(q: ClassDef, reach: number): string {
  const mods = q.modifiers
    .map((m) => (m.add !== undefined ? `${m.add >= 0 ? '+' : '−'}${Math.abs(m.add)} ${ATTR_NAMES[m.attr] ?? m.attr}` : `${(m.mul ?? 1) >= 1 ? '+' : '−'}${Math.round(Math.abs((m.mul ?? 1) - 1) * 100)}% ${ATTR_NAMES[m.attr] ?? m.attr}`))
    .join(', ');
  const special = q.special ? (classSpecial(q, reach) ? ` · <b>${SPECIAL_NAMES[q.special] ?? q.special}</b>` : ` · ${SPECIAL_NAMES[q.special] ?? q.special} at level ${SPECIAL_AT[1]}`) : '';
  // (its own skill, and what it always does)
  const skill = q.skill ? ` · skill <b>${WEAPONS.find((w) => w.id === q.skill)?.name ?? q.skill}</b>` : '';
  const perks = (q.perks ?? []).map((k) => ` · ${PERK_TEXT[k]}`).join('');
  return `<b>${q.name}</b> ${mods || q.about}${special}${skill}${perks}`;
}

/**
 * A side's card: its species (a chip each), what the species is, its squad (a class each bug), its special attack and
 * who plays it. It shows a model and asks for changes through its hooks; it keeps nothing itself. The local setup has
 * one for each team; the online side's room pane has small ones (`compact`).
 */
export class TeamCard {
  readonly root: HTMLElement;
  private readonly editable: boolean;
  private readonly compact: boolean;
  private readonly players: readonly (readonly [string, string])[];

  constructor(
    readonly side: number,
    private readonly hooks: TeamHooks,
    options: TeamCardOptions = {},
  ) {
    this.editable = options.editable ?? true;
    this.compact = options.compact ?? false;
    this.players = options.players ?? PLAYERS;
    this.root = make('div', `team-card side${side % 2}${side >= 2 ? ' lower' : ''}`);
    this.root.style.setProperty('--c', TEAM_SIDES[side].css);
    this.root.style.setProperty('--t1', TINTS[side]);
  }

  /** Show `m` (what did not change is not drawn again). */
  fill(m: TeamModel): void {
    const i = this.side;
    const s = m.species;
    const card = this.root;
    // (the specials it has played to: all of them in a match with no levels)
    const reach = m.equal ? Infinity : m.level;
    const squad = squadOf(s.id, m.size, m.members);
    if (card.dataset.species !== s.id || card.dataset.special !== m.special || card.dataset.reach !== String(reach) || card.dataset.members !== squad.join()) {
      card.dataset.members = squad.join();
      card.dataset.species = s.id;
      card.dataset.special = m.special;
      card.dataset.reach = String(reach);
      const own = specialsAt(s.id, reach);
      const all = specialsOf(s.id);
      const locked = all.filter((w) => !own.includes(w)).map((w) => `<small class="locked" title="played to at level ${SPECIAL_AT[all.indexOf(w)]}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5z"/></svg>${w.name} · level ${SPECIAL_AT[all.indexOf(w)]}</small>`).join('');
      const special = own.find((w) => w.id === m.special) ?? own[0];
      const [line, gift, what] = ABOUT[s.id] ?? ['', '', ''];
      const bars: [string, number, number][] = [['Toughness', s.toughness / 125, s.toughness], ['Speed', s.walkSpeed / 7, s.walkSpeed], ['Jump', s.jumpSpeed / 10.5, s.jumpSpeed]];
      const picks = this.editable && own.length > 1;
      const chips = `<div class="chips" role="group" aria-label="${SIDES[i]}: species">${SPECIES.map((q, k) => `<button data-k="${k}" class="${q === s ? 'on' : ''}" title="${PLURAL[q.id]}" aria-label="${PLURAL[q.id]}" aria-pressed="${q === s}"${this.editable ? '' : ' disabled'}><svg viewBox="0 0 100 60" aria-hidden="true">${BUGS[q.id]}</svg></button>`).join('')}</div>`;
      const specialBox = special
        ? `<div class="special${picks ? ' pick' : ''}"${picks ? ` role="button" tabindex="0" title="Another special" aria-label="Special: ${special.name}. Pick another."` : ''}><span class="emblem" style="color:#${(special?.color ?? 0xffffff).toString(16).padStart(6, '0')}">${special ? art(special.id) : ''}</span><div><em>Special${own.length > 1 ? ` · ${own.indexOf(special) + 1}/${own.length}` : ''}</em><b>${special?.name ?? ''}</b><span>${special && special !== own[0] ? (SPECIAL_ABOUT[special.id] ?? '') : what}</span>${locked}</div></div>`
        : `<div class="special"><div><em>Special</em><span>${what}</span></div></div>`;
      card.innerHTML = this.compact
        ? `<div class="team-head"><b class="team-name">${SIDES[i]} ${PLURAL[s.id]}</b>${chips}</div>` + this.squadHtml(s, squad, reach) + specialBox + `<div class="who" role="group" aria-label="${SIDES[i]}: who plays"></div>`
        : chips +
          `<div class="name">${letters(SHORT[s.id], { fill: TEAM_SIDES[i].light, drop: 7, outline: 11 })}</div><p>${line}</p>` +
          `<div class="stats">${bars.map(([n, v, k]) => `<div><em>${n}</em><i><u style="--v:${Math.min(1, v).toFixed(2)}"></u></i><strong>${k}</strong></div>`).join('')}</div>` +
          `<div class="trait"><em>Trait</em><span>${gift}</span></div>` +
          this.squadHtml(s, squad, reach) +
          specialBox +
          `<button class="lv"></button>` +
          `<div class="who" role="group" aria-label="${SIDES[i]}: who plays"></div>`;
      for (const b of card.querySelectorAll<HTMLButtonElement>('.chips button')) b.addEventListener('click', () => this.hooks.onSpecies(Number(b.dataset.k)));
      const pick = card.querySelector<HTMLElement>('.special.pick');
      const next = (): void => this.hooks.onSpecial();
      pick?.addEventListener('click', next);
      pick?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          next();
        }
      });
      card.querySelector('.lv')?.addEventListener('click', () => this.hooks.onLevelPage?.());
      // (a bug's class: a click gives it the next one; the line under them says what the one under the pointer is)
      const about = card.querySelector('.cls-about') as HTMLElement;
      for (const b of card.querySelectorAll<HTMLButtonElement>('.squad button')) {
        const k = Number(b.dataset.k);
        const say = (): void => void (about.innerHTML = classLine(classesOf(s.id).find((q) => q.id === squad[k]) ?? plainClass(s.id), reach));
        const unsay = (): void => void (about.innerHTML = squadLine(squad));
        b.addEventListener('click', () => this.hooks.onClass(k));
        b.addEventListener('pointerenter', say);
        b.addEventListener('pointerleave', unsay);
        if (this.compact) {
          // (by the keyboard too, where there is no pointer to say it)
          b.addEventListener('focus', say);
          b.addEventListener('blur', unsay);
        }
      }
      // (the bars grow again)
      card.classList.remove('fresh');
      void card.offsetWidth;
      card.classList.add('fresh');
    }
    const lv = card.querySelector('.lv') as HTMLButtonElement | null;
    if (lv) {
      lv.innerHTML = m.equal ? '<b>Equal match</b><span>no levels</span>' : m.player === 'human' ? `<b>Level ${m.level}</b><span>passives ›</span>` : `<b>Level ${m.level}</b><span>as yours</span>`;
      lv.disabled = m.player !== 'human';
    }
    const who = card.querySelector('.who') as HTMLElement;
    who.replaceChildren(
      ...this.players.map(([id, label]) => {
        const b = make('button', m.player === id ? 'on' : '', label);
        if (id !== 'human') b.title = `computer, ${label.toLowerCase()}`;
        b.setAttribute('aria-pressed', String(m.player === id));
        b.disabled = !this.editable;
        b.addEventListener('click', () => this.hooks.onPlayer(id));
        return b;
      }),
    );
  }

  private squadHtml(s: BugSpecies, squad: string[], reach: number): string {
    const list = classesOf(s.id);
    const slots = squad
      .map((id, k) => {
        const q = list.find((x) => x.id === id) ?? list[0];
        const special = classSpecial(q, reach);
        return `<button data-k="${k}" class="${q === list[0] ? '' : 'on'}" title="${q.name}: another class" aria-label="Bug ${k + 1}: ${q.name}. Pick another class."${this.editable ? '' : ' disabled'}><b>${q.name.charAt(0)}</b><span>${k + 1}</span>${special ? '<i></i>' : ''}</button>`;
      })
      .join('');
    return `<div class="squad-box"><em>Squad</em><div class="squad" role="group" aria-label="${SIDES[this.side]}: each bug's class">${slots}</div><div class="cls-about">${squadLine(squad)}</div></div>`;
  }
}
