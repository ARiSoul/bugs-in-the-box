import { describe, expect, it } from 'vitest';
import { Brain, SKILLS } from '../src/game/brain';
import { classOf, classSpecial } from '../src/game/classes';
import { Match, NO_INPUT, SKILL_FULL, SWING_FAST, SWING_RISE, SWING_SLOW, SWING_TICKS, swingHarm, type MatchEvent, type MatchInput } from '../src/game/match';
import { ANT, SPIDER } from '../src/game/species';
import { TUNING } from '../src/game/tuning';
import { SILK_SWING, SPECIAL_AT, specialsAt, WEAPONS, WEB_BOW } from '../src/game/weapons';
import { world } from './helpers/worlds';
import { even } from './helpers/even';

const AT = WEAPONS.indexOf(SILK_SWING);

/** A spider at (30, 32) on a floor at 10 under a ceiling at `roof` (none: open), the Silk Swing loaded, facing +x; ants where given. */
let ground: ReturnType<typeof world>;
function setup(foes: [number, number][], roof = 30): Match {
  const t = (ground = world(4, 2, 2, (_i, j) => Math.min(j - 10, roof - j)));
  const m = new Match(
    t,
    [
      { name: 'S', species: SPIDER, color: 0, size: 1, special: 'silk-swing' },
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
/** Into its stance, aimed up at `up` (the sine of the angle), and the thread shot. */
function swing(m: Match, up = Math.SQRT1_2): MatchEvent[] {
  run(m, 1, { weapon: AT });
  run(m, SILK_SWING.sceneTicks + 2);
  expect(m.stance).toBe(true);
  const u = m.units[0];
  u.aimV = up;
  u.aimH = Math.sqrt(1 - up * up);
  return run(m, 2, { fire: true });
}
const of = <T extends MatchEvent['type']>(e: MatchEvent[], type: T) => e.filter((q): q is Extract<MatchEvent, { type: T }> => q.type === type);

describe('Silk Swing', () => {
  it("is the spider's second special, played to at its level, and the jumper's own", () => {
    expect(specialsAt('spider', 1)).toEqual([WEB_BOW]);
    expect(specialsAt('spider', SPECIAL_AT[1])).toEqual([WEB_BOW, SILK_SWING]);
    expect(classSpecial(classOf('spider', 'jumper'), SPECIAL_AT[1])).toBe('silk-swing');
    expect(classSpecial(classOf('spider', 'jumper'), 1)).toBeUndefined();
  });

  it('its bite is the harder the faster it goes', () => {
    expect(swingHarm(0)).toBe(0);
    expect(swingHarm(SWING_SLOW)).toBe(0);
    expect(swingHarm((SWING_SLOW + SWING_FAST) / 2)).toBeCloseTo(0.5);
    expect(swingHarm(SWING_FAST)).toBe(1);
    expect(swingHarm(99)).toBe(1);
  });

  it('shot at the ceiling, it is yanked up and swings on its thread, past where it holds, and it never leaves the thread', () => {
    const m = setup([]);
    const b = m.units[0].bug;
    const e = swing(m);
    const [s] = of(e, 'swing');
    expect(s).toBeDefined();
    expect(s.y).toBeGreaterThan(29);
    expect(m.skill[0]).toBe(0);
    let past = false;
    let high = 0;
    for (let n = 0; n < 150 && m.swing; n++) {
      run(m, 1);
      const sw = m.swing;
      if (!sw) break;
      const d = Math.hypot(b.x - s.x, b.y - s.y, b.z - s.z);
      expect(d).toBeLessThan(sw.rope + 0.6);
      if (b.x > s.x + 4) past = true;
      high = Math.max(high, b.y);
    }
    expect(b.grounded).toBe(false);
    expect(past).toBe(true);
    expect(high).toBeGreaterThan(14);
  });

  it('aimed too low, or at nothing, it says why and keeps its charge', () => {
    const m = setup([]);
    const e = swing(m, 0.1);
    expect(of(e, 'swing')).toEqual([]);
    expect(of(e, 'noRoom')[0]?.why).toContain(`${SWING_RISE}`);
    expect(m.skill[0]).toBe(SKILL_FULL);
    const open = setup([], 99);
    const f = swing(open);
    expect(of(f, 'noRoom')[0]?.why).toContain('nothing to hold on to');
    expect(open.skill[0]).toBe(SKILL_FULL);
  });

  it('bites the first enemy it swings into, by its speed, and knocks it the way it went', () => {
    const m = setup([[48, 32]]);
    const ant = m.units[1];
    const x = ant.bug.x;
    swing(m);
    const e = run(m, 240);
    const [hit] = of(e, 'swingHit');
    expect(hit?.target).toBe(ant.id);
    expect(hit.amount).toBeGreaterThanOrEqual(Math.round(SILK_SWING.damage * 0.4));
    expect(hit.amount).toBeLessThanOrEqual(SILK_SWING.damage);
    expect(hit.amount).toBeGreaterThan(40);
    expect(ant.bug.health).toBeLessThanOrEqual(100 - hit.amount);
    expect(ant.bug.x).toBeGreaterThan(x + 2);
    expect(m.swing).toBeNull();
  });

  it('a friend is not bitten', () => {
    const m = setup([]);
    expect(m.units.filter((u) => u.team === 0).length).toBe(1);
    const e = [...swing(m), ...run(m, 200)];
    expect(of(e, 'swingHit')).toEqual([]);
  });

  it('the fire key lets go: it flies on, lands softly, and the turn goes on', () => {
    const m = setup([]);
    const b = m.units[0].bug;
    swing(m);
    run(m, 40);
    expect(m.swing?.free).toBe(false);
    const e = run(m, 2, { fire: true });
    expect(of(e, 'swingEnd')[0]?.why).toBe('let go');
    expect(m.swing?.free).toBe(true);
    run(m, 200);
    expect(b.grounded).toBe(true);
    expect(b.health).toBe(100);
    expect(m.swing).toBeNull();
    run(m, 60 * 12);
    expect(m.active).not.toBe(0);
  });

  it('the forward key reels it in, the back key lets it out (no longer than it was shot)', () => {
    const m = setup([]);
    swing(m);
    run(m, 30);
    const r0 = m.swing?.rope ?? 0;
    run(m, 30, { move: 1 });
    const r1 = m.swing?.rope ?? 0;
    expect(r1).toBeLessThan(r0 - 2);
    run(m, 60, { move: -1 });
    const sw = m.swing;
    expect(sw?.rope ?? 0).toBeGreaterThan(r1 + 2);
    expect(sw?.rope ?? 0).toBeLessThanOrEqual(sw?.longest ?? 0);
  });

  it('a lean turns its swing aside', () => {
    const go = (turn: -1 | 0 | 1): number => {
      const m = setup([]);
      swing(m);
      run(m, 50, { turn });
      return m.units[0].bug.z;
    };
    const left = go(1);
    const right = go(-1);
    const none = go(0);
    expect(Math.abs(left - none)).toBeGreaterThan(1);
    expect(Math.sign(left - none)).toBe(-Math.sign(right - none));
  });

  it('lets go by itself when its time is up', () => {
    const m = setup([]);
    swing(m);
    const e = run(m, SWING_TICKS + 5);
    expect(of(e, 'swingEnd').some((q) => q.why === 'let go' || q.why === 'landed')).toBe(true);
    expect(m.swing === null || m.swing.free).toBe(true);
  });

  it('its thread is cut when where it holds is blown away', () => {
    const m = setup([]);
    const e0 = swing(m);
    const [s] = of(e0, 'swing');
    run(m, 20);
    ground.carve(s.x, s.y, s.z, 4);
    const e = run(m, 2);
    expect(of(e, 'swingEnd')[0]?.why).toBe('cut');
  });

  it('plays the same every time', () => {
    const trace = (): number[] => {
      const m = setup([[48, 32]]);
      swing(m);
      const out: number[] = [];
      for (let n = 0; n < 200; n++) {
        run(m, 1, { move: n < 40 ? 1 : 0, turn: n > 60 && n < 90 ? 1 : 0 });
        out.push(m.units[0].bug.x, m.units[0].bug.y, m.units[0].bug.z, m.units[1].bug.health);
      }
      return out;
    };
    expect(trace()).toEqual(trace());
  });

  it('the computer swings into an enemy it can reach, and lets go when it means to', () => {
    const m = setup([[52, 32]]);
    const b = new Brain({ ...SKILLS[2], special: 1 }, 3);
    const e: MatchEvent[] = [];
    for (let n = 0; n < 60 * 35 && m.turnNumber <= 1; n++) {
      m.step(m.activeUnit.team === 0 ? b.next(m) : NO_INPUT);
      e.push(...m.events);
    }
    expect(of(e, 'swing').length).toBe(1);
    expect(of(e, 'swingHit')[0]?.target).toBe(m.units[1].id);
    expect(m.units[1].bug.health).toBeLessThan(100 - 30);
  });

  it('the computer walks to where a ledge over an enemy is in reach, then swings into it', () => {
    // (a slab overhead only far ahead, over the ant: out of reach from where the spider starts)
    const t = world(4, 2, 2, (i, j) => Math.min(j - 10, i >= 62 && i <= 96 ? Math.max(28 - j, j - 31) : 99));
    const m = new Match(t, [{ name: 'S', species: SPIDER, color: 0, size: 1, special: 'silk-swing' }, { name: 'A', species: ANT, color: 0, size: 1 }], 1, { placeBugs: false, wind: 0, tuning: TUNING.make({}) });
    even(m);
    m.units[0].bug.drop(t, 12, 32, 20);
    m.units[1].bug.drop(t, 76, 32, 20);
    run(m, 60, { faceX: 1, faceZ: 0 });
    m.skill.fill(SKILL_FULL);
    const u = m.units[0];
    u.aimV = 0.6;
    u.aimH = 0.8;
    expect(m.swingAt(u, SILK_SWING)).toBeNull();
    const x0 = u.bug.x;
    const b = new Brain({ ...SKILLS[2], special: 1 }, 5);
    const e: MatchEvent[] = [];
    for (let n = 0; n < 60 * 40 && m.turnNumber <= 1; n++) {
      m.step(m.activeUnit.team === 0 ? b.next(m) : NO_INPUT);
      e.push(...m.events);
    }
    expect(of(e, 'swing').length).toBe(1);
    expect(of(e, 'swing')[0].x).toBeGreaterThan(x0 + 20);
    expect(of(e, 'swingHit')[0]?.target).toBe(m.units[1].id);
  });
});
