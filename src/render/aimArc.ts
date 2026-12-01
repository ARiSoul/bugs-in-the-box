/**
 * The start of a shot's way, for the aim's guide (render only, pure): points an even distance apart along the way a
 * shot of this speed takes from `(ox, oy, oz)` along `(dx, dy, dz)`, with its drop and the wind in it, for `length`
 * units of the way and no further: it shows how the shot leaves, never where it lands.
 * Written into `out` (x, y, z in turn, `count` points); returned for chaining.
 */
export function aimArc(
  out: number[],
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  speed: number,
  gravity: number,
  windX: number,
  windZ: number,
  length: number,
  count: number,
): number[] {
  out.length = 0;
  const gap = length / (count - 1);
  let x = ox;
  let y = oy;
  let z = oz;
  let vx = dx * speed;
  let vy = dy * speed;
  let vz = dz * speed;
  out.push(x, y, z);
  // (a still shot has no way to show: the points lie along the aim)
  if (!(speed > 1e-6)) {
    for (let i = 1; i < count; i++) out.push(ox + dx * gap * i, oy + dy * gap * i, oz + dz * gap * i);
    return out;
  }
  let gone = 0;
  let next = gap;
  // (small steps of time; a point each time the way gone passes the next mark)
  const dt = Math.min(1 / 240, gap / speed / 4);
  for (let n = 0; n < 20000 && out.length < count * 3; n++) {
    const px = x;
    const py = y;
    const pz = z;
    vx += windX * dt;
    vy -= gravity * dt;
    vz += windZ * dt;
    x += vx * dt;
    y += vy * dt;
    z += vz * dt;
    const step = Math.sqrt((x - px) * (x - px) + (y - py) * (y - py) + (z - pz) * (z - pz));
    while (gone + step >= next && out.length < count * 3) {
      const f = step > 0 ? (next - gone) / step : 0;
      out.push(px + (x - px) * f, py + (y - py) * f, pz + (z - pz) * f);
      next += gap;
    }
    gone += step;
  }
  return out;
}
