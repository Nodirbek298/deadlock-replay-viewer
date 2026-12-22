import assert from 'node:assert/strict';
import * as THREE from 'three';

import type { Replay } from '../src/replay/types.ts';
import { HERO_ORDER, heroLens, weaponMuzzle } from '../src/viewer/heroModel.ts';
import { createShots } from '../src/viewer/shots.ts';

export function checkMuzzles() {
  const camera = new THREE.PerspectiveCamera(84, 16 / 9, 4, 10000);
  const grip = new THREE.Vector3(15, 12, -140);
  const lens = heroLens();
  lens.update(camera, grip.clone(), 1);
  const projected = lens.project(grip.clone()).project(camera);
  const contact = grip.clone().project(camera);
  assert.ok(Math.hypot(projected.x - contact.x, projected.y - contact.y) < 1e-6, 'leave the grip on the cable');
  const foot = new THREE.Vector3(-38, -93, -140);
  lens.update(camera, foot.clone(), 1);
  const slide = lens.project(foot.clone()).project(camera);
  const ground = foot.clone().project(camera);
  assert.ok(Math.abs(slide.y - ground.y) < 1e-6, 'keep the slide on the ground in shoulder view');
  assert.ok(Math.abs(slide.x - ground.x) < 1e-6, 'keep the slide centered on the recorded path');
  lens.update(camera);
  const muzzle = lens.project(grip.clone());
  assert.ok(Math.abs(grip.z / muzzle.z - 1.44) < 1e-6 && Math.abs(muzzle.x - grip.x) < 1e-6);
  lens.update();
  assert.deepEqual(lens.project(grip.clone()), grip, 'orbit uses the world lens');
  const rig = new THREE.Group();
  assert.equal(weaponMuzzle(rig, 86), undefined, 'unavailable attachment uses recorded origin');
  const weapon = Object.assign(new THREE.Object3D(), { name: 'weapon' });
  rig.add(weapon);
  assert.equal(weaponMuzzle(rig, 999), undefined, 'unknown equipment stays at demo origin');
  const socket = Object.assign(new THREE.Object3D(), { name: 'muzzle_fx' });
  weapon.add(socket);
  assert.equal(weaponMuzzle(rig, 79), socket, 'authored socket takes priority');
  weapon.remove(socket);
  for (const [id, bone] of [[67, 'weapon'], [79, 'weapon'], [81, 'attachHand_L'], [85, 'weapon'], [86, 'brush_chain_4']] as const) {
    weapon.name = bone;
    const tip = weaponMuzzle(rig, id);
    assert.ok(tip);
    const start = tip.getWorldPosition(new THREE.Vector3());
    if (bone === 'weapon') assert.ok(start.length() > 0.1, 'avoid the zero-length weaponTip at the grip');
    weapon.position.set(1, 2, 3);
    assert.deepEqual(tip.getWorldPosition(new THREE.Vector3()), start.clone().add(weapon.position));
    weapon.position.setScalar(0);
    assert.deepEqual(tip.getWorldPosition(new THREE.Vector3()), start);
  }

  const world = new THREE.Group();
  createShots({ shots: [], hits: [], projectiles: [], tickRate: 64 } as Replay, world, () => '#fff');
  for (const effect of world.children) {
    assert.ok(effect.renderOrder > HERO_ORDER, 'let the rig write depth before the flash');
    assert.ok((effect as THREE.Mesh<THREE.BufferGeometry, THREE.Material>).material.depthTest);
  }
}
