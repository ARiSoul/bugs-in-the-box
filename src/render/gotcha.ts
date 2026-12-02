import * as THREE from 'three';

/**
 * The beats of an opened decoy (s, from its opening): the lid lifts a crack while whoever opened it peeks in (`PEEK`, the
 * match's own peek); the glove shoots out (`SHOOT`); it holds out there, wobbling on its spring (`HOLD`); it goes slowly
 * back in (`BACK`); the lid snaps shut and the box stays a moment (`SHUT`).
 */
const PEEK = 21 / 60;
const SHOOT = 0.08;
const HOLD = 0.6;
const BACK = 0.5;
const SHUT = 0.35;
const OUT = PEEK + SHOOT + HOLD + BACK + SHUT;
/** How many coils its spring has, how far out it goes (units). */
const COILS = 10;
const REACH = 3.2;
/** The box's size; its lid's thickness. */
const SIDE = 1.24;
const LID = 0.22;

/**
 * A decoy box opened (render only): its lid lifts a crack as the bug peeks in; then a boxing glove on a spring shoots out
 * at it, holds there wobbling, goes slowly back in, and the lid snaps shut.
 */
export class Gotcha {
  private readonly glove: THREE.Mesh;
  private readonly spring: THREE.InstancedMesh;
  private readonly box: THREE.Mesh;
  /** The lid, hinged at its back edge (the pivot), away from whoever opened it. */
  private readonly hinge = new THREE.Group();
  private readonly lid: THREE.Mesh;
  private readonly at = new THREE.Vector3();
  private readonly way = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly axis = new THREE.Vector3();
  private t0 = -1;
  /** Whether it is the glove (else the box only opens, and what bites comes out: the match says it). */
  private glovesOut = true;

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
    const card = new THREE.MeshStandardMaterial({ color: 0xb08a5a, roughness: 0.8 });
    this.box = new THREE.Mesh(new THREE.BoxGeometry(SIDE, SIDE - LID, SIDE).translate(0, -LID / 2, 0), card);
    // (the lid's back edge on the hinge: it opens towards whoever opened it)
    this.lid = new THREE.Mesh(new THREE.BoxGeometry(SIDE + 0.06, LID, SIDE + 0.06).translate(0, LID / 2, SIDE / 2), card);
    this.hinge.add(this.lid);
    for (const o of [this.glove, this.spring, this.box, this.hinge]) {
      o.frustumCulled = false;
      o.visible = false;
      scene.add(o);
    }
    this.lid.frustumCulled = false;
  }

  warmables(): THREE.Object3D[] {
    return [this.glove, this.spring, this.box, this.hinge];
  }

  /** A decoy opened at `box` by a bug at `bug`, at `now` (ms); `glove`: what is in it is the glove. */
  open(box: THREE.Vector3, bug: THREE.Vector3, now: number, glove = true): void {
    this.t0 = now;
    this.glovesOut = glove;
    this.at.copy(box);
    this.way.set(bug.x - box.x, 0.35, bug.z - box.z);
    if (this.way.lengthSq() < 1e-4) this.way.set(0, 1, 0);
    this.way.normalize();
  }

  update(now: number): void {
    const a = this.t0 < 0 ? 1e9 : (now - this.t0) / 1000;
    const on = a < OUT;
    this.glove.visible = this.spring.visible = this.box.visible = this.hinge.visible = on;
    if (!on) return;
    const yaw = Math.atan2(this.way.x, this.way.z);
    this.box.position.copy(this.at);
    this.box.rotation.set(0, yaw, 0);
    // (the hinge at the lid's back, away from the bug)
    this.hinge.position.copy(this.at).add(this.p.set(-Math.sin(yaw) * SIDE * 0.5, SIDE / 2 - LID, -Math.cos(yaw) * SIDE * 0.5));
    const g = a - PEEK;
    // (the lid: a crack, rattling, as it is peeked into; flung open as the glove comes; shut with a snap at the end)
    const shut = OUT - SHUT;
    const lift = g < 0 ? 0.3 + 0.06 * Math.sin(a * 40) : a < shut - 0.05 ? 1.9 : a < shut ? 1.9 * (shut - a) / 0.05 : 0;
    this.hinge.rotation.set(-lift, yaw, 0, 'YXZ');
    if (g < 0 || !this.glovesOut) {
      this.glove.visible = this.spring.visible = false;
      return;
    }
    // (out at once, a little past its length; held out there, wobbling; then slowly back in)
    const back = SHOOT + HOLD;
    const k = g < SHOOT ? g / SHOOT : g < back ? 1 + 0.12 * Math.exp(-(g - SHOOT) * 6) : Math.max(0, 1 - (g - back) / BACK);
    const len = REACH * k;
    // (it wobbles on its spring, side to side, while it is out: four times a second)
    const wob = g < back + BACK ? 0.2 * Math.sin((g - SHOOT) * Math.PI * 8) * Math.min(1, g / 0.15) : 0;
    this.axis.set(0, 1, 0);
    this.dir.copy(this.way).applyAxisAngle(this.axis, wob);
    this.q.setFromUnitVectors(this.s.set(0, 0, 1), this.dir);
    this.glove.position.copy(this.at).addScaledVector(this.dir, len + 1.3);
    this.glove.quaternion.copy(this.q);
    this.glove.visible = this.spring.visible = len > 0.05;
    // (big, and squashed as it hits)
    const hit = g < SHOOT ? 0 : Math.exp(-(g - SHOOT) * 14);
    this.glove.scale.set(3 * (1 + 0.25 * hit), 3 * (1 + 0.25 * hit), 3 * (1 - 0.35 * hit));
    for (let i = 0; i < COILS; i++) {
      // (the spring bends with the wobble: its coils nearer the box keep nearer the straight line)
      const f = (i + 0.5) / COILS;
      this.dir.copy(this.way).applyAxisAngle(this.axis, wob * f);
      this.p.copy(this.at).addScaledVector(this.dir, len * f);
      this.q.setFromUnitVectors(this.s.set(0, 0, 1), this.dir);
      this.m.compose(this.p, this.q, this.s.set(1, 1, 1));
      this.spring.setMatrixAt(i, this.m);
    }
    this.spring.instanceMatrix.needsUpdate = true;
  }
}
