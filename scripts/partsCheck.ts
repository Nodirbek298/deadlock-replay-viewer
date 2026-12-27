import assert from 'node:assert/strict';
import * as THREE from 'three';

import { mergeParts, shareSkeletons } from '../src/viewer/heroModel.ts';

/** Parts of a model that share a skeleton, or become one, stay where they were. */
export function checkParts() {
  const model = new THREE.Group(), root = new THREE.Bone(), tip = new THREE.Bone();
  tip.position.set(0, 2, 0);
  model.add(root.add(tip));
  model.updateMatrixWorld(true);
  const material = new THREE.MeshStandardMaterial();
  // Each has its vertices packed into a box of its own, which its skeleton takes them out of.
  const boxes = [[1, 0], [3, 5], [0.5, -2], [7, 1], [2, 2]].map(([size, x]) => new THREE.Matrix4().makeScale(size, size, size).setPosition(x, 1, 0));
  boxes.forEach((box, i) => {
    const geometry = new THREE.BoxGeometry(), { count } = geometry.attributes.position;
    geometry.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(Array.from({ length: count * 4 }, (_, k) => k % 4), 4));
    geometry.setAttribute('skinWeight', new THREE.Uint8BufferAttribute(Array.from({ length: count * 4 }, (_, k) => [100, 155, 0, 0][k % 4]), 4, true));
    const mesh = new THREE.SkinnedMesh(geometry, material);
    mesh.userData.groups = i ? '64' : '1';
    mesh.bind(new THREE.Skeleton([root, tip], [root, tip].map((bone) => bone.matrixWorld.clone().invert().multiply(box))), new THREE.Matrix4());
    model.add(mesh);
  });
  tip.rotation.z = 1;
  root.position.x = 3;
  const posed = () => {
    model.updateMatrixWorld(true);
    return model.children.filter((mesh) => mesh instanceof THREE.SkinnedMesh)
      .flatMap((mesh) => Array.from({ length: mesh.geometry.attributes.position.count }, (_, i) => mesh.getVertexPosition(i, new THREE.Vector3())));
  };
  const before = posed();
  const stays = () => posed().forEach((point, i) => assert.ok(point.distanceTo(before[i]) < 1e-4, `vertex ${i} moved`));
  const skeletons = () => new Set(model.children.flatMap((mesh) => (mesh instanceof THREE.SkinnedMesh ? [mesh.skeleton] : []))).size;
  shareSkeletons(model);
  assert.equal(skeletons(), 1, 'the box does not make for another skeleton');
  stays();
  mergeParts(model);
  assert.equal(model.children.length, 3, 'four alike become one, which the first is not');
  stays();
}
