import type { HeroTrack, Objective, Replay } from './types.ts';

export interface HeroState {
  x: number;
  y: number;
  z: number;
  pitch: number;
  yaw: number;
  health: number;
  maxHealth: number;
  souls: number;
}

// Faster than any hero moves; a bigger jump between samples is a teleport or respawn.
const TELEPORT_SPEED = 8000;

/** Hero state at a fractional tick, interpolated between the two surrounding samples. */
export function sampleHero(replay: Replay, hero: HeroTrack, tick: number, out: HeroState): HeroState {
  const last = replay.sampleCount - 1;
  const s = Math.min(Math.max(tick / replay.ticksPerSample, 0), last);
  const a = Math.floor(s);
  const b = Math.min(a + 1, last);
  const { pos, ang, health } = hero;

  const dx = pos[b * 3] - pos[a * 3];
  const dy = pos[b * 3 + 1] - pos[a * 3 + 1];
  const dz = pos[b * 3 + 2] - pos[a * 3 + 2];
  const maxStep = (TELEPORT_SPEED * replay.ticksPerSample) / replay.tickRate;
  const jumped = !health[a] || !health[b] || Math.hypot(dx, dy, dz) > maxStep;
  const t = jumped ? 0 : s - a;

  out.x = pos[a * 3] + dx * t;
  out.y = pos[a * 3 + 1] + dy * t;
  out.z = pos[a * 3 + 2] + dz * t;
  out.pitch = ang[a * 2] + (ang[b * 2] - ang[a * 2]) * t;
  const yawDelta = ((ang[b * 2 + 1] - ang[a * 2 + 1] + 540) % 360) - 180;
  out.yaw = ang[a * 2 + 1] + yawDelta * t;
  out.health = health[a];
  out.maxHealth = hero.maxHealth[a];
  out.souls = hero.souls[a];
  return out;
}

export function formatClock(seconds: number): string {
  const whole = Math.floor(Math.abs(seconds));
  return `${seconds < 0 ? '-' : ''}${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export const isStanding = (objective: Objective, tick: number) =>
  tick >= objective.spawnTick && (objective.destroyedTick === null || tick < objective.destroyedTick);
