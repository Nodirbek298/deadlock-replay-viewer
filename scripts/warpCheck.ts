import assert from 'node:assert/strict';

import { SHOWN } from '../src/replay/effects.ts';
import type { Replay } from '../src/replay/types.ts';

/** particles/abilities/chrono/chrono_time_wall.vpcf */
const WALL = 'xgaw4pi3oej5';

export function checkWarps(replay: Replay) {
  const walls = replay.timeWalls ?? [];
  const casts = replay.casts.filter((cast) => cast.ability === 'citadel_ability_chrono_time_wall');
  for (const [i, wall] of walls.entries()) {
    assert.ok(!i || wall.tick > walls[i - 1].tick);
    assert.ok(wall.end > wall.tick && replay.heroes[wall.hero]);
    assert.ok(Object.values(wall).every(Number.isFinite));
    assert.ok(wall.width > 0 && wall.height > 0 && wall.depth > 0);
    const at = casts.filter((cast) => cast.tick === wall.tick);
    assert.equal(at.length, 1);
    assert.equal(wall.hero, at[0].hero);
  }
  const first = replay.matchId === '149213230';
  if (!first && replay.matchId !== '147726071') return;
  assert.equal(walls.length, first ? 15 : 29);
  assert.equal(walls.length, casts.length);
  assert.ok(walls.every((wall) => replay.heroes[wall.hero].heroId === 10 && replay.heroes[wall.hero].team === 1));
  const wall = walls[0];
  assert.deepEqual([wall.tick, wall.end, wall.x, wall.y, wall.z], first
    ? [13359, 13711, -270.84375, -263.5625, 701.4375]
    : [14218, 14570, -368.625, 1344.28125, 454.75]);
  assert.deepEqual([wall.pitch, wall.yaw, wall.roll].map(Math.round), first ? [11, -61, 0] : [0, -35, 0]);
  assert.deepEqual([wall.depth, wall.width, wall.height].map(Math.round), [20, 315, 157]);
  const { ids, effect, tick, first: rows, at, point, place } = replay.effects!;
  const shown = [...effect.keys()].filter((i) => ids[effect[i]] === WALL);
  assert.deepEqual(shown.map((i) => tick[i]), walls.map((w) => w.tick), 'the game sends an effect for every wall');
  for (const [k, i] of shown.entries()) {
    const last = rows[i + 1] - 1;
    assert.deepEqual([point[last], place[last * 3], at[last]], [SHOWN, 0, Math.floor(walls[k].end)], 'the effect is hidden when the wall ends');
    const row = [...point.slice(rows[i], rows[i + 1])].indexOf(0) + rows[i];
    assert.equal(at[row], tick[i]);
    assert.ok(Math.hypot(place[row * 3] - walls[k].x, place[row * 3 + 1] - walls[k].y) < 1);
  }
  if (!first) {
    const upgraded = walls.find((w) => w.tick === 60029)!;
    assert.deepEqual([upgraded.width, upgraded.height].map(Math.round), [485, 220]);
    assert.equal(upgraded.end, 60766.28125);
  }
}
