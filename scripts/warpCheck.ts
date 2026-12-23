import assert from 'node:assert/strict';

import * as THREE from 'three';
import { createTimeWalls } from '../src/viewer/timeWalls.ts';
import type { Replay } from '../src/replay/types.ts';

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
  const world = new THREE.Group();
  const draw = createTimeWalls(replay, world, () => '#4d8df0');
  const active = (tick: number) => {
    draw(tick);
    return world.children.filter(mesh => mesh.visible).length;
  };
  const mesh = world.children[0] as THREE.Mesh<THREE.BoxGeometry, THREE.ShaderMaterial>;
  assert.deepEqual(mesh.position.toArray(), [wall.x, wall.y, wall.z]);
  assert.deepEqual(mesh.scale.toArray(), [wall.depth, wall.width, wall.height]);
  const normal = new THREE.Vector3(1, 0, 0).applyQuaternion(mesh.quaternion);
  const yaw = THREE.MathUtils.degToRad(wall.yaw), pitch = THREE.MathUtils.degToRad(wall.pitch);
  assert.ok(normal.distanceTo(new THREE.Vector3(Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch))) < 1e-6);
  draw((wall.tick + wall.end) / 2);
  assert.equal(mesh.material.uniforms.remaining.value, 0.5);
  assert.deepEqual([wall.tick - 1, wall.tick, wall.end - 1, wall.end, wall.end + 31, wall.tick].map(active),
    [0, 1, 1, 0, 0, 1], 'the cleanup delay must not extend the wall');
  assert.equal(mesh.material.uniforms.age.value, 0, 'rewind resets the effect clock');
  if (!first) {
    const upgraded = walls.find((w) => w.tick === 60029)!;
    assert.deepEqual([upgraded.width, upgraded.height].map(Math.round), [485, 220]);
    assert.equal(upgraded.end, 60766.28125);
    assert.deepEqual([60766, 60767, 60766].map(active), [1, 0, 1]);
  }
}
