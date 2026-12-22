import * as THREE from 'three';

import { CHANNEL, DASH, DUCKED, MANTLE, ON_GROUND, PARRY, RELOAD, SLIDE, SPRINT, WINDUP, ZIPLINE } from '../replay/types.ts';
import type { HeroPose } from '../replay/timeline.ts';
import type { HeroTrack } from '../replay/types.ts';
import { add } from './clips.ts';

// Units per second, from the spread of hero speeds in a match.
const IDLE_BELOW = 60;
const FADE = 0.15;
const DIRECTIONS = ['n', 'nw', 'w', 'sw', 's', 'se', 'e', 'ne'];
// Planted feet in these bundled rigs move opposite the named rear diagonals.
const REVERSED_DIAGONALS = new Set([12, 18, 20, 25, 35, 58, 65]);

// Match repeated native phases gradually. A missing frame or a loop boundary must never reverse a stride.
export function strideOffsets(hero: HeroTrack, duration: number, sampleSeconds: number) {
  const { motion, health, stridePhase } = hero;
  if (!stridePhase) return;
  const offsets = new Float32Array(stridePhase.length);
  const maxStep = 4 * sampleSeconds;
  // Over 99.9% of paired samples in the two reference demos play below 1.75x.
  const maxStride = Math.min(maxStep, 1.75 * sampleSeconds / duration);
  for (let i = 1; i < offsets.length; i++) {
    if (!health[i] || !health[i - 1]) continue;
    const phase = stridePhase[i];
    const previous = stridePhase[i - 1];
    const step = ((phase - previous) & 65535) / 65536;
    const predicted = (motion[i * 4 + 3] - motion[i * 4 - 1]) / duration;
    let advance = predicted;
    if (phase && previous && step && step <= maxStep) {
      const error = phase / 65536 - (motion[i * 4 + 3] / duration + offsets[i - 1]);
      const adjustment = error - Math.round(error);
      advance = THREE.MathUtils.clamp(predicted + adjustment, 0.75 * step, 1.25 * step);
      advance = THREE.MathUtils.clamp(advance, predicted - 0.75 * sampleSeconds, predicted + 0.75 * sampleSeconds);
    }
    offsets[i] = offsets[i - 1] + Math.min(maxStride, advance) - predicted;
  }
  return offsets;
}

