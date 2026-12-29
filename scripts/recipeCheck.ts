import assert from 'node:assert/strict';
import type { Entity } from '@deademx/deadlock';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

import {
  EMPTY_POSE, FOLLOW, MASK, MASK_BLEND, MASK_CONSTANT, MODEL_SPACE, SAMPLE, TWO_BONE_IK, createTasks, readTasks, readTopology, recipeRecorder, recipeSizes, topologyList,
} from '../src/replay/recipe.ts';
import { bodyAt } from '../src/replay/timeline.ts';
import type { Replay } from '../src/replay/types.ts';
import { readLibrary, type BonePose } from '../src/animation/library.ts';
import { recordedPose } from '../src/animation/recorded.ts';
import { packLibrary } from './pack.mjs';

function pack(...fields: [value: number, bits: number][]) {
  const bits = fields.flatMap(([value, count]) => Array.from({ length: count }, (_, i) => (value >> i) & 1));
  return Uint8Array.from({ length: Math.ceil(bits.length / 8) }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((sum, bit, k) => sum | (bit << k), 0));
}

/** Clips are read as they were packed, whatever becomes of the part of a rotation that is worked out from the others. */
function checkLayout() {
  const turn = [[-4096, 0, 0, 0], [-2896, 2896, 0, 0], [100, 4095, 0, 0], [-3000, 2000, -1900, 10], [3000, -2000, 1900, 0], [0, 0, 0, -4096], [32767, -32767, 32767, -32767], [-32767, 32767, -32767, 32767], [1, 0, -1, 2]];
  const move = [[0, 1, -1], [127, -127, 127], [-1, 1, 256], [32767, -32767, 0], [-32767, 32767, 0], [-32768, 32767, -32768]];
  const tracks: [bone: number, path: number, times: number[], keys: number[][]][] = [
    [1, 1, [0, 1, 2, 300, 301, 40000, 65000, 65534, 65535], turn], [1, 0, [0, 100, 200, 300, 400, 65535], move], [0, 1, [0], [[2048, -2048, 2048, -2048]]],
    [0, 2, [0, 100, 200, 300, 400, 65535], move.toReversed()], [2, 1, [0, 1, 2, 300, 301, 40000, 65000, 65534, 65535], turn.toReversed()], [2, 0, [0], [[5, 6, 7]]],
  ];
  const rest = Float32Array.from({ length: 30 }, (_, i) => i / 7), times = tracks.flatMap(([, , at]) => at), values = tracks.flatMap(([, , , keys]) => keys.flat());
  const packed = gunzipSync(packLibrary({ clips: [['a', 1.5, 0, 2], null, ['b', 0, 1, 4]], bones: ['x', 'y', 'z'], parents: [-1, 0, 1], masks: [['m', { 1: 0.25 }]] },
    rest, tracks.flatMap(([bone, path, at]) => [bone, at.length * 4 + path]), times, values));
  const library = readLibrary(new Uint8Array(packed).buffer);
  assert.deepEqual([...library.values], values.map((value) => value / 4096));
  assert.deepEqual([[...library.times], [...library.tracks.bone], [...library.tracks.path]], [times, tracks.map(([bone]) => bone), tracks.map(([, path]) => path)]);
  assert.deepEqual([[...library.tracks.keys], [...library.tracks.values]], [[0, 9, 15, 16, 22, 31, 32], [0, 36, 54, 58, 76, 112]]);
  assert.deepEqual(library.clips, [{ name: 'a', seconds: 1.5, additive: false, first: 0, last: 2 }, null, { name: 'b', seconds: 0, additive: true, first: 2, last: 6 }]);
  assert.deepEqual([library.rest.scale[8], library.masks[0][1]], [rest[29], 0.25]);
}

