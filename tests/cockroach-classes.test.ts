import { describe, expect, it } from 'vitest';
import { Brain, SKILLS } from '../src/game/brain';
import { Match, NO_INPUT, type MatchEvent, type MatchInput } from '../src/game/match';
import type { Item } from '../src/game/items';
import { ANT, COCKROACH, type BugSpecies } from '../src/game/species';
import { BODYGUARD, GLIDE, PLAY_DEAD, SOLDER_BLOB, WEAPONS, type Weapon } from '../src/game/weapons';
import type { Terrain } from '../src/terrain/Terrain';
import { world } from './helpers/worlds';
import { even } from './helpers/even';

const at = (w: Weapon): number => WEAPONS.indexOf(w);
const plain = (): Terrain => world(4, 2, 2, (_i, j) => j - 10);
const BLAST: Weapon = { ...SOLDER_BLOB, id: 'capacitor', blastRadius: 3, damage: 40 };

function run(m: Match, ticks: number, input: Partial<MatchInput> = {}): MatchEvent[] {
  const events: MatchEvent[] = [];
  for (let n = 0; n < ticks; n++) {
    m.step({ ...NO_INPUT, ...input });
    events.push(...m.events);
  }
  return events;
}
function use(m: Match, w: Weapon): MatchEvent[] {
  run(m, 1, { weapon: at(w) });
  return run(m, 1, { fire: true });
}
function pass(m: Match): MatchEvent[] {
  const n = m.turnNumber;
  const out: MatchEvent[] = [];
  for (let k = 0; k < 5000 && m.turnNumber === n && m.phase !== 'over'; k++) {
    m.step(NO_INPUT);
    out.push(...m.events);
  }
  return out;
}
const roaches = (m: Match) => m.units.filter((u) => u.team === 0);
const enemy = (m: Match) => m.units.find((u) => u.team === 1)!;

/** Cockroaches of these classes (at x 20, 22.5...) against one bug of `foe` at `ex`; all at full health, facing +x. */
function setup(members: string[], ex = 44, foe: BugSpecies = ANT, gap = 2.5): Match {
  const t = plain();
  const m = new Match(t, [{ name: 'A', species: COCKROACH, color: 0, size: members.length, members }, { name: 'B', species: foe, color: 0, size: 1 }], 1, { placeBugs: false, wind: 0 });
  even(m);
  roaches(m).forEach((u, k) => u.bug.drop(t, 20 + k * gap, 32));
  enemy(m).bug.drop(t, ex, 32);
  run(m, 60, { faceX: 1 });
  for (const u of m.units) u.bug.health = u.bug.maxHealth;
  return m;
}
/** What a blast takes from `u`, its middle `dx` along x from it. */
const blast = (m: Match, u: { bug: { x: number; y: number; z: number; health: number } }, dx = 1.5, w: Weapon = BLAST): number => {
  const was = u.bug.health;
  m.explode(u.bug.x + dx, u.bug.y, u.bug.z, w);
  return was - u.bug.health;
};

