import * as THREE from 'three/webgpu';
import { LIFT_TEAR, type Match } from '../game/match';
import type { BugView } from './BugView';
import type { DrawnGround } from './drawnGround';
import type { StageFx } from './gpu/gpuStage';
import type { LiftBlock } from './liftBlock';
import type { ProjectileViews } from './projectiles';

/** How long the throw's follow-through takes (s), from the block leaving its hands to the ant on all six again. */
const THROW = 1.3;
/** How long the scene keeps the view after the throw (s): the release, then the block followed up; then the game's camera. */
const RELEASE = 0.6;
/**
 * Where the block sits over its head, held (from the bug's centre, along its up): a little over where the match throws
 * it from (2.6), so it clears the ant's head as it stands.
 */
const OVERHEAD = 3.5;
/**
 * How much of the scene the lift itself takes (the rest: it holds the block up, still, before the aim). The times
 * below are of that part (0..1).
 */
const ACT = 210 / 252;
/** The moment the block comes free of the ground: when the match makes the hole. */
const TEAR = LIFT_TEAR / ACT;
/** Its knees give under the weight (0.3 s), then it pushes it up (0.25 s): of the lift. */
const SAG = 0.78;
const SAG_DOWN = 0.086;
const SAG_UP = 0.071;
/** The close shot at the hole as the block comes free (of the lift): slowed. */
const CLOSE = 0.11;
/** The block's half height, roughly: the light and the camera look at what it holds. */
const BLOCK = 0.9;
const WARM = new THREE.Color(0xffc68a);
const COOL = new THREE.Color(0x9cc8ff);
const Z = new THREE.Vector3(0, 0, 1);
/** The way it will throw, while it aims: at most this many dots. */
const GUIDE_DOTS = 50;
/** How high over its shoulder the view may go while it aims (radii), the first that has room. */
const AIM_UP = [3.5, 4.6, 6, 8, 11];
/** How far off the throw's line (degrees) the aim's view may go, the first that has room. */
const AIM_ROUND = [25, 45, 65, 85];
/** The grip's shot (turn from its usual, and degrees higher) and the tear's (round from its front, higher), in the order tried. */
const VIEWS_A: readonly [number, number][] = [[0, 0], [20, 0], [-20, 0], [40, 0], [-40, 0], [0, 14], [20, 14], [-20, 14], [0, 28], [40, 28], [0, 36], [20, 36]];
const VIEWS_B: readonly [number, number][] = [[58, 0], [40, 0], [78, 0], [100, 0], [25, 0], [120, 0], [58, 14], [40, 14], [78, 14], [58, 28], [58, 36], [40, 36], [78, 36]];

const ss = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface LiftContext {
  match: Match;
  /** The active bug's view. */
  view: BugView;
  ground: DrawnGround;
  camera: THREE.PerspectiveCamera;
  /** Seconds of this frame (slowed with the scenes), and the render clock. */
  dt: number;
  seconds: number;
  /** Where a full-charge throw goes (x, y, z in turn, a twentieth of a second apart), to the sight. */
  path: readonly number[];
  /** The ground's normal where it lands. */
  landNormal: THREE.Vector3;
  /** Real seconds of this frame (not slowed). */
  realDt: number;
}

/**
 * A Titan Lift as it is seen (render only; the match keeps its own timing). A scene of its own, as the other specials
 * have: the view goes round the ant while it bends down and grips the ground before it, tears a block of it out
 * (dust, a jolt), rears up on its hind legs with its middle two braced and swings the block up over its head; its knees
 * give, then it pushes it up and holds it there, its legs shaking. The view looks up at it from low as it rises. While
 * it aims, the view is behind its shoulder, the block over the picture; it leans back as it charges. At the release, a
 * cut to its side: it snaps forward, its front legs after the block; then the game's view follows the block, and the
 * ant drops back on all six. The block is of the ground it came from; a warm light from behind it, the world dimmed.
 */
export class LiftView {
  /** It has the view (the game's camera keeps off). */
  readonly camera = { active: false };
  /** The match runs this much slower for a moment (the tear, the release). */
  timeScale = 1;
  /** Seconds into the lift (-1: not in it). */
  sceneTime = -1;
  /** It never hits anything itself: the block's flight is the game's. */
  readonly hitFor = -1;
  readonly names = true;
  /** The throw is being seen (a cut: the picture's bars come at once). */
  get releasing(): boolean {
    return this.camera.active && (this.throwT >= 0 || (this.shot === 7 && this.stanceT < 0.15));
  }
  /** How far the ant screws its eyes up with the strain (0..1), for its face. */
  squint = 0;

  private shooter = -1;
  private view: BugView | null = null;
  private lastRise = -1;
  /** Seconds since the throw (-1: none). */
  private throwT = -1;
  private followT = 0;
  private thrower: BugView | null = null;
  private stanceT = 0;
  private side = 1;
  private shake = 0;
  private shot = -1;
  private lightShot = -1;
  private readonly hole = new THREE.Vector3();
  private readonly local = new THREE.Vector3();
  private readonly world = new THREE.Vector3();
  private readonly at = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly front = new THREE.Vector3();
  private readonly beside = new THREE.Vector3();
  private readonly aim = new THREE.Vector3();
  private readonly place = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly want = new THREE.Vector3();
  private readonly wantLook = new THREE.Vector3();
  private readonly d = new THREE.Vector3();
  private readonly aimOut = new Float64Array(3);
  private readonly soil = [0.3, 0.27, 0.24];

