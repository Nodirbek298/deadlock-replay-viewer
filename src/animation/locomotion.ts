import * as THREE from 'three';

import { DASH, DUCKED, MANTLE, MELEE, ON_GROUND, PARRY, RELOAD, SLIDE, SPRINT, ZIPLINE } from '../replay/types.ts';
import type { HeroPose } from '../replay/timeline.ts';
import type { HeroTrack } from '../replay/types.ts';
import { add } from './clips.ts';

export function grounded(flags: number) {
  return !!(flags & ON_GROUND) && !(flags & (ZIPLINE | MANTLE));
}

// Units per second, from the spread of hero speeds in a match.
const IDLE_BELOW = 60;
// How long a turn, a change of speed or a raised hand takes to show.
const FADE = 0.15;
// The recorded clips are already one server tick in at the first flagged sample.
const LEAD = 1 / 64;
// The blends of the game's animation graph, in seconds.
const LANDING = 0.05;
const STEP_OFF = 0.5;
const RECOVER = 0.2;
const SLIDE_BLEND = 0.1;
// A jump or an air dash gives way to the fall over the last of its clip. Out of a dash or off a zipline, a jump does so from the top.
const FALL = 0.2;
const TOP_FALL = 0.3;
// When a mantle without a marker of its own gives way, by the height of its clip.
const MANTLE_EXITS: Record<string, number> = { mantle_32: 0.4, mantle_64: 0.5, mantle_96: 0.6, mantle_128: 0.7 };
// Rising faster than this, in units per second, is a jump and not a step off a ledge.
const JUMP_RISE = 80;
// How long the gun stays up after a dash, slide or reload before the relaxed sprint.
const SPRINT_DELAY = 1.8;
/** Marks the spare copy of a one-shot clip. */
const AGAIN = '_again';
const DIRECTIONS = ['n', 'nw', 'w', 'sw', 's', 'se', 'e', 'ne'];
// The rear diagonals of these heroes are named the wrong way round: their planted feet move against the run.
const REVERSED_DIAGONALS = new Set([20, 58]);
// Mo & Krill, Ivy and Vyper have left and right swapped in the names of their crouched steps.
const MIRRORED_CROUCH = new Set([18, 20, 58]);
const GREY_TALON = 17;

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

// What poses the whole body in place of the hero's own movement.
const AWAIT = 1;
const REEL = 2;
const RIDE = 3;
const TUMBLE = 4;
const GETUP = 8;
const KNOCKED = { small: 5, medium: 6, large: 7 };
/** The clip that opens each of them, the one that follows and the blend between the two in seconds. */
const STAGES: { [stage: number]: { open: string[]; loop?: string[]; blend?: number } } = {
  [AWAIT]: { open: ['zipline_await'] },
  [REEL]: { open: ['zipline_reel'] },
  [RIDE]: { open: ['zipline_start'], loop: ['zipline'], blend: 0.3 },
  [TUMBLE]: { open: ['knockdown_air_start'], loop: ['knockdown_air', 'knockdown_medium'], blend: 0.1 },
  [KNOCKED.small]: { open: ['knockdown_small', 'knockdown_medium_start'] },
  [KNOCKED.medium]: { open: ['knockdown_medium_start'], loop: ['knockdown_medium'], blend: 0 },
  [KNOCKED.large]: { open: ['knockdown_large_start'], loop: ['knockdown_large'], blend: 0.05 },
  [GETUP]: { open: ['knockdown_large_getup'] },
};
const BOOST_BLEND = 0.3;
// A boost cuts the opening of a ride short at its marker, more gently.
const EARLY_BOOST_BLEND = 0.5;
// A long knockdown ends with this many seconds of getting up.
const GETUP_TIME = 1;
// Landing from a tumble joins the clip on the ground this far in.
const LANDED = 0.3;
// The longest blend of all.
const LONGEST = Math.max(EARLY_BOOST_BLEND, STEP_OFF);

