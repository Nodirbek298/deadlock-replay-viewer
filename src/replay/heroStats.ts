import type { Entity } from '@deademx/deadlock';

import type { HeroStats } from './types.ts';

export function heroStats() {
  const changes: (Omit<HeroStats, 'items'> & { ids: number[] })[] = [];
  let capacity: number | undefined;
  let candidate: number | undefined;

  function record(controller: Entity, tick: number, clip?: number, fraction?: number) {
    // Clip and fraction can arrive a sample apart. Require two matching readings.
    if (clip !== undefined) {
      const size = fraction && fraction > 0 && fraction <= 1 && clip > 0 ? clip / fraction : NaN;
      const rounded = Math.round(size);
      const current = Math.abs(size - rounded) < 0.01 && rounded <= 32767 ? rounded : undefined;
      if (current && current === candidate) capacity = current;
      candidate = current;
    }
    const rank = controller.getField<number>('m_PlayerDataGlobal.m_iLevel');
    if (!rank || rank < 1) return;
    const level = rank - 1;
    const regen = controller.getField<number>('m_PlayerDataGlobal.m_flHealthRegen');
    const ids = controller.getField<number[]>('m_PlayerDataGlobal.m_vecUpgrades') ?? [];
    const prev = changes.at(-1);
    const same = prev && prev.ids.length === ids.length && ids.every((id, i) => id === prev.ids[i]);
    if (same && level === prev.level && regen === prev.regen && capacity === prev.capacity) return;
    if (prev?.tick === tick) changes.pop();
    changes.push({ tick, level, regen, capacity, ids: same ? prev.ids : [...ids] });
  }

  function finish(names: Map<number, string>): HeroStats[] | undefined {
    if (!changes.length) return;
    let items: string[] = [];
    return changes.map(({ ids, ...stats }, i) => {
      if (ids !== changes[i - 1]?.ids) items = ids.map((id) => names.get(id) || String(id));
      return { ...stats, items };
    });
  }

  return { record, finish };
}
