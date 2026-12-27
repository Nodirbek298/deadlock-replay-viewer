import type * as THREE from 'three';

import { ADDITIVE, CACHE_READ, RECIPE_STEP, SAMPLE, createTasks, readTasks } from '../replay/recipe.ts';
import type { PoseTasks } from '../replay/recipe.ts';
import type { HeroTrack, RecipeTrack } from '../replay/types.ts';
import type { BonePose, ClipLibrary } from './library.ts';
import { blend, taskRunner } from './tasks.ts';

type Topologies = (Uint8Array | undefined)[];

/** Recordings to look back over a gap. */
const HOLD = 8;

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
    } else if (task.type !== CACHE_READ) expect(task.a, additive);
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
    if (from.clip !== to.clip || from.maskCount !== to.maskCount) return false;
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

  /** Reads the last recording up to `index`, and returns where it was, or -1. */
  function read(index: number, out: PoseTasks) {
    for (let i = Math.min(index, topology.length - 1); i >= 0 && i > index - HOLD; i--) {
      const tasks = topology[i] && topologies![topology[i]];
      if (!tasks) continue;
      readTasks(tasks, data, i ? ends[i - 1] : 0, sizes, out);
      let cached = false;
      for (let k = 0; k < out.count; k++) if (out.tasks[k].type === CACHE_READ) cached = true;
      // The pose in the cache is about the one of the recording before.
      if (!cached) return i;
    }
    return -1;
  }

  return (sample: number): BonePose | undefined => {
    const at = sample / RECIPE_STEP;
    const index = Math.floor(at);
    const t = at - index;
    const here = read(index, now);
    if (here < 0) return;
    const there = t ? read(index + 1, next) : -1;
    if (there < 0 || there === here) return run(now);
    if (topology[here] === topology[there] && alike(library, now, next)) {
      advance(now, next, t);
      return run(now);
    }
    const pose = run(now);
    blend(pose, runNext(next), t);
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
