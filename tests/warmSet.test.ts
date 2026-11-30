import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { WarmSet } from '../src/render/warmSet';

const mesh = (): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());

describe('WarmSet', () => {
  it('shows hidden objects and their hidden ancestors, un-culled', () => {
    const scene = new THREE.Scene();
    const set = new WarmSet();
    scene.add(set.root);
    const group = new THREE.Group();
    group.visible = false;
    const a = mesh();
    a.visible = false;
    group.add(a);
    scene.add(group);
    set.add(() => [a]);
    expect(set.root.visible).toBe(false);
    set.show(scene);
    expect(a.visible).toBe(true);
    expect(group.visible).toBe(true);
    expect(a.frustumCulled).toBe(false);
    expect(set.root.visible).toBe(true);
  });

  it('attaches detached objects under the root and detaches them again', () => {
    const scene = new THREE.Scene();
    const set = new WarmSet();
    scene.add(set.root);
    const sample = mesh();
    sample.visible = false;
    set.add(() => [sample]);
    set.show(scene);
    expect(sample.parent).toBe(set.root);
    expect(sample.visible).toBe(true);
    set.restore();
    expect(sample.parent).toBeNull();
    expect(sample.visible).toBe(false);
    expect(sample.frustumCulled).toBe(true);
    expect(set.root.visible).toBe(false);
    expect(set.root.children.length).toBe(0);
  });

  it('gives back the exact visible, frustumCulled and parent of every object', () => {
    const scene = new THREE.Scene();
    const set = new WarmSet();
    scene.add(set.root);
    const shown = new THREE.Group();
    const hidden = new THREE.Group();
    hidden.visible = false;
    const a = mesh();
    const b = mesh();
    b.frustumCulled = false;
    const c = mesh();
    c.visible = false;
    shown.add(a);
    hidden.add(b, c);
    scene.add(shown, hidden);
    set.add(() => [a, b, c]);
    set.show(scene);
    set.restore();
    expect([shown.visible, hidden.visible, a.visible, b.visible, c.visible]).toEqual([true, false, true, true, false]);
    expect([a.frustumCulled, b.frustumCulled, c.frustumCulled]).toEqual([true, false, true]);
    expect([a.parent, b.parent, c.parent]).toEqual([shown, hidden, hidden]);
  });

  it('removes a source when it is unregistered', () => {
    const scene = new THREE.Scene();
    const set = new WarmSet();
    scene.add(set.root);
    const a = mesh();
    a.visible = false;
    scene.add(a);
    const off = set.add(() => [a]);
    off();
    set.show(scene);
    expect(a.visible).toBe(false);
    set.restore();
  });

  it('restores two sources that share an ancestor, and a repeated show', () => {
    const scene = new THREE.Scene();
    const set = new WarmSet();
    scene.add(set.root);
    const parent = new THREE.Group();
    parent.visible = false;
    const a = mesh();
    const b = mesh();
    a.visible = false;
    parent.add(a, b);
    scene.add(parent);
    set.add(() => [a]);
    set.add(() => [b, a]);
    set.show(scene);
    set.show(scene);
    expect(parent.visible && a.visible && b.visible).toBe(true);
    set.restore();
    expect([parent.visible, a.visible, b.visible]).toEqual([false, false, true]);
    expect([a.frustumCulled, b.frustumCulled]).toEqual([true, true]);
  });
});
