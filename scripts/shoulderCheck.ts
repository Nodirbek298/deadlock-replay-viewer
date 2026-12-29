import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { NodeIO } from '@gltf-transform/core';
import { KHRDracoMeshCompression } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import * as THREE from 'three';

import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { updateOrbit } from '../src/viewer/frames.ts';
import { avoidWalls, clearDistance, createShoulderView, distanceAt, heroCamera, heroSolid, holeDepth, openness, placeCamera, shoulderView, solidity, standing } from '../src/viewer/shoulderCamera.ts';
import { createSolid, createWalls, footGround, orbitBlocked, orbitClearance } from '../src/viewer/walls.ts';
import { DUCKED, ON_GROUND, SLIDE } from '../src/replay/types.ts';
import { replayFixture } from './replayFixture.ts';

const solidOf = (...meshes: THREE.Mesh[]) => createSolid(meshes.map((mesh) => {
  mesh.updateMatrixWorld(true);
  return mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
}));

/** The collision that the map was exported with. */
async function mapSolid() {
  const io = new NodeIO().registerExtensions([KHRDracoMeshCompression])
    .registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() });
  const document = await io.readBinary(await readFile(new URL('../public/game/solid.glb', import.meta.url)));
  const tiles = document.getRoot().listMeshes();
  assert.ok(tiles.some((mesh) => mesh.getName().startsWith('open')), 'the map also has what the camera passes through');
  return createSolid(tiles.filter((mesh) => !mesh.getName().startsWith('open')).map((mesh) => {
    const [primitive] = mesh.listPrimitives();
    const positions = primitive.getAttribute('POSITION')!.getArray();
    const indices = primitive.getIndices()!.getArray();
    assert.ok(positions instanceof Float32Array);
    assert.ok(indices instanceof Uint32Array || indices instanceof Uint16Array || indices instanceof Uint8Array);
    return new THREE.BufferGeometry()
      .setAttribute('position', new THREE.BufferAttribute(positions, 3))
      .setIndex(new THREE.BufferAttribute(indices, 1))
      .rotateX(-Math.PI / 2);
  }));
}

/** The cell walk finds what testing every triangle does, from any side and through walls that are placed apart. */
function checkWalls() {
  let seed = 5;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const point = (reach: number) => new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).multiplyScalar(2 * reach);
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const map = new THREE.Group();
  for (let i = 0; i < 6; i++) {
    const corners = Array.from({ length: 40 }, () => [point(1500), point(900), point(900)])
      .flatMap(([a, b, c]) => [a, b.add(a), c.add(a)]);
    const geometry = new THREE.BufferGeometry().setFromPoints(corners).setIndex(corners.map((_, k) => k));
    const mesh = new THREE.Mesh(geometry, material);
    if (i > 3) mesh.position.copy(point(400));
    map.add(mesh);
  }
  map.rotation.x = -Math.PI / 2;
  const trace = createWalls(map);
  let hits = 0;
  for (let i = 0; i < 600; i++) {
    const from = point(1800);
    const direction = i % 10 ? point(1).normalize() : new THREE.Vector3().setComponent(i % 3, i % 20 ? 1 : -1);
    const far = 3000 * random();
    const expected = new THREE.Raycaster(from, direction, 0, far).intersectObject(map)[0]?.distance ?? far;
    assert.ok(Math.abs(trace(from, direction, far) - expected) < 1e-3, 'the walk along the ray misses no wall');
    if (expected < far) hits++;
  }
  assert.ok(hits > 100, `only ${hits} rays meet a wall`);
}

