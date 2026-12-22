import assert from 'node:assert/strict';
import type { Entity } from '@deademx/deadlock';

import { abilityIndex } from '../src/replay/ability.ts';
import { heroStats } from '../src/replay/heroStats.ts';
import { lastAtOrBefore } from '../src/replay/timeline.ts';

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
  const history = stats.finish(names)!;
  assert.deepEqual(history.map((s) => s.tick), [2122, 2124, 3184, 4005, 5201]);
  const at = (tick: number) => lastAtOrBefore(history, tick)!;
  assert.deepEqual(at(2125), { tick: 2124, level: 0, capacity: 10, regen: 2, items: [] });
  assert.equal(at(3184).level, 1);
  assert.deepEqual(at(4004).items, []);
  assert.deepEqual(at(4005).items, ['upgrade_endurance']);
  assert.deepEqual(at(5201).items, []);
  assert.deepEqual(at(5152), { tick: 4005, level: 1, capacity: 10, regen: 6, items: ['upgrade_endurance'] });
}
