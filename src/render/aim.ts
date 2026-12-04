import * as THREE from 'three';
import { GRAVITY } from '../game/bug';
import { MIN_POWER, type Match } from '../game/match';
import { aimArc } from './aimArc';

/**
 * How much of a shot's way the aim's guide shows (units along it). Fixed on purpose: it shows how the shot leaves (its
 * direction, its drop, the wind), never where it lands.
 */
const LENGTH = 7;
/** The guide's dots. */
const ARC = 15;
/** How high in the picture the guide may go (1: its top edge): under the HUD there. */
const TOP = 0.66;
/** A dot's size (its radius, units), and the way between two dots. */
const DOT = 0.2;
const SPACING = 0.62;
/** How fast the guide comes and goes (a second: 1 / this). */
const FADE = 9;
/** Dots along where a burrow would go. */
const DOTS = 42;

/**
 * Aim helpers: the guide, a short arc of dots with a head, along the start of the shot's way (shown only while the
 * player aims or charges: `show`), and a bobbing marker above the bug whose turn it is.
 * While it charges the arc is the way of a shot of that power, so it straightens and reaches as the power grows, and
 * its dots light up to the power; else it is the way of a full shot, plain.
 */
export class AimView {
  private readonly pointer = new THREE.Group();
  /** The guide's dots, a dark halo behind each, and its head. */
  private readonly arc: THREE.InstancedMesh;
  private readonly halo: THREE.InstancedMesh;
  private readonly head: THREE.Mesh;
  /** While it charges: the full shot's way, faint, under the lit one. */
  private readonly ghost: THREE.InstancedMesh;
  /** The way's shadow on the ground: flat dark dots under it, so its height reads. */
  private readonly shade: THREE.InstancedMesh;
  private readonly stem: THREE.Mesh;
  private readonly way: number[] = [];
  private view: THREE.Camera | null = null;
  private readonly full: number[] = [];
  /** How far the guide is shown (0..1). */
  private shown = 0;
  private last = 0;
  private readonly q = new THREE.Quaternion();
  private readonly at = new THREE.Vector3();
  private readonly marker: THREE.Mesh;
  private readonly dir = new Float64Array(3);
  private readonly v = new THREE.Vector3();
  private static readonly UP = new THREE.Vector3(0, 1, 0);
  /** A burrow's way: dots down, along under the ground and up, and a ring where it comes out. */
  private readonly dots: THREE.InstancedMesh;
  private readonly ring: THREE.Mesh;
  private readonly start: THREE.Mesh;
  /** A red cross in the start ring, where the Burrow cannot dig. */
  private readonly cross: THREE.Group;
  private readonly path: number[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly c = new THREE.Color();

  constructor(scene: THREE.Scene) {
    // (drawn over the terrain, so it never hides in a wall; each dot has its own colour, there from the start, so the
    // pipeline compiled with the map is the one drawn)
    const ball = new THREE.SphereGeometry(1, 12, 8);
    this.halo = new THREE.InstancedMesh(ball, new THREE.MeshBasicMaterial({ color: 0x0a0705, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false, fog: false, toneMapped: false }), ARC);
    this.arc = new THREE.InstancedMesh(ball, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 1, depthTest: false, depthWrite: false, fog: false, toneMapped: false }), ARC);
    for (let i = 0; i < ARC; i++) this.arc.setColorAt(i, this.c.setRGB(1, 1, 1));
    this.head = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.5, 14).translate(0, 0.25, 0), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 1, depthTest: false, depthWrite: false, fog: false, toneMapped: false }));
    this.ghost = new THREE.InstancedMesh(ball, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25, depthTest: false, depthWrite: false, fog: false, toneMapped: false }), ARC);
    // (the way's shadow: over the ground whatever is drawn there, so it always shows; and a thin stem from the way's
    // end down to it: the gap between the two is its height)
    this.shade = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 14).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.55, depthTest: false, depthWrite: false, fog: false, toneMapped: false }), ARC);
    this.stem = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.006, 1, 6).translate(0, -0.5, 0), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, depthTest: false, depthWrite: false, fog: false, toneMapped: false }));
    this.shade.renderOrder = 7;
    this.stem.renderOrder = 8;
    this.halo.renderOrder = this.ghost.renderOrder = 9;
    this.arc.renderOrder = this.head.renderOrder = 10;
    this.halo.frustumCulled = this.arc.frustumCulled = this.ghost.frustumCulled = this.shade.frustumCulled = false;
    this.pointer.add(this.shade, this.stem, this.ghost, this.halo, this.arc, this.head);
    this.pointer.visible = false;
    scene.add(this.pointer);

    this.marker = new THREE.Mesh(
      new THREE.ConeGeometry(0.45, 0.9, 12).rotateX(Math.PI),
      new THREE.MeshBasicMaterial({ color: 0xffe066 }),
    );
    scene.add(this.marker);

    const dot = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false });
    this.dots = new THREE.InstancedMesh(new THREE.SphereGeometry(0.13, 8, 6), dot, DOTS);
    // (their own colours from the start, as the arc's: the first Burrow aimed gave them their colours, another shader, in a drawn frame)
    for (let i = 0; i < DOTS; i++) this.dots.setColorAt(i, this.c.setRGB(1, 1, 1));
    this.dots.renderOrder = 10;
    this.dots.frustumCulled = false;
    this.dots.visible = false;
    scene.add(this.dots);
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(1.25, 0.09, 6, 32).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.95, depthTest: false }));
    this.ring.renderOrder = 10;
    this.ring.visible = false;
    scene.add(this.ring);
    // (on the ground at its feet: its body over it)
    this.start = new THREE.Mesh(new THREE.TorusGeometry(1.7, 0.07, 6, 32).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.6 }));
    this.start.renderOrder = 10;
    this.start.visible = false;
    scene.add(this.start);
    // (where it cannot dig: a red cross in its ring)
    const bar = new THREE.BoxGeometry(2.2, 0.06, 0.26);
    const red = new THREE.MeshBasicMaterial({ color: 0xff3b2b, transparent: true, opacity: 0.95, depthTest: false });
    this.cross = new THREE.Group();
    for (const a of [Math.PI / 4, -Math.PI / 4]) {
      const m = new THREE.Mesh(bar, red);
      m.rotation.y = a;
      m.renderOrder = 10;
      m.scale.setScalar(1.25);
      this.cross.add(m);
    }
    this.cross.visible = false;
    scene.add(this.cross);
  }

  hide(): void {
    this.pointer.visible = this.marker.visible = this.dots.visible = this.ring.visible = this.start.visible = this.cross.visible = false;
  }

  /** What the map's warm-up compiles: the guide, hidden until the player aims. */
  warmables(): THREE.Object3D[] {
    // (and what a Burrow's aim shows: the dots of its way, the rings at its ends, the cross where it cannot dig)
    return [this.shade, this.stem, this.ghost, this.halo, this.arc, this.head, this.marker, this.dots, this.ring, this.start, this.cross];
  }

  /**
   * `bugPosition`: interpolated render position of the active bug. `show`: the player aims or charges now (the guide
   * comes; else it goes).
   */
  update(match: Match, bugPosition: THREE.Vector3, labelHeight: number, now: number, cameraDistance: number, show = true, view: THREE.Camera | null = null): void {
    this.view = view;
    const unit = match.activeUnit;
    const aiming = match.phase === 'aim' && unit.bug.alive && match.underground === null && match.inTunnel === null;
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    // (a special attack has a view and a sight of its own)
    // (an egg sac is bowled: its way is drawn along the ground, see BroodLings)
    if (aiming && match.currentWeapon.sceneTicks > 0) {
      this.pointer.visible = this.marker.visible = false;
      this.shown = 0;
      return;
    }
    const want = aiming && show && match.currentWeapon.kind !== 'burrow' ? 1 : 0;
    this.shown += (want - this.shown) * Math.min(1, dt * FADE);
    if (!aiming) this.shown = 0;
    this.pointer.visible = this.shown > 0.02;
    // (a burrow: where it goes, not which way it points; longer as it is charged)
    const burrow = aiming && match.currentWeapon.kind === 'burrow';
    this.dots.visible = this.ring.visible = this.start.visible = burrow;
    if (!burrow) this.cross.visible = false;
    if (burrow) {
      this.pointer.visible = false;
      this.showBurrow(match, now, bugPosition);
    }
    // (near enough, it needs no mark)
    this.marker.visible = aiming && cameraDistance > 24;
    if (!aiming) return;
    if (this.pointer.visible) this.showArc(match, bugPosition, now);

    this.marker.position.set(bugPosition.x, bugPosition.y + labelHeight + 1.4 + Math.sin(now / 180) * 0.25, bugPosition.z);
  }

  /** The guide: dots along the start of the shot's way, flowing out, and a head at its end. */
  private showArc(match: Match, drawn: THREE.Vector3, now: number): void {
    const u = match.activeUnit;
    const w = match.currentWeapon;
    match.aimDirection(u, this.dir);
    const [dx, dy, dz] = this.dir;
    const r = u.bug.species.radius;
    // (what is thrown has a way that drops; anything else goes straight along the aim)
    const thrown = w.maxSpeed > 0;
    // (a weak shot's way is drawn as no weaker than a quarter: below that it would fold back onto the bug)
    const power = match.charging ? Math.max(MIN_POWER, 0.25, match.power) : 1;
    const out = r + 0.5;
    const g = thrown ? GRAVITY * w.gravityFactor : 0;
    const wx = thrown ? match.windX * w.windFactor : 0;
    const wz = thrown ? match.windZ * w.windFactor : 0;
    // (charging: the full shot's way stays, faint, so the player sees what more power would give)
    this.ghost.visible = match.charging && thrown;
    if (this.ghost.visible) {
      aimArc(this.full, drawn.x + dx * out, drawn.y + dy * out, drawn.z + dz * out, dx, dy, dz, w.maxSpeed, g, wx, wz, LENGTH, ARC + 1);
      for (let i = 0; i < ARC; i++) {
        const size = DOT * 0.55 * (1 - 0.25 * (i / ARC)) * Math.min(1, i / 1.2) * this.shown;
        this.m.makeScale(size, size, size).setPosition(this.full[i * 3], this.full[i * 3 + 1], this.full[i * 3 + 2]);
        this.ghost.setMatrixAt(i, this.m);
      }
      this.ghost.instanceMatrix.needsUpdate = true;
    }
    // (the dots keep their distance: a shorter way has fewer of them)
    // (aimed steeply, a shorter one: it stays in the picture, under the HUD at its top)
    const steep = Math.min(1, Math.max(0, (dy - 0.8) / 0.15));
    const long = (thrown ? Math.max(3, LENGTH * (0.45 + 0.55 * power)) : LENGTH * 0.8) * (1 - 0.24 * steep);
    let n = Math.max(4, Math.min(ARC, Math.round(long / SPACING)));
    aimArc(
      this.way,
      drawn.x + dx * out,
      drawn.y + dy * out,
      drawn.z + dz * out,
      dx,
      dy,
      dz,
      thrown ? w.maxSpeed * power : 0,
      g,
      wx,
      wz,
      long,
      n + 1,
    );
    const p = this.way;
    const flow = (now / 700) % 1;
    // (a weak charge: no further than the top of its way; past it the dots would lie over one another on the screen)
    const weak = match.charging && match.power < 0.4;
    if (weak) {
      let top = 1;
      while (top < n && p[(top + 1) * 3 + 1] > p[top * 3 + 1]) top++;
      n = Math.max(3, Math.min(n, top));
    }
    // (no further than where it would go up under the HUD at the top of the picture: its head stays in sight)
    if (this.view) {
      let seen = 1;
      while (seen < n && this.at.set(p[(seen + 1) * 3], p[(seen + 1) * 3 + 1], p[(seen + 1) * 3 + 2]).project(this.view).y < TOP) seen++;
      n = Math.max(3, seen);
    }
    this.arc.count = this.halo.count = this.shade.count = n;
    // (charging: lit up to the power, from warm yellow to hot; the rest dim. Else all plain)
    const lit = match.charging ? match.power : -1;
    for (let i = 0; i < n; i++) {
      const a = i * 3;
      const x = p[a] + (p[a + 3] - p[a]) * flow;
      const y = p[a + 1] + (p[a + 4] - p[a + 1]) * flow;
      const z = p[a + 2] + (p[a + 5] - p[a + 2]) * flow;
      const k = (i + flow) / n;
      // (charging, the whole of it is lit: it is the way of this very power; the full shot's is the ghost under it)
      const size = (DOT * 0.6 + DOT * 0.4 * Math.min(1, (i + flow) / 3)) * (1 - 0.25 * k) * Math.min(1, (i + flow) / 1.2) * (lit < 0 ? 1 : weak ? 0.8 : 1.15) * this.shown;
      this.m.makeScale(size, size, size).setPosition(x, y, z);
      this.arc.setMatrixAt(i, this.m);
      // (a dark rim round each)
      this.m.makeScale(size * 1.32, size * 1.32, size * 1.32).setPosition(x, y, z);
      this.halo.setMatrixAt(i, this.m);
      // (charging: from amber to hot orange with the power; these are linear values of #ffc400 and #ff5a1f)
      if (lit < 0) this.c.setRGB(1, 0.93, 0.8);
      else this.c.setRGB(1, 0.5 - 0.4 * lit, 0.0 + 0.012 * lit);
      this.arc.setColorAt(i, this.c);
      // its shadow on the ground under it
      const t = match.field.raycast(x, y, z, 0, -1, 0, 40);
      // (wider than the dot over it, and none under the bug itself)
      const flat = t >= 0 && (i + flow) * SPACING > 1 ? size * 1.9 : 0;
      this.m.makeScale(flat, flat, flat).setPosition(x, y - (t >= 0 ? t : 0) + 0.05, z);
      this.shade.setMatrixAt(i, this.m);
    }
    this.shade.instanceMatrix.needsUpdate = true;
    this.arc.instanceMatrix.needsUpdate = this.halo.instanceMatrix.needsUpdate = true;
    if (this.arc.instanceColor) this.arc.instanceColor.needsUpdate = true;
    // its head, along the way's end
    const e = n * 3;
    this.at.set(p[e], p[e + 1], p[e + 2]);
    // (the stem: from the way's end straight down to the ground)
    const drop = match.field.raycast(p[e], p[e + 1], p[e + 2], 0, -1, 0, 40);
    this.stem.visible = drop > 0.4;
    this.stem.position.copy(this.at);
    this.stem.scale.set(this.shown, Math.max(0.01, drop), this.shown);
    // (faint, of the arc's own colour: a hint of its height, not a second guide)
    (this.stem.material as THREE.MeshBasicMaterial).color.copy(lit < 0 ? this.c.setRGB(1, 0.93, 0.8) : this.c.setRGB(1, 0.5 - 0.4 * lit, 0.012 * lit));
    this.v.set(p[e] - p[e - 3], p[e + 1] - p[e - 2], p[e + 2] - p[e - 1]).normalize();
    this.head.position.copy(this.at);
    this.head.quaternion.copy(this.q.setFromUnitVectors(AimView.UP, this.v));
    // (no head on a weak charge: it would point down at the bug; at full power it beats)
    const beat = lit >= 0.98 ? 1.25 + 0.2 * Math.sin(now / 55) : 1;
    this.head.scale.setScalar(lit >= 0 && lit < 0.25 ? 0 : this.shown * 1.6 * beat);
    (this.head.material as THREE.MeshBasicMaterial).color.copy(lit < 0 ? this.c.setRGB(1, 0.93, 0.8) : this.c.setRGB(1, 0.5 - 0.4 * lit, 0.012 * lit));
  }

  private showBurrow(match: Match, now: number, drawn: THREE.Vector3): void {
    const u = match.activeUnit;
    const p = match.burrowPath(u, match.charging ? match.power : 0, this.path);
    // (the ground before it is too thin, or hard: no way)
    const start = this.start.material as THREE.MeshBasicMaterial;
    const b0 = u.bug;
    // (at its feet as it is drawn: on a drawn floor, over the field's own ground)
    this.start.position.set(drawn.x - b0.nx * (b0.species.radius * 0.9 - 0.06), drawn.y - b0.ny * (b0.species.radius * 0.9 - 0.06), drawn.z - b0.nz * (b0.species.radius * 0.9 - 0.06));
    this.start.quaternion.setFromUnitVectors(AimView.UP, this.v.set(b0.nx, b0.ny, b0.nz));
    this.cross.visible = p.length < 12;
    if (p.length < 12) {
      this.dots.visible = this.ring.visible = false;
      start.color.set(0xff6a5a);
      // (before it, the way it would have dug: over all, not under its body)
      this.cross.position.copy(this.start.position).add(this.v.set(b0.hx, 0, b0.hz).normalize().multiplyScalar(3.6));
      this.cross.quaternion.copy(this.start.quaternion);
      return;
    }
    start.color.set(0xffd27a);
    let total = 0;
    for (let k = 0; k + 3 < p.length; k += 3) total += Math.hypot(p[k + 3] - p[k], p[k + 4] - p[k + 1], p[k + 5] - p[k + 2]);
    // (the dots run along it, slowly)
    const shift = (now / 900) % 1;
    for (let i = 0; i < DOTS; i++) {
      let s = ((i + shift) / DOTS) * total;
      let k = 0;
      for (; k + 6 < p.length; k += 3) {
        const l = Math.hypot(p[k + 3] - p[k], p[k + 4] - p[k + 1], p[k + 5] - p[k + 2]);
        if (s <= l) break;
        s -= l;
      }
      const l = Math.hypot(p[k + 3] - p[k], p[k + 4] - p[k + 1], p[k + 5] - p[k + 2]) || 1;
      const f = Math.min(1, s / l);
      let x = p[k] + (p[k + 3] - p[k]) * f;
      let y = p[k + 1] + (p[k + 4] - p[k + 1]) * f;
      let z = p[k + 2] + (p[k + 5] - p[k + 2]) * f;
      // (laid on the ground over where it goes: what the player reads is the way over the top)
      const b = u.bug;
      const t = match.field.raycast(x + b.nx * 6, y + b.ny * 6, z + b.nz * 6, -b.nx, -b.ny, -b.nz, 12);
      if (t >= 0) {
        x += b.nx * (6 - t + 0.08);
        y += b.ny * (6 - t + 0.08);
        z += b.nz * (6 - t + 0.08);
      }
      // (where it runs under the ground: smaller, in the earth's colour; bright where it goes in and comes up)
      const under = k === 3;
      const dash = (i % 3 === 2 ? 0.45 : 1) * (under ? 0.75 : 1);
      this.m.makeScale(dash, 0.45 * dash, dash).setPosition(x, y, z);
      this.dots.setMatrixAt(i, this.m);
      this.dots.setColorAt(i, this.c.set(under ? 0xc89a62 : 0xffd27a));
    }
    this.dots.instanceMatrix.needsUpdate = true;
    if (this.dots.instanceColor) this.dots.instanceColor.needsUpdate = true;
    const b = u.bug;
    this.ring.position.set(p[9] - b.nx * b.species.radius * 0.9, p[10] - b.ny * b.species.radius * 0.9, p[11] - b.nz * b.species.radius * 0.9);
    // (and a ring where it goes in, at its feet)
    this.start.position.set(drawn.x - b.nx * (b.species.radius * 0.9 - 0.06), drawn.y - b.ny * (b.species.radius * 0.9 - 0.06), drawn.z - b.nz * (b.species.radius * 0.9 - 0.06));
    this.start.quaternion.setFromUnitVectors(AimView.UP, this.v.set(b.nx, b.ny, b.nz));
    this.ring.quaternion.setFromUnitVectors(AimView.UP, this.v.set(b.nx, b.ny, b.nz));
    this.ring.scale.setScalar(1 + 0.08 * Math.sin(now / 160));
  }
}
