import type * as THREE from 'three';

import { ADDITIVE, CACHE_READ, CACHE_WRITE, EMPTY_POSE, FOLLOW, SAMPLE, TWO_BONE_IK, createTasks, readTasks } from '../replay/recipe.ts';
import type { PoseTasks } from '../replay/recipe.ts';
import { firstAtOrAfter } from '../replay/timeline.ts';
import type { HeroTrack, RecipeTrack } from '../replay/types.ts';
import type { BonePose, ClipLibrary } from './library.ts';
import { taskRunner, weaponBlend } from './tasks.ts';

type Topologies = (Uint8Array | undefined)[];

/** Samples to look back over a gap. */
const HOLD = 16;

/**
 * The numbers in a recording only mean the exported clips when both come from the same set of clips, which game updates change.
 * Differences are only ever added to poses, which clips picked at random would get wrong about half of the time.
 */
export function matchesLibrary(library: ClipLibrary, recipes: RecipeTrack, topologies: Topologies) {
  const { sizes } = recipes;
  if (sizes[0] !== library.clips.length || sizes[1] !== library.bones.length) return false;
  const list = createTasks();
  let right = 0;
  let wrong = 0;
  const expect = (index: number, additive: boolean) => {
    const task = list.tasks[index];
    if (task.type === SAMPLE) {
      if (library.clips[task.clip]?.additive === additive) right++;
      else wrong++;
    } else if (task.type !== CACHE_READ && task.type !== EMPTY_POSE) expect(task.a, additive);
  };
  const step = Math.max(1, Math.floor(recipes.topology.length / 400));
  for (let i = 1; i < recipes.topology.length; i += step) {
    const topology = topologies[recipes.topology[i]];
    if (!topology || !readTasks(topology, recipes.data, recipes.ends[i - 1], sizes, list)) continue;
    for (let k = 0; k < list.count; k++) {
      if (list.tasks[k].type !== ADDITIVE) continue;
      expect(list.tasks[k].a, false);
      expect(list.tasks[k].b, true);
    }
  }
  return right > 20 * wrong;
}

/** Whether two recordings run the same clips on through the same tasks, so that only the numbers changed. */
function alike({ clips }: ClipLibrary, a: PoseTasks, b: PoseTasks) {
  for (let i = 0; i < a.count; i++) {
    const from = a.tasks[i], to = b.tasks[i];
    if (from.clip !== to.clip || from.maskCount !== to.maskCount || from.type === CACHE_READ) return false;
    if ((from.type === FOLLOW || from.type === TWO_BONE_IK) && (from.bone !== to.bone || from.target !== to.target)) return false;
    if (from.type === FOLLOW && from.translationOnly !== to.translationOnly) return false;
    // A clip that started over, or an aim that swung from one side to the other behind the back.
    const step = to.phase - from.phase;
    if ((step < -0.1 || step > 0.5) && (Math.abs(step) < 0.5 || clips[from.clip]?.additive)) return false;
    for (let k = 0; k < from.maskCount; k++) {
      const mask = from.masks[k], next = to.masks[k];
      if (mask.type !== next.type || mask.a !== next.a || mask.b !== next.b) return false;
    }
  }
  return true;
}

function advance(a: PoseTasks, b: PoseTasks, t: number) {
  for (let i = 0; i < a.count; i++) {
    const from = a.tasks[i], to = b.tasks[i];
    let step = to.phase - from.phase;
    // A loop starts over at the end of its clip.
    if (step < -0.5) step += 1;
    else if (step > 0.5) step -= 1;
    from.phase += step * t;
    if (from.phase > 1) from.phase -= 1;
    else if (from.phase < 0) from.phase += 1;
    from.weight += (to.weight - from.weight) * t;
    for (let k = 0; k < from.maskCount; k++) from.masks[k].weight += (to.masks[k].weight - from.masks[k].weight) * t;
  }
}

