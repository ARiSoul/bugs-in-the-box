import * as THREE from 'three';

/** How long the trail from a scout to the enemy it marked lasts (ms), and its specks. */
const TRAIL_LIFE = 1400;
const TRAIL_SPECKS = 40;

interface Mark {
  readonly unit: number;
  readonly group: THREE.Group;
  readonly gem: THREE.Mesh;
  readonly ring: THREE.Mesh;
  /** A thin shaft of light from the bug up to its gem: it is found from afar. */
  readonly beam: THREE.Mesh;
  readonly t0: number;
}

interface Trail {
  readonly from: THREE.Vector3;
  readonly to: THREE.Vector3;
  readonly t0: number;
}

const m4 = new THREE.Matrix4();
const q = new THREE.Quaternion();
const p = new THREE.Vector3();
const s = new THREE.Vector3();

/**
 * Enemies marked by a scout's Scent Trail: an amber gem over each and a ring at its feet, drawn through what stands
 * between (its team smells it through walls); and, as it is marked, a trail of specks from the scout to it. Render only.
 */
export class ScentMarks {
  private readonly marks: Mark[] = [];
  private readonly trails: Trail[] = [];
  private readonly specks: THREE.InstancedMesh;
  private readonly gemGeo = new THREE.OctahedronGeometry(0.42, 0).scale(0.75, 1.25, 0.75);
  private readonly ringGeo = new THREE.TorusGeometry(1.35, 0.07, 6, 40).rotateX(Math.PI / 2);
  private readonly beamGeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 6, 1, true).translate(0, 0.5, 0);

  private readonly color: THREE.Color;

  /** `color`: its marks' (a scent's amber, by default); `size`: its gem's; `beam`: a shaft of light down to the bug. */
  constructor(
    private readonly scene: THREE.Scene,
    color = 0xffc94a,
    private readonly size = 1,
    private readonly beam = true,
  ) {
    this.color = new THREE.Color(color);
    this.specks = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(0.2, 0),
      new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.9, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending }),
      TRAIL_SPECKS * 4,
    );
    this.specks.count = 0;
    this.specks.renderOrder = 20;
    this.specks.frustumCulled = false;
    scene.add(this.specks);
  }

  private warm: THREE.Object3D[] | null = null;
  /** What the map's warm-up compiles: a mark's gem, ring and beam as a mark draws them (hidden), and its specks. */
  warmables(): THREE.Object3D[] {
    this.warm ??= [
      new THREE.Mesh(this.gemGeo, new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false })),
      new THREE.Mesh(this.ringGeo, new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.6, depthTest: false, depthWrite: false })),
      new THREE.Mesh(this.beamGeo, new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.35, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending })),
    ];
    for (const o of this.warm) {
      o.renderOrder = 21;
      o.visible = false;
    }
    return [...this.warm, this.specks];
  }

  /** Unit `unit` is marked (from `from`, the scout). */
  add(unit: number, from: THREE.Vector3, to: THREE.Vector3, now: number): void {
    this.remove(unit);
    const gem = new THREE.Mesh(this.gemGeo, new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false }));
    const ring = new THREE.Mesh(this.ringGeo, new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.6, depthTest: false, depthWrite: false }));
    const beam = new THREE.Mesh(this.beamGeo, new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.35, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending }));
    gem.renderOrder = ring.renderOrder = beam.renderOrder = 21;
    const group = new THREE.Group();
    group.add(beam, gem, ring);
    this.scene.add(group);
    beam.visible = this.beam;
    this.marks.push({ unit, group, gem, ring, beam, t0: now });
    if (from.distanceToSquared(to) > 1) this.trails.push({ from: from.clone(), to: to.clone(), t0: now });
  }

  /** Whether unit `unit` has a mark. */
  has(unit: number): boolean {
    return this.marks.some((m) => m.unit === unit);
  }

  /** The units marked now. */
  units(): number[] {
    return this.marks.map((m) => m.unit);
  }

  /** Its mark is gone (struck, or out of time). */
  remove(unit: number): void {
    const k = this.marks.findIndex((m) => m.unit === unit);
    if (k < 0) return;
    const m = this.marks[k];
    this.scene.remove(m.group);
    (m.gem.material as THREE.Material).dispose();
    (m.ring.material as THREE.Material).dispose();
    (m.beam.material as THREE.Material).dispose();
    this.marks.splice(k, 1);
  }

  clear(): void {
    while (this.marks.length > 0) this.remove(this.marks[0].unit);
    this.trails.length = 0;
    this.specks.count = 0;
  }

  /** Each frame: the marks follow their bugs (`at(unit)`: where its view is; null: it is gone); seen from `eye`, they keep a size on screen. */
  update(now: number, at: (unit: number) => THREE.Vector3 | null, eye: THREE.Vector3): void {
    for (const m of [...this.marks]) {
      const where = at(m.unit);
      if (!where) {
        this.remove(m.unit);
        continue;
      }
      const t = (now - m.t0) / 1000;
      // (it drops in from above, then bobs and turns; the ring breathes)
      const drop = Math.max(0, 1 - t * 3);
      m.group.position.copy(where);
      // (from afar, no smaller than from 16 units; over its name)
      const far = Math.max(1, where.distanceTo(eye) / 16);
      // (a scent's gem over its name; a small drop, as venom's, just over the bug)
      const high = this.beam ? 4.4 + far * 0.9 : 2.2;
      m.gem.position.set(0, high + Math.sin(t * 3) * 0.15 * far + drop * drop * 4, 0);
      m.gem.scale.setScalar(far * this.size);
      m.gem.rotation.y = t * 2.2;
      m.beam.position.set(0, 0.3, 0);
      m.beam.scale.set(far, high - 0.3, far);
      const breathe = 1 + Math.sin(t * 4) * 0.08;
      m.ring.position.set(0, -0.75, 0);
      m.ring.scale.setScalar(breathe * (1 + drop * 1.5));
      (m.ring.material as THREE.MeshBasicMaterial).opacity = 0.35 + 0.25 * (0.5 + 0.5 * Math.sin(t * 4)) + drop * 0.4;
    }
    // (the trails: specks running from the scout to the enemy, in a low arc, and fading)
    let n = 0;
    for (let k = this.trails.length - 1; k >= 0; k--) {
      const tr = this.trails[k];
      const age = (now - tr.t0) / TRAIL_LIFE;
      if (age >= 1) {
        this.trails.splice(k, 1);
        continue;
      }
      const far = tr.from.distanceTo(tr.to);
      for (let i = 0; i < TRAIL_SPECKS && n < this.specks.instanceMatrix.count; i++) {
        const f = i / (TRAIL_SPECKS - 1);
        // (drawn out from the scout in the first third, then fading from its end)
        if (f > age * 3) break;
        p.lerpVectors(tr.from, tr.to, f);
        p.y += Math.sin(f * Math.PI) * Math.min(10, far * 0.18) + Math.sin(f * 30 + now / 120) * 0.12;
        const size = (1 - age) * (0.6 + 0.4 * Math.sin(f * 20 - now / 90));
        s.setScalar(Math.max(0.05, size));
        m4.compose(p, q, s);
        this.specks.setMatrixAt(n++, m4);
      }
    }
    this.specks.count = n;
    this.specks.instanceMatrix.needsUpdate = true;
  }
}

