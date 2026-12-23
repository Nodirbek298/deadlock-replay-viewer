import assert from 'node:assert/strict';
import type { Entity } from '@deademx/deadlock';
import type { CModifierTableEntry } from '@deademx/deadlock/proto';

import { abilityIndex } from '../src/replay/ability.ts';
import { heroStats, inventorySlots, shopInvestments } from '../src/replay/heroStats.ts';
import { lastAtOrBefore } from '../src/replay/timeline.ts';
import type { Replay } from '../src/replay/types.ts';

export function checkHeroStats() {
  const names = abilityIndex(['upgrade_endurance']);
  const inventory: number[] = [];
  const fields: Record<string, number | number[]> = {
    'm_PlayerDataGlobal.m_vecUpgrades': inventory,
    'm_PlayerDataGlobal.m_flHealthRegen': 2,
  };
  const controller = { getField: (key: string) => fields[key] } as Entity;
  const stats = heroStats();
  stats.record(controller, 0);
  assert.equal(stats.finish(names), undefined);
  fields['m_PlayerDataGlobal.m_iLevel'] = 1;
  stats.record(controller, 2122, 4, 0.4000000059604645);
  stats.record(controller, 2124, 4, 0.4000000059604645);
  stats.record(controller, 2125);
  stats.record(controller, 2126, 4, 0.2);
  stats.record(controller, 2128, 0, 0);
  fields['m_PlayerDataGlobal.m_iLevel'] = 2;
  stats.record(controller, 3184);
  inventory.push(2829638276);
  fields['m_PlayerDataGlobal.m_flHealthRegen'] = 6;
  stats.record(controller, 4005);
  stats.record(controller, 5152, 1, 0.10000000149011612);
  inventory.pop();
  stats.record(controller, 5201);
  fields['m_PlayerDataGlobal.m_iAPNetWorth'] = 3;
  stats.record(controller, 5210, undefined, undefined, 1, inventorySlots(0));
  stats.record(controller, 5220, undefined, undefined, 3, inventorySlots(0));
  stats.record(controller, 5221, undefined, undefined, 3, inventorySlots(2));
  stats.record(controller, 5222, undefined, undefined, 4);
  assert.deepEqual([0, 2, 6, 14, 3, 16, undefined].map(inventorySlots), [9, 10, 11, 12, undefined, undefined, undefined]);
  const history = stats.finish(names)!;
  assert.deepEqual(history.map((s) => s.tick), [2122, 2124, 3184, 4005, 5201, 5210, 5220, 5221, 5222]);
  const at = (tick: number) => lastAtOrBefore(history, tick)!;
  assert.deepEqual([5209, 5210, 5220, 5221, 5222, 5210].map(tick => at(tick).abilityPoints),
    [undefined, 2, 0, 0, undefined, 2]);
  assert.equal(at(5220).items, at(5221).items, 'unlocking a flex slot does not change equipment');
  assert.deepEqual([5220, 5221, 5222, 5220].map(tick => at(tick).inventorySlots), [9, 10, undefined, 9]);
  assert.deepEqual(at(2125), { tick: 2124, level: 0, capacity: 10, abilityPoints: undefined, inventorySlots: undefined, regen: 2, items: [] });
  assert.equal(at(3184).level, 1);
  assert.deepEqual(at(4004).items, []);
  assert.deepEqual(at(4005).items, ['upgrade_endurance']);
  assert.deepEqual(at(5201).items, []);
  assert.deepEqual(at(5152), { tick: 4005, level: 1, capacity: 10, abilityPoints: undefined, inventorySlots: undefined, regen: 6, items: ['upgrade_endurance'] });

  const shop = shopInvestments();
  const early = heroStats();
  const modifier = {
    entryType: 1, parent: 12, caster: 12, modifierSubclass: 1777455211, abilitySubclass: 0, ability: 0xffffff,
    duration: -1, float1: 0, float2: 0, float3: 0,
  } as CModifierTableEntry;
  shop(2, modifier);
  early.record(controller, 1);
  early.record(controller, 3);
  shop(4, { ...modifier, caster: 99, float1: 20 }, early);
  shop(5, { ...modifier, float1: 9 }, early);
  shop(5, { ...modifier, float1: 12 }, early);
  shop(6, { ...modifier, float1: 12 }, early);
  shop(7, { ...modifier, float3: NaN }, early);
  shop(8, { ...modifier, entryType: 2 }, early);
  fields['m_PlayerDataGlobal.m_iLevel'] = 3;
  early.record(controller, 9);
  shop(9, modifier, early);
  const rows = early.finish(names)!;
  assert.deepEqual(rows.map(r => [r.tick, r.investment?.weapon]), [[1, undefined], [2, 0], [5, 12], [9, 0]]);
  assert.equal(rows[1].items, rows[2].items, 'a modifier cannot change the controller inventory');
}

export function checkInvestment(replay: Replay) {
  const first = replay.matchId === '149213230';
  if (!first && replay.matchId !== '147726071') return;
  let changes = 0;
  for (const hero of replay.heroes) {
    const history = hero.stats!;
    for (const [i, state] of history.entries()) {
      const prev = history[i - 1];
      assert.ok(!prev || state.tick > prev.tick);
      if (prev?.investment) assert.ok(state.investment);
      if (!state.investment || state.investment === prev?.investment) continue;
      assert.ok(Object.values(state.investment).every(n => Number.isInteger(n) && n >= 0));
      if (!prev?.investment) assert.deepEqual(state.investment, { weapon: 0, vitality: 0, spirit: 0 });
      changes++;
    }
  }
  assert.equal(changes, first ? 101 : 168);
  const at = (id: number, tick: number) => {
    const stats = replay.heroes.find(h => h.heroId === id)!.stats!;
    const investment = lastAtOrBefore(stats, tick)?.investment;
    return investment && [investment.weapon, investment.vitality, investment.spirit];
  };
  if (first) {
    assert.deepEqual([2, 3, 4000, 4001, 5152, 14721, 49913, 4000].map(t => at(19, t)),
      [undefined, [0, 0, 0], [0, 0, 0], [0, 9, 0], [0, 9, 0], [0, 9, 7], [0, 15, 19], [0, 0, 0]]);
    const shiv = replay.heroes.find(h => h.heroId === 19)!.stats!;
    assert.deepEqual(lastAtOrBefore(shiv, 4001)?.items, [], 'investment arrives before the controller inventory');
    assert.deepEqual(lastAtOrBefore(shiv, 4005)?.items, ['upgrade_endurance']);
  } else {
    assert.deepEqual([1, 2, 3902, 9884, 13660, 80773].map(t => at(67, t)),
      [undefined, [0, 0, 0], [9, 0, 0], [9, 9, 0], [9, 9, 7], [46, 42, 59]]);
    assert.deepEqual([30230, 30231, 30230].map(t => at(69, t)), [[12, 15, 0], [18, 12, 0], [12, 15, 0]]);
  }
}