  constructor(
    private readonly projectiles: ProjectileViews,
    private readonly fx: StageFx,
    /** The lights the special attacks share: a warm key, and a cool one for its outline. */
    private readonly light: THREE.PointLight,
    private readonly rim: THREE.PointLight,
    /** Crumbs of the ground thrown up at a place: n of them, of this colour. */
    private readonly puff: (x: number, y: number, z: number, n: number, r: number, g: number, b: number) => void,
    /** The colour of what is under a place. */
    private readonly groundColor: (x: number, y: number, z: number) => readonly [number, number, number],
    scene: THREE.Scene,
    /** The block, of the stuff it is torn from. */
    readonly block: LiftBlock,
    /** The terrain's material id under a place. */
    private readonly groundMaterial: (x: number, y: number, z: number) => number,
  ) {
    this.guide = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 10, 8), new THREE.MeshBasicMaterial({ color: 0xfff1d6, transparent: true, opacity: 0.95, depthWrite: false, fog: false }), GUIDE_DOTS);
    // (a dark halo behind each dot: they read on light and dark alike)
    this.halo = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 10, 8), new THREE.MeshBasicMaterial({ color: 0x1a0f08, transparent: true, opacity: 0.45, depthWrite: false, fog: false }), GUIDE_DOTS);
    this.halo.frustumCulled = false;
    this.halo.visible = false;
    this.halo.renderOrder = 2;
    scene.add(this.halo);
    this.guide.frustumCulled = false;
    this.guide.visible = false;
    this.guide.renderOrder = 3;
    scene.add(this.guide);
    // (where it lands: a ring on the ground as wide as its blast)
    this.landing = new THREE.Mesh(new THREE.RingGeometry(0.84, 1, 64), new THREE.MeshBasicMaterial({ color: 0xffc070, transparent: true, opacity: 0.5, depthWrite: false, depthTest: false, side: THREE.DoubleSide, fog: false }));
    this.landing.renderOrder = 3;
    this.landing.visible = false;
    scene.add(this.landing);
    // (the ground cracking round the block before it shows: a dark star, jagged)
    const star = new THREE.CircleGeometry(1, 24);
    const sp = star.getAttribute('position') as THREE.BufferAttribute;
    const sc = new Float32Array(sp.count * 3);
    for (let i = 0; i < sp.count; i++) {
      // (the middle dark; six wedges of uneven length and angle out, the notches between them in, a jag on each side;
      // the tips darker, so they fade into the ground)
      const q = (i - 1) % 4;
      const k = i === 0 ? 0 : q === 0 ? 0.75 + 0.5 * Math.random() : q === 2 ? 0.38 + 0.12 * Math.random() : 0.55 + 0.25 * Math.random();
      const turn = i === 0 ? 0 : q === 0 ? (Math.random() - 0.5) * 0.35 : (Math.random() - 0.5) * 0.12;
      const a = Math.atan2(sp.getY(i), sp.getX(i)) + turn;
      sp.setXY(i, Math.cos(a) * k, Math.sin(a) * k);
      const shade = i === 0 ? 0.05 : q === 0 ? 0.5 : q === 2 ? 0.36 : 0.8;
      sc.set([shade, shade, shade], i * 3);
    }
    star.setAttribute('color', new THREE.BufferAttribute(sc, 3));
    this.crack = new THREE.Mesh(star, new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -2 }));
    this.crack.visible = false;
    scene.add(this.crack);
    // (its dark middle, a smaller star of the same shape over it: the crack reads as a crack)
    this.crackCore = new THREE.Mesh(star, new THREE.MeshBasicMaterial({ color: 0x050302, transparent: true, opacity: 0.92, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -3 }));
    this.crackCore.visible = false;
    // (drawn after the brown star, over it)
    this.crack.renderOrder = 1;
    this.crackCore.renderOrder = 2;
    scene.add(this.crackCore);
    // (a warm haze far behind it in the lift's hero shot: the dark gets depth)
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    if (g) {
      const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      grad.addColorStop(0, 'rgba(255,170,90,1)');
      grad.addColorStop(0.45, 'rgba(160,80,40,0.35)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 128, 128);
    }
    this.hazeMaterial = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    this.haze = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.hazeMaterial);
    this.haze.visible = false;
    // (in the world, behind the ant: the picture's dimming takes some of it, so it is drawn brighter)
    scene.add(this.haze);
  }
  /** Everything this scene shows, hidden now: for the map's warm-up to compile (the real meshes). */
  warmables(): THREE.Object3D[] {
    return [this.guide, this.halo, this.landing, this.crack, this.crackCore, this.haze];
  }
  private readonly landing: THREE.Mesh;
  private readonly halo: THREE.InstancedMesh;
  private readonly crack: THREE.Mesh;
  private readonly crackCore: THREE.Mesh;
  private readonly haze: THREE.Mesh;
  private readonly hazeMaterial: THREE.MeshBasicMaterial;
  private readonly blockAt = new THREE.Vector3();
  private readonly surface = new THREE.Vector3();
  private releaseAt = -1;
  private readonly ndc = new THREE.Vector3();
  private readonly inverse = new THREE.Quaternion();
  private warmFrame: HTMLDivElement | null = null;

  /** A frame of warm light over the whole picture (a layer over the canvas, under the HUD). */
  private blink(on: boolean): void {
    if (!on && !this.warmFrame) return;
    if (!this.warmFrame) {
      const d = document.createElement('div');
      d.style.cssText = 'position:fixed;inset:0;background:rgb(255,214,160);opacity:0;pointer-events:none;z-index:4;mix-blend-mode:screen';
      document.body.appendChild(d);
      this.warmFrame = d;
    }
    this.warmFrame.style.opacity = on ? '0.5' : '0';
  }
  private readonly tilt = new THREE.Quaternion();
  private readonly lastCamera = new THREE.Vector3();
  /** How far the release's view may turn up after the block (0..1). */
  private panMost = 0.6;
  private lowered = 0;
  private readonly releaseLook = new THREE.Vector3();
  private readonly releasePlace = new THREE.Vector3();
  private readonly guide: THREE.InstancedMesh;
  private readonly dot = new THREE.Object3D();

  /** The match threw the block (its 'fire'): the release is seen, and the follow-through of that ant begins. */
  thrown(view: BugView): void {
    this.throwT = 0;
    this.followT = 0;
    this.thrower = view;
  }

  update(x: LiftContext): void {
    const { match, view, dt } = x;
    const u = match.activeUnit;
    const w = match.currentWeapon;
    const mine = w.kind === 'lift' && u.bug.alive;
    const special = mine && match.phase === 'special';
    const stance = mine && match.phase === 'aim' && match.stance;
    if (this.throwT >= 0) {
      this.throwT += dt;
      // (its follow-through on the real clock: the slowed release does not hold its head down)
      this.followT += x.realDt;
      if ((this.throwT >= RELEASE && this.followT >= THROW) || !this.thrower) this.throwT = -1;
    }
    this.frame(u.bug, view);
    if (special || stance) {
      const total = w.sceneTicks / 60;
      const scene = special ? Math.max(0, Math.min(1, 1 - match.specialTicks / w.sceneTicks)) : 1;
      const rise = Math.min(1, scene / ACT);
      if (this.shooter !== u.id) this.begin(u.id, view, x);
      this.stanceT = stance ? this.stanceT + dt : 0;
      const power = stance && match.charging ? match.power : 0;
      this.sceneTime = scene * total;
      this.lift(view, rise, power, x.seconds);
      this.placeCrack(rise);
      // (the heave shakes the view more and more, then the jolt at the tear)
      if (special && rise < TEAR) this.shake = Math.max(this.shake, 0.3 * ss(0.1, TEAR, rise));
      this.placeHaze(x, special && rise >= TEAR + CLOSE ? ss(TEAR + CLOSE, 0.5, rise) : 0);
      if (this.lastRise < 0.03 && rise >= 0.03) this.crumbs(10);
      // (it works it loose: a few at a time)
      if (special && rise > 0.08 && rise < TEAR && Math.floor(rise * 60) !== Math.floor(this.lastRise * 60)) this.crumbs(3);
      if (this.lastRise < TEAR && rise >= TEAR) {
        // (it comes free: a burst of earth, a jolt, a moment slowed)
        this.crumbs(40);
        this.shake = Math.max(this.shake, 0.45);
      }
      if (this.lastRise < SAG + SAG_DOWN && rise >= SAG + SAG_DOWN) {
        // (it pushes the block back up: dust at its feet)
        this.shake = Math.max(this.shake, 0.3);
        const r = view.species.radius;
        for (const s of [1, -1]) {
          this.world.copy(this.at).addScaledVector(this.beside, s * 1.4 * r).addScaledVector(this.up, -0.8 * r);
          this.puff(this.world.x, this.world.y, this.world.z, 8, this.soil[0] * 1.5 + 0.05, this.soil[1] * 1.5 + 0.05, this.soil[2] * 1.5 + 0.05);
        }
      }
      this.timeScale = special && rise >= TEAR && rise < TEAR + CLOSE ? 0.35 : 1;
      this.lastRise = rise;
      match.aimDirection(u, this.aimOut);
      this.aim.set(this.aimOut[0], this.aimOut[1], this.aimOut[2]);
      if (special) this.orbit(x, rise);
      else this.aimShot(x, power);
      this.placeGuide(x, stance);
      this.picture(x, special ? rise : 1, stance, power);
      return;
    }
    this.lastRise = -1;
    this.guide.visible = this.halo.visible = this.landing.visible = this.crack.visible = this.crackCore.visible = this.haze.visible = false;
    this.projectiles.hold(null, 0);
    if (this.throwT >= 0 && this.thrower) {
      this.follow(this.thrower, Math.min(1, this.followT / THROW));
      if (this.shooter >= 0 && this.throwT < RELEASE) {
        // (a held moment as it leaves its hands, then slowed, then up to speed)
        if (this.releaseAt < 0) this.releaseAt = 0;
        else this.releaseAt += x.realDt;
        this.timeScale = this.releaseAt < 0.07 ? 0.04 : 0.25 + 0.75 * ss(0.06, 0.3, this.throwT);
        this.releaseShot(x);
        this.picture(x, 1, false, 0);
        return;
      }
    }
    this.end(x);
  }

  /** The bug's frame: where it is, its up, its front along what it stands on, its side. */
  private frame(b: Match['activeUnit']['bug'], view: BugView): void {
    this.at.copy(view.root.position);
    this.up.set(b.nx, b.ny, b.nz).normalize();
    this.front.set(b.hx, b.hy, b.hz).addScaledVector(this.up, -(b.hx * b.nx + b.hy * b.ny + b.hz * b.nz));
    if (this.front.lengthSq() < 1e-6) this.front.set(0, 0, 1);
    this.front.normalize();
    this.beside.crossVectors(this.up, this.front);
  }

  /** A lift starts: where its block comes from, the colour of that ground, and which side the view goes round. */
  /** Called as a lift scene starts (the stage makes any pipeline still missing in the background for a while). */
  onBegin: (() => void) | null = null;

  private begin(id: number, view: BugView, x: LiftContext): void {
    this.end(x);
    this.onBegin?.();
    this.shooter = id;
    this.view = view;
    this.camera.active = true;
    this.shake = 0;
    this.shot = -1;
    this.releaseAt = -1;
    const b = x.match.units[id].bug;
    const r = b.species.radius;
    const t = 1.9;
    this.hole.set(b.x + b.hx * (r + t * 0.8) - b.nx * t * 0.45, b.y + b.hy * (r + t * 0.8) - b.ny * t * 0.45, b.z + b.hz * (r + t * 0.8) - b.nz * t * 0.45);
    const c = this.groundColor(this.hole.x, this.hole.y + 1, this.hole.z);
    // (its broken inside: a little darker than its face)
    this.soil[0] = c[0] * 0.85;
    this.soil[1] = c[1] * 0.85;
    this.soil[2] = c[2] * 0.85;
    // (the ground's face over the hole: where it cracks)
    this.surface.copy(this.hole).addScaledVector(this.up.set(b.nx, b.ny, b.nz), t * 0.45);
    // (as it is drawn: a drawn part may lie a little above or below the density's surface)
    this.world.copy(this.surface).addScaledVector(this.up, 3);
    const down = x.ground.rest(this.world.x, this.world.y, this.world.z, -this.up.x, -this.up.y, -this.up.z, 8);
    if (down > 0) this.surface.copy(this.world).addScaledVector(this.up, -down);
    // (its block of that very stuff: the drawn part's face on top, or the terrain's own)
    this.projectiles.setBlock(this.block.geometry, this.block.materials(down > 0 ? x.ground.part : null, this.groundMaterial(this.hole.x, this.hole.y + 1, this.hole.z)));
    // (the ground's broken inside: its colour, warmed towards earth, so it shows on a dark face too)
    (this.crack.material as THREE.MeshBasicMaterial).color.setRGB(0.45 * this.soil[0] + 0.26, 0.45 * this.soil[1] + 0.18, 0.45 * this.soil[2] + 0.11);
    this.crack.quaternion.setFromUnitVectors(Z, this.up);
    // (round the side with more room, all the way)
    let best = -1;
    for (const side of [1, -1]) {
      this.side = side;
      let room = 0;
      for (const rise of [0.1, TEAR + 0.05, 0.5, 0.85, 1]) {
        this.orbitPose(r, rise, this.want, this.wantLook);
        const far = this.want.distanceTo(this.wantLook);
        this.clear(this.wantLook, this.want, x.ground);
        room += this.want.distanceTo(this.wantLook) / far;
      }
      if (room > best + 0.05) {
        best = room;
        this.place.setScalar(side);
      }
    }
    this.side = this.place.x;
    // (the grip's and the tear's shots round to where nothing is between them and the hole)
    // (each the first that sees all of it; else the one that sees most, higher up if it must)
    best = -1;
    let pick = 0;
    for (let i = 0; i < VIEWS_A.length && best < 8; i++) {
      [this.yawA, this.elA] = VIEWS_A[i];
      this.orbitPose(r, 0.12, this.want, this.wantLook);
      // (a little from above, where the low ones do not see it all: the hole beside the block, not behind it)
      const s = this.seesHole(this.want, this.wantLook, x.ground) + (this.elA > 0 ? 0.6 : 0);
      if (this.elA === 0 && s >= 6) {
        best = 99;
        pick = i;
        break;
      }
      if (s > best) {
        best = s;
        pick = i;
      }
    }
    [this.yawA, this.elA] = VIEWS_A[pick];
    // (where no low view sees it clear, a set one: higher, from the side of its face, the hole beside the block)
    if (best < 8) [this.yawA, this.elA] = [-30, 25];
    best = -1;
    pick = 0;
    for (let i = 0; i < VIEWS_B.length && best < 8; i++) {
      [this.yawB, this.elB] = VIEWS_B[i];
      this.orbitPose(r, TEAR + CLOSE * 0.5, this.want, this.wantLook);
      const s = this.seesHole(this.want, this.wantLook, x.ground) + (this.elB > 0 ? 0.6 : 0);
      if (this.elB === 0 && s >= 6) {
        best = 99;
        pick = i;
        break;
      }
      if (s > best) {
        best = s;
        pick = i;
      }
    }
    [this.yawB, this.elB] = VIEWS_B[pick];
    if (best < 8) [this.yawB, this.elB] = [62, 25];
    // (the hero shot: as low as it may be with nothing close in front of its feet)
    // (round it, and a little higher if it must: the view that sees most of its feet)
    // (its usual view, if it sees most of its feet; else the best of the others, its face first: turning far costs most)
    let most = -1;
    let heroYaw = 0;
    let heroUp = 0;
    search: for (const up of [0, 0.7, 1.4])
      for (const yaw of [0, 20, -20, 40, -40]) {
        this.heroYaw = yaw;
        this.heroUp = up;
        this.orbitPose(r, 0.95, this.want, this.wantLook);
        const feet = this.feetSeen(this.want, r, x.ground);
        const clear = this.bottomClear(this.want, this.wantLook, x.ground);
        if (yaw === 0 && up === 0 && feet >= 4 && clear) {
          most = 99;
          break search;
        }
        const s = feet + (clear ? 2 : 0) - up * 1.6 - Math.abs(yaw) * 0.06;
        if (s > most + 0.01) {
          most = s;
          heroYaw = yaw;
          heroUp = up;
        }
      }
    this.heroYaw = most === 99 ? 0 : heroYaw;
    this.heroUp = most === 99 ? 0 : heroUp;
    this.orbitPose(r, 0, this.place, this.look);
    this.clear(this.look, this.place, x.ground);
  }

  private end(x: LiftContext): void {
    if (this.shooter < 0) return;
    this.shooter = -1;
    this.camera.active = false;
    this.sceneTime = -1;
    this.timeScale = 1;
    this.light.intensity = 0;
    this.rim.intensity = 0;
    this.squint = 0;
    this.fx.dim.value = this.fx.vignette.value = this.fx.flash.value = 0;
    this.fx.flashTint.value.set(0.25, 0.8, 1);
    this.blink(false);
    void x;
    if (this.view && this.throwT < 0) this.rest(this.view);
    if (this.thrower && this.throwT < 0) this.rest(this.thrower);
    this.view = null;
  }

  /** Crumbs of the block's ground from the crack round it, a little lighter than the block (they catch the light). */
  private crumbs(n: number): void {
    const [r, g, b] = this.soil;
    const k = Math.max(1, Math.round(n / 3));
    for (let i = 0; i < 3; i++) {
      // (from the far half of the crack, so they fly away from the ant)
      const a = (i - 1) * 1.1 + (Math.random() - 0.5) * 0.6;
      this.world.copy(this.surface).addScaledVector(this.front, Math.cos(a) * 1.4).addScaledVector(this.beside, Math.sin(a) * 1.4).addScaledVector(this.up, 0.15);
      this.puff(this.world.x, this.world.y, this.world.z, k, r * 1.3 + 0.03, g * 1.3 + 0.03, b * 1.3 + 0.03);
    }
  }

  /** The ground cracks round the block as the ant heaves, before it shows; gone once the hole is made. */
  private placeCrack(rise: number): void {
    const on = rise > 0.03 && rise < TEAR + 0.01;
    this.crack.visible = this.crackCore.visible = on;
    if (!on) return;
    const k = ss(0.03, TEAR, rise);
    this.crack.position.copy(this.surface).addScaledVector(this.up, 0.03);
    this.crack.scale.setScalar(0.3 + 1.3 * k);
    this.crackCore.position.copy(this.crack.position).addScaledVector(this.up, 0.01);
    this.crackCore.quaternion.copy(this.crack.quaternion);
    this.crackCore.scale.setScalar(this.crack.scale.x * 0.45);
    (this.crack.material as THREE.MeshBasicMaterial).opacity = 0.95 * ss(0.03, 0.08, rise);
    (this.crackCore.material as THREE.MeshBasicMaterial).opacity = 0.92 * ss(0.03, 0.08, rise);
  }

  /** A warm haze far behind the ant, faint, facing the view. */
  private placeHaze(x: LiftContext, amount: number): void {
    this.haze.visible = amount > 0.01;
    if (!this.haze.visible) return;
    const r = x.view.species.radius;
    this.d.copy(this.at).sub(x.camera.position).normalize();
    this.haze.position.copy(this.at).addScaledVector(this.d, 26 * r).addScaledVector(this.up, 3 * r);
    this.haze.quaternion.copy(x.camera.quaternion);
    this.haze.scale.setScalar(44 * r);
    this.hazeMaterial.opacity = 0.45 * amount;
  }

  /**
   * While it aims: dots along the way a full-charge throw goes, from the top of the block it holds to where the sight
   * is, flowing out, smaller and fainter towards the end, none up under the HUD; and a ring on the ground there, as wide
   * as the blast.
   */
  private placeGuide(x: LiftContext, on: boolean): void {
    const p = x.path;
    const n = Math.floor(p.length / 3);
    this.guide.visible = this.halo.visible = this.landing.visible = on && n > 1;
    if (!this.guide.visible) return;
    const r = x.view.species.radius;
    const flow = (x.seconds * 1.4) % 1;
    // (from the block's top, the first few blend from there into the way it goes)
    this.world.copy(this.blockAt).addScaledVector(this.up, 0.8 * r).sub(this.ndc.set(p[0], p[1], p[2]));
    x.camera.updateMatrixWorld();
    let shown = 0;
    for (let i = 0; i + 1 < n && shown < GUIDE_DOTS; i++) {
      const a = i * 3;
      const s = i + flow;
      this.dot.position.set(p[a] + (p[a + 3] - p[a]) * flow, p[a + 1] + (p[a + 4] - p[a + 1]) * flow, p[a + 2] + (p[a + 5] - p[a + 2]) * flow);
      this.dot.position.addScaledVector(this.world, Math.max(0, 1 - s / 5));
      const along = s / Math.max(1, n - 1);
      this.ndc.copy(this.dot.position).project(x.camera);
      if (this.ndc.x < -0.98 || this.ndc.x > 0.98 || this.ndc.z > 1) continue;
      const size = (0.1 + 0.07 * Math.min(1, s / 3)) * (1 - 0.5 * along) * (1 - ss(0.9, 1, along)) * (1 - ss(0.78, 0.86, this.ndc.y));
      if (size < 0.01) continue;
      this.dot.scale.setScalar(size * 1.7);
      this.dot.updateMatrix();
      this.halo.setMatrixAt(shown, this.dot.matrix);
      this.dot.scale.setScalar(size);
      this.dot.updateMatrix();
      this.guide.setMatrixAt(shown++, this.dot.matrix);
    }
    this.guide.count = this.halo.count = shown;
    this.guide.instanceMatrix.needsUpdate = true;
    this.halo.instanceMatrix.needsUpdate = true;
    const w = x.match.currentWeapon;
    const e = (n - 1) * 3;
    this.landing.position.set(p[e], p[e + 1], p[e + 2]).addScaledVector(x.landNormal, 0.12);
    // (tipped a little towards the view: never seen edge-on)
    this.world.copy(x.camera.position).sub(this.landing.position).normalize();
    this.landing.quaternion.setFromUnitVectors(Z, this.top.copy(x.landNormal).addScaledVector(this.world, 0.35).normalize());
    this.landing.scale.setScalar(w.blastRadius * (0.96 + 0.04 * Math.sin(x.seconds * 5)));
  }

  // ---------------------------------------------------------------- the camera

  /** Which shot of the scene a moment of the lift is in: the grip, the close shot at the hole, the hero shot. */
  private shotOf(rise: number): number {
    return rise < TEAR ? 0 : rise < TEAR + CLOSE ? 1 : 2;
  }

  /**
   * The scene's three shots. The grip: at its side, low and close, drifting round towards its front. The tear: a cut
   * to a low close shot at the hole, the block coming up and the crumbs flying at the lens. The lift: a cut to the
   * ground before it, a wide lens tilted up, the block swung up into the top of the picture, its legs at the bottom;
   * a slow push in; the view dips as its knees give.
   */
  private orbitPose(r: number, rise: number, place: THREE.Vector3, look: THREE.Vector3): number {
    const shot = this.shotOf(rise);
    let yaw: number;
    let el: number;
    let dist: number;
    let fov: number;
    if (shot === 0) {
      const k = ss(0, TEAR, rise);
      yaw = 100 - 30 * k + this.yawA;
      el = 10 - 4 * k + this.elA;
      // (from higher up, a little closer: what is round the hole drops out of the picture)
      dist = (5.4 - 0.7 * k) * r * (this.elA > 0 ? 0.88 : 1);
      fov = 42;
      look.copy(this.at).addScaledVector(this.up, -0.1 * r).addScaledVector(this.front, 1.7 * r);
    } else if (shot === 1) {
      const k = (rise - TEAR) / CLOSE;
      yaw = this.yawB + 6 * k;
      el = 3 + this.elB;
      dist = (4.4 - 0.4 * k) * r * (this.elB > 0 ? 0.88 : 1);
      fov = 52;
      look.copy(this.at).addScaledVector(this.up, (-0.4 + 0.9 * k) * r).addScaledVector(this.front, 2.3 * r);
    } else {
      const k = ss(TEAR + CLOSE, SAG, rise);
      const dip = this.sag(rise);
      // (a fast push in as its knees give, then still)
      const push = dip;
      yaw = 24 + 4 * k + this.heroYaw;
      el = 0;
      // (once it holds it up: back to the whole of it, its legs on the ground line)
      const top = ss(SAG + SAG_DOWN + SAG_UP, SAG + SAG_DOWN + SAG_UP + 0.06, rise);
      fov = 62;
      // (all of it in the picture, its feet to the block's top, as the block goes up: the middle of that looked at, from
      // as far as it needs inside the bars; a quick push in as its knees give)
      void top;
      const high = Math.max(1.6 * r, (this.blockAt.x - this.at.x) * this.up.x + (this.blockAt.y - this.at.y) * this.up.y + (this.blockAt.z - this.at.z) * this.up.z + 0.75 * r);
      const span = high + 1.05 * r;
      // (wider while it swings it up, the block nearer the view)
      dist = Math.max(5 * r, span / (0.68 + 0.18 * k)) * (1 - 0.08 * push) * (1 - 0.04 * k);
      look
        .copy(this.at)
        .addScaledVector(this.up, (high - 1.05 * r) / 2 - 0.2 * dip * r)
        .addScaledVector(this.front, 0.6 * r * (1 - ss(0.36, 0.7, rise)));
      // (from the ground: the camera just over it, under the ant's middle)
      const yawR = (yaw * Math.PI) / 180;
      this.d.copy(this.front).multiplyScalar(Math.cos(yawR)).addScaledVector(this.beside, Math.sin(yawR) * this.side);
      place
        .copy(this.at)
        .addScaledVector(this.d, dist)
        .addScaledVector(this.up, (-0.7 - 0.15 * dip + this.heroUp) * r);
      // (the ant on one third, the way it will throw open on the other)
      this.d.copy(look).sub(place).cross(this.up).normalize();
      look.addScaledVector(this.d, 1.2 * r * ss(TEAR + CLOSE, 0.5, rise));
      return fov;
    }
    const yawR = (yaw * Math.PI) / 180;
    const elR = (el * Math.PI) / 180;
    this.d
      .copy(this.front)
      .multiplyScalar(Math.cos(yawR) * Math.cos(elR))
      .addScaledVector(this.beside, Math.sin(yawR) * Math.cos(elR) * this.side)
      .addScaledVector(this.up, Math.sin(elR));
    place.copy(look).addScaledVector(this.d, dist);
    return fov;
  }

  /** How far its knees have given (0..1): down over 0.3 s, back up over 0.25 s. */
  private sag(rise: number): number {
    return rise < SAG ? 0 : rise < SAG + SAG_DOWN ? ss(SAG, SAG + SAG_DOWN, rise) : 1 - ss(SAG + SAG_DOWN, SAG + SAG_DOWN + SAG_UP, rise);
  }

  private orbit(x: LiftContext, rise: number): void {
    const fov = this.orbitPose(x.view.species.radius, rise, this.want, this.wantLook);
    this.clear(this.wantLook, this.want, x.ground);
    // (a cut between shots; within one, smooth)
    const shot = this.shotOf(rise);
    const cut = shot !== this.shot;
    this.shot = shot;
    const e = cut ? 1 : 1 - Math.exp(-x.dt * 12);
    this.place.lerp(this.want, e);
    this.look.lerp(this.wantLook, e);
    if (cut) x.camera.fov = fov;
    if (shot === 2) {
      this.look.addScaledVector(this.up, this.heroRaise);
      // (backing off along the ground, away from it; never under what is drawn there)
      this.backAt.copy(this.place);
      this.world.copy(this.place).sub(this.look);
      this.world.addScaledVector(this.up, -this.world.dot(this.up));
      const away = this.world.length();
      if (away > 1e-4) this.place.addScaledVector(this.world, this.heroBack);
      this.keepAbove(x.ground, x.view.species.radius);
    }
    this.apply(x, fov);
    if (shot === 2) {
      // (as it is on the screen: the block's top under the top bar and its feet over the bottom one, with room; the look
      // goes after whichever is out, and the view backs off when both are)
      const r = x.view.species.radius;
      this.ndc.copy(this.blockAt).addScaledVector(this.up, 0.75 * r).project(x.camera);
      const over = this.ndc.y > 0.74;
      this.ndc.copy(this.at).addScaledVector(this.up, -0.95 * r).project(x.camera);
      const under = this.ndc.y < -0.74;
      if (over && under) this.heroBack = Math.min(0.6, this.heroBack + 0.02);
      else if (!over && !under) this.heroBack = Math.max(0, this.heroBack - 0.008);
      if (over && !under) this.heroRaise = Math.min(3 * r, this.heroRaise + 0.12 * r);
      else if (under && !over) this.heroRaise = Math.max(-1.2 * r, this.heroRaise - 0.12 * r);
      else if (!over && !under) this.heroRaise *= 0.97;
      this.place.copy(this.backAt);
      this.look.addScaledVector(this.up, -this.heroRaise);
    } else {
      this.heroRaise = 0;
      this.heroBack = 0;
    }
  }

  /** While it aims: behind its shoulder, low, the block over the picture, looking where it aims. */
  private aimShot(x: LiftContext, power: number): void {
    const r = x.view.species.radius;
    const pivot = this.wantLook.copy(this.at).addScaledVector(this.up, 2.3 * r);
    // (behind it along the ground, whatever the aim's slope: the aim's height only tilts the look)
    const rise = this.aim.dot(this.up);
    this.flat.copy(this.aim).addScaledVector(this.up, -rise);
    if (this.flat.lengthSq() < 1e-4) this.flat.copy(this.front);
    this.flat.normalize();
    this.d.crossVectors(this.flat, this.up).normalize();
    // (where there is no room behind it, higher, or over its other shoulder)
    if (this.stanceT === 0 || Math.floor(this.stanceT * 4) !== Math.floor((this.stanceT - x.dt) * 4)) {
      let best = -1;
      for (const side of [this.side, -this.side])
        for (let k = 0; k < AIM_UP.length * AIM_ROUND.length; k++) {
          const up = AIM_UP[k % AIM_UP.length];
          const round = AIM_ROUND[Math.floor(k / AIM_UP.length)];
          this.aimPlace(pivot, side, up, power, r, this.want, round);
          const far = this.want.distanceTo(pivot);
          this.clear(pivot, this.want, x.ground);
          // (room: none taken by what is between; and what stands right behind it would fill the picture)
          const room = this.want.distanceTo(pivot) / far;
          const score = (room > 0.92 ? 1 : room * 0.8) - (k % AIM_UP.length) * 0.05 - Math.floor(k / AIM_UP.length) * 0.07 - (side === this.side ? 0 : 0.08);
          if (score > best + 0.02) {
            best = score;
            this.aimSide = side;
            this.aimUp = up;
            this.aimRound = round;
          }
        }
    }
    this.aimPlace(pivot, this.aimSide, this.aimUp, power, r, this.want, this.aimRound);
    this.clear(pivot, this.want, x.ground);
    // (a cut to it from the lift's last shot, then held firm)
    const cut = this.shot !== 7;
    this.shot = 7;
    const e = cut ? 1 : 1 - Math.exp(-x.dt * 10);
    if (cut) x.camera.fov = 52;
    this.place.lerp(this.want, e);
    // (it and its block low on one side of the picture, where it aims ahead of it)
    this.wantLook.copy(pivot).addScaledVector(this.flat, 7 * r).addScaledVector(this.up, (-2.4 + 2.6 * Math.max(-0.3, rise)) * r).addScaledVector(this.d, 1.8 * r * this.aimSide);
    // (with a way to show: between the ant and where it lands, so both are in the picture, the arc's top under the HUD)
    const n = x.path.length;
    if (n >= 6 && this.apex(x.path, pivot)) {
      this.wantLook.set(x.path[n - 3], x.path[n - 2], x.path[n - 1]).lerp(this.at, 0.62).addScaledVector(this.up, 0.6 * r);
      this.wantLook.lerp(this.top, 0.12);
    }
    this.look.lerp(this.wantLook, e);
    this.apply(x, 58 - 8 * ss(0.8, 1, power));
  }
  private aimSide = 1;
  /** The close shot at the tear: how far round from its front (degrees), one that sees the hole. */
  private yawB = 58;
  /** The grip's shot: turned this far (degrees) from its usual, to see the hole. */
  private yawA = 0;
  /** The hero shot raised this much (radii) where something close would hide its feet. */
  private heroUp = 0;
  /** The hero shot turned this far (degrees) round it, to see its feet. */
  private heroYaw = 0;
  /** The hero shot's look raised this much (radii) to keep the block's top under the bars. */
  private heroRaise = 0;
  /** The hero shot backed off this much (of its distance) where the block and its feet do not both fit. */
  private heroBack = 0;
  private readonly backAt = new THREE.Vector3();

  /** The camera kept over what is drawn under it (a little above it), never in or under a part. */
  private keepAbove(ground: DrawnGround, r: number): void {
    this.top.copy(this.place).addScaledVector(this.up, 6 * r);
    const t = ground.rest(this.top.x, this.top.y, this.top.z, -this.up.x, -this.up.y, -this.up.z, 12 * r);
    if (t < 0) return;
    const above = 6 * r - t;
    if (above < 0.35 * r) this.place.addScaledVector(this.up, 0.35 * r - above);
  }
  private elA = 0;
  private elB = 0;
  private readonly top = new THREE.Vector3();

  /** The highest point of the throw's way over `from` (into `top`); false: no way. */
  private apex(p: readonly number[], from: THREE.Vector3): boolean {
    let best = -Infinity;
    for (let i = 0; i + 2 < p.length; i += 3) {
      const h = (p[i] - from.x) * this.up.x + (p[i + 1] - from.y) * this.up.y + (p[i + 2] - from.z) * this.up.z;
      if (h > best) {
        best = h;
        this.top.set(p[i], p[i + 1], p[i + 2]);
      }
    }
    return best > -Infinity;
  }
  private readonly flat = new THREE.Vector3();
  private aimUp = 0.6;

  /** Behind it, `round` degrees off the throw's line to one side (25: over its shoulder), `up` radii higher. */
  private aimPlace(pivot: THREE.Vector3, side: number, up: number, power: number, r: number, out: THREE.Vector3, round = 25): void {
    const a = (round * Math.PI) / 180;
    const back = (11 - 1.5 * power) * r;
    out
      .copy(pivot)
      .addScaledVector(this.flat, -Math.cos(a) * back)
      .addScaledVector(this.d, Math.sin(a) * back * side)
      .addScaledVector(this.up, (up + 0.6 - 1.3 * power) * r);
  }
  private aimRound = 25;

  /**
   * The release: a cut to behind its shoulder, three-quarters, the ant on one side and the way it throws open on the
   * other; it snaps forward and the block leaves its hands in the same shot; then the view pans up after the block.
   */
  private releaseShot(x: LiftContext): void {
    const r = (this.thrower ?? x.view).species.radius;
    if (this.shot !== 9) {
      this.shot = 9;
      this.panMost = 0.6;
      this.lowered = 0;
      this.shake = Math.max(this.shake, 0.7);
      // (dust from its feet as it throws)
      for (const s of [1, -1]) {
        this.world.copy(this.at).addScaledVector(this.beside, s * 1.3 * r).addScaledVector(this.up, -0.8 * r);
        this.puff(this.world.x, this.world.y, this.world.z, 10, this.soil[0] * 1.5 + 0.05, this.soil[1] * 1.5 + 0.05, this.soil[2] * 1.5 + 0.05);
      }
      // (the way it threw, along the ground)
      this.flat.copy(this.aim).addScaledVector(this.up, -this.aim.dot(this.up));
      if (this.flat.lengthSq() < 1e-4) this.flat.copy(this.front);
      this.flat.normalize();
      this.d.crossVectors(this.flat, this.up).normalize();
      this.place
        .copy(this.at)
        .addScaledVector(this.flat, -8 * r)
        .addScaledVector(this.d, 4.2 * r * this.aimSide)
        .addScaledVector(this.up, 3.0 * r);
      this.wantLook.copy(this.at).addScaledVector(this.up, 1.7 * r).addScaledVector(this.flat, 4 * r).addScaledVector(this.d, -1.6 * r * this.aimSide);
      this.clear(this.wantLook, this.place, x.ground);
      this.look.copy(this.wantLook);
      this.releaseLook.copy(this.wantLook);
      this.releasePlace.copy(this.place);
      x.camera.fov = 52;
    }
    // (after the block: the view turns up to it, and eases back a little)
    if (this.projectiles.first(this.want)) {
      // (the ant kept in the picture a moment, then the view turns up after the block, halfway between the two)
      const k = ss(0.1, 0.55, this.throwT);
      // (from where it looked at the cut towards the block, as far as keeps the ant in the picture; a little in)
      const mix = Math.min(0.6 * k, this.panMost);
      this.wantLook.lerpVectors(this.releaseLook, this.want, mix);
      this.look.lerp(this.wantLook, 1 - Math.exp(-x.dt * 8));
      this.place.lerpVectors(this.releasePlace, this.want, 0.12 * mix);
      // (a cool light goes with it, so it shows against the dark)
      this.rim.color.copy(WARM);
      this.rim.position.copy(this.want).addScaledVector(this.up, 1.5);
      // (hot at its hands for a moment, then faint with the block)
      this.rim.intensity = 40 * Math.exp(-this.throwT * 25) + 5 * (1 - ss(0.4, RELEASE, this.throwT));
    }
    this.apply(x, 56);
    // (the ant's head kept in the picture: the view turns up after the block no further than that)
    this.ndc.copy(this.at).addScaledVector(this.up, 0.6 * r).project(x.camera);
    if (this.ndc.y < -0.62) {
      this.panMost = Math.max(0, Math.min(this.panMost, 0.6 * ss(0.1, 0.55, this.throwT)) - 0.05);
      // (still under the line with no turn up at all: the view looks lower)
      if (this.panMost === 0 && this.lowered < 3 * r) {
        this.releaseLook.addScaledVector(this.up, -0.2 * r);
        this.lowered += 0.2 * r;
      }
    }
  }

  private apply(x: LiftContext, fov: number): void {
    const c = x.camera;
    c.position.copy(this.place);
    if (this.shake > 0.001) {
      const a = this.shake * 0.2;
      c.position.addScaledVector(this.up, Math.sin(x.seconds * 83) * a).addScaledVector(this.beside, Math.sin(x.seconds * 97 + 1) * a);
      this.shake *= Math.exp(-x.dt * 7);
    }
    c.up.set(0, 1, 0);
    c.lookAt(this.look);
    this.lastCamera.copy(c.position);
    if (Math.abs(c.fov - fov) > 0.001) {
      c.fov += (fov - c.fov) * (1 - Math.exp(-x.dt * 10));
      c.updateProjectionMatrix();
    }
  }

  /** How well `place` sees the hole: one for each of its middle and four points round its crack in sight, one if nothing pushes it in (6: all). */
  private seesHole(place: THREE.Vector3, look: THREE.Vector3, ground: DrawnGround): number {
    const back = look.distanceTo(place);
    this.ndc.copy(place);
    this.clear(look, this.ndc, ground);
    let seen = this.ndc.distanceTo(look) < back * 0.9 ? 0 : 1;
    for (let i = 0; i < 5; i++) {
      const a = (i * Math.PI) / 2;
      this.top.copy(this.surface).addScaledVector(this.up, 0.3);
      if (i > 0) this.top.addScaledVector(this.front, Math.cos(a) * 1.6).addScaledVector(this.beside, Math.sin(a) * 1.6);
      this.world.copy(this.top).sub(place);
      const l = this.world.length();
      this.world.divideScalar(l);
      if (ground.raycast(place.x, place.y, place.z, this.world.x, this.world.y, this.world.z, l - 0.4) < 0) seen++;
    }
    if (!this.bottomClear(place, look, ground)) seen -= 2;
    // (the hole's far side, seen over the block that stands in it: from high enough, the hole shows beside it)
    this.world.copy(this.surface).sub(place);
    this.world.addScaledVector(this.up, -this.world.dot(this.up)).normalize();
    this.top.copy(this.surface).addScaledVector(this.world, 1.4).addScaledVector(this.up, 0.1);
    this.flat.copy(this.surface).addScaledVector(this.up, 0.7);
    if (this.segmentFrom(place, this.top, this.flat) > 1.25) seen += 2;
    return seen;
  }

  /** How many of its feet (where they stand when it rears up) are in sight from `place`. */
  private feetSeen(place: THREE.Vector3, r: number, ground: DrawnGround): number {
    let hidden = 0;
    for (const [f, s] of [[0.6, 1], [0.6, -1], [-0.6, 1], [-0.6, -1], [0.45, 1.75], [0.45, -1.75]]) {
      this.top.copy(this.at).addScaledVector(this.up, -0.75 * r).addScaledVector(this.front, f * r).addScaledVector(this.beside, s * r);
      this.world.copy(this.top).sub(place);
      const l = this.world.length();
      this.world.divideScalar(l);
      if (ground.raycast(place.x, place.y, place.z, this.world.x, this.world.y, this.world.z, l - 1.1 * r) >= 0) hidden++;
    }
    return 6 - hidden;
  }

  /** How far `point` is from the segment from `a` to `b`. */
  private segmentFrom(a: THREE.Vector3, b: THREE.Vector3, point: THREE.Vector3): number {
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abz = b.z - a.z;
    const l2 = abx * abx + aby * aby + abz * abz || 1;
    const k = Math.max(0, Math.min(1, ((point.x - a.x) * abx + (point.y - a.y) * aby + (point.z - a.z) * abz) / l2));
    const dx = a.x + abx * k - point.x;
    const dy = a.y + aby * k - point.y;
    const dz = a.z + abz * k - point.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  /** The bottom of the picture, left, middle and right: nothing close in front of the lens there. */
  private bottomClear(place: THREE.Vector3, look: THREE.Vector3, ground: DrawnGround): boolean {
    this.top.copy(look).sub(place);
    const along = this.top.length();
    this.flat.crossVectors(this.top, this.up).normalize();
    for (const s of [-1, 0, 1]) {
      this.world.copy(this.top).addScaledVector(this.up, -along * 0.3).addScaledVector(this.flat, s * along * 0.45).normalize();
      const hit = ground.raycast(place.x, place.y, place.z, this.world.x, this.world.y, this.world.z, along * 0.8);
      if (hit >= 0 && hit < along * 0.65) return false;
    }
    return true;
  }

  /** Pull `place` in front of anything solid between it and `look`. */
  private clear(look: THREE.Vector3, place: THREE.Vector3, ground: DrawnGround): void {
    this.world.copy(place).sub(look);
    const l = this.world.length();
    if (l < 1e-3) return;
    this.world.divideScalar(l);
    const start = Math.min(1.2, l * 0.3);
    const hit = ground.raycast(look.x + this.world.x * start, look.y + this.world.y * start, look.z + this.world.z * start, this.world.x, this.world.y, this.world.z, l - start + 0.7);
    if (hit < 0) return;
    place.copy(look).addScaledVector(this.world, Math.max(1.8, start + hit - 0.7));
  }

  // ---------------------------------------------------------------- the light and the picture

  private picture(x: LiftContext, rise: number, stance: boolean, power: number): void {
    const r = x.view.species.radius;
    const ease = 1 - Math.exp(-x.dt * 8);
    // a warm light behind it and above, so its edges and the block's glow against the dimmed world
    this.d.copy(this.at).sub(x.camera.position).normalize();
    const hero = rise >= TEAR + CLOSE && this.throwT < 0 && !stance;
    if (rise < TEAR + CLOSE && this.throwT < 0 && !stance)
      // (at the grip and the tear: over the hole, on the camera's side, so the ant's face and the block are lit)
      this.want.copy(this.hole).addScaledVector(this.up, 2.6 * r).addScaledVector(this.d, -2.2 * r);
    // (the lift, seen from low in front: a key from the camera's side, high, that reaches its face and its legs)
    // (once it holds it up: lower, nearer the view's axis, at its eyes: light in them)
    else if (hero) this.want.copy(this.at).addScaledVector(this.up, (2.2 - 0.4 * ss(0.95, 1, rise)) * r).addScaledVector(this.d, -3.2 * r).addScaledVector(this.beside, (2.4 - 1.6 * ss(0.95, 1, rise)) * r * this.side);
    else this.want.copy(this.at).addScaledVector(this.up, (3.4 + 1.2 * ss(0.3, 0.9, rise)) * r).addScaledVector(this.d, 2.0 * r).addScaledVector(this.beside, 2.0 * r * this.side);
    this.light.position.lerp(this.want, this.lastRise < 0.02 || this.shot !== this.lightShot ? 1 : ease);
    this.lightShot = this.shot;
    this.light.color.copy(WARM);
    const goal = this.throwT >= 0 ? 10 * (1 - ss(0, RELEASE, this.throwT)) : stance ? 16 + 8 * power : hero ? 26 : 6 + 18 * ss(0.05, 0.3, rise);
    this.light.intensity += (goal - this.light.intensity) * ease;
    if (rise < TEAR + CLOSE && this.throwT < 0 && !stance) {
      // (the hole and its crack lit from just over it, on the camera's side: they read on a dark ground too)
      this.rim.color.copy(WARM);
      this.rim.position.copy(this.surface).addScaledVector(this.up, 0.5 * r).addScaledVector(this.d, -1.1 * r);
      this.rim.intensity += (50 * ss(0.02, 0.1, rise) * (1 - ss(TEAR - 0.02, TEAR + 0.05, rise)) - this.rim.intensity) * ease;
    } else if (this.throwT < 0) {
      // a cool light behind the block and its head, away from the camera: their outline against the dark
      this.rim.color.copy(COOL);
      this.rim.position.copy(this.at).addScaledVector(this.up, (OVERHEAD + 1.4) * r).addScaledVector(this.d, 2.6 * r);
      const rimGoal = hero || stance ? 20 * ss(0.4, 0.7, rise) : 0;
      this.rim.intensity += (rimGoal - this.rim.intensity) * ease;
    }
    const dim = this.throwT >= 0 ? 0.5 * (1 - ss(0.1, RELEASE, this.throwT)) : stance ? 0.42 + 0.15 * power : 0.5 + 0.2 * ss(0, 0.3, rise);
    this.fx.dim.value += (dim - this.fx.dim.value) * ease;
    this.fx.vignette.value = Math.min(0.8, this.fx.dim.value * 0.85);
    this.fx.subject.value = x.camera.position.distanceTo(this.at) + BLOCK;
    const tear = rise >= TEAR ? Math.exp(-(rise - TEAR) * 40) * 0.035 : 0;
    const go = this.throwT >= 0 ? (this.releaseAt < 0.035 ? 0.12 : Math.exp(-this.throwT * 45) * 0.04) : 0;
    // (the instant it lets go: the whole picture warm for a frame)
    this.blink(this.throwT >= 0 && this.releaseAt >= 0 && this.releaseAt < 0.035);
    this.fx.flashTint.value.set(1, 0.78, 0.5);
    this.fx.flash.value = Math.max(tear, go);
  }

  // ---------------------------------------------------------------- the ant

  private lift(view: BugView, rise: number, power: number, seconds: number): void {
    const pose = view.pose;
    const r = view.species.radius;
    const held = ss(0.9, 1, rise);
    pose.weight = ss(0, 0.1, rise);
    pose.brace = pose.weight;
    pose.stoop = 1 - ss(0.3, 0.6, rise);
    // (its knees give under the weight, then it pushes it up)
    const sag = this.sag(rise);
    // (it strains as it tears it out; its legs shake under it once it holds it)
    const strain = ss(0.1, TEAR, rise) * (1 - ss(TEAR, TEAR + 0.04, rise));
    // (up, it has it: the shaking settles to a slow breath, the head up)
    const up = ss(SAG + SAG_DOWN + SAG_UP, 1, rise);
    pose.quake = Math.max(strain * 0.8, ss(0.4, 0.7, rise) * (0.55 + 0.45 * sag) * (1 - 0.65 * up) + 0.3 * power * held);
    const shake = held * (0.03 * Math.sin(seconds * 31) + 0.018 * Math.sin(seconds * 17.3)) + strain * 0.04 * Math.sin(seconds * 47);
    pose.lean = shake + 0.7 * power * held + 0.12 * sag;
    pose.sink = 0.45 * sag;
    // (the head goes down with the strain, its eyes screwed up; up again once it holds it)
    // (held up: it looks ahead, its face to the view, its eyes in the light)
    pose.look = 0.3 * held - 0.18 * up - 0.45 * sag - 0.2 * strain;
    this.squint = Math.min(1, 0.85 * sag + 0.7 * strain);
    pose.sway = 0;
    pose.spread = 0;
    pose.fold = 0;
    pose.tie = 0;
    // the block: worked loose in the hole, torn out, held before it, swung up over its head
    const b = this.local;
    if (rise < TEAR) {
      // (under the ground till it grips it; then it comes up through it as it heaves, slowly at first)
      const k = ss(0.09, TEAR, rise);
      b.set(0.05 * Math.sin(seconds * 23) * strain, -2.5 + 1.5 * k * k, 2.5);
    } else if (rise < 0.32) {
      const k = ss(TEAR, 0.32, rise);
      // (out of the ground, it is swung a little to the far side: the ant's face shows beside it)
      b.set(-0.55 * this.side * ss(TEAR, TEAR + 0.03, rise) * (1 - k), -1.0 + 1.1 * k, 2.5 - 0.15 * k);
    } else {
      const k = ss(0.32, SAG, rise);
      // (an arc: up in front, then back over it)
      const a = (1 - k) * (1 - k);
      const m = 2 * k * (1 - k);
      const c = k * k;
      b.set(0, 0.1 * a + 3.3 * m + OVERHEAD * c, 2.35 * a + 2.0 * m);
    }
    b.y -= 0.6 * sag;
    // (charged: drawn back over its shoulders)
    b.y -= 0.3 * power * held;
    b.z -= 1.2 * power * held;
    b.y += shake * 0.6 + 0.06 * up * Math.sin(seconds * 15);
    // its front legs on the block: on its sides in front, under it overhead, raised high
    const under = ss(0.4, 0.85, rise);
    this.world.copy(b).applyQuaternion(view.root.quaternion).add(view.root.position);
    // (out of the ground it comes at the crack, over the very hole the match makes: from there it goes over into
    // its hands' way; the model's own frame may face a little off the bug's heading)
    const atCrack = rise < TEAR ? 1 : 1 - ss(TEAR, 0.32, rise);
    if (atCrack > 0) {
      const depth = rise < TEAR ? -1.9 + 1.4 * ss(0.09, TEAR, rise) ** 2 : -0.5 + 0.6 * ss(TEAR, 0.32, rise);
      this.ndc.copy(this.surface).addScaledVector(this.up, depth);
      if (rise >= TEAR) this.ndc.addScaledVector(this.beside, -0.55 * this.side * ss(TEAR, TEAR + 0.03, rise));
      this.world.lerp(this.ndc, atCrack);
      // (its hands where it is, in the model's frame)
      b.copy(this.world).sub(view.root.position).applyQuaternion(this.inverse.copy(view.root.quaternion).invert());
    }
    // (its hands right under the slab's broken underside)
    pose.grip.set(b.x + 0.95 - 0.1 * under, b.y - 0.15 - 0.32 * under, b.z - 0.1).divideScalar(r);
    pose.nock.set(b.x - (0.95 - 0.1 * under), b.y - 0.15 - 0.32 * under, b.z - 0.1).divideScalar(r);
    this.blockAt.copy(this.world);
    // (held up, tipped a little towards the view: its top, the ground's face, shows)
    this.d.copy(this.lastCamera).sub(this.world);
    this.d.addScaledVector(this.up, -this.d.dot(this.up));
    if (this.d.lengthSq() > 1e-6) this.d.normalize();
    this.tilt.setFromUnitVectors(this.up, this.ndc.copy(this.up).addScaledVector(this.d, 0.38 * ss(0.5, SAG, rise)).normalize());
    this.projectiles.hold(rise < 0.09 ? null : this.world, rise, this.tilt);
    // (dark with soil as it comes out, its own colour as it clears the ground)
    const clean = 0.35 + 0.65 * ss(0.1, 0.42, rise);
    this.block.clean.value = clean;
  }

  /** The throw's follow-through: forward, its front legs after the block, then down on all six. */
  private follow(view: BugView, k: number): void {
    const pose = view.pose;
    const r = view.species.radius;
    // (in seconds of the real clock: the span is THROW)
    const s = k * THROW;
    pose.weight = 1 - ss(0.95, THROW, s);
    pose.brace = pose.weight;
    pose.quake = 0;
    pose.sink = 0.25 * Math.sin(Math.PI * ss(0.08, 0.36, s));
    // (over forward as it lets go, then back on its legs; its head comes up to watch the block go, and stays up)
    pose.stoop = 0.8 * ss(0, 0.08, s) * (1 - ss(0.13, 0.3, s));
    pose.lean = -0.55 * ss(0, 0.08, s) * (1 - ss(0.13, 0.3, s));
    pose.look = 0.8 * ss(0.12, 0.26, s);
    const f = ss(0, 0.14, s);
    pose.grip.set(0.6, 1.85 - 1.3 * f, 0.2 + 2.0 * f).divideScalar(r);
    pose.nock.set(-0.6, 1.85 - 1.3 * f, 0.2 + 2.0 * f).divideScalar(r);
    if (k >= 1) this.rest(view);
  }

  private rest(view: BugView): void {
    const pose = view.pose;
    pose.weight = 0;
    pose.brace = 0;
    pose.stoop = 0;
    pose.lean = 0;
    pose.quake = 0;
    pose.sink = 0;
  }
}
