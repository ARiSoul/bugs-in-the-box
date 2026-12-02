import { FLOCK_TICKS, RINGS } from '../game/flock';
import { actionOf } from '../game/actions';
import { tagsOf, wordFor } from '../game/reactions';
import { RING_DAMAGE } from '../game/weapons';
import { TICK_RATE } from '../game/bug';
import { galeDirection, marked, SKILL_FULL, WIND_MAX, type Match } from '../game/match';
import type { ItemKind } from '../game/items';
import { WEAPONS, type Weapon } from '../game/weapons';
import { CHUNK } from '../terrain/constants';
import type { Terrain } from '../terrain/Terrain';
import { ARMS, BUGS } from './emblems';
import type { Inventory } from './inventory';
import { letters } from './lettering';
import { SkillCard } from './skillCard';
import { SIDES } from '../game/sides';

const el = <T extends HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`Missing element #${id}`);
  return e as T;
};

const make = (cls: string, html = ''): HTMLElement => {
  const e = document.createElement('div');
  e.className = cls;
  e.innerHTML = html;
  return e;
};

const hex = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;
/** The teams' colours in the lettering. */
const TEAM = SIDES.map((s) => s.css);
/** What each box does, in a few words. */
const WHAT: Record<ItemKind, string> = { battery: 'the special loads', patch: 'patched up', fuse: 'the next blow hurts half', overclock: 'the next shot hits harder', spring: 'jumps high for a while', paste: 'a trap to lay', crystal: '15 seconds more', magnet: 'come here!', scrap: 'a found weapon, twice', dud: 'that one was a dud', gag: 'a joke to play on them', decoy: 'it was a trap!' };
/** Seconds from which the clock is urgent. */
const URGENT = 5;
/** Degrees between two cards of the hand. */
const FAN = 4.6;
/** Cards in the hand: their keys come first, the slots' after them. */
export const HAND = 4;

function fan(slots: readonly HTMLElement[], by: number): void {
  slots.forEach((s, i) => {
    s.style.setProperty('--a', `${((i - (slots.length - 1) / 2) * by).toFixed(2)}deg`);
    s.style.setProperty('--i', String(i));
  });
}

export interface HudState {
  /** Where meshing runs ("3 workers", "main thread"). */
  meshing: string;
  generateMs: number;
  /** Until the whole map is on screen. */
  initialMeshMs: number;
  /** Main-thread cost of the last remesh (with workers: copy, post and upload only). */
  lastExplosionMs: number;
  lastExplosionWorkerMs: number;
  /** From the request until the new meshes are on screen (workers only). */
  lastExplosionLatencyMs: number;
  lastExplosionChunks: number;
  triangles: number;
  bench: string;
}

/** The special attack of a team's species. */
function specialOf(match: Match, team: number): number {
  return match.special(team);
}

interface TeamView {
  root: HTMLElement;
  fill: HTMLElement;
  trail: HTMLElement;
  total: HTMLElement;
  chips: { root: HTMLElement; bar: HTMLElement }[];
  card: SkillCard;
  max: number;
}

