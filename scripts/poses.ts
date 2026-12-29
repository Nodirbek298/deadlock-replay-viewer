import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

import { checkCloth } from './clothCheck.ts';
import { heroModelFixture } from './replayFixture.ts';
import { heroAnimator } from '../src/animation/animator.ts';
import { mergeMoves, prepareClip } from '../src/animation/clips.ts';
import { bindCloth, createClothCollision } from '../src/animation/cloth.ts';
import { createFall } from '../src/animation/fall.ts';
import { createPose, sampleClip } from '../src/animation/library.ts';
import type { ClipLibrary } from '../src/animation/library.ts';
import { readClips } from './recipeCheck.ts';
import { createDashTrails } from '../src/viewer/dashTrails.ts';
import { createEquipment } from '../src/viewer/equipment.ts';
import { toSource, weaponMuzzle } from '../src/viewer/heroModel.ts';
import { heroLayers, heroUniforms } from '../src/viewer/heroShading.ts';
import { heroTimeline } from '../src/replay/timeline.ts';
import type { HeroPose } from '../src/replay/timeline.ts';
import { CHANNEL, DASH, DUCKED, LIGHT_MELEE, MELEE, MELEE_LUNGE, MELEE_WINDUP, ON_GROUND, PARRY, RELOAD, RELOAD_STEP, SLIDE, WINDUP, ZIPLINE } from '../src/replay/types.ts';
import type { HeroTrack, Replay } from '../src/replay/types.ts';

const directory = new URL('../public/game/heroes/', import.meta.url);
/** Heroes whose animation graph is not in the game yet. */
const UNRELEASED = [48, 62];
/** Heroes who ride ziplines by a tail, a tongue or something they carry. */
const HANDS_FREE = [8, 19, 20, 50, 52, 72, 79, 81, 84];
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
loader.register((parser) => ({
  name: 'geometryOnly',
  beforeRoot() {
    // Node has no image decoder. Keep material factors and alpha modes.
    for (const material of parser.json.materials ?? []) {
      for (const key of ['normalTexture', 'occlusionTexture', 'emissiveTexture', 'extensions']) delete material[key];
      for (const key of ['baseColorTexture', 'metallicRoughnessTexture']) delete material.pbrMetallicRoughness[key];
    }
    return Promise.resolve();
  },
}));

export async function model(id: number) {
  const parse = (bytes: Uint8Array) => loader.parseAsync(new Uint8Array(bytes).buffer, '');
  const gltf = await parse(await readFile(new URL(`${id}.glb`, directory)));
  const moves = await readFile(new URL(`../moves/${id}.bin`, directory)).catch(() => undefined);
  if (moves) mergeMoves(gltf, (await parse(gunzipSync(moves))).animations);
  return gltf;
}

async function checkZipline(runner: HeroTrack) {
  const rides: [number, string, [number, number, number], number?][] = [
    [4, 'finger_middle_0_R', [34, 4, 128]],
    [8, 'mcginnisbody_5', [0, 0, 92], 3260],
    [19, 'shivbody_1', [3, 0, 94], 2338],
    [20, 'tail_5', [0, 4, 97]],
    [50, 'frog_tongue_end', [42, 0, 141]],
    [52, 'darm_finger_middle_0_R', [-2, 1, 104]],
    [67, 'finger_middle_0_L', [10, 11, 90]],
    [69, 'finger_middle_0_L', [1, 1, 101]],
    [72, 'punkgoatpunkgoat_model_1', [-13, -3, 98], 2275],
    [81, 'unicornunicorn_body_6', [1, 2, 78], 7822],
  ];
  for (const [heroId, name, ziplineOffset, vertex] of rides) {
    const gltf = await model(heroId);
    bindCloth(gltf);
    const { scene, animations } = gltf;
    const moves = new Uint16Array(160).fill(ON_GROUND).fill(ZIPLINE, 8, 144);
    // A hand is on the cable once it has blended in. Whoever hangs by the body gets there within the opening clip.
    const held = vertex === undefined ? 10 : 8 + animations.find((clip) => clip.name === 'zipline_start')!.duration * 32;
    const hero = { ...runner, heroId, ziplineOffset, ziplineApproaches: [{ start: 2, end: 8 }], moves, health: new Uint16Array(160).fill(100), motion: new Float32Array(640) };
    const animate = heroAnimator(scene, animations, hero, 1 / 32);
    const [forward, left, up] = ziplineOffset;
    const anchor = new THREE.Vector3(left, up, forward).multiplyScalar(0.0254);
    const grip = scene.getObjectByName(name)!;
    const coat = heroId === 19 ? scene.getObjectByName('coat_0') : undefined;
    const hem = coat?.getObjectByName('coat_end');
    const chain = scene.getObjectByName('reliquary_0');
    const tip = chain?.getObjectByName('reliquary_end');
    const hanging = chain?.quaternion.clone();
    if (heroId === 19) {
      assert.ok(coat && hem && chain && tip);
    }
    const point = new THREE.Vector3();
    const before = new THREE.Vector3();
    for (const size of [1, 1.6]) {
      for (const sample of [0, 4, 6.5, 8, 8.5, 10, 11.5, 16, 44.5, 86, 120, 141, 146, 159, 44.5, 8, 0]) {
        animate({ sample, seconds: sample / 32, pitch: 40, turn: -50, sinceShot: Infinity, sinceCast: Infinity,
          sinceDeath: Infinity, ability: '', meshMask: 2n }, size);
        if (coat && hem && sample >= held && sample < 144) {
          const shoulder = coat.getWorldPosition(point).y;
          assert.ok(hem.getWorldPosition(point).y < shoulder - 0.5, 'jacket hangs below the inverted rider');
        }
        if (chain && tip && hanging) {
          if (sample >= held && sample < 144) {
            const belt = chain.getWorldPosition(point).y;
            assert.ok(tip.getWorldPosition(point).y < belt - 0.25, 'chain hangs below the belt on the zipline');
          } else if (sample === 0 || sample === 159) {
            assert.ok(chain.quaternion.angleTo(hanging) < 0.001, 'the chain returns to its original pose off the cable');
          }
        }
        if (vertex !== undefined) {
          assert.ok(grip instanceof THREE.SkinnedMesh);
          scene.updateMatrixWorld(true);
          grip.localToWorld(grip.getVertexPosition(vertex, point));
        } else grip.getWorldPosition(point);
        if ((sample >= 2 && sample < held) || (sample >= 144 && sample < 149)) {
          if (heroId === 20) assert.ok(scene.getObjectByName('tail_4')!.scale.x < 1.4, 'tail stretched on transition');
          continue;
        }
        if (moves[Math.floor(sample)] & ZIPLINE) {
          if (heroId === 20) {
            const loop = new THREE.Box3();
            for (const i of [4, 5, 6, 7]) loop.expandByPoint(scene.getObjectByName('tail_' + i)!.getWorldPosition(point).multiplyScalar(size));
            assert.ok(loop.expandByScalar(0.001).containsPoint(anchor), 'tail should wrap around cable');
          } else assert.ok(point.multiplyScalar(size).distanceTo(anchor) < 0.001, `${heroId} lost cable at ${sample}`);
        } else if (sample === 0) {
          if (before.lengthSq()) assert.ok(point.distanceTo(before) < 0.001, `${heroId} grip drift on rewind`);
          before.copy(point);
        } else assert.ok(scene.position.length() < 0.001, 'rider offset survived dismount');
      }
    }
  }
  console.log(`${rides.length} zipline rigs checked at both camera scales`);
}

