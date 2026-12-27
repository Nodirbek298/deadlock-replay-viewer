import type { Entity } from '@deademx/deadlock';

import { field, revision, untilUpdate } from './fastFields.ts';
import { abilityId } from './ability.ts';
import { FIGURE_PACE, layerClip, layerPhase, layerWeight, packLayer, sameLayer } from './layers.ts';
import type { Figure, Look } from './types.ts';
import unitModels from './unitModels.json' with { type: 'json' };

interface ModelInfo { name: string; clips: number[]; masks: number; sequences?: boolean; puff?: string }

/** By the resource id entities name their model with. `clips` holds their lengths in seconds, in the order recipes number them, or entities where they are `sequences`. */
const MODELS: Record<string, ModelInfo> = unitModels.models;
/** Material groups of the units whose own state leaves the choice to the client. */
const SKINS: Record<string, string | string[]> = unitModels.skins;

const BODY = 'CBodyComponent.m_skeletonInstance.';
const resourceOf = field(`${BODY}m_modelState.m_hModel`);
const meshGroupsOf = field<bigint>(`${BODY}m_modelState.m_MeshGroupMask`);
const materialGroupOf = field<number>(`${BODY}m_materialGroup`);
const scaleOf = field<number>(`${BODY}m_flScale`);
const lifeOf = field<number>('m_lifeState');
const teamOf = field<number>('m_iTeamNum');
const kindOf = field<number>('m_nSubclassID');
const effectFlagsOf = field<number>('m_fEffects');
const statesOf = field<number>('m_pModifierProp.m_bvEnabledStateMask.0000');
const CONTROLLER = 'CBodyComponent.m_animationController.';
const versionOf = field<number>(`${CONTROLLER}m_nSerializePoseRecipeVersionAG2`);
const activeSlotOf = field<number>(`${CONTROLLER}m_nSerializePoseRecipeAG2ActiveSlot`);
const dynamicOf = field<number[]>(`${CONTROLLER}m_SerializePoseRecipeAG2Dynamic`);
const TOPOLOGIES = Array.from({ length: 32 }, (_, i) =>
  field<Uint8Array>(`${CONTROLLER}m_SerializePoseRecipeAG2Slots.${String(i).padStart(4, '0')}.m_topology`));
const SEQUENCE = `${CONTROLLER}m_hSequence`;
const SEQUENCE_START = `${CONTROLLER}m_flSeqStartTime`;
const LOOP_MODE = `${CONTROLLER}m_nAnimLoopMode`;
const EF_NODRAW = 32;
const INVULNERABLE = 1 << 21;
const ALL = 0xffffffffffffffffn;

// Tasks of a pose recipe, by the poses they start from.
const SAMPLE = 1, BLEND = 6, ADD = 7, OVERLAY = 9;
const INPUTS: Record<number, number> = { 0: 1, 1: 0, 4: 1, 5: 0, 6: 2, 7: 2, 8: 2, 9: 2, 10: 1, 11: 1 };

const bitsFor = (count: number) => Math.ceil(Math.log2(count));

/** Reads up to 24 bits at a time, lowest first. */
function bitReader(bytes: ArrayLike<number>, start = 0) {
  let bit = start;
  return (count: number) => {
    const at = bit >> 3;
    const word = bytes[at] | bytes[at + 1] << 8 | bytes[at + 2] << 16 | bytes[at + 3] << 24;
    const value = (word >>> (bit & 7)) & ((1 << count) - 1);
    bit += count;
    return value;
  };
}

interface Task { type: number; inputs: number[] }

/** The tasks of a recipe, each blending the results of earlier ones. The last is the pose. */
export function recipeTasks(topology: ArrayLike<number>): Task[] {
  const read = bitReader(topology);
  const width = read(4);
  const tasks: Task[] = [];
  for (let left = read(width); left > 0; left--) {
    const type = read(4);
    if (!(type in INPUTS)) return [];
    tasks.push({ type, inputs: Array.from({ length: INPUTS[type] }, () => read(width)) });
  }
  return tasks.every(({ inputs }, i) => inputs.every((input) => input < i)) ? tasks : [];
}

