import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

import {
  FOLLOW, MASK, MASK_BLEND, MASK_CONSTANT, MODEL_SPACE, SAMPLE, TWO_BONE_IK, createTasks, readTasks, readTopology,
} from '../src/replay/recipe.ts';
import { bodyAt } from '../src/replay/timeline.ts';
import type { Replay } from '../src/replay/types.ts';
import { readLibrary } from '../src/animation/library.ts';
import { recordedPose } from '../src/animation/recorded.ts';

function pack(...fields: [value: number, bits: number][]) {
  const bits = fields.flatMap(([value, count]) => Array.from({ length: count }, (_, i) => (value >> i) & 1));
  return Uint8Array.from({ length: Math.ceil(bits.length / 8) }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((sum, bit, k) => sum | (bit << k), 0));
}

export function checkRecipes() {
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
  const following = readTopology(pack([2, 4], [2, 2], [SAMPLE, 4], [FOLLOW, 4], [0, 2]))!;
  for (const [mode, translationOnly] of [[0, false], [2, true]] as const) {
    const follow = pack([5, 7], [0, 16], [40, 6], [12, 6], [mode, 2]);
    assert.equal(readTasks(following, follow, 0, [100, 50, 9], list), follow.length);
    const { bone, target } = list.tasks[1];
    assert.deepEqual([bone, target, list.tasks[1].translationOnly], [40, 12, translationOnly]);
  }
  assert.equal(readTasks(topology, recipe, 0, [99, 50, 9], createTasks()), 0, 'reject clips the hero does not have');
  assert.equal(readTasks(topology, recipe.subarray(0, 12), 0, [100, 50, 9], createTasks()), 0, 'reject a list cut short');
  console.log('animation recording ok');
}

export async function readClips(body: number | string) {
  const bytes = gunzipSync(await readFile(new URL(`../public/game/clips/${body}.bin`, import.meta.url)));
  return readLibrary(new Uint8Array(bytes).buffer);
}

/** The recording of a match, against the clips exported from the game. */
export async function checkRecorded({ heroes, topologies, ticksPerSample }: Replay) {
  let samples = 0;
  let posed = 0;
  for (const hero of heroes) {
    const library = await readClips(hero.heroId);
    const play = recordedPose(library, hero, topologies);
    assert.ok(play, `${hero.hero} plays the exported clips`);
    const others = new Map(await Promise.all(Object.entries(hero.bodyRecipes ?? {}).map(async ([body, recipes]) => {
      const other = recordedPose(await readClips(body), { ...hero, recipes }, topologies);
      assert.ok(other, `${hero.hero} plays the clips of ${body}`);
      return [body, other] as const;
    })));
    for (let i = 0; i < hero.health.length; i += 101) {
      if (!hero.health[i]) continue;
      samples++;
      // The first pose of a new life is recorded up to three samples into it.
      const at = hero.health[i - 3] ? i : i + 3;
      const body = bodyAt(hero, at * ticksPerSample);
      const pose = (body ? others.get(body) : play)?.(at);
      if (pose) posed++;
      assert.ok(pose, `${hero.hero} has a pose at ${i}`);
      assert.ok(!pose || (pose.position.every(Number.isFinite) && pose.rotation.every(Number.isFinite)), `${hero.hero} at ${i}`);
    }
  }
  console.log(`  ${posed}/${samples} poses recorded`);
}
