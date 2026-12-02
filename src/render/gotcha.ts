import * as THREE from 'three';

/** How long the glove is out (s), how many coils its spring has, how far out it goes (units). */
const OUT = 1.7;
const COILS = 10;
const REACH = 3.2;

/**
 * A decoy box opened (render only): a boxing glove on a spring shoots out of it at whoever opened it, wobbles, and goes
 * back in, and the box is gone.
 */
export class Gotcha {
  private readonly glove: THREE.Mesh;
  private readonly spring: THREE.InstancedMesh;
  private readonly box: THREE.Mesh;
  private readonly at = new THREE.Vector3();
  private readonly way = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private t0 = -1;

  constructor(scene: THREE.Scene) {
    const red = new THREE.MeshStandardMaterial({ color: 0xe8302a, roughness: 0.35, emissive: 0x300806 });
    // (a glove: the fist, a thumb, a white cuff)
    const fist = new THREE.SphereGeometry(0.5, 16, 12).scale(1, 0.9, 1.15);
    const thumb = new THREE.SphereGeometry(0.2, 10, 8).translate(0.42, 0.1, 0.12);
    this.glove = new THREE.Mesh(fist, red);
    this.glove.add(new THREE.Mesh(thumb, red));
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.3, 14).rotateX(Math.PI / 2).translate(0, 0, -0.55), new THREE.MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.6 }));
    this.glove.add(cuff);
    this.glove.castShadow = true;
    this.spring = new THREE.InstancedMesh(new THREE.TorusGeometry(0.34, 0.09, 8, 18), new THREE.MeshStandardMaterial({ color: 0xfff2c0, metalness: 0.3, roughness: 0.35, emissive: 0x6a5a30 }), COILS);
    this.box = new THREE.Mesh(new THREE.BoxGeometry(1.24, 1.24, 1.24), new THREE.MeshStandardMaterial({ color: 0xb08a5a, roughness: 0.8 }));
    for (const o of [this.glove, this.spring, this.box]) {
      o.frustumCulled = false;
      o.visible = false;
      scene.add(o);
    }
  }

  warmables(): THREE.Object3D[] {
    return [this.glove, this.spring, this.box];
  }

  /** A decoy opened at `box` by a bug at `bug`, at `now` (ms). */
  open(box: THREE.Vector3, bug: THREE.Vector3, now: number): void {
    this.t0 = now;
    this.at.copy(box);
    this.way.set(bug.x - box.x, 0.35, bug.z - box.z);
    if (this.way.lengthSq() < 1e-4) this.way.set(0, 1, 0);
    this.way.normalize();
  }

  update(now: number): void {
    const a = this.t0 < 0 ? 1e9 : (now - this.t0) / 1000;
    const on = a < OUT;
    this.glove.visible = this.spring.visible = this.box.visible = on;
    if (!on) return;
    // (out at once, past its length and back a little, wobbling; then back into the box at the end)
    // (out at once; it holds there, wobbling; then slowly back in, with a last boing)
    const k = a < 0.07 ? a / 0.07 : a > OUT - 0.45 ? Math.max(0, (OUT - a) / 0.45) : 1 + 0.2 * Math.sin((a - 0.07) * 30) * Math.exp(-(a - 0.07) * 4);
    const len = REACH * k;
    this.box.position.copy(this.at);
    this.box.rotation.set(0, Math.atan2(this.way.x, this.way.z), 0);
    this.q.setFromUnitVectors(this.s.set(0, 0, 1), this.way);
    this.glove.position.copy(this.at).addScaledVector(this.way, len + 1.3);
    this.glove.quaternion.copy(this.q);
    // (big, and squashed as it hits)
    const hit = a < 0.07 ? 0 : Math.exp(-(a - 0.07) * 14);
    this.glove.scale.set(3 * (1 + 0.25 * hit), 3 * (1 + 0.25 * hit), 3 * (1 - 0.35 * hit));
    for (let i = 0; i < COILS; i++) {
      this.p.copy(this.at).addScaledVector(this.way, (len * (i + 0.5)) / COILS);
      this.m.compose(this.p, this.q, this.s.set(1, 1, 1));
      this.spring.setMatrixAt(i, this.m);
    }
    this.spring.instanceMatrix.needsUpdate = true;
  }
}