export function createLocomotion(hero: HeroTrack, sampleSeconds: number, actions: Map<string, THREE.AnimationAction>) {
  const idle = actions.get('idle');
  const runs = DIRECTIONS.map((dir) => actions.get(`run_${dir}`) ?? idle);
  if (REVERSED_DIAGONALS.has(hero.heroId) && actions.has('run_sw') && actions.has('run_se')) {
    [runs[3], runs[5]] = [runs[5], runs[3]];
  }
  const strideLength = actions.get('run_n')?.getClip().duration || 0.6;
  const { motion, health } = hero;
  const offsets = strideOffsets(hero, strideLength, sampleSeconds);
  const sprint = actions.get('sprint');
  const air = actions.get('air');
  let moves = hero.moves;
  const started = new Uint32Array(moves.length);
  const slide = actions.get('slide');
  const zipline = actions.get('zipline');
  const mode = (flags: number) => {
    if (zipline && (flags & ZIPLINE)) return ZIPLINE;
    if (flags & MANTLE) return 0;
    if (slide && (flags & SLIDE)) return SLIDE;
    return flags & ON_GROUND;
  };
  const span = FADE / sampleSeconds;
  if (zipline && hero.ziplineApproaches?.length) {
    moves = moves.slice();
    for (const { start, end } of hero.ziplineApproaches) {
      for (let i = Math.max(start, end - Math.ceil(span)); i < end; i++) moves[i] |= ZIPLINE;
    }
  }
  const rolls = new Map<number, { start: number; end: number; sliding: boolean }>();
  // Shiv folds into the same kneeling stance when a ground roll is canceled into a slide.
  if (hero.heroId === 19 && slide) {
    for (let i = 0; i < moves.length; i++) {
      if (!health[i] || !(moves[i] & DASH) || (moves[i - 1] & DASH) || mode(moves[i]) !== ON_GROUND) continue;
      let end = i + 1;
      while (health[end] && (moves[end] & DASH) && mode(moves[end]) === ON_GROUND) end++;
      if ((end - i) * sampleSeconds < 0.25) continue;
      const roll = { start: i - 0.5, end, sliding: mode(moves[end]) === SLIDE };
      for (let j = i - 1; j < end; j++) rolls.set(j, roll);
    }
  }
  const jumps = new Map<number, { start: number; end: number }>();
  for (const start of hero.airJumps ?? []) {
    let end = start;
    while ((end - start) * sampleSeconds < 0.48 && health[end] &&
      !(moves[end] & (ON_GROUND | ZIPLINE | SLIDE | MANTLE | DASH))) end++;
    const jump = { start, end };
    for (let i = start; i < end; i++) jumps.set(i, jump);
  }
  const previous = new Map<number, number>();
  for (let i = 0; i < moves.length; i++) {
    if (!health[i]) {
      previous.clear();
      continue;
    }
    // A clip has one clock, even when a second use overlaps its fade-out.
    const current = mode(moves[i]);
    if (current === ON_GROUND) continue;
    const last = previous.get(current);
    started[i] = last !== undefined && i - last - 1 < span ? started[last] : i;
    previous.set(current, i);
  }

  return ({ sample, seconds, melee, sinceDeath }: HeroPose, fall: number) => {
    const a = Math.floor(sample);
    const b = health[a + 1] ? a + 1 : a;
    const stride = THREE.MathUtils.lerp(motion[a * 4 + 3], motion[b * 4 + 3], sample - a);
    const offset = offsets ? THREE.MathUtils.lerp(offsets[a], offsets[b], sample - a) : 0;
    const phase = (stride / strideLength + offset) % 1;
    const roll = Number.isFinite(sinceDeath) ? undefined : rolls.get(a);
    const rollPhase = roll ? Math.max(0, (sample - roll.start) / (roll.end - roll.start)) : 0;
    const entry = THREE.MathUtils.smoothstep(rollPhase, 0, 0.28);
    const tuck = entry * (1 - THREE.MathUtils.smoothstep(rollPhase, 0.6, 1));
    const fold = roll?.sliding ? entry : tuck;
    if (fold) add(slide, fold, 0);
    let lean = 0;
    let jump = 0;
    const flight = jumps.get(a);
    if (flight && !Number.isFinite(sinceDeath)) {
      const age = (sample - flight.start) * sampleSeconds;
      const smooth = THREE.MathUtils.smoothstep;
      const kick = smooth(age, 0, 0.075) * (1 - smooth(age, 0.075, 0.21));
      const lift = smooth(age, 0.08, 0.22) * (1 - smooth(age, 0.22, 0.48));
      jump = (lift - kick) * smooth((flight.end - sample) * sampleSeconds, 0, 0.09);
      lean += 10 * jump;
    }
    let twist = 0;
    let guard = 0;
    let windup = 0;
    let channel = 0;
    let reload = 0;
    let j = a;
    for (let i = a; i > sample - span - 1; i--) {
      if (i === j - 1 && health[i]) j = i;
      const share = (Math.min(sample, i + 1) - Math.max(sample - span, i)) / span;
      if (share <= 0) continue;
      const forward = motion[j * 4 + 1];
      const left = motion[j * 4 + 2];
      const speed = Math.hypot(forward, left);
      const weight = share * (1 - fall) * (1 - fold);
      const flags = moves[j];
      const previousRoll = (flags & DASH) ? rolls.get(j) : undefined;
      if (previousRoll?.sliding && sample >= previousRoll.end) {
        add(slide, weight, (sample - previousRoll.end) * sampleSeconds);
        continue;
      }
      const elapsed = (sample - started[j]) * sampleSeconds;
      const current = mode(flags);
      if (current === ZIPLINE) {
        add(zipline, weight, elapsed);
        continue;
      }
      if (flags & WINDUP) windup += weight;
      if (flags & CHANNEL) channel += weight;
      if (flags & RELOAD) reload += weight;
      if (flags & PARRY) {
        guard += weight;
        lean -= 8 * weight;
      }
      if (flags & DASH) {
        lean += weight * 25 * forward / Math.max(1, speed);
        twist += weight * 18 * left / Math.max(1, speed);
      }
      if (current === SLIDE) {
        add(slide, weight, elapsed);
      } else if (current !== ON_GROUND) {
        add(air ?? idle, weight, air ? elapsed : seconds);
        if (flags & MANTLE) lean += 24 * weight;
        else if (!air) lean += 9 * weight;
      } else if (speed < IDLE_BELOW) {
        add(idle, weight, seconds);
        if (flags & DUCKED) lean += 18 * weight;
      } else {
        const running = weight * THREE.MathUtils.smoothstep(speed, IDLE_BELOW, 170);
        add(idle, weight - running, seconds);
        if (flags & DUCKED) lean += 18 * (weight - running);
        const fast = (flags & SPRINT) && !(flags & DASH) ? THREE.MathUtils.smoothstep(forward / speed, 0.65, 0.9) : 0;
        if (!sprint) lean += 12 * fast * running;
        add(sprint, running * fast, phase * (sprint?.getClip().duration ?? 0));
        const sector = Math.atan2(left, forward) * 4 / Math.PI + 8;
        const lo = Math.floor(sector);
        for (const k of [lo, lo + 1]) {
          const run = runs[k % 8];
          add(run, running * (sprint ? 1 - fast : 1) * (1 - Math.abs(sector - k)), run === idle ? seconds : phase * (run?.getClip().duration ?? 0));
        }
      }
    }

    let punch = 0;
    let extension = 0;
    if (melee && !(moves[a] & ZIPLINE)) {
      const { start, lunge, strike, end, light } = melee;
      const smooth = THREE.MathUtils.smoothstep;
      const peak = Math.max(strike + 0.035, start + 0.085);
      const enter = Math.min(light ? 0.065 : 0.22, peak - start);
      punch = smooth(seconds - start, 0, enter) * smooth(end - seconds, 0, light ? 0.31 : 0.22) * (1 - guard);
      extension = smooth(seconds - peak, light ? -0.12 : -0.2, 0);
      const drive = smooth(seconds - lunge, 0, 0.12);
      twist += punch * (light ? 12 - 22 * extension : 27 - 45 * extension);
      lean += punch * (light ? 7 * extension : -7 + 12 * drive + 12 * extension);
    }
    const riding = Number.isFinite(sinceDeath) ? 0 : THREE.MathUtils.clamp(zipline?.weight ?? 0, 0, 1);
    return { rollPhase, tuck, jump, lean, twist, guard, windup, channel, reload, punch, extension, riding };
  };
}
