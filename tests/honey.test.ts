import { describe, expect, it } from 'vitest';
import { Brain, SKILLS } from '../src/game/brain';
import { COMB_DROP, Match, NO_INPUT, SKILL_FULL, type MatchEvent, type MatchInput } from '../src/game/match';
import { RULE, TUNING, weaponSetting } from '../src/game/tuning';
import { ANT, BEE } from '../src/game/species';
import { COMB_WALL, HONEY_FALL, QUEENS_FLIGHT, SOLDER_BLOB, SPECIAL_AT, specialsAt, WEAPONS, WEB_SHOT } from '../src/game/weapons';
import { world } from './helpers/worlds';
import { even } from './helpers/even';

const AT = WEAPONS.indexOf(HONEY_FALL);
const HONEY_CHARGE = TUNING.get(RULE.honeyCharge).value;

/** Bees and ants where given on flat ground at y 10 (a wall at x 37..39 if asked), Honey Fall loaded. */
function setup(bees: [number, number][], ants: [number, number][], wall = false, shelf = false, changed: Record<string, number> = {}, wind = 0): Match {
  // (a wall at x 37..39 from the ground to y 20; or a shelf two thick at y 18..20 over x 30..50)
  const t = world(4, 2, 2, (i, j, k) =>
    Math.min(j - 10, wall && i >= 37 && i <= 39 ? Math.max(j - 20, 37 - i, i - 39) : 99, shelf ? Math.max(Math.abs(j - 19) - 1, Math.abs(i - 40) - 10, Math.abs(k - 32) - 10) : 99),
  );
  const m = new Match(
    t,
    [
      { name: 'B', species: BEE, color: 0, size: bees.length, special: 'honey-fall' },
      { name: 'A', species: ANT, color: 0, size: ants.length },
    ],
    1,
    { placeBugs: false, wind, tuning: TUNING.make(changed) },
  );
  for (const [team, list] of [bees, ants].entries()) {
    const units = m.units.filter((u) => u.team === team);
    list.forEach((p, i) => units[i].bug.drop(t, ...p));
  }
  run(m, 60);
  for (const u of m.units) u.bug.health = 100;
  even(m);
  m.skill.fill(SKILL_FULL);
  return m;
}

function run(m: Match, ticks: number, input: Partial<MatchInput> = {}): MatchEvent[] {
  const out: MatchEvent[] = [];
  for (let n = 0; n < ticks; n++) {
    m.step({ ...NO_INPUT, ...input });
    out.push(...m.events);
  }
  return out;
}

/** Pick it, mark the spot, let the comb go. */
function drop(m: Match, mark: [number, number, number]): MatchEvent[] {
  run(m, 1, { weapon: AT });
  run(m, HONEY_FALL.sceneTicks + 1);
  expect(m.stance).toBe(true);
  run(m, 2, { mark });
  return run(m, 1, { fire: true });
}

const ants = (m: Match): Match['units'] => m.units.filter((u) => u.team === 1);
/** Whose turn it is (whose fire it is, then), for a test. */
const side = (m: Match, team: number): void => {
  (m as unknown as { active: number }).active = m.units.findIndex((u) => u.team === team && u.bug.alive);
};

