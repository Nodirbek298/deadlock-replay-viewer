import type { Entity } from '@deademx/deadlock';

import { untilUpdate } from './fastFields.ts';
import sizes from './recipeSizes.json' with { type: 'json' };
import type { RecipeTrack } from './types.ts';

const controller = 'CBodyComponent.m_animationController.';
const slots = Array.from({ length: 32 }, (_, i) =>
  `${controller}m_SerializePoseRecipeAG2Slots.${String(i).padStart(4, '0')}.m_topology`);
const VERSION = `${controller}m_nSerializePoseRecipeVersionAG2`;
const ACTIVE_SLOT = `${controller}m_nSerializePoseRecipeAG2ActiveSlot`;
const DYNAMIC = `${controller}m_SerializePoseRecipeAG2Dynamic`;

/** Samples from one recorded task list to the next. The phases and weights between them are linear. */
export const RECIPE_STEP = 2;

/** What the game does with the poses of a hero's animation graph, in order, to get the pose it draws. */
export const CACHE_WRITE = 0;
export const SAMPLE = 1;
export const TWO_BONE_IK = 4;
export const CACHE_READ = 5;
export const BLEND = 6;
export const ADDITIVE = 7;
export const OVERLAY = 8;
export const MODEL_SPACE = 9;
export const FOLLOW = 11;
// Type 3 takes two poses and a weight, like the blends. It is too rare in the demos seen to tell more.
const INPUTS: Record<number, number> = { [CACHE_WRITE]: 1, [SAMPLE]: 0, 3: 2, [TWO_BONE_IK]: 1, [CACHE_READ]: 0, [BLEND]: 2, [ADDITIVE]: 2, [OVERLAY]: 2, [MODEL_SPACE]: 2, [FOLLOW]: 1 };

export const MASK = 0;
export const MASK_CONSTANT = 1;
export const MASK_BLEND = 2;
export const MASK_SCALE = 3;
export const MASK_COMBINE = 4;

/** How a bone follows another. The other mode in the game's graphs, 0, takes the rotation too. */
const TRANSLATION_ONLY = 2;

export interface PoseTask {
  type: number;
  /** The tasks whose poses this one takes. */
  a: number;
  b: number;
  clip: number;
  slot: number;
  phase: number;
  weight: number;
  /** The steps that make the bone mask of a blend, the last one being the mask. Empty without a mask. */
  masks: { type: number; a: number; b: number; weight: number }[];
  maskCount: number;
  bone: number;
  target: number;
  translationOnly: boolean;
}

export interface PoseTasks {
  count: number;
  tasks: PoseTask[];
}

export const createTasks = (): PoseTasks => ({ count: 0, tasks: [] });

export const createTask = (): PoseTask => ({
  type: 0, a: 0, b: 0, clip: 0, slot: 0, phase: 0, weight: 1, masks: [], maskCount: 0, bone: 0, target: 0, translationOnly: false,
});

/** How many clips, bones and bone masks a hero has, which sets the width of the numbers that refer to them. */
export type RecipeSizes = number[];

let bytes: ArrayLike<number> = [];
let bit = 0;
let end = 0;

function take(count: number) {
  let value = 0;
  for (let got = 0; got < count;) {
    const from = bit & 7;
    const width = Math.min(8 - from, count - got);
    value |= ((bytes[bit >> 3] >> from) & ((1 << width) - 1)) << got;
    got += width;
    bit += width;
  }
  return value;
}

const width = (count: number) => 32 - Math.clz32(count);

/** The type and inputs of each task, three numbers per task, or undefined when it is not a task list this can read. */
export function readTopology(topology: Uint8Array): Uint8Array | undefined {
  if (topology.length < 2) return;
  bytes = topology;
  bit = 0;
  const reference = take(4);
  const count = take(reference);
  if (!count) return;
  const result = new Uint8Array(count * 3);
  for (let i = 0; i < count; i++) {
    if (bit + 4 + 2 * reference > topology.length * 8 + reference) return;
    const type = take(4);
    if (INPUTS[type] === undefined) return;
    result[i * 3] = type;
    for (let k = 1; k <= INPUTS[type]; k++) if ((result[i * 3 + k] = take(reference)) >= i) return;
  }
  return bit <= topology.length * 8 ? result : undefined;
}

