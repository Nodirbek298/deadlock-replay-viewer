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
  assert.equal(at(0, 6, 1, 5), undefined, 'a demo may start with stale jump counters');
  assert.equal(at(1, 0, 0, 0), undefined);
  assert.equal(at(2, 1, 0, 1), 'wall');
  assert.equal(at(3, 2, 1, 1), 'air', 'double jump after a wall jump');
  assert.equal(at(4, 2, 1, 1), undefined, 'one event per launch');
  assert.equal(at(5, 3, 2, 2), 'wall', 'simultaneous wall jump');
  assert.equal(at(6, 3, 3, 2), undefined, 'counter increase without execution');
  assert.equal(at(8, 4, 4, 3), undefined, 'interrupted flight or respawn');
  assert.equal(at(9, 5, 5, 4, 2), undefined, 'replacement ability');
  assert.equal(at(10, 0, 0, undefined), undefined);
  assert.equal(at(11, 1, 1, undefined), undefined, 'missing wall counter');
  assert.equal(at(2881, 0, 0, 0), undefined);
  assert.equal(at(2882, 1, 1, 0), 'air', 'Shiv at tick 5764');
}