async function checkMoves(runner: HeroTrack) {
  const { scene, animations } = await model(19);
  const size = 256;
  const moves = new Uint16Array(size).fill(ON_GROUND).fill(ON_GROUND | DASH, 10, 56)
    .fill(ON_GROUND | DASH, 130, 150).fill(ON_GROUND | SLIDE, 150, 170).fill(0, 200, 236);
  const motion = new Float32Array(4 * size);
  const pos = new Float32Array(3 * size);
  for (let i = 0; i < size; i++) motion.set([0, 300, 0, 0.33], i * 4);
  for (let i = 200; i < 236; i++) pos[i * 3 + 2] = 5 * (i - 199);
  const hero = { ...runner, heroId: 19, moves, motion, pos, airJumps: [218], health: new Uint16Array(size).fill(100) };
  const animate = heroAnimator(scene, animations, hero, 1 / 64);
  const sample = (sample: number) => animate({ sample, seconds: sample / 64, pitch: 4, turn: -50,
    sinceShot: Infinity, sinceCast: Infinity, ability: '', sinceDeath: Infinity });
  const point = (name: string) => scene.getObjectByName(name)!.getWorldPosition(new THREE.Vector3());
  const parts: THREE.SkinnedMesh[] = [];
  scene.traverse((mesh) => { if (mesh instanceof THREE.SkinnedMesh) parts.push(mesh); });
  const vertex = new THREE.Vector3();
  const over = (from: number, to: number) => {
    let turned = 0;
    for (let i = from; i < to; i++) {
      sample(i);
      if (point('head').y < point('pelvis').y) turned++;
    }
    return turned;
  };
  assert.ok(over(10, 30) > 5, 'a ground dash flips over');
  for (const offset of [3, 9.5, 14]) {
    sample(10 + offset);
    const head = point('head');
    sample(130 + offset);
    assert.ok(head.distanceTo(point('head')) < 1e-5, 'a later slide must not retime the roll');
  }
  sample(80);
  const recovering = point('pelvis');
  sample(126);
  assert.ok(recovering.distanceTo(point('pelvis')) > 0.02, 'the roll finishes after its recorded burst ends');
  assert.ok(sample(165).slide > 0.99, 'a slide cancels the roll');
  assert.ok(sample(169).slide > 0.99 && sample(190).slide === 0);
  for (let i = 12; i < 100; i += 2) {
    sample(i);
    scene.updateMatrixWorld(true);
    let bottom = Infinity;
    for (const part of parts) {
      for (let j = 0; j < part.geometry.attributes.position.count; j += 4) {
        bottom = Math.min(bottom, part.getVertexPosition(j, vertex).applyMatrix4(part.matrixWorld).y);
      }
    }
    assert.ok(bottom > -0.25 && bottom < (i < 30 ? 1 : 0.5), `roll at ${bottom}m from the ground at ${i}`);
  }
  const ankle = () => point('ankle_R').y - point('pelvis').y;
  sample(214);
  const falling = ankle();
  sample(224);
  assert.ok(Math.abs(ankle() - falling) > 0.03, 'a double jump kicks off again');
  const hips = point('pelvis');
  for (const i of [30, 240, 150, 224]) sample(i);
  assert.ok(hips.distanceTo(point('pelvis')) < 1e-6, 'rewinding repeats the jump');
  sample(180);
  const standing = point('ankle_R').y;
  sample(242);
  assert.ok(Math.min(point('ankle_R').y, point('ankle_L').y) > -0.02 && standing > 0, 'a landing keeps the boots on the ground');
}

async function checkThrow(runner: HeroTrack) {
  const { scene, animations } = await model(4);
  const size = 48;
  const hero = { ...runner, heroId: 4, moves: new Uint16Array(size).fill(ON_GROUND), motion: new Float32Array(size * 4),
    health: new Uint16Array(size).fill(100), pos: new Float32Array(size * 3), ang: new Float32Array(size * 2),
    maxHealth: new Uint16Array(size).fill(100), souls: new Uint32Array(size) };
  for (let i = 0; i < size; i++) hero.motion[i * 4] = 90;
  const cast = { tick: 12, hero: 0, ability: 'ability_blood_bomb' };
  const flight = { ...cast, team: hero.team, start: 12, radius: 6, pos: Float32Array.of(0, 0, 70, 0, 0, 70, 3, 20, 71) };
  const replay = { tickRate: 64, ticksPerSample: 1, sampleCount: size, heroes: [hero], hits: [], shots: [],
    casts: [cast], projectiles: [flight] } as unknown as Replay;
  const timeline = heroTimeline(replay, 0);
  const animate = heroAnimator(scene, animations, hero, 1 / 64, await readClips(4));
  const point = (joint: string) => scene.getObjectByName(joint)!.getWorldPosition(new THREE.Vector3());
  const arm = (tick: number) => {
    timeline.update(tick);
    animate(timeline.pose);
    return point('hand_R').sub(point('arm_upper_R'));
  };
  const rest = arm(2);
  assert.equal(timeline.update(11), undefined, 'pose interpolation does not fire the cast early');
  assert.equal(timeline.pose.sinceCast, Infinity);
  assert.equal(timeline.update(12), cast);
  assert.ok(arm(12).distanceTo(rest) < 0.05, 'the arm starts to move with the release');
  const release = arm(20);
  assert.ok(release.distanceTo(rest) > 0.1, 'throw with the clip of the ability');
  arm(40);
  assert.ok(arm(20).distanceTo(release) < 1e-5 && arm(2).distanceTo(rest) < 1e-5, 'throw rewinds cleanly');
  for (const projectiles of [[], [flight, flight], [{ ...flight, hero: undefined }], [{ ...flight, start: 13 }]]) {
    const other = heroTimeline({ ...replay, projectiles }, 0);
    other.update(12);
    assert.equal(other.pose.throw, undefined, 'require a unique owner, ability and launch tick');
  }
  hero.moves[11] |= RELOAD;
  const occupied = heroTimeline(replay, 0);
  const releaseAt = (tick: number) => {
    occupied.update(tick);
    return occupied.pose.throw;
  };
  assert.equal(releaseAt(11), undefined, 'keep the prior reload intact');
  assert.equal(releaseAt(11.5)?.lead, 1 / 64, 'interpolate only between the last busy sample and the release');
}