/** DOM HUD of a match: the duel (both teams' health, the clock between them), the hand of weapons. Writes only what changed. */
export class Hud {
  /** Scratch for the Burrow's way (whether it can dig where it stands). */
  private readonly way: number[] = [];
  readonly seed = el<HTMLInputElement>('seed');
  readonly regen = el<HTMLButtonElement>('regen');
  readonly random = el<HTMLButtonElement>('rand');
  readonly bench = el<HTMLButtonElement>('bench');
  readonly pad = el('pad');
  private readonly stats = el('stats');
  private readonly fps = el('fps');
  private readonly banner = el('banner');
  private readonly root = el('hud');
  private readonly clock = make('clock', '<div class="digits"></div><small></small>');
  private readonly read = make('read');
  private readonly wind = make('wind', '<span>Wind</span><i><svg viewBox="-24 -24 48 48"><path d="M18 0L2 -14V-5.5H-17L-13 0L-17 5.5H2V14Z"/></svg></i><div class="force"><u></u><u></u><u></u><u></u><u></u></div>');
  private readonly call = make('call');
  /** What turned up, or was found, on the map. */
  private readonly news = make('news');
  private readonly deck = make('deck');
  private readonly hand = make('hand');
  /** While a swarm is flown: the rings it took, the time it has left. */
  private readonly flock = document.createElement('div');
  private readonly power = make('power', '<u></u><s></s>');
  private readonly aim = make('aim');
  /** The buttons that aim and fire, as chips (HTML; '': none), set by the owner each frame. */
  aimHint = '';
  private teams: TeamView[] = [];
  private cards: { root: HTMLButtonElement; key: HTMLElement; index: number }[] = [];
  /** The quick slots and the inventory (set by the game). */
  inventory: Inventory | null = null;
  /** The weapons of the hand, in their order. */
  private slots: number[] = [];
  private readonly last = new Map<string, string>();
  private readonly sorted = new Float32Array(120);

  constructor() {
    this.deck.append(this.aim, this.power, this.hand);
    this.flock.id = 'flock';
    this.flock.innerHTML = `<div class="cells">${'<i></i>'.repeat(RINGS)}<em></em></div><div class="fuel"><svg viewBox="0 0 24 24"><path d="M12 1l9.5 5.5v11L12 23l-9.5-5.5v-11z"/></svg><u><b></b></u></div><p></p>`;
    document.body.append(this.flock);
    this.root.append(this.read, this.clock, this.wind, this.call, this.news, this.deck);
  }

  /** Frame rate and frame-time spread over the last `count` frame times (ms). */
  setFrames(frameMs: Float32Array, count: number): void {
    if (count === 0) return;
    let sum = 0;
    for (let i = 0; i < count; i++) {
      this.sorted[i] = frameMs[i];
      sum += frameMs[i];
    }
    const s = this.sorted.subarray(0, count).sort();
    const p95 = s[Math.min(count - 1, Math.floor(count * 0.95))];
    this.fps.textContent = `${Math.round((1000 * count) / sum)} fps · p95 ${p95.toFixed(1)} ms · worst ${s[count - 1].toFixed(1)} ms`;
  }

  render(terrain: Terrain, s: HudState): void {
    this.stats.textContent =
      `map ${terrain.W}×${terrain.H}×${terrain.D} · ${terrain.chunkCount} chunks of ${CHUNK}³ · ${(s.triangles / 1000).toFixed(1)}k triangles\n` +
      `meshing on ${s.meshing} · generate: ${s.generateMs.toFixed(0)} ms · initial mesh: ${s.initialMeshMs.toFixed(0)} ms\n` +
      `last remesh (${s.lastExplosionChunks} chunks): main thread ${s.lastExplosionMs.toFixed(1)} ms` +
      (s.lastExplosionLatencyMs > 0
        ? ` · worker ${s.lastExplosionWorkerMs.toFixed(1)} ms · on screen after ${s.lastExplosionLatencyMs.toFixed(0)} ms`
        : '') +
      (s.bench ? `\n${s.bench}` : '');
  }

