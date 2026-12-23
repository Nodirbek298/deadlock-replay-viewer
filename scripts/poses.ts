import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

import { checkCloth } from './clothCheck.ts';
import { heroAnimator } from '../src/animation/animator.ts';
import { prepareClip, REFERENCE_RIG, sharedClips } from '../src/animation/clips.ts';
import { bindCloth, createClothCollision } from '../src/animation/cloth.ts';
import { castMotion } from '../src/animation/combat.ts';
import { createWeaponMotion } from '../src/animation/weapon.ts';
import { prepareHeroMaterial } from '../src/viewer/heroModel.ts';
import { createEquipment, meshGroupBit } from '../src/viewer/equipment.ts';
import { heroTimeline } from '../src/replay/timeline.ts';
import { CHANNEL, DASH, LIGHT_MELEE, MELEE, MELEE_LUNGE, MELEE_WINDUP, ON_GROUND, PARRY, RELOAD, RELOAD_STEP, SLIDE, WINDUP, ZIPLINE } from '../src/replay/types.ts';
import type { HeroTrack, Replay } from '../src/replay/types.ts';

const directory = new URL('../public/game/heroes/', import.meta.url);
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
loader.register((parser) => ({
  name: 'geometryOnly',
  beforeRoot() {
    // Node has no image decoder. Keep material factors and alpha modes.
    for (const material of parser.json.materials) {
      delete material.normalTexture;
      delete material.pbrMetallicRoughness.baseColorTexture;
    }
    return Promise.resolve();
  },
}));

async function model(id: number) {
  const bytes = await readFile(new URL(`${id}.glb`, directory));
  return loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
}

