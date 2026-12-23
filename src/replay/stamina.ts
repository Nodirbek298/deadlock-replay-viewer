import type { Entity } from '@deademx/deadlock';

import { lastAtOrBefore } from './timeline.ts';
import { DASH } from './types.ts';
import type { HeroTrack, StaminaState } from './types.ts';

const LATCH_TIME = 'm_CCitadelAbilityComponent.m_ResourceStamina.m_flLatchTime';
const LATCH_VALUE = 'm_CCitadelAbilityComponent.m_ResourceStamina.m_flLatchValue';

export function staminaTrack() {
  const samples: { tick: number; value: number; age: number }[] = [];
  let lastTime: number | undefined;

  function record(pawn: Entity, tick: number, now: number, interval: number) {
    const time = pawn.getField<number>(LATCH_TIME);
    const value = pawn.getField<number>(LATCH_VALUE);
    if (time === undefined || value === undefined || !(interval > 0) || !Number.isFinite(time + value) || value < 0) return;
    if (time === lastTime && value === samples.at(-1)?.value) return;
    lastTime = time;
    samples.push({ tick, value, age: Math.round((now - time) / interval) });
  }

  function finish(track: { health: number[]; moves: number[]; airJumps: number[] }): StaminaState[] | undefined {
    // Opening spawn grants 100 temporary pips before restoring the hero's actual capacity.
    const start = samples.findIndex((s, i) => i > 0 && s.value > 0 && Number.isInteger(s.value) &&
      samples[i - 1].value === s.value + 100);
    if (start < 0) return;
    const jumps = new Set(track.airJumps);
    const states: StaminaState[] = [];
    const rates = new Map<number, number>();
    const intervals: number[] = [];
    const capped = new Set<number>();
    let max = samples[start].value;
    for (let k = start; k < samples.length; k++) {
      const { tick, value, age } = samples[k];
      const alive = track.health[tick] > 0;
      const spend = age === 0 && alive && (!!(track.moves[tick] & DASH) || jumps.has(tick));
      if (Number.isInteger(value) && value > 0 && value < 100) {
        if (spend) max = value + 1;
        else if (age === 1 || !alive) max = value;
      }
      // An over-cap relatch can precede the first confirmed full value after an item purchase.
      if (value + Number(spend) > max) max = 0;
      const state: StaminaState = { tick, value, max };
      if (age === 1) state.delayed = true;
      const end = samples[k + 1]?.tick ?? track.health.length;
      for (let t = tick; t < end; t++) {
        if (!track.health[t]) {
          state.until = t;
          break;
        }
      }
      const i = states.length - 1;
      const prev = states[i];
      states.push(state);
      if (!prev || !alive || prev.until !== undefined || prev.max !== max || prev.value >= max || (age !== 0 && age !== 1)) continue;
      const before = value + (age === 0 ? 1 : 0);
      if (before === max && (spend || age === 1)) capped.add(i);
      if (before <= prev.value || before >= max) continue;
      // Spending precedes regeneration on its own tick. A modifier can instead relatch the prior tick.
      const elapsed = tick - prev.tick - 1 + Number(!!prev.delayed);
      if (elapsed <= 0) continue;
      const period = elapsed / (before - prev.value);
      intervals[i] = period;
      if (spend && !Number.isInteger(value)) {
        const bucket = Math.round(period);
        rates.set(bucket, (rates.get(bucket) ?? 0) + 1);
      }
    }
    intervals.forEach((period, i) => {
      if ((rates.get(Math.round(period)) ?? 0) >= 2) states[i].period = period;
    });
    // A capped endpoint hides the time the last pip finished. Require the same measured rate on both sides.
    for (const i of capped) {
      let left = i - 1, right = i + 1;
      while (capped.has(left)) left--;
      while (capped.has(right)) right++;
      const period = states[left]?.period;
      if (!period || Math.round(period) !== Math.round(states[right]?.period ?? 0)) continue;
      const state = states[i];
      const elapsed = states[i + 1].tick - state.tick - 1 + Number(!!state.delayed);
      if (elapsed >= period * (state.max - state.value)) state.period = period;
    }
    return states;
  }

  return { record, finish };
}

export function staminaAt(hero: Pick<HeroTrack, 'stamina' | 'health'>, tick: number, ticksPerSample = 1) {
  if (!hero.stamina || !hero.health[Math.floor(tick / ticksPerSample)]) return;
  const state = lastAtOrBefore(hero.stamina, tick);
  if (!state?.max || state.value > state.max || (state.until !== undefined && tick >= state.until)) return;
  const { value, max, period } = state;
  if (!period) return value === max ? { value, max } : undefined;
  const elapsed = tick - state.tick + Number(!!state.delayed);
  return { value: Math.min(max, value + elapsed / period), max };
}