  /** Build the duel and the hand for a new match. */
  setupMatch(match: Match, weapons: readonly Weapon[], onWeapon: (index: number) => void): void {
    for (const t of this.teams) t.root.remove();
    // (left to right in the order they play: the first half to the left of the clock, the rest to the right; with more
    // than two, narrower, two on a side)
    const n = match.teams.length;
    const left = Math.floor(n / 2);
    this.root.classList.toggle('many', n > 2);
    this.teams = match.teams.map((t, i) => {
      const root = make(i < left ? `duel side0${i < left - 1 ? ' outer' : ''}` : `duel side1${i - left >= 1 ? ' outer' : ''}`);
      root.style.setProperty('--team', SIDES[i]?.css ?? '#ffb547');
      const bar = make('health', '<s></s><u></u>');
      const total = make('total');
      const row = make('row3');
      const chips = match.units
        .filter((u) => u.team === i)
        .map((u) => {
          const chip = make('chip', `<svg viewBox="0 0 100 60" aria-hidden="true">${BUGS[u.bug.species.id]}</svg><i><u></u></i>`);
          chip.title = u.name;
          row.append(chip);
          return { root: chip, bar: chip.querySelector('u') as HTMLElement };
        });
      const card = new SkillCard(0, 0, false);
      row.prepend(card.root);
      // (how many bugs it has: the chips share the team's width, so a big team never runs into the next one)
      root.style.setProperty('--n', String(Math.max(1, chips.length)));
      root.title = t.name;
      root.append(bar, total, row);
      this.root.append(root);
      return { root, fill: bar.querySelector('u') as HTMLElement, trail: bar.querySelector('s') as HTMLElement, total, chips, card, max: Math.max(1, match.teamHealth(i)) };
    });
    this.cards = weapons.map((w, index) => {
      const b = document.createElement('button');
      b.className = 'card';
      b.style.setProperty('--w', hex(w.color));
      const power = Math.min(5, Math.round((w.damage + w.arcDamage * 0.5) / 11));
      b.innerHTML = `<em></em><svg viewBox="0 0 48 48" aria-hidden="true">${ARMS[w.id] ?? ''}</svg><span>${w.name}</span><div class="facts"><i title="damage">${'<u class="on"></u>'.repeat(power)}${'<u></u>'.repeat(5 - power)}</i><small>${w.kind === 'tunnel' || w.kind === 'burrow' ? 'digs' : w.kind === 'wall' || w.kind === 'bridge' ? 'builds' : w.kind === 'shelter' ? 'hides' : w.kind === 'grenade' ? 'bounces' : w.kind === 'web' || w.kind === 'trap' ? 'holds' : w.arcs ? 'arcs' : 'bursts'}${w.windFactor > 0.5 ? ' · wind' : ''}</small></div>`;
      b.setAttribute('aria-label', w.name);
      b.addEventListener('click', () => {
        onWeapon(index);
        b.blur();
      });
      return { root: b, key: b.firstElementChild as HTMLElement, index };
    });
    this.last.clear();
  }

  private slotOf(c: { root: HTMLButtonElement; key: HTMLElement; index: number }, n: number, match: Match, team: number): HTMLElement {
    const s = make('slot');
    s.append(c.root);
    c.key.textContent = String(n);
    c.root.dataset.left = match.stock[team][c.index] > 0 ? `×${match.usesLeft(team, c.index)}` : '';
    return s;
  }

  /** Number key `n` (from 0): the weapon of the hand it picks, or -1 (a slot's, or none). */
  pick(n: number): number {
    if (n < HAND) {
      // (picked while the inventory stood open, time still for reading: it closes, so the match goes on with it in hand)
      if (this.inventory?.locked) this.inventory.toggle(false);
      return this.slots[n] ?? -1;
    }
    this.inventory?.key(n);
    return -1;
  }

  /** The quick slots are beside the hand. */
  addInventory(inv: Inventory): void {
    this.inventory = inv;
    this.root.append(inv.dock);
  }

  private tell(html: string, color: string): void {
    const line = make('line', html);
    line.style.setProperty('--k', color);
    this.news.append(line);
    while (this.news.children.length > 3) this.news.firstElementChild?.remove();
    setTimeout(() => line.remove(), 3600);
  }

  /** Time stands still for reading (seconds of it left; -1: it does not), or the time for it is up. */
  reading(left: number, spent: boolean): void {
    this.set('read', () => {
      this.read.className = left >= 0 ? 'read on' : spent ? 'read spent' : 'read';
      document.body.classList.toggle('reading', left >= 0);
      this.read.innerHTML = left >= 0 ? `<b>Paused</b> reading · ${Math.ceil(left)} s` : spent ? '<b>Reading time is up</b> the clock runs' : '';
    }, `${Math.ceil(left)}|${spent}`);
  }

