import assert from 'node:assert/strict';
import * as THREE from 'three';

import { heroAnimator } from '../src/animation/animator.ts';
import { createPose } from '../src/animation/library.ts';
import type { ClipLibrary } from '../src/animation/library.ts';
import { recordedPose } from '../src/animation/recorded.ts';
import { blend, taskRunner, weaponBlend } from '../src/animation/tasks.ts';
import {
  ADDITIVE, BLEND, CACHE_READ, CACHE_WRITE, EMPTY_POSE, FOLLOW, MASK_BLEND, MASK_CONSTANT, MODEL_SPACE, SAMPLE, TWO_BONE_IK, createTask, recipeSizes,
} from '../src/replay/recipe.ts';
import type { PoseTask } from '../src/replay/recipe.ts';
import type { HeroPose } from '../src/replay/timeline.ts';
import { ON_GROUND, PARRY } from '../src/replay/types.ts';
import type { HeroTrack, RecipeTrack } from '../src/replay/types.ts';

type Clip = [name: string, seconds: number, additive: boolean, tracks: Record<string, [times: number[], euler: [number, number, number][]]>];

/** Two arms up from the hips to a hand, 40 cm each, with a mask over them, and clips that only turn joints. */
export function testLibrary(clips: (Clip | null)[], bones = ['pelvis', 'spine_1', 'arm_lower_R', 'hand_R', 'prop']): ClipLibrary {
  const rest = createPose(bones.length);
  for (let i = 1; i < bones.length; i++) rest.position[i * 3 + 1] = 0.4;
  const library: ClipLibrary = {
    clips: [], bones, parents: bones.map((name, i) => (name === 'prop' ? 0 : i - 1)), rest, still: createPose(bones.length),
    masks: [Float32Array.from(bones, (_, i) => Number(i > 0))], maskNames: ['Cast_UpperBody'], moved: new Uint8Array(bones.length).fill(1),
    tracks: { bone: new Uint16Array(99), path: new Uint8Array(99).fill(1), keys: new Uint32Array(100), values: new Uint32Array(99) },
    times: new Uint16Array(999), values: new Float32Array(9999),
  };
  library.rest.position[bones.indexOf('prop') * 3] = 0.3;
  let track = 0;
  for (const clip of clips) {
    if (!clip) {
      library.clips.push(null);
      continue;
    }
    const [name, seconds, additive, tracks] = clip;
    const first = track;
    for (const [bone, [times, turns]] of Object.entries(tracks)) {
      const key = library.tracks.keys[track];
      library.tracks.bone[track] = bones.indexOf(bone);
      library.tracks.values[track] = key * 4;
      library.tracks.keys[track + 1] = key + times.length;
      times.forEach((time, i) => {
        library.times[key + i] = time * 65535;
        library.values.set(new THREE.Quaternion().setFromEuler(new THREE.Euler(...turns[i])).toArray(), (key + i) * 4);
      });
      track++;
    }
    library.clips.push({ name, seconds, additive, first, last: track });
  }
  return library;
}

const task = (values: Partial<PoseTask>): PoseTask => ({ ...createTask(), ...values });

function place(library: ClipLibrary, pose: ReturnType<typeof createPose>, name: string) {
  const world = new THREE.Matrix4();
  for (let bone = library.bones.indexOf(name); bone >= 0; bone = library.parents[bone]) {
    world.premultiply(new THREE.Matrix4().compose(new THREE.Vector3().fromArray(pose.position, bone * 3),
      new THREE.Quaternion().fromArray(pose.rotation, bone * 4), new THREE.Vector3().fromArray(pose.scale, bone * 3)));
  }
  return { position: new THREE.Vector3().setFromMatrixPosition(world), rotation: new THREE.Quaternion().setFromRotationMatrix(world) };
}