export function checkRecipes() {
  checkLayout();
  // Two clips blended under a mask made of two others, then a hand put in place of another bone.
  const topology = readTopology(pack([3, 4], [4, 3], [SAMPLE, 4], [SAMPLE, 4], [MODEL_SPACE, 4], [0, 3], [1, 3], [TWO_BONE_IK, 4], [2, 3]))!;
  assert.deepEqual([...topology], [SAMPLE, 0, 0, SAMPLE, 0, 0, MODEL_SPACE, 0, 1, TWO_BONE_IK, 2, 0]);
  const recipe = pack([5, 7], [65535, 16], [99, 7], [0, 16],
    [51, 8], [1, 1], [3, 5], [MASK, 3], [6, 4], [MASK_CONSTANT, 3], [255, 8], [MASK_BLEND, 3], [0, 2], [1, 2], [102, 8],
    [40, 6], [1, 1], [12, 6], [1, 1], [0, 1], [204, 8], [0, 1]);
  const list = createTasks();
  assert.equal(readTasks(topology, recipe, 0, [100, 50, 9], list), recipe.length);
  const [base, layer, masked, hand] = list.tasks;
  assert.deepEqual([base.clip, base.phase, layer.clip, layer.phase], [5, 1, 99, 0]);
  assert.deepEqual([masked.a, masked.b, masked.weight, masked.maskCount], [0, 1, 0.2, 3]);
  assert.deepEqual(masked.masks[0], { type: MASK, a: 6, b: 0, weight: 0 });
  assert.deepEqual(masked.masks[2], { type: MASK_BLEND, a: 0, b: 1, weight: 0.4 });
  assert.deepEqual([hand.a, hand.bone, hand.target, hand.weight], [2, 40, 12, 0.8]);
  const even = pack([5, 7], [65535, 16], [99, 7], [0, 16], [51, 8], [1, 1], [1, 5], [MASK_CONSTANT, 3], [255, 8], [40, 6], [1, 1], [12, 6], [0, 2]);
  assert.equal(readTasks(topology, even, 0, [100, 50, 9], list), even.length);
  assert.deepEqual(list.tasks[2].masks[0], { type: MASK_CONSTANT, a: 0, b: 0, weight: 1 }, 'nothing is left of the list read before');
  const layered = readTopology(pack([2, 4], [3, 2], [EMPTY_POSE, 4], [SAMPLE, 4], [MODEL_SPACE, 4], [0, 2], [1, 2]))!;
  assert.deepEqual([...layered], [EMPTY_POSE, 0, 0, SAMPLE, 0, 0, MODEL_SPACE, 0, 1]);
  const layerData = pack([5, 7], [65535, 16], [51, 8], [0, 1]);
  assert.equal(readTasks(layered, layerData, 0, [100, 50, 9], list), layerData.length);
  assert.deepEqual([list.tasks[1].clip, list.tasks[1].phase, list.tasks[2].weight], [5, 1, 0.2], 'an empty pose consumes no clip or blend data');
  const following = readTopology(pack([2, 4], [2, 2], [SAMPLE, 4], [FOLLOW, 4], [0, 2]))!;
  for (const [mode, translationOnly] of [[0, false], [2, true]] as const) {
    const follow = pack([5, 7], [0, 16], [40, 6], [12, 6], [mode, 2]);
    assert.equal(readTasks(following, follow, 0, [100, 50, 9], list), follow.length);
    const { bone, target } = list.tasks[1];
    assert.deepEqual([bone, target, list.tasks[1].translationOnly], [40, 12, translationOnly]);
  }
  assert.equal(readTasks(topology, recipe, 0, [99, 50, 9], createTasks()), 0, 'reject clips the hero does not have');
  assert.equal(readTasks(topology, recipe.subarray(0, 12), 0, [100, 50, 9], createTasks()), 0, 'reject a list cut short');
  const recorder = recipeRecorder(15, topologyList());
  const single = pack([2, 4], [1, 2], [SAMPLE, 4]);
  const clipBits = 32 - Math.clz32(recipeSizes(15)![0]);
  const sample = (tick: number) => pack([tick, 32], [1, clipBits], [tick, 16]);
  for (const tick of [10, 11, 13]) {
    const pawn = { getField: (name: string) => name.endsWith('VersionAG2') ? 3 : name.endsWith('ActiveSlot') ? 0
      : name.endsWith('m_topology') ? single : sample(tick) } as Entity;
    recorder.record(pawn, tick - 10, tick);
  }
  const poses = recorder.finish()!;
  assert.deepEqual([...poses.topology], [1, 1, 0, 1], 'keep odd ticks and leave holes only where a sample is missing');
  assert.deepEqual([...poses.data], [10, 11, 13].flatMap(tick => [...sample(tick).subarray(4)]));
  console.log('animation recording ok');
}