/** Recorded feet are pulled to bones that run along with the ankles, whether or not the model has them. */
function checkReach(library: ClipLibrary, heroId: number) {
  const clip = library.clips.find((clip) => clip && /^(weapon_)?run_n$/.test(clip.name));
  const run = clip && createPose(library.bones.length);
  if (!run) return;
  const point = (name: string) => {
    const at = new THREE.Vector3();
    for (let bone = library.bones.indexOf(name); bone >= 0; bone = library.parents[bone]) {
      at.multiply(new THREE.Vector3().fromArray(run.scale, bone * 3)).applyQuaternion(new THREE.Quaternion().fromArray(run.rotation, bone * 4))
        .add(new THREE.Vector3().fromArray(run.position, bone * 3));
    }
    return at;
  };
  for (const side of ['L', 'R']) {
    if (!library.bones.includes(`leg_${side}_IKTARGET`) || !library.bones.includes(`ankle_${side}`)) continue;
    for (const phase of [0, 0.3, 0.6]) {
      sampleClip(library, clip, phase, run);
      const gap = point(`leg_${side}_IKTARGET`).distanceTo(point(`ankle_${side}`));
      assert.ok(gap < 0.2, `${heroId} runs with a foot ${gap}m from where the game wants it`);
    }
  }
}

/** Every hero has to answer to each kind of action with the clips the game has for it. */
async function checkDeeds(scene: THREE.Object3D, clips: THREE.AnimationClip[], runner: HeroTrack) {
  const moves = new Uint16Array(32);
  const hero = { ...runner, moves, motion: new Float32Array(128), health: new Uint16Array(32).fill(100) };
  const library = await readClips(hero.heroId);
  const act = heroAnimator(scene, clips, hero, 1 / 32, library);
  const stand: HeroPose = { sample: 8, seconds: 0.25, pitch: 0, turn: 0, sinceShot: Infinity, sinceCast: Infinity, ability: '', sinceDeath: Infinity };
  const melee = { tick: 0, start: 0, lunge: 0.3, strike: 0.5, end: 1.2, light: false };
  const deeds: [string, Partial<HeroPose>, number?][] = [
    ['looks up', { pitch: -40 }], ['turns its aim', { turn: 60 }], ['shoots', { sinceShot: 0.08 }],
    ['reloads', { reloadPhase: 0.4, reloadCycle: 0.4 }, RELOAD], ['parries', {}, PARRY],
    ['punches', { melee: { ...melee, light: true } }], ['winds up', { melee }],
    ['strikes', { seconds: 0.65, melee }], ['casts', { sinceCast: 0.1, ability: 'unknown' }],
  ];
  const joints: THREE.Bone[] = [];
  scene.traverse((node) => { if (node instanceof THREE.Bone) joints.push(node); });
  const spelling = new Map(joints.map(({ name }) => [name.toLowerCase(), name]));
  for (const bone of library.bones) {
    const name = spelling.get(bone.toLowerCase()) ?? bone;
    assert.ok(library.bones.includes(name), `${hero.heroId} moves ${bone}, but the model calls it ${name}`);
  }
  checkReach(library, hero.heroId);
  const places = joints.map(() => new THREE.Vector3());
  const turns = joints.map(() => new THREE.Quaternion());
  const place = new THREE.Vector3();
  const hips = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const size = new THREE.Vector3();
  for (const [deed, change, state = 0] of deeds) {
    moves.fill(ON_GROUND);
    act(stand);
    scene.updateMatrixWorld(true);
    joints.forEach((joint, i) => joint.matrixWorld.decompose(places[i], turns[i], size));
    moves.fill(ON_GROUND | state);
    act({ ...stand, ...change });
    scene.updateMatrixWorld(true);
    scene.getObjectByName('pelvis')!.getWorldPosition(hips);
    let moved = 0;
    joints.forEach((joint, i) => {
      joint.matrixWorld.decompose(place, turn, size);
      if (/^((spine|arm|hand|leg|ankle)_|head$)/.test(joint.name)) assert.ok(place.distanceTo(hips) < 3, `${hero.heroId} ${deed} with a loose ${joint.name}`);
      moved = Math.max(moved, place.distanceTo(places[i]), turn.angleTo(turns[i]));
    });
    assert.ok(moved > 0.02, `${hero.heroId} ${deed} without moving`);
  }
}

async function fallOf(heroId: number, scene: THREE.Object3D) {
  const data = JSON.parse(await readFile(new URL(`../ragdolls/${heroId}.json`, directory), 'utf8'));
  const fall = createFall(scene, data);
  assert.ok(fall, `hero ${heroId} lacks a bone of its ragdoll`);
  return { fall, bones: data.parts.map(({ bone }: { bone: string }) => scene.getObjectByName(bone)!) as THREE.Object3D[] };
}

