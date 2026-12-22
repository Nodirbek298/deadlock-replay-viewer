import { sampleHero } from './sample.ts';
import type { HeroState } from './sample.ts';
import { CHANNEL, DASH, LIGHT_MELEE, MELEE, MELEE_LUNGE, MELEE_WINDUP, ON_GROUND, RELOAD, RELOAD_STEP, SLIDE, WINDUP, ZIPLINE } from './types.ts';
import type { HeroTrack, Replay, Shot, Unit } from './types.ts';

const DEATH_SECONDS = 3;
const yawDelta = (from: number, to: number) => ((to - from + 540) % 360) - 180;

interface Melee {
  tick: number;
  /** Seconds on the replay clock. A canceled charge has no finite strike. */
  start: number;
  lunge: number;
  strike: number;
  end: number;
  light: boolean;
}

export interface HeroPose {
  sample: number;
  seconds: number;
  pitch: number;
  turn: number;
  sinceShot: number;
  sinceRocket?: number;
  /** Negative during a confirmed windup. The HUD still uses the release tick. */
  sinceCast: number;
  windupSeconds?: number;
  channelSeconds?: number;
  ability: string;
  sinceDeath: number;
  meshMask?: bigint;
  alternateForm?: boolean;
  formBlend?: number;
  meshPhase?: number;
  reloadPhase?: number;
  /** Completed loading cycles plus progress through the current one. */
  reloadCycle?: number;
  melee?: Melee;
  sinceMeleeHit?: number;
  hitDirection?: number;
}

export function firstAtOrAfter(events: readonly { tick: number }[], tick: number, inclusive = true) {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid].tick < tick || (!inclusive && events[mid].tick === tick)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function lastAtOrBefore<T extends { tick: number }>(events: readonly T[], tick: number): T | undefined {
  return events[firstAtOrAfter(events, tick, false) - 1];
}

export function chargeAt(hero: Pick<HeroTrack, 'charges'>, id: number, tick: number) {
  const history = hero.charges?.[id];
  const state = history && lastAtOrBefore(history, tick);
  if (!state) return undefined;
  const remaining = Math.max(0, state.ready - tick);
  return { count: state.count, remaining, duration: remaining > 0 ? state.duration : 0 };
}

/** Cooldown values are in replay ticks. A dead hero's timer can still run. */
export function ultimateAt(hero: Pick<HeroTrack, 'ultimate'>, tick: number) {
  const state = hero.ultimate && lastAtOrBefore(hero.ultimate, tick);
  if (!state) return undefined;
  const remaining = state.trained ? state.stopped ?? Math.max(0, state.ready - tick) : 0;
  return { trained: state.trained, remaining, duration: remaining > 0 ? state.duration : 0, trigger: !!state.trigger };
}

export function trooperFire(replay: Replay) {
  const shots = new Map<number, Shot[]>();
  for (const shot of replay.shots) {
    if (shot.trooper === undefined) continue;
    const events = shots.get(shot.trooper);
    if (events) events.push(shot);
    else shots.set(shot.trooper, [shot]);
  }
  const step = replay.unitStride * replay.ticksPerSample;
  return (unit: Unit, tick: number) => {
    const events = shots.get(unit.handle);
    const shot = events && lastAtOrBefore(events, tick);
    return shot && shot.tick >= unit.start * step ? (tick - shot.tick) / replay.tickRate : Infinity;
  };
}