export async function readClips(body: number | string) {
  const bytes = gunzipSync(await readFile(new URL(`../public/game/clips/${body}.bin`, import.meta.url)));
  return readLibrary(new Uint8Array(bytes).buffer);
}

/** The recording of a match, against the clips exported from the game. */
export async function checkRecorded({ matchId, heroes, topologies, ticksPerSample }: Replay) {
  let samples = 0;
  let posed = 0;
  for (const hero of heroes) {
    const library = await readClips(hero.heroId);
    const play = recordedPose(library, hero, topologies);
    assert.ok(play, `${hero.hero} plays the exported clips`);
    const gap = matchId === '149213230' && hero.heroId === 67 ? [28116, 28128]
      : matchId === '147726071' && hero.heroId === 52 ? [19722, 19726]
      : matchId === '147726071' && hero.heroId === 10 ? [42592, 42622] : undefined;
    if (gap) {
      const [start, end] = gap;
      const rotations = Array.from({ length: end - start + 1 }, (_, i) => play(start + i)!.rotation.slice());
      for (let i = end - start; i > 0; i--) {
        assert.notDeepEqual(rotations[i], rotations[i - 1], 'the recorded pose must keep moving across task changes');
        assert.deepEqual(play(start + i)!.rotation, rotations[i], 'the same intermediate pose on rewind');
      }
    }
    if (matchId === '147726071' && hero.heroId === 10) {
      const at = library.bones.indexOf('weapon_hand_R') * 3;
      assert.ok(at >= 0);
      const grip = (tick: number) => play(tick)!.position.slice(at, at + 3);
      for (const [start, end] of [[42592, 42622], [58366, 58380], [60650, 60682], [93398, 93422]]) {
        const held = grip(start);
        for (let tick = end; tick > start; tick--) {
          assert.ok(grip(tick).every((x, i) => Math.abs(x - held[i]) < 0.001), 'Paradox keeps the weapon in hand while casting');
        }
      }
    }
    const others = new Map(await Promise.all(Object.entries(hero.bodyRecipes ?? {}).map(async ([body, recipes]) => {
      const other = recordedPose(await readClips(body), { ...hero, recipes }, topologies);
      assert.ok(other, `${hero.hero} plays the clips of ${body}`);
      return [body, other] as const;
    })));
    if (matchId === '147726071' && hero.heroId === 80) {
      for (const { tick, body } of hero.bodies ?? []) {
        const sample = tick / ticksPerSample;
        if (!hero.health[sample]) continue;
        const pose: typeof play = body ? others.get(body)! : play;
        const first = pose(sample + 1)!.rotation.slice();
        for (const at of [sample, sample + 0.5, sample]) {
          assert.deepEqual(pose(at)?.rotation, first, `Silver holds the new body's pose at ${tick}`);
        }
      }
    }
    if (matchId === '149213230' || matchId === '147726071') {
      for (let i = 0; i < hero.health.length; i++) {
        if (!hero.health[i] || hero.health[i - 1]) continue;
        const body = bodyAt(hero, i * ticksPerSample);
        assert.ok((body ? others.get(body) : play)?.(i), `hero ${hero.heroId} has a pose on spawn at ${i}`);
      }
    }
    for (let i = 0; i < hero.health.length; i += 101) {
      if (!hero.health[i]) continue;
      samples++;
      // The first pose of a new life is recorded up to three samples into it.
      const at = hero.health[i - 3] ? i : i + 3;
      const body = bodyAt(hero, at * ticksPerSample);
      const pose: BonePose | undefined = (body ? others.get(body) : play)?.(at);
      assert.ok(pose, `${hero.hero} has a pose at ${i}`);
      posed++;
      assert.ok(pose.position.every(Number.isFinite) && pose.rotation.every(Number.isFinite), `${hero.hero} at ${i}`);
    }
  }
  console.log(`  ${posed}/${samples} poses recorded`);
}
