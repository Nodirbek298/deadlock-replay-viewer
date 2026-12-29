import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

import { followFigure, recipeLayers, recipeTasks, sequencePoses, thinned } from '../src/replay/figures.ts';
import { layerClip, layerMask, layerPhase, layerWeight, packLayer } from '../src/replay/layers.ts';
import { placeFigure, sampleUnit } from '../src/replay/sample.ts';
import type { UnitState } from '../src/replay/sample.ts';
import type { Figure, Look, Replay } from '../src/replay/types.ts';
import unitModels from '../src/replay/unitModels.json' with { type: 'json' };
import { createDebris, shapeOf } from '../src/viewer/debris.ts';
import { createFigureModel, createKit, sizeOf } from '../src/viewer/figureModel.ts';
import { canWait, createFigures } from '../src/viewer/figures.ts';
import { readGlb } from './split-map.ts';

const { DEG2RAD, RAD2DEG } = THREE.MathUtils;
const file = (name: string) => new URL(`../public/game/units/${name}.glb`, import.meta.url);
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
loader.register((parser) => ({
  name: 'geometryOnly',
  beforeRoot() {
    for (const part of parser.json.meshes) for (const primitive of part.primitives) delete primitive.material;
    return Promise.resolve();
  },
}));

async function loadModel(name: string) {
  const data = await readFile(file(name));
  const gltf = await loader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '');
  return { gltf, kit: await createKit(gltf, 0) };
}

/** Packs values of the given numbers of bits, lowest first. */
function bytesOf(...fields: [value: number, bits: number][]) {
  const bytes: number[] = [];
  let bit = 0;
  for (const [value, bits] of fields) {
    for (let i = 0; i < bits; i++, bit++) bytes[bit >> 3] = (bytes[bit >> 3] ?? 0) | ((value >> i) & 1) << (bit & 7);
  }
  return bytes;
}

function checkRecipes() {
  const width = 3, clip = 4, sample: [number, number] = [1, 4];
  // Two clips blended, and a third over them on the bones of the second mask.
  const tasks = recipeTasks(bytesOf([width, 4], [5, width], sample, sample, [6, 4], [0, width], [1, width], sample, [9, 4], [2, width], [3, width]));
  assert.deepEqual(tasks.map(({ type }) => type), [1, 1, 6, 1, 9]);
  // The width of a clip's number leaves room for the count itself.
  const info = { clips: Array(8).fill(1), masks: 2 };
  const layers = recipeLayers(tasks, bytesOf([0, 24], [0, 8], [3, clip], [32768, 16], [1, clip], [0, 16], [51, 8], [0, 1],
    [4, clip], [65535, 16], [255, 8], [1, 1], [1, 5], [0, 3], [1, 2]), info);
  assert.deepEqual(layers.map((layer) => [layerClip(layer), layerMask(layer)]), [[3, 0], [1, 0], [4, 2]]);
  assert.deepEqual(layers.map((layer) => Math.round(layerWeight(layer) * 100)), [80, 20, 100]);
  assert.deepEqual(layers.map((layer) => Math.round(layerPhase(layer) * 100)), [50, 0, 100]);
  assert.deepEqual(recipeTasks(bytesOf([width, 4], [1, width], [6, 4], [0, width], [1, width])), [], 'a task cannot start from a later one');

  const kept: number[] = [];
  const line = thinned<{ tick: number; values: number[] }>([0.5], ({ tick }) => kept.push(tick));
  for (const [tick, value] of [[0, 0], [4, 4], [8, 8], [12, 12], [16, 0], [20, 0]]) line.add({ tick, values: [value] });
  line.end();
  assert.deepEqual(kept, [0, 12, 16, 20], 'only what leaves the line stays');

  let height = 0;
  const grenade = { getField: () => undefined } as unknown as Parameters<ReturnType<typeof followFigure>['sample']>[0];
  const flight = followFigure(64, () => [0, 0, height, 0, 0, 0, 1], true);
  for (const [tick, z] of [[1, 0], [1, 0], [2, 9], [3, 0]]) {
    height = z;
    flight.sample(grenade, tick, tick);
  }
  flight.end(4);
  assert.deepEqual([...flight.figure.path!].filter((_, i) => i % 8 === 3), [0, 9, 0], 'a flight keeps its arc though it is sampled twice in its first tick');
}

