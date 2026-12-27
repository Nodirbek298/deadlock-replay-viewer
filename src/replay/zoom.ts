import type { CCitadelUserMsg_CameraController } from '@deademx/deadlock/proto';

import { sampleHero, TELEPORT_SPEED } from './sample.ts';
import type { HeroState } from './sample.ts';
import { firstAtOrAfter, lastAtOrBefore } from './timeline.ts';
import type { CameraTrack, HeroTrack, Replay, Zoom } from './types.ts';

// Horizontal at 4:3, as the game counts it.
const FOV = 90;
// The recordings the view is matched to were made with r_aspectratio 2.2, which opens a 16:9 picture up by this much.
const WIDER = 2.2 / (16 / 9);
export const verticalFov = (horizontal = FOV) => 360 / Math.PI * Math.atan(Math.tan(horizontal * Math.PI / 360) * 3 / 4 * WIDER);

// Every hero's distance, near enough to time a move to an absolute one.
const BACK = 105;

function valueAt(op: Zoom, tick: number, rate: number, base = 0) {
  const start = op.from - base * (op.fromBase ?? 0);
  const end = op.to - base * (op.toBase ?? 0);
  const elapsed = (tick - op.tick) / rate;
  if (op.hold && elapsed > op.duration) return end * Math.max(0, 1 - (elapsed - op.duration) / 0.12);
  let t = op.duration > 0 ? Math.min(1, elapsed / op.duration) : 1;
  if (op.spring > 0) {
    t = -Math.expm1(-op.spring * elapsed);
    if (op.duration > 0) t = Math.min(1, t / -Math.expm1(-op.spring * op.duration));
  } else if (op.bias > 0 && op.bias < 1) t = t ** (Math.log(op.bias) / Math.log(0.5));
  return start + (end - start) * t;
}

/** What the operations add to a value that is `base` without them. */
export function zoomAt(zoom: Zoom[] | undefined, tick: number, rate: number, base = 0) {
  const op = zoom && lastAtOrBefore(zoom, tick);
  return op ? valueAt(op, tick, rate, base) : 0;
}

/** Where a value is `seconds` into the game's eased move to `target`: fast at first, then slowing by `rate` to rest there. */
export function approach(from: number, target: number, rate: number, seconds: number) {
  const share = Math.max(0, 1 - seconds / Math.sqrt(Math.abs(target - from) / rate || 1)) ** 2;
  return target + (from - target) * share;
}

// 1 / (0.25 * m_flIronSightsTime), which is 0.1 for every weapon.
const SIGHTS_RATE = 40;

/** How far the weapon's sights are up, from 0 to 1. */
export function aimAt({ aiming }: HeroTrack, tick: number, rate: number) {
  const next = aiming ? firstAtOrAfter(aiming, tick, false) : 0;
  if (!next) return 0;
  const { tick: changed, active } = aiming![next - 1];
  const moved = approach(0, 1, SIGHTS_RATE, (tick - changed) / rate);
  if (active) return moved;
  return next > 1 ? approach(0, 1, SIGHTS_RATE, (tick - aiming![next - 2].tick) / rate) - moved : 0;
}

export function clearCamera(track: CameraTrack, tick: number, rate: number, context?: number) {
  const lag = track.lag?.at(-1);
  if (lag && (context === undefined || lag.context === context)) lag.until = Math.min(tick, lag.until);
  for (const layers of [track.back, track.fov, track.right, track.up]) {
    if (!layers) continue;
    for (const queue of layers) {
      const last = queue.at(-1);
      if (!last || (context !== undefined && last.context !== context)) continue;
      if (!last.to && last.tick <= tick) continue;
      const from = zoomAt(queue, tick, rate);
      const fromBase = from - zoomAt(queue, tick, rate, 1);
      while (queue.length && queue.at(-1)!.tick >= tick) queue.pop();
      queue.push({ tick, context: last.context, from, fromBase, to: 0, duration: 0.12, spring: 0, bias: 0.5 });
    }
  }
}