/** The clips a recipe plays, as packed layers. */
export function recipeLayers(tasks: Task[], data: ArrayLike<number>, { clips, masks }: Pick<ModelInfo, 'clips' | 'masks'>): number[] {
  // The first four bytes are the tick.
  const read = bitReader(data, 32);
  const clipBits = 32 - Math.clz32(clips.length), maskBits = 32 - Math.clz32(masks);
  const values: { clip?: number; phase?: number; weight?: number; mask?: number }[] = [];
  read: for (const { type } of tasks) {
    if (type === SAMPLE) values.push({ clip: read(clipBits), phase: read(16) });
    else if (type >= BLEND && type <= OVERLAY) {
      const value = { weight: read(8) / 255, mask: 0 };
      values.push(value);
      if (!read(1)) continue;
      const count = read(5), itemBits = bitsFor(count);
      for (let i = 0; i < count; i++) {
        const kind = read(3);
        if (kind === 0) value.mask ||= read(maskBits) + 1;
        else if (kind === 1) read(8);
        else if (kind === 2) read(2 * itemBits + 8);
        else if (kind === 3) read(itemBits + 8);
        else if (kind === 4) read(2 * itemBits);
        else break read;
      }
    } else if (type === 0 || type === 5) {
      read(6);
      values.push({});
    } else break;
  }
  const layers: number[] = [];
  const flatten = (index: number, share: number, over: number) => {
    const { type, inputs } = tasks[index];
    const { clip, phase = 0, weight = 0, mask = 0 } = values[index] ?? {};
    if (type === SAMPLE) {
      if (clip !== undefined && share > 0.004 && clips[clip]) layers.push(packLayer(clip, over, share, phase));
    } else if (type === ADD) {
      flatten(inputs[0], share, over);
      flatten(inputs[1], share * weight, mask || over);
    } else if (inputs.length === 2) {
      flatten(inputs[0], mask ? share : share * (1 - weight), over);
      flatten(inputs[1], share * weight, mask || over);
    } else if (inputs.length) flatten(inputs[0], share, over);
  };
  if (tasks.length) flatten(tasks.length - 1, 1, 0);
  return layers;
}

let handle: unknown, model: ModelInfo | undefined;
/** Remembers the last answer, since entities of a kind mostly come one after another. */
const modelOf = untilUpdate((entity) => {
  const wanted = resourceOf(entity);
  if (wanted !== handle) {
    handle = wanted;
    model = MODELS[String(wanted)];
  }
  return model;
});

/** The effect an entity's model breaks with. */
export const puffOf = (entity: Entity) => modelOf(entity)?.puff;

export const appearance = untilUpdate((entity): Omit<Look, 'tick'> => {
  const team = teamOf(entity) === 3 ? 1 : 0;
  const skins = SKINS[kindOf(entity) ?? 0];
  const mask = meshGroupsOf(entity) ?? ALL;
  return {
    model: modelOf(entity)?.name ?? '',
    skin: materialGroupOf(entity) || (skins ? abilityId(Array.isArray(skins) ? skins[team] : skins) : 0),
    scale: scaleOf(entity) ?? 1,
    mask: (effectFlagsOf(entity) ?? 0) & EF_NODRAW ? 0 : mask === ALL ? 0xffffffff : Number(BigInt.asUintN(32, BigInt(mask))),
    invulnerable: !!((statesOf(entity) ?? 0) & INVULNERABLE),
  };
});

const recipes = new Map<string, Task[]>();
const recipeOf = new WeakMap<Uint8Array, Task[]>();

