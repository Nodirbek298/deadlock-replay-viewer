import assert from 'node:assert/strict';

import type { HeroTrack, Objective, Replay } from '../src/replay/types.ts';
import { replayFixture } from './replayFixture.ts';
import { ziplineTeams } from '../src/replay/timeline.ts';
import { campCountdown, createMinimap, MAP_INSET, minimapHeroAt } from '../src/viewer/minimap.ts';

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
  let fills: number[] = [];
  const portraits: string[] = [];
  const targets: string[] = [];
  const layers: string[] = [];
  const places: [string, number, number][] = [];
  const centers: number[][] = [];
  const timers: string[] = [];
  const turns: number[] = [];
  class Portrait {
    src = '';
    complete = true;
    naturalWidth = 128;
    naturalHeight = 200;
    decode() { return { then(ready: () => void) { ready(); } }; }
  }
  const context = {
    scale() {}, setTransform() {}, save() {}, restore() {}, clip() {}, lineTo() {}, moveTo() {},
    rotate(angle: number) { turns.push(angle); },
    translate(x: number, y: number) { centers.push([Math.round(x), Math.round(y)]); },
    beginPath() {}, stroke() {}, fill() {}, fillRect() {}, putImageData() {},
    getImageData: () => ({ data: [] }),
    drawImage(image: unknown, x: number, y: number, w: number, h: number) {
      if (!(image instanceof Portrait) || w === undefined || image.src.endsWith('/map/plan.webp')) return;
      layers.push(image.src.replace(/.*\/|\.webp/g, ''));
      if (!image.src.includes('/heroes/')) {
        assert.ok(w > 0 && w === h, 'map symbols remain square');
        targets.push(image.src);
        places.push([image.src.replace(/.*\/|\.webp/g, ''), Math.round(x + w / 2), Math.round(y + h / 2)]);
        return;
      }
      assert.deepEqual([x, y, w, h], [0, 0, 128, 128], 'crop a tall portrait to the top square');
      portraits.push(image.src);
    },
    measureText(text: string) { return { width: text.length * 5 }; },
    strokeText() {},
    fillText(text: string) {
      timers.push(text);
    },
    clearRect() {
      layers.length = centers.length = timers.length = targets.length = places.length = dots.length = fills.length = portraits.length = turns.length = 0;
    },
    bezierCurveTo(...points: number[]) { routes.push(points.map(Math.round)); },
    arc(x: number, y: number, r: number) {
      if (r < 2) dots.push([Math.round(x), Math.round(y)]);
    },
    rect(x: number, _y: number, w: number, h: number) { if (x) fills.push(h / w); },
  };
  let width = 220;
  const canvas = { get clientWidth() { return width / (1 - 2 * MAP_INSET); }, getContext: () => context } as unknown as HTMLCanvasElement;
  Object.assign(globalThis, { devicePixelRatio: 2, Image: Portrait, document: { createElement: () => ({ getContext: () => context }) } });
  try {
    const frame = { clientWidth: canvas.clientWidth };
    const draw = createMinimap(canvas, replay, [], undefined, frame);
    for (const [tick, count, objectives] of [[59, 0, 0], [62, 2, 1], [64, 2, 1], [66, 1, 1], [67, 1, 0], [68, 0, 0], [62, 2, 1]]) {
      draw(tick, -1);
      assert.equal(dots.length, count, `troopers at tick ${tick}`);
      assert.equal(fills.length, objectives, `objectives at tick ${tick}`);
      if (tick === 62) assert.deepEqual(dots[0], [112, 109]);
    }
    assert.deepEqual(routes, [[121, 88, 132, 77, 143, 66]], 'cache the projected cable across seeks');
    assert.equal(canvas.width, 489);
    width = 320;
    const whole = createMinimap(canvas, replay, [], undefined, frame);
    whole(62, -1);
    assert.equal(canvas.width, 489, 'extending a replay keeps the observed canvas size');
    frame.clientWidth = canvas.clientWidth;
    whole(62, -1);
    assert.deepEqual(centers, [[160, 160]]);
    draw(62, -1);
    assert.deepEqual(centers, [[160, 160]]);
    const neutral = { kind: 'Neutral' as const, npc: 'neutral_specimen_weak', team: -1, height: 44, until: 65,
      states: [{ tick: 60, health: 147, maxHealth: 147, x: 128, y: 256, z: 0 }] };
    const withCamps = createMinimap(canvas, { ...replay, neutrals: [neutral, { ...neutral }] }, []);
    for (const tick of [59, 60, 64, 65, 67, 60]) {
      withCamps(tick, -1, true);
      assert.deepEqual(targets.filter((src) => src.includes('camp_')), tick >= 60 && tick < 65 ? ['game/icons/map/camp_small.webp'] : [],
        'map camp spawn, grouping and disappearance');
    }
    withCamps(62, -1);
    assert.deepEqual([targets.length, fills.length], [1, 1], 'the small map includes one live camp and a walker');
    const lone = { x: -10600, y: 2000, z: 248, team: 0 as const, states: [{ tick: 1, open: true }, { tick: 5, open: false }] };
    const shops = createMinimap(canvas, { ...replay, shops: [lone, { ...lone, lane: 0 }] }, []);
    for (const tick of [0, 1, 4, 5, 1]) {
      shops(tick, -1);
      assert.deepEqual(places.filter(([src]) => src === 'shop'), tick > 0 && tick < 5 ? [['shop', 6, 131], ['shop', 49, 157]] : [],
        'open shops, with the icon of the one in the base moved into the map');
    }
    const drops = createMinimap(canvas, { ...replay, pickups: [
      { kind: 'snack', x: 2200, y: 1120, z: 700, states: [{ tick: 2, active: true }, { tick: 5, active: false }] },
      { kind: 'bridge', x: 3900, y: -128, z: 912, states: [{ tick: 5, active: true, next: 600 }] },
    ] }, []);
    for (const tick of [1, 2, 4, 5, 2]) {
      drops(tick, -1, true);
      assert.equal(targets.some(src => src.endsWith('/map/snack.webp')), tick >= 2 && tick < 5);
      assert.equal(targets.some(src => src.endsWith('/map/bridge.webp')), tick >= 5);
      drops(tick, -1);
      assert.ok(!targets.some(src => /snack|bridge/.test(src)));
    }
    const countdown = createMinimap(canvas, { ...replay, clock: Float32Array.of(50, 60, 60, 61, 121, 122),
      camps: [
        { x: -4400, y: 0, boss: false, timers: [{ tick: 0, at: 120 }, { tick: 7, at: 0 }, { tick: 9, at: 180.5 }] },
        { x: 0, y: 0, boss: true, timers: [{ tick: 4, at: 182 }] },
      ] }, []);
    for (const [tick, expected] of [
      [0, []], [2, ['60']], [4, ['60', '2:02']], [6, ['59', '2:01']], [7, ['2:01']],
      [8, ['1:01']], [9, ['60', '1:01']], [10, ['59', '1:00']], [4, ['60', '2:02']],
    ] as const) {
      countdown(tick, -1, true);
      assert.deepEqual(timers, expected, 'map timers follow the clock across pauses, clears, respawns and seeks');
    }
    countdown(4, -1);
    assert.equal(timers.length, 0, 'text countdowns stay on the expanded map');
    draw(62, -1);
    assert.equal(canvas.width, 711);
    assert.deepEqual(routes.at(-1), [176, 128, 192, 112, 208, 96]);
    Object.assign(globalThis, { devicePixelRatio: 3 });
    draw(62, -1);
    assert.equal(canvas.width, 1067);
    const shrine = { ...replay.objectives[0], kind: 'Shrine' as const };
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
      assert.deepEqual(fills, tick < 60 || tick >= 67 ? [] : tick === 60 ? [1, 1] : tick === 62 ? [0.5, 1]
        : tick < 66 ? [0, 1] : [0, 0.75], 'the arc drains first, then the core');
      assert.deepEqual(centers, tick < 60 || tick >= 67 ? [] : [[144, 113], tick < 64 ? [144, 113] : [192, 161]],
        'the core leaves its place in the base, and both icons stand 1000 units further out than the Patron');
    }
    drawBoss(62, -1, true, { x: 144, y: 113 });
    assert.ok(timers.includes('Patron  500 / 1000'));
    drawBoss(63, -1, true, { x: 144, y: 113 });
    assert.ok(timers.includes('Transforming Patron'));
    drawBoss(66, -1, true, { x: 192, y: 161 });
    assert.ok(timers.includes('Weakened Patron  9000 / 12000'));
    drawBoss(62, -1, true, { x: 192, y: 161 });
    assert.equal(timers.length, 0, 'no stale detail at the future core location');
    const damaged = { ...shrine, target: { ...patron.target!, kind: 'Shrine' as const, until: 63 } };
    const drawShrine = createMinimap(canvas, { ...replay, objectives: [damaged] }, []);
    drawShrine(62, -1);
    assert.deepEqual(fills, [0.5]);
    drawShrine(63, -1);
    assert.deepEqual(fills, []);
    const guard = (lane: number, x: number, y: number, health: number, destroyedTick: number | null): Objective => ({
      kind: 'Base Guardian', team: 1, lane, x, y, z: 0, yaw: 0, spawnTick: 60, destroyedTick,
      target: { kind: 'Base Guardian', team: 1, height: 100, states: [{ tick: 60, health, maxHealth: 200, x, y, z: 0 }] },
    });
    const garrison = createMinimap(canvas, { ...replay, objectives: [
      guard(1, -440, 6400, 100, 64), guard(4, 1100, 5500, 200, null),
      guard(1, -440, 6800, 200, 66), guard(4, 1540, 5500, 200, null),
    ] }, []);
    for (const [tick, side] of [[62, 0.75], [64, 0.5], [66, 0], [62, 0.75]]) {
      garrison(tick, -1);
      assert.deepEqual(fills, side ? [side, 1] : [1], 'the pair of a lane shares an icon and its health until both are gone');
      assert.deepEqual(centers, side ? [[146, 64], [179, 80]] : [[179, 80]], 'icons of the side lanes move outwards');
    }
    garrison(62, -1, true, { x: 146, y: 64 });
    assert.ok(timers.includes('Base Guardian  300 / 400'));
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
      map(tick, -1);
    }
    assert.equal(routes.length - before, 3, 'update the route layer only when ownership changes, and leave out free cables');
    const scaled = { ...match, minimapBounds: { minX: -4400, maxX: 13200, minY: -8800, maxY: 8800 } };
    createMinimap(canvas, scaled, [])(0, 0);
    assert.deepEqual(routes.at(-1), [100, 120, 120, 100, 140, 80]);
    assert.equal(minimapHeroAt(scaled, 0, 0.375, 0.25, 0.001), 0, 'hero clicks use the same bounds as the lanes');
    const midBoss: Objective = { ...replay.objectives[0], kind: 'Mid Boss', team: -1, spawnTick: 0 };
    createMinimap(canvas, { ...match, objectives: [midBoss] }, [])(0, 0);
    assert.deepEqual(layers, ['midboss', '2_mm', '1_mm'], 'heroes stand on top of the Mid Boss');
    assert.deepEqual(portraits, ['game/icons/heroes/2_mm.webp', 'game/icons/heroes/1_mm.webp']);
    assert.deepEqual(turns, [-Math.PI / 2], 'only the followed hero has a view cone, and facing north it points up');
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
  const countdown = campCountdown(replay);
  const at = (tick: number) => countdown(tick, replay.clock[tick]);
  assert.deepEqual(at(5152), { left: 40, icon: 'camp_small' });
  assert.deepEqual(at(7700), { left: 180, icon: 'camp_medium' }, 'mixed camps use the stronger neutral');
  assert.deepEqual(at(first ? 50176 : 47592), { left: first ? 15 : 44, icon: 'vault' });
  if (!first) assert.deepEqual(at(58656), { left: 10, icon: 'camp_large' });
  assert.equal(at(5152).icon, 'camp_small', 'rewind restores the opening timer');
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
