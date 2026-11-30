import * as THREE from 'three';

interface Flash {
  mesh: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  t0: number;
  radius: number;
  busy: boolean;
}

/** How many fireballs and bolts are made at the start: a pool, each with its own material, compiled with the map. */
const POOL = 8;

/** Short-lived expanding fireball at each explosion. Purely cosmetic. */
export class ExplosionFlashes {
  /** Fireballs, in the scene for good, hidden while free: a material made per blast would need a pipeline per blast. */
  private readonly pool: Flash[] = [];
  private readonly geometry = new THREE.SphereGeometry(1, 20, 14);

  constructor(private readonly scene: THREE.Scene) {
    for (let i = 0; i < POOL; i++) this.make();
  }

  private make(): Flash {
    const material = new THREE.MeshBasicMaterial({ color: 0xffb04a, transparent: true, opacity: 0.9, depthWrite: false });
    const mesh = new THREE.Mesh(this.geometry, material);
    mesh.visible = false;
    this.scene.add(mesh);
    const f: Flash = { mesh, t0: 0, radius: 0, busy: false };
    this.pool.push(f);
    return f;
  }

  spawn(position: THREE.Vector3, radius: number): void {
    // (none free: one more, its pipeline is cached already)
    const f = this.pool.find((p) => !p.busy) ?? this.make();
    f.busy = true;
    f.t0 = performance.now();
    f.radius = radius;
    f.mesh.position.copy(position);
    f.mesh.scale.setScalar(radius * 0.6);
    f.mesh.material.opacity = 0.9;
    f.mesh.visible = true;
  }

  update(now: number): void {
    for (const f of this.pool) {
      if (!f.busy) continue;
      const k = (now - f.t0) / 380;
      if (k >= 1) {
        f.busy = false;
        f.mesh.visible = false;
        continue;
      }
      f.mesh.scale.setScalar(f.radius * (0.6 + k * 0.9));
      f.mesh.material.opacity = 0.9 * (1 - k);
    }
  }

  /** The pooled meshes (the real ones), for the map's warm-up to compile. */
  warmables(): THREE.Object3D[] {
    return this.pool.map((f) => f.mesh);
  }
}

interface Bolt {
  line: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  position: THREE.BufferAttribute;
  t0: number;
  busy: boolean;
}

/** Points in a bolt (an arc has the most). */
const BOLT_POINTS = 11;

/** Jagged electric arcs (Short Circuit) and the glow of a dug tunnel. Purely cosmetic. */
export class LineFlashes {
  private readonly pool: Bolt[] = [];

  constructor(private readonly scene: THREE.Scene) {
    for (let i = 0; i < POOL; i++) this.make();
  }

  private make(): Bolt {
    const geometry = new THREE.BufferGeometry();
    const position = new THREE.BufferAttribute(new Float32Array(BOLT_POINTS * 3), 3);
    position.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', position);
    const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 1, depthTest: false }));
    line.renderOrder = 5;
    // (its points change at each use, and its bounds with them)
    line.frustumCulled = false;
    line.visible = false;
    this.scene.add(line);
    const b: Bolt = { line, position, t0: 0, busy: false };
    this.pool.push(b);
    return b;
  }

  /** Zig-zag bolt between two points. Render-side randomness is fine: it never feeds the game. */
  arc(a: THREE.Vector3, b: THREE.Vector3): void {
    const segments = BOLT_POINTS - 1;
    const bolt = this.take();
    const len = a.distanceTo(b);
    for (let i = 0; i <= segments; i++) {
      const k = i / segments;
      let x = a.x + (b.x - a.x) * k;
      let y = a.y + (b.y - a.y) * k;
      let z = a.z + (b.z - a.z) * k;
      if (i > 0 && i < segments) {
        x += (Math.random() - 0.5) * len * 0.12;
        y += (Math.random() - 0.5) * len * 0.12;
        z += (Math.random() - 0.5) * len * 0.12;
      }
      bolt.position.setXYZ(i, x, y, z);
    }
    this.show(bolt, segments + 1, 0x9fe8ff);
  }

  /** Straight hot line along a tunnel. */
  beam(a: THREE.Vector3, b: THREE.Vector3): void {
    const bolt = this.take();
    bolt.position.setXYZ(0, a.x, a.y, a.z);
    bolt.position.setXYZ(1, b.x, b.y, b.z);
    this.show(bolt, 2, 0xff8a3d);
  }

  private take(): Bolt {
    // (none free: one more, its pipeline is cached already)
    return this.pool.find((p) => !p.busy) ?? this.make();
  }

  private show(bolt: Bolt, count: number, color: number): void {
    bolt.position.needsUpdate = true;
    bolt.line.geometry.setDrawRange(0, count);
    bolt.line.material.color.setHex(color);
    bolt.line.material.opacity = 1;
    bolt.line.visible = true;
    bolt.busy = true;
    bolt.t0 = performance.now();
  }

  update(now: number): void {
    for (const b of this.pool) {
      if (!b.busy) continue;
      const k = (now - b.t0) / 450;
      if (k >= 1) {
        b.busy = false;
        b.line.visible = false;
        continue;
      }
      b.line.material.opacity = 1 - k;
    }
  }

  /** The pooled lines (the real ones), for the map's warm-up to compile. */
  warmables(): THREE.Object3D[] {
    return this.pool.map((b) => b.line);
  }
}
