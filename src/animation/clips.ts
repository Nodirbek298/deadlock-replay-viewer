import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';

// Some air and slide clips end mid-motion. Join the poses without retiming the action's start.
function closeLoop(clip: THREE.AnimationClip) {
  const first = new THREE.Quaternion();
  const last = new THREE.Quaternion();
  let gap = 0;
  for (const track of clip.tracks) {
    const { values } = track;
    if (track.name.endsWith('.quaternion')) {
      first.fromArray(values).normalize();
      last.fromArray(values, values.length - 4).normalize();
      gap = Math.max(gap, first.angleTo(last));
    } else if (track.name.endsWith('.position')) {
      const end = values.length - 3;
      gap = Math.max(gap, Math.hypot(values[0] - values[end], values[1] - values[end + 1], values[2] - values[end + 2]));
    }
  }
  if (gap < 0.01) return clip;
  const result = clip.clone();
  result.duration = Math.fround(clip.duration + THREE.MathUtils.clamp(gap / 4, 1 / 30, 0.2));
  for (const track of result.tracks) {
    if (track.times.length < 2) continue;
    const size = track.getValueSize();
    const { times, values } = track;
    track.times = new Float32Array(times.length + 1);
    track.times.set(times);
    track.times[times.length] = result.duration;
    track.values = new Float32Array(values.length + size);
    track.values.set(values);
    track.values.set(values.subarray(0, size), values.length);
  }
  return result;
}

// Keep the native stride duration. Spread the seam error over the last four frames.
function matchCycle(clip: THREE.AnimationClip) {
  const start = new THREE.Quaternion();
  const end = new THREE.Quaternion();
  const rotation = new THREE.Quaternion();
  const delta = new THREE.Vector3();
  for (const track of clip.tracks) {
    const { times, values } = track;
    if (times.length < 2) continue;
    const last = times[times.length - 1];
    const turn = track.name.endsWith('.quaternion');
    if (turn) {
      start.fromArray(values).normalize();
      end.fromArray(values, values.length - 4).normalize();
      if (start.angleTo(end) < 0.001) continue;
      end.invert().multiply(start);
    } else if (track.name.endsWith('.position')) {
      const i = values.length - 3;
      delta.set(values[0] - values[i], values[1] - values[i + 1], values[2] - values[i + 2]);
      if (delta.lengthSq() < 1e-8) continue;
    } else continue;
    for (let i = times.length - 1; i > 0; i--) {
      const weight = THREE.MathUtils.smoothstep(times[i], Math.max(0, last - 4 / 30), last);
      if (!weight) break;
      if (turn) {
        rotation.fromArray(values, i * 4).multiply(start.identity().slerp(end, weight)).normalize().toArray(values, i * 4);
      } else {
        for (let j = 0; j < 3; j++) values[i * 3 + j] += delta.getComponent(j) * weight;
      }
    }
  }
}

/** Swaps in the clips the game plays now, which also move coats, hair and props. */
export function mergeMoves({ scene, animations }: Pick<GLTF, 'scene' | 'animations'>, moves: THREE.AnimationClip[]) {
  for (const clip of moves) {
    clip.userData.native = true;
    if (clip.name === 'land') clip.blendMode = THREE.AdditiveAnimationBlendMode;
    if (clip.name === 'idle') {
      // Only the idle has fingers, so its grip has to be the pose every other clip falls back to.
      const [grip, body] = [true, false].map((fingers) => clip.tracks.filter((track) => track.name.startsWith('finger_') === fingers));
      for (const track of grip) {
        const [joint, property] = track.name.split('.');
        if (property === 'quaternion') scene.getObjectByName(joint)?.quaternion.fromArray(track.values);
      }
      clip.tracks = body;
    }
    const old = animations.findIndex(({ name }) => name === clip.name);
    if (old < 0) animations.push(clip);
    else animations[old] = clip;
  }
  const jump = moves.find((clip) => clip.name === 'jump');
  if (jump && !moves.some((clip) => clip.name === 'jump_air')) {
    // Most heroes repeat the ground jump in the air. It can start before the first one has faded.
    const again = jump.clone();
    again.name = 'jump_air';
    animations.push(again);
  }
}

