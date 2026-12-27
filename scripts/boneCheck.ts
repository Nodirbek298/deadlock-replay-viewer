import assert from 'node:assert/strict';
import * as THREE from 'three';

import { floatNumbers, gatherBones } from '../src/viewer/bones.ts';

/** Bones that are moved in one go end up where three.js has them, and are packed again only once they have moved. */
export function checkBones() {
  const make = () => {
    const bones = Array.from({ length: 6 }, (_, i) => {
      const bone = new THREE.Bone();
      bone.position.set(i, 1 - i, 0.5);
      bone.quaternion.set(0.1 * i, 0.3, -0.2, 0.9).normalize();
      bone.scale.set(1, 1 + 0.1 * i, 0.8);
      return bone;
    });
    bones.forEach((bone, i) => { if (i) bones[(i - 1) >> 1].add(bone); });
    const mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry());
    const model = new THREE.Group().add(bones[0], mesh);
    model.position.set(5, 6, 7);
    model.rotation.set(1, 2, 3);
    model.updateMatrixWorld(true);
    mesh.bind(new THREE.Skeleton(bones));
    bones[1].rotation.x = 2;
    return { model, bones, skeleton: mesh.skeleton };
  };
  const numbers = Array.from({ length: 512 }, (_, i) => i), floats = floatNumbers(numbers);
  assert.deepEqual(Array.from({ length: 128 }, (_, i) => new THREE.Vector4().fromBufferAttribute(floats, i).toArray()).flat(), numbers);

  const ours = make(), theirs = make();
  gatherBones(ours.model);
  const isSame = (message: string) => {
    for (const { model, skeleton } of [ours, theirs]) {
      model.updateMatrixWorld();
      skeleton.update();
    }
    const [a, b] = [ours, theirs].map(({ skeleton }) => [...skeleton.boneMatrices as Float32Array]);
    assert.ok(a.every((value, i) => Math.abs(value - b[i]) < 1e-4), message);
  };
  isSame('bones are where three.js puts them');
  const { boneMatrices } = ours.skeleton;
  boneMatrices![0] = 99;
  ours.skeleton.update();
  assert.equal(boneMatrices![0], 99, 'nothing is packed twice');
  for (const { bones } of [ours, theirs]) bones[2].position.x += 3;
  isSame('and follow when they move');
}