/** Rings that spread out flat from a spot and fade: a hum, an alarm, a drop of nectar (render only). */
export class Pulses {
  private readonly geo = new THREE.TorusGeometry(1, 0.06, 6, 48).rotateX(Math.PI / 2);
  private readonly live: { mesh: THREE.Mesh; t0: number; radius: number; life: number }[] = [];

  constructor(private readonly scene: THREE.Scene) {}

  /** A ring at `at`, out to `radius`, over `life` ms. */
  pulse(at: THREE.Vector3, radius: number, color: number, now: number, life = 650): void {
    const mesh = new THREE.Mesh(this.geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending }));
    mesh.position.copy(at);
    mesh.renderOrder = 19;
    this.scene.add(mesh);
    this.live.push({ mesh, t0: now, radius, life });
  }

  update(now: number): void {
    for (let k = this.live.length - 1; k >= 0; k--) {
      const p = this.live[k];
      const f = (now - p.t0) / p.life;
      if (f < 0) {
        p.mesh.visible = false;
        continue;
      }
      p.mesh.visible = true;
      if (f >= 1) {
        this.scene.remove(p.mesh);
        (p.mesh.material as THREE.Material).dispose();
        this.live.splice(k, 1);
        continue;
      }
      // (fast out, slowing; thicker as it starts)
      const out = 1 - (1 - f) * (1 - f);
      p.mesh.scale.set(p.radius * out + 0.3, 1 + (1 - f) * 3, p.radius * out + 0.3);
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - f);
    }
  }

  clear(): void {
    for (const p of this.live) {
      this.scene.remove(p.mesh);
      (p.mesh.material as THREE.Material).dispose();
    }
    this.live.length = 0;
  }
}