describe('Honey Fall', () => {
  it("is the bee's second special, played to at its level", () => {
    expect(specialsAt('bee', 1)).toEqual([QUEENS_FLIGHT]);
    expect(specialsAt('bee', SPECIAL_AT[1])).toEqual([QUEENS_FLIGHT, HONEY_FALL]);
  });

  it('a comb falls onto the mark and lands COMB_DROP ticks later: it hurts every enemy near, the nearer the worse, and no friend', () => {
    const m = setup([[20, 32], [41, 30]], [[40, 32], [40, 37], [40, 50]]);
    const e = drop(m, [40, 10, 32]);
    const c = e.find((q): q is Extract<MatchEvent, { type: 'comb' }> => q.type === 'comb');
    expect(c?.ticks).toBe(COMB_DROP);
    expect(c?.high).toBeGreaterThan(10);
    // (nothing yet, while it falls)
    const before = run(m, COMB_DROP - 2);
    expect(before.some((q) => q.type === 'combHit')).toBe(false);
    expect(ants(m)[0].bug.health).toBe(100);
    const after = run(m, 4);
    const hit = after.find((q): q is Extract<MatchEvent, { type: 'combHit' }> => q.type === 'combHit');
    expect(hit?.units).toEqual([ants(m)[0].id, ants(m)[1].id]);
    run(m, 120);
    const [a, b, far] = ants(m);
    expect(a.bug.health).toBeLessThanOrEqual(100 - HONEY_FALL.damage + 2);
    expect(b.bug.health).toBeGreaterThan(a.bug.health);
    expect(b.bug.health).toBeLessThan(100);
    expect(far.bug.health).toBe(100);
    for (const u of m.units) if (u.team === 0) expect(u.bug.health).toBe(100);
  });

  it('leaves a wide puddle of honey that holds the enemies in it, not the bees, for its turns', () => {
    const m = setup([[20, 32], [41, 30]], [[40, 32], [40, 37], [40, 50]]);
    drop(m, [40, 10, 32]);
    run(m, COMB_DROP + 30);
    const honey = m.webs.filter((w) => w.honey);
    expect(honey.length).toBe(1);
    expect(honey[0].radius).toBe(HONEY_FALL.webRadius);
    expect(honey[0].turns).toBe(HONEY_FALL.webTurns * 2);
    run(m, 400);
    const [a, b, far] = ants(m);
    expect(a.web).toBe(honey[0].id);
    expect(b.web).toBe(honey[0].id);
    expect(far.web).toBe(-1);
    expect(m.units.find((u) => u.team === 0 && u.bug.x > 35)?.web).toBe(-1);
  });

  it('is marked only on ground that faces up: it falls straight down', () => {
    const m = setup([[20, 32]], [[50, 32]], true);
    run(m, 1, { weapon: AT });
    run(m, HONEY_FALL.sceneTicks + 1);
    // (the wall's side)
    run(m, 2, { mark: [37, 15, 32] });
    expect(m.mark).toBe(null);
    run(m, 2, { mark: [30, 10, 32] });
    expect(m.mark).not.toBe(null);
  });

  it('fire of its own side hardens its honey into caramel: solid ground, an enemy set in it and burnt, still held a round longer', () => {
    const m = setup([[20, 32]], [[40, 32]]);
    drop(m, [40, 10, 32]);
    run(m, COMB_DROP + 200);
    const ant = ants(m)[0];
    const h = m.webs.find((w) => w.honey) as NonNullable<(typeof m.webs)[number]>;
    expect(ant.web).toBe(h.id);
    expect(m.field.sample(h.x + 2.5, h.y + 0.8, h.z)).toBeGreaterThan(0);
    const y0 = ant.bug.y;
    const hp = ant.bug.health;
    side(m, 0);
    m.explode(h.x + 2, h.y + 1, h.z, { ...SOLDER_BLOB, blastRadius: 1, damage: 0 });
    const e = m.events;
    const c = e.find((q): q is Extract<MatchEvent, { type: 'caramel' }> => q.type === 'caramel');
    expect(c?.units).toEqual([ant.id]);
    // (the honey stays, hardened, a round longer; the ant is in a hole in the caramel, burnt)
    expect(h.hardened).toBe(true);
    expect(h.turns).toBe(2);
    expect(m.field.sample(h.x + 2.5, h.y + 0.8, h.z)).toBeLessThan(0);
    expect(ant.bug.health).toBeLessThanOrEqual(hp - 20);
    expect(e.some((q) => q.type === 'reacted' && q.word === 'set in caramel')).toBe(true);
    run(m, 60);
    expect(ant.bug.alive).toBe(true);
    expect(ant.bug.y).toBeLessThan(y0 + 0.5);
    expect(ant.web).toBe(h.id);
    expect(m.encased(ant)).toBe(true);
    // (it hardens once)
    m.explode(h.x - 2, h.y + 1, h.z, { ...SOLDER_BLOB, blastRadius: 1, damage: 0 });
    expect(m.events.some((q) => q.type === 'caramel')).toBe(false);
    // (the ants' turn comes and goes past it: it skips it; then the honey gives and it is free)
    const skipped: MatchEvent[] = [];
    for (let n = 0; n < 60 * 200 && m.turnNumber < 6; n++) {
      m.step(NO_INPUT);
      skipped.push(...m.events);
      expect(m.activeUnit === ant && m.phase === 'aim' && m.encased(ant)).toBe(false);
    }
    expect(skipped.some((q) => q.type === 'reacted' && q.unit === ant.id && q.word.startsWith('set fast'))).toBe(true);
    expect(m.encased(ant)).toBe(false);
  });

  it('one set in caramel skips one turn of its own, not more, even alone on its side; all set: no stall', () => {
    const m = setup([[20, 32]], [[40, 32]]);
    drop(m, [40, 10, 32]);
    run(m, COMB_DROP + 200);
    const ant = ants(m)[0];
    const h = m.webs.find((w) => w.honey) as NonNullable<(typeof m.webs)[number]>;
    side(m, 0);
    m.explode(h.x + 2, h.y + 1, h.z, { ...SOLDER_BLOB, blastRadius: 1, damage: 0 });
    expect(m.encased(ant)).toBe(true);
    // (the bees play, the ant skips once, the bees play again, then the ant plays)
    const played: number[] = [];
    let skips = 0;
    for (let n = 0; n < 60 * 300 && played.length < 4; n++) {
      m.step(NO_INPUT);
      for (const q of m.events) {
        if (q.type === 'turn') played.push(m.units[q.unit].team);
        if (q.type === 'reacted' && q.word.startsWith('set fast')) skips++;
      }
    }
    expect(skips).toBe(1);
    expect(played.filter((t) => t === 1).length).toBeGreaterThanOrEqual(1);
    expect(played.slice(0, 3)).toContain(1);
  });

  it('marked under a low ceiling, with no wind, it lands where it is marked', () => {
    const m = setup([[20, 32]], [[60, 50]], false, true);
    // (under the shelf at y 18..20 over x 30..50: room of about 8; and lower still)
    const land = m.combLanding({ x: 36, y: 10, z: 32, nx: 0, ny: 1, nz: 0 });
    expect(land).not.toBe(null);
    expect(Math.abs((land?.x ?? 0) - 36)).toBeLessThan(0.5);
  });

  it('under a ceiling only 2.5 over the ground it still lands, not lost', () => {
    const tt = world(4, 2, 2, (i, j) => Math.min(j - 10, Math.max(Math.abs(j - 13.5) - 1, Math.abs(i - 40) - 8)));
    const m = new Match(tt, [{ name: 'B', species: BEE, color: 0, size: 1, special: 'honey-fall' }, { name: 'A', species: ANT, color: 0, size: 1 }], 1, { placeBugs: false, wind: 0 });
    const land = m.combLanding({ x: 40, y: 10, z: 32, nx: 0, ny: 1, nz: 0 });
    expect(land).not.toBe(null);
    expect(Math.abs((land?.y ?? 0) - 10)).toBeLessThan(0.6);
  });

  it('is not let go where the wind would carry it out of the world', () => {
    const m = setup([[20, 32]], [[60, 50]], false, false, { 'honey.drift': 3 }, 5);
    const [dx, dz] = m.combDrift();
    const mx = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? m.field.W - 4 : 4) : 40;
    const mz = Math.abs(dx) > Math.abs(dz) ? 32 : dz > 0 ? m.field.D - 4 : 4;
    run(m, 1, { weapon: AT });
    run(m, HONEY_FALL.sceneTicks + 1);
    run(m, 2, { mark: [mx, 10, mz] });
    const e = run(m, 2, { fire: true });
    expect(e.some((q) => q.type === 'comb')).toBe(false);
    expect(m.stance).toBe(true);
  });

  it('a bee in its own honey is lifted onto the caramel, not set in it', () => {
    const m = setup([[20, 32], [41, 33]], [[40, 32]]);
    const bee = m.units.filter((u) => u.team === 0)[1];
    drop(m, [40, 10, 32]);
    run(m, COMB_DROP + 200);
    const h = m.webs.find((w) => w.honey) as NonNullable<(typeof m.webs)[number]>;
    const y0 = bee.bug.y;
    side(m, 0);
    m.explode(h.x - 2, h.y + 1, h.z, { ...SOLDER_BLOB, blastRadius: 1, damage: 0 });
    expect(bee.bug.y).toBeGreaterThan(y0 + 0.5);
    expect(h.set?.includes(bee.id)).toBe(false);
    expect(m.encased(bee)).toBe(false);
  });

  it("the other side's fire burns even hardened honey away, and frees those set in it", () => {
    const m = setup([[20, 32]], [[40, 32]]);
    drop(m, [40, 10, 32]);
    run(m, COMB_DROP + 200);
    const ant = ants(m)[0];
    const h = m.webs.find((w) => w.honey) as NonNullable<(typeof m.webs)[number]>;
    side(m, 0);
    m.explode(h.x + 2, h.y + 1, h.z, { ...SOLDER_BLOB, blastRadius: 1, damage: 0 });
    expect(m.encased(ant)).toBe(true);
    side(m, 1);
    m.explode(h.x - 2, h.y + 1, h.z, { ...SOLDER_BLOB, blastRadius: 1, damage: 0 });
    expect(m.webs.includes(h)).toBe(false);
    run(m, 2);
    expect(m.encased(ant)).toBe(false);
    expect(ant.web).toBe(-1);
  });

  it('one that pulled free is not held again by the same honey, and is not set in its caramel', () => {
    const m = setup([[20, 32]], [[40, 32]]);
    drop(m, [40, 10, 32]);
    run(m, COMB_DROP + 30);
    const ant = ants(m)[0];
    const h = m.webs.find((w) => w.honey) as NonNullable<(typeof m.webs)[number]>;
    (h.freed ??= []).push(ant.id);
    run(m, 30);
    expect(ant.web).toBe(-1);
    side(m, 0);
    m.explode(h.x + 2, h.y + 1, h.z, { ...SOLDER_BLOB, blastRadius: 1, damage: 0 });
    expect(h.set?.includes(ant.id)).toBe(false);
  });

  it('a wall in the way of the wind stops the comb beside it; it does not cross it', () => {
    const m = setup([[20, 32]], [[60, 50]], true, false, { 'honey.drift': 3 }, 5);
    const [dx] = m.combDrift();
    // (the wall at x 37..39: a mark on the side the wind blows towards it)
    const mx = dx > 0 ? 35 : 41;
    const land = m.combLanding({ x: mx, y: 10, z: 32, nx: 0, ny: 1, nz: 0 });
    if (Math.abs(dx) > 1) {
      expect(land).not.toBe(null);
      const l = land as NonNullable<typeof land>;
      expect(dx > 0 ? l.x < 37 : l.x > 39).toBe(true);
      expect(l.y).toBeLessThan(11);
    }
  });

  it('its reach, honey and rounds are settings', () => {
    const m = setup([[20, 32]], [[47, 32]], false, false, { [weaponSetting(HONEY_FALL, 'cover')]: 9, [weaponSetting(HONEY_FALL, 'honey')]: 9, [weaponSetting(HONEY_FALL, 'rounds')]: 4 });
    const e = drop(m, [40, 10, 32]);
    void e;
    const hit = run(m, COMB_DROP + 4).find((q): q is Extract<MatchEvent, { type: 'combHit' }> => q.type === 'combHit');
    expect(hit?.units).toEqual([ants(m)[0].id]);
    const h = m.webs.find((w) => w.honey) as NonNullable<(typeof m.webs)[number]>;
    expect(h.radius).toBe(9);
    expect(h.turns).toBe(8);
  });

  it('pulling free of honey takes as long as its setting says', () => {
    for (const [tear, free] of [[1, true], [4, false]] as const) {
      const m = setup([[20, 32]], [[40, 32]], false, false, { 'honey.tear': tear });
      drop(m, [40, 10, 32]);
      run(m, 600);
      for (let n = 0; n < 3000 && m.activeUnit.team !== 1; n++) m.step(NO_INPUT);
      const e = run(m, 60 * 9, { move: 1 });
      expect(e.some((q) => q.type === 'freed')).toBe(free);
    }
  });

  it("the other side's fire burns the honey away: those it held are free", () => {
    const m = setup([[20, 32]], [[40, 32]]);
    drop(m, [40, 10, 32]);
    run(m, COMB_DROP + 200);
    const ant = ants(m)[0];
    const h = m.webs.find((w) => w.honey) as NonNullable<(typeof m.webs)[number]>;
    side(m, 1);
    m.explode(h.x + 2, h.y + 1, h.z, { ...SOLDER_BLOB, blastRadius: 1, damage: 0 });
    expect(m.events.some((q) => q.type === 'caramel')).toBe(false);
    expect(m.webs.some((w) => w.honey)).toBe(false);
    run(m, 2);
    expect(ant.web).toBe(-1);
  });

  it('the wind carries a falling comb: it lands down the wind of the mark, and the HUD and the computer can tell how far', () => {
    const m = setup([[20, 32]], [[46, 32]], false, false, {}, 5);
    const [dx, dz] = m.combDrift();
    expect(Math.hypot(dx, dz)).toBeGreaterThan(0.5);
    const e = drop(m, [40, 10, 32]);
    const c = e.find((q): q is Extract<MatchEvent, { type: 'comb' }> => q.type === 'comb');
    expect(c?.lost).toBe(false);
    expect(c?.lx).toBeCloseTo(40 + dx, 0);
    expect(c?.lz).toBeCloseTo(32 + dz, 0);
    const hit = run(m, COMB_DROP + 4).find((q): q is Extract<MatchEvent, { type: 'combHit' }> => q.type === 'combHit');
    expect(hit?.x).toBeCloseTo(40 + dx, 0);
  });

  it('carried over the edge of the world, its landing is none', () => {
    const m = setup([[20, 32]], [[60, 50]], false, false, { 'honey.drift': 3 }, 5);
    const [dx, dz] = m.combDrift();
    const mx = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? m.field.W - 4 : 4) : 40;
    const mz = Math.abs(dx) > Math.abs(dz) ? 32 : dz > 0 ? m.field.D - 4 : 4;
    expect(m.combLanding({ x: mx, y: 10, z: mz, nx: 0, ny: 1, nz: 0 })).toBe(null);
  });

  it('caramel sits on the ground that is there: honey whose ground was blown away is just gone', () => {
    const m = setup([[20, 32]], [[60, 50]]);
    drop(m, [40, 10, 32]);
    run(m, COMB_DROP + 30);
    const h = m.webs.find((w) => w.honey) as NonNullable<(typeof m.webs)[number]>;
    // (a deep hole under it first, then fire)
    m.field.carve(h.x, h.y - 4, h.z, 9);
    side(m, 0);
    m.explode(h.x, h.y + 3, h.z, { ...SOLDER_BLOB, blastRadius: 1, damage: 0 });
    expect(m.events.some((q) => q.type === 'caramel')).toBe(false);
    expect(m.webs.some((w) => w.honey)).toBe(false);
    // (nothing hangs in the air over the hole)
    expect(m.field.sample(h.x, h.y + 0.6, h.z)).toBeGreaterThan(0);
  });

  it('the honey a melted comb wall pours is not hardened by the very fire that melts it; the next fire does', () => {
    const m = setup([[20, 32]], [[60, 50]]);
    // (a comb wall before the bee)
    run(m, 1, { weapon: WEAPONS.indexOf(COMB_WALL), faceX: 1, faceZ: 0 });
    run(m, 2, { fire: true });
    run(m, 2);
    const s = m.structures[0];
    expect(s).toBeTruthy();
    const p = s.pieces;
    m.explode(p[33], p[34] + 1, p[35], { ...SOLDER_BLOB, blastRadius: 2, damage: 0 });
    const honey = m.webs.filter((w) => w.honey);
    expect(honey.length).toBe(1);
    expect(m.events.some((q) => q.type === 'caramel')).toBe(false);
    m.explode(honey[0].x, honey[0].y + 1, honey[0].z, { ...SOLDER_BLOB, blastRadius: 1, damage: 0 });
    expect(m.events.some((q) => q.type === 'caramel')).toBe(true);
  });

  it('a bug in honey charges a shot no further than HONEY_CHARGE; pulling free frees it alone, the honey holds the others', () => {
    const m = setup([[20, 32]], [[40, 32], [41, 35]]);
    drop(m, [40, 10, 32]);
    run(m, 600);
    const [a, b] = ants(m);
    expect(a.web).toBeGreaterThanOrEqual(0);
    expect(b.web).toBe(a.web);
    // (the ants' turn: the one whose turn it is pulls till it is free)
    for (let n = 0; n < 3000 && m.activeUnit.team !== 1; n++) m.step(NO_INPUT);
    const me = m.activeUnit;
    const other = me === a ? b : a;
    expect(m.chargeCap(me)).toBe(HONEY_CHARGE);
    const e = run(m, 60 * 10, { move: 1 });
    expect(e.some((q) => q.type === 'freed' && q.unit === me.id)).toBe(true);
    expect(m.webs.some((w) => w.honey)).toBe(true);
    expect(other.web).toBeGreaterThanOrEqual(0);
    expect(m.chargeCap(other)).toBe(HONEY_CHARGE);
  });

  it('does not hurt through solid ground: an enemy under a shelf below the mark is safe', () => {
    const m = setup([[20, 32]], [[40, 32], [45, 32]], false, true);
    const [under, on] = ants(m);
    under.bug.drop(m.field, 40, 32, 16);
    run(m, 30);
    expect(on.bug.y).toBeGreaterThan(19);
    expect(under.bug.y).toBeLessThan(13);
    drop(m, [40, 20, 32]);
    const e = run(m, COMB_DROP + 4);
    const hit = e.find((q): q is Extract<MatchEvent, { type: 'combHit' }> => q.type === 'combHit');
    expect(hit?.units).toEqual([on.id]);
  });

  it('falls from under a ceiling, not through it', () => {
    const m = setup([[20, 32]], [[60, 50]], false, true);
    const e = drop(m, [36, 10, 32]);
    const c = e.find((q): q is Extract<MatchEvent, { type: 'comb' }> => q.type === 'comb');
    expect(c?.high).toBeLessThan(9);
  });

  it('breaks a web where it lands and pours its honey there instead', () => {
    const m = setup([[20, 32]], [[60, 50]]);
    (m as unknown as { openWeb(x: number, y: number, z: number, w: unknown, g: boolean): void }).openWeb(40, 10.5, 32, WEB_SHOT, false);
    expect(m.webs.length).toBe(1);
    drop(m, [40, 10, 32]);
    run(m, COMB_DROP + 4);
    expect(m.webs.length).toBe(1);
    expect(m.webs[0].honey).toBe(true);
  });

  it('hurts as its setting says', () => {
    const m = setup([[20, 32]], [[40, 32]], false, false, { [weaponSetting(HONEY_FALL, 'damage')]: 20 });
    drop(m, [40, 10, 32]);
    run(m, COMB_DROP + 60);
    expect(ants(m)[0].bug.health).toBeGreaterThan(100 - 25);
    expect(ants(m)[0].bug.health).toBeLessThan(100);
  });

  it('the computer drops it where the enemies stand together', () => {
    const play = (seed: number): MatchEvent[] => {
      const m = setup([[20, 32]], [[60, 30], [62, 34]]);
      const b = new Brain({ ...SKILLS[2], special: 1 }, seed);
      const out: MatchEvent[] = [];
      for (let n = 0; n < 60 * 40 && m.turnNumber <= 1; n++) {
        m.step(m.activeUnit.team === 0 ? b.next(m) : NO_INPUT);
        out.push(...m.events);
      }
      return out;
    };
    const e = play(1);
    const c = e.find((q): q is Extract<MatchEvent, { type: 'comb' }> => q.type === 'comb');
    expect(c).toBeTruthy();
    expect(Math.abs((c?.x ?? 0) - 61)).toBeLessThan(4);
    expect(e.some((q) => q.type === 'combHit' && q.units.length === 2)).toBe(true);
  });

  it('the computer drops it up the wind of the enemies, and it lands on them', () => {
    let hits = 0;
    for (const seed of [1, 2, 3]) {
      const m = setup([[20, 32]], [[60, 30], [62, 34]], false, false, {}, 5);
      const b = new Brain({ ...SKILLS[2], special: 1 }, seed);
      const out: MatchEvent[] = [];
      for (let n = 0; n < 60 * 40 && m.turnNumber <= 1; n++) {
        m.step(m.activeUnit.team === 0 ? b.next(m) : NO_INPUT);
        out.push(...m.events);
      }
      if (out.some((q) => q.type === 'combHit' && q.units.length > 0)) hits++;
    }
    expect(hits).toBeGreaterThanOrEqual(2);
  });

  it('the computer sets them in caramel: fire on its own honey that holds them', () => {
    const m = setup([[30, 32]], [[40, 32], [41, 35]]);
    drop(m, [40, 10, 32]);
    run(m, COMB_DROP + 30);
    // (to the bees' next turn, the ants still held)
    for (let n = 0; n < 6000 && !(m.activeUnit.team === 0 && m.turnNumber > 1); n++) m.step(NO_INPUT);
    for (const u of ants(m)) expect(u.web).toBeGreaterThanOrEqual(0);
    const b = new Brain({ ...SKILLS[2], special: 0 }, 1);
    const out: MatchEvent[] = [];
    const turn = m.turnNumber;
    for (let n = 0; n < 60 * 40 && m.turnNumber === turn; n++) {
      m.step(b.next(m));
      out.push(...m.events);
    }
    expect(out.some((q) => q.type === 'caramel' && q.units.length > 0)).toBe(true);
  });

  it('the computer, held in honey, charges no further than it may', () => {
    // (over a few seeds it does shoot from the honey; it may dig its way out too)
    let charged = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const m = setup([[30, 32]], [[40, 32]]);
      drop(m, [40, 10, 32]);
      run(m, 600);
      const b = new Brain({ ...SKILLS[1], special: 0 }, seed);
      let most = 0;
      for (let n = 0; n < 60 * 120 && m.turnNumber <= 6; n++) {
        const held = m.activeUnit.team === 1 && m.activeUnit.web >= 0;
        m.step(m.activeUnit.team === 1 ? b.next(m) : NO_INPUT);
        if (held && m.charging) most = Math.max(most, m.power);
      }
      if (most > 0) charged++;
      expect(most).toBeLessThanOrEqual(HONEY_CHARGE + 1e-9);
    }
    expect(charged).toBeGreaterThan(0);
  });
});