export async function checkModels(runner: HeroTrack) {
  await checkThrow(runner);
  await checkMoves(runner);
  checkCloth(await model(4));
  await checkZipline(runner);
  let loops = 0;
  let cycles = 0;
  const uniforms = heroUniforms();
  let falls = 0;
  let attached = 0;
  let acting = 0;
  const files = (await readdir(directory)).filter((name) => /^\d+\.glb$/.test(name));
  assert.ok(files.length);
  const motion = new Float32Array(4);
  const hero = { ...runner, motion, moves: Uint16Array.of(ON_GROUND), health: Uint16Array.of(100) };
  const pose = { sample: 0, seconds: 0, pitch: 0, turn: 0, sinceShot: Infinity, sinceCast: Infinity, ability: '', sinceDeath: Infinity };
  const previous = new THREE.Vector3();
  const position = new THREE.Vector3();
  const top = new THREE.Vector3();
  for (const file of files) {
    hero.heroId = parseInt(file, 10);
    const gltf = await model(hero.heroId);
    const landing = gltf.animations.find((clip) => clip.name === 'land');
    for (const { name, values } of landing?.tracks ?? []) {
      // The clip is added to the stride, so anything left at its end would throw the body off the ground.
      if (name === 'pelvis.position') assert.ok(Math.hypot(...values.slice(-3)) < 0.1, `${file} lands away from its feet`);
      if (name === 'pelvis.quaternion') assert.ok(Math.abs(values.at(-1)!) > 0.99, `${file} lands on its side`);
    }
    const { scene, animations } = gltf;
    assert.ok(weaponMuzzle(scene, hero.heroId), `${file} fires from nowhere`);
    scene.updateMatrixWorld(true);
    const dress = scene.getObjectByName('geistghost_4');
    if (file === '4.glb') assert.ok(dress instanceof THREE.SkinnedMesh);
    const hem: number[] = [];
    const panel: number[] = [];
    if (dress instanceof THREE.SkinnedMesh) {
      const { skinIndex } = dress.geometry.attributes;
      for (let i = 0; i < skinIndex.count; i++) {
        if (!dress.skeleton.bones[skinIndex.getX(i)].name.startsWith('$cloth')) continue;
        panel.push(i);
        if (dress.getVertexPosition(i, position).y < 0.33) hem.push(i);
      }
      assert.ok(hem.length);
    }
    bindCloth(gltf);
    const sharedGeometry = dress instanceof THREE.SkinnedMesh ? dress.geometry : undefined;
    const collide = createClothCollision(scene);
    if (dress instanceof THREE.SkinnedMesh) {
      assert.ok(collide);
      assert.notEqual(dress.geometry, sharedGeometry);
      const knee = scene.getObjectByName('leg_lower_L')!;
      const ankle = scene.getObjectByName('ankle_L')!;
      const mixer = new THREE.AnimationMixer(scene);
      for (const name of ['zipline', 'slide', 'run_n']) {
        const clip = prepareClip(animations.find((clip) => clip.name === name)!);
        mixer.clipAction(clip).play();
        const first = new Float32Array(panel.length * 3);
        for (let frame = 0; frame <= 60; frame++) {
          mixer.setTime(clip.duration * (frame % 60) / 60);
          scene.updateMatrixWorld(true);
          collide(name === 'slide' ? 1 : 0);
          knee.getWorldPosition(top);
          for (const [i, vertex] of panel.entries()) {
            dress.getVertexPosition(vertex, position);
            assert.ok(position.distanceTo(top) > 0.14, `fabric inside knee during ${name} at frame ${frame}`);
            if (!frame) position.toArray(first, i * 3);
            if (frame === 60) assert.ok(previous.fromArray(first, i * 3).distanceTo(position) < 1e-5, 'cloth moved on rewind');
          }
          top.setScalar(0);
          for (const i of hem) top.add(dress.getVertexPosition(i, position));
          const gap = top.divideScalar(hem.length).distanceTo(ankle.getWorldPosition(position));
          assert.ok(gap < 0.18, `hem detached during ${name} at frame ${frame}`);
        }
        mixer.stopAllAction();
      }
      const { position: shown } = dress.geometry.attributes;
      const rest = sharedGeometry!.attributes.position;
      const moved = () => panel.filter((i) => position.fromBufferAttribute(shown, i).distanceTo(top.fromBufferAttribute(rest, i)) > 1e-6).length;
      assert.ok(moved());
      collide(0, true);
      assert.equal(moved(), 0, 'distant cloth keeps no fold of its last solved pose');
      scene.updateMatrixWorld(true);
    }
    scene.traverse((part) => {
      if (!(part instanceof THREE.Mesh)) return;
      if (part instanceof THREE.SkinnedMesh && part.skeleton.bones.some((b) => b.name.startsWith('$cloth'))) {
        const { skinIndex, skinWeight } = part.geometry.attributes;
        const cloth = part.skeleton.bones.map((bone) => bone.name.startsWith('$cloth'));
        for (let i = 0; i < skinIndex.count; i++) {
          for (let j = 0; j < 4; j++) {
            if (cloth[skinIndex.getComponent(i, j)]) assert.equal(skinWeight.getComponent(i, j), 0, `${file} static cloth`);
          }
        }
      }
      const material = part.material as THREE.MeshStandardMaterial;
      const rest = part instanceof THREE.SkinnedMesh
        ? new THREE.Matrix4().multiplyMatrices(part.skeleton.bones[0].matrixWorld, part.skeleton.boneInverses[0])
        : part.matrixWorld;
      const [drawn] = heroLayers(material, part.geometry, uniforms, rest);
      assert.ok(drawn.uniforms.rest.value.elements.every(Number.isFinite), file + ' rest transform');
      if (!material.transparent) {
        if (!material.alphaTest) assert.equal(drawn.uniforms.opacity.value, 1, `${file} invisible ${part.name}`);
        assert.equal(drawn.blending, THREE.NoBlending);
      }
    });
    const pelvis = scene.getObjectByName('pelvis');
    const head = scene.getObjectByName('head');
    assert.ok(pelvis, file);
    const animate = heroAnimator(scene, animations, hero, 1 / 32);
    if (['6.glb', '10.glb', '52.glb', '80.glb', '85.glb'].includes(file)) {
      const parts: [THREE.SkinnedMesh, number][] = [];
      scene.traverse((part) => {
        if (!(part instanceof THREE.SkinnedMesh)) return;
        const { skinIndex } = part.geometry.attributes;
        const support = part.skeleton.bones.map((b) => /^(coattail_|coatrope_|tail_|pelvis)/.test(b.name));
        for (let i = 0; i < skinIndex.count; i++) {
          if (support[skinIndex.getX(i)]) parts.push([part, i]);
        }
      });
      assert.ok(parts.length);
      hero.moves[0] = ON_GROUND | SLIDE;
      const { floor } = animate({ ...pose, sinceShot: Infinity });
      collide?.(floor);
      scene.updateMatrixWorld(true);
      for (const [part, i] of parts) {
        const y = part.localToWorld(part.getVertexPosition(i, position)).y;
        assert.ok(y > -0.05, `${file} ${part.name} below the slide surface at ${y}`);
      }
      hero.moves[0] = ON_GROUND;
      animate(pose);
      collide?.(0);
    }
    animate(pose);
    const ground = new THREE.Group();
    ground.rotation.x = -Math.PI / 2;
    const place = new THREE.Group().add(toSource(scene, 1));
    ground.add(place);
    const { fall, bones } = await fallOf(hero.heroId, scene);
    const origin = new THREE.Vector3();
    const heights = (seconds: number) => {
      fall.lie(seconds, place, origin);
      return bones.map((bone) => bone.getWorldPosition(position).y * 0.0254);
    };
    ground.updateMatrixWorld(true);
    const stood = bones.map((bone) => bone.getWorldPosition(position).y * 0.0254);
    place.position.x = -10;
    fall.hold();
    place.position.x = 0;
    fall.drop(false, origin, null, 0);
    heights(0).forEach((height, i) => assert.ok(Math.abs(height - stood[i]) < 0.005, `${file} ${bones[i].name} jumps as the body falls`));
    const lying = heights(4);
    const hips = pelvis.getWorldPosition(position).y * 0.0254;
    const skull = head ? head.getWorldPosition(top).y * 0.0254 : hips;
    // The hips of large and round bodies stay higher up, with the head on the ground below them.
    assert.ok(hips < 0.55 || skull < hips, file);
    assert.ok(skull > 0 && skull < 0.9, file);
    assert.ok(Math.min(...lying) > -0.1, `${file} sinks into the ground`);
    falls++;
    const weapons: [THREE.SkinnedMesh, number[]][] = [];
    scene.traverse((mesh) => {
      if (!(mesh instanceof THREE.SkinnedMesh)) return;
      const { skinIndex } = mesh.geometry.attributes;
      const gun = mesh.skeleton.bones.map((bone) => /^(weapon(_hand_[RL]|_bone(_[RL])?|_scale|_rear_handle_base|_trigger)?|pump|barrelCore_0|gun|rifle)$/.test(bone.name));
      const vertices = [];
      for (let i = 0; i < skinIndex.count; i++) if (gun[skinIndex.getX(i)]) vertices.push(i);
      if (vertices.length > 30) weapons.push([mesh, vertices]);
    });
    const right = scene.getObjectByName('hand_R');
    const left = scene.getObjectByName('hand_L') ?? right;
    if (right && left && weapons.length) {
      for (const sinceDeath of [0.06, 0.2, 4.99, 0.2]) {
        fall.lie(sinceDeath, place, origin);
        ground.updateMatrixWorld(true);
        const a = right.getWorldPosition(new THREE.Vector3()).multiplyScalar(0.0254);
        const b = left.getWorldPosition(new THREE.Vector3()).multiplyScalar(0.0254);
        let gap = Infinity;
        let peak = 0;
        for (const [mesh, vertices] of weapons) {
          for (const i of vertices) {
            mesh.localToWorld(mesh.getVertexPosition(i, position)).multiplyScalar(0.0254);
            gap = Math.min(gap, position.distanceTo(a), position.distanceTo(b));
            peak = Math.max(peak, position.y);
          }
        }
        // Most guns fall on their own, along with the hands at first.
        assert.ok(gap < 0.3 || peak < 0.5, `${file} weapon ${gap}m from both hands and ${peak}m up at ${sinceDeath}s`);
      }
      attached++;
    }
    fall.rise();
    scene.removeFromParent();
    scene.updateMatrixWorld(true);
    const ankles = ['ankle_L', 'ankle_R'].map((name) => scene.getObjectByName(name)!);
    const feet = ankles.map(() => new THREE.Vector3());
    const lastFeet = ankles.map(() => new THREE.Vector3());
    for (let step = 0; step < 16; step++) {
      const d = step % 8;
      hero.moves[0] = step < 8 ? ON_GROUND : ON_GROUND | DUCKED;
      const travel = new THREE.Vector3();
      const angle = d * Math.PI / 4;
      motion[1] = 300 * Math.cos(angle);
      motion[2] = 300 * Math.sin(angle);
      for (let frame = 0; frame <= 64; frame++) {
        pose.seconds = motion[3] = frame / 64;
        pose.sinceShot = frame < 32 ? Infinity : (frame - 32) / 64;
        animate(pose);
        pelvis.getWorldPosition(position);
        assert.ok(position.length() < 4, `${file} displaced pelvis, direction ${d}`);
        if (frame) assert.ok(previous.distanceTo(position) < 0.4, `${file} broken stride, direction ${d}`);
        if (head) assert.ok(head.getWorldPosition(top).y > position.y, `${file} inverted pose, direction ${d}`);
        previous.copy(position);
        if (d % 4) {
          ankles.forEach((bone, i) => bone.getWorldPosition(feet[i]));
          const planted = feet[0].y < feet[1].y ? 0 : 1;
          if (frame) travel.add(lastFeet[planted]).sub(feet[planted]);
          feet.forEach((foot, i) => lastFeet[i].copy(foot));
        }
      }
      // Hovering rigs and low shuffles have no clear planted-foot travel.
      if (Math.hypot(travel.x, travel.z) > 1) {
        assert.ok(travel.x * motion[2] > 0 && (d % 2 === 0 || travel.z * motion[1] > 0), `${file} steps the wrong way, direction ${step}`);
      }
    }
    if (!UNRELEASED.includes(hero.heroId)) {
      await checkDeeds(scene, animations, hero);
      acting++;
    }
    for (const clip of animations) {
      if (/^(run_.*|sprint|idle|zipline)$/.test(clip.name)) {
        const cycle = prepareClip(clip);
        assert.equal(cycle.duration, clip.duration);
        for (const track of cycle.tracks) {
          const { values } = track;
          const label = `${file} ${clip.name} ${track.name} jumps on repeat`;
          if (track.name.endsWith('.quaternion')) {
            const start = new THREE.Quaternion().fromArray(values).normalize();
            const end = new THREE.Quaternion().fromArray(values, values.length - 4).normalize();
            assert.ok(start.angleTo(end) < 0.0011, label);
          } else if (track.name.endsWith('.position')) {
            assert.ok(previous.fromArray(values).distanceTo(position.fromArray(values, values.length - 3)) < 0.00011, label);
          }
        }
        cycles++;
      }
      if (!clip.duration || (clip.name !== 'slide' && clip.name !== 'air')) continue;
      const end = prepareClip(clip).duration;
      const length = Math.ceil(end * 32) + 2;
      const action = heroAnimator(scene, animations, {
        ...hero, motion: new Float32Array(length * 4), health: new Uint16Array(length).fill(100),
        moves: new Uint16Array(length).fill(clip.name === 'air' ? 0 : SLIDE),
      }, 1 / 32);
      const sampleAt = (seconds: number) => {
        action({ ...pose, sample: seconds * 32, seconds, sinceShot: Infinity });
        return ['head', 'pelvis', 'hand_L', 'hand_R', 'ankle_L', 'ankle_R'].map((name) =>
          scene.getObjectByName(name)?.getWorldPosition(new THREE.Vector3()));
      };
      if (clip.name === 'slide') {
        for (const fraction of [0, 0.25, 0.5, 0.75]) {
          const [head, hips, , , left, right] = sampleAt(end * fraction);
          if (head && hips) assert.ok(head.y >= hips.y - 0.1, `${file} inverted slide`);
          if (left && right) assert.ok(Math.min(left.y, right.y) > -0.02, `${file} underground ankle`);
          if (file === '19.glb') {
            const knee = scene.getObjectByName('leg_lower_R')!;
            assert.ok(knee.getWorldPosition(position).y > 0.08, 'sliding knee clipped the ground');
          }
        }
      }
      const before = sampleAt(end - 0.0001);
      const after = sampleAt(end + 0.0001);
      before.forEach((bone, i) => {
        if (bone) assert.ok(bone.distanceTo(after[i]!) < 0.01, `${file} ${clip.name} jumped on repeat`);
      });
      loops++;
    }
  }
  assert.ok(attached > 0);
  console.log(`${attached} weapon meshes checked through falls and rewind`);
  console.log(`${acting} heroes checked aiming, shooting, reloading, parrying, striking and casting`);
  console.log(`${cycles} stride, idle and zipline loops checked`);
  console.log(`${loops} air and slide loop transitions checked`);
  console.log(`${files.length} hero rigs checked in eight directions, ${falls} falls`);
}

