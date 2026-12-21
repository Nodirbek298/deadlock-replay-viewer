import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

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
    const model = trooper.object.children[0];
    const head = model.getObjectByName('head')!;
    const mesh = model.getObjectByProperty('isSkinnedMesh', true) as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
    const pose = (death: number) => {
      trooper.animate(0, 0.1, 3.3, 0, death);
      model.updateMatrixWorld(true);
      return head.getWorldPosition(new THREE.Vector3());
    };
    const upright = pose(0);
    const falling = pose(0.4);
    assert.ok(falling.z < upright.z - 0.35);
    assert.ok(pose(0.8).y < 0.35);
    assert.ok(Math.abs(new THREE.Box3().setFromObject(model, true).min.y) < 0.04);
    assert.ok(mesh.material.opacity > 0 && mesh.material.opacity < 1);
    assert.ok(pose(0).distanceTo(upright) < 1e-5, 'pooled trooper stands back up');
    assert.equal(mesh.material.opacity, 1);
    assert.ok(pose(0.4).distanceTo(falling) < 1e-5, 'fall rewinds exactly');
  }
  console.log('trooper death, despawn, reuse and rewind ok');
}
