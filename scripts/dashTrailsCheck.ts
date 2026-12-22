import assert from 'node:assert/strict';
import * as THREE from 'three';

import { DASH } from '../src/replay/types.ts';
import type { HeroTrack, Replay } from '../src/replay/types.ts';
import { createDashTrails } from '../src/viewer/dashTrails.ts';
import { heroLens } from '../src/viewer/heroModel.ts';

export function checkDashTrails() {
  const replay = { sampleCount: 12, ticksPerSample: 2, tickRate: 64 } as Replay;
  const hero = { heroId: 19, moves: new Uint16Array(12).fill(DASH, 1, 7), health: new Uint16Array(12).fill(100),
    pos: Float32Array.from({ length: 36 }, (_, i) => i % 3 ? 0 : i * 6), ang: new Float32Array(24),
    motion: new Float32Array(48), souls: new Uint32Array(12), maxHealth: new Uint16Array(12) } as HeroTrack;
  const group = new THREE.Group();
  const world = new THREE.Group().rotateX(-Math.PI / 2).add(group);
  const object = new THREE.Group();
  group.add(object);
  const boots = ['L', 'R'].map((side, i) => {
    const boot = new THREE.Bone();
    boot.name = 'jet_0_' + side;
    boot.position.set(0, i ? 7 : -7, 10);
    object.add(boot);
    return boot;
  });
  const lens = heroLens();
  const camera = new THREE.PerspectiveCamera(82, 1.7, 1, 2000);
  camera.position.z = 180;
  camera.updateMatrixWorld();
  lens.update(camera);
  const update = createDashTrails(replay, world, [{ hero, group, model: { lens, object, rearExtent: 0, animate() {} } }]);
  const trail = world.children[1] as THREE.InstancedMesh;
  const matrix = new THREE.Matrix4();
  const point = new THREE.Vector3();
  update(0);
  assert.ok(!trail.visible);
  group.position.x = 90;
  update(10);
  assert.ok(trail.visible && trail.count > 2);
  const issued = () => trail.instanceMatrix.array.slice(0, trail.count * 16);
  const before = issued();
  for (const [i, boot] of boots.entries()) {
    const expected = world.worldToLocal(lens.project(boot.getWorldPosition(new THREE.Vector3())));
    trail.getMatrixAt(i * trail.count / 2, matrix);
    assert.ok(point.setFromMatrixPosition(matrix).distanceTo(expected) < 0.001, 'boot jets share the hero lens');
    const head = matrix.elements[5];
    for (let j = i * trail.count / 2 + 1; j < (i + 1) * trail.count / 2; j++) {
      trail.getMatrixAt(j, matrix);
      assert.ok(matrix.elements[5] < head, 'the jet center stays brighter than the tail');
      const next = new THREE.Vector3().setFromMatrixPosition(matrix);
      assert.ok(next.distanceTo(point) < matrix.elements[0], 'the plume samples overlap');
      point.copy(next);
    }
    assert.ok(point.x < expected.x && point.z > expected.z, 'the plume rises behind the recorded movement');
  }
  group.position.x = 153;
  update(17);
  trail.getMatrixAt(0, matrix);
  assert.ok(trail.visible && matrix.elements[5] > 0 && matrix.elements[5] < 1);
  update(21);
  assert.ok(!trail.visible);
  group.position.x = 90;
  update(10);
  assert.deepEqual(issued(), before);
  lens.update();
  hero.moves.fill(DASH);
  hero.pos.set(Float32Array.from(hero.pos, (_, i) => i % 3 ? 0 : i * 547 / 96));
  group.position.x = 547 / 4;
  update(16);
  trail.getMatrixAt(trail.count / 2 - 1, matrix);
  const reach = group.position.x - point.setFromMatrixPosition(matrix).x;
  assert.ok(reach > 107 && reach < 110, 'at 547 units per second the trail spans 0.2 seconds of movement');
  hero.health[5] = 0;
  update(10);
  assert.ok(!trail.visible);
}