function checkPlaces() {
  const replay = { tickRate: 64, ticksPerSample: 2, unitStride: 2 } as Replay;
  const unit = { handle: 7, team: 0, start: 2, pos: Int16Array.of(0, 0, 0, 0, 12, 6, 3, 90) } as const;
  const state = {} as UnitState;
  assert.equal(sampleUnit(replay, unit, 12.1, state), null, 'despawn');
  for (const end of ['dormantTick', 'deathTick'] as const) {
    const gone = { ...unit, [end]: 16 };
    assert.equal(sampleUnit(replay, gone, 7, state), null);
    assert.deepEqual(sampleUnit(replay, gone, 15, state), { x: 12, y: 6, z: 3, yaw: 90 }, 'retain the final firing frame');
    assert.equal(sampleUnit(replay, gone, 16, state), null, 'only its pieces are left');
    assert.equal(sampleUnit(replay, gone, 10, state)?.x, 6, 'rewind');
  }
  const full = { ...replay, ticksPerSample: 1, unitStride: 1 };
  const moving = { ...unit, pos: Int16Array.of(0, 0, 0, 0, 7, 0, 0, 0, 7, 0, 0, 0, 14, 0, 0, 0) };
  assert.equal(sampleUnit(full, moving, 3.5, state)?.x, 7);

  const path = Float32Array.of(0, 0, 0, 0, 170, 8, 80, 0, 0, 190, 12, 900, 0, 0, 190);
  const at = (tick: number) => {
    placeFigure({ path } as Figure, tick, state);
    return [state.x, state.yaw];
  };
  assert.deepEqual([-5, 4, 8, 11, 12, 99, 4].map(at), [[0, 170], [40, 180], [80, 190], [80, 190], [900, 190], [900, 190], [40, 180]], 'jumps are not walked');
}

/** The parts of a material the viewer's shaders cannot do without. */
function checkMaterials() {
  for (const { name } of Object.values(unitModels.models)) {
    const bytes = readFileSync(file(name));
    const { materials, meshes } = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
    for (const { name: material, extras = {}, extensions, pbrMetallicRoughness } of materials) {
      const { cover, detail } = extras;
      if (detail || typeof cover?.second === 'object') {
        assert.ok(extensions?.KHR_materials_diffuse_transmission?.diffuseTransmissionTexture, `${material} has its second layer`);
      }
      if (cover) assert.ok(pbrMetallicRoughness.baseColorTexture, `${material} has its first layer`);
    }
    for (const { material, attributes } of meshes.flatMap(({ primitives }: { primitives: object[] }) => primitives)) {
      if (materials[material]?.extras?.jitter?.local) assert.ok('_JITTER' in attributes, `${materials[material].name} knows its vertices' places at rest`);
    }
  }
}