export function recordCamera(track: CameraTrack, op: CCitadelUserMsg_CameraController, tick: number, rate: number) {
  const context = op.contextSymbolId;
  if (op.action === 1) return clearCamera(track, tick, rate);
  if (op.action === 2) return clearCamera(track, tick, rate, context);

  if (op.action === 0 && op.param === 4 && op.operation === 6 && op.lag) {
    const { lagTime, maxSpeed, springStrength } = op.lag;
    if (op.delay || op.relativeValues || !(lagTime > 0 && lagTime <= 1 && maxSpeed > 0 && springStrength > 0)) return;
    if (!Number.isFinite(maxSpeed + springStrength)) return;
    const queue = track.lag ??= [];
    if (queue.at(-1)?.tick === tick) queue.pop();
    queue.push({ tick, context, until: tick + lagTime * rate, speed: maxSpeed, spring: springStrength });
    return;
  }

  const key = op.param === 2 ? 'back' : op.param === 3 ? 'fov' : op.param === 5 ? 'up' : op.param === 6 ? 'right' : null;
  if (!key || op.action !== 0 || !(op.spring || op.approach || op.lerp || op.maintain)) return;
  const hold = op.maintain?.duration ?? 0;
  if (op.maintain && hold <= 0) return;
  const raw = op.spring?.targetFloat ?? op.approach?.approachFloat ?? op.lerp?.endFloat ?? 0;
  // Zero on a return operation releases the parameter to its normal value.
  const absolute = !op.relativeValues && !!raw;
  // The game adds sideways values, which point left, whether or not they are called relative.
  const target = key === 'right' ? -raw : key === 'fov' && absolute ? raw - FOV : raw;
  if (!Number.isFinite(target) || Math.abs(target) > 1000) return;
  if ((key === 'fov' && (target < -75 || target > 60)) || (key === 'back' && (absolute ? raw : BACK + raw) <= 0)) return;
  const layers = track[key] ??= [[], []];
  const queue = layers[op.priority === 2 ? 1 : 0];
  const last = queue.at(-1);
  // Same-tick commands form a sequence, e.g. push in, hold, then spring back.
  const chained = last?.issued === tick && last.context === context;
  const start = chained ? last.tick + last.duration * rate : tick;
  if (!chained) {
    while (queue.length && queue.at(-1)!.tick > tick) queue.pop();
  }
  const at = start + Math.max(0, op.delay || 0) * rate;
  const from = zoomAt(queue, at, rate);
  const fromBase = from - zoomAt(queue, at, rate, 1);
  const to = hold ? from : target;
  const toBase = hold ? fromBase : key === 'back' && absolute ? 1 : 0;
  const speed = op.approach?.speed ?? 0;
  const duration = hold || (op.lerp?.duration ?? op.spring?.maxDuration
    ?? (speed > 0 ? Math.abs(to - from - BACK * (toBase - fromBase)) / speed : 0.12));
  if (!Number.isFinite(at) || !Number.isFinite(duration)) return;
  if (queue.at(-1)?.tick === at) queue.pop();
  queue.push({ tick: at, issued: tick, context, from, fromBase, to, toBase, hold: hold > 0, duration: Math.max(0, duration),
    spring: op.spring?.springStrength ?? 0, bias: op.lerp?.bias ?? 0.5 });
}

/** Replay the short target lag from pawn samples, independent of render order. */
export function applyCameraLag(replay: Replay, hero: HeroTrack, tick: number, offset: { x: number; y: number; z: number }, framing = 1) {
  const ops = hero.camera?.lag;
  const op = ops && lastAtOrBefore(ops, tick);
  if (!op || op.until <= op.tick || tick <= op.tick) return;
  const { tickRate, ticksPerSample } = replay;
  const decay = Math.max(0, tick - op.until) * op.spring / tickRate;
  if (decay >= 5 || tick - op.until > tickRate) return;
  const until = Math.min(tick, op.until);
  const start = sampleHero(replay, hero, op.tick, {} as HeroState);
  const end = sampleHero(replay, hero, until, {} as HeroState);
  const x = start.x - end.x, y = start.y - end.y, z = start.z - end.z;
  const length = Math.hypot(x, y, z);
  const elapsed = (until - op.tick) / tickRate;
  if (!start.health || !end.health || !(length > op.speed * elapsed)) return;
  const maxStep = TELEPORT_SPEED * ticksPerSample / tickRate;
  const { pos } = hero;
  for (let i = Math.floor(op.tick / ticksPerSample) + 1; i <= Math.floor(tick / ticksPerSample); i++) {
    const p = i * 3;
    if (!hero.health[i] || Math.hypot(pos[p] - pos[p - 3], pos[p + 1] - pos[p - 2], pos[p + 2] - pos[p - 1]) > maxStep) return;
  }
  // Limit framing drift to a fraction of the boom, including during a zoom.
  const limit = Math.min(30 * framing, 0.25 * Math.hypot(offset.x, offset.y, offset.z));
  const scale = Math.min(limit, length - op.speed * elapsed) * Math.exp(-decay) / length;
  offset.x += x * scale;
  offset.y += y * scale;
  offset.z += z * scale;
}

/** The view with the recorded camera operations applied: `back` and `right` are the hero's own distances. */
export function cameraAt(hero: HeroTrack, tick: number, rate: number, back: number, right: number) {
  function read(key: 'back' | 'right' | 'up' | 'fov', base: number) {
    const layers = hero.camera?.[key];
    if (!layers) return base + (key === 'fov' ? zoomAt(hero.zoom, tick, rate) : 0);
    const low = zoomAt(layers[0], tick, rate, base);
    const high = lastAtOrBefore(layers[1], tick);
    if (!high) return base + low;
    const value = valueAt(high, tick, rate, base);
    const [from, to] = [high.from - base * (high.fromBase ?? 0), high.to - base * (high.toBase ?? 0)];
    const weight = to && from ? 1 : to || from ? value / (to || from) : 0;
    return base + value + low * (1 - weight);
  }
  return { back: read('back', back), right: read('right', right), up: read('up', 0), fov: read('fov', FOV) };
}
