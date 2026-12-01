import { describe, expect, it } from 'vitest';
import { aimArc } from '../src/render/aimArc';

const gaps = (p: number[]): number[] => {
  const g: number[] = [];
  for (let i = 3; i < p.length; i += 3) g.push(Math.hypot(p[i] - p[i - 3], p[i + 1] - p[i - 2], p[i + 2] - p[i - 1]));
  return g;
};

describe('aimArc', () => {
  it('gives the points asked for, an even way apart, from the start', () => {
    const p = aimArc([], 1, 2, 3, 0.6, 0.8, 0, 20, 30, 0, 0, 6, 13);
    expect(p.length).toBe(13 * 3);
    expect(p.slice(0, 3)).toEqual([1, 2, 3]);
    // (a chord is a little shorter than the bow it spans)
    for (const g of gaps(p)) expect(g).toBeGreaterThan(0.49), expect(g).toBeLessThanOrEqual(0.5 + 1e-6);
  });

  it('is straight with no gravity and no wind, and no longer than its length', () => {
    const p = aimArc([], 0, 0, 0, 0, 0, 1, 10, 0, 0, 0, 5, 6);
    for (let i = 0; i < 6; i++) {
      expect(p[i * 3]).toBeCloseTo(0, 6);
      expect(p[i * 3 + 1]).toBeCloseTo(0, 6);
      expect(p[i * 3 + 2]).toBeCloseTo(i, 3);
    }
  });

  it('drops more for a weaker shot, and the wind carries it', () => {
    const strong = aimArc([], 0, 0, 0, 1, 0, 0, 24, 30, 0, 0, 6, 9);
    const weak = aimArc([], 0, 0, 0, 1, 0, 0, 6, 30, 0, 0, 6, 9);
    expect(weak[weak.length - 2]).toBeLessThan(strong[strong.length - 2]);
    const blown = aimArc([], 0, 0, 0, 1, 0, 0, 12, 30, 0, 40, 6, 9);
    expect(blown[blown.length - 1]).toBeGreaterThan(0.2);
  });

  it('lies along the aim when the shot has no speed', () => {
    const p = aimArc([], 0, 0, 0, 0, 1, 0, 0, 30, 5, 5, 4, 5);
    expect(p.length).toBe(15);
    expect(p[p.length - 2]).toBeCloseTo(4, 6);
    expect(p[p.length - 3]).toBeCloseTo(0, 6);
  });

  it('reuses the array it is given', () => {
    const out = [9, 9, 9, 9];
    expect(aimArc(out, 0, 0, 0, 1, 0, 0, 10, 0, 0, 0, 2, 3)).toBe(out);
    expect(out.length).toBe(9);
  });
});
