import type { Entity } from '@deademx/deadlock';
import type { CModifierTableEntry } from '@deademx/deadlock/proto';

import { field } from './fastFields.ts';
import type { HeroStats } from './types.ts';

type Investment = { tick: number; value: NonNullable<HeroStats['investment']> };

export function shopInvestments() {
  // Some initial modifiers arrive before the controller's first sample. Retain only the exact pawn handle.
  const pending = new Map<number, Investment[]>();
  return (tick: number, entry: CModifierTableEntry, stats?: ReturnType<typeof heroStats>) => {
    if (stats && pending.size) {
      const early = pending.get(entry.parent);
      if (early) {
        for (const item of early) stats.invest(item);
        pending.delete(entry.parent);
      }
    }
    if (entry.modifierSubclass !== 1777455211 || entry.entryType !== 1 || entry.parent !== entry.caster ||
      !(entry.parent > 0 && entry.parent < 0xffffff) || entry.abilitySubclass !== 0 || entry.ability !== 0xffffff || entry.duration !== -1) return;
    const { float1: weapon, float2: vitality, float3: spirit } = entry;
    if (![weapon, vitality, spirit].every(n => Number.isInteger(n) && n >= 0)) return;
    const item = { tick, value: { weapon, vitality, spirit } };
    if (stats) stats.invest(item);
    else {
      const queue = pending.get(entry.parent) ?? [];
      queue.push(item);
      pending.set(entry.parent, queue);
    }
  };
}

export function inventorySlots(mask: number | undefined) {
  if (mask === undefined || !Number.isInteger(mask) || mask < 0 || mask > 14 || (mask & 1)) return;
  return 9 + Number(!!(mask & 2)) + Number(!!(mask & 4)) + Number(!!(mask & 8));
}

const levelOf = field<number>('m_PlayerDataGlobal.m_iLevel');
const pointsOf = field<number>('m_PlayerDataGlobal.m_iAPNetWorth');
const regenOf = field<number>('m_PlayerDataGlobal.m_flHealthRegen');
const upgradesOf = field<number[]>('m_PlayerDataGlobal.m_vecUpgrades');

export function heroStats() {
  const changes: (Omit<HeroStats, 'items'> & { ids: number[] })[] = [];
  const investments: Investment[] = [];
  let capacity: number | undefined;
  let candidate: number | undefined;

  function invest(item: Investment) {
    if (investments.at(-1)?.tick === item.tick) investments.pop();
    const prev = investments.at(-1)?.value;
    const { weapon, vitality, spirit } = item.value;
    if (prev && prev.weapon === weapon && prev.vitality === vitality && prev.spirit === spirit) return;
    investments.push(item);
  }

  function record(controller: Entity, tick: number, clip?: number, fraction?: number, spent?: number, slots?: number) {
    // Clip and fraction can arrive a sample apart. Require two matching readings.
    if (clip !== undefined) {
      const size = fraction && fraction > 0 && fraction <= 1 && clip > 0 ? clip / fraction : NaN;
      const rounded = Math.round(size);
      const current = Math.abs(size - rounded) < 0.01 && rounded <= 32767 ? rounded : undefined;
      if (current && current === candidate) capacity = current;
      candidate = current;
    }
    const rank = levelOf(controller), earned = pointsOf(controller), regen = regenOf(controller), ids = upgradesOf(controller) ?? [];
    if (!rank || rank < 1) return;
    const level = rank - 1;
    const abilityPoints = earned !== undefined && spent !== undefined && earned >= spent && spent >= 0
      && Number.isInteger(earned) && Number.isInteger(spent) ? earned - spent : undefined;
    const prev = changes.at(-1);
    const same = prev && prev.ids.length === ids.length && ids.every((id, i) => id === prev.ids[i]);
    if (same && level === prev.level && regen === prev.regen && capacity === prev.capacity &&
      abilityPoints === prev.abilityPoints && slots === prev.inventorySlots) return;
    if (prev?.tick === tick) changes.pop();
    changes.push({ tick, level, regen, capacity, abilityPoints, inventorySlots: slots, ids: same ? prev.ids : [...ids] });
  }

  function finish(names: Map<number, string>): HeroStats[] | undefined {
    if (!changes.length) return;
    let items: string[] = [];
    const history: HeroStats[] = [];
    let next = 0;
    for (const [i, { ids, ...stats }] of changes.entries()) {
      if (ids !== changes[i - 1]?.ids) items = ids.map((id) => names.get(id) || String(id));
      const state: HeroStats = { ...stats, items };
      history.push(state);
      if (next) state.investment = investments[next - 1].value;
      // Item lists can trail the purchase modifier by several ticks.
      const until = changes[i + 1]?.tick ?? Infinity;
      while (next < investments.length && investments[next].tick < until) {
        const { tick, value } = investments[next++];
        if (tick <= state.tick) state.investment = value;
        else history.push({ ...state, tick, investment: value });
      }
    }
    return history;
  }

  return { record, invest, finish };
}