/** Blend into a stage, in seconds, as the game's animation graph has it. Zero is the hero's own movement. */
function stageBlend(from: number, to: number) {
  if (to === GETUP) return 0.1;
  if (to >= TUMBLE) return 0.05;
  if (!to) return from >= TUMBLE ? 0.2 : 0.1;
  if (from === RIDE) return 0.2;
  return to === RIDE && from && from < RIDE ? 0.05 : 0.1;
}

function bodyStages(hero: HeroTrack, sampleSeconds: number, actions: Map<string, THREE.AnimationAction>) {
  const { moves, health, stances = [], ziplineApproaches = [] } = hero;
  const stages = new Uint8Array(moves.length);
  const has = (stage: number) => [...STAGES[stage].open, ...STAGES[stage].loop ?? []].some((name) => actions.has(name));
  const set = (stage: number, i: number) => { if (health[i] && has(stage)) stages[i] = stage; };
  for (const { start, latch = Infinity, end } of ziplineApproaches) {
    for (let i = start; i < end; i++) set(i < latch ? AWAIT : REEL, i);
  }
  for (let i = 0; i < moves.length; i++) if (moves[i] & ZIPLINE) set(RIDE, i);
  for (const { kind, start, end, due = end } of stances) {
    if (kind === 'frozen' || kind === 'boosted') continue;
    for (let i = start; i < end; i++) {
      const rising = kind === 'large' && (due - i) * sampleSeconds <= GETUP_TIME;
      set(moves[i] & ON_GROUND ? (rising ? GETUP : KNOCKED[kind]) : TUMBLE, i);
    }
  }
  return stages;
}

interface Play {
  action: THREE.AnimationAction;
  /** Clock at which the clip was at zero. */
  start: number;
  /** Sample from which the clip holds still while something else takes over. */
  end: number;
  /** Sample up to which the clip waits in the pose it fades into. */
  settle: number;
  loop: boolean;
  part?: 'slide' | 'body' | 'ride' | 'stage';
}

/**
 * The clips that play over the stride at every sample: dashes, jumps, slides, mantles, the way out of them and the stages.
 * `runs` has the first sample of the clip or way of moving that each sample is part of, and `fades` how many samples
 * that one takes to blend in over whatever showed before it.
 */