/** Pictures that several models have in common are files of their own. */
async function checkPictures() {
  const units = fileURLToPath(new URL('../public/game/units', import.meta.url)), users = new Map<string, number>();
  for (const name of readdirSync(units).filter((name) => name.endsWith('.glb'))) {
    const uris: string[] = (readGlb(readFileSync(join(units, name))).json.images ?? []).flatMap(({ uri }: { uri?: string }) => uri ?? []);
    for (const uri of new Set(uris)) users.set(uri, (users.get(uri) ?? 0) + 1);
  }
  assert.deepEqual([...users.keys()].sort(), readdirSync(join(units, 'pictures')).map((name) => `pictures/${name}`).sort(), 'every picture is there and has a use');
  assert.ok([...users.values()].every((count) => count > 1));

  const { sharePictures } = await import('./pictures.mjs' as string);
  const folder = mkdtempSync(join(tmpdir(), 'units-')), names = ['giftbox_1.glb', 'giftbox_2.glb'];
  try {
    mkdirSync(join(folder, 'pictures'));
    for (const name of [...names, ...users.keys()]) copyFileSync(join(units, name), join(folder, name));
    const stored = () => readdirSync(join(folder, 'pictures')), digests = () => names.map((name) => createHash('sha256').update(readFileSync(join(folder, name))).digest('hex'));
    const before = digests();
    sharePictures(folder);
    assert.deepEqual(digests(), before, 'nothing changes a second time');
    const shared = stored();
    assert.ok(shared.length && shared.length < users.size, 'unused pictures go');
    rmSync(join(folder, names[1]));
    sharePictures(folder);
    assert.equal(stored().length, 0, 'the last model that has a picture takes it back');
    const { json, bytes } = readGlb(readFileSync(join(folder, names[0])));
    assert.ok(json.images.every(({ bufferView }: { bufferView: number }) => bytes(bufferView).toString('latin1', 8, 12) === 'WEBP'));
    copyFileSync(join(units, names[1]), join(folder, names[1]));
    for (const name of shared) copyFileSync(join(units, 'pictures', name), join(folder, 'pictures', name));
    sharePictures(folder);
    assert.deepEqual(digests(), before, 'and shares it again with one that is added');
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** Each program that is drawn with for the first time stops the picture. */
async function checkPrograms() {
  const { kit } = await loadModel('trooper_amber');
  const [one, other, edged] = [{ scale: 1, own: 0, mask: 'unitHealth * 0.5' }, { scale: 2, own: 0.3, mask: 'unitHealth * 0.7' },
    { scale: 1, own: 0, mask: 1, edge: [1, 1, 1, 0, 2, 1] }].map((glow) => {
    const material = new THREE.MeshStandardMaterial();
    material.userData = { glow };
    let worn: THREE.Material | undefined;
    const figure = createFigureModel({ ...kit, materials: kit.materials.map(() => material) });
    figure.object.traverse((object) => { if (object instanceof THREE.Mesh) worn ??= object.material; });
    return worn!.customProgramCacheKey();
  });
  assert.equal(one, other, 'materials that differ in nothing but numbers share a program');
  assert.notEqual(one, edged);
}

/** While a match plays, only the models of what is in view come without delay. */
async function checkLoading() {
  const realFetch = globalThis.fetch, asked: string[] = [];
  globalThis.fetch = async (url) => {
    asked.push(/units\/(.+)\.glb/.exec(String(url))![1]);
    return new Response('no model');
  };
  try {
    const distances = new Map([['farther', 2500], ['ahead', 1000], ['nearest', 150]]);
    const figures = ['start', ...Array.from({ length: 12 }, (_, i) => `behind${i}`), ...distances.keys()].map((model, i): Figure => ({
      looks: [{ tick: i ? 100 : 0, model, skin: 0, scale: 1, mask: 1, invulnerable: false }], until: 9999, poses: new Uint32Array(), width: 1,
      path: Float32Array.of(0, distances.get(model) ?? -5000, 0, 0, 0),
    }));
    const replay = { heroes: [], units: [], objectives: [], figures, tickRate: 64, unitStride: 1, ticksPerSample: 1, sampleCount: 9999 } as unknown as Replay;
    const units = createFigures(replay, new THREE.Group(), async () => {}, () => {});
    const eye = new THREE.Vector3(), frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().makeOrthographic(0, 3000, 1000, -1000, -1000, 1000));
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    for (let tick = 101; tick < 119; tick++) {
      units.update(tick, frustum, eye, null, () => true);
      await wait(16);
    }
    assert.ok(asked.includes('ahead') && asked.length < 10, `loaded ${asked} while playing`);
    assert.deepEqual(asked.filter(name => distances.has(name)), ['nearest', 'ahead', 'farther'], 'visible models load nearest first');
    await wait(600);
    assert.equal(new Set(asked).size, figures.length, 'the rest comes as soon as the match is paused');
  } finally {
    globalThis.fetch = realFetch;
  }
}

async function checkModels() {
  for (const team of ['amber', 'sapphire']) {
    const { gltf, kit } = await loadModel(`trooper_${team}`);
    const trooper = createFigureModel(kit);
    const world = new THREE.Group().add(trooper.object);
    const model = trooper.object.children[0];
    const shown = () => {
      const names: string[] = [];
      model.traverse((object) => { if (object instanceof THREE.Mesh && object.visible && object.parent!.visible) names.push(object.name.split(/01_?/).pop()!); });
      return names;
    };
    const look: Look = { tick: 0, model: '', skin: 0, scale: 1, mask: 5, invulnerable: false };
    const running = gltf.animations.find((clip) => /run/.test(clip.name) && !clip.userData.additive)?.userData.index;
    assert.ok(typeof running === 'number' && Number.isInteger(running) && running >= 0 && running < 128);
    const figure: Figure = {
      looks: [look, { ...look, tick: 8, scale: 1.1, mask: 18 }], until: 99, width: 2,
      poses: Uint32Array.of(0, packLayer(running, 0, 1, 0), 16, packLayer(running, 0, 1, 32768)),
    };
    const parts = (number: number) => {
      trooper.wear(figure.looks[number], false);
      return [shown().length, shown().some((name) => /fractured/.test(name)), shown().some((name) => /low/.test(name))];
    };
    const [whole, ...damage] = parts(0);
    assert.deepEqual(damage, [false, false]);
    assert.deepEqual(parts(1), [whole, true, true], 'the cracked body and the low head replace the whole ones');
    parts(0);
    for (const [number, tick, size] of [[0, 0, 1], [0, 6, 1.05], [1, 8, 1.1]]) {
      assert.ok(Math.abs(sizeOf(figure, number, tick) - size) < 1e-6, 'grows into the next size');
    }

    const foot = (tick: number) => {
      trooper.pose(figure, tick, 64, 1);
      world.updateMatrixWorld(true);
      return model.getObjectByName('ankle_L')!.getWorldPosition(new THREE.Vector3());
    };
    const step = foot(2);
    assert.ok(foot(10).distanceTo(step) > 5, 'the legs move between two recorded poses');
    assert.ok(foot(2).distanceTo(step) < 1e-4, 'rewind');
    assert.ok(new THREE.Box3().setFromObject(model, true).min.z > -4, 'the feet are on the ground');

    const barrel = () => {
      const turn = trooper.muzzle!.getWorldQuaternion(new THREE.Quaternion());
      return [trooper.muzzle!.getWorldPosition(new THREE.Vector3()), new THREE.Vector3(1, 0, 0).applyQuaternion(turn)];
    };
    const [tip, along] = barrel();
    world.position.set(90, -20, 40);
    world.rotation.z = Math.PI / 2;
    const [moved, turned] = barrel();
    assert.ok(moved.distanceTo(tip.applyQuaternion(world.quaternion).add(world.position)) < 1e-3, 'the muzzle follows the current place before rendering');
    assert.ok(turned.distanceTo(along.applyQuaternion(world.quaternion)) < 1e-4);
    world.position.setScalar(0);
    world.rotation.z = 0;
    world.updateMatrixWorld(true);

    const body = model.getObjectByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh;
    const shared = body.material;
    trooper.wear(look, false, 0.25);
    assert.notEqual(body.material, shared, 'fading one body leaves the shared skin alone');
    const worn = trooper.flash();
    assert.equal(worn.unitFade.value, 0.25);
    trooper.wear(look, false);
    assert.equal(worn.unitFade.value, 1, 'orbit, rewind and reuse restore the whole body');

    const pieces = model.children.filter((child) => child.userData.piece);
    assert.ok(pieces.length > 5 && pieces.every((piece) => !piece.visible));
    const places = () => pieces.map((piece) => piece.position.clone());
    const low = { center: new THREE.Vector3(), floor: 0, seed: 7 }, high = { ...low, center: new THREE.Vector3(0, 5, 0) };
    const shatter = (seconds: number, burst = low) => {
      trooper.wear(look, true);
      trooper.shatter(burst, seconds);
    };
    shatter(0);
    const start = places();
    assert.deepEqual(shown().length, pieces.length, 'nothing but pieces');
    shatter(0.3);
    const flying = places();
    flying.forEach((place, i) => assert.ok(place.distanceTo(start[i]) > 0.5));
    shatter(0.99, high);
    shatter(0.3);
    places().forEach((place, i) => assert.ok(place.distanceTo(flying[i]) < 1e-6, 'pieces rewind exactly'));
    shatter(kit.remains);
    assert.ok(pieces.every((piece) => !piece.visible), 'pieces fade');
    assert.deepEqual(parts(0), [whole, false, false], 'a pooled trooper is whole again');
  }
}

/** Models without a graph play their own sequences, by number. */
async function checkSequences() {
  const phases = (rows: number[][]) => rows.map(([tick, layer]) => [tick, Math.round(layerPhase(layer) * 100)]);
  assert.deepEqual(phases(sequencePoses(1, 40, false, 0, 10, 500)), [[10, 25], [40, 100]], 'one that ends stays at its end');
  assert.deepEqual(phases(sequencePoses(1, 40, true, 0, 10, 500)), [[10, 25], [500, 50]], 'one that loops goes on');
  const { clips } = Object.values(unitModels.models).find((model) => model.name === 'rat')!;
  const rat = createFigureModel((await loadModel('rat')).kit), pelvis = rat.object.getObjectByName('minion0_pelvis')!;
  const length = clips[1] * 64, poses = Uint32Array.from(sequencePoses(1, length, true, 0, 0, 300).flat());
  const hips = (tick: number) => {
    rat.pose({ looks: [], until: 301, poses, width: 2 }, tick, 64, 1);
    return pelvis.position.clone();
  };
  const [early, half, later] = [10, 10 + length / 2, 10 + 4 * length].map(hips);
  assert.ok(early.distanceTo(later) < 1e-3 && early.distanceTo(half) > 0.02, 'rats run in strides');
}

async function checkDebris() {
  const { gltf } = await loadModel('sinners_sacrifice');
  const pieces = gltf.scene.children.filter((child) => child.userData.piece);
  const point = new THREE.Vector3();
  assert.ok(pieces.length > 10);
  for (const piece of pieces) {
    const shape = shapeOf(piece), debris = createDebris(shape), from = piece.position.clone();
    debris.launch(new THREE.Vector3(60, 100, -30), 0.0254);
    debris.pose(piece, from, 5, -0.5);
    const rest = piece.position.clone();
    const corners = shape.corners.map((corner) => corner.clone().add(shape.middle).sub(from).applyQuaternion(piece.quaternion).add(piece.position));
    const lowest = Math.min(...corners.map(({ y }) => y));
    assert.ok(Math.abs(lowest + 0.5) < 0.005, 'pieces come to rest on the floor');
    const on = corners.filter(({ y }) => y < lowest + 0.02);
    const middle = point.copy(shape.middle).sub(from).applyQuaternion(piece.quaternion).add(piece.position);
    assert.ok(on.length > 2 && new THREE.Box3().setFromPoints(on).expandByScalar(0.01).containsPoint(middle.setY(on[0].y)), 'and lie on a side of theirs');
    debris.pose(piece, from, 20, -0.5);
    assert.ok(piece.position.distanceTo(rest) < 1e-6, 'and stay there');
  }
}

export async function checkUnits() {
  assert.ok(canWait(6500, 3, true) && canWait(3000, 1, true), 'distant rigs can share frames during playback');
  assert.ok(!canWait(6500, 3, true, true) && !canWait(3000, 1, true, true), 'a changed look cannot reuse the old head or body');
  assert.ok(!canWait(6500, 3, false) && !canWait(3000, 1, false), 'pause, scrubbing and single steps must land on the requested tick');
  assert.ok(!canWait(6500, -1, true) && !canWait(500, 1, true));
  checkRecipes();
  checkPlaces();
  checkMaterials();
  await checkPictures();
  await checkPrograms();
  await checkLoading();
  await checkModels();
  await checkSequences();
  await checkDebris();
  console.log('unit recipes, places, materials, parts and pieces ok');
}

/** Checks what a demo records of its units against itself. */
export async function checkFigures(replay: Replay) {
  const { units, objectives, tickRate, shots } = replay;
  const known = new Map(Object.values(unitModels.models).map((model) => [model.name, model]));
  const figures = [...units, ...replay.neutrals ?? [], ...objectives, ...objectives.flatMap(({ core }) => core ?? [])].flatMap(({ figure }) => figure ?? []);
  figures.push(...replay.figures ?? []);
  assert.ok(units.every(({ figure }) => figure) && objectives.every(({ figure }) => figure));
  for (const { looks, poses, width } of figures) {
    assert.ok(looks.length && looks.every(({ model, scale }, i) => known.has(model) && scale > 0 && (!i || looks[i - 1].tick < looks[i].tick)));
    const { clips, masks } = known.get(looks[0].model)!;
    for (let i = 0; i < poses.length; i += width) {
      assert.ok(!i || poses[i] > poses[i - width]);
      for (const layer of poses.subarray(i + 1, i + width)) assert.ok(!layer || clips[layerClip(layer)] > 0 && layerMask(layer) <= masks);
    }
  }
  const blows = new Map<string, number>();
  for (const { handle, tick, damage } of replay.unitHits ?? []) blows.set(`${handle} ${tick}`, (blows.get(`${handle} ${tick}`) ?? 0) + damage);
  for (const { handle, dormantTick, health, maxHealth } of units) {
    if (dormantTick === undefined || maxHealth === 1) continue;
    const left = health!.at(-1)!;
    assert.ok(left < maxHealth! * 0.4 || [-1, 0, 1].some((d) => (blows.get(`${handle} ${dormantTick + d}`) ?? 0) >= left), 'troopers leave the match only by dying');
  }

  const step = replay.unitStride * replay.ticksPerSample;
  const models = new Map<string, ReturnType<typeof createFigureModel>>();
  const misses: number[] = [], grips: number[] = [];
  const hand = new THREE.Vector3(), grip = new THREE.Vector3();
  const aim = new THREE.Vector3(), barrel = new THREE.Vector3(), turn = new THREE.Quaternion();
  let count = 0;
  for (const shot of shots) {
    if (shot.trooper === undefined || count++ % 20) continue;
    const unit = units.find(({ handle, start, deathTick, dormantTick }) => handle === shot.trooper && start * step <= shot.tick && shot.tick < (deathTick ?? dormantTick ?? Infinity));
    const name = unit?.figure?.looks[0].model ?? '';
    if (!/^trooper_/.test(name)) continue;
    if (!models.has(name)) models.set(name, createFigureModel((await loadModel(name)).kit));
    const model = models.get(name)!;
    model.pose(unit!.figure!, shot.tick, tickRate, 1);
    model.object.updateMatrixWorld(true);
    const yaw = (shot.yaw - unit!.pos[(shot.tick / step - unit!.start) * 4 + 3]) * DEG2RAD, pitch = -shot.pitch * DEG2RAD;
    aim.set(Math.cos(yaw) * Math.cos(pitch), Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch));
    grips.push(model.object.getObjectByName('hand_L')!.getWorldPosition(hand).distanceTo(model.object.getObjectByName('weaponHand_L')!.getWorldPosition(grip)));
    misses.push(barrel.set(1, 0, 0).applyQuaternion(model.muzzle!.getWorldQuaternion(turn)).angleTo(aim) * RAD2DEG);
  }
  misses.sort((a, b) => a - b);
  grips.sort((a, b) => a - b);
  assert.ok(misses.length > 100 && misses[misses.length >> 1] < 9, 'recorded poses aim rifles along the shots that leave them');
  assert.ok(grips[Math.floor(grips.length * 0.9)] < 3, 'and keep the support hand on them');
  console.log(`  ${figures.length} figures, rifles aim within ${misses[misses.length >> 1].toFixed(1)} degrees of their shots`);
}
