import assert from 'node:assert/strict';

import { abilityId } from '../src/replay/ability.ts';
import { chargeAt, lastAtOrBefore } from '../src/replay/timeline.ts';
import type { Replay } from '../src/replay/types.ts';

export function checkCharges(replay: Replay) {
  const partial = { charges: { 1: [
    { tick: 10, count: 1, ready: 20, duration: 15 },
    { tick: 20, count: 2, capacity: 2, ready: 20, duration: 0 },
  ] } };
  assert.equal(chargeAt(partial, 1, 20)?.capacity, 2);
  assert.equal(chargeAt(partial, 1, 19)?.capacity, undefined, 'a future full count cannot fill a gap on rewind');
  let skills = 0, spent = 0, empty = 0;
  for (const [index, hero] of replay.heroes.entries()) {
    for (const [key, history] of Object.entries(hero.charges ?? {})) {
      const id = Number(key);
      skills++;
      assert.ok(history.length && history.some(s => s.count > 1 || s.duration > 0));
      assert.equal(chargeAt(hero, id, history[0].tick - 1), undefined);
      for (const [i, state] of history.entries()) {
        assert.ok(!i || state.tick > history[i - 1].tick);
        assert.ok(Number.isInteger(state.count) && state.count >= 0);
        if (state.capacity !== undefined) assert.ok(Number.isInteger(state.capacity) && state.capacity >= state.count);
        assert.ok(Number.isFinite(state.ready) && state.ready >= state.tick);
        assert.ok(Number.isFinite(state.duration) && state.duration >= 0);
        if (i && state.count < history[i - 1].count) {
          spent++;
          if (!state.count) empty++;
          if (replay.matchId === '149213230' || replay.matchId === '147726071') {
            assert.ok(replay.casts.some(cast => cast.hero === index && cast.tick === state.tick && abilityId(cast.ability) === id),
              'charge spent at the recorded cast tick ' + state.tick);
          }
        }
      }
    }
  }
  if (replay.matchId === '149213230') {
    assert.deepEqual([skills, spent, empty], [7, 130, 82]);
    const shiv = replay.heroes.find(h => h.heroId === 19)!;
    const id = abilityId('citadel_ability_shiv_dagger');
    const at = (tick: number) => chargeAt(shiv, id, tick);
    assert.equal(at(7929), undefined);
    assert.deepEqual(at(7930), { count: 2, capacity: 2, remaining: 0, duration: 0 });
    assert.deepEqual(at(8016), { count: 1, capacity: 2, remaining: 1024, duration: 1024 });
    assert.equal(lastAtOrBefore(shiv.cooldowns![id], 8016)?.ready, 8144, 'cast lock ends before the next charge');
    assert.deepEqual(at(8564), { count: 0, capacity: 2, remaining: 476, duration: 1024 });
    assert.deepEqual(at(9040), { count: 1, capacity: 2, remaining: 1024, duration: 1024 });
    assert.equal(at(9423)?.count, 0, 'odd tick depletion');
    assert.equal(lastAtOrBefore(shiv.cooldowns![id], 9423)?.ready, 10064);
    assert.deepEqual(at(14721), { count: 2, capacity: 3, remaining: 324, duration: 1024 });
    assert.equal(at(15045)?.count, 3, 'bonus charge preserves the pending refill');
    assert.equal(at(43486)?.count, 5);
    assert.equal(at(9422)?.count, 1, 'rewind before depletion');
    assert.deepEqual([14720, 14721, 39523, 39524, 43486, 8016].map(tick => at(tick)?.capacity),
      [2, 3, 3, 5, 5, 2], 'rank and item grants can change capacity during a refill');
    const violet = replay.heroes.find(h => h.heroId === 86)!;
    assert.equal(chargeAt(violet, abilityId('ability_artist_homingbrush'), 13796)?.capacity, 2, 'an accelerated refill adds no slots');
  }
  if (replay.matchId === '147726071') {
    assert.deepEqual([skills, spent, empty], [8, 302, 170]);
    const mcginnis = replay.heroes.find(h => h.heroId === 8)!;
    const sentry = abilityId('citadel_ability_shieldedsentry');
    assert.equal(chargeAt(mcginnis, sentry, 2824)?.count, 0);
    assert.equal(chargeAt(mcginnis, sentry, 3976)?.count, 1);
    assert.equal(chargeAt(mcginnis, sentry, 13147)?.count, 3);
    assert.deepEqual([2824, 3976, 13147, 13146].map(tick => chargeAt(mcginnis, sentry, tick)?.capacity), [1, 1, 3, 1]);
    const billy = replay.heroes.find(h => h.heroId === 72)!;
    assert.deepEqual([19037, 34800, 35557, 43807, 19037].map(tick => chargeAt(billy, abilityId('ability_punkgoat_ult'), tick)?.capacity),
      [1, 1, 2, 2, 1], 'a refunded use can leave the recharge clock running without adding a slot');
    const venator = replay.heroes.find(h => h.heroId === 65)!;
    assert.equal(chargeAt(venator, abilityId('ability_priest_flashbang'), 81659), undefined, 'rank undo is not a charge');
    const pocket = replay.heroes.find(h => h.heroId === 50)!;
    assert.equal(chargeAt(pocket, abilityId('synth_plasma_flux_trigger'), 4128), undefined);
  }
}
