import assert from 'node:assert/strict';
import type { Entity } from '@deademx/deadlock';

import { airJumpDetector } from '../src/replay/deadem.ts';

export function checkAirJumps() {
  const detect = airJumpDetector();
  function at(sample: number, executed: number, air: number, walls: number | undefined, handle = 1) {
    const fields: Record<string, number | undefined> = {
      m_nExecutedAirJumpCount: executed,
      m_nConsecutiveAirJumps: air,
      m_nConsecutiveWallJumps: walls,
    };
    return detect({ handle, getField: (name: string) => fields[name] } as Entity, sample);
  }
  assert.equal(at(0, 6, 1, 5), false, 'a demo may start with stale jump counters');
  assert.equal(at(1, 0, 0, 0), false);
  assert.equal(at(2, 1, 0, 1), false, 'wall jump');
  assert.equal(at(3, 2, 1, 1), true, 'double jump after a wall jump');
  assert.equal(at(4, 2, 1, 1), false, 'one event per launch');
  assert.equal(at(5, 3, 2, 2), false, 'simultaneous wall jump');
  assert.equal(at(6, 3, 3, 2), false, 'counter increase without execution');
  assert.equal(at(8, 4, 4, 2), false, 'interrupted flight or respawn');
  assert.equal(at(9, 5, 5, 2, 2), false, 'replacement ability');
  assert.equal(at(10, 0, 0, undefined), false);
  assert.equal(at(11, 1, 1, undefined), false, 'missing wall counter');
  assert.equal(at(2881, 0, 0, 0), false);
  assert.equal(at(2882, 1, 1, 0), true, 'Shiv at tick 5764');
}
