import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

import { trooperAttacks } from '../src/replay/timeline.ts';
import { sampleUnit } from '../src/replay/sample.ts';
import type { UnitState } from '../src/replay/sample.ts';
import type { Replay } from '../src/replay/types.ts';
import { trooperDrop } from '../src/viewer/troopers.ts';
import { createWalls } from '../src/viewer/walls.ts';
import { createTrooperModel } from '../src/viewer/heroModel.ts';

export async function checkTroopers() {
  const replay = { tickRate: 64, ticksPerSample: 2, unitStride: 2 } as Replay;
  const unit = { handle: 7, team: 0, start: 2, pos: Int16Array.of(0, 0, 0, 0, 12, 6, 3, 90) };
  const state = {} as UnitState;
  assert.equal(sampleUnit(replay, unit, 12.1, state), null, 'despawn has no fall');
  const dormant = { ...unit, dormantTick: 16 };
  assert.equal(sampleUnit(replay, dormant, 15, state)?.x, 12, 'retain the final firing frame');
  assert.equal(sampleUnit(replay, dormant, 16, state), null, 'a dormant unit leaves without a fall');
  assert.equal(sampleUnit(replay, dormant, 15, state)?.death, 0);
  const killed = { ...unit, deathTick: 16 };
  assert.equal(sampleUnit(replay, killed, 7, state), null);
  assert.equal(sampleUnit(replay, killed, 15, state)?.death, 0);
  assert.deepEqual(sampleUnit(replay, killed, 40, state), { x: 12, y: 6, z: 3, yaw: 90, speed: 0, death: 0.5 });
  assert.equal(sampleUnit(replay, killed, 64, state), null);
  assert.equal(sampleUnit(replay, killed, 10, state)?.death, 0);

  const full = { ...replay, ticksPerSample: 1, unitStride: 1 };
  const moving = { ...unit, pos: Int16Array.of(0, 0, 0, 0, 7, 0, 0, 0, 7, 0, 0, 0, 14, 0, 0, 0) };
  assert.equal(sampleUnit(full, moving, 3.5, state)?.x, 7);
  assert.ok(state.speed > 250, 'a single duplicate tick does not trigger the idle pose');
  assert.equal(sampleUnit(full, moving, 5, state)?.speed, 0);
  const shot = { tick: 11, hero: -1, team: 0, trooper: 7, x: 0, y: 0, z: 47, pitch: 14, yaw: -174 };
  const attackAt = trooperAttacks({ ...replay, shots: [shot], trooperMeleeSounds: [
    { tick: 16, handle: 7, x: 0, y: 0, z: 0 }, { tick: 35, handle: 7, x: 0, y: 0, z: 0 },
  ] });
  assert.equal(attackAt(killed, 11, 168).yaw, 18, 'turn across 180 degrees by the shorter path');
  assert.equal(attackAt(killed, 11).aim, 1);
  assert.equal(attackAt(killed, 16).sinceSwing, Infinity, 'no swing on the first dead tick');
  const reused = { ...unit, start: 8 };
  assert.equal(attackAt(reused, 32).sinceShot, Infinity);
  assert.equal(attackAt(reused, 35).sinceSwing, 0);
  assert.equal(attackAt(reused, 34).sinceSwing, -1 / 64);
  assert.equal(attackAt(killed, 11).sinceShot, 0, 'shot rewinds to its own lifetime');

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(128, 128)).rotateX(-Math.PI / 2);
  const drop = trooperDrop(new THREE.Group().rotateX(-Math.PI / 2), createWalls(ground));
  const airborne = new THREE.Vector3(0, 0, 72);
  assert.equal(drop(0, airborne, 0), 0);
  assert.equal(drop(0, airborne, 0.5), 72, 'stop at the first solid surface');
  assert.equal(drop(0, airborne, 0.25), 25, 'rewind restores the earlier height');
  assert.equal(drop(1, new THREE.Vector3(0, 0, -1), 0.5), 0, 'stay on the ground');
  assert.equal(drop(2, new THREE.Vector3(100, 0, 64), 0.5), 0, 'missing floor leaves the recorded height');

  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  loader.register((parser) => ({
    name: 'geometryOnly',
    beforeRoot() {
      for (const part of parser.json.meshes) for (const primitive of part.primitives) delete primitive.material;
      return Promise.resolve();
    },
  }));
  for (const team of ['amber', 'sapphire']) {
    const data = await readFile(new URL(`../public/game/troopers/${team}.glb`, import.meta.url));
    const gltf = await loader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '');
    const trooper = createTrooperModel(gltf);
    const world = new THREE.Group().add(trooper.object);
    world.updateMatrixWorld(true);
    const model = trooper.object.children[0];
    const head = model.getObjectByName('head')!;
    const mesh = model.getObjectByProperty('isSkinnedMesh', true) as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
    const pose = (death: number) => {
      trooper.animate(0, { sinceShot: 0.1, sinceSwing: Infinity, pitch: 0, yaw: 0, aim: 0 }, 3.3, 0, death);
      model.updateMatrixWorld(true);
      return trooper.object.worldToLocal(head.getWorldPosition(new THREE.Vector3()));
    };
    const upright = pose(0);
    const falling = pose(0.4);
    assert.ok(falling.z < upright.z - 0.35);
    assert.ok(pose(0.8).y < 0.35);
    assert.ok(Math.abs(new THREE.Box3().setFromObject(model, true).min.z) * 0.0254 / 1.1 < 0.04);
    assert.ok(mesh.material.opacity > 0 && mesh.material.opacity < 1);
    assert.ok(pose(0).distanceTo(upright) < 1e-5, 'pooled trooper stands back up');
    assert.equal(mesh.material.opacity, 1);
    assert.ok(pose(0.4).distanceTo(falling) < 1e-5, 'fall rewinds exactly');
    const idle = pose(0);
    const laser = trooper.muzzle!;
    const point = (name: string) => model.getObjectByName(name)!.getWorldPosition(new THREE.Vector3());
    const previous = point('laser');
    world.position.set(90, -20, 40);
    world.rotation.z = Math.PI / 2;
    const expected = previous.clone().applyQuaternion(world.quaternion).add(world.position);
    assert.ok(point('laser').distanceTo(expected) < 1e-5, 'muzzle follows the current transform before rendering');
    world.position.setScalar(0);
    world.rotation.z = 0;
    const barrel = () => new THREE.Vector3(1, 0, 0).applyQuaternion(laser.getWorldQuaternion(new THREE.Quaternion()));
    for (const speed of [0, 300]) {
      for (const [yaw, pitch] of [[-68, 2], [49, -1], [0, 33], [65, -44]]) {
        const attack = { sinceShot: 0, sinceSwing: Infinity, aim: 1, yaw, pitch };
        const aim = () => {
          trooper.animate(speed, attack, 0.41, 0.6, 0);
          const angle = THREE.MathUtils.degToRad(yaw), elevation = THREE.MathUtils.degToRad(pitch);
          const expected = new THREE.Vector3(Math.cos(angle) * Math.cos(elevation),
            Math.sin(angle) * Math.cos(elevation), -Math.sin(elevation));
          assert.ok(barrel().angleTo(expected) < 0.001, team + ' aims along the shot');
          return point('laser');
        };
        const start = aim();
        for (const sinceShot of [0, 0.06, 0.1, 0.16]) {
          trooper.animate(speed, { ...attack, sinceShot }, 0.41, 0.6, 0);
          assert.ok(point('hand_L').distanceTo(point('weaponHand_L')) < 0.04, 'the support hand stays on the rifle');
        }
        pose(0.4);
        assert.ok(aim().distanceTo(start) < 0.001, 'rewinding a fall restores the barrel');
      }
      const elbow = (aim: number) => {
        trooper.animate(speed, { aim, yaw: -68, pitch: 2, sinceShot: 0.45, sinceSwing: Infinity }, 0.41, 0.6, 0);
        return point('arm_lower_L');
      };
      assert.ok(elbow(0.00001).distanceTo(elbow(0)) < 0.01, 'the support arm eases out of its grip');
      const swing = (sinceSwing: number) => {
        trooper.animate(speed, { aim: 0, yaw: 0, pitch: 0, sinceShot: Infinity, sinceSwing }, 0.4, 0.1, 0);
        return point('laser');
      };
      const before = swing(-0.1);
      const contact = swing(0);
      assert.ok(contact.x > before.x + 10 && contact.distanceTo(before) > 25, 'swing moves forward to contact');
      assert.ok(swing(-0.1).distanceTo(before) < 0.001, 'melee pose rewinds');
    }
    assert.ok(pose(0).distanceTo(idle) < 1e-5, 'no aim influence leaks through the unit pool');
  }
  console.log('trooper death, despawn, reuse and rewind ok');
}
