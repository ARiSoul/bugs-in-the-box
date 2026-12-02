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
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.stars = new THREE.InstancedMesh(star(), new THREE.MeshBasicMaterial({ color: 0xffe14a, side: THREE.DoubleSide, toneMapped: false, fog: false }), STARS * BUGS);
    this.stars.frustumCulled = false;
    this.stars.visible = false;
    scene.add(this.stars);
  }

  warmables(): THREE.Object3D[] {
    return [this.stars];
  }

  /** `at`: where a unit is drawn (null: not drawn); `height`: how tall it is; `face`: the view's turn, so the stars face it. */
  update(match: Match, now: number, at: (unit: number) => THREE.Vector3 | null, height: (unit: number) => number, face: THREE.Quaternion): void {
    let n = 0;
    const t = now / 1000;
    for (const [unit, left] of match.dizzy) {
      const p = at(unit);
      if (!p || n >= STARS * BUGS) continue;
      const r = match.units[unit].bug.species.radius;
      // (spinning hard while it is dizzy now; slower while it waits for its turn)
      const spin = left > 0 ? 6 : 3;
      for (let i = 0; i < STARS; i++) {
        const a = t * spin + (i / STARS) * Math.PI * 2;
        // (a tilted ring, so they go over and under it)
        this.p.set(p.x + Math.cos(a) * r * 1.5, p.y + height(unit) + 0.45 + 0.35 * Math.sin(a), p.z + Math.sin(a) * r * 1.5);
        const k = r * (1.1 + 0.2 * Math.sin(t * 9 + i));
        this.m.compose(this.p, face, this.s.set(k, k, k));
        this.stars.setMatrixAt(n++, this.m);
      }
    }
    this.stars.count = n;
    this.stars.visible = n > 0;
    if (n > 0) this.stars.instanceMatrix.needsUpdate = true;
  }
}
