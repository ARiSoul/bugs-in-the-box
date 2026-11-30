import * as THREE from 'three';

type Source = () => readonly THREE.Object3D[];

/**
 * What a map's warm-up has to compile besides what is drawn: hidden meshes (a view that shows its parts later, an effect
 * kept for the next hit) are never compiled by three, which projects only what is visible and not culled. A view
 * registers a source (its real hidden objects, or samples made with the same geometry, materials and shadow flags);
 * `show` makes them all visible for the warm-up and `restore` puts every flag back, so no drawn frame sees them.
 */
export class WarmSet {
  /** Added to the world scene once. Hidden, except between `show` and `restore`; samples without a parent live here. */
  readonly root = new THREE.Group();
  private readonly sources: Source[] = [];
  private readonly undo: (() => void)[] = [];
  private readonly seenVisible = new Set<THREE.Object3D>();
  private readonly seenCulled = new Set<THREE.Object3D>();

  constructor() {
    this.root.name = 'warmup';
    this.root.visible = false;
    this.root.userData.noGround = true;
  }

  /** Register a source; the returned function removes it. */
  add(source: Source): () => void {
    this.sources.push(source);
    return () => {
      const i = this.sources.indexOf(source);
      if (i >= 0) this.sources.splice(i, 1);
    };
  }

  /** Make every registered object visible, un-culled and drawable (up to `scene`). Undone exactly by `restore`. */
  show(scene: THREE.Object3D): void {
    this.restore();
    const visible = (o: THREE.Object3D): void => {
      if (o.visible || this.seenVisible.has(o)) return;
      this.seenVisible.add(o);
      this.undo.push(() => (o.visible = false));
      o.visible = true;
    };
    const unculled = (o: THREE.Object3D): void => {
      if (!o.frustumCulled || this.seenCulled.has(o)) return;
      this.seenCulled.add(o);
      this.undo.push(() => (o.frustumCulled = true));
      o.frustumCulled = false;
    };
    for (const source of this.sources) {
      for (const o of source()) {
        if (o.parent === null) {
          this.root.add(o);
          this.undo.push(() => {
            this.root.remove(o);
          });
        }
        for (let n: THREE.Object3D | null = o; n !== null && n !== scene; n = n.parent) visible(n);
        o.traverse(unculled);
      }
    }
    visible(this.root);
    // (the root is hidden again by the undo, as its first change is recorded before any other)
  }

  /** Put every flag and parent back, last change first. */
  restore(): void {
    for (let i = this.undo.length - 1; i >= 0; i--) this.undo[i]();
    this.undo.length = 0;
    this.seenVisible.clear();
    this.seenCulled.clear();
    this.root.visible = false;
  }
}
