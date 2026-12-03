import * as THREE from 'three';
import type { Match } from '../game/match';

/** Stars round each head, and how many bugs may have them at once. */
const STARS = 5;
const BUGS = 16;

/** A five-pointed star, flat, a unit across. */
function star(): THREE.ShapeGeometry {
  const s = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
    const r = i % 2 ? 0.22 : 0.5;
    if (i === 0) s.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else s.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  s.closePath();
  return new THREE.ShapeGeometry(s);
}

/**
 * A dizzy bug (render only): little yellow stars that run round over its head, from the blow that made it dizzy till it
 * has its head back (`Match.dizzy`); faster and nearer while its turn keys are the wrong way round.
 */
export class DizzyStars {
  private readonly stars: THREE.InstancedMesh;
  /** An orange star behind each, a little bigger: its outline. */
  private readonly rims: THREE.InstancedMesh;
  private readonly back = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.stars = new THREE.InstancedMesh(star(), new THREE.MeshBasicMaterial({ color: 0xffe14a, side: THREE.DoubleSide, toneMapped: false, fog: false }), STARS * BUGS);
    this.stars.frustumCulled = false;
    this.stars.visible = false;
    scene.add(this.stars);
    this.rims = new THREE.InstancedMesh(star(), new THREE.MeshBasicMaterial({ color: 0xff8a00, side: THREE.DoubleSide, toneMapped: false, fog: false }), STARS * BUGS);
    this.rims.frustumCulled = false;
    this.rims.visible = false;
    scene.add(this.rims);
  }

  warmables(): THREE.Object3D[] {
    return [this.stars, this.rims];
  }

  /** How dark a scene has made it (0..1): the stars go as it does (they would shine on their own in the dark). */
  dim = 0;

  /**
   * `view`: a unit's view as it is drawn now (null: not drawn): the stars go with its place and its size (a bug far from
   * the view is drawn bigger); `height`: how tall it is; `face`: the view's turn, so the stars face it.
   */
  update(match: Match, now: number, view: (unit: number) => THREE.Object3D | null, height: (unit: number) => number, face: THREE.Quaternion): void {
    let n = 0;
    const t = now / 1000;
    const shown = 1 - Math.min(1, Math.max(0, this.dim * 1.5));
    // (away from the view: the outlines behind the stars)
    this.back.set(0, 0, -0.04).applyQuaternion(face);
    for (const [unit, left] of match.dizzy) {
      const v = view(unit);
      if (!v || shown <= 0.01 || n >= STARS * BUGS) continue;
      const p = v.position;
      const g = v.scale.y;
      const bug = match.units[unit].bug;
      const r = bug.species.radius * g;
      // (its head is ahead of its middle)
      const hx = p.x + bug.fx * r * 0.7;
      const hz = p.z + bug.fz * r * 0.7;
      // (two turns a second while it is dizzy now; slower while it waits for its turn)
      const spin = left > 0 ? Math.PI * 4 : Math.PI * 2;
      for (let i = 0; i < STARS; i++) {
        const a = t * spin + (i / STARS) * Math.PI * 2;
        // (a small ring over its head, tilted, so they go in front of it and behind; over it, not on it)
        this.p.set(hx + Math.cos(a) * r * 0.8, p.y + height(unit) * 0.55 * g + 0.15 * r * Math.sin(a), hz + Math.sin(a) * r * 0.8);
        const k = r * 0.42 * shown * (0.88 + 0.12 * Math.sin(t * 9 + i));
        this.m.compose(this.p, face, this.s.set(k, k, k));
        this.stars.setMatrixAt(n, this.m);
        this.m.compose(this.p.add(this.back), face, this.s.set(k * 1.35, k * 1.35, k * 1.35));
        this.rims.setMatrixAt(n++, this.m);
      }
    }
    this.stars.count = this.rims.count = n;
    this.stars.visible = this.rims.visible = n > 0;
    if (n > 0) this.stars.instanceMatrix.needsUpdate = this.rims.instanceMatrix.needsUpdate = true;
  }
}
