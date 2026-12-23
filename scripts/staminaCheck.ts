import assert from 'node:assert/strict';
import type { Entity } from '@deademx/deadlock';

import { staminaAt, staminaTrack } from '../src/replay/stamina.ts';
import { DASH } from '../src/replay/types.ts';
import type { Replay } from '../src/replay/types.ts';

function checkGaps() {
  const tracker = staminaTrack();
  const health = new Array(64).fill(100);
  const moves = new Array(64).fill(0);
  health.fill(0, 32, 42);
  for (const [tick, value] of [[0, 103], [1, 3], [4, 2], [11, 1.75], [18, 1.5], [31, 3], [47, 2], [53, 1.25]]) {
    const pawn = { getField: (field: string) => field.endsWith('Time') ? tick / 64 : value } as Entity;
    tracker.record(pawn, tick, tick / 64, 1 / 64);
    if (value < 3) moves[tick] = DASH;
  }
  const stamina = tracker.finish({ health, moves, airJumps: [] });
  const hero = { health: Uint16Array.from(health.filter((_, i) => i % 2 === 0)), stamina };
  const at = (tick: number) => staminaAt(hero, tick, 2);
  assert.equal(staminaAt({ ...hero, stamina: [{ tick: 0, value: 0, max: 0 }] }, 0), undefined, 'unknown capacity');
  assert.equal(at(0), undefined, 'temporary spawn bonus');
  assert.equal(at(7)?.value, 2.375);
  assert.equal(at(31)?.value, 3);
  assert.equal(at(32), undefined, 'dead');
  assert.equal(at(42), undefined, 'a pre-death reading cannot bridge an unknown respawn');
  assert.equal(at(47), undefined, 'one unsupported refill interval must not flash on screen');
  assert.equal(at(7)?.value, 2.375, 'rewind');
}

export function checkStamina(replay: Replay) {
  checkGaps();
  const first = replay.matchId === '149213230';
  if (!first && replay.matchId !== '147726071') return;
  for (const hero of replay.heroes) {
    const states = hero.stamina;
    assert.ok(states?.length);
    for (const [i, s] of states.entries()) {
      assert.ok(!i || s.tick > states[i - 1].tick);
      assert.ok(s.max < 100 && s.value >= 0);
      if (s.period !== undefined) assert.ok(Number.isFinite(s.period) && s.period > 0);
    }
  }
  const hero = replay.heroes.find(h => h.heroId === (first ? 19 : 67))!;
  const at = (tick: number) => staminaAt(hero, tick, replay.ticksPerSample);
  const jump = first ? 23198 : 6915;
  assert.ok(hero.airJumps?.includes(jump));
  assert.ok(Math.abs(at(jump - 1)!.value - at(jump)!.value - 1) < 0.0001);
  if (first) {
    assert.equal(at(617), undefined);
    assert.deepEqual(at(1037), { value: 3, max: 3 });
    assert.ok(Math.abs(at(1306)!.value - (2 + 26 / 384)) < 0.0001, 'dash cancellation does not spend stamina twice');
    assert.ok(Math.abs(at(2125)!.value - 2.015625) < 0.0001);
    assert.ok(Math.abs(at(5152)!.value - 1.453134) < 0.0001);
    assert.equal(at(31521), undefined);
    assert.deepEqual(at(1037), { value: 3, max: 3 });
  } else {
    assert.equal(at(7550), undefined);
    assert.equal(at(6717)!.max, 3);
    assert.equal(at(40016)!.max, 4);
    assert.ok(Math.abs(at(6817)!.value - (2 + 100 / 288)) < 0.0001);
    assert.ok(Math.abs(at(40036)!.value - (3 + 20 / 257.143)) < 0.0001);
    assert.equal(at(6717)!.max, 3);
  }
}
