import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Projectile } from '../src/game/projectile';
import { SOLDER_BLOB, WEAPONS } from '../src/game/weapons';
import type { DrawnGround } from '../src/render/drawnGround';
import { ExplosionFlashes, LineFlashes } from '../src/render/effects';
import { ProjectileViews } from '../src/render/projectiles';

/** The materials of every mesh and line under a scene. */
function materialsOf(scene: THREE.Scene): Set<THREE.Material> {
  const out = new Set<THREE.Material>();
  scene.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (!m) return;
    for (const x of Array.isArray(m) ? m : [m]) out.add(x);
  });
  return out;
}

/** Counts the materials disposed. */
function watchDisposals(scene: THREE.Scene): { count: () => number } {
  let n = 0;
  for (const m of materialsOf(scene)) m.addEventListener('dispose', () => n++);
  return { count: () => n };
}

describe('effects pools', () => {
  it('twenty fireballs, one after another, make no material beyond the pool', () => {
    const scene = new THREE.Scene();
    const flashes = new ExplosionFlashes(scene);
    const before = materialsOf(scene);
    const watch = watchDisposals(scene);
    let now = 1000;
    for (let i = 0; i < 20; i++) {
      flashes.spawn(new THREE.Vector3(i, 0, 0), 3);
      flashes.update(now);
      now += 500;
      flashes.update(now);
    }
    const after = materialsOf(scene);
    expect(after.size).toBe(before.size);
    for (const m of after) expect(before.has(m)).toBe(true);
    expect(watch.count()).toBe(0);
    expect(flashes.warmables().length).toBe(before.size);
    // (all hidden again when they end)
    expect(flashes.warmables().every((o) => !o.visible)).toBe(true);
  });

  it('twenty bolts, one after another, make no material or geometry beyond the pool', () => {
    const scene = new THREE.Scene();
    const lines = new LineFlashes(scene);
    const before = materialsOf(scene);
    const geometries = new Set(lines.warmables().map((o) => (o as THREE.Line).geometry));
    let now = 1000;
    for (let i = 0; i < 20; i++) {
      if (i % 2) lines.arc(new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 4, 0));
      else lines.beam(new THREE.Vector3(0, 0, 0), new THREE.Vector3(5, 0, 5));
      // (the line drawn is this use's: its range is its own count, and its points are its own, not an older bolt's)
      const used = lines.warmables().filter((o) => o.visible) as THREE.Line[];
      expect(used.length).toBe(1);
      const pos = used[0].geometry.getAttribute('position');
      if (i % 2) {
        expect(used[0].geometry.drawRange.count).toBeGreaterThan(2);
        expect(pos.getX(used[0].geometry.drawRange.count - 1)).toBe(10);
      } else {
        expect(used[0].geometry.drawRange.count).toBe(2);
        expect([pos.getX(0), pos.getX(1), pos.getZ(1)]).toEqual([0, 5, 5]);
      }
      lines.update(now);
      now += 600;
      lines.update(now);
    }
    const after = materialsOf(scene);
    expect(after.size).toBe(before.size);
    for (const m of after) expect(before.has(m)).toBe(true);
    expect(scene.children.length).toBe(8);
    const geometriesAfter = lines.warmables().map((o) => (o as THREE.Line).geometry);
    expect(geometriesAfter.length).toBe(geometries.size);
    for (const g of geometriesAfter) expect(geometries.has(g)).toBe(true);
  });

  it('more shots at once than the pool grows it by what is needed', () => {
    const scene = new THREE.Scene();
    const flashes = new ExplosionFlashes(scene);
    for (let i = 0; i < 10; i++) flashes.spawn(new THREE.Vector3(i, 0, 0), 2);
    expect(flashes.warmables().length).toBe(10);
    flashes.update(performance.now() + 1000);
    for (let i = 0; i < 10; i++) flashes.spawn(new THREE.Vector3(i, 0, 0), 2);
    expect(flashes.warmables().length).toBe(10);
  });

  it('ProjectileViews keeps one material per colour and disposes nothing', () => {
    const scene = new THREE.Scene();
    const views = new ProjectileViews(scene);
    const colours = new Set(WEAPONS.map((w) => w.color));
    const ground = { rest: () => -1 } as unknown as DrawnGround;
    const shot = (id: number): Projectile => ({ id, weapon: SOLDER_BLOB, px: 0, py: 0, pz: 0, x: 1, y: 1, z: 1, age: 0 }) as unknown as Projectile;
    const watch = watchDisposals(scene);
    const ten = Array.from({ length: 10 }, (_, i) => shot(i + 1));
    views.sync(ten, 0.5, ground);
    const used = new Set<THREE.Material>();
    scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m && (o as THREE.Mesh).isMesh && (o as THREE.Mesh).visible) used.add(m);
    });
    expect(used.size).toBe(1);
    views.sync([], 0.5, ground);
    views.sync(ten, 0.5, ground);
    const mats = (views as unknown as { mats: Map<number, THREE.Material> }).mats;
    expect(mats.size).toBeGreaterThanOrEqual(colours.size);
    expect(mats.get(SOLDER_BLOB.color)).toBeDefined();
    expect(watch.count()).toBe(0);
    // (the samples carry one per colour, hidden, beside a block and an egg sac)
    expect(views.samples().length).toBe(mats.size + 2);
  });
});