export function prepareClip(clip: THREE.AnimationClip) {
  if (clip.name === 'air' || clip.name === 'slide') clip = closeLoop(clip);
  if (clip.name === 'shoot') {
    const positions = clip.tracks.filter((track) => track.name.endsWith('.position'));
    // Delta clips start with zero translations. Blending them as poses collapses the joints.
    if (positions.filter(({ values }) => Math.hypot(values[0], values[1], values[2]) < 0.004).length > positions.length / 2) {
      const delta = clip.clone();
      delta.blendMode = THREE.AdditiveAnimationBlendMode;
      delta.tracks = delta.tracks.filter((track) => track.name.endsWith('.quaternion') && !track.name.includes('IKTARGET'));
      return delta;
    }
  }
  const pelvis = clip.tracks.find((track) => track.name === 'pelvis.position');
  const origin = pelvis ?? clip.tracks.find((track) => track.name === 'weaponPivot.position');
  if (!origin || clip.name === 'death') return clip;
  const [, y, z] = origin.values;
  // Wide slides can have more lateral travel than height. Check the foot targets in that case.
  const lowSlide = clip.name === 'slide' && z > 0.3 && ['L', 'R'].every((side) => {
    const foot = clip.tracks.find((track) => track.name === `leg_${side}_IKTARGET.position`)?.values;
    return foot && foot[2] > 0 && foot[2] < z / 2;
  });
  const sourceAxes = !clip.userData.native && (lowSlide || z > Math.max(0.13, 1.5 * Math.abs(y))) && !clip.tracks.some((track) => track.name === 'root_motion.quaternion');
  const moving = pelvis && (/^(run|sprint|crouch)(_|$)/.test(clip.name));
  const cyclic = moving || clip.name === 'idle' || clip.name === 'zipline';
  if (!sourceAxes && !cyclic) return clip;
  const result = clip.clone();
  if (sourceAxes) {
    // Some clips keep the Source basis on the pelvis even though the bind pose is Y-up.
    const basis = new THREE.Quaternion(-0.5, -0.5, -0.5, 0.5);
    const q = new THREE.Quaternion();
    for (const track of result.tracks) {
      const [bone, property] = track.name.split('.');
      if (bone !== 'pelvis' && bone !== 'weaponPivot') continue;
      const data = track.values;
      if (property === 'quaternion') {
        for (let i = 0; i < data.length; i += 4) q.fromArray(data, i).premultiply(basis).toArray(data, i);
      } else if (property === 'position') {
        for (let i = 0; i < data.length; i += 3) data.set([data[i + 1], data[i + 2], data[i]], i);
      }
    }
  }
  if (moving && pelvis.times.length > 1 && clip.duration > 0) {
    const position = result.tracks.find((track) => track.name === 'pelvis.position')!;
    const values = position.values;
    // The replay already moves the pawn. Preserve the hip sway within each stride.
    const last = values.length - 3;
    for (const axis of [0, 2]) {
      const distance = values[last + axis] - values[axis];
      for (let i = 0; i < position.times.length; i++) values[i * 3 + axis] -= distance * position.times[i] / clip.duration;
    }
  }
  if (cyclic) matchCycle(result);
  return result;
}

export function prepareSlide(model: THREE.Object3D, slide: THREE.AnimationClip) {
  const mixer = new THREE.AnimationMixer(model);
  mixer.clipAction(slide).play();
  mixer.update(0);
  model.updateMatrixWorld(true);
  const point = new THREE.Vector3();
  const local = model.matrixWorld.clone().invert();
  const hanging = new Map<THREE.Object3D, THREE.Vector3>();
  const roots = /^(tail_0|coattail_0_[LR]|coatrope_0_[LR]|suitcase|reliquary_base|club_0|purse_case_0)$/;
  model.traverse((bone) => {
    if (bone instanceof THREE.Bone && roots.test(bone.name)) hanging.set(bone, new THREE.Vector3());
  });
  let lowest = 0;
  model.traverse((mesh) => {
    if (!(mesh instanceof THREE.SkinnedMesh) || mesh.parent instanceof THREE.SkinnedMesh) return;
    const legs = mesh.skeleton.bones.map((joint) => /^(leg_|ball_|toe|ankle)/.test(joint.name));
    const tips = mesh.skeleton.bones.map((joint) => {
      for (let parent: THREE.Object3D | null = joint; parent; parent = parent.parent) {
        if (hanging.has(parent)) return hanging.get(parent);
      }
    });
    const { skinIndex } = mesh.geometry.attributes;
    for (let i = 0; i < skinIndex.count; i++) {
      const index = skinIndex.getX(i);
      const tip = tips[index];
      if (!legs[index] && !tip) continue;
      mesh.getVertexPosition(i, point);
      if (tip && point.y < tip.y) tip.copy(point);
      if (legs[index]) lowest = Math.min(lowest, point.y);
    }
  });
  const lift = THREE.MathUtils.clamp(-lowest - 0.01, 0, 0.12);
  let tracks = slide.tracks;
  // Rotate dangling pieces from their attachment instead of raising the whole rider.
  for (const [joint, tip] of hanging) {
    if (tip.y + lift >= 0 || !joint.parent) continue;
    const pivot = joint.getWorldPosition(point).applyMatrix4(local);
    tip.sub(pivot);
    const length = tip.length();
    if (!length) continue;
    const y = THREE.MathUtils.clamp(0.05 - lift - pivot.y, -length, length);
    const target = tip.clone().setY(0).setLength(Math.sqrt(length * length - y * y)).setY(y);
    const parent = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().multiplyMatrices(local, joint.parent.matrixWorld)).invert();
    const rotation = new THREE.Quaternion().setFromUnitVectors(tip.normalize().applyQuaternion(parent), target.normalize().applyQuaternion(parent));
    rotation.multiply(joint.quaternion);
    const name = joint.name + '.quaternion';
    tracks = tracks.filter((track) => track.name !== name).concat(new THREE.QuaternionKeyframeTrack(name, [0], rotation.toArray()));
  }
  mixer.stopAllAction();
  return { clip: new THREE.AnimationClip(slide.name, slide.duration, tracks), lift };
}