/** Reads the numbers that go with a topology into `out`. Returns the offset after them, or 0 when they do not fit. */
export function readTasks(topology: Uint8Array, data: ArrayLike<number>, start: number, [clips, bones, masks]: RecipeSizes, out: PoseTasks) {
  bytes = data;
  bit = start * 8;
  end = data.length * 8;
  const clipWidth = width(clips);
  const boneWidth = width(bones);
  const maskWidth = width(masks);
  out.count = topology.length / 3;
  for (let i = 0; i < out.count; i++) {
    const task = out.tasks[i] ??= createTask();
    const type = task.type = topology[i * 3];
    task.a = topology[i * 3 + 1];
    task.b = topology[i * 3 + 2];
    task.clip = task.phase = 0;
    task.maskCount = 0;
    task.weight = 1;
    if (type === SAMPLE) {
      task.clip = take(clipWidth);
      task.phase = take(16) / 65535;
      if (task.clip >= clips) return 0;
    } else if (type === FOLLOW || type === TWO_BONE_IK) {
      task.bone = take(boneWidth);
      if (type === TWO_BONE_IK) bit++;
      task.target = take(boneWidth);
      if (type === FOLLOW) task.translationOnly = take(2) === TRANSLATION_ONLY;
      else {
        const blending = take(1);
        bit++;
        if (blending) {
          task.weight = take(8) / 255;
          bit++;
        }
      }
      if (task.bone >= bones || task.target >= bones) return 0;
    } else if (type === CACHE_WRITE || type === CACHE_READ) {
      task.slot = take(6);
    } else {
      task.weight = take(8) / 255;
      if (take(1)) {
        const count = task.maskCount = take(5);
        const reference = width(count - 1);
        for (let k = 0; k < count; k++) {
          const mask = task.masks[k] ??= { type: 0, a: 0, b: 0, weight: 0 };
          mask.type = take(3);
          mask.a = mask.b = 0;
          if (mask.type === MASK) {
            if ((mask.a = take(maskWidth)) >= masks) return 0;
            continue;
          }
          if (mask.type > MASK_COMBINE) return 0;
          if (mask.type !== MASK_CONSTANT) {
            mask.a = take(reference);
            if (mask.type !== MASK_SCALE) mask.b = take(reference);
            if (mask.a >= k || (mask.type !== MASK_SCALE && mask.b >= k)) return 0;
          }
          if (mask.type !== MASK_COMBINE) mask.weight = take(8) / 255;
        }
      }
    }
    if (bit > end) return 0;
  }
  return (bit + 7) >> 3;
}

const latestRecipe = untilUpdate((pawn) => {
  if (pawn.getField(VERSION) !== 3) return;
  const slot = slots[pawn.getField<number>(ACTIVE_SLOT) ?? -1];
  const topology = slot && pawn.getField<Uint8Array>(slot);
  const data = pawn.getField<number[]>(DYNAMIC);
  if (!topology || !data || data.length < 5) return;
  return { topology, data, stamp: data[0] | (data[1] << 8) | (data[2] << 16) | (data[3] << 24) };
});

/** The recorded topology and data of a pawn's pose this server tick. */
export function recordedRecipe(pawn: Entity, tick: number | null): { topology: Uint8Array; data: ArrayLike<number> } | undefined {
  const recipe = tick === null ? undefined : latestRecipe(pawn);
  return recipe?.stamp === tick ? recipe : undefined;
}

export const recipeSizes = (body: number | string): RecipeSizes | undefined => (sizes as Record<string, RecipeSizes>)[body];

/** Collects the task lists of a hero in one body. `topologies` is shared by the heroes of a match. */
export function recipeRecorder(body: number | string, topologies: TopologyList) {
  const size = recipeSizes(body);
  const scratch = createTasks();
  const topology: number[] = [];
  const ends: number[] = [];
  let data = new Uint8Array(1 << 16);
  let length = 0;
  return {
    record(pawn: Entity | undefined, n: number, tick: number | null) {
      if (n % RECIPE_STEP || !size) return;
      let entry = 0;
      const recipe = pawn && recordedRecipe(pawn, tick);
      if (recipe) {
        entry = topologies.index(recipe.topology);
        const after = entry && readTasks(topologies.tasks[entry]!, recipe.data, 4, size, scratch);
        if (!after) entry = 0;
        else {
          const count = after - 4;
          if (length + count > data.length) {
            const larger = new Uint8Array(data.length * 2);
            larger.set(data);
            data = larger;
          }
          for (let i = 0; i < count; i++) data[length + i] = recipe.data[i + 4];
          length += count;
        }
      }
      while (topology.length < n / RECIPE_STEP) {
        topology.push(0);
        ends.push(ends.at(-1) ?? 0);
      }
      topology.push(entry);
      ends.push(length);
    },
    finish(): RecipeTrack | undefined {
      return size && length ? { sizes: size, topology: new Uint16Array(topology), ends: new Uint32Array(ends), data: data.slice(0, length) } : undefined;
    },
  };
}

export interface TopologyList {
  /** By index, from 1. Undefined for lists that cannot be read. */
  tasks: (Uint8Array | undefined)[];
  index(topology: Uint8Array): number;
}

export function topologyList(): TopologyList {
  const tasks: (Uint8Array | undefined)[] = [undefined];
  const byContent = new Map<string, number>();
  const byArray = new WeakMap<Uint8Array, number>();
  return {
    tasks,
    index(topology) {
      let index = byArray.get(topology);
      if (index !== undefined) return index;
      const key = String.fromCharCode(...topology);
      index = byContent.get(key);
      if (index === undefined) {
        const read = readTopology(topology);
        index = read && tasks.length < 65536 ? tasks.push(read) - 1 : 0;
        byContent.set(key, index);
      }
      byArray.set(topology, index);
      return index;
    },
  };
}
