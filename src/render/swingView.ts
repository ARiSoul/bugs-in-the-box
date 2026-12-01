import * as THREE from 'three';
import { Bug, type BugInput } from '../game/bug';
import { pullSwing, startSwing, SWING_BITE, swingHarm, type Match } from '../game/match';

/** The forecast's dots (one every few ticks of the swing), and how far ahead it looks (ticks). */
const DOTS = 34;
const EVERY = 3;
const AHEAD = DOTS * EVERY;
/** Dots along the thread as it would be shot. */
const LINE = 18;
/** How long the thread takes to shoot out, to be drawn back up once let go of, and to fall once cut (s). */
const SHOOT = 0.09;
const BACK = 0.15;
const FALL = 0.5;
/** How long the dab of silk stays where the thread held (s). */
const DAB = 3.5;
/** Bits of silk and dust thrown off a bite, and how long they fly (s). */
const PUFF = 16;
const PUFF_TIME = 0.55;
/** The thread's width (its radius): at least this, and so wide on the screen at any distance (radius per unit away). */
const THREAD = 0.05;
const THREAD_SEEN = 0.0024;
/** Where it holds: strands from its dab to the surface round it. */
const ANCHORS = 5;
/** Behind the spider while it swings: a trail of where it was (frames), seen above this much of its bite's speed. */
const TRAIL = 12;
/** A bite's burst of silk: strands out from it, and how long it lasts (s). */
const BURST = 14;
const BURST_TIME = 0.45;
const UP = new THREE.Vector3(0, 1, 0);
const IDLE: BugInput = { move: 0, turn: 0, jump: false, run: false, faceX: 0, faceZ: 0 };
/** From slow (pale silk) to fast (a hot bite), as the forecast's dots are lit. */
const SLOW = new THREE.Color(0xe8f0f4);
const FAST = new THREE.Color(0xff6a2a);

/**
 * A Silk Swing as it is drawn (render only): its sight while it is aimed (the thread as it would go, a ring where it
 * would hold, its swing played out ahead as dots lit by how hard it would bite, a ring round the enemy it would bite
 * first); its thread while it swings (shot out, drawn back up once let go of, falling once cut), and a dab of silk left
 * where it held.
 */
export class SwingView {
  private readonly thread: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  /** A dark edge round the thread, so it holds against bright walls. */
  private readonly edge: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  private readonly anchors: THREE.InstancedMesh;
  private readonly trail: THREE.InstancedMesh;
  private readonly trailAt: number[] = [];
  private readonly burst: THREE.InstancedMesh;
  private readonly flash: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  private readonly burstDir = new Float32Array(BURST * 3);
  private readonly q = new THREE.Quaternion();
  private readonly sc = new THREE.Vector3();
  private width = THREAD;
  private readonly eye = new THREE.Vector3();
  private readonly dab: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly ring: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  private readonly bite: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  private readonly line: THREE.InstancedMesh;
  private readonly path: THREE.InstancedMesh;
  private readonly halo: THREE.InstancedMesh;
  private readonly puff: THREE.InstancedMesh;
  private readonly puffAt = new THREE.Vector3();
  private readonly puffVel = new Float32Array(PUFF * 3);
  private puffT0 = -1;
  private readonly m = new THREE.Matrix4();
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly d = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private readonly dir = new Float64Array(3);
  private readonly probes = new Map<string, Bug>();
  /** The thread: when it was shot, where it holds; let go of or cut, when and from where. */
  private shot = -1;
  private readonly hold = new THREE.Vector3();
  private loose = -1;
  private cut = false;
  private readonly from = new THREE.Vector3();
  /** How far the sight is shown (0..1). */
  private shown = 0;
  private last = 0;

