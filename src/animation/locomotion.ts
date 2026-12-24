import * as THREE from 'three';

import { CHANNEL, DASH, DUCKED, MANTLE, MELEE, ON_GROUND, PARRY, RELOAD, SLIDE, SPRINT, WINDUP, ZIPLINE } from '../replay/types.ts';
import type { HeroPose } from '../replay/timeline.ts';
import type { HeroTrack } from '../replay/types.ts';
import { add } from './clips.ts';

// Units per second, from the spread of hero speeds in a match.
const IDLE_BELOW = 60;
const FADE = 0.15;
// The recorded clips are already one server tick in at the first flagged sample.
const LEAD = 1 / 64;
// The game blends out of a one-shot clip this long after its exit marker.
const EXIT_FADE = 0.18;
// Rising faster than this, in units per second, is a jump and not a step off a ledge.
const JUMP_RISE = 80;
// How long the gun stays up after a dash, slide or reload before the relaxed sprint.
const SPRINT_DELAY = 1.8;
/** Marks the spare copy of a one-shot clip. */
export const AGAIN = '_again';
const DIRECTIONS = ['n', 'nw', 'w', 'sw', 's', 'se', 'e', 'ne'];
// The rear diagonals of these heroes are named the wrong way round: their planted feet move against the run.
const REVERSED_DIAGONALS = new Set([20, 58]);
// Mo & Krill, Ivy and Vyper have left and right swapped in the names of their crouched steps.
const MIRRORED_CROUCH = new Set([18, 20, 58]);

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

interface Play {
  action: THREE.AnimationAction;
  /** Sample at which the clip was at zero. */
  start: number;
  /** Sample at which something else took over. */
  end: number;
}

/** The one-shot clip of every sample: dashes, jumps, slides, mantles and the way out of them. */
function oneShots(hero: HeroTrack, moves: Uint16Array, mode: (flags: number) => number, sampleSeconds: number, actions: Map<string, THREE.AnimationAction>) {
  const { health, motion, pos } = hero;
  const plays: (Play | undefined)[] = new Array(moves.length);
  const span = FADE / sampleSeconds;
  const windows = new Float32Array(moves.length).fill(span);
  const airJumps = new Set(hero.airJumps);
  const pick = (...names: string[]) => names.map((name) => actions.get(name)).find((action) => action);
  const rise = (from: number, to: number) => pos ? pos[to * 3 + 2] - pos[from * 3 + 2] : 0;

  function begin(i: number) {
    const flags = moves[i];
    const was = moves[i - 1];
    const now = mode(flags);
    const before = mode(was);
    if (now === ZIPLINE) return;
    if (flags & MANTLE) {
      if (was & MANTLE) return;
      let end = i;
      while (health[end + 1] && (moves[end] & MANTLE)) end++;
      const height = rise(i, end);
      const nearest = [32, 64, 96, 128].sort((a, b) => Math.abs(a - height) - Math.abs(b - height));
      return pick(...nearest.map((step) => `mantle_${step}`));
    }
    if (now === SLIDE) return before === SLIDE ? undefined : pick('slide_start');
    if ((flags & DASH) && !(was & DASH)) {
      if (now === ON_GROUND) return pick('dash');
      // The burst takes a few ticks to turn the old velocity.
      const turned = Math.min(i + Math.round(0.06 / sampleSeconds), moves.length - 1);
      const forward = motion[turned * 4 + 1];
      const left = motion[turned * 4 + 2];
      const side = Math.abs(left) > Math.abs(forward) ? (left > 0 ? 'left' : 'right') : forward < 0 ? 'back' : 'forward';
      return pick(`dash_air_${side}`, 'dash_air_forward');
    }
    if (now === ON_GROUND) return before === SLIDE ? pick('slide_end') : undefined;
    if (airJumps.has(i)) return pick('jump_air');
    if (before === ZIPLINE) return pick('jump_zipline', 'jump');
    const next = health[i + 2] ? i + 2 : i;
    if (before === ON_GROUND && rise(i - 1, next) > JUMP_RISE * (next - i + 1) * sampleSeconds) return pick('jump');
  }

  let play: Play | undefined;
  let latest: THREE.AnimationAction | undefined;
  let end = 0;
  for (let i = 1; i < moves.length; i++) {
    const now = mode(moves[i]);
    let action = health[i] && health[i - 1] ? begin(i) : undefined;
    if (action) {
      if (action === latest) action = actions.get(action.getClip().name + AGAIN) ?? action;
      latest = action;
      play = { action, start: i - LEAD / sampleSeconds, end: i };
      const { name, duration, userData } = action.getClip();
      // Dashes and jumps open with their fastest motion, which a full fade would swallow.
      const fade = Math.max(1, Math.round((/^(dash|jump)/.test(name) && !plays[i - 1] ? 0.03 : 0.09) / sampleSeconds));
      for (let k = Math.max(0, Math.ceil(i - span)); k < i + span && k < moves.length; k++) {
        windows[k] = Math.min(windows[k], Math.max(fade, k < i ? fade + i - k : k - i));
      }
      // Clips with an exit marker give way to the stride. The others lead into a loop of their own.
      end = play.start + Math.min(duration, (userData.exit as number ?? Infinity) + EXIT_FADE) / sampleSeconds;
    }
    const flying = play && /^(jump|dash_air)/.test(play.action.getClip().name);
    const sliding = play && play.action === actions.get('slide_start');
    if (!health[i] || i >= end || now === ZIPLINE || (flying && now === ON_GROUND) || !!sliding !== (now === SLIDE)) play = undefined;
    plays[i] = play;
    if (play) play.end = i + 1;
  }
  return { plays, windows };
}

