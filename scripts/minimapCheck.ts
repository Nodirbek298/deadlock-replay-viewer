import assert from 'node:assert/strict';

import type { Replay } from '../src/replay/types.ts';
import { createMinimap } from '../src/viewer/minimap.ts';

export function checkMinimap() {
  const unit = { handle: 1, team: 0, start: 15, pos: Int16Array.of(0, 0, 0, 0, 400, 200, 0, 0) };
  const replay = {
    tickRate: 64, ticksPerSample: 2, unitStride: 2, heroes: [],
    units: [{ ...unit, deathTick: 68 }, { ...unit, handle: 2, team: 1, dormantTick: 66 }],
    ziplines: [{ team: 1, curve: [0, 0, 0, 1100, 2200, 0, 2200, 3300, 0, 3300, 4400, 0] }],
    objectives: [{ kind: 'Walker', team: 0, x: 0, y: 0, spawnTick: 60, destroyedTick: 67 }],
  } as Replay;
  const routes: number[][] = [];
  const dots: number[][] = [];
  let towers = 0;
  const context = {
    scale() {}, setTransform() {}, moveTo() {}, beginPath() {}, stroke() {}, fill() {}, drawImage() {}, fillRect() {},
    clearRect() { dots.length = towers = 0; },
    bezierCurveTo(...points: number[]) { routes.push(points.map(Math.round)); },
    arc(x: number, y: number) { dots.push([Math.round(x), Math.round(y)]); },
    rect() { towers++; },
  };
  const canvas = { clientWidth: 220, getContext: () => context } as unknown as HTMLCanvasElement;
  Object.assign(globalThis, { devicePixelRatio: 2, document: { createElement: () => canvas } });
  try {
    const draw = createMinimap(canvas, replay, []);
    for (const [tick, count, objectives] of [[59, 0, 0], [62, 2, 1], [64, 2, 1], [66, 1, 1], [67, 1, 0], [68, 0, 0], [62, 2, 1]]) {
      draw(tick, -1);
      assert.equal(dots.length, count, `troopers at tick ${tick}`);
      assert.equal(towers, objectives, `objectives at tick ${tick}`);
      if (tick === 62) assert.deepEqual(dots[0], [112, 109]);
    }
    assert.deepEqual(routes, [[121, 88, 132, 77, 143, 66]], 'cache the projected cable across seeks');
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'devicePixelRatio');
  }
  console.log('minimap routes, waves, objectives and rewind ok');
}

if (import.meta.main) checkMinimap();