/** Reuses one state and pose per hero. A seek has no dependency on the preceding frame. */
export function heroTimeline(replay: Replay, index: number) {
  const { tickRate, ticksPerSample } = replay;
  const hero = replay.heroes[index];
  const casts = replay.casts.filter((event) => event.hero === index);
  const abilities = casts.filter((event) => !event.ability.startsWith('upgrade_')).map(({ tick, ability }) => {
    const release = Math.ceil(tick / ticksPerSample);
    let start = release;
    let end = release;
    while (start > 0 && hero.health[start - 1] && (hero.moves[start - 1] & WINDUP)) start--;
    while (end < replay.sampleCount && hero.health[end] && (hero.moves[end] & CHANNEL)) end++;
    let until = end > release ? end * ticksPerSample : tick;
    // Life Drain reports damage pulses without setting the channel flag.
    if (ability === 'ability_life_drain' && until === tick) {
      for (let i = firstAtOrAfter(replay.hits, tick); i < replay.hits.length; i++) {
        const hit = replay.hits[i];
        if (hit.tick - until > tickRate * 0.25) break;
        if (hit.attacker === index && hit.beam === 'drain') until = hit.tick;
      }
    }
    const launches: { tick: number }[] = [];
    if (ability === 'citadel_ability_rocket_barrage') {
      for (const projectile of replay.projectiles) {
        if (projectile.team !== hero.team || projectile.ability !== ability) continue;
        const launch = projectile.start * ticksPerSample;
        if (launch < tick) continue;
        if (launch - until > tickRate * 0.5) break;
        launches.push({ tick: launch });
        until = Math.max(until, launch);
      }
    }
    return {
      tick, ability, launches,
      start: start < release ? start * ticksPerSample : tick,
      end: until,
    };
  });
  const impacts = replay.hits.filter((hit) => hit.melee && hit.victim === index).map(({ tick, attacker }) => {
    const i = Math.min(replay.sampleCount - 1, Math.floor(tick / ticksPerSample)) * 3;
    const from = replay.heroes[attacker].pos;
    return { tick, yaw: Math.atan2(from[i + 1] - hero.pos[i + 1], from[i] - hero.pos[i]) };
  });
  const deaths: { tick: number }[] = [];
  const attacks: Melee[] = [];
  const reloads: { tick: number; end: number; steps: number[] }[] = [];
  let nextMelee = 0;
  const dt = ticksPerSample / tickRate;
  const { moves, health, motion, pos, ang, view } = hero;
  const turns = new Map<number, number>();
  // Dash and slide can rotate the pawn by half a turn in one sample while the camera barely moves.
  const spreadTurn = (i: number) => {
    const delta = yawDelta(motion[i * 4 - 4], motion[i * 4]);
    if (Math.abs(delta) < 45 || Math.abs(yawDelta(ang[i * 2 - 1], ang[i * 2 + 1])) >= 10) return;
    if (view && Math.abs(yawDelta(view[i * 3 - 2], view[i * 3 + 1])) >= 10) return;
    for (let j = i - 3; j <= i + 2; j++) {
      if (!health[j] || !(moves[j] & ON_GROUND) || (moves[j] & ZIPLINE)) return;
      if (j === i - 3) continue;
      if (j !== i && Math.sign(delta) * yawDelta(motion[j * 4 - 4], motion[j * 4]) >= 45) return;
      const k = j * 3;
      if (Math.hypot(pos[k] - pos[k - 3], pos[k + 1] - pos[k - 2], pos[k + 2] - pos[k - 1]) > 64) return;
    }
    for (const [k, weight] of [0.125, 0.375, -0.375, -0.125].entries()) {
      const j = i - 2 + k;
      turns.set(j, (turns.get(j) ?? 0) + delta * weight);
    }
  };
  for (let i = 0; i < moves.length; i++) {
    if (!health[i]) {
      if (health[i - 1]) deaths.push({ tick: i * ticksPerSample });
      continue;
    }
    if ((moves[i] | moves[i - 1]) & (DASH | SLIDE)) spreadTurn(i);
    if ((moves[i] & RELOAD) && !(health[i - 1] && (moves[i - 1] & RELOAD))) {
      let end = i + 1;
      const steps = [i * ticksPerSample];
      while (health[end] && (moves[end] & RELOAD)) {
        if (moves[end] & RELOAD_STEP) steps.push(end * ticksPerSample);
        end++;
      }
      reloads.push({ tick: steps[0], end: end * ticksPerSample, steps });
    }
    if (i < nextMelee || !(moves[i] & (MELEE_WINDUP | MELEE_LUNGE | MELEE))) continue;
    let j = i;
    while (health[j] && (moves[j] & MELEE_WINDUP)) j++;
    const lunge = moves[j] & MELEE_LUNGE ? j * dt : Infinity;
    while (health[j] && (moves[j] & MELEE_LUNGE)) j++;
    const strike = health[j] && (moves[j] & MELEE) ? j * dt : Infinity;
    const light = !!(moves[j] & LIGHT_MELEE);
    while (health[j] && (moves[j] & MELEE)) j++;
    nextMelee = j;
    attacks.push({ tick: i * ticksPerSample, start: i * dt, lunge, strike, end: j * dt, light });
  }
  const shots = replay.shots.filter((event) => event.hero === index);
  const state = {} as HeroState;
  const pose = {} as HeroPose;

  function update(tick: number) {
    sampleHero(replay, hero, tick, state);
    pose.sample = tick / ticksPerSample;
    pose.sinceDeath = Infinity;
    const death = !state.health && lastAtOrBefore(deaths, tick);
    if (death) {
      // The invisible pawn turns and moves to spawn before the hero revives.
      const { maxHealth, souls } = state;
      sampleHero(replay, hero, death.tick - ticksPerSample, state);
      state.health = 0;
      state.maxHealth = maxHealth;
      state.souls = souls;
      const age = (tick - death.tick) / tickRate;
      if (age < DEATH_SECONDS) {
        pose.sample = death.tick / ticksPerSample - 1;
        pose.sinceDeath = age;
      }
    }
    const impact = lastAtOrBefore(impacts, tick);
    pose.sinceMeleeHit = impact ? (tick - impact.tick) / tickRate : Infinity;
    pose.hitDirection = impact ? impact.yaw - state.bodyYaw * Math.PI / 180 : 0;
    const attack = lastAtOrBefore(attacks, tick);
    pose.melee = state.health && attack && tick < attack.end * tickRate ? attack : undefined;
    const reload = lastAtOrBefore(reloads, tick);
    if (state.health && reload && tick < reload.end) {
      const { steps, end } = reload;
      let i = 0;
      while (steps[i + 1] <= tick) i++;
      pose.reloadPhase = (tick - reload.tick) / (end - reload.tick);
      pose.reloadCycle = i + (tick - steps[i]) / ((steps[i + 1] ?? end) - steps[i]);
    } else {
      pose.reloadPhase = pose.reloadCycle = undefined;
    }
    const shot = lastAtOrBefore(shots, tick);
    const next = firstAtOrAfter(abilities, tick, false);
    const upcoming = abilities[next];
    const cast = upcoming && upcoming.start <= tick ? upcoming : abilities[next - 1];
    if (hero.alternateForm?.length) {
      const next = firstAtOrAfter(hero.alternateForm, tick, false);
      const current = hero.alternateForm[next - 1];
      const remaining = (hero.alternateForm[next]?.tick ?? Infinity) - tick;
      pose.alternateForm = !!state.health && !!current?.active;
      pose.formBlend = pose.alternateForm ? Math.min(1, Math.min(tick - current.tick, remaining) / (0.2 * tickRate)) : 0;
    }
    if (hero.meshGroups) {
      const at = pose.sample * ticksPerSample;
      const next = firstAtOrAfter(hero.meshGroups, at, false);
      const current = hero.meshGroups[next - 1];
      const end = hero.meshGroups[next]?.tick ?? replay.sampleCount * ticksPerSample;
      pose.meshMask = current?.mask;
      pose.meshPhase = current && end > current.tick ? (at - current.tick) / (end - current.tick) : 0;
    }
    pose.seconds = pose.sample * ticksPerSample / tickRate;
    pose.pitch = state.pitch;
    if (state.health && turns.size) {
      const a = Math.floor(pose.sample);
      const t = pose.sample - a;
      state.bodyYaw += (turns.get(a) ?? 0) * (1 - t) + (turns.get(a + 1) ?? 0) * t;
    }
    pose.turn = yawDelta(state.bodyYaw, state.yaw);
    const rocket = cast && lastAtOrBefore(cast.launches, tick);
    pose.sinceRocket = rocket ? (tick - rocket.tick) / tickRate : Infinity;
    pose.sinceShot = shot ? (tick - shot.tick) / tickRate : Infinity;
    pose.sinceCast = cast ? (tick - cast.tick) / tickRate : Infinity;
    pose.ability = cast?.ability ?? '';
    pose.windupSeconds = cast ? (cast.tick - cast.start) / tickRate : 0;
    pose.channelSeconds = cast ? (cast.end - cast.tick) / tickRate : 0;
    return lastAtOrBefore(casts, tick);
  }

  return { state, pose, update };
}
