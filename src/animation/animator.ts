import * as THREE from 'three';

import type { HeroPose } from '../replay/timeline.ts';
import type { HeroTrack, Replay } from '../replay/types.ts';
import { actionTasks } from './actions.ts';
import { prepareClip, prepareSlide } from './clips.ts';
import { createPose } from './library.ts';
import type { ClipLibrary } from './library.ts';
import { createLocomotion, grounded } from './locomotion.ts';
import { bindRig, recordedPose } from './recorded.ts';
import { footPlacement, taskRunner } from './tasks.ts';
import type { FootHeight } from './tasks.ts';
import { createZiplineGrip } from './zipline.ts';

/** Keeps a gun that is posed with its grip in the hand, where one clip fades into another that holds it elsewhere. */
function createGrip(model: THREE.Object3D, clips: THREE.AnimationClip[]) {
  const pivot = model.getObjectByName('root_motion')?.children.find((bone) => bone.name === 'weaponPivot');
  const grip = pivot?.getObjectByName('weaponHand_R') ?? pivot?.getObjectByName('weaponHand_L');
  const hand = model.getObjectByName(grip?.name === 'weaponHand_L' ? 'hand_L' : 'hand_R');
  const held = grip?.parent?.name === 'weapon' && clips.some((clip) =>
    clip.name === 'idle' && clip.tracks.some((track) => track.name === 'weapon.position'));
  if (!pivot || !hand || !held) return;
  const rest = pivot.position.clone();
  const wrist = new THREE.Vector3();
  const handle = new THREE.Vector3();
  return {
    restore() {
      pivot.position.copy(rest);
    },
    apply() {
      rest.copy(pivot.position);
      const root = pivot.parent!;
      root.worldToLocal(hand.getWorldPosition(wrist));
      grip!.getWorldPosition(handle);
      pivot.position.add(wrist.sub(root.worldToLocal(handle)));
    },
  };
}

function createBeltChain(model: THREE.Object3D, hero: HeroTrack, sampleSeconds: number) {
  const chain = model.getObjectByName('reliquary_0');
  const pendant = chain?.getObjectByName('reliquary_1');
  const back = model.getObjectByName('spine_3');
  if (!chain || !pendant?.position.lengthSq() || !back) return;
  // Integrate once so direct seeks and playback have the same inertia.
  const angles = new Float32Array(hero.moves.length);
  const length = pendant.position.length() / 0.0254;
  const gravity = 800, rate = Math.sqrt(gravity / length), drag = Math.exp(-rate * sampleSeconds);
  let speed = 0;
  for (let i = 1; i < angles.length; i++) {
    if (!hero.health[i] || !hero.health[i - 1]) {
      speed = 0;
      continue;
    }
    const before = angles[i - 1], j = i * 4;
    const turn = THREE.MathUtils.degToRad(hero.motion[j] - hero.motion[j - 4]);
    const prior = hero.motion[j - 3] * Math.cos(turn) + hero.motion[j - 2] * Math.sin(turn);
    const kick = grounded(hero.moves[i]) && grounded(hero.moves[i - 1]) ? hero.motion[j + 1] - prior : 0;
    speed = (speed + (kick * Math.cos(before) - gravity * Math.sin(before) * sampleSeconds) / length) * drag;
    const next = before + THREE.MathUtils.clamp(speed, -rate, rate) * sampleSeconds;
    angles[i] = THREE.MathUtils.clamp(next, 0, 1);
    if (next <= 0 || next >= 1) speed = 0;
  }

  const saved = chain.quaternion.clone(), rest = pendant.quaternion.clone();
  const up = new THREE.Vector3(), along = new THREE.Vector3(), across = new THREE.Vector3();
  const basis = new THREE.Matrix4(), rotation = new THREE.Quaternion();
  let swung = false;
  return {
    restore() {
      if (!swung) return;
      chain.quaternion.copy(saved);
      pendant.quaternion.copy(rest);
      swung = false;
    },
    apply(sample: number) {
      chain.updateWorldMatrix(true, false);
      up.setFromMatrixColumn(model.matrixWorld, 1).normalize();
      const rise = along.setFromMatrixColumn(chain.matrixWorld, 0).normalize().dot(up);
      const swing = THREE.MathUtils.smoothstep(rise, -0.55, 0.8);
      const i = Math.floor(sample), angle = angles[i] ?? 0;
      const lift = Math.max(0, -rise) * THREE.MathUtils.lerp(angle, angles[i + 1] ?? angle, sample - i);
      if (!swing && !lift) return;
      saved.copy(chain.quaternion);
      rest.copy(pendant.quaternion);
      swung = true;
      // Both belt loops lie on local Z. Swing around them without pulling either off the belt.
      chain.rotateZ(Math.max(1.75 * swing, lift));
      if (!swing) return;
      pendant.getWorldPosition(along).sub(back.getWorldPosition(across)).projectOnPlane(up);
      const clearance = pendant.position.length() * model.matrixWorld.getMaxScaleOnAxis();
      along.multiplyScalar(0.5 / Math.max(clearance, along.length()));
      chain.getWorldQuaternion(rotation).invert();
      along.sub(up).applyQuaternion(rotation).normalize();
      // Use the body's lateral axis for roll. The belt can turn parallel to gravity during a somersault.
      across.setFromMatrixColumn(model.matrixWorld, 0).applyQuaternion(rotation).cross(along).normalize();
      rotation.setFromRotationMatrix(basis.makeBasis(along, across, up.crossVectors(along, across)));
      pendant.quaternion.slerp(rotation, THREE.MathUtils.smoothstep(rise, -0.55, 0));
    },
  };
}

