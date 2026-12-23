import type { Replay } from '../src/replay/types.ts';

export function replayFixture(values: Partial<Replay> = {}): Replay {
  const sampleCount = values.sampleCount ?? 1;
  return {
    sampleCount, tickRate: 64, ticksPerSample: 1, unitStride: 1, clock: new Float32Array(sampleCount),
    heroes: [], kills: [], hits: [], casts: [], objectives: [], ziplines: [], shots: [], units: [], projectiles: [],
    ...values,
  };
}
