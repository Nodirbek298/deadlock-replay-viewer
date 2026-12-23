import assert from 'node:assert/strict';
import type { CModifierTableEntry } from '@deademx/deadlock/proto';

import { abilityId } from '../src/replay/ability.ts';
import { modifierEffects } from '../src/replay/modifierEffects.ts';
import { lastAtOrBefore } from '../src/replay/timeline.ts';
import type { Replay } from '../src/replay/types.ts';

function checkSlots() {
  const effects = modifierEffects();
  const bomb = {
    entryType: 1, parent: 12, caster: 34, ability: 56, serialNumber: 10, modifierSubclass: 214893645,
    abilitySubclass: abilityId('citadel_ability_sticky_bomb'), duration: 3.5, stackCount: 0,
  } as CModifierTableEntry;
  effects.record(1, 1, { ...bomb, abilitySubclass: abilityId('ability_afterburn') }, 2, 0);
  effects.record(2, 1, { ...bomb, caster: bomb.parent }, 2, 0);
  effects.record(3, 1, { ...bomb, ability: 0xffffff }, 2, 0);
  effects.record(4, 1, bomb, 2, 0);
  effects.record(6, 1, bomb, 2, 0);
  effects.record(7, -1, { ...bomb, entryType: 2, parent: 99 }, 3, -1);
  effects.record(8, -1, { ...bomb, serialNumber: 11, modifierSubclass: 0 }, 2, -1);
  effects.record(8, 1, { ...bomb, serialNumber: 12 }, 4, 0);
  effects.record(8, 1, { ...bomb, serialNumber: 12, entryType: 2 }, 4, -1);
  effects.record(10, 1, { ...bomb, serialNumber: 13 }, 4, 0);
  assert.deepEqual(effects.finish(12).map(e => [e.tick, e.end]), [[4, 8], [10, 12]]);

  const armor = modifierEffects();
  const start = { ...bomb, caster: bomb.parent, modifierSubclass: 1002816744,
    abilitySubclass: abilityId('ability_ratking_ratarmor'), float1: 50, float2: 50, stackCount: 7 };
  armor.record(1, 1, { ...start, caster: 34 }, 0, 0);
  armor.record(2, 1, { ...start, float2: 0 }, 0, 1);
  armor.record(3, 1, { ...start, float1: 51 }, 0, 1);
  armor.record(4, 1, start, 0, 1);
  armor.record(5, 1, { ...start, float1: 8 }, 0, 1);
  armor.record(5, 1, { ...start, float1: 0, stackCount: 0 }, 0, 1);
  armor.record(6, -1, { ...start, entryType: 2 }, 0, -1);
  const result = armor.finish(9);
  assert.deepEqual(result.map(e => [e.tick, e.end]), [[4, 6]]);
  assert.deepEqual(result[0].armor, [{ tick: 4, remaining: 50, max: 50 }, { tick: 5, remaining: 0, max: 50 }]);
}

