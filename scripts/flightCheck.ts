import assert from 'node:assert/strict';

import { projectileTrailStart, sampleProjectile } from '../src/replay/sample.ts';
import type { Replay } from '../src/replay/types.ts';
import { checkShotMatching } from './shotCheck.ts';

export function checkFlights() {
  checkShotMatching();
  const replay = { tickRate: 64, ticksPerSample: 2 } as Replay;
  const cart = { team: 0, start: 7, radius: 0, pos: Float32Array.of(
    0, 0, 0, 160, 0, 0, 160, 2800, 0, 160, 2820, 0, 160, 2820, -1400,
  ) };
  const at = (tick: number) => sampleProjectile(replay, cart, tick, []);
  const trail = (tick: number) => projectileTrailStart(replay, cart, tick, 10);
  assert.equal(at(13), null);
  assert.deepEqual(at(15), [80, 0, 0], 'fast continuous flight interpolates');
  assert.deepEqual(at(17.9), [160, 0, 0], 'hold until the recorded exit');
  assert.equal(trail(17.9), 14);
  assert.deepEqual(at(18), [160, 2800, 0]);
  assert.equal(trail(18), 18);
  assert.deepEqual(at(19), [160, 2810, 0]);
  assert.equal(trail(22), 22, 'latest jump starts the trail');
  assert.equal(at(23), null);
  assert.equal(trail(19), 18, 'rewind to the earlier jump');
  assert.equal(projectileTrailStart(replay, cart, 19, 0.5), 18.5);
  assert.deepEqual(sampleProjectile({ ...replay, tickRate: 128 }, cart, 15, []), [0, 0, 0]);
}
