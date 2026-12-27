import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import * as THREE from 'three';

import { createMapCells } from '../src/viewer/mapCells.ts';
import { readSight } from '../src/viewer/sight.ts';
import { packSight } from './pack.mjs';

/** A camera at a point in Source coordinates, level and facing along `yaw`. */
function cameraAt(world: THREE.Object3D, at: THREE.Vector3, yaw: number) {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 4, 27000);
  camera.position.copy(at).applyMatrix4(world.matrixWorld);
  camera.lookAt(new THREE.Vector3(at.x + Math.cos(yaw), at.y + Math.sin(yaw), at.z).applyMatrix4(world.matrixWorld));
  camera.updateMatrixWorld();
  return camera;
}

/** Every cluster sees what it was packed to see, also where the other does not see it. */
function checkTable() {
  // Eight cubes of 64 cells, each a cluster of its own.
  const clusters = 512, rows = Buffer.alloc(clusters * clusters / 8);
  let seed = 3;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const sees = Array.from({ length: clusters }, () => new Array<boolean>(clusters).fill(false));
  for (let i = 0; i < clusters; i++) {
    const like = i > 300 ? i - 255 : i % 5 ? i - 1 : i;
    for (let j = 0; j <= i; j++) sees[i][j] = sees[j][i] = random() < 0.03 ? random() < 0.5 : like === i ? random() < 0.4 : sees[like][j];
  }
  for (const [i, j] of [[0, 1], [511, 0], [300, 299], [7, 8]]) sees[i][j] = !sees[j][i];
  sees.forEach((row, i) => row.forEach((seen, j) => { if (seen) rows[i * clusters / 8 + (j >> 3)] |= 1 << (j & 7); }));
  const masks = Buffer.alloc(64 * 8);
  for (let i = 0; i < 64; i++) masks[i * 8 + (i >> 3)] = 1 << (i & 7);
  const file = gunzipSync(packSight({
    box: [0, 0, 0, 8], kinds: Buffer.from([255, ...new Array(8).fill(64)]), masks, clusters, rows,
    clusterOf: Uint16Array.from({ length: clusters }, (_, i) => i), maskOf: Uint16Array.from({ length: clusters }, (_, i) => i % 64),
  }));
  const sight = readSight(new Uint8Array(file).buffer);
  const spots = sees.map((_, i) => new THREE.Vector3(...[0, 1, 2].map((k) => (i >> 6 + k & 1) * 4 + (i >> 2 * k & 3) + 0.5)));
  spots.forEach((from, i) => {
    sight.lookFrom([from], 0.1);
    assert.deepEqual(spots.map((to) => sight.reaches(to, 0.1)), sees[i], `what cluster ${i} sees`);
  });
}

/** What is left out of the map is out of sight, and what is in sight is all drawn. */
export async function checkSight() {
  checkTable();
  const world = new THREE.Group();
  world.rotation.x = -Math.PI / 2;
  world.updateMatrixWorld(true);

  // Heaps of small triangles along the x axis, each named by its first vertex, and out of order.
  const places = [9000, -9000, 500, 9010, 5000, -8990];
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(
    places.flatMap((x) => [x, 0, 0, x, 10, 0, x, 0, 10]), 3)).setIndex(places.flatMap((_, i) => Array.from({ length: 1200 }, () => [i * 3, i * 3 + 1, i * 3 + 2]).flat()));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  const cells = createMapCells();
  cells.add(mesh);
  const drawn = () => {
    const { start, count } = geometry.drawRange, stretches = [[start, count]];
    const gl = { TRIANGLES: 4, drawElements: (_: number, more: number, __: number, offset: number) => stretches.push([offset / geometry.index!.array.BYTES_PER_ELEMENT, more]) };
    mesh.onAfterRender({ getContext: () => gl, extensions: { get: () => null } } as never, null!, null!, null!, null!, null!);
    return stretches.flatMap(([from, length]) => [...geometry.index!.array.slice(from, from + length)].filter((_, i) => i % 3600 === 0).map((v) => places[v / 3]))
      .sort((a, b) => a - b);
  };
  const middle = new THREE.Vector3(0, 0, 0);
  cells.cull(cameraAt(world, middle, 0), world.matrixWorld);
  assert.deepEqual([mesh.visible, drawn()], [true, [500, 5000, 9000, 9010]], 'what is ahead is drawn, near or far');
  cells.cull(cameraAt(world, middle, Math.PI), world.matrixWorld);
  assert.deepEqual([mesh.visible, drawn()], [true, [-9000, -8990]]);
  cells.cull(cameraAt(world, middle, Math.PI / 2), world.matrixWorld);
  assert.equal(mesh.visible, false, 'nothing is drawn of a mesh that is out of view');
  cells.cull(cameraAt(world, new THREE.Vector3(-12000, 0, 0), 0), world.matrixWorld);
  assert.deepEqual(drawn(), [...places].sort((a, b) => a - b));

  const file = gunzipSync(await readFile(new URL('../public/game/sight.bin', import.meta.url)));
  const sight = readSight(new Uint8Array(file).buffer);
  const [street, near, hidden] = [[-433, -6750, 780], [1286, -6364, 854], [-704, -2962, 968]].map(([x, y, z]) => new THREE.Vector3(x, y, z));
  assert.ok(sight.lookFrom([street], 8) && !sight.lookFrom([street], 8), 'it knows when nothing changes');
  assert.deepEqual([street, near, hidden].map((at) => sight.reaches(at, 40)), [true, true, false]);
  assert.ok(sight.lookFrom([hidden], 8));
  assert.deepEqual([street, hidden].map((at) => sight.reaches(at, 40)), [false, true], 'what cannot be seen does not see');
  sight.lookFrom([street, hidden], 8);
  assert.deepEqual([street, near, hidden].map((at) => sight.reaches(at, 40)), [true, true, true]);
  assert.ok(sight.shows(sight.clustersIn(new THREE.Box3().setFromCenterAndSize(near, new THREE.Vector3(80, 80, 80)))));
  sight.lookFrom([new THREE.Vector3(0, 0, -9000)], 8);
  assert.ok(sight.reaches(hidden, 40), 'from inside the ground nothing is taken to be hidden');

  cells.setSight(sight);
  const thing = new THREE.Sphere(new THREE.Vector3(), 40), last = { look: -1, at: new THREE.Sphere(), seen: true };
  const seenFrom = (from: THREE.Vector3, at: THREE.Vector3) => {
    const eye = from.clone().applyMatrix4(world.matrixWorld);
    cells.cull(cameraAt(world, from, 0), world.matrixWorld, eye);
    thing.center.copy(at).applyMatrix4(world.matrixWorld);
    return [cells.sees(thing, last), cells.sees(thing, last), cells.sees(thing)];
  };
  assert.deepEqual([seenFrom(street, hidden), seenFrom(hidden, hidden), seenFrom(hidden, street), seenFrom(street, street)].map(String),
    [false, true, false, true].map((seen) => String([seen, seen, seen])), 'what was seen before is looked for again once it or the camera has moved');
}