describe('Cockroach classes', () => {
  it("each class's skill is its own bugs' only", () => {
    const m = setup(['scuttler', 'shield', 'flyer']);
    const [scuttler, shield, flyer] = roaches(m);
    const skills = [PLAY_DEAD, BODYGUARD, GLIDE];
    expect(skills.map((w) => m.has(scuttler, at(w)))).toEqual([true, false, false]);
    expect(skills.map((w) => m.has(shield, at(w)))).toEqual([false, true, false]);
    expect(skills.map((w) => m.has(flyer, at(w)))).toEqual([false, false, true]);
    expect([PLAY_DEAD, BODYGUARD, GLIDE].map((w) => m.stock[0][at(w)])).toEqual([2, 2, 3]);
  });

  it('Play Dead: instead of a shot; the first blow takes half, the next all; it gets up as its turn comes', () => {
    const control = setup(['scuttler']);
    const full = blast(control, roaches(control)[0]);
    const m = setup(['scuttler']);
    const s = roaches(m)[0];
    const events = use(m, PLAY_DEAD);
    expect(events.some((e) => e.type === 'playDead' && e.on)).toBe(true);
    expect(m.phase).toBe('flight');
    expect(m.playingDead(s)).toBe(true);
    s.bug.health = s.bug.maxHealth;
    expect(blast(m, s)).toBe(Math.round(full * 0.5));
    s.bug.health = s.bug.maxHealth;
    expect(blast(m, s)).toBe(full);
    pass(m);
    const back = pass(m);
    expect(m.activeUnit).toBe(s);
    expect(back.some((e) => e.type === 'playDead' && !e.on)).toBe(true);
    expect(m.playingDead(s)).toBe(false);
  });

  it('Bodyguard: the first blow on the ally nearest it goes to the shield; the next one does not; the turn goes on', () => {
    const m = setup(['shield', 'scuttler'], 44, ANT, 3);
    const [shield, ally] = roaches(m);
    const events = use(m, BODYGUARD);
    expect(events.find((e) => e.type === 'bodyguard')).toMatchObject({ unit: shield.id, ward: ally.id, took: false });
    expect(m.phase).toBe('aim');
    // (a small blast on the far side of the ally: it does not reach the shield itself)
    const small: Weapon = { ...BLAST, blastRadius: 1.6, damage: 30 };
    const was = shield.bug.health;
    expect(blast(m, ally, 1.2, small)).toBe(0);
    expect(shield.bug.health).toBeLessThan(was);
    expect(blast(m, ally, 1.2, small)).toBeGreaterThan(0);
    // (nobody near: it says why)
    const alone = setup(['shield', 'scuttler'], 44, ANT, 12);
    const no = use(alone, BODYGUARD).find((e) => e.type === 'noRoom');
    expect(no && no.type === 'noRoom' && no.why).toBe('no ally near it (up to 6)');
  });

  it('Glide: far along its aim, slowly, carried by the wind; it lands softly; the turn goes on', () => {
    const m = setup(['flyer']);
    const f = roaches(m)[0];
    f.aimH = 1;
    f.aimV = 0;
    const x0 = f.bug.x;
    const z0 = f.bug.z;
    m.windZ = 4;
    const events = use(m, GLIDE);
    expect(events.some((e) => e.type === 'glide' && e.on)).toBe(true);
    const later = run(m, 200);
    expect(later.some((e) => e.type === 'glide' && !e.on)).toBe(true);
    expect(f.bug.grounded).toBe(true);
    expect(f.bug.x - x0).toBeGreaterThan(22);
    expect(f.bug.z - z0).toBeGreaterThan(3);
    expect(f.bug.health).toBe(f.bug.maxHealth);
    expect(m.phase).toBe('aim');
  });

  it('a shield is thrown a fifth less far by a blast; a fall hurts a flyer half; a scuttler heals from a box', () => {
    const throwOf = (cls: string): number => {
      const m = setup([cls]);
      const b = roaches(m)[0].bug;
      m.explode(b.x - 2, b.y, b.z, { ...BLAST, damage: 10 });
      return Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz);
    };
    expect(throwOf('shield')).toBeCloseTo(throwOf('scuttler') * 0.8, 4);
    const fall = (cls: string): number => {
      const m = setup([cls]);
      const b = roaches(m)[0].bug;
      b.y += 40;
      b.grounded = false;
      run(m, 200);
      return b.maxHealth - b.health;
    };
    const hard = fall('scuttler');
    expect(hard).toBeGreaterThan(4);
    expect(Math.abs(fall('flyer') - hard * 0.5)).toBeLessThanOrEqual(1);
    const m = setup(['scuttler']);
    const s = roaches(m)[0];
    s.bug.health = 50;
    const box = { id: 99, kind: 'fuse', by: 'ants', x: s.bug.x, y: s.bug.y, z: s.bug.z, vy: 0, due: 0, trip: 0 } as unknown as Item;
    (m as unknown as { open: (u: unknown, it: Item) => void }).open(s, box);
    expect(s.bug.health).toBe(60);
  });

  describe('the computer', () => {
    const turn = (m: Match, seed = 3): MatchEvent[] => {
      const brain = new Brain(SKILLS[1], seed);
      const n = m.turnNumber;
      const out: MatchEvent[] = [];
      for (let k = 0; k < 5000 && m.turnNumber === n && m.phase !== 'over'; k++) {
        m.step(brain.next(m));
        out.push(...m.events);
      }
      return out;
    };

    it('a weak scuttler with nothing good to shoot plays dead', () => {
      const m = setup(['scuttler'], 120);
      roaches(m)[0].bug.health = 20;
      expect(turn(m).some((e) => e.type === 'playDead' && e.on)).toBe(true);
    });

    it('a shield guards the ally beside it, then shoots', () => {
      const events = turn(setup(['shield', 'scuttler'], 44, ANT, 3));
      expect(events.some((e) => e.type === 'bodyguard' && !e.took)).toBe(true);
      expect(events.some((e) => e.type === 'fire')).toBe(true);
    });

    it('an enemy playing dead is not aimed at', () => {
      const m = setup(['scuttler'], 40);
      use(m, PLAY_DEAD);
      pass(m);
      expect(m.activeUnit.team).toBe(1);
      const events = turn(m);
      // (nothing to aim at: it does not shoot at the scuttler)
      const fired = events.filter((e) => e.type === 'fire');
      const hurt = events.filter((e) => e.type === 'damage' && e.unit === roaches(m)[0].id);
      expect(fired.length === 0 || hurt.length === 0).toBe(true);
    });

    it('a flyer far from every enemy glides towards it', () => {
      const m = setup(['flyer'], 110);
      expect(turn(m).some((e) => e.type === 'glide' && e.on)).toBe(true);
    });
  });
});