/** The tick and the clips of the pose an entity holds, or undefined if it records none this reads. */
const recordedPose = untilUpdate((entity) => {
  const model = modelOf(entity);
  if (!model?.clips.length || versionOf(entity) !== 3) return;
  const topology = TOPOLOGIES[activeSlotOf(entity) ?? -1]?.(entity);
  const data = dynamicOf(entity);
  if (!topology || !data || data.length < 7) return;
  let tasks = recipeOf.get(topology);
  if (!tasks) {
    const key = topology.join();
    tasks = recipes.get(key);
    if (!tasks) recipes.set(key, tasks = recipeTasks(topology));
    recipeOf.set(topology, tasks);
  }
  const layers = recipeLayers(tasks, data, model);
  return layers.length ? { stamp: data[0] + data[1] * 2 ** 8 + data[2] * 2 ** 16 + data[3] * 2 ** 24, layers, clips: model.clips } : undefined;
});

/** The sequence an entity plays and the second it began, for models that have no graph. */
const recordedSequence = untilUpdate((entity) => {
  const model = modelOf(entity);
  if (!model?.sequences) return;
  const clip = entity.getField<number>(SEQUENCE) ?? -1;
  if (!model.clips[clip]) return;
  return { clip, seconds: model.clips[clip], began: entity.getField<number>(SEQUENCE_START) ?? 0, loops: entity.getField<number>(LOOP_MODE) !== 0 };
});

/** Rows of the poses a sequence goes through between two ticks. It began at a third, and ends or goes on from the start. */
export function sequencePoses(clip: number, length: number, loops: boolean, began: number, from: number, until: number) {
  const row = (tick: number) => {
    const phase = (tick - began) / length;
    return [tick, packLayer(clip, 0, 1, Math.round(65535 * (loops ? phase - Math.floor(phase) : Math.min(1, phase))))];
  };
  const last = loops ? until : Math.min(until, Math.ceil(began + length));
  return last > from ? [row(from), row(last)] : [row(from)];
}

interface Reading { tick: number; values: number[] }

/** Passes on the readings of values that mostly change evenly, but for those that lie on a line between the others. */
export function thinned<T extends Reading>(tolerances: number[], keep: (reading: T) => void) {
  let key: T | undefined, last: T | undefined, slopes: number[] | undefined;
  const strays = ({ tick, values }: T, from: T, slopes: number[]) => {
    for (let i = 0; i < slopes.length; i++) {
      if (Math.abs(from.values[i] + slopes[i] * (tick - from.tick) - values[i]) > tolerances[i % tolerances.length]) return true;
    }
    return false;
  };
  const mark = (reading: T) => {
    if (key !== reading) keep(reading);
    key = reading;
    slopes = undefined;
  };
  return {
    /** With `cut`, nothing leads over from the reading before. */
    add(reading: T, cut = false) {
      if (!key || !last || cut) {
        if (last) mark(last);
        mark(reading);
      } else {
        if (slopes && strays(reading, key, slopes)) mark(last);
        slopes ??= reading.values.map((value, i) => (value - key!.values[i]) / (reading.tick - key!.tick));
      }
      last = reading;
    },
    end() { if (last) mark(last); },
  };
}

/** Whether the entity wears one of the exported models. */
export const drawable = (entity: Entity) => !!modelOf(entity);