export async function checkShoulder() {
  checkWalls();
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

  const eye = new THREE.Vector3();
  const back = new THREE.Vector3(0, 0, 1);
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial());
  const distance = (x: number, z: number) => {
    wall.position.set(x, 0, z);
    return clearDistance(solidOf(wall), eye, back, 150);
  };
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshBasicMaterial());
  floor.rotation.x = -Math.PI / 2;
  const ground = createWalls(floor);
  const ramp = createWalls(new THREE.Mesh(new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2).rotateZ(Math.atan(0.5))));
  const model = new THREE.Group().rotateY(Math.PI / 2);
  for (const scale of [40, 64]) {
    model.scale.setScalar(scale);
    const rise = footGround(model, ramp);
    assert.ok(Math.abs(rise(0, 0.4) - 0.2) < 1e-6, 'slope follows the rotated model at both orbit scales');
    assert.equal(rise(0, -0.4), 0, 'a drop does not drag the foot down');
  }
  const ledge = createWalls(new THREE.Mesh(new THREE.PlaneGeometry(100, 100).rotateX(-Math.PI / 2).translate(55, 10, 0)));
  const step = footGround(model, ledge);
  assert.ok(step(0, 0.1) > 0 && step(0, 0.1) < step(0, 0.3), 'a step lifts the foot gradually');
  const beside = createWalls(new THREE.Mesh(new THREE.PlaneGeometry(100, 100).rotateX(-Math.PI / 2).translate(61, 20, 0)));
  assert.ok(footGround(model, beside)(0, 0.1) <= 0.02, 'a ledge beside the boot cannot raise it a full step');
  model.position.y = -22;
  assert.equal(footGround(model, ledge)(0, 0.3), 0, 'ignore overhead geometry');

  const feet = new THREE.Vector3(0, 180, 0);
  assert.equal(orbitClearance(null, feet, 100), 0);
  assert.equal(orbitClearance(ground, feet, 0), 0);
  assert.equal(orbitClearance(ground, feet, 100), 120, 'limit clearance on a high cable');
  assert.equal(feet.y, 180);
  for (const y of [119, 50, 1, 0, -2]) {
    assert.equal(orbitClearance(ground, feet.setY(y), 100), Math.max(0, y), 'keep the landing surface');
  }
  const focus = new THREE.Vector3(0, 0, 250);
  const paving = createWalls(new THREE.Mesh(new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2).translate(0, -35, 120)));
  assert.equal(orbitBlocked(paving, null, eye, focus, 75), false, 'keep the street in an unobstructed orbit');
  wall.position.set(0, 0, 200);
  const barrier = createWalls(wall);
  assert.equal(orbitBlocked(barrier, null, eye, focus, 75), true);
  assert.equal(orbitBlocked(paving, barrier, eye, focus, 75), true, 'a passable prop can still hide the hero');
  wall.position.set(0, -30, 200);
  assert.equal(orbitBlocked(createWalls(wall), null, eye, focus, 75), true, 'the center clears a wall that hides the torso');
  wall.position.set(0, 0, 240);
  assert.equal(orbitBlocked(createWalls(wall), null, eye, focus, 75), false, 'leave the ground next to the hero intact');
  assert.deepEqual(focus.toArray(), [0, 0, 250]);

  assert.equal(distance(0, 170), 150);
  assert.ok(Math.abs(distance(0, 150.1) - distance(0, 149.9) - 0.2) < 1e-4, 'continuous clearance at camera range');
  assert.equal(distance(0, 12), 0);
  assert.ok(distance(30, 147) < 148, 'a door frame beside the camera');
  assert.equal(createWalls(wall)(eye, back, 200), 200, 'a center shot still clears the frame');
  assert.equal(distance(0, 6), 0);
  const map = await mapSolid();
  const warden = new THREE.Vector3(1226, 2067, -9583);
  const boom = new THREE.Vector3(25, 61, 107).normalize();
  assert.ok(openness(map, warden, boom) > 0.9, 'the camera passes through what the game lets it pass through');
  assert.equal(clearDistance(map, warden, boom, 126), 126);
  assert.ok(clearDistance(map, warden, new THREE.Vector3(0, -1, 0), 400) < 200, 'but not through the floor');
  assert.deepEqual([eye.toArray(), back.toArray()], [[0, 0, 0], [0, 0, 1]]);

  const street = new THREE.Mesh(floor.geometry, floor.material);
  street.rotation.x = -Math.PI / 2;
  street.position.y = -92;
  assert.equal(openness(solidOf(street), eye, back), 1, 'level ground leaves the camera alone');
  const side = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.MeshBasicMaterial());
  let previous = Infinity;
  for (let z = 260; z > 0; z -= 2) {
    side.position.z = z;
    const offset = new THREE.Vector3(40, 0, 110);
    avoidWalls(solidOf(side), new THREE.Vector3(0, -3, 0), new THREE.Vector3(), offset, new THREE.Vector3(20, 0, 15), new THREE.Vector3(0, 0, -1));
    const reach = offset.length();
    assert.ok(reach <= previous + 7 && Math.abs(previous - reach) < 10 || previous === Infinity, 'the camera comes in smoothly as a wall gets near');
    assert.ok(z < 40 || offset.z < z - 4, 'and stays in front of it');
    previous = reach;
  }

  const shiv = heroCamera(19);
  assert.deepEqual([distanceAt(shiv.far, 0), distanceAt(shiv.far, 90), distanceAt(shiv.far, -90)], [shiv.far[2], shiv.far[3], shiv.far[1]]);
  assert.ok(heroCamera(999).pivot[0] > 0, 'a hero without a camera of its own still gets one');
  const moves = new Uint16Array(64).fill(ON_GROUND).fill(ON_GROUND | SLIDE, 20, 40).fill(DUCKED, 50);
  const upright = (sample: number) => standing(moves, sample, 1 / 64);
  assert.deepEqual([10, 20, 35, 40, 48, 60].map(upright), [1, 1, 0, 0, 1, 1], 'a slide lowers the camera and a tuck in the air does not');
  assert.ok(upright(23) > 0.2 && upright(23) < 0.5 && upright(22.5) > upright(23));

  const health = new Uint16Array(900).fill(100).fill(0, 100, 800);
  const hero = { ...replayFixture().heroes[0], heroId: 19, health, moves: new Uint16Array(900).fill(ON_GROUND), motion: new Float32Array(3600),
    maxHealth: health, souls: new Uint32Array(900), ang: new Float32Array(1800), pos: new Float32Array(2700).fill(5000, 350 * 3), camera: undefined, zoom: undefined, view: undefined };
  const replay = replayFixture({ heroes: [hero], sampleCount: 900, ticksPerSample: 1, tickRate: 64 });
  const body = new THREE.Vector3(0, 0, 20);
  const at = (tick: number, dolly = { out: 0, along: 0 }) => {
    const { pivot, back, right, fov } = shoulderView(replay, hero, tick, dolly, createShoulderView(),
      tick >= 100 && tick < 420 ? { seconds: (tick - 100) / 64, body } : undefined);
    return { x: pivot.x, z: pivot.z, back, right, fov };
  };
  const alive = at(99);
  assert.deepEqual(alive, { x: 0, z: shiv.pivot[0], back: shiv.far[2], right: shiv.far[0], fov: 90 });
  assert.deepEqual(at(100), alive, 'a death starts from the living view');
  assert.deepEqual(at(164), { x: 0, z: 20 + 0.85 * shiv.pivot[0], back: 300, right: 0, fov: 90 }, 'and moves back from the body');
  assert.equal(at(349).x, 0);
  assert.equal(at(350).x, 5000, 'then waits with the player at the base');
  assert.deepEqual([at(800).back, at(800).fov], [150, 72]);
  assert.deepEqual([at(864).back, at(864).fov], [shiv.far[2], 90], 'settled a second after the return');
  assert.deepEqual([at(50, { out: 1, along: 0 }).back, at(50, { out: 1, along: 1 }).back, at(50, { out: 1, along: 1 }).right], [80, 330, 0]);

  // A walk along x at 128 units a second, through a pole and a building and past another pole.
  const pos = Float32Array.from({ length: 2700 }, (_, i) => i % 3 ? 0 : Math.floor(i / 3) * 2);
  const walker = { ...hero, health: new Uint16Array(900).fill(100), pos };
  const walk = replayFixture({ heroes: [walker], sampleCount: 900, ticksPerSample: 1, tickRate: 64 });
  const world = new THREE.Group();
  world.rotation.x = -Math.PI / 2;
  world.updateMatrixWorld(true);
  const block = (x: number, z: number, size: number, tall = 340) => {
    const geometry = new THREE.BoxGeometry(size, tall, size);
    geometry.deleteAttribute('normal').deleteAttribute('uv');
    return mergeVertices(geometry.translate(x, tall / 2, z));
  };
  const tiles = [block(600, 0, 64), block(1000, 60, 64), block(1500, 0, 90, 500)];
  const solid = heroSolid(tiles, walk, walker, world);
  const camera = new THREE.PerspectiveCamera();
  const reach = (against: typeof solid, tick: number) => {
    const view = shoulderView(walk, walker, tick, { out: 0, along: 0 }, createShoulderView());
    hole = placeCamera(walk, walker, tick, view, world, against, camera, 1, createSolid([]));
    return camera.position.distanceTo(view.pivot);
  };
  let hole = 0;
  const jump = (against: typeof solid) => {
    let most = 0;
    for (let tick = 220; tick < 420; tick++) most = Math.max(most, Math.abs(reach(against, tick + 1) - reach(against, tick)));
    return most;
  };
  assert.ok(jump(createSolid(tiles)) > 60);
  assert.ok(jump(solid) < 5, 'the camera stays put while the player walks through a prop that the recorded map did not have');
  assert.deepEqual([345, 200].map((tick) => (reach(solid, tick), hole > 0)), [true, false], 'and does not draw that prop over the player');
  const through = (x: number, z: number) => {
    const from = new THREE.Vector3(x, 60, z - 200);
    solid.around(new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(x, 60, z), new THREE.Vector3(500, 100, 500)));
    return solid.trace(from, back, 400);
  };
  assert.deepEqual([through(600, 0), through(1000, 60), through(1500, 0)], [400, 168, 155], 'but other props and buildings still stop it');

  const above = new THREE.Vector3();
  const slab = (tall: number, drift: number) => {
    const rink = createSolid([block(0, 0, 1500, tall)]);
    rink.walk(above.setY(tall + 5), new THREE.Vector3(drift, tall - 5, 0));
    return rink.around(new THREE.Box3(new THREE.Vector3(-9, 0, -9), new THREE.Vector3(9, 600, 9)));
  };
  assert.deepEqual([slab(56, 2), slab(56, 20), slab(500, 2)], [false, true, true], 'a floor that a player falls through was not there, unlike a building that an ability leads through');

  const paneOf = (z: number) => solidOf(new THREE.Mesh(new THREE.PlaneGeometry(400, 400).translate(0, 0, z)));
  const nothing = createSolid([]);
  const lens = new THREE.Vector3(0, 0, 110);
  const near = new THREE.Vector3(0, 0, 15);
  const ahead = new THREE.Vector3(0, 0, -1);
  assert.equal(holeDepth(nothing, nothing, eye, lens, ahead, near), 0, 'the map is drawn whole');
  assert.equal(holeDepth(nothing, paneOf(80), eye, lens, ahead, near), 75, 'except where the camera has passed through something');
  assert.equal(holeDepth(nothing, paneOf(-60), eye, lens, ahead, near), 0, 'and not for what is behind the player');
  const hemmed = holeDepth(solidOf(new THREE.Mesh(new THREE.PlaneGeometry(400, 400).translate(0, 0, -40))), paneOf(80), eye, lens, ahead, near);
  assert.ok(hemmed > 0 && hemmed < 60, 'less so in front of a wall');

  assert.deepEqual([solidity(10, 50), solidity(50, 50), solidity(60, 100) < 1], [0.4, 1, true]);
}
