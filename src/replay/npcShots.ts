import type { Shot } from './types.ts';

export function recordNpcImpact(shots: Shot[], handle: number, tick: number, tickRate: number,
  point: { x: number; y: number; z: number }, victim: number[]) {
  const { x, y, z } = point;
  if (![x, y, z, victim[0], victim[1], victim[2], tick, tickRate].every(Number.isFinite) || tickRate <= 0) return;
  if (Math.hypot(x - victim[0], y - victim[1], z - victim[2] - 64) > 160) return;
  let candidate: Shot | undefined;
  for (let i = shots.length - 1; i >= 0; i--) {
    const shot = shots[i];
    const delay = (tick - shot.tick) / tickRate;
    if (delay > 0.5) break;
    if (delay < 0 || shot.hero !== -1 || (shot.trooper ?? shot.npcHandle) !== handle || !shot.maxRange) continue;
    const dx = x - shot.x, dy = y - shot.y, dz = z - shot.z;
    const range = Math.hypot(dx, dy, dz);
    if (!range || range > shot.maxRange || range < 1000 * delay) continue;
    const pitch = shot.pitch * Math.PI / 180;
    const yaw = shot.yaw * Math.PI / 180;
    const along = Math.cos(pitch) * (dx * Math.cos(yaw) + dy * Math.sin(yaw)) - dz * Math.sin(pitch);
    if (!Number.isFinite(along) || along < 0.999 * range) continue;
    // NPC damage has no shot ID. A competing ray or a second contact makes the endpoint ambiguous.
    if (candidate || along < 0.99999 * range) return;
    candidate = shot;
  }
  if (candidate) candidate.npcImpact = candidate.npcImpact === undefined ? { tick, x, y, z } : null;
}