function plannedClips(hero: HeroTrack, stages: Uint8Array, mode: (flags: number) => number, clock: (sample: number) => number,
  sampleSeconds: number, actions: Map<string, THREE.AnimationAction>) {
  const { moves, health, motion, pos } = hero;
  const plays: (Play | undefined)[] = new Array(moves.length);
  const reach = LONGEST / sampleSeconds;
  const fades = new Float32Array(moves.length);
  const runs = new Int32Array(moves.length);
  const airJumps = new Set(hero.airJumps);
  const wallJumps = new Set(hero.wallJumps);
  const boosts = hero.stances?.filter(({ kind }) => kind === 'boosted') ?? [];
  const pick = (...names: string[]) => names.map((name) => actions.get(name)).find((action) => action);
  const rise = (from: number, to: number) => pos ? pos[to * 3 + 2] - pos[from * 3 + 2] : 0;

  const fade = (i: number, seconds: number) => fades[i] = Math.max(1, seconds / sampleSeconds);

  /** Blend from sample i - 1 into a clip, in seconds. */
  function clipBlend(i: number, name: string) {
    if (name === 'slide_start') return SLIDE_BLEND;
    if (name === 'slide_end') return RECOVER;
    // The game cuts to these at once. Two ticks keep the cut from showing as a jerk.
    if (mode(moves[i - 1]) && !(moves[i - 1] & DASH && name.startsWith('jump'))) return 0.03;
    return name.startsWith('mantle') ? 0.1 : 0.05;
  }

  /** Blend from sample i - 1 into the hero's own movement, in seconds. */
  function ownBlend(i: number) {
    const was = mode(moves[i - 1]);
    const now = mode(moves[i]);
    const from = plays[i - 1]?.action.getClip().name;
    const falling = from ? /^(jump|dash_air)/.test(from) : !was;
    if (now === SLIDE) return SLIDE_BLEND;
    if (now === ON_GROUND) return falling ? LANDING : RECOVER;
    return falling || was === SLIDE ? FALL : from ? TOP_FALL : STEP_OFF;
  }

  function airDash(forward: number, left: number, back: number) {
    const angle = Math.abs(Math.atan2(left, forward)) * 180 / Math.PI;
    const side = angle < 30 ? 'forward' : angle > back ? 'back' : left > 0 ? 'left' : 'right';
    return pick(`dash_air_${side}`, 'dash_air_forward');
  }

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
    // The game picks the side of a kick by where it sends the hero, and of a dash by its push alone.
    if (wallJumps.has(i)) return airDash(motion[i * 4 + 1], motion[i * 4 + 2], 135);
    if ((flags & DASH) && !(was & DASH)) {
      if (now === ON_GROUND) return pick('dash');
      const next = Math.min(i + 1, moves.length - 1);
      const turn = (motion[(i - 1) * 4] - motion[next * 4]) * Math.PI / 180;
      const forward = motion[i * 4 - 3], left = motion[i * 4 - 2];
      return airDash(motion[next * 4 + 1] - forward * Math.cos(turn) + left * Math.sin(turn),
        motion[next * 4 + 2] - forward * Math.sin(turn) - left * Math.cos(turn), 120);
    }
    if (now === ON_GROUND) {
      if (before !== SLIDE) return;
      let first = i - 1;
      while (moves[first - 1] & SLIDE) first--;
      // Only a dash that ran into a slide ends in getting up. The others go straight into the stride.
      return moves[first - 1] & DASH ? pick('slide_end') : undefined;
    }
    if (airJumps.has(i)) return pick('jump_air');
    // Whoever jumps off is ducked or sprinting at once. Whoever is dropped at the end of the line is neither.
    if (before === ZIPLINE) return flags & (DUCKED | SPRINT) ? pick('jump_zipline', 'jump') : undefined;
    const next = health[i + 2] ? i + 2 : i;
    if (before === ON_GROUND && rise(i - 1, next) > JUMP_RISE * (next - i + 1) * sampleSeconds) {
      return pick(...(was & DASH ? ['jump_dash'] : []), 'jump');
    }
  }

  let play: Play | undefined;
  let end = 0;
  let fall = 0;
  let atTop = false;
  let shown = 0;
  /** Clock from which the last slide lets a cable reel the hero in without a wait, and the sample at which it no longer shows. */
  let free = Infinity;
  let gone = 0;
  function start(i: number, action: THREE.AnimationAction, seconds: number, options: Partial<Play> = {}) {
    const cut = plays[i - 1];
    const recent = plays.slice(Math.max(0, i - Math.ceil(reach)), i).map((other) => other?.action);
    if (recent.includes(action)) {
      // The last use is still fading out, at a time of its own.
      const { name, duration, tracks, blendMode, userData } = action.getClip();
      const copy = actions.get(name + AGAIN) ?? action.getMixer().clipAction(new THREE.AnimationClip(name, duration, tracks, blendMode));
      copy.getClip().userData = userData;
      actions.set(name + AGAIN, copy);
      if (recent.lastIndexOf(copy) < recent.lastIndexOf(action)) action = copy;
    }
    const length = fade(i, seconds);
    shown = i + length;
    // Two rolls blended while both turn can flip over in a single frame, so neither moves until the second has taken over.
    play = { action, start: clock(i) - LEAD / sampleSeconds, end: i, settle: cut ? i + length : i, loop: false, ...options };
    // Three clips at once can flip over too. One replaced before it has faded in never shows.
    if (cut && cut.settle > i) {
      fades[runs[i - 1]] = shown - runs[i - 1];
      for (let k = i - 1; plays[k] === cut; k--) plays[k] = play;
    }
  }

  /** Notes what shows from sample i on, and how it blends in. */
  function show(i: number) {
    plays[i] = play;
    const same = health[i] && health[i - 1] && play === plays[i - 1] && (play || mode(moves[i]) === mode(moves[i - 1]));
    runs[i] = same ? runs[i - 1] : i;
    if (same) return;
    const length = fades[i] || fade(i, ownBlend(i));
    const { name, userData } = play?.action.getClip() ?? {};
    if (name?.startsWith('slide')) {
      free = play!.start + (userData!.exit as number) / sampleSeconds;
      gone = Infinity;
    } else {
      gone = Math.min(gone, i + length);
      if (!play && mode(moves[i]) === SLIDE) free = Infinity;
    }
  }

  let stage = 0;
  let next = Infinity;
  let boosted = false;
  for (let i = 0; i < moves.length; i++) {
    const now = mode(moves[i]);
    const before = stage;
    if (stages[i] === AWAIT && i < gone - 1 && clock(i) >= free) {
      for (let k = i; stages[k] === AWAIT; k++) stages[k] = REEL;
    }
    stage = stages[i];
    if (stage) {
      const { open, loop, blend = 0 } = STAGES[stage];
      const boost = stage === RIDE && boosts.some((stance) => i >= stance.start && i < stance.end) && actions.has('zipline_boosted');
      const part = stage === RIDE ? 'ride' : 'stage';
      const cycle = (seconds: number) => {
        // The clip before it in the same stage plays on.
        play!.end = Infinity;
        next = Infinity;
        start(i, boost ? actions.get('zipline_boosted')! : pick(...loop!)!, seconds, { part, settle: i, loop: true });
      };
      if (stage !== before) {
        const opening = pick(...open);
        const action = opening ?? (boost ? actions.get('zipline_boosted')! : pick(...loop!)!);
        const { duration } = action.getClip();
        start(i, action, stageBlend(before, stage), { part, loop: !opening });
        if (before === TUMBLE && stage !== GETUP) play!.start -= LANDED * duration / sampleSeconds;
        next = opening && loop && pick(...loop) ? play!.start + (duration - blend) / sampleSeconds : Infinity;
      } else if (boost && next !== Infinity && (clock(i) - play!.start) * sampleSeconds >= (play!.action.getClip().userData.exit as number)) {
        cycle(EARLY_BOOST_BLEND);
      } else if (clock(i) >= next) cycle(blend);
      else if (next === Infinity && boost !== boosted) cycle(BOOST_BLEND);
      boosted = boost;
      show(i);
      play!.end = i + 1;
      continue;
    }
    if (before) {
      play = undefined;
      fade(i, stageBlend(before, 0));
    }
    const action = health[i] && health[i - 1] ? begin(i) : undefined;
    if (action) {
      const { name, duration, userData } = action.getClip();
      const part = name === 'slide_start' ? 'slide' : /^(dash|mantle)/.test(name) ? 'body' : undefined;
      start(i, action, before ? stageBlend(before, 0) : clipBlend(i, name), { part });
      fall = /^(jump|dash_air)/.test(name) ? FALL : 0;
      atTop = name.startsWith('jump') && name !== 'jump_air' && !!(before || moves[i - 1] & DASH);
      const exit = part === 'slide' ? duration - SLIDE_BLEND : (userData.exit as number | undefined) ?? MANTLE_EXITS[name] ?? duration - fall;
      end = play!.start + exit / sampleSeconds;
    }
    if (!health[i] || now === ZIPLINE || (fall && now === ON_GROUND) || (play?.part === 'slide') !== (now === SLIDE)) play = undefined;
    const topped = atTop && i >= shown && rise(i - 1, i) <= 0;
    if (play && (topped || clock(i) >= end)) {
      if (fall) {
        // A jump that never rose began to blend out the moment it came in.
        fade(i, topped && i > shown ? TOP_FALL : FALL);
        play.end = Infinity;
      }
      play = undefined;
    }
    show(i);
    if (play) play.end = i + 1;
  }
  return { plays, runs, fades };
}

