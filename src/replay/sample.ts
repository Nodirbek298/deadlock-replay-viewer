import type { HeroTrack, Objective, Projectile, Replay, Unit } from './types.ts';

export interface HeroState {
  x: number;
  y: number;
  z: number;
  pitch: number;
  yaw: number;
  bodyYaw: number;
  cameraPitch: number;
  cameraYaw: number;
  viewHeight: number;
  health: number;
  maxHealth: number;
  souls: number;
}

// A much larger step than normal movement or projectile flight indicates a teleport.
export const TELEPORT_SPEED = 8000;

function angle(a: number, b: number, t: number) {
  return a + (((b - a + 540) % 360) - 180) * t;
}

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
  const pitch = angle(ang[a * 2], ang[b * 2], t);
  out.pitch = ((pitch + 540) % 360) - 180;
  out.bodyYaw = angle(hero.motion[a * 4], hero.motion[b * 4], t);
  out.yaw = angle(ang[a * 2 + 1], ang[b * 2 + 1], t);
  const view = hero.view;
  const vertical = view ? angle(view[a * 3], view[b * 3], t) : pitch;
  out.cameraPitch = ((vertical + 540) % 360) - 180;
  out.cameraYaw = view ? angle(view[a * 3 + 1], view[b * 3 + 1], t) : out.yaw;
  out.viewHeight = view ? view[a * 3 + 2] + (view[b * 3 + 2] - view[a * 3 + 2]) * t : 64;
  out.health = health[a];
  out.maxHealth = hero.maxHealth[a];
  out.souls = hero.souls[a];
  return out;
}

export interface UnitState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** Units per second. */
  speed: number;
  /** Progress through the fall and fade, zero while alive. */
  death: number;
}

/** A confirmed death holds the last living position through the fall. */
export function sampleUnit(replay: Replay, unit: Unit, tick: number, out: UnitState): UnitState | null {
  const step = replay.ticksPerSample * replay.unitStride;
  const last = unit.pos.length / 4 - 1;
  const sample = tick / step - unit.start;
  if (sample < 0) return null;
  if (unit.dormantTick !== undefined ? tick >= unit.dormantTick : sample > last && unit.deathTick === undefined) return null;
  const death = unit.deathTick === undefined ? 0 : Math.max(0, (tick - unit.deathTick) / (0.75 * replay.tickRate));
  if (death >= 1) return null;
  out.death = death;
  const s = Math.min(sample, last);
  const a = Math.floor(s);
  const b = Math.min(a + 1, last);
  const t = s - a;
  const { pos } = unit;
  const dx = pos[b * 4] - pos[a * 4];
  const dy = pos[b * 4 + 1] - pos[a * 4 + 1];
  out.x = pos[a * 4] + dx * t;
  out.y = pos[a * 4 + 1] + dy * t;
  out.z = pos[a * 4 + 2] + (pos[b * 4 + 2] - pos[a * 4 + 2]) * t;
  const yawDelta = ((pos[b * 4 + 3] - pos[a * 4 + 3] + 540) % 360) - 180;
  out.yaw = pos[a * 4 + 3] + yawDelta * t;
  // Quantized positions can repeat for one tick in the middle of a run.
  if (a !== b && step * 32 < replay.tickRate) {
    const start = Math.max(0, a - 1), end = Math.min(last, b + 1);
    out.speed = Math.hypot(pos[end * 4] - pos[start * 4], pos[end * 4 + 1] - pos[start * 4 + 1])
      * replay.tickRate / ((end - start) * step);
  } else out.speed = Math.hypot(dx, dy) * replay.tickRate / step;
  return out;
}

function projectileJump(replay: Replay, pos: Float32Array, sample: number) {
  const i = sample * 3;
  return Math.hypot(pos[i] - pos[i - 3], pos[i + 1] - pos[i - 2], pos[i + 2] - pos[i - 1])
    > TELEPORT_SPEED * replay.ticksPerSample / replay.tickRate;
}

export function projectileTrailStart(replay: Replay, projectile: Projectile, tick: number, trailTicks: number) {
  const step = replay.ticksPerSample;
  const first = Math.max(projectile.start * step, tick - trailTicks);
  for (let i = Math.floor(tick / step); i * step > first; i--) {
    if (projectileJump(replay, projectile.pos, i - projectile.start)) return i * step;
  }
  return first;
}

/** A projectile's position at a fractional tick, or null outside its flight. */
export function sampleProjectile(replay: Replay, projectile: Pick<Projectile, 'start' | 'pos'>, tick: number, out: number[]): number[] | null {
  const s = tick / replay.ticksPerSample - projectile.start;
  const last = projectile.pos.length / 3 - 1;
  if (s < 0 || s > last) return null;
  const a = Math.floor(s);
  const b = Math.min(a + 1, last);
  const t = b !== a && projectileJump(replay, projectile.pos, b) ? 0 : s - a;
  for (let k = 0; k < 3; k++) out[k] = projectile.pos[a * 3 + k] + (projectile.pos[b * 3 + k] - projectile.pos[a * 3 + k]) * t;
  return out;
}

export function formatClock(seconds: number): string {
  const whole = Math.floor(Math.abs(seconds));
  return `${seconds < 0 ? '-' : ''}${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export const isStanding = (objective: Objective, tick: number) =>
  tick >= objective.spawnTick && tick < (objective.destroyedTick ?? Infinity) && tick < (objective.target?.until ?? Infinity);
