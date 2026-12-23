import type { CModifierTableEntry } from '@deademx/deadlock/proto';
import { abilityId } from './ability.ts';
import type { ModifierEffect } from './types.ts';

interface Definition {
  ability: string;
  id: number;
  target: 'self' | 'other' | 'either';
  phase?: ModifierEffect['phase'];
}

const RAT_ARMOR = 1002816744;
const effects = new Map<number, Definition>();
function define(modifier: number, ability: string, target: Definition['target'] = 'other', phase?: Definition['phase']) {
  effects.set(modifier, { ability, id: abilityId(ability), target, phase });
}

define(214893645, 'citadel_ability_sticky_bomb');
define(2607226079, 'ability_warden_lock_down', 'other', 'warning');
define(2930215222, 'ability_warden_lock_down', 'other', 'immobilized');
define(2197463316, 'ability_afterburn');
define(1200345390, 'ability_flame_dash');
define(2954417822, 'ability_flame_dash', 'self');
define(706772859, 'citadel_ability_storm_cloud', 'self');
define(1461026201, 'upgrade_toxic_bullets');
define(4190723746, 'mirage_fire_beetles');
define(1808501750, 'citadel_ability_chrono_pulse_grenade');
define(1340314815, 'upgrade_spirit_burn');
define(1470911326, 'ability_priest_flashbang');
define(1094202160, 'ability_doorman_bomb');
define(1397769555, 'ability_bookworm_knightbarrier', 'either');
define(RAT_ARMOR, 'ability_ratking_ratarmor', 'self');

interface Live {
  slot: number;
  entry: CModifierTableEntry;
  effect: ModifierEffect;
}

const key = (entry: CModifierTableEntry) => entry.parent + ':' + entry.serialNumber;
const validHandle = (handle: number) => Number.isInteger(handle) && handle > 0 && handle < 0xffffff;

export function modifierEffects() {
  const live = new Map<string, Live>();
  const slots = new Map<number, Live>();
  const intervals: ModifierEffect[] = [];

  function close(current: Live, tick: number) {
    const { effect, entry, slot } = current;
    slots.delete(slot);
    live.delete(key(entry));
    if (tick <= effect.tick) return;
    effect.end = tick;
    if (effect.stacks?.at(-1)?.tick === tick) effect.stacks.pop();
    if (effect.armor?.at(-1)?.tick === tick) effect.armor.pop();
    intervals.push(effect);
  }

  function record(tick: number, to: number, entry: CModifierTableEntry, slot: number, from: number) {
    if (entry.entryType === 2) {
      const current = live.get(key(entry));
      if (current) close(current, tick);
      return;
    }
    if (entry.entryType !== 1) return;
    // A new serial can overwrite a slot without a removal packet.
    const previous = slots.get(slot);
    if (previous && key(previous.entry) !== key(entry)) close(previous, tick);
    const def = effects.get(entry.modifierSubclass);
    if (!def || entry.abilitySubclass !== def.id || !(entry.duration > 0) || from < 0 || to < 0) return;
    if (!validHandle(entry.caster) || !validHandle(entry.parent) || !validHandle(entry.ability)) return;
    if ((entry.parent === entry.caster) !== (from === to) || (def.target !== 'either' && (def.target === 'self') !== (from === to))) return;
    const armor = entry.modifierSubclass === RAT_ARMOR;
    const { float1: remaining, float2: max } = entry;
    if (armor && !(Number.isFinite(max) && max > 0 && remaining >= 0 && remaining <= max)) return;

    const id = key(entry);
    let current = live.get(id);
    if (!current) {
      const effect: ModifierEffect = { tick, end: tick, from, to, ability: def.ability };
      if (def.phase) effect.phase = def.phase;
      current = { slot, entry, effect };
      live.set(id, current);
      slots.set(slot, current);
    } else {
      const original = current.entry;
      if (original.modifierSubclass !== entry.modifierSubclass || original.caster !== entry.caster ||
        original.ability !== entry.ability || current.effect.from !== from || current.effect.to !== to) return;
      if (current.slot !== slot) {
        slots.delete(current.slot);
        current.slot = slot;
        slots.set(slot, current);
      }
    }
    const { effect } = current;
    if (armor) {
      const last = effect.armor?.at(-1);
      if (last?.tick === tick) Object.assign(last, { remaining, max });
      else if (last?.remaining !== remaining || last.max !== max) (effect.armor ??= []).push({ tick, remaining, max });
    }
    const count = entry.stackCount;
    if (!Number.isInteger(count) || count < 0 || (!count && !effect.stacks)) return;
    const last = effect.stacks?.at(-1);
    if (last?.count === count) return;
    if (last?.tick === tick) last.count = count;
    else (effect.stacks ??= []).push({ tick, count });
  }

  function finish(endTick: number) {
    for (const current of live.values()) close(current, endTick);
    return intervals.sort((a, b) => a.tick - b.tick);
  }

  return { record, finish };
}
