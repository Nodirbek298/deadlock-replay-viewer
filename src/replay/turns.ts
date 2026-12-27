const RETURN_SAMPLES = 12;
const TURN = 10;

const turned = (a: number, b: number) => Math.abs(((b - a + 540) % 360) - 180) > TURN;

/**
 * Hands the turns that arrive late back to the first sample of a new place. Demos record where a hero looks there a
 * sample after a teleport, and up to some ten after a respawn, often in two goes. The first `width` of every `stride` values are angles.
 */
export function alignTurns(angles: number[], stride: number, width: number, yaw: number, pos: number[], health: number[], reach: number) {
  for (let i = 1; i < health.length; i++) {
    if (!health[i]) continue;
    const returned = !health[i - 1];
    if (!returned && Math.hypot(pos[i * 3] - pos[i * 3 - 3], pos[i * 3 + 1] - pos[i * 3 - 2], pos[i * 3 + 2] - pos[i * 3 - 1]) <= reach) continue;
    let k = Math.min(health.length - 1, i + (returned ? RETURN_SAMPLES : 1));
    while (k > i && !turned(angles[(k - 1) * stride + yaw], angles[k * stride + yaw])) k--;
    for (let j = i; j < k; j++) for (let c = 0; c < width; c++) angles[j * stride + c] = angles[k * stride + c];
  }
}