  /** A box sets out. */
  box(by: 'ants' | 'bee'): void {
    this.tell(`<span>${by === 'bee' ? 'a bee brings a box' : 'ants carry in a box'}</span>`, '#ffb547');
  }

  /** A bug opened a box. */
  found(match: Match, unit: number, kind: ItemKind, look: { color: string; name: string; path: string }, kept: boolean, what?: string): void {
    this.tell(`<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="${look.path}"/></svg><b>${look.name}</b><span>${match.units[unit].name}: ${kept ? 'kept for later' : what ?? WHAT[kind]}</span>`, look.color);
  }

  /** `windAngle`: screen angle of the wind in radians (0 = right, positive = clockwise). */
  /** `computer`: this side does not play the turn (the computer, or online the other); `watching`: online, the name of who does. */
  /** A gale's way, worked out for the HUD. */
  private readonly dir = new Float64Array(3);

  renderMatch(match: Match, windAngle: number, computer = false, watching = ''): void {
    const u = match.activeUnit;
    const team = match.teams[u.team];

    const seconds = match.phase === 'aim' ? Math.ceil(match.turnTicks / TICK_RATE) : match.phase === 'flight' && match.retreatTicks > 0 ? Math.ceil(match.retreatTicks / TICK_RATE) : -1;
    const what = match.phase === 'aim' ? '' : seconds >= 0 ? 'retreat' : '';
    this.set('clock', () => {
      const digits = this.clock.firstElementChild as HTMLElement;
      digits.innerHTML = seconds >= 0 ? letters(String(seconds), { fill: '#1b1206', ink: 'none', shadow: 'none', outline: 0, drop: 0 }) : '<b></b><b></b><b></b>';
      (this.clock.lastElementChild as HTMLElement).textContent = what;
      const urgent = match.phase === 'aim' && seconds <= URGENT;
      this.clock.classList.toggle('urgent', urgent);
      this.clock.classList.toggle('retreat', what !== '');
      if (urgent) {
        this.clock.classList.remove('tick');
        void this.clock.offsetWidth;
        this.clock.classList.add('tick');
      }
    }, `${seconds}|${what}`);

    const strength = Math.min(1, Math.sqrt(match.windX * match.windX + match.windZ * match.windZ) / (WIND_MAX * Math.SQRT2));
    ((this.wind.children[1] as HTMLElement).firstElementChild as SVGElement).style.transform = `rotate(${windAngle.toFixed(2)}rad)`;
    this.set('wind', () => {
      const n = strength < 0.02 ? 0 : Math.max(1, Math.round(strength * 5));
      [...this.wind.children[2].children].forEach((k, i) => k.classList.toggle('on', i < n));
      this.wind.classList.toggle('calm', n === 0);
      this.wind.classList.toggle('strong', n >= 4);
    }, strength.toFixed(2));

    this.teams.forEach((t, i) => {
      const h = match.teamHealth(i);
      const own = WEAPONS[specialOf(match, i)];
      t.card.root.style.display = own ? '' : 'none';
      if (own) t.card.show(own, match.skill[i] / SKILL_FULL, '');
      this.set(`team${i}`, () => {
        const f = `${((h / t.max) * 100).toFixed(1)}%`;
        t.fill.style.width = f;
        t.trail.style.width = f;
        t.total.textContent = String(h);
        if (this.last.get(`was${i}`) !== undefined && Number(this.last.get(`was${i}`)) > h) {
          t.root.classList.remove('hurt');
          void t.root.offsetWidth;
          t.root.classList.add('hurt');
        }
        this.last.set(`was${i}`, String(h));
      }, String(h));
      this.set(`turn${i}`, () => t.root.classList.toggle('on', u.team === i && match.phase !== 'over'), `${u.team}|${match.phase === 'over'}`);
      let k = 0;
      for (const q of match.units) {
        if (q.team !== i) continue;
        const chip = t.chips[k++];
        this.set(`gift${q.id}`, () => {
          chip.root.classList.toggle('fused', q.fuse);
          chip.root.classList.toggle('boosted', q.boost);
        }, `${q.fuse}|${q.boost}`);
        this.set(`unit${q.id}`, () => {
          chip.bar.style.width = `${Math.max(0, (q.bug.health / q.bug.maxHealth) * 100).toFixed(0)}%`;
          chip.root.classList.toggle('dead', !q.bug.alive);
          chip.root.classList.toggle('active', q === u && q.bug.alive);
        }, `${q.bug.health}|${q.bug.alive}|${q === u}`);
      }
    });

    this.set('call', () => {
      this.deck.classList.toggle('away', computer);
      if (match.phase !== 'aim') return;
      this.call.innerHTML = letters(u.name.toUpperCase(), { fill: TEAM[u.team] ?? '#f6efdf' }) + `<span>${watching ? `${watching} plays` : computer ? 'the computer is up' : 'your turn'}</span>`;
      this.call.classList.remove('on');
      void this.call.offsetWidth;
      this.call.classList.add('on');
    }, `${match.turnNumber}|${computer}|${watching}`);

    // the hand: what every bug has
    this.set('hand', () => {
      const own = this.cards.filter((c) => actionOf(c.index).category === 'common' && match.has(u, c.index)).slice(0, HAND);
      this.slots = own.map((c) => c.index);
      const slots = own.map((c, i) => this.slotOf(c, i + 1, match, u.team));
      fan(slots, FAN);
      this.hand.replaceChildren(...slots);
      this.hand.classList.remove('deal');
      void this.hand.offsetWidth;
      this.hand.classList.add('deal');
      this.hand.style.setProperty('--c', TEAM[u.team] ?? '#ffb547');
    }, `${u.bug.species.id}|${u.team}|${match.turnNumber}`);
    this.inventory?.update(match, u, computer || (match.phase !== 'aim' && match.phase !== 'special'));
    this.set('weapon', () => {
      for (const c of this.cards) c.root.parentElement?.classList.toggle('on', c.index === match.weapon);
    }, `${match.weapon}|${match.turnNumber}`);
    this.set('spent', () => this.deck.classList.toggle('spent', match.phase !== 'aim' && match.phase !== 'special'), match.phase);

    const power = match.charging ? match.power : 0;
    this.set('power', () => {
      (this.power.firstElementChild as HTMLElement).style.width = `${(power * 100).toFixed(0)}%`;
      this.power.classList.toggle('on', match.charging);
      this.deck.classList.toggle('charging', match.charging);
      this.power.classList.toggle('hot', power > 0.85);
    }, `${power.toFixed(2)}|${match.charging}`);

    // the aim angle above the horizon, in degrees, for fine aiming
    const marking = marked(match.currentWeapon) && match.stance;
    const comb = match.currentWeapon.kind === 'comb';
    // (a comb: how many enemies it would hurt there)
    const mark = match.mark;
    // (where the wind carries it: the ring shows it there)
    const landing = comb && mark ? match.combLanding(mark) : null;
    const inReach = landing ? match.units.filter((q) => q.team !== u.team && q.bug.alive && match.combReach(landing, q, match.currentWeapon.coverRadius) >= 0).length : 0;
    // (and how far the wind will carry it as it falls)
    const drift = comb ? Math.hypot(...match.combDrift()) : 0;
    // (a gale: who it would take, and that it turns the wind)
    const gale = match.currentWeapon.kind === 'gale' && match.stance && match.phase === 'aim';
    const inPath = gale ? match.galeHits(u, match.currentWeapon, galeDirection(u.bug, u.aimH, u.aimV, this.dir)).length : 0;
    // (a class's skill: what it would take now)
    const sw = match.currentWeapon;
    const left = sw.start !== undefined ? ` · ${match.usesLeft(u.team, match.weapon)} left` : '';
    const skill =
      sw.kind === 'melee'
        ? ((g) => (g ? `<b>${sw.name}</b> fire: it bites ${g.name} and throws it over its back` : `<b>${sw.name}</b> nobody right before it: walk right up to an enemy and face it`))(match.gripTarget(u, sw))
        : sw.kind === 'mend'
          ? `<b>${sw.name}</b> ${match.mendTarget(u, sw) ? 'fire: your wall or bridge near it grows back whole' : 'no wall or bridge of yours to mend near it'}${left} · the turn goes on`
          : sw.kind === 'scent'
            ? ((q) => (q ? `<b>${sw.name}</b> fire: mark ${q.name}; you see it through walls for two of your turns, and your next blow on it hurts a quarter more` : `<b>${sw.name}</b> turn to face an enemy (no further than ${sw.reach})`))(match.scentTarget(u, sw)) + `${left} · the turn goes on`
            : sw.kind === 'wire'
              ? `<b>${sw.name}</b> ${match.wireAt(u, sw) ? 'fire: a thread across the ground just before it; the first enemy that walks over it is held' : 'no ground before it to string it on'}${left} · the turn goes on`
              : sw.kind === 'pounce'
                ? ((q) => (q ? `<b>${sw.name}</b> fire: it leaps onto ${q.name} and bites` : `<b>${sw.name}</b> turn to face an enemy, no further than ${sw.reach}, nothing between`))(match.pounceTarget(u, sw))
                : sw.kind === 'dragline'
                  ? ((p) => (p ? `<b>${sw.name}</b> fire: it pulls itself to where it aims (${Math.round(Math.hypot(p[0] - u.bug.x, p[1] - u.bug.y, p[2] - u.bug.z))} units) and holds on` : `<b>${sw.name}</b> aim at a wall or ceiling, no further than ${sw.reach}`))(match.draglineAt(u, sw)) + `${left} · the turn goes on`
                  : sw.kind === 'dead'
                    ? `<b>${sw.name}</b> fire: it lies on its back till its next turn, instead of a shot; nobody aims at it, the first blow takes half${left}`
                    : sw.kind === 'ward'
                      ? ((q) => (q ? `<b>${sw.name}</b> fire: it guards ${q.name}; the first blow on it till your next turn hits the shield` : `<b>${sw.name}</b> no ally near it (up to ${sw.reach})`))(match.wardOf(u, sw)) + `${left} · the turn goes on`
                      : sw.kind === 'glide'
                        ? `<b>${sw.name}</b> ${match.glideWay(u) ? 'fire: it glides along your aim, slowly, carried by the wind' : 'aim along, not straight up'}${left} · the turn goes on`
                        : sw.kind === 'heal'
                          ? ((q) => (q ? `<b>${sw.name}</b> fire: nectar for ${q.name}` : `<b>${sw.name}</b> no hurt ally near it (up to ${sw.reach})`))(match.shareWith(u, sw)) + `${left} · the turn goes on`
                          : sw.kind === 'alarm'
                            ? `<b>${sw.name}</b> fire: it and ${Math.max(0, match.alarmOf(u, sw).length - 1)} ${match.alarmOf(u, sw).length === 2 ? 'ally' : 'allies'} near it hit a fifth harder with their next blow${left} · the turn goes on`
                            : sw.kind === 'hum'
                              ? `<b>${sw.name}</b> fire: ${((n) => (n === 0 ? 'nobody near it to push' : n === 1 ? 'pushes 1 bug away' : `pushes ${n} bugs away`))(match.humOf(u, sw).length)}, unhurt${left} · the turn goes on`
                              : '';
    // (a Silk Swing: aimed, where its thread would hold; on it, what the keys do)
    const swingAim = match.currentWeapon.kind === 'swing' && match.stance && match.phase === 'aim';
    const swingHold = swingAim ? match.swingAt(u, match.currentWeapon) : null;
    let aim = computer
      ? ''
      : match.phase === 'aim' && match.balloons.has(u.id) && !u.bug.grounded
        ? `<b>under a balloon</b> space: pop it, and fall from here · or shoot from up here · it pops when the turn ends`
      : match.swing && !match.swing.free && match.swing.unit === u.id
        ? `<b>${match.currentWeapon.name}</b> W/S reel in or out · A/D lean · Q (or the fire key) let go · ${Math.max(0, Math.ceil(match.swing.ticks / TICK_RATE))} s`
      : swingAim
        ? swingHold
          ? `<b>${match.currentWeapon.name}</b> it holds ${Math.round(swingHold[1] - u.bug.y)} up, ${Math.round(Math.hypot(swingHold[0] - u.bug.x, swingHold[2] - u.bug.z))} along · the dots are its swing, hotter where it bites harder · the fire key: shoot the thread`
          : `<b>${match.currentWeapon.name}</b> ${match.swingWhy(u, match.currentWeapon)}`
      : gale
        ? `<b>${match.currentWeapon.name}</b> ${inPath === 0 ? 'nobody in its path' : inPath === 1 ? '1 bug in its path' : `${inPath} bugs in its path`} · A/D turn it · the next turn's wind blows its way · its slot again (or Q): beat it up`
      : match.phase === 'aim' && skill
        ? skill
      : marking && !match.mark
        ? comb && match.markWhy === 'not flat'
          ? 'it falls straight down: point at ground that faces up'
          : comb && match.markWhy === 'too far'
            ? 'point at a spot nearer to it'
            : comb
              ? 'point at the ground to mark where the comb is let go'
              : 'point at a spot nearer to it'
        : marking
          ? comb
            ? !landing
              ? 'the wind would carry it off the edge · point elsewhere'
              : `${inReach === 0 ? 'nobody in reach' : inReach === 1 ? '1 enemy in reach' : `${inReach} enemies in reach`}${drift >= 0.5 ? ` · the wind carries it about ${Math.max(1, Math.round(drift))} ${Math.round(drift) > 1 ? 'units' : 'unit'}: the ring is where it lands` : ''} · click (or the fire key) to drop it · W/S move, right drag turns the view`
            : 'point at a spot, click (or the fire key) to call them · W/S move, right drag turns the view'
          : match.underground
            ? ''
            : match.inTunnel
              ? 'in a tunnel · W: forward · S: back'
              : match.phase === 'aim' && match.currentWeapon.kind === 'burrow'
              ? match.burrowPath(u, 0, this.way).length < 12
                ? `<b>${match.currentWeapon.name}</b> cannot dig here: the ground is too thin, or hard`
                : `<b>${match.currentWeapon.name}</b> hold fire to set the length · digs the way it faces`
              : match.phase === 'aim'
            ? `<b>${match.currentWeapon.name}</b> aim ${((Math.atan2(u.aimV, u.aimH) * 180) / Math.PI).toFixed(1)}°${u.bug.species.flight ? ` · ${u.bug.flying ? 'run: up, jump: let go' : u.bug.grounded ? 'jump twice: fly' : 'jump: fly'} · breath ${Math.round((u.bug.breath / (u.bug.species.flight * TICK_RATE)) * 100)}%` : ''}`
            : '';
    if (aim && match.phase === 'aim' && match.currentWeapon.start === undefined && !match.stance && !match.inTunnel) {
      const tags = tagsOf(match.currentWeapon.id).filter((q) => q === 'fire' || q === 'electric');
      if (tags.length) aim += ` · ${tags.join(' ')}`;
      const s = match.builtAhead(u, 45);
      const word = s ? wordFor(match.currentWeapon.id, s.weapon.id) : '';
      if (s && word) aim += ` · <b>${word}: ${s.weapon.name}</b>`;
    }
    // (its side's honey holds enemies: fire on it sets them in caramel)
    if (aim && match.phase === 'aim' && !match.stance && tagsOf(match.currentWeapon.id).includes('fire') && match.webs.some((w) => w.honey && !w.hardened && w.paste === u.team && match.units.some((q) => q.team !== u.team && q.web === w.id)))
      aim += ' · <b>fire on your honey sets them in caramel</b>';
    // (held in honey: what it costs, and how to get out)
    if (aim && match.phase === 'aim' && !match.stance && match.chargeCap(u) < 1) aim = `<b>held in honey</b> walk or jump to pull free · shots charge to ${Math.round(match.chargeCap(u) * 100)}% · ${aim}`;
    if (aim && match.currentWeapon.start !== undefined && !match.currentWeapon.alone && !match.inTunnel) aim = match.going ? `<b>${match.currentWeapon.name}</b> on its way` : `<b>${match.currentWeapon.name}</b> ${match.currentWeapon.kind === 'bridge' ? 'click its near end, then its far one' : match.currentWeapon.kind === 'shelter' ? 'click where it goes to hide' : 'click where it stands · wheel turns it'} · right click drops it · fire key: right here`;
    if (aim && match.built && (match.currentWeapon.kind === 'wall' || match.currentWeapon.kind === 'bridge')) aim += ' · once a turn';
    // (which buttons aim and fire, till the player has used them; and how to call a shot off while it charges)
    if (aim && this.aimHint && match.phase === 'aim' && !match.stance && !match.inTunnel && !match.going && match.currentWeapon.start === undefined && match.currentWeapon.kind !== 'burrow') aim += ` <span class="keys">${this.aimHint}</span>`;
    this.showFlock(match, computer);
    this.set('aim', () => (this.aim.innerHTML = aim), aim);

    const banner = match.phase !== 'over' || document.body.classList.contains('menu') ? '' : match.winner >= 0 ? `${team.name ? match.teams[match.winner].name : ''} win` : 'Nobody left';
    this.set('banner', () => {
      this.banner.style.display = banner ? 'block' : 'none';
      this.banner.innerHTML = banner ? letters(banner.replace('Cockroaches', 'Roaches'), { fill: TEAM[match.winner] ?? '#ffb547' }) : '';
    }, banner);
  }

