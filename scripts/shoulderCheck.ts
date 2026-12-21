import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createWalls, shoulderDistance } from '../src/viewer/walls.ts';

export function checkShoulder() {
  const camera = new THREE.PerspectiveCamera(65, 1.5, 4, 15000);
  const eye = new THREE.Vector3();
  const back = new THREE.Vector3(0, 0, 1);
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial());
  const distance = (x: number, z: number) => {
    wall.position.set(x, 0, z);
    return shoulderDistance(createWalls(wall), eye, back, 150, camera);
  };
  assert.equal(shoulderDistance(null, eye, back, 150, camera), 150);
  assert.equal(distance(0, 170), 150);
  assert.ok(Math.abs(distance(0, 150.1) - distance(0, 149.9) - 0.2) < 1e-6, 'continuous clearance at camera range');
  assert.equal(distance(0, 12), 0);
  assert.ok(distance(22, 147) < 140, 'door frame intersects the right near-plane corner');
  assert.equal(createWalls(wall)(eye, back, 200), 200, 'a center shot still clears the frame');
  camera.aspect = 0.5;
  camera.updateProjectionMatrix();
  assert.equal(distance(22, 147), 150, 'narrow view clears the same frame');
  assert.deepEqual(eye.toArray(), [0, 0, 0]);
  assert.deepEqual(back.toArray(), [0, 0, 1]);
}