export async function checkSeeks(replay: Replay) {
  let count = 0;
  let changes = 0;
  let quick = 0;
  let charged = 0;
  let canceled = 0;
  let rounds = 0;
  let rides = 0;
  let slides = 0;
  let jumps = 0;
  const start = performance.now();
  for (const [index, hero] of replay.heroes.entries()) {
    const gltf = await model(hero.heroId);
    bindCloth(gltf);
    const { scene, animations } = gltf;
    const timeline = heroTimeline(replay, index);
    const collide = createClothCollision(scene);
    const equip = createEquipment(scene);
    const variants: THREE.Mesh[] = [];
    scene.traverse((node) => {
      if (node instanceof THREE.Mesh && node.userData.groups) variants.push(node);
    });
    const ammo = variants.filter((part) => part.name.startsWith('ratkingammo_')).map((part) => BigInt(part.userData.groups));
    if (ammo.length && hero.meshGroups?.length) {
      for (const { tick, mask } of hero.meshGroups) {
        assert.equal(ammo.filter((bit) => bit & mask).length, 1, `tick ${tick} should show one ammunition variant`);
      }
      console.log(`  ${hero.meshGroups.length} equipment changes checked against ${ammo.length} ammunition variants`);
    }
    const library = await readClips(hero.heroId);
    const animate = heroAnimator(scene, animations, hero, replay.ticksPerSample / replay.tickRate, library, replay.topologies);
    const hand = scene.getObjectByName('hand_R');
    const grip = scene.getObjectByName('weaponHand_R');
    const palm = scene.getObjectByName('attachHand_L');
    const bow = scene.getObjectByName('crossbow');
    const gun = scene.getObjectByName('weapon_scale');
    const mount = scene.getObjectByName('weapon');
    const rifle = scene.getObjectByName('werewolfprimary_weapon_only');
    const balloon = scene.getObjectByName('balloon_top');
    const jar = scene.getObjectByName('jar_root');
    const door = scene.getObjectByName('door_scale');
    /** How often the hero held a prop. Its clips let go now and then, such as to reach for a zipline. */
    const held = new Map<string, [number, number]>();
    const hold = (prop: string, holds: boolean) => {
      const count = held.get(prop) ?? held.set(prop, [0, 0]).get(prop)!;
      count[Number(holds)]++;
    };
    const gap = (a: THREE.Object3D, b: THREE.Object3D) => a.getWorldPosition(new THREE.Vector3()).distanceTo(b.getWorldPosition(new THREE.Vector3()));
    const fingers = scene.getObjectsByProperty('isBone', true).filter(({ name }) => /^(hand|finger_middle_0)_[LR]$/.test(name));
    const cable = () => {
      const [forward, left, up] = hero.ziplineOffset!;
      const anchor = new THREE.Vector3(left, up, forward).multiplyScalar(0.0254);
      return Math.min(...fingers.map((finger) => finger.getWorldPosition(new THREE.Vector3()).distanceTo(anchor)));
    };
    const bones: THREE.Bone[] = [];
    scene.traverse((node) => { if (node instanceof THREE.Bone) bones.push(node); });
    assert.ok(bones.length);
    const reference = bones.map(() => new THREE.Matrix4());
    const seek = (tick: number) => {
      timeline.update(tick);
      equip(timeline.pose);
      const { floor, riding } = animate(timeline.pose);
      collide?.(floor);
      scene.updateMatrixWorld(true);
      return riding;
    };
    if (replay.matchId === '149213230' && hero.heroId === 19) {
      const object = toSource(scene, 1.6), group = new THREE.Group().add(object);
      const world = new THREE.Group().rotateX(-Math.PI / 2).add(group);
      const model = { ...heroModelFixture(hero.heroId, object), library };
      const trail = createDashTrails(replay, world, [{ hero, group, model, timeline }]);
      const ribbons = world.children[2] as THREE.Mesh;
      const positions = ribbons.geometry.attributes.position;
      const place = (tick: number) => {
        seek(tick);
        const { x, y, z, bodyYaw } = timeline.state;
        group.position.set(x, y, z);
        group.rotation.z = THREE.MathUtils.degToRad(bodyYaw);
        world.updateMatrixWorld(true);
      };
      for (const [tick, scale] of [[7653, 0.625], [10136, 1], [7653, 0.625]]) {
        group.scale.setScalar(scale);
        place(tick);
        const boots = ['jet_0_L', 'jet_0_R'].map(name => world.worldToLocal(scene.getObjectByName(name)!.getWorldPosition(new THREE.Vector3())));
        place(tick + 2);
        trail(tick + 2);
        assert.ok(ribbons.visible);
        for (const [i, boot] of boots.entries()) {
          const flame = new THREE.Vector3().fromBufferAttribute(positions, i * positions.count / 2);
          assert.ok(flame.distanceTo(boot) < 1.1, 'the last flame stays at the boot that emitted it through a turn and rewind');
        }
      }
      scene.removeFromParent();
      const chain = scene.getObjectByName('reliquary_0')!, tip = scene.getObjectByName('reliquary_end')!;
      const hinge = scene.getObjectByName('reliquary_1')!, back = scene.getObjectByName('spine_2')!;
      const point = new THREE.Vector3(), rotation = new THREE.Quaternion(), previous = new THREE.Quaternion();
      const link = hinge.position.length(), reach = tip.position.length();
      const offset = (tick: number) => {
        seek(tick);
        assert.ok(Math.abs(gap(chain, hinge) - link) < 1e-5);
        assert.ok(Math.abs(gap(hinge, tip) - reach) < 1e-5);
        return tip.getWorldPosition(new THREE.Vector3()).sub(chain.getWorldPosition(point));
      };
      const trailing = offset(5146);
      assert.ok(trailing.z < -0.3 && trailing.y < 0, 'the pendant swings back below the belt as Shiv accelerates');
      assert.ok(offset(5166).z > trailing.z + 0.12, 'the pendant settles as he slows');
      assert.ok(offset(5146).distanceTo(trailing) < 1e-5, 'rewinding restores the swing');
      for (const [from, to] of [
        [1037, 1038], [1111, 1121], [4698, 4699], [5130, 5166], [12490, 12505], [12555, 12560],
        [35601, 35602], [36931, 36932], [37147, 37148], [44869, 44870], [1037, 1038],
      ]) {
        for (let tick = from; tick <= to; tick += 0.25) {
          seek(tick);
          const belt = chain.getWorldPosition(point).y;
          assert.ok(tip.getWorldPosition(point).y < belt, `tick ${tick} pendant above its attachment`);
          if (tick === 1037) assert.ok(gap(hinge, back) > 0.25, 'the pendant clears the inverted rider’s coat');
          tip.getWorldQuaternion(rotation);
          if (tick > from) assert.ok(previous.angleTo(rotation) < Math.PI / 4, `tick ${tick} pendant flipped`);
          previous.copy(rotation);
        }
      }
    }
    if (replay.matchId === '147726071' && hero.heroId === 10) {
      const coat = scene.getObjectByName('chronobody');
      assert.ok(coat instanceof THREE.SkinnedMesh);
      const point = new THREE.Vector3();
      for (const [tick, vertex] of [[42612, 2685], [60650, 890], [60652, 2655], [42616, 2625]]) {
        seek(tick);
        coat.localToWorld(coat.getVertexPosition(vertex, point));
        assert.ok(point.y >= 0, `tick ${tick} coat below the ground at ${point.y}`);
      }
    }
    const check = (tick: number) => {
      seek(tick);
      if (timeline.state.health) {
        const mask = timeline.pose.meshMask ?? 0n;
        const palmAt = palm?.getWorldPosition(new THREE.Vector3());
        if (hero.heroId === 86 && hand && grip) hold('brush', gap(hand, grip) < 0.03);
        if (palmAt && jar && (mask & 2n)) hold('jar', gap(palm!, jar) < 0.03);
        if (palmAt && balloon && (mask & 2n)) hold('balloon', balloon.getWorldPosition(new THREE.Vector3()).y - palmAt.y > 0.5);
        if (palmAt && bow && timeline.pose.alternateForm) hold('crossbow', Math.min(gap(hand!, bow), gap(palm!, bow)) < 0.6);
        if (gun && mount && !timeline.pose.alternateForm) assert.ok(gap(gun, mount) < 0.001, `tick ${tick} gun separated from its mount`);
        if (door && (mask & 2n)) hold('reload door', door.getWorldScale(new THREE.Vector3()).x > 0.5);
      }
      if (rifle && timeline.state.health) assert.equal(timeline.pose.body, timeline.pose.alternateForm ? 'werewolf_transform' : undefined, `tick ${tick} wrong body`);
      const gear = variants.map((part) => part.visible);
      bones.forEach((bone, i) => reference[i].copy(bone.matrixWorld));
      seek(tick > replay.tickRate ? 0 : Math.min(replay.tickRate, (replay.sampleCount - 1) * replay.ticksPerSample));
      seek(tick);
      assert.deepEqual(variants.map((part) => part.visible), gear, `unstable equipment at ${tick}`);
      bones.forEach((bone, i) => {
        const matrix = reference[i].elements;
        assert.ok(bone.matrixWorld.elements.every((v, k) => Math.abs(v - matrix[k]) < 0.0001),
          `${hero.heroId} tick ${tick} unstable bone ${bone.name}`);
      });
      count++;
    };
    const heldTick = replay.matchId === '149213230' && hero.heroId === 86 ? 31589
      : replay.matchId === '147726071' && hero.heroId === 72 ? 6433 : undefined;
    if (heldTick !== undefined) {
      for (const offset of [-1, -0.5, 0, 0.5, 1, 0]) {
        seek(heldTick + offset);
        assert.ok(gap(hand!, grip!) < 0.005, 'the grip stays attached between recorded poses and on rewind');
      }
    }
    const foot = (name: string, vertex: number, tick: number) => {
      const boot = scene.getObjectByName(name);
      assert.ok(boot instanceof THREE.SkinnedMesh);
      check(tick);
      const point = boot.localToWorld(boot.getVertexPosition(vertex, new THREE.Vector3()));
      assert.ok(point.y >= -0.03, `tick ${tick} boot below the ground at ${point.y}`);
    };
    if (replay.matchId === '149213230') {
      if (hero.heroId === 1) foot('infernoinferno_1', 507, 40211);
      if (hero.heroId === 25) foot('wardenbody', 267, 8344);
    }
    if (replay.matchId === '147726071') {
      if (hero.heroId === 8) foot('mcginnisbody_6', 6587, 22270);
      if (hero.heroId === 20) foot('ivyivy_3', 270, 13514);
    }
    if (replay.matchId === '149213230' && hero.heroId === 10 || replay.matchId === '147726071' && hero.heroId === 80) {
      const [tick, grade] = hero.heroId === 10 ? [2195, -0.45] : [11424, 0.35];
      const toe = scene.getObjectByName('ball_L')!;
      const point = (bone: THREE.Object3D) => bone.getWorldPosition(new THREE.Vector3());
      seek(tick);
      const wrist = point(hand!), flat = point(toe);
      const climb = () => {
        timeline.update(tick);
        animate(timeline.pose, 1, (_, z) => Math.max(0, grade * z));
        return point(toe);
      };
      const raised = climb();
      assert.ok(raised.y > flat.y + 0.2 && raised.y >= grade * raised.z, 'toe clears the uphill surface');
      assert.ok(point(hand!).distanceTo(wrist) < 0.0001, 'foot placement leaves the weapon hand in place');
      seek(tick + 64);
      assert.ok(climb().distanceTo(raised) < 0.0001, 'the same uphill step on rewind');
    }
    const muzzle = weaponMuzzle(scene, hero.heroId);
    if (hand && muzzle?.name.startsWith('muzzle')) {
      const shots = replay.shots.filter((shot) => shot.hero === index);
      const errors: number[] = [];
      for (let i = 0; i < shots.length; i += Math.ceil(shots.length / 100)) {
        seek(shots[i].tick + replay.ticksPerSample);
        const { x, z } = muzzle.getWorldPosition(new THREE.Vector3()).sub(hand.getWorldPosition(new THREE.Vector3()));
        // Too short to tell the direction of the barrel by.
        if (!timeline.state.health || Math.hypot(x, z) < 0.15) continue;
        const yaw = THREE.MathUtils.radToDeg(Math.atan2(x, z)) - timeline.pose.turn;
        errors.push(Math.abs(THREE.MathUtils.euclideanModulo(yaw + 180, 360) - 180));
      }
      if (errors.length > 20) {
        const error = errors.sort((a, b) => a - b)[errors.length >> 1];
        assert.ok(error < 30, `${hero.hero} fires ${error.toFixed()} degrees off to the side`);
        console.log(`  ${hero.hero}'s gun within ${error.toFixed()} degrees of the view in half of ${errors.length} shots`);
      }
    }
    for (const start of hero.airJumps ?? []) {
      assert.ok(hero.health[start] && !(hero.moves[start] & (ON_GROUND | ZIPLINE)), 'air jump must begin in flight');
      check(start * replay.ticksPerSample + 0.08 * replay.tickRate);
      check(start * replay.ticksPerSample + 0.22 * replay.tickRate);
      jumps++;
    }
    for (const { tick, active } of hero.alternateForm ?? []) {
      check(tick - 0.1);
      check(tick);
      assert.equal(timeline.pose.alternateForm, active && !!timeline.state.health);
    }
    if (variants.length) {
      for (const { tick } of hero.meshGroups ?? []) {
        check(tick);
        changes++;
      }
    }
    for (const cast of replay.casts) {
      if (cast.hero !== index || cast.ability.startsWith('upgrade_')) continue;
      check(Math.min(cast.tick + replay.tickRate * 0.1, (replay.sampleCount - 1) * replay.ticksPerSample));
    }
    for (let i = 1; i < replay.sampleCount - 1; i += 113) {
      if (hero.health[i]) check((i + 0.25) * replay.ticksPerSample);
    }
    for (let i = 1; i < hero.health.length; i++) {
      const started = hero.moves[i] & ~hero.moves[i - 1];
      if (hero.health[i] && (started & SLIDE)) {
        const tick = Math.min(i + 6, replay.sampleCount - 1) * replay.ticksPerSample;
        seek(tick);
        check(tick);
        slides++;
      }
      if (hero.health[i] && (started & ZIPLINE)) {
        if (replay.matchId === '147726071' && hero.heroId === 67 && i * replay.ticksPerSample === 884) {
          assert.ok(hero.ziplineApproaches?.some(({ start, end }) => start * replay.ticksPerSample === 844 && end * replay.ticksPerSample === 884));
          for (const tick of [872, 880, 884, 886, 888, 889, 890, 900, 886]) {
            check(tick);
            if (tick > 884 && tick < 890) assert.ok(cable() < 0.15, 'lost short ride at ' + tick);
          }
        }
        const tick = i * replay.ticksPerSample;
        const settled = i + Math.ceil(replay.tickRate / 16 / replay.ticksPerSample);
        if (hero.ziplineApproaches?.some((ride) => ride.end === i) && hero.moves[settled] & ZIPLINE && animations.some((clip) => clip.name === 'zipline')) {
          assert.ok(seek(settled * replay.ticksPerSample) > 0.999, 'incomplete zipline pose after attachment at ' + tick);
        }
        check(tick);
        check(Math.min(i + 6, replay.sampleCount - 1) * replay.ticksPerSample);
        const aboard = i + Math.round(replay.tickRate / replay.ticksPerSample);
        if (!HANDS_FREE.includes(hero.heroId) && hero.moves.subarray(i, aboard + 1).every((state) => state & ZIPLINE)) {
          seek(aboard * replay.ticksPerSample);
          assert.ok(cable() < 0.3, `${hero.hero} rides ${cable()}m from the cable at ${tick}`);
        }
        rides++;
      }
      if (hero.health[i] && (started & (MELEE_WINDUP | MELEE_LUNGE | MELEE))) {
        check(i * replay.ticksPerSample);
        if (started & MELEE) {
          if (hero.moves[i] & LIGHT_MELEE) quick++;
          else charged++;
          check(Math.min(i + 1.5, replay.sampleCount - 1) * replay.ticksPerSample);
        } else if ((started & MELEE_WINDUP) && timeline.pose.melee?.strike === Infinity) canceled++;
      }
      if (hero.moves[i] & RELOAD_STEP) {
        check(i * replay.ticksPerSample);
        assert.ok(timeline.pose.reloadCycle && Number.isInteger(timeline.pose.reloadCycle));
        rounds++;
      }
      if (hero.health[i] && (started & RELOAD)) {
        let end = i + 1;
        while (hero.health[end] && (hero.moves[end] & RELOAD)) end++;
        check((i + end) / 2 * replay.ticksPerSample);
        check((end - 0.5) * replay.ticksPerSample);
      }
      if (hero.health[i] && (started & (WINDUP | CHANNEL | PARRY))) {
        check(Math.min(i + 4, replay.sampleCount - 1) * replay.ticksPerSample);
      }
      if (!hero.health[i] && hero.health[i - 1]) {
        const at = i * replay.ticksPerSample;
        check(at);
        check(Math.min(at + replay.tickRate / 2, (replay.sampleCount - 1) * replay.ticksPerSample));
      }
    }
    for (const [prop, [open, holds]] of held) {
      // The balloon and the door only come out during a clip.
      assert.ok(holds > (/balloon|door/.test(prop) ? 0.25 : 0.9) * (open + holds), `${hero.hero} holds the ${prop} in ${holds} of ${open + holds} poses`);
      console.log(`  ${prop} in place in ${holds} of ${open + holds} poses`);
    }
  }
  console.log(`${quick} quick strikes, ${charged} charged strikes, ${canceled} canceled windups, ${replay.hits.filter((h) => h.melee).length} melee hits`);
  console.log(`${jumps} double jumps, ${rides} zipline mounts and ${slides} slides checked on rewind`);
  console.log(`${rounds} mid-reload round transitions checked on rewind`);
  console.log(`${changes} equipment transitions checked on rewind`);
  console.log(`${count} pose round trips passed in ${((performance.now() - start) / 1000).toFixed(1)}s`);
}
