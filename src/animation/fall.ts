import * as THREE from 'three';

import { createRagdoll } from './ragdoll.ts';
import type { Ground, RagdollData } from './ragdoll.ts';

const scratch = new THREE.Matrix4();
const inverse = new THREE.Matrix4();
const turned = new THREE.Quaternion();
const point = new THREE.Vector3();
const turn = new THREE.Quaternion();
const size = new THREE.Vector3();

/** Drops a model, and moves its bones along with the bodies it falls as. The model lies in a `group` that goes with it. */
export function createFall(model: THREE.Object3D, data: RagdollData) {
  const bones = data.parts.map(({ bone }) => model.getObjectByName(bone));
  if (bones.includes(undefined)) return;
  const ragdoll = createRagdoll(data);
  const now = new Float32Array(bones.length * 16);
  const before = new Float32Array(bones.length * 16);
  const at = new Float32Array(bones.length * 7 + 1);
  const depth = (node: THREE.Object3D) => {
    let steps = 0;
    for (let up = node.parent; up && up !== model; up = up.parent) steps++;
    return steps;
  };
  const link = (bone: THREE.Object3D) => ({
    bone, held: -1, offset: new THREE.Matrix4(), place: new THREE.Matrix4(), position: new THREE.Vector3(), quaternion: new THREE.Quaternion(),
  });
  const parts = bones.map((bone, index) => ({ ...link(bone!), index }));
  for (const part of parts) {
    for (let up = part.bone.parent; up && up !== model && part.held < 0; up = up.parent) part.held = bones.indexOf(up);
  }
  const order = [...parts].sort((a, b) => depth(a.bone) - depth(b.bone));
  const hips = Math.max(0, bones.findIndex((bone) => /(^|_)pelvis$/.test(bone!.name)));

  // Bones outside of all bodies: guns stay in the hand that holds them, and the rest at the hips.
  const loose: ReturnType<typeof link>[] = [];
  const gather = (node: THREE.Object3D) => {
    for (const bone of node.children) {
      if (bones.includes(bone)) continue;
      if (!(bone as THREE.Bone).isBone || bones.some((other) => bone.getObjectById(other!.id))) {
        gather(bone);
        continue;
      }
      const hand = /^weapon/.test(bone.name) && (!bone.getObjectByName('weaponHand_R') && bone.getObjectByName('weaponHand_L') ? 'hand_L' : 'hand_R');
      loose.push({ ...link(bone), held: Math.max(hips, bones.findIndex((other) => other!.name === hand)) });
    }
  };
  gather(model);
  const all = [...parts, ...loose];

  const hold = (matrices: Float32Array) => bones.forEach((bone, i) => {
    bone!.updateWorldMatrix(true, false);
    bone!.matrixWorld.toArray(matrices, i * 16);
  });
  /** Sets `out` to the place of a node in the model. */
  const within = (node: THREE.Object3D, out: THREE.Matrix4) => {
    out.identity();
    for (let up: THREE.Object3D | null = node; up && up !== model; up = up.parent) {
      up.updateMatrix();
      out.premultiply(up.matrix);
    }
    return out;
  };
  const start = new THREE.Vector3();
  let down = false;

  return {
    /** Takes note of how the model stands a tenth of a second before it falls. */
    hold: () => hold(before),
    /** Starts from how it stands now: with the speed since `hold`, unless it is `still` or gets a `push`. */
    drop(still: boolean, push: THREE.Vector3, ground: Ground | null, height: number) {
      hold(now);
      if (still) before.set(now);
      for (const each of all) {
        each.position.copy(each.bone.position);
        each.quaternion.copy(each.bone.quaternion);
        within(each.bone, each.place);
      }
      for (const { bone, held, offset } of parts) {
        within(bone.parent!, offset);
        if (held >= 0) offset.premultiply(scratch.copy(parts[held].place).invert());
      }
      for (const { held, place, offset } of loose) offset.copy(parts[held].place).invert().multiply(place);
      ragdoll.start(now, before, push, ground, height);
      ragdoll.at(0, at);
      start.set(at[hips * 7], at[bones.length * 7], at[hips * 7 + 2]).negate();
      down = true;
    },
    /** Puts the bones back as the model last stood. */
    rise() {
      if (!down) return;
      down = false;
      for (const { bone, position, quaternion } of all) {
        bone.position.copy(position);
        bone.quaternion.copy(quaternion);
      }
    },
    /** Moves the group to the body and the bones to where they are that long into the fall. `origin` is where the model stood. */
    lie(seconds: number, group: THREE.Object3D, origin: THREE.Vector3) {
      ragdoll.at(seconds, at);
      // The feet are not quite below the hips when a fall begins.
      point.copy(origin);
      group.parent!.localToWorld(point).add(start).multiplyScalar(1 - THREE.MathUtils.smoothstep(seconds, 0, 0.5));
      point.x += at[hips * 7];
      point.y += at[bones.length * 7];
      point.z += at[hips * 7 + 2];
      group.position.copy(group.parent!.worldToLocal(point));
      model.updateWorldMatrix(true, false);
      inverse.copy(model.matrixWorld).invert().decompose(point, turned, size);
      for (const { bone, index, held, offset, place } of order) {
        const base = held < 0 ? offset : scratch.multiplyMatrices(parts[held].place, offset);
        place.copy(base);
        bone.position.fromArray(at, index * 7).applyMatrix4(inverse).applyMatrix4(scratch.copy(base).invert());
        scratch.decompose(point, turn, size);
        bone.quaternion.fromArray(at, index * 7 + 3).premultiply(turned).premultiply(turn);
        bone.updateMatrix();
        place.multiply(bone.matrix);
      }
      for (const { bone, held, offset, place } of loose) {
        place.multiplyMatrices(parts[held].place, offset);
        // Their parents hold still in the model.
        within(bone.parent!, scratch).invert().multiply(place).decompose(bone.position, bone.quaternion, size);
      }
    },
  };
}
