import { scenarioById } from '../terrain/scenarios';
import { Terrain } from '../terrain/Terrain';
import { createLayout, type SceneLayout } from '../terrain/generators/types';

/** One map to generate: the same scenario, seed and size the main thread would use. */
export interface GenRequest {
  id: number;
  scenario: string;
  seed: number;
  /** Chunks. */
  size: [number, number, number];
}

/** The map made: the grid (its buffers are transferred) and the render-only layout. */
export interface GenReply {
  id: number;
  dens: Float32Array;
  material: Uint8Array;
  layout: SceneLayout;
}

/** The worker could not make it (the main thread makes it instead). */
export interface GenFailure {
  id: number;
  error: string;
}

/** Make the map on a fresh terrain: exactly what `scenario.generate` does on the main thread's. */
export function generateMap(r: GenRequest): GenReply {
  const t = new Terrain(...r.size);
  const layout = createLayout();
  scenarioById(r.scenario).generate(t, r.seed, layout);
  return { id: r.id, dens: t.dens, material: t.material, layout };
}

/**
 * Put a generated map on `t` (of the same size) and into `layout`, as the generator would have: the layout object and its
 * `features` array keep their identity, the grid is copied in, and every chunk is dirty.
 */
export function applyGenerated(t: Terrain, layout: SceneLayout, g: GenReply): void {
  if (t.dens.length !== g.dens.length || t.material.length !== g.material.length) throw new Error('applyGenerated: the sizes differ');
  t.dens.set(g.dens);
  t.material.set(g.material);
  t.commitGeneration();
  layout.features.length = 0;
  for (const f of g.layout.features) layout.features.push(f);
  for (const k of Object.keys(g.layout) as (keyof SceneLayout)[]) if (k !== 'features') (layout as unknown as Record<string, unknown>)[k] = g.layout[k];
}
