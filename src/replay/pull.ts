/** Points of a curve of the game: where, value, and the slopes into and out of it. */
type Curve = number[][];
/** How a kind of pickup flies to whoever draws it in: its speed toward them, and one up and to the side that dies down. */
export interface Pull { toward: Curve; aside: Curve; up: number; side: number }

function valueAt(curve: Curve, x: number) {
  if (x <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    const [x0, y0, , out] = curve[i - 1], [x1, y1, into] = curve[i];
    if (x > x1) continue;
    const w = x1 - x0, t = (x - x0) / w, rest = 1 - t;
    return y0 * (1 + 2 * t) * rest * rest + out * w * t * rest * rest + y1 * t * t * (3 - 2 * t) - into * w * t * t * rest;
  }
  return curve.at(-1)![1];
}

/**
 * The flight of a pickup from `at` to a hero, one row for each tick of `start` to `end` in the form of an effect track.
 * Demos only tell whom it goes to and when it got there.
 */
export function pullWay({ toward, aside, up, side }: Pull, at: number[], hero: (tick: number) => number[], start: number, end: number, tickRate: number) {
  const way: number[][] = [];
  let [x, y, z] = at, acrossX = 0, acrossY = 0;
  for (let tick = start; tick <= end; tick++) {
    way.push([tick, x, y, z, 0, 0]);
    const to = hero(tick), dx = to[0] - x, dy = to[1] - y, dz = to[2] - z, far = Math.hypot(dx, dy, dz) || 1;
    if (tick === start) {
      const flat = Math.hypot(dx, dy) || 1;
      acrossX = -dy / flat;
      acrossY = dx / flat;
    }
    const seconds = (tick - start) / tickRate, step = Math.min(1, valueAt(toward, seconds) / tickRate / far), drift = valueAt(aside, seconds) / tickRate;
    x += dx * step + acrossX * side * drift;
    y += dy * step + acrossY * side * drift;
    z += dz * step + up * drift;
  }
  return way;
}
