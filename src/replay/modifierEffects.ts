import type { CModifierTableEntry } from '@deademx/deadlock/proto';
import { abilityId } from './ability.ts';
import { recordChange } from './playerState.ts';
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

// These records describe item targets, including buffs with no world particle.
const inventory = new Set<number>();
function item(modifier: number, ability: string, target: Definition['target'] = 'other') {
  define(modifier, ability, target);
  inventory.add(modifier);
}

item(3331141240, 'upgrade_withering_whip');
item(2979051684, 'upgrade_greater_withering_whip');
item(3691658781, 'upgrade_containment');
item(3118233839, 'upgrade_cold_front');
item(3551149514, 'upgrade_capacitor');
item(823110131, 'upgrade_thermal_detonator');
item(2287179908, 'upgrade_guardian_ward', 'either');
item(3030632715, 'upgrade_divine_barrier', 'either');
item(1392763577, 'upgrade_dps_aura', 'either');
item(873756399, 'upgrade_grit', 'self');
item(1589823212, 'upgrade_warp_stone', 'self');
item(3270398928, 'upgrade_non_player_bonus_sacrifice', 'self');
item(2579682460, 'upgrade_rocket_booster', 'self');
item(475859007, 'upgrade_fury_trance', 'self');
item(3901908316, 'upgrade_fleetfoot_boots', 'self');
item(1099783081, 'upgrade_reduce_debuff_duration', 'self');
item(2853479408, 'upgrade_return_fire', 'self');
item(1806155542, 'upgrade_self_bubble', 'self');
item(1951282741, 'upgrade_self_bubble', 'self');

item(3022419781, 'upgrade_acolytes_glove');
item(88243082, 'upgrade_close_quarter_combat');
item(4266320853, 'upgrade_headshot_booster2');
item(2663763460, 'upgrade_healbane');
item(3611006813, 'upgrade_hollow_point_rounds');
item(2958748599, 'upgrade_inhibitor');
item(777291388, 'upgrade_juggernaut');
item(2547752631, 'upgrade_magic_slow');
item(63901299, 'upgrade_suppressor');
item(2216747834, 'upgrade_tech_defense_shredders');
item(1416001973, 'upgrade_weapon_backstabber');
item(2874504660, 'upgrade_weighted_shots');
item(2900620873, 'upgrade_active_reload', 'self');
item(1162457243, 'upgrade_arcane_surge', 'self');
item(752477467, 'upgrade_burst_fire', 'self');
item(3903891080, 'upgrade_counterspell', 'self');
item(3054868952, 'upgrade_ethereal_bullets', 'self');
item(1551086536, 'upgrade_kinetic_sash', 'self');
item(455432195, 'upgrade_melee_rebuttal', 'self');
item(4127390711, 'upgrade_mystic_regeneration', 'self');
item(3240332519, 'upgrade_quick_silver', 'self');
item(3110906041, 'upgrade_resonant_healing', 'self');
item(339989942, 'upgrade_tech_overflow', 'self');
item(87610371, 'upgrade_veil_walker', 'self');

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
  const modifiers: ModifierEffect[] = [];
  const itemModifiers: ModifierEffect[] = [];

  function close(current: Live, tick: number) {
    const { effect, entry, slot } = current;
    slots.delete(slot);
    live.delete(key(entry));
    if (tick <= effect.tick) return;
    effect.end = tick;
    if (effect.stacks?.at(-1)?.tick === tick) effect.stacks.pop();
    if (effect.expires?.at(-1)?.tick === tick) effect.expires.pop();
    if (effect.armor?.at(-1)?.tick === tick) effect.armor.pop();
    (inventory.has(entry.modifierSubclass) ? itemModifiers : modifiers).push(effect);
  }

  function record(tick: number, to: number, entry: CModifierTableEntry, slot: number, from: number, serverTick?: number, tickRate?: number) {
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
    // A second hero can refresh the same debuff without changing its serial.
    if (current && inventory.has(entry.modifierSubclass) && current.entry.modifierSubclass === entry.modifierSubclass &&
      current.effect.to === to && current.effect.from !== from && current.entry.caster !== entry.caster &&
      current.entry.ability !== entry.ability && entry.lastAppliedTime > current.entry.lastAppliedTime) {
      close(current, tick);
      current = undefined;
    }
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
      current.entry = entry;
      if (current.slot !== slot) {
        slots.delete(current.slot);
        current.slot = slot;
        slots.set(slot, current);
      }
    }
    const { effect } = current;
    if (def.ability.startsWith('upgrade_') && serverTick !== undefined && tickRate) {
      // The removal tick would reveal later refreshes or a cleanse when seeking back.
      const until = entry.inAuraRange ? 0 : Math.round(tick + (entry.lastAppliedTime + entry.duration) * tickRate - serverTick);
      if (Number.isFinite(until)) {
        const last = effect.expires?.at(-1);
        if (last?.tick === tick) last.value = until;
        else recordChange(effect.expires ??= [], tick, until);
      }
    }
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
    const byTick = (a: ModifierEffect, b: ModifierEffect) => a.tick - b.tick;
    return { modifiers: modifiers.sort(byTick), itemModifiers: itemModifiers.sort(byTick) };
  }

  return { record, finish };
}
