import { FIGURE_PACE } from './layers.ts';
import type { Figure, HeroTrack, Objective, Projectile, Replay, Unit } from './types.ts';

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
  const jumped = !health[a] !== !health[b] || Math.hypot(dx, dy, dz) > maxStep;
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
  /** In place of the yaw of what tumbles. */
  turn?: number[];
}

/** Where a unit is, or null while it is not there. */
export function sampleUnit(replay: Replay, unit: Unit, tick: number, out: UnitState): UnitState | null {
  const step = replay.ticksPerSample * replay.unitStride;
  const last = unit.pos.length / 4 - 1;
  const sample = tick / step - unit.start;
  if (sample < 0) return null;
  const end = unit.deathTick ?? unit.dormantTick;
  if (end !== undefined ? tick >= end : sample > last) return null;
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
  return out;
}

/** Where a figure stands by its own record. */
export function placeFigure({ tumbles, path = new Float32Array(5) }: Figure, tick: number, out: UnitState) {
  const width = tumbles ? 8 : 5;
  let low = 0, high = path.length / width;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (path[middle * width] <= tick) low = middle + 1;
    else high = middle;
  }
  const a = Math.max(0, low - 1) * width, b = Math.min(a + width, path.length - width);
  const span = path[b] - path[a];
  const jumps = span <= FIGURE_PACE && Math.hypot(path[b + 1] - path[a + 1], path[b + 2] - path[a + 2], path[b + 3] - path[a + 3]) > 200;
  const t = span && !jumps ? Math.max(0, tick - path[a]) / span : 0;
  out.x = path[a + 1] + (path[b + 1] - path[a + 1]) * t;
  out.y = path[a + 2] + (path[b + 2] - path[a + 2]) * t;
  out.z = path[a + 3] + (path[b + 3] - path[a + 3]) * t;
  if (!tumbles) out.yaw = path[a + 4] + (path[b + 4] - path[a + 4]) * t;
  else for (let i = 0; i < 4; i++) (out.turn ??= [0, 0, 0, 1])[i] = path[a + 4 + i] + (path[b + 4 + i] - path[a + 4 + i]) * t;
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