// The bundled reference rig has an in-place fall and additive recoil.
export const REFERENCE_RIG = 12;

export function needsFall(clips: THREE.AnimationClip[]) {
  const death = clips.find((clip) => clip.name === 'death');
  if (!death) return true;
  // Some launch clips end mid-tumble, before the ragdoll would take over.
  const hips = death.tracks.find((t) => t.name === 'pelvis.position')?.values;
  return !!hips && hips[hips.length - 2] > 0.6 && Math.abs(hips[hips.length - 1]) > 1;
}

export function sharedClips(model: THREE.Object3D, clips: THREE.AnimationClip[], reference: Pick<GLTF, 'scene' | 'animations'>) {
  const pelvis = model.getObjectByName('pelvis');
  const head = model.getObjectByName('head');
  const sourcePelvis = reference.scene.getObjectByName('pelvis');
  if (!pelvis || !head || !sourcePelvis || sourcePelvis.position.y <= 0) return clips;
  const height = pelvis.position.y;
  const top = head.getWorldPosition(new THREE.Vector3());
  const hips = pelvis.getWorldPosition(new THREE.Vector3());
  // Keep the original fallback on short, quadruped and multi-character rigs.
  if (height < 1 || height > 1.9 || top.distanceTo(hips) > 1.05 || Math.abs(top.z - hips.z) > 0.42) return clips;

  const result = clips.slice();
  for (const name of ['death', 'shoot']) {
    const native = clips.some((clip) => clip.name === name);
    if (native && (name !== 'death' || !needsFall(clips))) continue;
    const source = reference.animations.find((clip) => clip.name === name);
    if (!source) continue;
    const clip = prepareClip(source);
    if (name === 'shoot' && clip.blendMode !== THREE.AdditiveAnimationBlendMode) continue;
    const tracks: THREE.KeyframeTrack[] = [];
    for (const track of clip.tracks) {
      const [bone, property] = track.name.split('.');
      if (bone === 'pelvis' && property === 'position') {
        const scaled = track.clone();
        const scale = height / sourcePelvis.position.y;
        for (let i = 0; i < scaled.values.length; i++) scaled.values[i] *= scale;
        tracks.push(scaled);
      } else if (property === 'quaternion' && !/IKTARGET|weapon|TWIST/.test(bone) && model.getObjectByName(bone)) {
        tracks.push(track);
      }
    }
    if (!tracks.length) continue;
    if (name === 'death') {
      // Missing attachment tracks return to export-space offsets when locomotion fades out.
      const idle = clips.find((clip) => clip.name === 'idle');
      for (const track of idle?.tracks ?? []) {
        const [joint, property] = track.name.split('.');
        if (!joint.startsWith('weapon')) continue;
        const mount = model.getObjectByName(joint);
        if (!mount) continue;
        const onHand = /^hand_[LR]$/.test(mount.parent?.name ?? '');
        const grip = joint === 'weaponHand_R' && mount.parent?.name === 'weapon' && property === 'position'
          && mount.position.length() > new THREE.Vector3().fromArray(track.values).length();
        if (!onHand && !grip) continue;
        const fixed = track.clone();
        fixed.times = Float32Array.of(0);
        fixed.values = track.values.slice(0, track.getValueSize());
        tracks.push(fixed);
      }
    }
    result.push(new THREE.AnimationClip(native ? 'settle' : name, clip.duration, tracks, clip.blendMode));
  }
  return result;
}

export function add(action: THREE.AnimationAction | undefined, weight: number, seconds: number, loop = true) {
  if (!action || weight <= 0) return;
  const duration = action.getClip().duration;
  action.enabled = true;
  action.weight += weight;
  action.time = loop && duration ? seconds % duration : Math.min(seconds, duration);
}