/** Follows an entity, keeping its looks, the clips it plays and, with `placeOf`, which has to return a new array each time, its ways. One that `tumbles` has a quaternion for its yaw. */
export function followFigure(tickRate: number, placeOf?: (entity: Entity) => number[], tumbles?: boolean) {
  const figure: Figure = { looks: [], until: Infinity, poses: new Uint32Array(), width: 1, tumbles };
  const path: number[] = [], poses: number[][] = [];
  const places = thinned<Reading>(tumbles ? [0.5, 0.5, 0.5, 0.01, 0.01, 0.01, 0.01] : [0.5, 0.5, 0.5, 0.3], ({ tick, values }) => path.push(tick, ...values));
  const clips = thinned<Reading & { layers: number[] }>([0.012, 0.03], ({ tick, layers }) => poses.push([tick, ...layers]));
  let place: number[] | undefined;
  let seen: number | undefined, placed: number | undefined, visit = 0;
  let pose: { stamp: number; tick: number; layers: number[]; values: number[]; drift: number[] } | undefined;
  let sequence: ReturnType<typeof recordedSequence>, began = 0, from = 0;
  const endSequence = (tick: number) => {
    if (sequence) poses.push(...sequencePoses(sequence.clip, sequence.seconds * tickRate, sequence.loops, began, from, tick - 1));
  };
  return {
    figure,
    /** Whether to sample it every tick, and not just every FIGURE_PACE. */
    travels: !!placeOf,
    sample(entity: Entity, tick: number, serverTick: number) {
      const now = revision(entity);
      if (placeOf && (tumbles ? visit !== tick : placed !== now)) {
        placed = now;
        const at = placeOf(entity);
        if (at.every(Number.isFinite)) {
          if (place && tick - visit > 1) places.add({ tick: tick - 1, values: place });
          // Turning goes the shorter way.
          if (place && tumbles) {
            const { 3: x, 4: y, 5: z, 6: w } = place;
            if (x * at[3] + y * at[4] + z * at[5] + w * at[6] < 0) for (let i = 3; i < 7; i++) at[i] = -at[i];
          } else if (place) at[3] = place[3] + ((((at[3] - place[3]) % 360) + 540) % 360) - 180;
          places.add({ tick, values: at }, !!place && Math.hypot(at[0] - place[0], at[1] - place[1], at[2] - place[2]) > 200);
          place = at;
        }
        visit = tick;
      }
      if (seen === now || seen !== undefined && tick % FIGURE_PACE) return;
      seen = now;
      if (lifeOf(entity)) figure.breaks = true;
      const look = appearance(entity), previous = figure.looks.at(-1);
      if (look.model !== previous?.model || look.skin !== previous.skin || look.scale !== previous.scale || look.mask !== previous.mask
        || look.invulnerable !== previous.invulnerable) {
        figure.looks.push({ tick, ...look });
      }
      const played = recordedSequence(entity);
      if (played && (played.clip !== sequence?.clip || played.began !== sequence.began)) {
        endSequence(tick);
        sequence = played;
        from = tick;
        began = tick - Math.max(0, serverTick - played.began * tickRate);
      }
      const recorded = recordedPose(entity);
      if (!recorded || recorded.stamp === pose?.stamp) return;
      const { stamp, layers } = recorded;
      const age = serverTick - stamp;
      const when = age >= 0 && age < 64 ? tick - age : tick;
      const span = when - (pose?.tick ?? 0);
      const before = pose && span > 0 && span <= 4 * FIGURE_PACE && layers.length === pose.layers.length ? pose : undefined;
      let same = !!before;
      for (let i = 0; same && i < layers.length; i++) same = sameLayer(layers[i], before!.layers[i]);
      const drift: number[] = [], values: number[] = [];
      let strayed = false;
      for (let i = 0; i < layers.length; i++) {
        let phase = layerPhase(layers[i]);
        if (same) {
          const due = span / (recorded.clips[layerClip(layers[i])] * tickRate);
          const advance = phase - layerPhase(before!.layers[i]);
          const moved = advance + Math.round(due - advance);
          drift[i] = (before!.drift[i] ?? 0) + moved - due;
          if (Math.abs(drift[i]) > 0.4) strayed = true;
          phase = before!.values[2 * i] + moved;
        }
        values.push(phase, layerWeight(layers[i]));
      }
      // Which turn of a clip the next phase belongs to can only be told near the clip's own pace.
      if (strayed) {
        clips.end();
        drift.length = 0;
      }
      clips.add({ tick: when, values, layers }, !same);
      pose = { stamp, tick: when, layers, values, drift };
    },
    end(tick: number) {
      figure.until = tick;
      places.end();
      clips.end();
      endSequence(tick);
      if (placeOf) figure.path = Float32Array.from(path);
      figure.width = 1 + Math.max(0, ...poses.map((row) => row.length - 1));
      figure.poses = new Uint32Array(poses.length * figure.width);
      poses.forEach((row, i) => figure.poses.set(row, i * figure.width));
    },
  };
}