const LIMB = /^(clavicle|arm|hand|leg|ankle|ball)_/;
const facing = (values: Float64Array, a: number, b: number) =>
  Math.sign(values[a] * values[b] + values[a + 1] * values[b + 1] + values[a + 2] * values[b + 2] + values[a + 3] * values[b + 3]) || 1;

/**
 * Blends the rotations of a limb on the side of its rest pose. three goes the short way round, which changes
 * sides, and flips the limb over, when two clips hold it nearly half a turn apart.
 */
function blendLimb(this: { _origIndex: number }, values: Float64Array, to: number, from: number, weight: number) {
  const rest = this._origIndex * 4;
  const old = (1 - weight) * facing(values, to, rest);
  const added = weight * facing(values, from, rest);
  let length = 0;
  for (let i = 0; i < 4; i++) {
    values[to + i] = values[to + i] * old + values[from + i] * added;
    length += values[to + i] ** 2;
  }
  for (let i = 0; i < 4; i++) values[to + i] /= Math.sqrt(length) || 1;
}

/**
 * Poses a hero as the replay recorded it, or else moves it with the clips of `createLocomotion` and `actionTasks`.
 * Samples the same short window on every seek, including when the clock is paused.
 */
export function heroAnimator(
  model: THREE.Object3D, clips: THREE.AnimationClip[], hero: HeroTrack, sampleSeconds: number,
  library?: ClipLibrary | null, topologies?: Replay['topologies'],
) {
  const mixer = new THREE.AnimationMixer(model);
  let lift = 0;
  let soles: Map<string, number[]> | undefined;
  const actions = new Map(clips.map((source) => {
    let clip = prepareClip(source);
    if (clip.name === 'slide') ({ clip, lift, soles } = prepareSlide(model, clip));
    return [clip.name, mixer.clipAction(clip)];
  }));
  const zipline = actions.get('zipline');
  const ride = zipline && createZiplineGrip(model, hero, zipline);
  const move = createLocomotion(hero, sampleSeconds, actions);
  const grip = createGrip(model, clips);
  const chain = createBeltChain(model, hero, sampleSeconds);
  for (const action of actions.values()) action.play();
  const { _bindings: mixers } = mixer as unknown as { _bindings: { binding: { parsedPath: { nodeName: string; propertyName: string } }; _mixBufferRegion: typeof blendLimb }[] };
  for (const blended of mixers) {
    if (blended.binding.parsedPath.propertyName === 'quaternion' && LIMB.test(blended.binding.parsedPath.nodeName)) blended._mixBufferRegion = blendLimb;
  }

  const rig = library && bindRig(model, library);
  const moved = library && createPose(library.bones.length);
  const act = library && actionTasks(library, hero, sampleSeconds);
  const run = library && taskRunner(library, moved!);
  const recorded = library && recordedPose(library, hero, topologies);
  const plant = recorded && soles && footPlacement(library!, soles);
  if (rig) rig.read(moved!);
  let mixed = false;
  const clear = () => {
    for (const action of actions.values()) {
      action.enabled = false;
      action.weight = 0;
    }
  };

  return (pose: HeroPose, size = 1, ground?: FootHeight) => {
    model.position.set(0, 0, 0);
    const native = recorded?.(pose.sample);
    ride?.restore();
    chain?.restore();
    // The mixer leaves out the bones it did not change since its last update.
    if (rig && (!native || mixed)) rig.write(moved!);
    grip?.restore();
    clear();
    const motion = move(pose);
    const { sliding, riding, staged } = motion;
    // Neither aiming nor casting shows through a clip that poses the whole body.
    motion.riding = Math.min(1, riding + staged);
    if (!native) {
      mixer.update(0);
      mixed = true;
      grip?.apply();
      model.position.y = lift * sliding;
      if (rig) {
        rig.read(moved!);
        rig.write(run!(act!(pose, motion)));
      }
    } else {
      if (mixed) {
        // Some bones are only in the clips of the mixer.
        clear();
        mixer.update(0);
        rig!.read(moved!);
        mixed = false;
      }
      if (grounded(hero.moves[Math.floor(pose.sample)])) plant?.(native, ground);
      rig!.write(native);
    }
    if (riding) ride?.apply(riding, size, native ? 0 : riding);
    chain?.apply(pose.sample);
    return { slide: sliding, riding, floor: motion.floor };
  };
}
