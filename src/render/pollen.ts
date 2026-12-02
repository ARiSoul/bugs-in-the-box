import * as THREE from 'three';
import type { Match } from '../game/match';

/** Motes in a cloud, how many clouds at once, how long a cloud hangs (s). */
const MOTES = 60;
const CLOUDS = 3;
const CLOUD_LIFE = 2.6;
/** Motes round each sneezy bug's head, how many bugs at once; the spray of a sneeze, how many at once, how long (s). */
const ITCH = 6;
const BUGS = 16;
const SPRAY = 40;
const SPRAYS = 4;
const SPRAY_LIFE = 0.45;

/**
 * Pollen (render only): the cloud a puff bursts into, hanging and settling; yellow motes round the head of each bug that
 * will sneeze (`Match.sneezy`); the spray of a sneeze, thrown out before it.
 */
export class PollenView {
  private readonly motes: THREE.InstancedMesh;
  private readonly clouds: { at: THREE.Vector3; r: number; t0: number; seed: number }[] = [];
  private readonly sprays: { at: THREE.Vector3; fx: number; fz: number; t0: number }[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.motes = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.12, 0), new THREE.MeshBasicMaterial({ color: 0xffd23a, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false }), MOTES * CLOUDS + ITCH * BUGS + SPRAY * SPRAYS);
    this.motes.frustumCulled = false;
    this.motes.visible = false;
    scene.add(this.motes);
  }

  warmables(): THREE.Object3D[] {
    return [this.motes];
  }

  /** A puff burst at `at`, its cloud `r` wide, at `now` (ms). */
  burst(at: THREE.Vector3, r: number, now: number): void {
    if (this.clouds.length >= CLOUDS) this.clouds.shift();
    this.clouds.push({ at: at.clone(), r, t0: now, seed: Math.random() * 100 });
  }

  /** A bug sneezed at `at`, facing (fx, fz): its spray goes out before it. */
  sneeze(at: THREE.Vector3, fx: number, fz: number, now: number): void {
    if (this.sprays.length >= SPRAYS) this.sprays.shift();
    this.sprays.push({ at: at.clone(), fx, fz, t0: now });
  }

  clear(): void {
    this.clouds.length = this.sprays.length = 0;
    this.motes.visible = false;
  }

  /** `at`: where a unit is drawn (null: not drawn); `height`: how tall. */
  update(match: Match, now: number, at: (unit: number) => THREE.Vector3 | null, height: (unit: number) => number): void {
    let n = 0;
    const t = now / 1000;
    // (each cloud: motes spread out from the burst fast, then drift and sink, and thin)
    for (const c of this.clouds) {
      const a = (now - c.t0) / 1000;
      if (a > CLOUD_LIFE) continue;
      const out = 1 - Math.exp(-a * 5);
      for (let i = 0; i < MOTES; i++) {
        const u = Math.sin(i * 12.9898 + c.seed) * 43758.5453;
        const f = u - Math.floor(u);
        const v = Math.sin(i * 78.233 + c.seed) * 12345.678;
        const g = v - Math.floor(v);
        const th = f * Math.PI * 2;
        const ph = Math.acos(2 * g - 1);
        const rr = c.r * (0.35 + 0.65 * ((i * 0.618) % 1)) * out;
        this.p.set(c.at.x + Math.sin(ph) * Math.cos(th) * rr + 0.3 * Math.sin(t * 1.7 + i), c.at.y + Math.cos(ph) * rr * 0.6 - a * 0.5, c.at.z + Math.sin(ph) * Math.sin(th) * rr + 0.3 * Math.cos(t * 1.3 + i));
        const k = (1.6 - a / CLOUD_LIFE) * (0.8 + 0.4 * f);
        this.m.makeScale(k, k, k).setPosition(this.p);
        this.motes.setMatrixAt(n++, this.m);
      }
    }
    // (round the head of each that will sneeze: a few motes, circling)
    let b = 0;
    for (const unit of match.sneezy.keys()) {
      const p = at(unit);
      if (!p || b++ >= BUGS) continue;
      const r = match.units[unit].bug.species.radius;
      for (let i = 0; i < ITCH; i++) {
        const a = t * 2.2 + (i / ITCH) * Math.PI * 2;
        this.p.set(p.x + Math.cos(a) * r * 0.9, p.y + height(unit) * 0.55 + 0.25 * Math.sin(a * 3 + unit), p.z + Math.sin(a) * r * 0.9);
        const k = 0.9;
        this.m.makeScale(k, k, k).setPosition(this.p);
        this.motes.setMatrixAt(n++, this.m);
      }
    }
    // (a sneeze: a spray thrown out before it, slowing, falling)
    for (const s of this.sprays) {
      const a = (now - s.t0) / 1000;
      if (a > SPRAY_LIFE) continue;
      for (let i = 0; i < SPRAY; i++) {
        const side = ((i * 0.618) % 1) * 2 - 1;
        const up = ((i * 0.381) % 1) * 2 - 1;
        // (most slow, near the nose; a few thrown far)
        const r = (i * 0.7) % 1;
        const go = (1.5 + 8.5 * r * r) * (1 - Math.exp(-a * 6)) / 6;
        const sx = -s.fz * side * 0.5;
        const sz = s.fx * side * 0.5;
        this.p.set(s.at.x + (s.fx + sx) * go * 3, s.at.y + up * go * 0.8 - a * a * 2, s.at.z + (s.fz + sz) * go * 3);
        // (fine specks, from the face out in a cone, falling and gone in 0.4 s)
        // (a burst at the face first: a few of them big)
        const k = 0.9 * (1 - a / SPRAY_LIFE) * (a < 0.1 && i % 4 === 0 ? 2.6 : 1);
        this.m.makeScale(k, k, k).setPosition(this.p);
        this.motes.setMatrixAt(n++, this.m);
      }
    }
    while (this.clouds.length > 0 && (now - this.clouds[0].t0) / 1000 > CLOUD_LIFE) this.clouds.shift();
    while (this.sprays.length > 0 && (now - this.sprays[0].t0) / 1000 > SPRAY_LIFE) this.sprays.shift();
    this.motes.count = n;
    this.motes.visible = n > 0;
    if (n > 0) this.motes.instanceMatrix.needsUpdate = true;
  }
}
