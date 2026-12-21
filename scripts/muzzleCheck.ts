import assert from 'node:assert/strict';
import * as THREE from 'three';

import type { Replay } from '../src/replay/types.ts';
import { HERO_ORDER, weaponMuzzle } from '../src/viewer/heroModel.ts';
import { createShots } from '../src/viewer/shots.ts';

export function checkMuzzles() {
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