export function checkTasks() {
  const half = Math.PI / 2;
  const library = testLibrary([
    ['lean', 1, false, { pelvis: [[0], [[0, 0, half]]] }],
    ['raise', 1, false, { spine_1: [[0, 1], [[0, 0, 0], [0, 0, 1]]] }],
    ['bend', 1, true, { spine_1: [[0], [[half, 0, 0]]] }],
    ['reach', 1, false, { arm_lower_R: [[0], [[0, 0, -0.5]]] }],
    ['roll', 1, false, { pelvis: [[0], [[3, 0, 0]]], spine_1: [[0], [[0.3, 0, 0]]] }],
  ]);
  const run = taskRunner(library);
  const pose = (...tasks: PoseTask[]) => run({ count: tasks.length, tasks });
  const near = (a: THREE.Vector3, x: number, y: number, z: number, text: string) =>
    assert.ok(a.distanceTo(new THREE.Vector3(x, y, z)) < 2e-3, `${text}: ${a.toArray().map((v) => v.toFixed(3))}`);
  const lean = task({ type: SAMPLE, clip: 0 });
  const raise = (phase: number) => task({ type: SAMPLE, clip: 1, phase });

  const empty = task({ type: EMPTY_POSE });
  const layer = pose(lean, empty, empty, task({ type: BLEND, a: 1, b: 2 }), task({ type: MODEL_SPACE, a: 0, b: 3 }));
  near(place(library, layer, 'arm_lower_R').position, -0.8, 0, 0, 'empty layers keep the moving pose');
  assert.deepEqual(pose(empty), library.rest);
  near(place(library, pose(raise(0.5)), 'arm_lower_R').position, -0.4 * Math.sin(0.5), 0.4 + 0.4 * Math.cos(0.5), 0, 'sample between two keys');
  near(place(library, pose(lean, task({ type: SAMPLE, clip: 2 }), task({ type: ADDITIVE, a: 0, b: 1 })), 'arm_lower_R').position,
    -0.4, 0, 0.4, 'add a turn in the axes of the bone it turns');
  const masked = [task({ type: SAMPLE, clip: 1 }), lean, task({ type: MODEL_SPACE, a: 1, b: 0, maskCount: 1, masks: [{ type: 0, a: 0, b: 0, weight: 0 }] })];
  near(place(library, pose(...masked), 'arm_lower_R').position, -0.4, 0.4, 0, 'a masked body keeps its bearing over leaning hips');
  near(place(library, pose(...masked.slice(0, 2), task({ ...masked[2], type: BLEND })), 'arm_lower_R').position, -0.8, 0, 0, 'or goes with them');

  const roll = task({ type: SAMPLE, clip: 4 });
  const full = task({ type: MODEL_SPACE, a: 0, b: 1, maskCount: 1, masks: [{ type: MASK_CONSTANT, a: 0, b: 0, weight: 0.5 }] });
  const halfway = pose(raise(0), roll, full);
  const bend = place(library, halfway, 'spine_1').rotation.angleTo(place(library, halfway, 'pelvis').rotation);
  assert.ok(Math.abs(bend - 0.15) < 1e-3, 'the spine rolls with the pelvis across a half turn');

  const follow = pose(lean, task({ type: FOLLOW, bone: 4, target: 3 }));
  near(place(library, follow, 'prop').position, -1.2, 0, 0, 'a prop follows the hand');
  const bent = task({ type: SAMPLE, clip: 3 });
  const goal = place(library, pose(bent), 'prop');
  const held = pose(bent, task({ type: TWO_BONE_IK, bone: 3, target: 4 }));
  near(place(library, held, 'hand_R').position, goal.position.x, goal.position.y, goal.position.z, 'a limb bends to its target');
  assert.ok(place(library, held, 'hand_R').rotation.angleTo(goal.rotation) < 1e-2);
  assert.ok(Math.abs(place(library, held, 'arm_lower_R').position.distanceTo(goal.position) - 0.4) < 2e-3, 'without stretching');

  const folded = testLibrary([['fold', 1, false, { leg_lower_L: [[0, 1], [[0, 0, Math.PI - 0.1], [0, 0, Math.PI + 0.1]]] }]],
    ['pelvis', 'leg_upper_L', 'leg_lower_L', 'ankle_L', 'prop']);
  folded.rest.position.set([0.4, 0, 0, 0.4, 0, 0], 6);
  new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0.1)).toArray(folded.rest.rotation, 8);
  const solve = taskRunner(folded);
  for (const phase of [0, 0.5, 1, 0]) {
    const leg = solve({ count: 2, tasks: [task({ type: SAMPLE, phase }), task({ type: TWO_BONE_IK, bone: 3, target: 4 })] });
    near(place(folded, leg, 'ankle_L').position, 0.3, 0.4, 0, 'the foot reaches its target through a fold');
    assert.ok(place(folded, leg, 'leg_lower_L').position.y < 0.4, 'the knee stays on the same side of the leg');
  }

  const club = testLibrary([], ['pelvis', 'arm_upper_R', 'arm_lower_R', 'hand_R', 'weaponPivot', 'weapon', 'weaponHand_R', 'prop']);
  club.parents[4] = 0;
  club.rest.position.set([0.4, 0.3, 0, 0, 0, 0], 15);
  new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0.3)).toArray(club.rest.rotation, 8);
  const across = structuredClone(club.rest);
  across.position[15] = -0.4;
  const swing = taskRunner(club);
  const swings = new Map([[0, club.rest], [1, across]]);
  const layerWeight = task({ ...full, maskCount: 3, masks: [
    { type: MASK_CONSTANT, a: 0, b: 0, weight: 1 }, { type: MASK_CONSTANT, a: 0, b: 0, weight: 0 },
    { type: MASK_BLEND, a: 0, b: 1, weight: 0.5 },
  ] });
  const steps = [task({ type: CACHE_READ }), task({ type: CACHE_READ, slot: 1 }), layerWeight,
    task({ type: FOLLOW, a: 2, bone: 4, target: 0, translationOnly: true }), task({ type: TWO_BONE_IK, a: 3, bone: 3, target: 6 })];
  const strike = swing({ count: 5, tasks: steps }, swings);
  near(place(club, strike, 'weapon').position, 0, 0.5, 0, 'a held weapon swings around its pivot');
  near(place(club, strike, 'hand_R').position, 0, 0.5, 0, 'the gripping hand follows the arc');
  const loose = swing({ count: 4, tasks: steps }, swings);
  near(place(club, loose, 'weapon').position, 0, 0.3, 0, 'a released weapon keeps its recorded blend');

  const [clips, bones, masks] = recipeSizes(15)!;
  const table = testLibrary([
    ['weapon_run_n', 1, false, { spine_1: [[0, 0.5, 1], [[0, 0, 0], [0, 0, 1], [0, 0, 0]]] }],
    ['aim_weapon_idle', 1, true, { spine_1: [[0, 1], [[0, -half, 0], [0, half, 0]]] }],
    ...new Array(clips - 2).fill(null),
  ], Array.from({ length: bones }, (_, i) => `bone_${i}`).with(1, 'spine_1'));
  const bits = (...fields: [number, number][]) => {
    const list = fields.flatMap(([value, count]) => Array.from({ length: count }, (_, i) => (value >> i) & 1));
    return Array.from({ length: Math.ceil(list.length / 8) }, (_, i) => list.slice(i * 8, i * 8 + 8).reduce((sum, bit, k) => sum | (bit << k), 0));
  };
  const wide = 32 - Math.clz32(clips);
  const rows = [[0.8, 0.5], [0.95, 0.55], [0.1, 0.6], [0.25, 0.02], [0.4, 0.02]].map(([stride, aim]) =>
    bits([0, wide], [stride * 65535, 16], [1, wide], [aim * 65535, 16], [255, 8], [0, 1]));
  const last = bits([0, wide], [0, 16], [0, wide], [0, 16], [0, wide], [0.3 * 65535, 16], [0, 8], [0, 1], [0, 8], [0, 1]);
  const sparse = ({ topology, ends, ...rest }: RecipeTrack): RecipeTrack => ({
    ...rest,
    topology: Uint16Array.from({ length: topology.length * 2 }, (_, i) => i % 2 ? 0 : topology[i / 2]),
    ends: Uint32Array.from({ length: ends.length * 2 }, (_, i) => ends[Math.floor(i / 2)]),
  });
  const recipes = sparse({
    sizes: [clips, bones, masks],
    topology: new Uint16Array(24).fill(1, 0, 5).fill(2, 22, 23),
    ends: Uint32Array.from({ length: 24 }, (_, i) => rows.slice(0, i + 1).flat().length + (i < 22 ? 0 : last.length)),
    data: Uint8Array.from([...rows.flat(), ...last]),
  });
  const topologies = [undefined, Uint8Array.of(SAMPLE, 0, 0, SAMPLE, 0, 0, ADDITIVE, 0, 1),
    Uint8Array.of(SAMPLE, 0, 0, SAMPLE, 0, 0, SAMPLE, 0, 0, BLEND, 0, 1, BLEND, 3, 2)];
  const hero = {
    heroId: 15, recipes, health: new Uint16Array(48).fill(100), moves: new Uint16Array(48).fill(ON_GROUND), motion: new Float32Array(192),
  } as unknown as HeroTrack;
  const play = recordedPose(table, hero, topologies)!;
  const boneBits = 32 - Math.clz32(bones);
  const start = bits([0, wide], [0, 16], [4, boneBits], [2, boneBits], [0, 2]);
  const end = bits([0, wide], [32768, 16], [1, wide], [32768, 16], [255, 8], [0, 1], [4, boneBits], [2, boneBits], [0, 2]);
  const carrying = {
    ...table, parents: table.parents.with(4, 0),
    bones: table.bones.with(2, 'hand_R').with(4, 'weapon').with(5, 'weaponHand_R'),
    rest: { ...table.rest, position: table.rest.position.slice().fill(0, 15, 18) },
  };
  const carry = recordedPose(carrying, { ...hero, recipes: sparse({
    sizes: recipes.sizes, topology: Uint16Array.of(1, 2), ends: Uint32Array.of(start.length, start.length + end.length),
    data: Uint8Array.from([...start, ...end]),
  }) }, [undefined, Uint8Array.of(SAMPLE, 0, 0, FOLLOW, 0, 0), Uint8Array.of(...topologies[1]!, FOLLOW, 2, 0)])!;
  for (const tick of [0, 0.5, 1, 1.5, 2, 1]) {
    const held = carry(tick)!;
    assert.ok(place(carrying, held, 'weaponHand_R').position.distanceTo(place(carrying, held, 'hand_R').position) < 1e-5,
      'a prop stays with its hand across a change in animation tasks');
  }
  const blendGrip = weaponBlend(carrying);
  for (const bone of [2, 5]) {
    const from = structuredClone(carry(0)!);
    const to = carry(2)!;
    to.position[bone * 3] += 0.3;
    if (bone === 5) to.position[4 * 3] -= 0.3;
    const released = structuredClone(from);
    blend(released, to, 0.5);
    blendGrip(from, to, 0.5);
    assert.deepEqual(from, released, 'leave a released or moving grip alone');
  }
  const spine = (sample: number) => new THREE.Euler().setFromQuaternion(new THREE.Quaternion().fromArray(play(sample)!.rotation, 4), 'ZYX');
  assert.ok(Math.abs(spine(0).z - 0.4) < 5e-3 && Math.abs(spine(0).y) < 1e-3, 'play the recorded clips at their recorded time');
  assert.ok(Math.abs(spine(1).z - 0.25) < 5e-3, 'halfway between two recordings');
  assert.ok(Math.abs(spine(3).z - 0.05) < 5e-3, 'a stride runs on over the end of its clip');
  const turned = [4, 4.5, 5, 5.5, 6].map((sample) => spine(sample).y);
  assert.ok(turned[0] > 0.3 && turned[4] < -1.4 && turned.every((y, i) => !i || y < turned[i - 1]), 'an aim swings across, not around');
  assert.ok(Math.abs(spine(0).z - 0.4) < 5e-3, 'rewind');
  const strides = [1, 3, 5].map((sample) => play(sample)!.rotation.slice());
  for (const [i, rotation] of strides.entries()) {
    assert.ok(play(44));
    assert.deepEqual(play(1 + i * 2)!.rotation, rotation, 'the same pose wherever the seek came from');
  }
  assert.ok(play(14), 'hold the last pose through a short gap');
  assert.equal(play(40), undefined);
  const respawn = recordedPose(table, { ...hero, health: hero.health.slice().fill(0, 12, 41) }, topologies)!;
  const first = respawn(44)!.rotation.slice();
  for (const tick of [41, 42.5, 43, 41]) {
    assert.equal(respawn(40.5), undefined, 'do not show a new life before the hero revives');
    assert.deepEqual(respawn(tick)?.rotation, first, 'use the first recorded pose while the spawn animation arrives');
  }
  const brief = recordedPose(table, { ...hero, health: hero.health.slice().fill(0, 12, 41).fill(0, 42, 44) }, topologies)!;
  assert.equal(brief(41), undefined, 'do not take an animation from the next life');
  const switched = recordedPose(table, { ...hero, bodies: [{ tick: 41, body: 'other' }] }, topologies)!;
  assert.deepEqual(switched(41)?.rotation, first, 'use the first pose of a new body even while alive');
  assert.equal(switched(40), undefined, 'a body switch never appears early');
  const saved = bits([0, wide], [0.25 * 65535, 16], [36, 6], [1, wide], [65535, 16], [255, 8], [0, 1]);
  const cached = (slot: number, aim: number) => bits([slot, 6], [1, wide], [aim * 65535, 16], [255, 8], [0, 1]);
  const records = [rows[0], saved, cached(36, 0.5), cached(36, 0.25), [], [], rows[0]];
  const track = {
    sizes: recipes.sizes,
    topology: Uint16Array.of(1, 3, 4, 4, 0, 0, 1),
    ends: Uint32Array.from(records, (_, i) => records.slice(0, i + 1).flat().length),
    data: Uint8Array.from(records.flat()),
  };
  const cachedHero = { ...hero, recipes: sparse(track) };
  const stored = recordedPose(table, cachedHero, [...topologies,
    Uint8Array.of(SAMPLE, 0, 0, CACHE_WRITE, 0, 0, SAMPLE, 0, 0, ADDITIVE, 1, 2),
    Uint8Array.of(CACHE_READ, 0, 0, SAMPLE, 0, 0, ADDITIVE, 0, 1)])!;
  const angles = (at: number) => new THREE.Euler().setFromQuaternion(new THREE.Quaternion().fromArray(stored(at)!.rotation, 4), 'ZYX');
  for (const at of [6, 4, 12, 4, 6]) {
    const { y, z } = angles(at);
    if (at === 12) continue;
    assert.ok(Math.abs(z - 0.5) < 0.005 && Math.abs(y - (at === 4 ? 0 : -half / 2)) < 0.005,
      'a cached intermediate pose keeps the new aim, even when reached by seeking');
  }
  const gap = [6, 8, 10, 12].map(at => angles(at).y);
  assert.ok(gap.every((v, i) => !i || v > gap[i - 1] + 0.1), 'spread a short recording gap over its full duration');
  cachedHero.bodies = [{ tick: 4, body: 'other' }, { tick: 6 }];
  assert.equal(stored(4), undefined, 'do not use a cached pose from a different body');
  cachedHero.bodies = undefined;
  hero.health[8] = 0;
  assert.equal(stored(10), undefined, 'a short gap cannot reuse a pose from a previous life');
  assert.deepEqual(stored(7)!.rotation.slice(), stored(6)!.rotation, 'do not anticipate a respawn');
  hero.health[8] = 100;
  track.data.set(cached(35, 0.5), track.ends[1]);
  assert.ok(angles(4).y > 0.2, 'a missing slot cannot reuse the value from the last seek');
  const shuffled = { ...table, clips: [table.clips[1], table.clips[0], ...table.clips.slice(2)] };
  assert.equal(recordedPose(shuffled, hero, topologies), undefined, 'reject the recording of another version of the game');
  assert.equal(recordedPose({ ...table, clips: table.clips.slice(1) }, hero, topologies), undefined);
  assert.ok(masks > 0);

  // Without a recording, the same clips answer to what the hero is doing.
  const model = new THREE.Group();
  let parent: THREE.Object3D = model;
  for (const name of ['pelvis', 'spine_1', 'arm_lower_R', 'hand_R']) {
    const bone = new THREE.Bone();
    bone.name = name;
    bone.position.y = name === 'pelvis' ? 0 : 0.4;
    parent.add(bone);
    parent = bone;
  }
  const act = testLibrary([
    ['aim_weapon_idle', 1, true, { spine_1: [[0, 1], [[0, -half, 0], [0, half, 0]]] }],
    ['aim_weapon_idle_up', 1, true, { spine_1: [[0], [[-half, 0, 0]]] }],
    ['aim_weapon_idle_down', 1, true, { spine_1: [[0], [[half, 0, 0]]] }],
    ['shoot_idle', 0.2, true, { hand_R: [[0, 1], [[-0.4, 0, 0], [0, 0, 0]]] }],
    ['reload_idle', 1, false, { arm_lower_R: [[0, 0.5, 1], [[0, 0, 0], [0, 0, 1], [0, 0, 0]]] }],
    ['melee_start', 0.3, false, { arm_lower_R: [[0], [[0, 0, -1]]] }],
    ['melee_dash', 0.3, false, { arm_lower_R: [[0], [[0, 0, -1.2]]] }],
    ['melee_hit', 0.6, false, { arm_lower_R: [[0], [[0, 0, 1.2]]] }],
    ['melee_quick_1', 0.5, false, { arm_lower_R: [[0], [[0, 0, 0.7]]] }],
    ['parry', 0.6, false, { arm_lower_R: [[0], [[0.9, 0, 0]]] }],
    ['cast_start', 0.4, false, { arm_lower_R: [[0], [[0.3, 0, 0]]] }],
    ['cast_channeling_loop', 0.4, false, { arm_lower_R: [[0], [[0.5, 0, 0]]] }],
    ['cast_end', 0.4, false, { arm_lower_R: [[0], [[0.7, 0, 0]]] }],
    ['ability_power_surge', 1, false, { arm_lower_R: [[0], [[-0.6, 0, 0]]] }],
  ]);
  const moves = new Uint16Array(48).fill(ON_GROUND).fill(ON_GROUND | PARRY, 30, 40);
  assert.equal(recordedPose({ ...table, bones: table.bones.slice(1) }, hero, topologies), undefined, 'clips of another body');
  const unrecorded = { ...hero, recipes: undefined, moves } as HeroTrack;
  const animate = heroAnimator(model, [], unrecorded, 1 / 32, act);
  const still: HeroPose = { sample: 8, seconds: 0.25, pitch: 0, turn: 0, sinceShot: Infinity, sinceCast: Infinity, ability: '', sinceDeath: Infinity };
  const joint = (name: string, change: Partial<HeroPose>) => {
    animate({ ...still, ...change });
    return new THREE.Euler().setFromQuaternion(model.getObjectByName(name)!.quaternion, 'YXZ');
  };
  const angle = (name: string, axis: 'x' | 'y' | 'z', change: Partial<HeroPose>, expected: number, text: string) => {
    const value = joint(name, change)[axis];
    assert.ok(Math.abs(value - expected) < 2e-3, `${text}: ${value}`);
  };
  angle('spine_1', 'y', { turn: 45 }, half / 2, 'turn to the side by the aim clips');
  angle('spine_1', 'x', { pitch: -45 }, -half / 2, 'look up');
  angle('spine_1', 'x', { pitch: 30 }, half / 3, 'look down');
  angle('hand_R', 'x', { sinceShot: 0.05 }, -0.3, 'recoil');
  angle('hand_R', 'x', { sinceShot: 1 }, 0, 'and settle');
  angle('arm_lower_R', 'z', { reloadPhase: 0.25, reloadCycle: 0.25 }, 0, 'no reload without the hero reloading');
  const melee = { tick: 0, start: 0, lunge: 0.3, strike: 0.5, end: 1.2, light: false };
  for (const [seconds, expected, text] of [[0.2, -1, 'wind up'], [0.45, -1.2, 'lunge'], [0.7, 1.2, 'strike']] as const) {
    angle('arm_lower_R', 'z', { seconds, melee }, expected, text);
  }
  angle('arm_lower_R', 'z', { seconds: 0.45, melee: { ...melee, strike: Infinity } }, -1.2, 'a canceled charge does not strike');
  angle('arm_lower_R', 'z', { seconds: 0.2, melee: { ...melee, light: true } }, 0.7, 'a light attack has a clip of its own');
  angle('arm_lower_R', 'x', { sample: 37, seconds: 37 / 32 }, 0.9, 'parry');
  const cast = { ability: 'unknown', windupSeconds: 0.5, channelSeconds: 1 };
  angle('arm_lower_R', 'x', { ...cast, sinceCast: -0.2 }, 0.3, 'show the windup before the release');
  angle('arm_lower_R', 'x', { ...cast, sinceCast: 0.9 }, 0.5, 'a long channel outlasts the release');
  angle('arm_lower_R', 'x', { ...cast, sinceCast: 1.15 }, 0.7, 'release');
  angle('arm_lower_R', 'x', { ability: 'ability_power_surge', sinceCast: 0.3 }, -0.6, 'an ability has a clip of its own');
  angle('arm_lower_R', 'x', {}, 0, 'rewind to rest');

  const rifle = heroAnimator(model, [], unrecorded, 1 / 32, testLibrary([
    ['shoot_idle', 0.8, false, { arm_lower_R: [[0], [[0.8, 0, 0]]] }],
  ]));
  for (const [sinceShot, sinceShotBefore, expected, text] of [
    [0, Infinity, 0, 'a first shot does not snap'], [0.05, Infinity, 0.4, 'raise the gun'], [0.2, Infinity, 0.8, 'fire'],
    [0, 0.2, 0.8, 'the next shot takes over from the last'], [0.65, Infinity, 0.4, 'lower the gun'], [0.8, Infinity, 0, 'and rest'],
  ] as const) {
    rifle({ ...still, sinceShot, sinceShotBefore });
    const { x } = new THREE.Euler().setFromQuaternion(model.getObjectByName('arm_lower_R')!.quaternion, 'YXZ');
    assert.ok(Math.abs(x - expected) < 2e-3, `${text}: ${x}`);
  }
  console.log('recorded and fallback poses ok');
}
