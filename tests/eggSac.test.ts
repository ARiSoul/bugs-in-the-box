import { describe, expect, it } from 'vitest';
import { Brain, SKILLS } from '../src/game/brain';
import { classOf, classSpecial } from '../src/game/classes';
import { BROOD_TICKS, broodTargets, CHARGE_TICKS, Match, NO_INPUT, SKILL_FULL, type MatchEvent, type MatchInput } from '../src/game/match';
import { ANT, SPIDER } from '../src/game/species';
import { TUNING } from '../src/game/tuning';
import { steerRoll } from '../src/game/projectile';
import { EGG_SAC, SPECIAL_AT, specialsAt, WEAPONS, WEB_BOW } from '../src/game/weapons';
import { world } from './helpers/worlds';
import { even } from './helpers/even';

const AT = WEAPONS.indexOf(EGG_SAC);

/** A spider at (30, 32) on flat ground at 10 (a wall at x 70..74 if asked), the Egg Sac loaded, facing +x; ants where given. */
function setup(foes: [number, number][], wall = false): Match {
  const t = world(4, 2, 2, (i, j) => Math.min(j - 10, wall && i >= 70 && i <= 74 ? Math.max(j - 30, 70 - i, i - 74) : 99));
  const m = new Match(
    t,
    [
      { name: 'S', species: SPIDER, color: 0, size: 1, special: 'egg-sac' },
      { name: 'A', species: ANT, color: 0, size: Math.max(1, foes.length) },
    ],
    1,
    { placeBugs: false, wind: 0, tuning: TUNING.make({}) },
  );
  even(m);
  const ants = m.units.filter((u) => u.team === 1);
  m.units[0].bug.drop(t, 30, 32, 20);
  ants.forEach((u, i) => u.bug.drop(t, ...(foes[i] ?? [110, 50]), 20));
  run(m, 60, { faceX: 1, faceZ: 0 });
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
const of = <T extends MatchEvent['type']>(e: MatchEvent[], type: T) => e.filter((q): q is Extract<MatchEvent, { type: T }> => q.type === type);
/** Into its stance, aimed (up, the sine), charged `ticks`, and thrown; then `after` ticks. */
function toss(m: Match, up: number, ticks: number, after = 400): MatchEvent[] {
  run(m, 1, { weapon: AT });
  run(m, EGG_SAC.sceneTicks + 2);
  expect(m.stance).toBe(true);
  const u = m.units[0];
  u.aimV = up;
  u.aimH = Math.sqrt(1 - up * up);
  return [...run(m, ticks, { fire: true }), ...run(m, after)];
}

describe('Egg Sac', () => {
  it("is the spider's second special, played to at its level, and the jumper's own", () => {
    expect(specialsAt('spider', 1)).toEqual([WEB_BOW]);
    expect(specialsAt('spider', SPECIAL_AT[1])).toEqual([WEB_BOW, EGG_SAC]);
    expect(classSpecial(classOf('spider', 'jumper'), SPECIAL_AT[1])).toBe('egg-sac');
  });

  it('shares its brood out among the enemies in reach, nearest first; with none, nobody', () => {
    const m = setup([[40, 32], [50, 32], [100, 32]]);
    const [a, b] = m.units.filter((u) => u.team === 1);
    expect(broodTargets(m.units, 0, 38, 11, 32, 20, 6)).toEqual([a.id, b.id, a.id, b.id, a.id, b.id]);
    expect(broodTargets(m.units, 0, 38, 11, 140, 20, 3)).toEqual([-1, -1, -1]);
  });

  it('thrown near an enemy, it bursts there and its brood runs to it and bites, with venom', () => {
    const m = setup([[52, 32]]);
    const ant = m.units[1];
    const e = toss(m, 0.45, 30);
    const [h] = of(e, 'hatch');
    expect(h).toBeDefined();
    expect(h.targets).toEqual(new Array(EGG_SAC.brood).fill(ant.id));
    const bites = of(e, 'lingBite');
    expect(bites.length).toBeGreaterThanOrEqual(4);
    expect(bites.every((q) => q.target === ant.id && q.amount === EGG_SAC.damage)).toBe(true);
    expect(ant.bug.health).toBeLessThanOrEqual(Math.max(0, 100 - bites.length * EGG_SAC.damage + 1));
    expect(m.venoms.some((v) => v.unit === ant.id) || of(e, 'venom').some((q) => q.unit === ant.id)).toBe(true);
    expect(m.hatch).toBeNull();
  });

  it('is bowled along the ground: it rolls on it and bursts on the enemy it meets', () => {
    const m = setup([[52, 32]]);
    const ant = m.units[1];
    const ys: number[] = [];
    run(m, 1, { weapon: AT });
    run(m, EGG_SAC.sceneTicks + 2);
    // (aimed up: only which way and how hard count)
    m.units[0].aimV = 0.6;
    m.units[0].aimH = 0.8;
    const e = run(m, Math.round(CHARGE_TICKS * 0.8), { fire: true });
    for (let n = 0; n < 300 && of(e, 'hatch').length === 0; n++) {
      e.push(...run(m, 1));
      const p = m.projectiles[0];
      if (p && p.age > 10) ys.push(p.y);
    }
    const [h] = of(e, 'hatch');
    expect(h).toBeDefined();
    expect(Math.abs(h.x - ant.bug.x)).toBeLessThan(2);
    expect(ys.length).toBeGreaterThan(5);
    // (on the ground, the sac's radius over it)
    expect(ys[ys.length - 1]).toBeLessThan(11);
  });

  it('rolls past its own side, and back off a wall it meets hard', () => {
    const t = world(4, 2, 2, (i, j) => Math.min(j - 10, i >= 70 && i <= 74 ? Math.max(j - 30, 70 - i, i - 74) : 99));
    const m = new Match(t, [{ name: 'S', species: SPIDER, color: 0, size: 2, special: 'egg-sac' }, { name: 'A', species: ANT, color: 0, size: 1 }], 1, { placeBugs: false, wind: 0, tuning: TUNING.make({}) });
    even(m);
    const [s, ally] = m.units.filter((u) => u.team === 0);
    s.bug.drop(t, 30, 32, 20);
    ally.bug.drop(t, 40, 32, 20);
    m.units.find((u) => u.team === 1)?.bug.drop(t, 110, 50, 20);
    run(m, 60, { faceX: 1, faceZ: 0 });
    m.skill.fill(SKILL_FULL);
    expect(m.active).toBe(s.id);
    let most = 0;
    run(m, 1, { weapon: AT });
    run(m, EGG_SAC.sceneTicks + 2);
    s.aimV = 0;
    s.aimH = 1;
    const e = run(m, CHARGE_TICKS, { fire: true });
    for (let n = 0; n < 700 && of(e, 'hatch').length === 0; n++) {
      e.push(...run(m, 1));
      if (m.projectiles[0]) most = Math.max(most, m.projectiles[0].x);
    }
    const [h] = of(e, 'hatch');
    expect(h).toBeDefined();
    expect(most).toBeGreaterThan(60);
    expect(most).toBeLessThan(70);
    expect(h.x).toBeLessThan(most - 1);
    expect(ally.bug.health).toBe(100);
  });

  it('is steered as it rolls (the turn keys), round to an enemy a straight bowl misses', () => {
    const bowl = (steer: boolean): { x: number; z: number } => {
      const m = setup([[52, 46]]);
      const ant = m.units[1];
      run(m, 1, { weapon: AT });
      run(m, EGG_SAC.sceneTicks + 2);
      m.units[0].aimV = 0;
      m.units[0].aimH = 1;
      const e = run(m, Math.round(CHARGE_TICKS * 0.8), { fire: true });
      for (let n = 0; n < 500 && of(e, 'hatch').length === 0; n++) {
        const p = m.projectiles[0];
        e.push(...run(m, 1, { turn: steer && p ? steerRoll(p, ant.bug.x, ant.bug.z) : 0 }));
      }
      const [h] = of(e, 'hatch');
      return { x: h.x - ant.bug.x, z: h.z - ant.bug.z };
    };
    const straight = bowl(false);
    const steered = bowl(true);
    expect(Math.hypot(straight.x, straight.z)).toBeGreaterThan(6);
    expect(Math.hypot(steered.x, steered.z)).toBeLessThan(2);
  });

  it('bursts where its thread runs out, or where it stops', () => {
    const m = setup([[120, 50]]);
    const e = toss(m, 0, CHARGE_TICKS, 600);
    const [h] = of(e, 'hatch');
    expect(h).toBeDefined();
    const d = Math.hypot(h.x - 30, h.z - 32);
    expect(d).toBeGreaterThan(20);
    expect(d).toBeLessThanOrEqual((EGG_SAC.thread ?? 0) + 2);
    const weak = setup([[120, 50]]);
    const [w] = of(toss(weak, 0, Math.round(CHARGE_TICKS * 0.3), 600), 'hatch');
    expect(Math.hypot(w.x - 30, w.z - 32)).toBeLessThan(d - 10);
  });

  it('a brood that finds nobody near is gone, and the turn goes on', () => {
    const m = setup([[120, 50]]);
    const e = toss(m, 0.45, 30);
    expect(of(e, 'hatch')[0]?.targets.every((t) => t === -1)).toBe(true);
    expect(of(e, 'lingGone').length).toBe(EGG_SAC.brood);
    expect(of(e, 'lingBite')).toEqual([]);
    run(m, 60 * 12);
    expect(m.active).not.toBe(0);
  });

  it('its brood climbs over a wall in the way, or gives up in time', () => {
    const m = setup([[82, 32]], true);
    const e = toss(m, 0.5, 34, BROOD_TICKS + 200);
    expect(of(e, 'hatch').length).toBe(1);
    expect(of(e, 'lingBite').length + of(e, 'lingGone').length).toBe(EGG_SAC.brood);
    expect(m.hatch).toBeNull();
  });

  it('plays the same every time', () => {
    const trace = (): number[] => {
      const m = setup([[52, 32], [46, 40]]);
      toss(m, 0.45, 30, 0);
      const out: number[] = [];
      for (let n = 0; n < 300; n++) {
        run(m, 1);
        for (const l of m.hatch?.lings ?? []) out.push(l.bug.x, l.bug.y, l.bug.z);
        out.push(m.units[1].bug.health, m.units[2].bug.health);
      }
      return out;
    };
    expect(trace()).toEqual(trace());
  });

  it('the computer throws it at enemies near one another', () => {
    const m = setup([[56, 32], [58, 36]]);
    const b = new Brain({ ...SKILLS[2], special: 1 }, 3);
    const e: MatchEvent[] = [];
    for (let n = 0; n < 60 * 35 && m.turnNumber <= 1; n++) {
      m.step(m.activeUnit.team === 0 ? b.next(m) : NO_INPUT);
      e.push(...m.events);
    }
    expect(of(e, 'hatch').length).toBe(1);
    expect(of(e, 'lingBite').length).toBeGreaterThan(2);
  });
});
