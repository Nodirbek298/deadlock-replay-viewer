import assert from 'node:assert/strict';

import { heroTimeline } from '../src/replay/timeline.ts';
import type { HeroTrack, Replay } from '../src/replay/types.ts';

export function checkCamera() {
  const health = Uint16Array.of(0, 100, 0, 0, 0, 0, 0, 0, 0, 0, 120, 0);
  const n = health.length;
  const hero: HeroTrack = {
    player: '', heroId: 1, hero: '', team: 0, health, moves: new Uint16Array(n),
    pos: Float32Array.from({ length: n * 3 }, (_, i) => i * 100),
    ang: Float32Array.from({ length: n * 2 }, (_, i) => i * 5),
    motion: Float32Array.from({ length: n * 4 }, (_, i) => i * 3),
    maxHealth: Uint16Array.from(health, (_, i) => 120 + i),
    souls: Uint32Array.from(health, (_, i) => i * 50),
  };
  const replay: Replay = {
    tickRate: 8, ticksPerSample: 4, sampleCount: n, clock: new Float32Array(n), heroes: [hero],
    kills: [], hits: [], casts: [], objectives: [], ziplines: [], shots: [], unitStride: 2, units: [], projectiles: [],
  };
  const { state, pose, update } = heroTimeline(replay, 0);
  for (const tick of [39.5, 8, 31.9, 32, 40, 44, 0, 39.5, 40]) {
    update(tick);
    const sample = Math.floor(tick / 4);
    const anchor = tick >= 40 ? 10 : tick >= 4 ? 1 : 0;
    assert.deepEqual([state.x, state.y, state.z, state.pitch, state.yaw, state.bodyYaw],
      [300 * anchor, 300 * anchor + 100, 300 * anchor + 200, 10 * anchor, 10 * anchor + 5, 12 * anchor]);
    assert.deepEqual([state.health, state.maxHealth, state.souls], [health[sample], 120 + sample, 50 * sample]);
    assert.equal(pose.sinceDeath, tick === 44 ? 0 : tick >= 8 && tick < 32 ? (tick - 8) / 8 : Infinity);
  }
}
