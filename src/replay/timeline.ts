import { isPulseLaunch } from './pulseGrenade.ts';
import { sampleHero } from './sample.ts';
import type { HeroState } from './sample.ts';
import { CHANNEL, DASH, LIGHT_MELEE, MANTLE, MELEE, MELEE_LUNGE, MELEE_WINDUP, ON_GROUND, PARRY, RELOAD, RELOAD_STEP, SLIDE, WINDUP, ZIPLINE } from './types.ts';
import type { ActiveEffect, Camp, HeroTrack, Objective, Replay, Shot, TrooperMeleeSound, Unit } from './types.ts';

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
  /** Measured launch direction in model space and arm blend timing in seconds. */
  throw?: { x: number; y: number; z: number; age: number; lead: number; duration: number };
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
  /** 1 while neither a shot nor a cast is near, when a sprint lowers the gun. */
  calm?: number;
}

export function replayEffects(replay: Replay) {
  const effects: ActiveEffect[] = [
    ...(replay.links ?? []), ...(replay.statuses ?? []), ...(replay.modifiers ?? []), ...(replay.pulseFields ?? []),
  ];
  for (const wall of replay.timeWalls ?? []) {
    effects.push({ tick: wall.tick, end: wall.end, from: wall.hero, ability: 'citadel_ability_chrono_time_wall' });
  }
  for (const ball of replay.projectiles) {
    if (ball.ability !== 'citadel_ability_lightning_ball' || ball.hero === undefined) continue;
    const tick = ball.start * replay.ticksPerSample;
    const end = tick + ball.pos.length / 3 * replay.ticksPerSample;
    effects.push({ tick, end, from: ball.hero, ability: ball.ability });
  }
  return effects;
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

export function ziplineTeams(lines: Replay['ziplines']) {
  const changes = lines.flatMap(line => line.states ?? []).sort((a, b) => a.tick - b.tick);
  let version = -1;
  let teams: number[];
  return (tick: number) => {
    const next = firstAtOrAfter(changes, tick, false);
    if (next !== version) {
      version = next;
      teams = lines.map(line => lastAtOrBefore(line.states ?? [], tick)?.team ?? line.team);
    }
    return teams;
  };
}

export function campRemaining(camp: Camp, tick: number, clock: number) {
  const at = lastAtOrBefore(camp.timers, tick)?.at;
  return at ? Math.max(0, Math.ceil(at - clock)) : 0;
}

export function lastAtOrBefore<T extends { tick: number }>(events: readonly T[], tick: number): T | undefined {
  return events[firstAtOrAfter(events, tick, false) - 1];
}

export function objectiveStatus(objective: Objective, tick: number) {
  const phase = objective.phases && lastAtOrBefore(objective.phases, tick)?.phase;
  const state = objective.target && lastAtOrBefore(objective.target.states, tick);
  const core = objective.core && tick >= objective.core.tick ? objective.core : undefined;
  const name = phase === 2 ? 'Transforming Patron' : phase === 1 ? 'Weakened Patron' : objective.kind;
  return { name, state, core, transforming: phase === 2 };
}

export function reloadProgress(hero: Pick<HeroTrack, 'moves' | 'reloads'>, tick: number, ticksPerSample: number) {
  if (!(hero.moves[Math.floor(tick / ticksPerSample)] & RELOAD)) return;
  const state = hero.reloads && lastAtOrBefore(hero.reloads, tick);
  if (!state?.duration) return;
  return Math.max(0, Math.min(1, 1 - (state.ready - Math.max(tick, state.resume)) / state.duration));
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

export interface TrooperAttack {
  sinceShot: number;
  sinceSwing: number;
  yaw: number;
  pitch: number;
  aim: number;
}

export function trooperAttacks(replay: Replay) {
  const actions = new Map<number, (Shot | TrooperMeleeSound)[]>();
  function add(handle: number, event: Shot | TrooperMeleeSound) {
    const list = actions.get(handle);
    if (list) list.push(event);
    else actions.set(handle, [event]);
  }
  for (const shot of replay.shots) if (shot.trooper !== undefined) add(shot.trooper, shot);
  for (const swing of replay.trooperMeleeSounds ?? []) add(swing.handle, swing);
  for (const list of actions.values()) list.sort((a, b) => a.tick - b.tick);
  const step = replay.unitStride * replay.ticksPerSample;
  const pose: TrooperAttack = { sinceShot: Infinity, sinceSwing: Infinity, yaw: 0, pitch: 0, aim: 0 };
  return (unit: Unit, tick: number, yaw = 0) => {
    pose.sinceShot = pose.sinceSwing = Infinity;
    pose.yaw = pose.pitch = pose.aim = 0;
    const events = actions.get(unit.handle);
    const start = unit.start * step;
    const end = unit.deathTick ?? unit.dormantTick ?? (unit.start + unit.pos.length / 4) * step;
    if (!events || tick < start || tick >= end) return pose;
    const i = firstAtOrAfter(events, tick, false);
    const prev = events[i - 1]?.tick >= start ? events[i - 1] : undefined;
    const next = events[i]?.tick < end ? events[i] : undefined;
    const elapsed = prev ? (tick - prev.tick) / replay.tickRate : Infinity;
    const lead = next ? (next.tick - tick) / replay.tickRate : Infinity;
    if (prev && 'pitch' in prev) pose.sinceShot = elapsed;
    const event = lead < 0.25 && lead < elapsed ? next : prev;
    if (!event) return pose;
    const age = (tick - event.tick) / replay.tickRate;
    if (!('pitch' in event)) {
      pose.sinceSwing = age;
      return pose;
    }
    pose.yaw = yawDelta(yaw, event.yaw);
    pose.pitch = yawDelta(0, event.pitch);
    if (prev && next && 'pitch' in prev && 'pitch' in next && elapsed + lead <= 0.7) {
      const t = elapsed / (elapsed + lead);
      pose.yaw = yawDelta(yaw, prev.yaw + yawDelta(prev.yaw, next.yaw) * t);
      pose.pitch = yawDelta(0, prev.pitch + yawDelta(prev.pitch, next.pitch) * t);
      pose.aim = 1;
    } else {
      const t = age < 0 ? 1 + age / 0.25 : Math.min(1, (0.45 - age) / 0.28);
      if (t > 0) pose.aim = t * t * (3 - 2 * t);
    }
    return pose;
  };
}

const instantThrows = new Set(['ability_blood_bomb', 'ability_ratking_scrap_grenade', 'ability_doorman_bomb']);

function throwFlight(replay: Replay, index: number, ability: string, tick: number, shots: Shot[]) {
  if (!instantThrows.has(ability)) return;
  const { heroes, tickRate, ticksPerSample } = replay;
  const hero = heroes[index];
  const matches = replay.projectiles.filter((p) => p.hero === index && p.team === hero.team &&
    p.ability === ability && p.start * ticksPerSample === tick);
  if (matches.length !== 1) return;
  const { pos, start } = matches[0];
  let i = 3;
  while (i < pos.length && pos[i] === pos[0] && pos[i + 1] === pos[1] && pos[i + 2] === pos[2]) i += 3;
  if (i >= pos.length || i > 9) return;
  const x = pos[i] - pos[0], y = pos[i + 1] - pos[1], z = pos[i + 2] - pos[2];
  const length = Math.hypot(x, y, z);
  if (!Number.isFinite(length) || length < 1) return;

  // Interpolate only the free hand into the release, never move the cast or an earlier attack.
  const next = firstAtOrAfter(shots, tick);
  const busy = DASH | ZIPLINE | MANTLE | MELEE | MELEE_LUNGE | MELEE_WINDUP | RELOAD | WINDUP | CHANNEL | PARRY;
  let from = start;
  while (from > 0 && (start - from + 1) * ticksPerSample <= 0.08 * tickRate &&
    hero.health[from - 1] && !(hero.moves[from - 1] & busy)) from--;
  const begin = Math.min(tick - ticksPerSample, Math.max(from * ticksPerSample, (shots[next - 1]?.tick ?? -Infinity) + 0.3 * tickRate));
  const finish = Math.min(tick + 0.3 * tickRate, shots[next]?.tick ?? Infinity);
  if (finish <= tick) return;
  return { x: x / length, y: y / length, z: z / length, begin, finish };
}

/** Reuses one state and pose per hero. A seek has no dependency on the preceding frame. */
export function heroTimeline(replay: Replay, index: number) {
  const { tickRate, ticksPerSample } = replay;
  const hero = replay.heroes[index];
  const casts = replay.casts.filter((event) => event.hero === index);
  const shots = replay.shots.filter((event) => event.hero === index && !isPulseLaunch(event));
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
      flight: start === release && until === tick ? throwFlight(replay, index, ability, tick, shots) : undefined,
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
  const throwing = { x: 0, y: 0, z: 0, age: 0, lead: 0, duration: 0 };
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
      pose.reloadPhase = reloadProgress(hero, tick, ticksPerSample) ?? (tick - reload.tick) / (end - reload.tick);
      pose.reloadCycle = steps.length === 1 ? pose.reloadPhase : i + (tick - steps[i]) / ((steps[i + 1] ?? end) - steps[i]);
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
    pose.throw = undefined;
    const preparing = upcoming?.flight && upcoming.flight.begin < tick && (!cast || upcoming.flight.begin > cast.end + 0.55 * tickRate);
    const launch = preparing ? upcoming : cast;
    if (state.health && launch?.flight && tick < launch.tick + 0.6 * tickRate) {
      const { x, y, z, begin, finish } = launch.flight;
      const yaw = state.bodyYaw * Math.PI / 180;
      throwing.x = y * Math.cos(yaw) - x * Math.sin(yaw);
      throwing.y = z;
      throwing.z = x * Math.cos(yaw) + y * Math.sin(yaw);
      throwing.age = (tick - launch.tick) / tickRate;
      throwing.lead = (launch.tick - begin) / tickRate;
      throwing.duration = (finish - launch.tick) / tickRate;
      pose.throw = throwing;
    }
    const rocket = cast && lastAtOrBefore(cast.launches, tick);
    pose.sinceRocket = rocket ? (tick - rocket.tick) / tickRate : Infinity;
    pose.sinceShot = shot ? (tick - shot.tick) / tickRate : Infinity;
    const until = (Math.min(shots[firstAtOrAfter(shots, tick, false)]?.tick ?? Infinity, abilities[next]?.start ?? Infinity) - tick) / tickRate;
    const since = Math.min(pose.sinceShot, cast ? (tick - cast.end) / tickRate : Infinity);
    pose.calm = Math.max(0, Math.min(1, (since - 2.35) / 0.15, until / 0.15));
    pose.sinceCast = cast ? (tick - cast.tick) / tickRate : Infinity;
    pose.ability = cast?.ability ?? '';
    pose.windupSeconds = cast ? (cast.tick - cast.start) / tickRate : 0;
    pose.channelSeconds = cast ? (cast.end - cast.tick) / tickRate : 0;
    return lastAtOrBefore(casts, tick);
  }

  return { state, pose, update };
}
