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
/**
 * ...or the bite (s): a cockroach leaps out at its face (`LEAP`), holds on there biting, shaken from side to side
 * (`BITE`), lets go and drops back in, head over heels (`DROP`); then the lid snaps shut as for the glove.
 */
const LEAP = 0.14;
const BITE = 0.75;
const DROP = 0.42;
const OUT_BITE = PEEK + LEAP + BITE + DROP + SHUT;
/** When the bite takes hold (s, from the opening): its word and its harm are shown then. */
export const BITE_AT = PEEK + LEAP;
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
  /** Whether it is the glove (else the cockroach that bites). */
  private glovesOut = true;
  /** The cockroach: its body (facing +z), its legs on each side, its jaws, its feelers. */
  private readonly roach = new THREE.Group();
  private readonly legs: THREE.Group[] = [];
  private readonly jaws: THREE.Mesh[] = [];
  private readonly feelers: THREE.Group[] = [];
  /** Who opened it (its drawn place, followed as it moves). */
  private bug: THREE.Vector3 | null = null;
  private readonly from = new THREE.Vector3();
  private readonly face = new THREE.Vector3();
  private readonly side = new THREE.Vector3();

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
    this.makeRoach();
    this.roach.visible = false;
    scene.add(this.roach);
  }

  /** A cartoon cockroach, a little bigger than the box is wide: glossy brown, big eyes, long feelers, six thin legs. */
  private makeRoach(): void {
    const shell = new THREE.MeshStandardMaterial({ color: 0x6a3014, roughness: 0.22, metalness: 0.1, emissive: 0x1a0804 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x2a1208, roughness: 0.5 });
    const white = new THREE.MeshStandardMaterial({ color: 0xf6f2ea, roughness: 0.4 });
    const ink = new THREE.MeshStandardMaterial({ color: 0x080606, roughness: 0.3 });
    const r = this.roach;
    const add = (g: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, to: THREE.Object3D = r): THREE.Mesh => {
      const o = new THREE.Mesh(g, m);
      o.position.set(x, y, z);
      o.castShadow = true;
      o.frustumCulled = false;
      to.add(o);
      return o;
    };
    // (its wing cases, a line down their middle; the shield over its head; its head)
    add(new THREE.SphereGeometry(0.5, 18, 12).scale(0.72, 0.36, 1.05), shell, 0, 0, -0.12);
    add(new THREE.BoxGeometry(0.025, 0.02, 0.9), dark, 0, 0.18, -0.15);
    add(new THREE.SphereGeometry(0.32, 16, 10).scale(1.05, 0.45, 0.75), shell, 0, 0.03, 0.42);
    add(new THREE.SphereGeometry(0.17, 12, 10).scale(1, 0.85, 0.9), dark, 0, -0.03, 0.64);
    for (const s of [-1, 1]) {
      // (big round eyes, looking at what it bites)
      add(new THREE.SphereGeometry(0.085, 10, 8), white, s * 0.1, 0.06, 0.72);
      add(new THREE.SphereGeometry(0.042, 8, 6), ink, s * 0.1, 0.07, 0.795);
      // (a jaw each side, which shut on each other)
      this.jaws.push(add(new THREE.ConeGeometry(0.045, 0.16, 6).rotateX(Math.PI / 2).translate(0, 0, 0.08), dark, s * 0.06, -0.09, 0.74));
      // (a feeler, long and bent, from over the eye)
      const f = new THREE.Group();
      f.position.set(s * 0.07, 0.07, 0.76);
      const curve = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, 0), new THREE.Vector3(s * 0.15, 0.25, 0.3), new THREE.Vector3(s * 0.45, 0.35, 0.6), new THREE.Vector3(s * 0.8, 0.2, 0.75)]);
      add(new THREE.TubeGeometry(curve, 16, 0.016, 5, false), dark, 0, 0, 0, f);
      r.add(f);
      this.feelers.push(f);
      // (three legs a side, bent at the knee, out from under it)
      const g = new THREE.Group();
      g.position.set(s * 0.22, -0.08, 0);
      r.add(g);
      this.legs.push(g);
      for (const z of [0.3, 0, -0.32]) {
        const thigh = add(new THREE.CylinderGeometry(0.028, 0.022, 0.36, 6).translate(0, 0.18, 0), dark, 0, 0, z, g);
        thigh.rotation.set(0.25 * Math.sign(z), 0, -s * 1.15);
        add(new THREE.CylinderGeometry(0.02, 0.012, 0.4, 6).translate(0, 0.2, 0), dark, 0, 0.36, 0, thigh).rotation.set(0, 0, -s * 1.1);
      }
    }
    r.scale.setScalar(1.6);
  }

  warmables(): THREE.Object3D[] {
    return [this.glove, this.spring, this.box, this.hinge, this.roach];
  }

  /** A decoy opened at `box` by a bug at `bug`, at `now` (ms); `glove`: what is in it is the glove. */
  open(box: THREE.Vector3, bug: THREE.Vector3, now: number, glove = true): void {
    this.t0 = now;
    this.glovesOut = glove;
    this.bug = bug;
    this.at.copy(box);
    this.way.set(bug.x - box.x, 0.35, bug.z - box.z);
    if (this.way.lengthSq() < 1e-4) this.way.set(0, 1, 0);
    this.way.normalize();
  }

  update(now: number): void {
    const a = this.t0 < 0 ? 1e9 : (now - this.t0) / 1000;
    const out = this.glovesOut ? OUT : OUT_BITE;
    const on = a < out;
    this.glove.visible = this.spring.visible = this.box.visible = this.hinge.visible = on;
    this.roach.visible = false;
    if (!on) return;
    const yaw = Math.atan2(this.way.x, this.way.z);
    this.box.position.copy(this.at);
    this.box.rotation.set(0, yaw, 0);
    // (the hinge at the lid's back, away from the bug)
    this.hinge.position.copy(this.at).add(this.p.set(-Math.sin(yaw) * SIDE * 0.5, SIDE / 2 - LID, -Math.cos(yaw) * SIDE * 0.5));
    const g = a - PEEK;
    // (the lid: a crack, rattling, as it is peeked into; flung open as the glove comes; shut with a snap at the end)
    const shut = out - SHUT;
    const lift = g < 0 ? 0.3 + 0.06 * Math.sin(a * 40) : a < shut - 0.05 ? 1.9 : a < shut ? 1.9 * (shut - a) / 0.05 : 0;
    this.hinge.rotation.set(-lift, yaw, 0, 'YXZ');
    if (g < 0 || !this.glovesOut) {
      this.glove.visible = this.spring.visible = false;
      if (g >= 0) this.bite(g, a);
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

  /** The cockroach, `g` s after the peek (`a` from the opening): out at the face, biting, and back in. */
  private bite(g: number, a: number): void {
    if (g >= LEAP + BITE + DROP || !this.bug) return;
    const r = this.roach;
    r.visible = true;
    // (from the box's mouth to the face of the one that opened it: at its head, on the box's side of it)
    this.from.copy(this.at).add(this.p.set(0, SIDE * 0.35, 0));
    this.side.set(this.way.x, 0, this.way.z).normalize();
    this.face.copy(this.bug).add(this.p.set(0, 0.4, 0)).addScaledVector(this.side, -1.15);
    const legs = (spread: number, scrabble: number): void => {
      this.legs.forEach((l, i) => l.rotation.set(scrabble * Math.sin(a * 46 + i * 1.7), 0, (i ? 1 : -1) * spread));
    };
    const feel = (k: number): void => {
      this.feelers.forEach((f, i) => f.rotation.set(0.25 * Math.sin(a * 13 + i), (i ? -1 : 1) * 0.15 * k * Math.sin(a * 9 + i * 2), 0));
    };
    this.q.setFromUnitVectors(this.s.set(0, 0, 1), this.side);
    if (g < LEAP) {
      // (it leaps: up out of the box in an arc, legs spread wide, at the face)
      const f = g / LEAP;
      r.position.lerpVectors(this.from, this.face, f);
      r.position.y += 1.1 * 4 * f * (1 - f);
      r.quaternion.copy(this.q);
      r.rotateX(-0.5 * (1 - f));
      legs(0.7, 0);
      feel(1);
      for (const j of this.jaws) j.rotation.y = 0;
      return;
    }
    if (g < LEAP + BITE) {
      // (it holds on to its face, nose down a little, and bites; shaken from side to side, its legs scrabbling)
      const k = g - LEAP;
      const shake = Math.sin(k * Math.PI * 2 * 11) * Math.exp(-k * 1.2);
      this.axis.set(-this.side.z, 0, this.side.x);
      r.position.copy(this.face).addScaledVector(this.axis, 0.14 * shake);
      r.quaternion.copy(this.q);
      r.rotateX(0.35);
      r.rotateZ(0.3 * shake);
      legs(-0.35, 0.5);
      feel(2);
      const chomp = 0.5 + 0.5 * Math.sin(k * Math.PI * 2 * 7);
      this.jaws.forEach((j, i) => (j.rotation.y = (i ? -1 : 1) * 0.55 * chomp));
      return;
    }
    // (it lets go, and drops back into the box head over heels)
    const f = (g - LEAP - BITE) / DROP;
    r.position.lerpVectors(this.face, this.from, f);
    r.position.y += 0.9 * 4 * f * (1 - f);
    r.quaternion.copy(this.q);
    r.rotateX(-Math.PI * 2 * f);
    legs(0.9, 0.3);
    feel(1);
    for (const j of this.jaws) j.rotation.y = 0;
  }
}
