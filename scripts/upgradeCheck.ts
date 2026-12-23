import assert from 'node:assert/strict';

import { lastAtOrBefore } from '../src/replay/timeline.ts';
import type { Replay } from '../src/replay/types.ts';

export function checkUpgrades(replay: Replay) {
  let learned = 0, increases = 0, refunds = 0;
  for (const hero of replay.heroes) {
    for (const [slot, skill] of (hero.signatures ?? []).entries()) {
      const upgrades = skill?.upgrades ?? [];
      for (const [i, { tick, rank }] of upgrades.entries()) {
        assert.ok(Number.isInteger(rank) && rank >= 0 && rank <= 3);
        assert.ok(tick >= 0 && tick < replay.sampleCount * replay.ticksPerSample);
        if (!i) {
          learned++;
          continue;
        }
        const prev = upgrades[i - 1];
        assert.ok(prev.tick < tick && prev.rank !== rank);
        if (rank < prev.rank) refunds++;
        else increases++;
      }
      if (upgrades.length && hero.unlocked && (replay.matchId === '149213230' || replay.matchId === '147726071')) {
        const unlocked = hero.unlocked.findIndex(mask => !!(mask & (1 << slot)));
        assert.equal(upgrades[0].tick, unlocked * replay.ticksPerSample);
        assert.equal(upgrades[0].rank, 0);
      }
    }
  }
  function rank(heroId: number, slot: number, tick: number) {
    const skill = replay.heroes.find(h => h.heroId === heroId)?.signatures?.[slot];
    return lastAtOrBefore(skill?.upgrades ?? [], tick)?.rank;
  }
  if (replay.matchId === '149213230') {
    assert.deepEqual([learned, increases, refunds], [47, 73, 0]);
    assert.deepEqual([718, 719, 4089, 4090, 19722, 4089].map(t => rank(19, 1, t)), [undefined, 0, 0, 1, 2, 0]);
    assert.deepEqual([4061, 4062, 10360, 34460, 40994].map(t => rank(85, 0, t)), [0, 1, 2, 3, 3],
      'Solomon upgrades the primary while a trigger occupies the slot');
    assert.deepEqual([16416, 16417, 48695].map(t => rank(85, 3, t)), [undefined, 0, 3]);
  } else if (replay.matchId === '147726071') {
    assert.deepEqual([learned, increases, refunds], [48, 116, 3]);
    assert.deepEqual([7891, 7892, 7920, 7921, 8123, 8124, 7921].map(t => rank(67, 2, t)), [0, 1, 1, 0, 0, 1, 0]);
    assert.deepEqual([71105, 71143, 72225].map(t => rank(6, 3, t)), [3, 2, 3]);
    assert.deepEqual([81659, 81726].map(t => rank(65, 0, t)), [3, 2]);
    assert.deepEqual([33331, 33332, 54602].map(t => rank(20, 1, t)), [2, 3, 3], 'Ivy upgrades during a substitution');
    assert.deepEqual([0, 1, 2, 3].map(slot => rank(80, slot, 54092)), [2, 1, 0, 2], 'Silver transforms');
  }
}
