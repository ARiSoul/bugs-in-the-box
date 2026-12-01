import { describe, expect, it } from 'vitest';
import { groundDigest } from '../src/sim';
import { SCENARIOS } from '../src/terrain/scenarios';
import { createLayout } from '../src/terrain/generators/types';
import { Terrain } from '../src/terrain/Terrain';
import { applyGenerated, generateMap } from '../src/workers/generateProtocol';

describe('map generation in a worker', () => {
  for (const sc of SCENARIOS) {
    for (const seed of [1, 4242]) {
      it(`${sc.id}, seed ${seed}: the generated map applied equals the one made here`, () => {
        const size = sc.mapSize ?? [5, 3, 5];
        // (made here, as `newMatch` does)
        const here = new Terrain(...size);
        const hereLayout = createLayout();
        sc.generate(here, seed, hereLayout);
        // (made as the worker does, applied to another terrain whose layout is a used one)
        const there = new Terrain(...size);
        const thereLayout = createLayout();
        thereLayout.glassY = 77;
        thereLayout.features.push({ kind: 'dust', x: 1, y: 1, z: 1, axis: 1, facing: 1, radius: 1, color: 0, box: [0, 0, 0, 0, 0, 0], path: [] });
        const features = thereLayout.features;
        applyGenerated(there, thereLayout, structuredClone(generateMap({ id: 1, scenario: sc.id, seed, size: [...size] })));
        expect(groundDigest(there)).toBe(groundDigest(here));
        expect(thereLayout).toEqual(hereLayout);
        expect(thereLayout.features).toBe(features);
        expect(there.dirty.size).toBe(there.chunkCount);
      });
    }
  }

  it('refuses a map of another size', () => {
    const g = generateMap({ id: 1, scenario: SCENARIOS[0].id, seed: 1, size: [1, 1, 1] });
    expect(() => applyGenerated(new Terrain(2, 1, 1), createLayout(), g)).toThrow();
  });
});
