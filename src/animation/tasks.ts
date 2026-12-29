import {
  ADDITIVE, CACHE_READ, CACHE_WRITE, EMPTY_POSE, FOLLOW, MASK, MASK_BLEND, MASK_CONSTANT, MASK_SCALE, MODEL_SPACE, SAMPLE, TWO_BONE_IK,
} from '../replay/recipe.ts';
import type { PoseTask, PoseTasks } from '../replay/recipe.ts';
import { createPose, mixRotation, sampleClip } from './library.ts';
import type { BonePose, ClipLibrary } from './library.ts';

/** A task beside the recorded ones: the pose the bones already have. */
export const CURRENT = 15;

function turn(out: Float32Array, o: number, a: Float32Array, i: number, b: Float32Array, j: number) {
  const ax = a[i], ay = a[i + 1], az = a[i + 2], aw = a[i + 3];
  const bx = b[j], by = b[j + 1], bz = b[j + 2], bw = b[j + 3];
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

function turnBack(out: Float32Array, o: number, a: Float32Array, i: number, b: Float32Array, j: number) {
  const ax = -a[i], ay = -a[i + 1], az = -a[i + 2], aw = a[i + 3];
  const bx = b[j], by = b[j + 1], bz = b[j + 2], bw = b[j + 3];
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

function move(a: BonePose, b: BonePose, bone: number, weight: number) {
  for (let k = bone * 3; k < bone * 3 + 3; k++) {
    a.position[k] += (b.position[k] - a.position[k]) * weight;
    a.scale[k] += (b.scale[k] - a.scale[k]) * weight;
  }
}

/** Blends the whole pose `b` into `a`. */
export function blend(a: BonePose, b: BonePose, weight: number, mask?: Float32Array) {
  for (let bone = 0; bone < a.rotation.length / 4; bone++) {
    const share = mask ? weight * mask[bone] : weight;
    if (!share) continue;
    mixRotation(a.rotation, bone * 4, a.rotation, bone * 4, b.rotation, bone * 4, share);
    move(a, b, bone, share);
  }
}

const spare = new Float32Array(16);

function addPose(a: BonePose, b: BonePose, weight: number, mask?: Float32Array) {
  for (let bone = 0; bone < a.rotation.length / 4; bone++) {
    const share = mask ? weight * mask[bone] : weight;
    if (!share) continue;
    turn(spare, 0, a.rotation, bone * 4, b.rotation, bone * 4);
    mixRotation(a.rotation, bone * 4, a.rotation, bone * 4, spare, 0, share);
    for (let k = bone * 3; k < bone * 3 + 3; k++) {
      a.position[k] += b.position[k] * share;
      a.scale[k] *= 1 + (b.scale[k] - 1) * share;
    }
  }
}

let under = new Float32Array(0);
let over = new Float32Array(0);
let result = new Float32Array(0);

/** Blends rotations as they stand in the model, so a masked upper body keeps its bearing whatever the hips do. */
function blendInModel(a: BonePose, b: BonePose, parents: number[], weight: number, mask?: Float32Array) {
  if (under.length < a.rotation.length) {
    under = new Float32Array(a.rotation.length);
    over = new Float32Array(a.rotation.length);
    result = new Float32Array(a.rotation.length);
  }
  for (let bone = 0; bone < parents.length; bone++) {
    const i = bone * 4;
    const parent = parents[bone] * 4;
    if (parent < 0) {
      for (let k = i; k < i + 4; k++) {
        under[k] = a.rotation[k];
        over[k] = b.rotation[k];
      }
    } else {
      turn(under, i, under, parent, a.rotation, i);
      turn(over, i, over, parent, b.rotation, i);
    }
    const share = mask ? weight * mask[bone] : weight;
    if (share) {
      mixRotation(result, i, under, i, over, i, share);
      if (parent < 0) for (let k = i; k < i + 4; k++) a.rotation[k] = result[k];
      else turnBack(a.rotation, i, result, parent, result, i);
      move(a, b, bone, share);
    } else if (parent < 0) for (let k = i; k < i + 4; k++) result[k] = under[k];
    else turn(result, i, result, parent, a.rotation, i);
  }
}

/** Position, rotation and scale of a bone in the model, by walking up from it. */
export class Place {
  readonly position = new Float32Array(3);
  readonly rotation = new Float32Array(4);
  scale = 1;

  read({ position, rotation, scale }: BonePose, parents: number[], bone: number) {
    this.position.fill(0);
    this.rotation.fill(0)[3] = 1;
    this.scale = 1;
    for (; bone >= 0; bone = parents[bone]) {
      const size = scale[bone * 3];
      for (let k = 0; k < 3; k++) this.position[k] *= size;
      spin(this.position, rotation, bone * 4, this.position);
      for (let k = 0; k < 3; k++) this.position[k] += position[bone * 3 + k];
      turn(spare, 0, rotation, bone * 4, this.rotation, 0);
      for (let k = 0; k < 4; k++) this.rotation[k] = spare[k];
      this.scale *= size;
    }
    return this;
  }
}

function spin(out: Float32Array, q: Float32Array, i: number, v: ArrayLike<number>) {
  const x = q[i], y = q[i + 1], z = q[i + 2], w = q[i + 3];
  const vx = v[0], vy = v[1], vz = v[2];
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  out[0] = vx + w * tx + y * tz - z * ty;
  out[1] = vy + w * ty + z * tx - x * tz;
  out[2] = vz + w * tz + x * ty - y * tx;
}

const goal = new Place();
const frame = new Place();
const upper = new Place();
const lower = new Place();
const tip = new Place();
const local = new Float32Array(3);
const back = new Float32Array(4);

/** Puts a bone at a place in the model by changing its local transform. */
function put(pose: BonePose, parents: number[], bone: number, place: Place, rotate: boolean) {
  const parent = parents[bone];
  if (parent < 0) return;
  frame.read(pose, parents, parent);
  for (let k = 0; k < 3; k++) local[k] = (place.position[k] - frame.position[k]) / frame.scale;
  for (let k = 0; k < 4; k++) back[k] = k < 3 ? -frame.rotation[k] : frame.rotation[k];
  spin(local, back, 0, local);
  pose.position.set(local, bone * 3);
  if (rotate) turnBack(pose.rotation, bone * 4, frame.rotation, 0, place.rotation, 0);
}

const to = new Float32Array(3);
const from = new Float32Array(3);
const arc = new Float32Array(4);

/** The rotation that takes one direction to another. */
function between(a: Float32Array, b: Float32Array) {
  const lengths = Math.hypot(a[0], a[1], a[2]) * Math.hypot(b[0], b[1], b[2]);
  arc[0] = a[1] * b[2] - a[2] * b[1];
  arc[1] = a[2] * b[0] - a[0] * b[2];
  arc[2] = a[0] * b[1] - a[1] * b[0];
  arc[3] = lengths + a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const size = Math.hypot(arc[0], arc[1], arc[2], arc[3]);
  if (size < 1e-8) arc.fill(0)[3] = 1;
  else for (let k = 0; k < 4; k++) arc[k] /= size;
  return arc;
}

/** Turns a bone, given where it is, by `arc` in the model. */
function swing(pose: BonePose, parents: number[], bone: number, place: Place) {
  turn(place.rotation, 0, arc, 0, place.rotation, 0);
  put(pose, parents, bone, place, true);
}

/** Bends a limb so its end reaches the goal in model space. */
function reach(pose: BonePose, { parents, rest }: ClipLibrary, bone: number, weight: number) {
  const middle = parents[bone];
  const top = parents[middle];
  if (!(top >= 0) || weight <= 0) return;
  upper.read(pose, parents, top);
  lower.read(pose, parents, middle);
  tip.read(pose, parents, bone);
  for (let k = 0; k < 3; k++) goal.position[k] = tip.position[k] + (goal.position[k] - tip.position[k]) * weight;
  mixRotation(goal.rotation, 0, tip.rotation, 0, goal.rotation, 0, weight);

  for (let k = 0; k < 3; k++) {
    from[k] = tip.position[k] - lower.position[k];
    to[k] = upper.position[k] - lower.position[k];
    local[k] = goal.position[k] - upper.position[k];
  }
  const shin = Math.hypot(from[0], from[1], from[2]);
  const thigh = Math.hypot(to[0], to[1], to[2]);
  if (!shin || !thigh) return;
  const distance = Math.max(Math.abs(thigh - shin) + 1e-4, Math.min(thigh + shin - 1e-4, Math.hypot(local[0], local[1], local[2])));
  const bent = Math.acos(Math.max(-1, Math.min(1, (from[0] * to[0] + from[1] * to[1] + from[2] * to[2]) / (shin * thigh))));
  const wanted = Math.acos(Math.max(-1, Math.min(1, (thigh * thigh + shin * shin - distance * distance) / (2 * thigh * shin))));
  // Around the joint's own hinge, from the upper part towards the lower one.
  const x = to[1] * from[2] - to[2] * from[1], y = to[2] * from[0] - to[0] * from[2], z = to[0] * from[1] - to[1] * from[0];
  const size = Math.hypot(x, y, z);
  const i = middle * 4;
  const bend = Math.sign(rest.rotation[i + 2] * rest.rotation[i + 3]);
  const along = pose.position[middle * 3] * upper.scale * pose.position[bone * 3] * lower.scale;
  // A fully folded limb loses its bend direction. For a Z hinge, take it from the bind pose.
  if (bend && along > 0.99999 * thigh * shin && Math.abs(pose.rotation[i]) + Math.abs(pose.rotation[i + 1]) < 1e-4) {
    pose.rotation[i] = pose.rotation[i + 1] = 0;
    pose.rotation[i + 2] = bend * Math.cos(wanted / 2);
    pose.rotation[i + 3] = Math.sin(wanted / 2);
    tip.read(pose, parents, bone);
  } else if (size > 1e-6) {
    const half = (wanted - bent) / 2;
    const sine = Math.sin(half) / size;
    arc[0] = x * sine;
    arc[1] = y * sine;
    arc[2] = z * sine;
    arc[3] = Math.cos(half);
    swing(pose, parents, middle, lower);
    tip.read(pose, parents, bone);
  }
  for (let k = 0; k < 3; k++) {
    from[k] = tip.position[k] - upper.position[k];
    to[k] = goal.position[k] - upper.position[k];
  }
  between(from, to);
  swing(pose, parents, top, upper);
  tip.read(pose, parents, bone);
  tip.rotation.set(goal.rotation);
  put(pose, parents, bone, tip, true);
}

// The hand tracks the grip. A straight line between swings can take it through the shoulder.
function weaponArc(a: BonePose, b: BonePose, weight: number, weapon: number) {
  if (weight <= 0 || weight >= 1) return;
  const i = weapon * 3;
  for (let k = 0; k < 3; k++) {
    from[k] = a.position[i + k];
    to[k] = b.position[i + k];
  }
  const start = Math.hypot(from[0], from[1], from[2]), end = Math.hypot(to[0], to[1], to[2]);
  if (!start || !end) return;
  between(from, to);
  if (!arc[0] && !arc[1] && !arc[2]) return;
  back.fill(0)[3] = 1;
  mixRotation(arc, 0, back, 0, arc, 0, weight);
  spin(local, arc, 0, from);
  const scale = 1 + weight * (end / start - 1);
  for (let k = 0; k < 3; k++) local[k] *= scale;
  return local;
}

/** Retain a grip across a change of clips only when both recorded poses hold the same part of the weapon. */
export function weaponBlend(library: ClipLibrary) {
  const { bones, parents } = library;
  const weapon = bones.indexOf('weapon');
  const hands = ['R', 'L'].flatMap(side => {
    const hand = bones.indexOf('hand_' + side), grip = bones.indexOf('weaponHand_' + side);
    if (weapon < 0 || hand < 0 || parents[grip] !== weapon) return [];
    return [{ hand, grip, offset: new Float32Array(3), held: false }];
  });
  if (!hands.length) return blend;

  function offset(pose: BonePose, hand: number, grip: number, out: Float32Array) {
    tip.read(pose, parents, hand);
    goal.read(pose, parents, grip);
    for (let k = 0; k < 3; k++) out[k] = tip.position[k] - goal.position[k];
    return Math.hypot(out[0], out[1], out[2]);
  }

  return (a: BonePose, b: BonePose, t: number) => {
    for (const link of hands) {
      const { hand, grip } = link;
      link.held = offset(a, hand, grip, link.offset) < 0.03 && offset(b, hand, grip, local) < 0.03;
      if (!link.held) continue;
      for (let k = 0; k < 3; k++) {
        const i = grip * 3 + k;
        if (Math.abs(a.position[i] - b.position[i]) > 0.06) link.held = false;
        link.offset[k] += (local[k] - link.offset[k]) * t;
      }
    }
    blend(a, b, t);
    let anchored = false;
    for (const link of hands) {
      if (!link.held) continue;
      const { hand, grip } = link;
      tip.read(a, parents, hand);
      goal.read(a, parents, grip);
      for (let k = 0; k < 3; k++) goal.position[k] += link.offset[k];
      goal.rotation.set(tip.rotation);
      reach(a, library, hand, 1);
      // Only the primary grip can move the weapon if the arm is too short.
      if (anchored) continue;
      anchored = true;
      for (let k = 0; k < 3; k++) local[k] = tip.position[k] - goal.position[k];
      goal.read(a, parents, weapon);
      for (let k = 0; k < 3; k++) goal.position[k] += local[k];
      put(a, parents, weapon, goal, false);
    }
  };
}

/** Height above the floor needed by the boot vertices in this bone's local space. */
function clearance(vertices: number[], rotation: Float32Array) {
  const [x, y, z, w] = rotation;
  const a = 2 * (x * y + z * w), b = 1 - 2 * (x * x + z * z), c = 2 * (y * z - x * w);
  let low = 0;
  for (let i = 0; i < vertices.length; i += 3) low = Math.min(low, a * vertices[i] + b * vertices[i + 1] + c * vertices[i + 2]);
  return -low;
}

export type FootHeight = (x: number, z: number) => number;

/** Blending a slide into a stride can swing the foot below both clips' ankle targets. */
export function footPlacement(library: ClipLibrary, soles: Map<string, number[]>) {
  const { bones, parents } = library;
  const feet = ['L', 'R'].flatMap(side => {
    const ankle = bones.indexOf('ankle_' + side), ball = bones.indexOf('ball_' + side);
    const heel = soles.get(bones[ankle]), toe = soles.get(bones[ball]);
    if (!heel || !toe || parents[ball] !== ankle || bones[parents[ankle]] !== 'leg_lower_' + side) return [];
    return [{ ankle, ball, target: bones.indexOf('leg_' + side + '_IKTARGET'), heel, toe }];
  });
  return (pose: BonePose, ground?: FootHeight) => {
    for (const { ankle, ball, target, heel, toe } of feet) {
      tip.read(pose, parents, ankle);
      frame.read(pose, parents, ball);
      const heelDepth = clearance(heel, tip.rotation) * tip.scale - tip.position[1];
      const toeDepth = clearance(toe, frame.rotation) * frame.scale - frame.position[1];
      const rear = ground?.(tip.position[0], tip.position[2]) ?? 0;
      const front = ground?.(frame.position[0], frame.position[2]) ?? 0;
      if (heelDepth + rear <= 0 && toeDepth + front <= 0) continue;
      const depth = Math.max(0, heelDepth, toeDepth);
      goal.read(pose, parents, target < 0 ? ankle : target);
      // A target from another part of the stride must not drag the foot farther sideways than it sank.
      const dx = goal.position[0] - tip.position[0], dz = goal.position[2] - tip.position[2];
      const weight = Math.min(1, depth / Math.max(0.15, Math.hypot(dx, dz)));
      goal.position[0] = tip.position[0] + dx * weight;
      goal.position[2] = tip.position[2] + dz * weight;
      mixRotation(goal.rotation, 0, tip.rotation, 0, goal.rotation, 0, weight);
      for (let k = 0; k < 3; k++) local[k] = pose.position[ball * 3 + k] * tip.scale;
      spin(local, goal.rotation, 0, local);
      turn(frame.rotation, 0, goal.rotation, 0, pose.rotation, ball * 4);
      goal.position[1] = Math.max(rear + clearance(heel, goal.rotation) * tip.scale,
        front + clearance(toe, frame.rotation) * frame.scale - local[1]);
      reach(pose, library, ankle, 1);
    }
  };
}

const masks: Float32Array[] = [];

function mask(library: ClipLibrary, task: PoseTask) {
  const bones = library.bones.length;
  let made: Float32Array | undefined;
  for (let i = 0; i < task.maskCount; i++) {
    const { type, a, b, weight } = task.masks[i];
    if (type === MASK && task.maskCount === 1) return library.masks[a];
    if (!masks[i] || masks[i].length < bones) masks[i] = new Float32Array(bones);
    made = masks[i];
    if (type === MASK) made.set(library.masks[a]);
    else if (type === MASK_CONSTANT) made.fill(weight);
    else if (type === MASK_SCALE) for (let k = 0; k < bones; k++) made[k] = masks[a][k] * weight;
    else if (type === MASK_BLEND) for (let k = 0; k < bones; k++) made[k] = masks[a][k] + (masks[b][k] - masks[a][k]) * weight;
    else for (let k = 0; k < bones; k++) made[k] = masks[a][k] * masks[b][k];
  }
  return made;
}

function uniformMask(task: PoseTask) {
  for (let i = 0; i < task.maskCount; i++) if (task.masks[i].type === MASK) return false;
  return true;
}

/** Carries out recorded animation tasks for one skeleton. The pose returned is valid until the next call. */
export function taskRunner(library: ClipLibrary, current?: BonePose) {
  const { parents, bones } = library;
  const weapon = bones.indexOf('weapon');
  function gripping(tasks: PoseTask[], i: number) {
    const follow = tasks[i + 1], hand = tasks[i + 2];
    return follow.type === FOLLOW && follow.a === i && follow.translationOnly && follow.bone === parents[weapon] &&
      hand.type === TWO_BONE_IK && hand.a === i + 1 && hand.weight === 1 && parents[hand.target] === weapon;
  }
  const pool: BonePose[] = [];
  const poses: (BonePose | undefined)[] = [];
  const copy = (i: number, { position, rotation, scale }: BonePose) => {
    const pose = pool[i] ??= createPose(library.bones.length);
    pose.position.set(position);
    pose.rotation.set(rotation);
    pose.scale.set(scale);
    return pose;
  };
  return ({ count, tasks }: PoseTasks, cache?: ReadonlyMap<number, BonePose>) => {
    let used = 0;
    for (let i = 0; i < count; i++) {
      const task = tasks[i];
      const { type, weight } = task;
      if (type === EMPTY_POSE) {
        poses[i] = undefined;
        continue;
      }
      if (type === SAMPLE || type === CURRENT || type === CACHE_READ) {
        const clip = type === SAMPLE && library.clips[task.clip];
        if (clip) {
          const pose = poses[i] = pool[used++] ??= createPose(library.bones.length);
          sampleClip(library, clip, task.phase, pose);
        } else {
          const source = type === CACHE_READ ? cache?.get(task.slot) : type === CURRENT ? current : undefined;
          poses[i] = copy(used++, source ?? library.rest);
        }
        continue;
      }
      // Every pose is taken up by one later task, which can therefore write over it.
      const pose = poses[i] = poses[task.a];
      if (type === CACHE_WRITE) continue;
      if (type === FOLLOW || type === TWO_BONE_IK) {
        if (!pose) continue;
        goal.read(pose, parents, task.target);
        if (type === TWO_BONE_IK) reach(pose, library, task.bone, weight);
        else put(pose, parents, task.bone, goal, !task.translationOnly);
        continue;
      }
      const other = poses[task.b];
      if (!pose || !other) {
        poses[i] = pose ?? other;
        continue;
      }
      const cover = mask(library, task);
      const held = type === MODEL_SPACE && i + 2 < count && gripping(tasks, i) && uniformMask(task);
      const offset = held ? weaponArc(pose, other, weight * (cover?.[weapon] ?? 1), weapon) : undefined;
      // In a full-body roll, adjacent bones can take opposite paths around a half turn in model space.
      const fullBody = !task.maskCount || (task.maskCount === 1 && task.masks[0].type === MASK_CONSTANT);
      if (type === ADDITIVE) addPose(pose, other, weight, cover);
      else if (type === MODEL_SPACE && !fullBody) blendInModel(pose, other, parents, weight, cover);
      else blend(pose, other, weight, cover);
      if (offset) pose.position.set(offset, weapon * 3);
    }
    return poses[count - 1] ?? copy(0, library.rest);
  };
}
