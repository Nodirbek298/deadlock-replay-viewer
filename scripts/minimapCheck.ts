import assert from 'node:assert/strict';

import type { HeroTrack, Replay } from '../src/replay/types.ts';
import { createMinimap, minimapHeroAt } from '../src/viewer/minimap.ts';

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
  let diamonds = 0;
  let terrain: Uint8ClampedArray | undefined;
  const portraits: string[] = [];
  const targets: string[] = [];
  const arcs: number[] = [];
  const arrows: number[][] = [];
  class Portrait {
    src = '';
    complete = true;
    naturalWidth = 128;
    naturalHeight = 200;
  }
  const context = {
    scale() {}, setTransform() {}, save() {}, restore() {}, clip() {}, translate() {}, lineTo() {},
    beginPath() {}, stroke() {}, fill() {}, fillRect() {},
    moveTo(x: number, y: number) { arrows.push([x, y]); },
    drawImage(image: unknown, x: number, y: number, w: number, h: number) {
      if (!(image instanceof Portrait)) return;
      if (!image.src.includes('/heroes/')) {
        assert.ok(w > 0 && w === h, 'map target artwork remains square');
        targets.push(image.src);
        return;
      }
      assert.deepEqual([x, y, w, h], [0, 0, 128, 128], 'crop a tall portrait to the top square');
      portraits.push(image.src);
    },
    createImageData(width: number, height: number) { return { data: new Uint8ClampedArray(width * height * 4) }; },
    putImageData(image: ImageData) { terrain = image.data; },
    rotate(angle: number) { if (angle === Math.PI / 4) diamonds++; },
    clearRect() { targets.length = dots.length = towers = diamonds = portraits.length = arcs.length = arrows.length = 0; },
    bezierCurveTo(...points: number[]) { routes.push(points.map(Math.round)); },
    arc(x: number, y: number, r: number, start: number, end: number) {
      if (r === 2) dots.push([Math.round(x), Math.round(y)]);
      if (start === -Math.PI / 2) arcs.push(end - start);
    },
    rect() { towers++; },
  };
  let width = 220;
  const canvas = { get clientWidth() { return width; }, getContext: () => context } as unknown as HTMLCanvasElement;
  Object.assign(globalThis, { devicePixelRatio: 2, Image: Portrait, document: { createElement: () => ({ getContext: () => context }) } });
  try {
    const draw = createMinimap(canvas, replay, []);
    for (const [tick, count, objectives] of [[59, 0, 0], [62, 2, 1], [64, 2, 1], [66, 1, 1], [67, 1, 0], [68, 0, 0], [62, 2, 1]]) {
      draw(tick, -1);
      assert.equal(dots.length, count, `troopers at tick ${tick}`);
      assert.equal(targets.length, objectives, `objectives at tick ${tick}`);
      assert.equal(diamonds, 0);
      if (tick === 62) assert.deepEqual(dots[0], [112, 109]);
    }
    assert.deepEqual(routes, [[121, 88, 132, 77, 143, 66]], 'cache the projected cable across seeks');
    assert.equal(canvas.width, 440);
    width = 320;
    draw(62, -1);
    assert.deepEqual(targets, ['game/icons/hud/walker.webp']);
    const neutral = { kind: 'Neutral' as const, npc: 'neutral_specimen_weak', team: -1, height: 44, until: 65,
      states: [{ tick: 60, health: 147, maxHealth: 147, x: 128, y: 256, z: 0 }] };
    const withCamps = createMinimap(canvas, { ...replay, neutrals: [neutral, { ...neutral }] }, []);
    for (const tick of [59, 60, 64, 65, 67, 60]) {
      withCamps(tick, -1, undefined, true);
      const neutralIcons = targets.filter((src) => src.endsWith('neutral_specimen_weak.webp'));
      assert.equal(neutralIcons.length, tick >= 60 && tick < 65 ? 1 : 0, 'map camp spawn, grouping and disappearance');
      assert.equal(targets.some((src) => src.endsWith('walker.webp')), tick >= 60 && tick < 67);
    }
    withCamps(62, -1);
    assert.deepEqual(targets, ['game/icons/hud/walker.webp'], 'the small map keeps camp markers off');
    draw(62, -1);
    assert.equal(canvas.width, 640);
    assert.deepEqual(routes.at(-1), [176, 128, 192, 112, 208, 96]);
    Object.assign(globalThis, { devicePixelRatio: 3 });
    draw(62, -1);
    assert.equal(canvas.width, 960);
    const heights = { width: 4, height: 4, data: Float32Array.of(
      1800, 1800, 1800, 1800, 1800, 1800, 1800, 1800, 200, 200, 200, 1800, 200, 200, 200, 1800,
    ) };
    draw(62, -1, heights);
    assert.ok(terrain && terrain[1] > terrain[9] && terrain[5] > terrain[1], 'streets face north and building edges stand out');
    const layer = terrain;
    draw(65, -1, heights);
    assert.equal(terrain, layer);
    const shrine = { ...replay.objectives[0], kind: 'Shrine' as const };
    createMinimap(canvas, { ...replay, objectives: [shrine] }, [])(62, -1);
    assert.equal(diamonds, 1, 'the fallback stays visible where the export has no dedicated artwork');
    assert.equal(towers, 1);
    const tracks = [[2200, 50, 0], [2640, 100, 100], [3080, 0, 0]];
    const heroes: HeroTrack[] = tracks.map(([x, health, nextHealth], index) => ({
      heroId: index + 1, player: '', hero: '', team: 1, ang: new Float32Array(4),
      pos: Float32Array.of(x, 4400, 0, x + 220, 4400, 0),
      view: Float32Array.of(0, 90, 70, 0, 90, 70), motion: new Float32Array(8), moves: Uint16Array.of(1, 1),
      health: Uint16Array.of(health, nextHealth),
      maxHealth: Uint16Array.of(100, 100), souls: new Uint32Array(2),
    }));
    const match = { ...replay, sampleCount: 2, heroes };
    createMinimap(canvas, match, [])(0, 0);
    assert.deepEqual(portraits, ['game/icons/heroes/2_mm.webp', 'game/icons/heroes/1_mm.webp']);
    assert.deepEqual(arcs, [2 * Math.PI, Math.PI]);
    assert.ok(arrows[0][1] < width * 0.3, 'north-facing arrows point up');
    assert.equal(minimapHeroAt(null, 0, 0.6, 0.3, 0.04), -1);
    assert.equal(minimapHeroAt(match, 0, 1, 0, 1), -1, 'outside the circular map');
    assert.equal(minimapHeroAt(match, 0, 0.6, 0.7, 0.04), -1, 'north is up');
    assert.equal(minimapHeroAt(match, 0, 0.64, 0.3, 0.01), -1, 'ignore a dead hero');
    assert.equal(minimapHeroAt(match, 0, 0.618, 0.3, 0.04), 1, 'pick the closer of overlapping portraits');
    assert.equal(minimapHeroAt(match, 0, 0.55, 0.3, 0.04), -1, 'outside click tolerance');
    assert.equal(minimapHeroAt(match, 1, 0.625, 0.3, 0.001), 1, 'interpolated position');
    assert.equal(minimapHeroAt(match, 2, 0.6, 0.3, 0.01), -1, 'hero died');
    assert.equal(minimapHeroAt(match, 0, 0.6, 0.3, 0.01), 0, 'rewind restores the hero');
  } finally {
    Reflect.deleteProperty(globalThis, 'Image');
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'devicePixelRatio');
  }
  console.log('minimap routes, waves, objectives and rewind ok');
}

if (import.meta.main) checkMinimap();
