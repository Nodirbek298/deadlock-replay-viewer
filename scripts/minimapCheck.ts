import assert from 'node:assert/strict';

import type { HeroTrack, Objective, Replay } from '../src/replay/types.ts';
import { replayFixture } from './replayFixture.ts';
import { ziplineTeams } from '../src/replay/timeline.ts';
import { createMinimap, minimapHeroAt } from '../src/viewer/minimap.ts';

export function checkMinimap() {
  const unit = { handle: 1, team: 0, start: 15, pos: Int16Array.of(0, 0, 0, 0, 400, 200, 0, 0) };
  const replay = replayFixture({
    ticksPerSample: 2, unitStride: 2,
    units: [{ ...unit, deathTick: 68 }, { ...unit, handle: 2, team: 1, dormantTick: 66 }],
    ziplines: [{ team: 1, curve: [0, 0, 0, 1100, 2200, 0, 2200, 3300, 0, 3300, 4400, 0] }],
    objectives: [{ kind: 'Walker', team: 0, x: 0, y: 0, z: 0, yaw: 0, spawnTick: 60, destroyedTick: 67 }],
  });
  const routes: number[][] = [];
  const dots: number[][] = [];
  let towers = 0;
  let diamonds = 0;
  let terrain: Uint8ClampedArray | undefined;
  const portraits: string[] = [];
  const targets: string[] = [];
  const centers: number[][] = [];
  const timers: string[] = [];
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
        centers.push([Math.round(x + w / 2), Math.round(y + h / 2)]);
        return;
      }
      assert.deepEqual([x, y, w, h], [0, 0, 128, 128], 'crop a tall portrait to the top square');
      portraits.push(image.src);
    },
    createImageData(width: number, height: number) { return { data: new Uint8ClampedArray(width * height * 4) }; },
    putImageData(image: ImageData) { terrain = image.data; },
    rotate(angle: number) { if (angle === Math.PI / 4) diamonds++; },
    measureText(text: string) { return { width: text.length * 5 }; },
    strokeText() {},
    fillText(text: string, x: number, y: number) {
      if (text === 'Shop') assert.ok(Math.hypot(Math.abs(x - width / 2) + 10, y - width / 2) < width / 2);
      timers.push(text);
    },
    clearRect() {
      centers.length = timers.length = targets.length = dots.length = towers = diamonds = portraits.length = arcs.length = arrows.length = 0;
    },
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
    assert.equal(targets.length, 2, 'the small map includes one live camp and a walker');
    const shops = createMinimap(canvas, { ...replay, shops: [{ x: -10600, y: 2000, z: 248, team: 0,
      states: [{ tick: 1, open: true }, { tick: 5, open: false }] }] }, []);
    for (const tick of [0, 1, 4, 5, 1]) {
      shops(tick, -1);
      assert.equal(timers.includes('Shop') || targets.some(src => src.endsWith('/hud/shop.webp')), tick > 0 && tick < 5);
    }
    const drops = createMinimap(canvas, { ...replay, pickups: [
      { kind: 'snack', x: 2200, y: 1120, z: 700, states: [{ tick: 2, active: true }, { tick: 5, active: false }] },
      { kind: 'bridge', x: 3900, y: -128, z: 912, states: [{ tick: 5, active: true, next: 600 }] },
    ] }, []);
    for (const tick of [1, 2, 4, 5, 2]) {
      drops(tick, -1, undefined, true);
      assert.equal(timers.includes('+') || targets.some(src => src.endsWith('/hud/snack.webp')), tick >= 2 && tick < 5);
      assert.equal(timers.includes('Buff') || targets.some(src => src.endsWith('/hud/bridge.webp')), tick >= 5);
      drops(tick, -1);
      assert.deepEqual([targets, timers], [[], []]);
    }
    const countdown = createMinimap(canvas, { ...replay, clock: Float32Array.of(50, 60, 60, 61, 121, 122),
      camps: [
        { x: -4400, y: 0, boss: false, timers: [{ tick: 0, at: 120 }, { tick: 7, at: 0 }, { tick: 9, at: 180.5 }] },
        { x: 0, y: 0, boss: true, timers: [{ tick: 4, at: 182 }] },
      ] }, []);
    for (const [tick, expected] of [
      [0, []], [2, ['60']], [4, ['60', 'Mid Boss 2:02']], [6, ['59', 'Mid Boss 2:01']], [7, ['Mid Boss 2:01']],
      [8, ['Mid Boss 1:01']], [9, ['60', 'Mid Boss 1:01']], [10, ['59', 'Mid Boss 1:00']], [4, ['60', 'Mid Boss 2:02']],
    ] as const) {
      countdown(tick, -1, undefined, true);
      assert.deepEqual(timers, expected, 'map timers follow the clock across pauses, clears, respawns and seeks');
    }
    countdown(4, -1);
    assert.equal(timers.length, 0, 'text countdowns stay on the expanded map');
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
    const patron: Objective = {
      ...replay.objectives[0], kind: 'Patron', x: -1100, y: 2200,
      phases: [{ tick: 63, phase: 2, aliveState: 1 }, { tick: 65, phase: 1, aliveState: 3 }],
      core: { tick: 64, x: 2200, y: -1100, z: 500, height: 120 },
      target: { kind: 'Patron', team: 0, height: 900,
        states: [[60, 1000, 1000], [62, 500, 1000], [63, 1, 1000], [65, 12000, 12000], [66, 9000, 12000]]
          .map(([tick, health, maxHealth]) => ({ tick, health, maxHealth, x: -1100, y: 2200, z: 0 })) },
    };
    const drawBoss = createMinimap(canvas, { ...replay, objectives: [patron] }, []);
    for (const tick of [59, 60, 62, 63, 64, 65, 66, 67, 62]) {
      drawBoss(tick, -1);
      assert.deepEqual(arcs, tick === 62 ? [Math.PI] : tick === 66 ? [1.5 * Math.PI] : [],
        'only partial HP gets a ring, excluding the transformation');
      assert.deepEqual(centers, tick < 60 || tick >= 67 ? [] : tick < 64 ? [[144, 128]] : [[192, 176]],
        'the icon and its ring follow the current body or core');
    }
    drawBoss(62, -1, undefined, true, { x: 144, y: 128 });
    assert.ok(timers.includes('Patron  500 / 1000'));
    drawBoss(63, -1, undefined, true, { x: 144, y: 128 });
    assert.ok(timers.includes('Transforming Patron'));
    drawBoss(66, -1, undefined, true, { x: 192, y: 176 });
    assert.ok(timers.includes('Weakened Patron  9000 / 12000'));
    drawBoss(62, -1, undefined, true, { x: 192, y: 176 });
    assert.equal(timers.length, 0, 'no stale detail at the future core location');
    const damaged = { ...shrine, target: { ...patron.target!, kind: 'Shrine' as const, until: 63 } };
    const drawShrine = createMinimap(canvas, { ...replay, objectives: [damaged] }, []);
    drawShrine(62, -1);
    assert.deepEqual([diamonds, ...arcs], [1, Math.PI], 'a fallback marker still gets a health ring');
    drawShrine(63, -1);
    assert.deepEqual([diamonds, ...arcs], [0]);
    const tracks = [[2200, 50, 0], [2640, 100, 100], [3080, 0, 0]];
    const heroes: HeroTrack[] = tracks.map(([x, health, nextHealth], index) => ({
      heroId: index + 1, player: '', hero: '', team: 1, ang: new Float32Array(4),
      pos: Float32Array.of(x, 4400, 0, x + 220, 4400, 0),
      view: Float32Array.of(0, 90, 70, 0, 90, 70), motion: new Float32Array(8), moves: Uint16Array.of(1, 1),
      health: Uint16Array.of(health, nextHealth),
      maxHealth: Uint16Array.of(100, 100), souls: new Uint32Array(2),
    }));
    const match = { ...replay, sampleCount: 2, heroes };
    const changing = { ...replay, ziplines: [{ ...replay.ziplines[0],
      states: [{ tick: 60, team: -1 }, { tick: 70, team: 0 }] }] };
    const owners = ziplineTeams(changing.ziplines);
    const map = createMinimap(canvas, changing, []);
    const before = routes.length;
    for (const [tick, team] of [[59, 1], [60, -1], [69, -1], [70, 0], [59, 1]]) {
      assert.deepEqual(owners(tick), [team]);
      map(tick, -1, heights);
    }
    assert.equal(routes.length - before, 4, 'update the route layer only when ownership changes');
    const scaled = { ...match, minimapBounds: { minX: -4400, maxX: 13200, minY: -8800, maxY: 8800 } };
    createMinimap(canvas, scaled, [])(0, 0);
    assert.deepEqual(routes.at(-1), [100, 120, 120, 100, 140, 80]);
    assert.equal(minimapHeroAt(scaled, 0, 0.375, 0.25, 0.001), 0, 'hero clicks use the same bounds as the lanes');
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

export function checkCamps(replay: Replay) {
  const first = replay.matchId === '149213230';
  if (!first && replay.matchId !== '147726071') return;
  const camps = replay.camps!;
  assert.equal(camps.length, 52);
  assert.equal(camps.flatMap(c => c.timers).length, first ? 140 : 330);
  assert.deepEqual(camps.find(c => c.boss)?.timers, first ? [] :
    [{ tick: 73918, at: 1574.953125 }, { tick: 94609, at: 0 }]);
  for (const camp of camps) {
    if (camp.boss) continue;
    const { tick } = camp.timers[1];
    assert.ok(replay.neutrals?.some(({ states: [s] }) => s.tick === tick &&
      Math.hypot(camp.x - s.x, camp.y - s.y) < 300), 'first spawn at the recorded location');
  }
}

if (import.meta.main) checkMinimap();
