import type { CCitadelUserMsg_CameraController } from '@deademx/deadlock/proto';

import { lastAtOrBefore } from './timeline.ts';
import type { CameraTrack, HeroTrack, Zoom } from './types.ts';

// Fitted to static landmarks in the 149213230 spectator view. FOV is horizontal at 4:3.
const defaults = { back: 140, right: 38, up: 8, fov: 100 };
export const verticalFov = (horizontal = defaults.fov) => 360 / Math.PI * Math.atan(Math.tan(horizontal * Math.PI / 360) * 3 / 4);

function valueAt(op: Zoom, tick: number, rate: number) {
  const elapsed = (tick - op.tick) / rate;
  if (op.hold && elapsed > op.duration) return op.to * Math.max(0, 1 - (elapsed - op.duration) / 0.12);
  let t = op.duration > 0 ? Math.min(1, elapsed / op.duration) : 1;
  if (op.spring > 0) {
    t = -Math.expm1(-op.spring * elapsed);
    if (op.duration > 0) t = Math.min(1, t / -Math.expm1(-op.spring * op.duration));
  } else if (op.bias > 0 && op.bias < 1) t = t ** (Math.log(op.bias) / Math.log(0.5));
  return op.from + (op.to - op.from) * t;
}

export function zoomAt(zoom: Zoom[] | undefined, tick: number, rate: number) {
  const op = zoom && lastAtOrBefore(zoom, tick);
  return op ? valueAt(op, tick, rate) : 0;
}

export function clearCamera(track: CameraTrack, tick: number, rate: number, context?: number) {
  for (const layers of Object.values(track)) {
    for (const queue of layers) {
      const last = queue.at(-1);
      if (!last || (context !== undefined && last.context !== context)) continue;
      if (!last.to && last.tick <= tick) continue;
      const from = zoomAt(queue, tick, rate);
      while (queue.length && queue.at(-1)!.tick >= tick) queue.pop();
      queue.push({ tick, context: last.context, from, to: 0, duration: 0.12, spring: 0, bias: 0.5 });
    }
  }
}

export function recordCamera(track: CameraTrack, op: CCitadelUserMsg_CameraController, tick: number, rate: number) {
  const context = op.contextSymbolId;
  if (op.action === 1) return clearCamera(track, tick, rate);
  if (op.action === 2) return clearCamera(track, tick, rate, context);

  const key = op.param === 2 ? 'back' : op.param === 3 ? 'fov' : op.param === 5 ? 'up' : op.param === 6 ? 'right' : null;
  if (!key || op.action !== 0 || !(op.spring || op.approach || op.lerp || op.maintain)) return;
  const hold = op.maintain?.duration ?? 0;
  if (op.maintain && hold <= 0) return;
  const raw = op.spring?.targetFloat ?? op.approach?.approachFloat ?? op.lerp?.endFloat ?? 0;
  // Zero on a return operation releases the parameter to its normal value.
  const delta = op.relativeValues || !raw ? raw : raw - defaults[key];
  if (!Number.isFinite(delta) || Math.abs(delta) > 1000) return;
  if ((key === 'fov' && (delta < -75 || delta > 60)) || (key === 'back' && defaults.back + delta <= 0)) return;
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
  const to = hold ? from : delta;
  const speed = op.approach?.speed ?? 0;
  const duration = hold || (op.lerp?.duration ?? op.spring?.maxDuration ?? (speed > 0 ? Math.abs(to - from) / speed : 0.12));
  if (!Number.isFinite(at) || !Number.isFinite(duration)) return;
  if (queue.at(-1)?.tick === at) queue.pop();
  queue.push({ tick: at, issued: tick, context, from, to, hold: hold > 0, duration: Math.max(0, duration),
    spring: op.spring?.springStrength ?? 0, bias: op.lerp?.bias ?? 0.5 });
}

export function cameraAt(hero: HeroTrack, tick: number, rate: number) {
  function read(key: keyof CameraTrack) {
    const layers = hero.camera?.[key];
    const base = defaults[key];
    if (!layers) return base + (key === 'fov' ? zoomAt(hero.zoom, tick, rate) : 0);
    const low = zoomAt(layers[0], tick, rate);
    const high = lastAtOrBefore(layers[1], tick);
    if (!high) return base + low;
    const value = valueAt(high, tick, rate);
    const peak = high.to || high.from;
    const weight = high.to && high.from ? 1 : peak ? value / peak : 0;
    return base + value + low * (1 - weight);
  }
  return { back: read('back'), right: read('right'), up: read('up'), fov: read('fov') };
}
