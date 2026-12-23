import assert from 'node:assert/strict';
import * as THREE from 'three';

import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { updateOrbit } from '../src/viewer/frames.ts';
import { prepareMapMesh } from '../src/viewer/map.ts';
import { createWalls, orbitClearance, shoulderDistance } from '../src/viewer/walls.ts';

export function checkShoulder() {
  const orbit = new THREE.PerspectiveCamera();
  orbit.position.set(50, 600, 1250);
  const controls = new OrbitControls(orbit);
  controls.enableDamping = true;
  controls.rotateLeft(0.54);
  for (let i = 0; i < 210; i++) updateOrbit(controls);
  const settled = orbit.position.clone();
  for (const shift of [2000, -5000, 3000]) {
    controls.target.x += shift;
    orbit.position.x += shift;
    updateOrbit(controls);
  }
  assert.ok(orbit.position.distanceTo(settled) < 1e-8, 'seeking after a drag preserves the settled camera angle');
  assert.ok(controls.enableDamping);

  const camera = new THREE.PerspectiveCamera(65, 1.5, 4, 15000);
  const eye = new THREE.Vector3();
  const back = new THREE.Vector3(0, 0, 1);
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial());
  const distance = (x: number, z: number) => {
    wall.position.set(x, 0, z);
    return shoulderDistance(createWalls(wall), eye, back, 150, camera);
  };
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshBasicMaterial());
  floor.rotation.x = -Math.PI / 2;
  const ground = createWalls(floor);
  const feet = new THREE.Vector3(0, 180, 0);
  assert.equal(orbitClearance(null, feet, 100), 0);
  assert.equal(orbitClearance(ground, feet, 0), 0);
  assert.equal(orbitClearance(ground, feet, 100), 120, 'limit clearance on a high cable');
  assert.equal(feet.y, 180);
  for (const y of [119, 50, 1, 0, -2]) {
    assert.equal(orbitClearance(ground, feet.setY(y), 100), Math.max(0, y), 'keep the landing surface');
  }
  assert.equal(shoulderDistance(null, eye, back, 150, camera), 150);
  assert.equal(distance(0, 170), 150);
  assert.ok(Math.abs(distance(0, 150.1) - distance(0, 149.9) - 0.2) < 1e-6, 'continuous clearance at camera range');
  assert.equal(distance(0, 12), 0);
  assert.ok(distance(22, 147) < 140, 'door frame intersects the right near-plane corner');
  assert.equal(createWalls(wall)(eye, back, 200), 200, 'a center shot still clears the frame');
  const portal = new THREE.Mesh(wall.geometry, new THREE.MeshStandardMaterial({ name: 'temple_portal' }));
  portal.position.z = 6;
  assert.ok(prepareMapMesh(portal));
  assert.ok(portal.material.transparent && portal.material.opacity < 0.15 && !portal.material.depthWrite);
  assert.equal(shoulderDistance(createWalls(portal), eye, back, 150, camera), 150, 'zipline spawn portal is passable');
  wall.material.name = 'park_tree_leaves_solid_01';
  assert.equal(distance(0, 6), 150, 'foliage does not push the camera inside the hero');
  assert.equal(createWalls(wall)(eye, back, 150), 6, 'retain the physical trace');
  for (const name of ['simple_metal_a', 'simple_prop_painted_01a']) {
    wall.material.name = name;
    assert.equal(distance(0, 5), 135);
    assert.equal(createWalls(wall)(eye, back, 150), 5);
    const solid = new THREE.Mesh(wall.geometry, new THREE.MeshBasicMaterial());
    solid.position.z = 74;
    const trace = createWalls(new THREE.Group().add(wall, solid));
    assert.equal(shoulderDistance(trace, eye, back, 150, camera), 58, 'a wall still stops the camera behind a prop');
  }
  wall.material.name = 'tree_trunk';
  assert.equal(distance(0, 6), 0);
  camera.aspect = 0.5;
  camera.updateProjectionMatrix();
  assert.equal(distance(22, 147), 150, 'narrow view clears the same frame');
  assert.deepEqual(eye.toArray(), [0, 0, 0]);
  assert.deepEqual(back.toArray(), [0, 0, 1]);
}