  constructor(scene: THREE.Scene) {
    const silk = (opacity: number, color = 0xeef3f6, over = false): THREE.MeshBasicMaterial =>
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: !over, depthWrite: false, fog: false, toneMapped: false });
    const tube = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true).translate(0, 0.5, 0);
    this.thread = new THREE.Mesh(tube, silk(0.95, 0xf4eedc));
    this.edge = new THREE.Mesh(tube, new THREE.MeshBasicMaterial({ color: 0x120c08, transparent: true, opacity: 0.8, depthWrite: false, fog: false, toneMapped: false, side: THREE.BackSide }));
    this.edge.renderOrder = 1;
    this.thread.renderOrder = 2;
    const strand = new THREE.CylinderGeometry(1, 1, 1, 5, 1, true).translate(0, 0.5, 0);
    this.anchors = new THREE.InstancedMesh(strand, silk(0.85, 0xf4eedc), ANCHORS);
    this.burst = new THREE.InstancedMesh(strand, silk(0.95, 0xffd9a0), BURST);
    this.flash = new THREE.Mesh(new THREE.TorusGeometry(1, 0.06, 6, 36), silk(0.9, 0xff6a2a, true));
    this.flash.renderOrder = 11;
    this.dab = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 6), silk(0.9));
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.07, 6, 28), silk(0.95, 0xffffff, true));
    this.bite = new THREE.Mesh(new THREE.TorusGeometry(1, 0.08, 6, 32).rotateX(Math.PI / 2), silk(0.95, 0xff5a2a, true));
    const ball = new THREE.SphereGeometry(1, 10, 6);
    this.line = new THREE.InstancedMesh(ball, silk(0.55, 0xffffff, true), LINE);
    this.path = new THREE.InstancedMesh(ball, silk(1, 0xffffff, true), DOTS);
    this.halo = new THREE.InstancedMesh(ball, silk(0.8, 0x0a0705, true), DOTS);
    // (each dot its own colour from the start: the pipeline compiled with the map is the one drawn)
    for (let i = 0; i < DOTS; i++) this.path.setColorAt(i, SLOW);
    for (let i = 0; i < LINE; i++) this.line.setColorAt(i, SLOW);
    this.ring.renderOrder = this.bite.renderOrder = this.path.renderOrder = 10;
    this.line.renderOrder = this.halo.renderOrder = 9;
    this.puff = new THREE.InstancedMesh(ball, silk(0.9, 0xf2ece0), PUFF);
    this.trail = new THREE.InstancedMesh(ball, silk(0.35, 0xf4eedc), TRAIL);
    for (const o of [this.line, this.path, this.halo, this.puff, this.anchors, this.trail, this.burst]) o.frustumCulled = false;
    for (const o of this.all()) {
      o.visible = false;
      scene.add(o);
    }
  }

  private all(): THREE.Object3D[] {
    return [this.edge, this.thread, this.dab, this.anchors, this.ring, this.bite, this.line, this.halo, this.path, this.puff, this.trail, this.burst, this.flash];
  }

  /** What the map's warm-up compiles: all of it, hidden till a swing. */
  warmables(): THREE.Object3D[] {
    return this.all();
  }

  /** The thread is shot to (x, y, z), at `now` (ms). */
  shoot(x: number, y: number, z: number, now: number): void {
    this.shot = now;
    this.hold.set(x, y, z);
    this.loose = -1;
    this.cut = false;
    this.trailAt.length = 0;
    // (strands from the dab out over the surface round it, a few ways)
    for (let i = 0; i < ANCHORS; i++) {
      const a = (i / ANCHORS) * Math.PI * 2 + 0.4;
      this.d.set(Math.cos(a), 0.15, Math.sin(a)).normalize();
      this.q.setFromUnitVectors(UP, this.d);
      this.m.compose(this.a.set(x, y, z), this.q, this.sc.set(0.035, 0.9 + 0.35 * ((i * 3) % 4) * 0.33, 0.035));
      this.anchors.setMatrixAt(i, this.m);
    }
    this.anchors.instanceMatrix.needsUpdate = true;
  }

  /** Let go of (or `cut`), at `now` (ms), the spider drawn at `at`. */
  letGo(at: THREE.Vector3, cut: boolean, now: number): void {
    if (this.shot < 0 || this.loose >= 0) return;
    this.loose = now;
    this.cut = cut;
    this.from.copy(at);
  }

  /** It bit, at `now` (ms), `hard` (0..1, by its speed): the match slows a moment, the harder the longer. */
  bit(now: number, hard: number, at: THREE.Vector3, vx: number, vz: number, slow = -1): void {
    this.bitAt = now;
    this.bitHard = hard;
    this.slowFor = slow;
    // (a puff of silk and dust off it, thrown the way the spider went)
    this.puffT0 = now;
    this.puffAt.copy(at);
    // (and a burst of strands out from the bite, round the way it went)
    for (let i = 0; i < BURST; i++) {
      const a = (i / BURST) * Math.PI * 2;
      const e = Math.sin(i * 2.4) * 0.8;
      this.burstDir[i * 3] = Math.cos(a) * Math.cos(e);
      this.burstDir[i * 3 + 1] = Math.sin(e) + 0.2;
      this.burstDir[i * 3 + 2] = Math.sin(a) * Math.cos(e);
    }
    const l = Math.hypot(vx, vz) || 1;
    for (let i = 0; i < PUFF; i++) {
      const s = 2 + Math.random() * (4 + 6 * hard);
      this.puffVel[i * 3] = (vx / l) * s + (Math.random() - 0.5) * 6;
      this.puffVel[i * 3 + 1] = 1 + Math.random() * 4;
      this.puffVel[i * 3 + 2] = (vz / l) * s + (Math.random() - 0.5) * 6;
    }
  }
  private bitAt = -1;
  private bitHard = 0;
  /** How long it is slow after a stop (s; below 0: by how hard). */
  private slowFor = -1;

  /** How fast the match goes now (1: as ever): a moment slow right after a bite. */
  timeScale(now: number): number {
    if (this.bitAt < 0) return 1;
    const t = (now - this.bitAt) / 1000;
    // (a stop of a few frames as the jaws shut, then slow, the harder the longer, then back)
    if (t < 0.06) return 0.02;
    const hold = this.slowFor >= 0 ? 0.06 + this.slowFor : 0.3 + 0.15 * this.bitHard;
    if (t < hold) return 0.3;
    if (t < hold + 0.25) return 0.3 + 0.7 * ((t - hold) / 0.25);
    this.bitAt = -1;
    return 1;
  }

  /** A new match, or a new turn: nothing of the last swing. */
  clear(): void {
    this.shot = this.loose = this.puffT0 = -1;
    this.trailAt.length = 0;
    for (const o of this.all()) o.visible = false;
  }

  /**
   * `at`: where the spider is drawn; `aiming`: its player aims a swing now (the sight shows). Call once a frame.
   * Returns the way the spider hangs, from it up to where its thread holds (null: it does not hang).
   */
  update(match: Match, at: THREE.Vector3, aiming: boolean, now: number, eye: THREE.Vector3): THREE.Vector3 | null {
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    // (the thread as wide on the screen near or far)
    this.width = Math.max(THREAD, eye.distanceTo(at) * THREAD_SEEN);
    this.eye.copy(eye);
    this.drawTrail(match, at);
    this.drawBurst(now);
    this.shown += ((aiming ? 1 : 0) - this.shown) * Math.min(1, dt * 9);
    if (!aiming) this.shown = Math.max(0, this.shown - dt * 4);
    const sight = this.shown > 0.02 && aiming;
    this.ring.visible = this.bite.visible = this.line.visible = this.path.visible = this.halo.visible = false;
    if (sight) this.sight(match, at, now);
    this.drawPuff(now);
    return this.drawThread(match, at, now);
  }

  /** Where the spider was, the last frames of its swing, fading: seen the more the faster it goes. */
  private drawTrail(match: Match, at: THREE.Vector3): void {
    const s = match.swing;
    if (!s) {
      this.trailAt.length = 0;
      this.trail.visible = false;
      return;
    }
    this.trailAt.unshift(at.x, at.y, at.z);
    if (this.trailAt.length > TRAIL * 3) this.trailAt.length = TRAIL * 3;
    const k = Math.max(0, (swingHarm(s.speed) - 0.05) / 0.95);
    const n = this.trailAt.length / 3;
    this.trail.visible = k > 0.02 && n > 1;
    if (!this.trail.visible) return;
    for (let i = 0; i < n; i++) {
      const r = 0.5 * Math.max(0.35, k) * (1 - i / TRAIL);
      this.m.makeScale(r, r, r).setPosition(this.trailAt[i * 3], this.trailAt[i * 3 + 1], this.trailAt[i * 3 + 2]);
      this.trail.setMatrixAt(i, this.m);
    }
    this.trail.count = n;
    this.trail.instanceMatrix.needsUpdate = true;
  }

  /** A bite's burst: strands shooting out from it, and a hot ring that opens. */
  private drawBurst(now: number): void {
    const t = (now - this.puffT0) / 1000;
    const on = this.puffT0 >= 0 && t < BURST_TIME;
    this.burst.visible = this.flash.visible = on;
    if (!on) return;
    const k = t / BURST_TIME;
    const out = 0.6 + 3.2 * Math.sqrt(k);
    const len = (1.4 + 1.6 * this.bitHard) * (1 - k);
    for (let i = 0; i < BURST; i++) {
      this.d.set(this.burstDir[i * 3], this.burstDir[i * 3 + 1], this.burstDir[i * 3 + 2]).normalize();
      this.q.setFromUnitVectors(UP, this.d);
      this.a.copy(this.puffAt).addScaledVector(this.d, out);
      this.m.compose(this.a, this.q, this.sc.set(0.04, Math.max(0.01, len), 0.04));
      this.burst.setMatrixAt(i, this.m);
    }
    this.burst.instanceMatrix.needsUpdate = true;
    this.flash.position.copy(this.puffAt);
    // (facing the view: a ring, never a smear seen edge-on)
    this.flash.lookAt(this.eye);
    // (no wider than about a fifth of the picture, and gone before it is all open)
    this.flash.scale.setScalar(Math.min(1 + 3.5 * k, 0.2 * this.eye.distanceTo(this.puffAt)));
    this.flash.material.opacity = 0.9 * Math.max(0, 1 - k / 0.7);
  }

  /** The puff of a bite, flying out and falling, smaller as it goes. */
  private drawPuff(now: number): void {
    const t = (now - this.puffT0) / 1000;
    this.puff.visible = this.puffT0 >= 0 && t < PUFF_TIME;
    if (!this.puff.visible) return;
    const k = 1 - t / PUFF_TIME;
    for (let i = 0; i < PUFF; i++) {
      const r = (0.08 + 0.06 * ((i * 7) % 5) * 0.25) * k;
      this.m.makeScale(r, r, r).setPosition(this.puffAt.x + this.puffVel[i * 3] * t, this.puffAt.y + this.puffVel[i * 3 + 1] * t - 6 * t * t, this.puffAt.z + this.puffVel[i * 3 + 2] * t);
      this.puff.setMatrixAt(i, this.m);
    }
    this.puff.instanceMatrix.needsUpdate = true;
  }

  /** The thread, and the dab where it held. */
  private drawThread(match: Match, at: THREE.Vector3, now: number): THREE.Vector3 | null {
    const s = match.swing;
    this.thread.visible = this.edge.visible = false;
    if (this.shot < 0) {
      this.dab.visible = this.anchors.visible = false;
      return null;
    }
    const t = (now - this.shot) / 1000;
    // (the dab: a flat blob of silk where it holds, while it is there)
    // (gone soon after it is let go of)
    const dab = t < DAB && (this.loose < 0 || now - this.loose < 2000);
    this.dab.visible = this.anchors.visible = dab && t > SHOOT * 0.8;
    if (dab) {
      const k = Math.min(1, t / SHOOT);
      this.dab.position.copy(this.hold);
      this.dab.scale.set(0.75 * k, 0.28 * k, 0.75 * k);
      const fade = Math.min(1, (DAB - t) / 0.8, this.loose < 0 ? 1 : (2000 - (now - this.loose)) / 2000);
      this.dab.material.opacity = 0.9 * fade;
      (this.anchors.material as THREE.MeshBasicMaterial).opacity = 0.85 * fade;
    }
    const holds = s !== null && !s.free && this.loose < 0;
    if (holds) {
      // (from its back up to where it holds; it shoots out first)
      const k = Math.min(1, t / SHOOT);
      this.d.copy(this.hold).sub(at);
      const len = this.d.length();
      if (len < 1e-3) return null;
      this.d.divideScalar(len);
      // (from its spinnerets: the end of its body nearest where it holds)
      this.a.copy(at).addScaledVector(this.d, 0.95);
      this.b.copy(this.a).lerp(this.hold, k);
      this.span(this.a, this.b, 0.92);
      return this.d;
    }
    if (this.loose < 0) return null;
    const l = (now - this.loose) / 1000;
    if (!this.cut) {
      // (let go of: drawn back up to where it holds)
      if (l > BACK) return null;
      const k = l / BACK;
      this.a.copy(this.from).lerp(this.hold, k * k);
      // (it whips as it goes: its loose end swings aside and back)
      const whip = Math.sin(k * Math.PI * 3) * (1 - k) * 0.9;
      this.a.x += whip;
      this.a.z -= whip * 0.6;
      this.span(this.a, this.hold, 0.95 * (1 - k * 0.6));
    } else {
      // (cut: it falls, and goes)
      if (l > FALL) return null;
      const drop = 12 * l * l;
      this.a.copy(this.from).setY(this.from.y - drop * 0.5);
      this.b.copy(this.hold).setY(this.hold.y - drop);
      this.span(this.a, this.b, 0.92 * (1 - l / FALL));
    }
    return null;
  }

  /** The thread from `a` to `b`. */
  private span(a: THREE.Vector3, b: THREE.Vector3, opacity: number): void {
    this.d.copy(b).sub(a);
    const len = this.d.length();
    if (len < 1e-3) return;
    this.thread.visible = this.edge.visible = true;
    this.thread.position.copy(a);
    this.thread.quaternion.setFromUnitVectors(UP, this.d.divideScalar(len));
    this.thread.scale.set(this.width, len, this.width);
    this.thread.material.opacity = opacity;
    this.edge.position.copy(a);
    this.edge.quaternion.copy(this.thread.quaternion);
    this.edge.scale.set(this.width * 2.3, len, this.width * 2.3);
    this.edge.material.opacity = 0.8 * opacity;
  }

  /** The sight: where it would hold, and its swing played out ahead (the match's own swing, on a copy). */
  private sight(match: Match, at: THREE.Vector3, now: number): void {
    const u = match.activeUnit;
    const w = match.currentWeapon;
    const hold = match.swingAt(u, w);
    const k = this.shown;
    if (!hold) {
      // (nowhere to hold: the way it aims, faint and red, as far as it reaches)
      match.aimDirection(u, this.dir);
      this.line.visible = true;
      for (let i = 0; i < LINE; i++) {
        const f = (i + 1) / LINE;
        const r = 0.07 * k * (1 - f * 0.6);
        this.m.makeScale(r, r, r).setPosition(at.x + this.dir[0] * w.reach * 0.6 * f, at.y + this.dir[1] * w.reach * 0.6 * f, at.z + this.dir[2] * w.reach * 0.6 * f);
        this.line.setMatrixAt(i, this.m);
        this.line.setColorAt(i, this.c.setRGB(1, 0.35, 0.3));
      }
      this.line.instanceMatrix.needsUpdate = true;
      if (this.line.instanceColor) this.line.instanceColor.needsUpdate = true;
      return;
    }
    // (the thread as it would go, dots flowing up it, and a ring where it would hold, turned to the spider)
    this.line.visible = true;
    const flow = (now / 600) % 1;
    for (let i = 0; i < LINE; i++) {
      const f = (i + flow) / LINE;
      const r = 0.06 * k;
      this.m.makeScale(r, r, r).setPosition(at.x + (hold[0] - at.x) * f, at.y + (hold[1] - at.y) * f, at.z + (hold[2] - at.z) * f);
      this.line.setMatrixAt(i, this.m);
      this.line.setColorAt(i, SLOW);
    }
    this.line.instanceMatrix.needsUpdate = true;
    if (this.line.instanceColor) this.line.instanceColor.needsUpdate = true;
    this.ring.visible = true;
    this.ring.position.set(hold[0], hold[1], hold[2]);
    this.d.set(at.x - hold[0], at.y - hold[1], at.z - hold[2]).normalize();
    this.ring.quaternion.setFromUnitVectors(this.a.set(0, 0, 1), this.d);
    this.ring.scale.setScalar(1.4 * k * (1 + 0.15 * Math.sin(now / 160)));
    // (its swing ahead, as the match would play it with nobody steering)
    let probe = this.probes.get(u.bug.species.id);
    if (!probe) {
      probe = new Bug(u.bug.species);
      this.probes.set(u.bug.species.id, probe);
    }
    probe.copy(u.bug);
    const s = startSwing(probe, u.id, hold, match.field);
    const g = match.physics.gravity;
    pullSwing(probe, s, 0, 0, g);
    probe.step(match.field, IDLE);
    let n = 0;
    let bitten = -1;
    for (let t = 1; t <= AHEAD && n < DOTS; t++) {
      if (t > 3 && probe.grounded) break;
      pullSwing(probe, s, 0, 0, g);
      if (t > 3)
        for (const q of match.units) {
          if (q.team === u.team || !q.bug.alive) continue;
          const r = probe.species.radius + q.bug.species.radius + SWING_BITE;
          if ((q.bug.x - probe.x) ** 2 + (q.bug.y - probe.y) ** 2 + (q.bug.z - probe.z) ** 2 <= r * r) bitten = q.id;
        }
      if (t % EVERY === 0) {
        // (bigger where it would bite harder)
        const r = (0.1 + 0.14 * swingHarm(s.speed)) * k;
        this.m.makeScale(r, r, r).setPosition(probe.x, probe.y, probe.z);
        this.path.setMatrixAt(n, this.m);
        this.path.setColorAt(n, this.c.copy(SLOW).lerp(FAST, swingHarm(s.speed)));
        this.m.makeScale(r * 1.35, r * 1.35, r * 1.35).setPosition(probe.x, probe.y, probe.z);
        this.halo.setMatrixAt(n, this.m);
        n++;
      }
      if (bitten >= 0) break;
      probe.step(match.field, IDLE);
      if (!probe.alive) break;
    }
    this.path.count = this.halo.count = n;
    this.path.visible = this.halo.visible = n > 0;
    this.path.instanceMatrix.needsUpdate = this.halo.instanceMatrix.needsUpdate = true;
    if (this.path.instanceColor) this.path.instanceColor.needsUpdate = true;
    // (the enemy it would bite on the way: a ring round its feet)
    this.bite.visible = bitten >= 0;
    if (bitten >= 0) {
      const q = match.units[bitten].bug;
      this.bite.position.set(q.x, q.y - q.species.radius * 0.8, q.z);
      this.bite.scale.setScalar(q.species.radius * 1.6 * k * (1 + 0.1 * Math.sin(now / 120)));
    }
  }
}