async function checkZipline(runner: HeroTrack) {
  const rides: [number, string, [number, number, number], number?][] = [
    [4, 'finger_middle_0_R', [34, 4, 128]],
    [8, 'mcginnisbody_5', [0, 0, 92], 2213],
    [19, 'shivbody_1', [3, 0, 94], 563],
    [20, 'tail_5', [0, 4, 97]],
    [50, 'frog_tongue_end', [42, 0, 141]],
    [52, 'darm_finger_middle_0_R', [-2, 1, 104]],
    [67, 'finger_middle_0_L', [10, 11, 90]],
    [69, 'finger_middle_0_L', [1, 1, 101]],
    [72, 'punkgoatpunkgoat_model_1', [-13, -3, 98], 1600],
    [81, 'unicornunicorn_body_6', [1, 2, 78], 5745],
  ];
  for (const [heroId, name, ziplineOffset, vertex] of rides) {
    const gltf = await model(heroId);
    bindCloth(gltf);
    const { scene, animations } = gltf;
    const moves = new Uint16Array(160).fill(ON_GROUND).fill(ZIPLINE, 8, 144);
    const hero = { ...runner, heroId, ziplineOffset, ziplineApproaches: [{ start: 2, end: 8 }], moves, health: new Uint16Array(160).fill(100), motion: new Float32Array(640) };
    const animate = heroAnimator(scene, animations, hero, 1 / 32);
    const [forward, left, up] = ziplineOffset;
    const anchor = new THREE.Vector3(left, up, forward).multiplyScalar(0.0254);
    const grip = scene.getObjectByName(name)!;
    const coat = heroId === 19 ? scene.getObjectByName('coat_0') : undefined;
    const rest = coat?.quaternion.clone();
    const hem = coat?.getObjectByName('coat_end');
    if (heroId === 19) {
      assert.ok(coat && hem);
      scene.traverse((mesh) => {
        if (!(mesh instanceof THREE.SkinnedMesh)) return;
        const { skinIndex, skinWeight } = mesh.geometry.attributes;
        const loose = mesh.skeleton.bones.map((bone) => /^(coat|sleeve)_/.test(bone.name));
        for (let i = 0; i < skinIndex.count; i++) {
          for (let j = 0; j < 4; j++) {
            if (!skinWeight.getComponent(i, j)) continue;
            assert.equal(loose[skinIndex.getComponent(i, j)], mesh.name === 'shivjacket', 'keep neck and sleeve weights separate');
          }
        }
      });
    }
    const point = new THREE.Vector3();
    const before = new THREE.Vector3();
    for (const size of [1, 1.6]) {
      for (const sample of [0, 4, 6.5, 8, 8.5, 10, 11.5, 16, 44.5, 86, 141, 146, 159, 44.5, 8, 0]) {
        animate({ sample, seconds: sample / 32, pitch: 40, turn: -50, sinceShot: Infinity, sinceCast: Infinity,
          sinceDeath: Infinity, ability: '', meshMask: 2n, meshPhase: 0.5 }, size);
        if (coat && hem && rest) {
          if (sample >= 8 && sample < 144) {
            const shoulder = coat.getWorldPosition(point).y;
            assert.ok(hem.getWorldPosition(point).y < shoulder - 0.5, 'jacket hangs below the inverted rider');
          } else if (!sample || sample === 159) assert.ok(coat.quaternion.equals(rest), 'release coat on dismount or rewind');
        }
        if (vertex !== undefined) {
          assert.ok(grip instanceof THREE.SkinnedMesh);
          scene.updateMatrixWorld(true);
          grip.localToWorld(grip.getVertexPosition(vertex, point));
        } else grip.getWorldPosition(point);
        if ((sample >= 2 && sample < 8) || (sample >= 144 && sample < 149)) {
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

async function checkRoll(runner: HeroTrack) {
  const { scene, animations } = await model(19);
  const moves = new Uint16Array(96).fill(ON_GROUND).fill(ON_GROUND | DASH | RELOAD, 10, 20)
    .fill(ON_GROUND | SLIDE | RELOAD, 20, 34).fill(DASH, 40, 55).fill(ON_GROUND | DASH, 55, 57)
    .fill(ON_GROUND | DASH, 60, 64).fill(ON_GROUND | DASH, 70, 92);
  const motion = new Float32Array(4 * moves.length);
  for (let i = 0; i < moves.length; i++) motion.set([0, 547, 0, 0.33], i * 4);
  const hero = { ...runner, heroId: 19, moves, motion, health: new Uint16Array(moves.length).fill(100) };
  const animate = heroAnimator(scene, animations, hero, 1 / 32);
  const pose = { pitch: 4, turn: -50, sinceShot: Infinity, sinceCast: Infinity, ability: '', sinceDeath: Infinity };
  const sample = (sample: number) => animate({ ...pose, sample, seconds: sample / 32 });
  const point = (name: string) => scene.getObjectByName(name)!.getWorldPosition(new THREE.Vector3());
  const parts: THREE.SkinnedMesh[] = [];
  scene.traverse((mesh) => { if (mesh instanceof THREE.SkinnedMesh) parts.push(mesh); });
  const vertex = new THREE.Vector3();
  // The short cancel and full dash share an opening pose at equal elapsed time.
  for (const offset of [3, 4.75, 7]) {
    sample(10 + offset);
    const head = point('head');
    const ankle = point('ankle_L');
    sample(70 + offset);
    assert.ok(head.distanceTo(point('head')) < 1e-5 && ankle.distanceTo(point('ankle_L')) < 1e-5,
      'a future slide must not retime the launch');
  }
  for (const mid of [14.75, 74.75]) {
    sample(mid);
    const head = point('head');
    assert.ok(point('ankle_R').y > head.y + 0.5 && point('ankle_L').y > head.y, 'boots clear the tucked head');
    for (const side of ['L', 'R']) {
      const knee = point('leg_lower_' + side);
      const thigh = knee.clone().sub(point('leg_upper_' + side));
      const shin = point('ankle_' + side).sub(knee);
      assert.ok(thigh.angleTo(shin) < THREE.MathUtils.degToRad(145), 'release both knees from the deep slide crouch');
    }
    const barrel = point('shiv_gun_barrel_joint');
    for (const time of [9, 46, 55, 62, 94]) {
      sample(time);
      assert.ok(scene.rotation.x === 0, 'air dashes, brief cancels and running keep their original stance');
    }
    sample(mid);
    assert.ok(head.distanceTo(point('head')) < 1e-6 && barrel.distanceTo(point('shiv_gun_barrel_joint')) < 1e-6);
  }
  for (let i = 9.5; i < 23; i += 0.5) {
    sample(i);
    scene.updateMatrixWorld(true);
    let bottom = Infinity;
    for (const part of parts) {
      for (let j = 0; j < part.geometry.attributes.position.count; j++) {
        bottom = Math.min(bottom, part.getVertexPosition(j, vertex).applyMatrix4(part.matrixWorld).y);
      }
    }
    assert.ok(bottom > -0.05 && bottom < 0.2, 'roll stays near the ground at ' + i);
  }
  for (const [edge, inside] of [[9.5, 9.50001], [20, 19.99999], [23, 22.99999], [69.5, 69.50001], [92, 91.99999]]) {
    sample(edge);
    const height = point('pelvis').y;
    sample(inside);
    assert.ok(Math.abs(point('pelvis').y - height) < 0.001, 'continuous roll support at ' + edge);
  }
  sample(19.99);
  const hip = point('pelvis');
  assert.ok(sample(20).slide > 0.99 && hip.distanceTo(point('pelvis')) < 0.06, 'cancel starts the slide without a jump');
  const angle = scene.rotation.x;
  sample(22);
  assert.ok(angle > Math.PI && scene.rotation.x > angle, 'finish the roll during the slide handoff');
  sample(23);
  assert.equal(Math.abs(scene.rotation.x), 0);
  sample(80.75);
  assert.ok(point('head').y > point('ankle_R').y, 'recover before a full dash ends');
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
  const animate = heroAnimator(scene, animations, hero, 1 / 64);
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
  const release = arm(12);
  assert.ok(release.angleTo(new THREE.Vector3(-3, 1, 20)) < 0.1, 'release follows the recorded trajectory');
  arm(40);
  assert.ok(arm(12).distanceTo(release) < 1e-5 && arm(2).distanceTo(rest) < 1e-5, 'throw rewinds cleanly');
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

export async function checkModels(runner: HeroTrack) {
  await checkThrow(runner);
  await checkRoll(runner);
  const jumper = await model(19);
  const moves = new Uint16Array(64).fill(ON_GROUND, 40);
  const jumpTrack = { ...runner, heroId: 19, moves, health: new Uint16Array(64).fill(100),
    motion: new Float32Array(256), airJumps: [14, 37] };
  const jump = heroAnimator(jumper.scene, jumper.animations, jumpTrack, 1 / 32);
  const ankle = jumper.scene.getObjectByName('ankle_R')!;
  const height = (sample: number) => {
    jump({ sample, seconds: sample / 32, sinceDeath: Infinity, pitch: 0, turn: 0, ability: '', sinceShot: Infinity, sinceCast: Infinity });
    return ankle.getWorldPosition(new THREE.Vector3()).y;
  };
  const rise = height(21);
  assert.ok(rise - height(16) > 0.4, 'double jump drives off and pulls the foot up');
  assert.ok(Math.abs(height(39.99) - height(40)) < 0.01, 'landing blends away the impulse');
  assert.ok(Math.abs(height(21) - rise) < 1e-6, 'rewinding repeats the leg motion');
  checkCloth(await model(4));
  await checkZipline(runner);
  const reference = await model(REFERENCE_RIG);
  let loops = 0;
  let cycles = 0;
  let opaque = 0;
  let falls = 0;
  let attached = 0;
  let recoils = 0;
  let mechanisms = 0;
  let grips = 0;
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
    const { scene, animations } = gltf;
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
      const blend = material.transparent;
      const opacity = material.opacity;
      prepareHeroMaterial(material, part.name);
      if (blend || material.alphaTest) assert.equal(material.opacity, opacity);
      else {
        if (!opacity) opaque++;
        assert.equal(material.opacity, 1, `${file} invisible ${part.name}`);
        assert.equal(material.blending, THREE.NoBlending);
      }
    });
    const pelvis = scene.getObjectByName('pelvis');
    const head = scene.getObjectByName('head');
    assert.ok(pelvis, file);
    const clips = sharedClips(scene, animations, reference);
    for (const native of animations) assert.ok(clips.includes(native), 'keep authored clips');
    const shared = clips.slice(animations.length);
    const animate = heroAnimator(scene, clips, hero, 1 / 32);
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
      const { slide } = animate({ ...pose, sinceShot: Infinity });
      collide?.(slide);
      scene.updateMatrixWorld(true);
      for (const [part, i] of parts) {
        const y = part.localToWorld(part.getVertexPosition(i, position)).y;
        assert.ok(y > -0.05, `${file} ${part.name} below the slide surface at ${y}`);
      }
      hero.moves[0] = ON_GROUND;
      animate(pose);
      collide?.(0);
    }
    if (shared.some((clip) => clip.name === 'death' || clip.name === 'settle')) {
      animate({ ...pose, sinceDeath: 1 });
      assert.ok(pelvis.getWorldPosition(position).y < 0.55, file);
      assert.ok(head && head.getWorldPosition(top).y > 0 && top.y < 0.9, file);
      falls++;
    }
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
      motion.fill(0);
      for (const sinceDeath of [0.06, 0.2, 2.99, 0.2]) {
        animate({ ...pose, seconds: 0, sinceDeath, sinceShot: Infinity });
        scene.updateMatrixWorld(true);
        const a = right.getWorldPosition(new THREE.Vector3());
        const b = left.getWorldPosition(new THREE.Vector3());
        let gap = Infinity;
        for (const [mesh, vertices] of weapons) {
          for (const i of vertices) {
            mesh.localToWorld(mesh.getVertexPosition(i, position));
            gap = Math.min(gap, position.distanceTo(a), position.distanceTo(b));
          }
        }
        assert.ok(gap < 0.3, `${file} weapon ${gap}m from both hands at ${sinceDeath}s`);
      }
      attached++;
    }
    if (shared.some((clip) => clip.name === 'shoot')) {
      const arm = scene.getObjectByName('arm_upper_R')!;
      animate({ ...pose, sinceShot: Infinity });
      const rest = arm.quaternion.clone();
      animate({ ...pose, sinceShot: 0.09 });
      assert.ok(rest.angleTo(arm.quaternion) > 0.01, file);
      recoils++;
    }
    const ankles = ['ankle_L', 'ankle_R'].map((name) => scene.getObjectByName(name)!);
    const feet = ankles.map(() => new THREE.Vector3());
    const lastFeet = ankles.map(() => new THREE.Vector3());
    for (let d = 0; d < 8; d++) {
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
        if (d === 3 || d === 5) {
          ankles.forEach((bone, i) => bone.getWorldPosition(feet[i]));
          const planted = feet[0].y < feet[1].y ? 0 : 1;
          if (frame) travel.add(lastFeet[planted]).sub(feet[planted]);
          feet.forEach((foot, i) => lastFeet[i].copy(foot));
        }
      }
      // Hovering rigs have no measurable planted-foot travel.
      if (Math.hypot(travel.x, travel.z) > 0.5) {
        assert.ok(travel.z < 0 && travel.x * motion[2] > 0, `${file} wrong rear diagonal ${d}`);
      }
    }
    const weapon = createWeaponMotion(scene);
    if (weapon) {
      mechanisms++;
      hero.moves[0] = ON_GROUND | RELOAD;
      motion[2] = 0;
      for (const speed of [0, 300]) {
        motion[1] = speed;
        animate({ ...pose, sinceShot: Infinity, reloadPhase: 0.56, reloadCycle: 1.56 });
        if (weapon.contact(position)) {
          const hand = scene.getObjectByName('hand_L')!;
          assert.ok(hand.getWorldPosition(top).distanceTo(position) < 0.01, `${file} reload grip at speed ${speed}`);
          if (!speed) grips++;
        }
      }
      hero.moves[0] = ON_GROUND;
      animate(pose);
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
      const action = heroAnimator(scene, clips, {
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
  assert.ok(grips > 0);
  console.log(`${mechanisms} weapon mechanisms, ${grips} reload grips checked standing and running`);
  console.log(`${opaque} zero-alpha opaque materials restored`);
  console.log(`${cycles} stride, idle and zipline loops checked`);
  console.log(`${loops} air and slide loop transitions checked`);
  console.log(`${files.length} hero rigs checked in eight directions, ${falls} shared falls, ${recoils} shared recoils`);
}

const castChecks: Record<string, [string, string, number]> = {
  citadel_ability_tengu_airlift: ['airlift', 'wing_0_L', 0.75],
  citadel_ability_rocket_barrage: ['barrage', 'rocketPackDoor_0', 0.75],
  ability_familiar_ability01: ['naptime', 'head', 0.8],
  ability_priest_weaponswap: ['swap', 'arm_upper_L', 0.1],
  ability_werewolf_transformation: ['transform', 'arm_upper_R', 0.16],
  ability_werewolf_frenzy: ['frenzy', 'arm_upper_R', 0.14],
  ability_doorman_hotel: ['hotel', 'arm_upper_L', 0.7],
};

export async function checkSeeks(replay: Replay) {
  const referenceRig = await model(REFERENCE_RIG);
  let count = 0;
  let changes = 0;
  const signatures = new Map<string, number>();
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
      if (node instanceof THREE.Mesh && node.visible && meshGroupBit(node.name)) variants.push(node);
    });
    const ammo = variants.filter((part) => part.name.startsWith('ratkingammo_')).map((part) => meshGroupBit(part.name));
    if (ammo.length && hero.meshGroups?.length) {
      for (const { tick, mask } of hero.meshGroups) {
        assert.equal(ammo.filter((bit) => bit & mask).length, 1, `tick ${tick} should show one ammunition variant`);
      }
      console.log(`  ${hero.meshGroups.length} equipment changes checked against ${ammo.length} ammunition variants`);
    }
    const clips = sharedClips(scene, animations, referenceRig);
    const animate = heroAnimator(scene, clips, hero, replay.ticksPerSample / replay.tickRate);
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
    const bones: THREE.Bone[] = [];
    scene.traverse((node) => { if (node instanceof THREE.Bone) bones.push(node); });
    assert.ok(bones.length);
    const reference = bones.map(() => new THREE.Matrix4());
    const seek = (tick: number) => {
      timeline.update(tick);
      equip(timeline.pose);
      const { slide, riding } = animate(timeline.pose);
      collide?.(slide);
      scene.updateMatrixWorld(true);
      return riding;
    };
    const check = (tick: number) => {
      seek(tick);
      if (hero.heroId === 86 && hand && grip && timeline.state.health) {
        const gap = hand.getWorldPosition(new THREE.Vector3()).distanceTo(grip.getWorldPosition(new THREE.Vector3()));
        assert.ok(gap < 0.001, `tick ${tick} weapon lost its grip`);
      }
      if (palm && (jar || door) && timeline.state.health) {
        const mask = timeline.pose.meshMask ?? 0n;
        const prop = jar ?? door!;
        const active = !!(mask & (jar ? 2n : 6n));
        if (active) {
          const gap = palm.getWorldPosition(new THREE.Vector3()).distanceTo(prop.getWorldPosition(new THREE.Vector3()));
          assert.ok(gap < (jar ? 0.001 : 0.3), `tick ${tick} detached equipment`);
        }
      }
      if (balloon && palm && timeline.state.health && ((timeline.pose.meshMask ?? 0n) & 2n)) {
        assert.ok(balloon.getWorldPosition(new THREE.Vector3()).y - palm.getWorldPosition(new THREE.Vector3()).y > 0.5,
          `tick ${tick} balloon below the hand`);
      }
      if (bow && gun && mount) {
        const held = timeline.pose.alternateForm ? bow : gun;
        const gap = held.getWorldPosition(new THREE.Vector3()).distanceTo(mount.getWorldPosition(new THREE.Vector3()));
        assert.ok(gap < 0.001, `tick ${tick} weapon separated from its mount`);
      }
      if (rifle) assert.equal(rifle.visible, !timeline.pose.alternateForm, `tick ${tick} wrong rifle visibility`);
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
      const target = castChecks[cast.ability];
      if (!target) continue;
      const [kind, name, delay] = target;
      assert.equal(castMotion(cast.ability), kind);
      const bone = scene.getObjectByName(name);
      if (!bone || animations.some((clip) => clip.name === cast.ability)) continue;
      const at = cast.tick + delay * replay.tickRate;
      seek(at);
      if (timeline.pose.ability !== cast.ability || !timeline.state.health) continue;
      const rotation = bone.quaternion.clone();
      animate({ ...timeline.pose, ability: '', sinceCast: Infinity });
      assert.ok(rotation.angleTo(bone.quaternion) > 0.01, `${cast.ability} has no effect on ${name} at ${at}`);
      check(at);
      signatures.set(kind, (signatures.get(kind) ?? 0) + 1);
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
          const [forward, left, up] = hero.ziplineOffset!;
          const anchor = new THREE.Vector3(left, up, forward).multiplyScalar(0.0254);
          const finger = scene.getObjectByName('finger_middle_0_L')!;
          for (const tick of [872, 880, 884, 886, 888, 890, 900, 884]) {
            check(tick);
            if (tick >= 884 && tick < 890) {
              assert.ok(finger.getWorldPosition(new THREE.Vector3()).distanceTo(anchor) < 0.001, 'lost short ride at ' + tick);
            }
          }
        }
        const tick = i * replay.ticksPerSample;
        if (hero.ziplineApproaches?.some((ride) => ride.end === i) && clips.some((clip) => clip.name === 'zipline')) {
          assert.ok(seek(tick) > 0.999, 'incomplete zipline pose on attachment at ' + tick);
        }
        check(tick);
        check(Math.min(i + 6, replay.sampleCount - 1) * replay.ticksPerSample);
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
  }
  console.log('  verified cast poses', JSON.stringify(Object.fromEntries(signatures)));
  console.log(`${quick} quick strikes, ${charged} charged strikes, ${canceled} canceled windups, ${replay.hits.filter((h) => h.melee).length} melee hits`);
  console.log(`${jumps} double jumps, ${rides} zipline mounts and ${slides} slides checked on rewind`);
  console.log(`${rounds} mid-reload round transitions checked on rewind`);
  console.log(`${changes} equipment transitions checked on rewind`);
  console.log(`${count} pose round trips passed in ${((performance.now() - start) / 1000).toFixed(1)}s`);
}