export function createLocomotion(hero: HeroTrack, sampleSeconds: number, actions: Map<string, THREE.AnimationAction>) {
  const idle = actions.get('idle');
  const crouch = actions.get('crouch');
  const compass = (gait: string) => {
    const clips = DIRECTIONS.map((dir) => actions.get(`${gait}_${dir}`));
    if (gait === 'crouch') {
      // His step to the left travels forward and left, and the other way round.
      if (hero.heroId === GREY_TALON) [clips[1], clips[2]] = [clips[2], clips[1]];
      return MIRRORED_CROUCH.has(hero.heroId) ? clips.map((_, k) => clips[(8 - k) % 8]) : clips;
    }
    if (REVERSED_DIAGONALS.has(hero.heroId)) [clips[3], clips[5]] = [clips[5], clips[3]];
    return clips;
  };
  const strides = compass('run').map((run) => run ?? idle);
  const sprints = compass('sprint');
  const crouches = compass('crouch');
  const strideLength = actions.get('run_n')?.getClip().duration || 0.6;
  const { motion, health } = hero;
  const offsets = strideOffsets(hero, strideLength, sampleSeconds);
  const sprint = actions.get('sprint');
  const air = actions.get('air');
  const { moves } = hero;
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
  const stages = bodyStages(hero, sampleSeconds, actions);
  const frozen = hero.stances?.filter(({ kind }) => kind === 'frozen') ?? [];
  /** Samples the clips have been running. They stop while something holds the hero still. */
  const clock = (sample: number) => {
    let time = sample;
    for (const { start, end } of frozen) time -= THREE.MathUtils.clamp(sample - start, 0, end - start);
    return time;
  };
  const { plays, runs, fades } = plannedClips(hero, stages, mode, clock, sampleSeconds, actions);
  const intro = actions.has('slide_start') ? Math.max(0, actions.get('slide_start')!.getClip().duration - SLIDE_BLEND - LEAD) : 0;
  const land = actions.get('land');
  const landings = new Int32Array(moves.length).fill(-1);
  const relaxed = new Uint8Array(moves.length);
  let busy = -Infinity;
  let airborne = 0;
  for (let i = 1; i < moves.length; i++) {
    if (moves[i] & (DASH | SLIDE | RELOAD | MELEE)) busy = i;
    relaxed[i] = Number((i - busy) * sampleSeconds > SPRINT_DELAY);
    if (health[i]) landings[i] = landings[i - 1];
    if (!health[i] || stages[i] > RIDE) airborne = 0;
    else if (!mode(moves[i]) && !(moves[i] & MANTLE)) {
      airborne++;
    } else {
      if (airborne * sampleSeconds >= 0.3 && mode(moves[i]) === ON_GROUND) landings[i] = i;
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

  return ({ sample, seconds, sinceShot = Infinity, calm = 1 }: HeroPose) => {
    const a = Math.floor(sample);
    const time = clock(sample);
    const standing = seconds - (sample - time) * sampleSeconds;
    const b = health[a + 1] ? a + 1 : a;
    const stride = THREE.MathUtils.lerp(motion[a * 4 + 3], motion[b * 4 + 3], sample - a);
    const offset = offsets ? THREE.MathUtils.lerp(offsets[a], offsets[b], sample - a) : 0;
    const phase = (stride / strideLength + offset) % 1;
    let body = 0;
    let sliding = 0;
    let riding = 0;
    let staged = 0;
    let settled = 0;
    let aloft = 0;
    let moving = 0;
    let groundWeight = 0;
    let guard = 0;
    let reload = 0;
    // A shot after the reload ends takes precedence over its fading pose.
    const shot = Math.round(sample - sinceShot / sampleSeconds);
    const reloadCutoff = shot >= 0 && !(moves[shot] & RELOAD) ? shot : -1;
    for (let i = a, rest = 1; rest > 0;) {
      const first = runs[i];
      const play = plays[i];
      const kept = health[first - 1] ? rest * Math.max(0, 1 - (sample - first) / fades[first]) : 0;
      // Within one way of moving, the speed and direction are the mean of the last samples.
      for (let j = i, older = rest - kept; older > 0; j--) {
        const left = play || j === first ? 0 : (rest - kept) * Math.max(0, 1 - (sample - j) / span);
        const weight = older - left;
        older = left;
        if (j >= landings[a]) settled += weight;
        if (play) {
          if (play.part === 'ride') riding += weight;
          else if (play.part === 'stage') staged += weight;
          else if (play.part === 'slide') sliding += weight;
          else if (play.part === 'body') body += weight;
          const until = play === plays[a] ? sample : Math.min(sample, play.end);
          add(play.action, weight, (clock(Math.max(play.settle, until)) - play.start) * sampleSeconds, play.loop);
          continue;
        }
        const forward = motion[j * 4 + 1];
        const sideways = motion[j * 4 + 2];
        const speed = Math.hypot(forward, sideways);
        const flags = moves[j];
        const elapsed = (time - clock(started[j])) * sampleSeconds;
        const current = mode(flags);
        if (current === ON_GROUND && j >= landings[a]) groundWeight += weight;
        if (current === SLIDE) {
          sliding += weight;
          add(slide, weight, Math.max(0, elapsed - intro));
        } else if (current !== ON_GROUND) {
          aloft += weight;
          add(air ?? idle, weight, air ? elapsed : standing);
        } else if (speed < IDLE_BELOW) {
          add(((flags & DUCKED) ? crouch : undefined) ?? idle, weight, standing);
        } else {
          const running = weight * THREE.MathUtils.smoothstep(speed, IDLE_BELOW, 170);
          moving += running;
          const ducked = !!(flags & DUCKED);
          add((ducked ? crouch : undefined) ?? idle, weight - running, standing);
          const sector = Math.atan2(sideways, forward) * 4 / Math.PI + 8;
          const lo = Math.floor(sector);
          const relax = !ducked && (flags & SPRINT) && relaxed[j] ? calm * THREE.MathUtils.smoothstep(speed, 210, 270) : 0;
          // Heroes without a relaxed set of their own have one forward sprint at most.
          const fast = !ducked && !sprints[0] && (flags & SPRINT) && !(flags & DASH) ? THREE.MathUtils.smoothstep(forward / speed, 0.65, 0.9) : 0;
          add(sprint, running * fast, phase * (sprint?.getClip().duration ?? 0));
          for (const k of [lo, lo + 1]) {
            const share = running * (sprint ? 1 - fast : 1) * (1 - Math.abs(sector - k));
            const run = (ducked ? crouches[k % 8] : undefined) ?? strides[k % 8];
            const easy = sprints[k % 8] ? relax : 0;
            add(sprints[k % 8], share * easy, phase * (sprints[k % 8]?.getClip().duration ?? 0));
            add(run, share * (1 - easy), run === idle ? standing : phase * (run?.getClip().duration ?? 0));
          }
        }
      }
      rest = kept;
      i = first - 1;
    }
    // Neither the hands nor the gun do anything of their own under a clip that poses the whole body.
    const free = Math.max(0, 1 - riding - staged);
    for (let i = a, older = free; older > 0; i--) {
      const left = health[i - 1] ? free * Math.max(0, 1 - (sample - i) / span) : 0;
      const flags = moves[i];
      const weight = older - left;
      older = left;
      if ((flags & RELOAD) && i > reloadCutoff) reload += weight;
      if (flags & PARRY) guard += weight;
    }

    const landed = (sample - landings[a]) * sampleSeconds;
    if (land && landings[a] >= 0 && settled && landed < land.getClip().duration) add(land, groundWeight / settled, landed, false);

    // The floor stays put as a slide or dash blends into the next pose.
    const floor = grounded(moves[a]) && (sliding || body || (moves[a] & (SLIDE | DASH))) ? 1 : sliding;
    return { body, sliding, aloft, moving, guard, reload, riding, staged, floor };
  };
}
