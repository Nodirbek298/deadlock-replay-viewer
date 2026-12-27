import type { CModifierTableEntry } from '@deademx/deadlock/proto';

import { abilityId } from './ability.ts';
import type { Stance } from './types.ts';

// The name of a modifier inside an ability is hashed together with the ability's.
const KNOCKDOWNS = new Set([
  'modifier_citadel_knockdown',
  'modifier_citadel_catapult_damage_watcher/modifier_citadel_catapult_damage_stun',
  'upgrade_ultimate_burst/modifier_stun',
  'upgrade_mystical_piano/modifier_stun',
].map(abilityId));
const PARRIED = abilityId('citadel_ability_melee_parry/modifier_citadel_parried_stun');
const TETHERED = abilityId('ability_artist_tether/stunned');
const BOOSTED = abilityId('citadel_ability_zipline_boost/modifier_zipline_boost');

function kindOf({ modifierSubclass, duration }: CModifierTableEntry): Stance['kind'] | undefined {
  if (modifierSubclass === BOOSTED) return 'boosted';
  if (modifierSubclass === TETHERED) return 'frozen';
  if (modifierSubclass === PARRIED) return 'medium';
  if (!KNOCKDOWNS.has(modifierSubclass)) return;
  // The game's own limits, in seconds. A toss has no duration until its victim lands, and counts as short.
  return duration >= 1.75 ? 'large' : duration >= 1.01 ? 'medium' : 'small';
}

// Death lifts a stun this many seconds before the health is gone, at most.
const DYING = 0.1;

interface Live {
  slot: number;
  hero: number;
  stance: Stance;
  tick: number;
  duration: number;
}

/** Follows the modifiers that change how the whole body moves: knockdowns, a freeze and the zipline boost. */
export function bodyStances() {
  const live = new Map<string, Live>();
  const slots = new Map<number, string>();
  const closed: Live[] = [];

  function close(key: string, tick: number) {
    const current = live.get(key);
    if (!current) return;
    live.delete(key);
    slots.delete(current.slot);
    current.stance.end = tick;
    if (tick > current.stance.start) closed.push(current);
  }

  function record(tick: number, hero: number, entry: CModifierTableEntry, slot: number) {
    const key = entry.parent + ':' + entry.serialNumber;
    const previous = slots.get(slot);
    if (entry.entryType === 2 || (previous && previous !== key)) close(entry.entryType === 2 ? key : previous!, tick);
    if (entry.entryType !== 1 || hero < 0) return;
    const kind = kindOf(entry);
    if (!kind) return;
    const current = live.get(key);
    if (current?.stance.kind === kind) {
      if (entry.duration !== current.duration) Object.assign(current, { tick, duration: entry.duration });
      return;
    }
    if (current) close(key, tick);
    live.set(key, { slot, hero, tick, duration: entry.duration, stance: { kind, start: tick, end: tick } });
    slots.set(slot, key);
  }

  /** Splits what was recorded by hero, given the health of each of them at every tick. */
  function finish(endTick: number, tickRate: number, health: number[][]) {
    for (const key of [...live.keys()]) close(key, endTick);
    const stances = health.map(() => [] as Stance[]);
    for (const { hero, tick, duration, stance } of closed) {
      if (duration > 0) {
        const due = tick + Math.ceil(duration * tickRate);
        if (stance.end < due) {
          stance.due = due;
          const died = health[hero].indexOf(0, stance.end);
          if (died >= 0 && died < stance.end + DYING * tickRate) stance.end = died;
        } else stance.end = due;
      }
      stances[hero].push(stance);
    }
    for (const list of stances) list.sort((a, b) => a.start - b.start);
    return stances;
  }

  return { record, finish };
}
