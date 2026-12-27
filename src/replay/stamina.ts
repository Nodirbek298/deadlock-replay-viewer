import type { Entity } from '@deademx/deadlock';
import type { CModifierTableEntry } from '@deademx/deadlock/proto';

import rules from './gameRules.json' with { type: 'json' };
import { field } from './fastFields.ts';
import { lastAtOrBefore } from './timeline.ts';
import type { HeroTrack, StaminaState } from './types.ts';

const latchTimeOf = field<number>('m_CCitadelAbilityComponent.m_ResourceStamina.m_flLatchTime');
const latchValueOf = field<number>('m_CCitadelAbilityComponent.m_ResourceStamina.m_flLatchValue');
/** Pips on top of the hero's own until the match has begun. */
const OPENING_BONUS = 100;

interface Rule {
  /** Pips of capacity. A list holds one value per ability rank, or the two ends of the time in `minutes`. */
  max?: number | number[];
  percent?: number | number[];
  /** Pips per second. */
  extra?: number | number[];
  paused?: boolean;
  /** Match time over which the effect grows, fixed when it begins. */
  minutes?: number[];
}

const MODIFIERS: Record<number, Rule> = {
  ...rules.stamina,
  // modifier_citadel_in_fountain. The game's files leave this bonus out, but every recorded refill there has it.
  1537481987: { percent: 150 },
};

interface StaminaEffect {
  tick: number;
  until: number;
  serial: number;
  rank: number;
  rule: Rule;
}

/** Collects the modifiers that change stamina, by the handle of the hero they are on. */
export function staminaEffects() {
  const byHero = new Map<number, StaminaEffect[]>();
  const live = new Map<number, StaminaEffect>();

  function record(tick: number, entry: CModifierTableEntry, slot: number, tickRate: number, rank: () => number) {
    const { entryType, serialNumber: serial, parent, duration } = entry;
    let effect = live.get(slot);
    if (effect && (entryType === 2 || effect.serial !== serial)) {
      effect.until = Math.min(effect.until, tick);
      live.delete(slot);
      effect = undefined;
    }
    const rule = MODIFIERS[entry.modifierSubclass];
    if (entryType !== 1 || !rule) return;
    if (!effect) {
      effect = { tick, until: Infinity, serial, rank: Math.max(0, rank()), rule };
      live.set(slot, effect);
      const effects = byHero.get(parent);
      if (effects) effects.push(effect);
      else byHero.set(parent, [effect]);
    }
    effect.until = duration > 0 ? tick + Math.round(duration * tickRate) : Infinity;
  }

  return { record, on: (hero: number) => byHero.get(hero) ?? [] };
}

function valueAt(value: number | number[] = 0, level: number) {
  if (!Array.isArray(value)) return value;
  const from = value[Math.floor(level)];
  return from + (value[Math.ceil(level)] - from) * (level % 1);
}

/** The game sends a hero's stamina only when it or its rate changes. In between it refills evenly. */
export function staminaTrack() {
  const latches: { tick: number; value: number; since: number }[] = [];
  let lastTime: number | undefined;
  let hero = -1;

  function record(pawn: Entity, tick: number, now: number, interval: number) {
    hero = pawn.handle;
    const time = latchTimeOf(pawn);
    const value = latchValueOf(pawn);
    if (time === undefined || value === undefined || !(interval > 0) || !Number.isFinite(time + value) || value < 0) return;
    if (time === lastTime && value === latches.at(-1)?.value) return;
    lastTime = time;
    latches.push({ tick, value, since: tick - Math.round((now - time) / interval) });
  }

  function finish(heroId: number, effects: Pick<ReturnType<typeof staminaEffects>, 'on'>, clock: ArrayLike<number>, tickRate: number): StaminaState[] | undefined {
    const base = (rules.heroes as Record<string, { stamina: number; regen: number }>)[heroId];
    if (!base || !latches.length) return;
    return latches.map(({ tick, value: latched, since }) => {
      let max = base.stamina;
      let regen = base.regen;
      let extra = 0;
      let bonus = 1;
      let penalty = 1;
      for (const { tick: from, until, rank, rule } of effects.on(hero)) {
        if (tick < from || tick >= until) continue;
        const [first, last] = rule.minutes ?? [];
        const level = rule.minutes ? Math.max(0, Math.min(1, (clock[from] / 60 - first) / (last - first))) : rank;
        max += Math.floor(valueAt(rule.max, level));
        extra += valueAt(rule.extra, level);
        const percent = valueAt(rule.percent, level) / 100;
        if (percent > 0) bonus *= 1 - percent;
        else penalty *= 1 + percent;
        if (rule.paused) regen = 0;
      }
      const value = latched >= OPENING_BONUS ? latched - OPENING_BONUS : latched;
      return {
        tick, value, since,
        // Bonuses diminish each other, and so do penalties.
        rate: (regen + extra) * (1 - bonus + penalty) / tickRate,
        // Some abilities give pips beyond the capacity.
        max: Math.max(max, Math.floor(value)),
      };
    });
  }

  return { record, finish };
}

export function staminaAt(hero: Pick<HeroTrack, 'stamina' | 'health'>, tick: number, ticksPerSample = 1) {
  if (!hero.stamina || !hero.health[Math.floor(tick / ticksPerSample)]) return;
  const state = lastAtOrBefore(hero.stamina, tick);
  if (!state) return;
  const { value, since, max, rate } = state;
  return { value: Math.max(0, Math.min(max, value + (tick - since) * rate)), max };
}