  /** A swarm is aimed or flown: the rings, what they add, the time, the keys. */
  private showFlock(match: Match, computer: boolean): void {
    const q = match.flock;
    const aiming = !q && match.stance && match.currentWeapon.kind === 'flock';
    const rings = q ? q.rings : match.rings;
    const left = q ? q.left / FLOCK_TICKS : 1;
    const taken = q ? q.taken : 0;
    // (one it flew past: one after it is taken)
    const last = rings.reduce((n, r, i) => (r.taken ? i : n), -1);
    const state = rings.map((r, i) => (r.taken ? 'got' : i < last ? 'lost' : '')).join('|');
    this.set('flockOn', () => {
      this.flock.classList.toggle('on', q !== null || aiming);
      this.flock.classList.toggle('late', q !== null && q.age > 170);
      this.flock.classList.toggle('low', q !== null && q.left < 120);
    }, `${q !== null}|${aiming}|${q ? q.age > 170 : 0}|${q ? q.left < 120 : 0}`);
    this.set('flockRings', () => {
      const cells = this.flock.querySelectorAll<HTMLElement>('.cells i');
      const now = state.split('|');
      cells.forEach((c, i) => {
        c.className = now[i] ?? '';
        c.style.display = i < rings.length ? '' : 'none';
      });
      (this.flock.querySelector('em') as HTMLElement).textContent = taken > 0 ? `+${taken * RING_DAMAGE}` : '';
    }, `${state}|${taken}`);
    this.set('flockTime', () => ((this.flock.querySelector('.fuel b') as HTMLElement).style.transform = `scaleX(${left.toFixed(3)})`), left.toFixed(3));
    this.set('flockKeys', () => {
      (this.flock.querySelector('p') as HTMLElement).innerHTML = computer ? '' : aiming ? '<kbd>mouse</kbd> aim <kbd class="go">click</kbd> or <kbd>Q</kbd> fly' : '<kbd>mouse</kbd> steer, or <kbd>A</kbd><kbd>D</kbd><kbd>W</kbd><kbd>S</kbd>';
    }, `${computer}|${aiming}`);
  }

  private set(key: string, apply: () => void, value: string): void {
    if (this.last.get(key) === value) return;
    this.last.set(key, value);
    apply();
  }
}
