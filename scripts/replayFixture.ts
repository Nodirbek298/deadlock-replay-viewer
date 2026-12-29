import * as THREE from 'three';

import type { Replay } from '../src/replay/types.ts';
import type { HeroModel } from '../src/viewer/heroModel.ts';
import { heroUniforms } from '../src/viewer/heroShading.ts';

export function heroModelFixture(id: number, object: THREE.Object3D): HeroModel {
  const uniforms = heroUniforms();
  return {
    id, object, solid: uniforms.solid, flash: () => uniforms, status: () => uniforms, animate() {},
    shaded: { object, uniforms, solids: [], outlines: [], bounds: new THREE.Sphere() },
  };
}

export function replayFixture(values: Partial<Replay> = {}): Replay {
  const sampleCount = values.sampleCount ?? 1;
  return {
    sampleCount, tickRate: 64, ticksPerSample: 1, unitStride: 1, clock: new Float32Array(sampleCount),
    heroes: [], kills: [], hits: [], casts: [], objectives: [], ziplines: [], shots: [], units: [], projectiles: [],
    ...values,
  };
}
