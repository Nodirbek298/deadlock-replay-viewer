import assert from 'node:assert/strict';
import * as THREE from 'three';

import { heroModelFixture } from './replayFixture.ts';
import { DASH } from '../src/replay/types.ts';
import type { HeroTrack, Replay } from '../src/replay/types.ts';
import { createDashTrails } from '../src/viewer/dashTrails.ts';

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
  const model = heroModelFixture(hero.heroId, object);
  const update = createDashTrails(replay, world, [{ hero, group, model }]);
  const glows = world.children[1] as THREE.InstancedMesh;
  const ribbons = world.children[2] as THREE.Mesh;
  const { position, look } = ribbons.geometry.attributes;
  const matrix = new THREE.Matrix4();
  const point = new THREE.Vector3();
  const points = position.count / 4;
  /** Middle, half width and strength of a point of a ribbon. */
  const at = (boot: number, i: number) => {
    const v = (boot * points + i) * 2;
    return { point: new THREE.Vector3().fromBufferAttribute(position, v), radius: look.getX(v + 1), strength: look.getZ(v) };
  };
  update(0);
  assert.ok(!glows.visible && !ribbons.visible);
  group.position.x = 90;
  update(10);
  assert.ok(ribbons.visible && glows.count === 2);
  const issued = () => [...position.array, ...look.array, ...glows.instanceMatrix.array];
  const before = issued();
  for (const [i, boot] of boots.entries()) {
    const expected = world.worldToLocal(boot.getWorldPosition(new THREE.Vector3()));
    glows.getMatrixAt(i, matrix);
    assert.ok(point.setFromMatrixPosition(matrix).distanceTo(expected) < 0.001, 'the glow is at the boot');
    assert.ok(at(i, 0).point.distanceTo(expected) < 4 && at(i, 0).radius === 0, 'the flame grows out of the boot');
  }
  const trail = at(0, 6).point;
  hero.motion[5 * 4] = 180;
  group.rotation.z = Math.PI;
  update(10);
  assert.ok(at(0, 6).point.distanceTo(trail) < 0.001, 'turning the boot does not turn an earlier jet');
  assert.ok(at(0, 0).point.distanceTo(trail) > 1, 'the fresh jet moves with the boot');
  hero.motion[5 * 4] = group.rotation.z = 0;
  update(17);
  glows.getMatrixAt(0, matrix);
  assert.ok(glows.visible && matrix.elements[5] > 0 && matrix.elements[5] < 1.15);
  update(21);
  assert.ok(!glows.visible && ribbons.visible, 'the flame outlasts the glow');
  update(36);
  assert.ok(!ribbons.visible);
  update(10);
  assert.deepEqual(issued(), before);

  // Half a second at 547 units per second.
  const long = { ...hero, moves: new Uint16Array(40).fill(DASH), health: new Uint16Array(40).fill(100),
    pos: Float32Array.from({ length: 120 }, (_, i) => i % 3 ? 0 : i * 547 / 96), ang: new Float32Array(80), motion: new Float32Array(160) };
  const wide = new THREE.Group().rotateX(-Math.PI / 2).add(group);
  let plasma: THREE.Texture | undefined;
  const dash = createDashTrails({ ...replay, sampleCount: 40 }, wide, [{ hero: long, group, model }], name => {
    assert.equal(name, 'particle-beam_plasma_03');
    return plasma;
  });
  const beam = wide.children[2] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  group.position.x = 547;
  dash(64);
  assert.ok(!beam.visible, 'a missing plasma image does not draw a solid ribbon');
  plasma = new THREE.Texture();
  const shape = beam.geometry.attributes;
  dash(64);
  assert.ok(beam.visible && beam.material.uniforms.flame.value === plasma);
  plasma = new THREE.Texture();
  dash(64);
  assert.equal(beam.material.uniforms.flame.value, plasma, 'the trail uses a replacement texture after context restoration');
  const middle = Array.from({ length: points }, (_, i) => shape.position.getX(i * 2)), widths = Array.from({ length: points }, (_, i) => shape.look.getX(i * 2 + 1));
  const reach = middle[0] - middle[points - 1];
  assert.ok(reach > 145 && reach < 155, 'it spans a third of a second of movement, less what the boots blow back: ' + reach);
  assert.ok(Math.max(...widths) > 5.9 && widths[points - 1] < 0.01, 'and ends in a point');
  long.moves[31] = 0;
  dash(64);
  assert.ok(beam.visible && shape.look.getZ(12) > 0, 'the previous flame is still fading when the second dash begins');
  dash(68);
  const links = () => beam.geometry.index!.array.slice(0, beam.geometry.drawRange.count);
  const overlap = links();
  assert.ok(overlap.includes(0) && overlap.includes(20), 'both dashes are visible');
  assert.ok(!overlap.includes(12) && !overlap.includes(14), 'the strip does not bridge the gap between dashes');
  dash(78);
  dash(68);
  assert.deepEqual(links(), overlap);
  long.health[31] = 0;
  dash(64);
  assert.ok(!beam.visible, 'a new life cannot inherit flames');
  long.health[31] = 100;
  long.moves[31] = DASH;
  long.pos.fill(-3000, 0, 81);
  dash(64);
  assert.ok(middle[0] - shape.position.getX(points * 2 - 1) < 200, 'a teleport does not stretch it');
  long.health[31] = 0;
  dash(63);
  assert.ok(!(wide.children[2] as THREE.Mesh).visible);
}