export function createLocomotion(hero: HeroTrack, sampleSeconds: number, actions: Map<string, THREE.AnimationAction>) {
  const idle = actions.get('idle');
  const crouch = actions.get('crouch');
  const compass = (gait: string) => {
    const clips = DIRECTIONS.map((dir) => actions.get(`${gait}_${dir}`));
    if (gait === 'crouch') return MIRRORED_CROUCH.has(hero.heroId) ? clips.map((_, k) => clips[(8 - k) % 8]) : clips;
    if (REVERSED_DIAGONALS.has(hero.heroId)) [clips[3], clips[5]] = [clips[5], clips[3]];
    return clips;
  };
  const runs = compass('run').map((run) => run ?? idle);
  const sprints = compass('sprint');
  const crouches = compass('crouch');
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
  const shortMounts = new Map<number, { start: number; end: number }>();
  if (zipline && hero.ziplineApproaches?.length) {
    moves = moves.slice();
    for (const approach of hero.ziplineApproaches) {
      const { start, end } = approach;
      for (let i = Math.max(start, end - Math.ceil(span)); i < end; i++) moves[i] |= ZIPLINE;
      if (end - start < span) {
        for (let i = start; i < start + span; i++) shortMounts.set(i, approach);
      }
    }
  }
  const { plays, windows } = oneShots(hero, moves, mode, sampleSeconds, actions);
  const intro = actions.has('slide_start') ? actions.get('slide_start')!.getClip().duration - LEAD : 0;
  const land = actions.get('land');
  const landings = new Int32Array(moves.length).fill(-1);
  const relaxed = new Uint8Array(moves.length);
  let busy = -Infinity;
  let airborne = 0;
  for (let i = 1; i < moves.length; i++) {
    if (moves[i] & (DASH | SLIDE | RELOAD | MELEE)) busy = i;
    relaxed[i] = Number((i - busy) * sampleSeconds > SPRINT_DELAY);
    if (!health[i]) airborne = 0;
    else if (!mode(moves[i]) && !(moves[i] & MANTLE)) {
      airborne++;
      landings[i] = landings[i - 1];
    }
    else {
      const soft = airborne * sampleSeconds < 0.3 || mode(moves[i]) !== ON_GROUND;
      landings[i] = airborne && !soft ? i : landings[i - 1];
      airborne = 0;
    }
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

  return ({ sample, seconds, melee, sinceDeath, sinceShot = Infinity, calm = 1 }: HeroPose, fall: number) => {
    const a = Math.floor(sample);
    const b = health[a + 1] ? a + 1 : a;
    const stride = THREE.MathUtils.lerp(motion[a * 4 + 3], motion[b * 4 + 3], sample - a);
    const offset = offsets ? THREE.MathUtils.lerp(offsets[a], offsets[b], sample - a) : 0;
    const phase = (stride / strideLength + offset) % 1;
    let lean = 0;
    let body = 0;
    let sliding = 0;
    let grounded = 0;
    let twist = 0;
    let guard = 0;
    let windup = 0;
    let channel = 0;
    let reload = 0;
    // A shot after the reload ends takes precedence over its fading pose.
    const shot = Math.round(sample - sinceShot / sampleSeconds);
    const reloadCutoff = shot >= 0 && !(moves[shot] & RELOAD) ? shot : -1;
    // Fit a short reach to the recorded latch, then grow the blend window back to normal.
    const mount = shortMounts.get(a);
    const blend = mount ? Math.min(span, Math.max(sample, mount.end) - mount.start)
      : THREE.MathUtils.lerp(windows[a], windows[b], sample - a);
    let j = a;
    for (let i = a; i > sample - blend - 1; i--) {
      if (i === j - 1 && health[i]) j = i;
      const share = (Math.min(sample, i + 1) - Math.max(sample - blend, i)) / blend;
      if (share <= 0) continue;
      const forward = motion[j * 4 + 1];
      const left = motion[j * 4 + 2];
      const speed = Math.hypot(forward, left);
      const weight = share * (1 - fall);
      const flags = moves[j];
      const elapsed = (sample - started[j]) * sampleSeconds;
      const current = mode(flags);
      if (current === ZIPLINE) {
        add(zipline, weight, elapsed);
        continue;
      }
      if (flags & WINDUP) windup += weight;
      if (flags & CHANNEL) channel += weight;
      if ((flags & RELOAD) && j > reloadCutoff) reload += weight;
      if (flags & PARRY) {
        guard += weight;
        lean -= 8 * weight;
      }
      const play = plays[j];
      if (current === ON_GROUND && !play) grounded += share;
      if (play) {
        const name = play.action.getClip().name;
        if (name === 'slide_start') sliding += weight;
        if (/^(dash|mantle)/.test(name)) body += weight;
        // Two rolls blended while both turn can flip over in a single frame, so the old one holds still.
        const until = plays[a] && plays[a] !== play ? play.end : sample;
        add(play.action, weight, (Math.min(sample, until) - play.start) * sampleSeconds, false);
        continue;
      }
      if (flags & DASH) {
        lean += weight * 25 * forward / Math.max(1, speed);
        twist += weight * 18 * left / Math.max(1, speed);
      }
      if (current === SLIDE) {
        sliding += weight;
        add(slide, weight, Math.max(0, elapsed - intro));
      } else if (current !== ON_GROUND) {
        add(air ?? idle, weight, air ? elapsed : seconds);
        if (flags & MANTLE) lean += 24 * weight;
        else if (!air) lean += 9 * weight;
      } else if (speed < IDLE_BELOW) {
        const low = (flags & DUCKED) ? crouch : undefined;
        add(low ?? idle, weight, seconds);
        if ((flags & DUCKED) && !low) lean += 18 * weight;
      } else {
        const running = weight * THREE.MathUtils.smoothstep(speed, IDLE_BELOW, 170);
        const ducked = !!(flags & DUCKED);
        add((ducked ? crouch : undefined) ?? idle, weight - running, seconds);
        if (ducked && !crouch) lean += 18 * (weight - running);
        const sector = Math.atan2(left, forward) * 4 / Math.PI + 8;
        const lo = Math.floor(sector);
        const relax = !ducked && (flags & SPRINT) && relaxed[j] ? calm * THREE.MathUtils.smoothstep(speed, 210, 270) : 0;
        // Heroes without a relaxed set of their own have one forward sprint at most.
        const fast = !ducked && !sprints[0] && (flags & SPRINT) && !(flags & DASH) ? THREE.MathUtils.smoothstep(forward / speed, 0.65, 0.9) : 0;
        if (!sprint && !sprints[0]) lean += 12 * fast * running;
        add(sprint, running * fast, phase * (sprint?.getClip().duration ?? 0));
        for (const k of [lo, lo + 1]) {
          const share = running * (sprint ? 1 - fast : 1) * (1 - Math.abs(sector - k));
          const run = (ducked ? crouches[k % 8] : undefined) ?? runs[k % 8];
          const easy = sprints[k % 8] ? relax : 0;
          add(sprints[k % 8], share * easy, phase * (sprints[k % 8]?.getClip().duration ?? 0));
          add(run, share * (1 - easy), run === idle ? seconds : phase * (run?.getClip().duration ?? 0));
        }
      }
    }

    const landed = (sample - landings[a]) * sampleSeconds;
    if (land && landings[a] >= 0 && landed < land.getClip().duration) {
      add(land, (1 - fall) * Math.min(1, grounded / Math.max(1e-6, Math.min(1, (sample - landings[a]) / blend))), landed, false);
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
    return { body, sliding, lean, twist, guard, windup, channel, reload, punch, extension, riding };
  };
}