export function checkModifiers(replay: Replay) {
  checkSlots();
  const { heroes, modifiers = [], statuses = [] } = replay;
  for (const [i, e] of modifiers.entries()) {
    assert.ok(heroes[e.from] && heroes[e.to] && e.tick < e.end && e.end <= replay.sampleCount * replay.ticksPerSample);
    assert.ok(!i || modifiers[i - 1].tick <= e.tick);
    assert.ok(!statuses.some(s => s.ability === e.ability && s.from === e.from && s.to === e.to && s.tick < e.end && s.end > e.tick));
    for (const [j, s] of (e.stacks ?? []).entries()) {
      assert.ok(s.tick >= e.tick && s.tick < e.end && s.count >= 0);
      if (j) assert.ok(e.stacks![j - 1].tick < s.tick && e.stacks![j - 1].count !== s.count);
    }
  }
  const first = replay.matchId === '149213230';
  if (!first && replay.matchId !== '147726071') return;
  assert.deepEqual([modifiers.length, modifiers.filter(e => e.from === e.to).length,
    modifiers.filter(e => e.stacks).length, modifiers.flatMap(e => e.stacks ?? []).length],
  first ? [110, 43, 22, 72] : [144, 21, 32, 75]);
  const at = (tick: number, ability: string) => modifiers.find(e => e.tick === tick && e.ability === ability)!;
  const interval = (tick: number, ability: string) => {
    const e = at(tick, ability);
    return [heroes[e.from].heroId, heroes[e.to].heroId, e.end];
  };
  if (first) {
    const armor = modifiers.filter(e => e.armor);
    assert.deepEqual([armor.length, armor.flatMap(e => e.armor!).length], [14, 99]);
    for (const e of armor) {
      assert.ok(e.ability === 'ability_ratking_ratarmor' && e.from === e.to && heroes[e.to].heroId === 84);
      for (const [i, point] of e.armor!.entries()) {
        assert.ok(point.tick < e.end && (i ? point.tick > e.armor![i - 1].tick : point.tick === e.tick));
        const before = i ? e.armor![i - 1].remaining : point.max;
        const blocked = (replay.absorptions ?? []).filter(b => b.tick === point.tick && b.victim === e.to)
          .reduce((total, b) => total + b.amount, 0);
        assert.ok(Math.abs(before - point.remaining - blocked) < 0.001, 'only the actual absorbed amount reduces Rat Armor');
      }
    }
    const read = (tick: number) => {
      const e = armor.find(event => event.tick <= tick && tick < event.end);
      if (!e) return;
      const a = lastAtOrBefore(e.armor!, tick)!;
      return [Number(a.remaining.toFixed(2)), Number(a.max.toFixed(2)), lastAtOrBefore(e.stacks!, tick)?.count];
    };
    assert.deepEqual([5067, 5068, 5070, 5659, 5708, 25823, 25837, 5068].map(read),
      [undefined, [121.8, 121.8, 7], [119.33, 121.8, 7], [16.34, 121.8, 1], undefined, [4.01, 217.5, 1], undefined, [121.8, 121.8, 7]]);
    assert.deepEqual(interval(1382, 'citadel_ability_sticky_bomb'), [15, 25, 1606]);
    assert.deepEqual(interval(5049, 'citadel_ability_sticky_bomb'), [15, 25, 5273], 'slot replacement ends the bomb');
    assert.deepEqual(interval(7930, 'ability_flame_dash'), [1, 1, 8122]);
    assert.deepEqual(interval(11253, 'ability_flame_dash'), [1, 86, 11352], 'refresh extends the same burn');
    assert.deepEqual(interval(23153, 'ability_afterburn'), [1, 4, 23536]);
    assert.deepEqual(interval(24910, 'citadel_ability_storm_cloud'), [2, 2, 25358]);
    const lock = modifiers.filter(e => e.ability === 'ability_warden_lock_down');
    assert.deepEqual(lock.slice(0, 3).map(e => [e.tick, e.end, e.phase]),
      [[11219, 11399, 'warning'], [11399, 11511, 'immobilized'], [14150, 14259, 'warning']]);
    assert.equal(lock.filter(e => e.phase === 'immobilized').length, 6);
  } else {
    assert.deepEqual(interval(2386, 'ability_doorman_bomb'), [69, 10, 2642]);
    assert.deepEqual(interval(3203, 'ability_bookworm_knightbarrier'), [67, 67, 3523]);
    assert.deepEqual(interval(6678, 'ability_priest_flashbang'), [65, 79, 6902]);
    assert.deepEqual(interval(12706, 'mirage_fire_beetles'), [52, 69, 13026]);
    assert.deepEqual(interval(71941, 'upgrade_toxic_bullets'), [52, 8, 72596]);
    assert.deepEqual(interval(75412, 'upgrade_spirit_burn'), [50, 80, 75665]);
    const pulses = modifiers.filter(e => e.tick === 80986 && e.ability === 'citadel_ability_chrono_pulse_grenade');
    assert.deepEqual(pulses.map(e => [heroes[e.to].heroId, e.end, e.stacks?.length]).sort((a, b) => a[0]! - b[0]!),
      [[6, 81721, 7], [8, 81554, 4], [79, 81104, 3]], 'one grenade has independent targets and expiry times');
    const pulse = pulses.find(e => heroes[e.to].heroId === 6)!;
    assert.deepEqual([80985, 80986, 81293, 81294, 81038].map(t => lastAtOrBefore(pulse.stacks!, t)?.count),
      [undefined, 1, 6, 7, 2], 'rewind restores the recorded stack count');
  }
}