/** The pose the game gave a hero at any sample of the replay, or undefined where nothing was recorded. */
export function recordedPose(library: ClipLibrary, hero: HeroTrack, topologies: Topologies | undefined) {
  if (!topologies || !hero.recipes || !matchesLibrary(library, hero.recipes, topologies)) return;
  const { sizes, topology, ends, data } = hero.recipes;
  const now = createTasks();
  const next = createTasks();
  const run = taskRunner(library);
  const runNext = taskRunner(library);
  const blend = weaponBlend(library);

  const prior = createTasks();
  const runPrior = taskRunner(library);
  let bodyStart = 0;
  const cache = new Map<number, BonePose>();
  const nextCache = new Map<number, BonePose>();

  function decode(i: number, list: PoseTasks) {
    const tasks = topology[i] && topologies![topology[i]];
    if (!tasks) return false;
    const end = readTasks(tasks, data, i ? ends[i - 1] : 0, sizes, list);
    return end !== 0 && end === ends[i];
  }

  // A write saves an intermediate pose, before the remaining tasks modify it.
  function saved(i: number, slot: number) {
    for (let j = i - 1; j >= bodyStart && j >= i - HOLD; j--) {
      if (!hero.health[j]) break;
      if (!decode(j, prior)) continue;
      let nested = false;
      for (let k = 0; k < prior.count; k++) {
        const task = prior.tasks[k];
        if (task.type === CACHE_READ) nested = true;
        if (task.type !== CACHE_WRITE || task.slot !== slot) continue;
        if (nested) return;
        prior.count = k + 1;
        const pose = runPrior(prior);
        return { position: pose.position.slice(), rotation: pose.rotation.slice(), scale: pose.scale.slice() };
      }
    }
  }

  function read(i: number, out: PoseTasks, savedPoses: Map<number, BonePose>) {
    if (!decode(i, out)) return false;
    if (savedPoses.size) savedPoses.clear();
    for (let k = 0; k < out.count; k++) {
      const task = out.tasks[k];
      if (task.type !== CACHE_READ || savedPoses.has(task.slot)) continue;
      const pose = saved(i, task.slot);
      if (!pose) return false;
      savedPoses.set(task.slot, pose);
    }
    return true;
  }

  return (sample: number): BonePose | undefined => {
    const index = Math.floor(sample);
    const change = hero.bodies ? firstAtOrAfter(hero.bodies, index, false) : 0;
    bodyStart = hero.bodies?.[change - 1]?.tick ?? 0;
    const bodyEnd = hero.bodies?.[change]?.tick ?? topology.length;
    let here = index;
    while (here >= bodyStart && here > index - HOLD && !read(here, now, cache)) here--;
    if (here < bodyStart || here <= index - HOLD) {
      // A life or transformation can start before its first recorded pose.
      let spawn = index;
      while (spawn > bodyStart && spawn > index - 3 && hero.health[spawn - 1]) spawn--;
      for (let i = index + 1; i < bodyEnd && i <= spawn + 3; i++) {
        if (hero.health.subarray(index, i + 1).includes(0)) break;
        if (read(i, now, cache)) return run(now, cache);
      }
      return;
    }
    if (sample === here) return run(now, cache);
    if (here < index && hero.health.subarray(here, index + 1).includes(0)) return;
    let there = index + 1;
    const limit = Math.min(bodyEnd - 1, here + HOLD);
    while (there <= limit && !read(there, next, nextCache)) there++;
    if (there > limit) return run(now, cache);
    if (there > here + 1 && hero.health.subarray(index, there + 1).includes(0)) return run(now, cache);
    const t = (sample - here) / (there - here);
    if (topology[here] === topology[there] && alike(library, now, next)) {
      advance(now, next, t);
      return run(now, cache);
    }
    const pose = run(now, cache);
    blend(pose, runNext(next, nextCache), t);
    return pose;
  };
}

/** Carries poses of a library's skeleton to and from the bones of a model. */
export function bindRig(model: THREE.Object3D, { bones, moved }: ClipLibrary) {
  const nodes = bones.map((name) => model.getObjectByName(name));
  return {
    read({ position, rotation, scale }: BonePose) {
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (!node) continue;
        node.position.toArray(position, i * 3);
        node.quaternion.toArray(rotation, i * 4);
        node.scale.toArray(scale, i * 3);
      }
    },
    write({ position, rotation, scale }: BonePose) {
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (!node || !moved[i]) continue;
        node.position.fromArray(position, i * 3);
        node.quaternion.fromArray(rotation, i * 4);
        node.scale.fromArray(scale, i * 3);
      }
    },
  };
}
