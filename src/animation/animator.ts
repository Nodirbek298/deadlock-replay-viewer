import * as THREE from 'three';

import type { HeroPose } from '../replay/timeline.ts';
import type { HeroTrack } from '../replay/types.ts';
import { add, prepareClip, prepareSlide } from './clips.ts';
import { castMotion, createGestures, signatureMotion } from './combat.ts';
import { createZiplineGrip } from './zipline.ts';
import { createLocomotion } from './locomotion.ts';

// Upper-body clips weigh this much against the run or idle under them, which still moves the hips.
export const OVERLAY_WEIGHT = 4;
// How long the shoot clip holds after the last shot, in seconds.
const SHOOT_HOLD = 0.3;

function throwWeight({ age, lead, duration }: NonNullable<HeroPose['throw']>) {
  if (age >= duration) return 0;
  if (age < 0) return THREE.MathUtils.smoothstep(age, -lead, 0);
  return 1 - THREE.MathUtils.smoothstep(age, Math.min(0.03, duration * 0.3), duration);
}

/** Sample the same short window on every seek, including when the clock is paused. */
export function heroAnimator(model: THREE.Object3D, clips: THREE.AnimationClip[], hero: HeroTrack, sampleSeconds: number) {
  const mixer = new THREE.AnimationMixer(model);
  let lift = 0;
  const actions = new Map(clips.map((source) => {
    let clip = prepareClip(source);
    if (clip.name === 'slide') ({ clip, lift } = prepareSlide(model, clip));
    return [clip.name, mixer.clipAction(clip)];
  }));
  const slide = actions.get('slide');
  const support: THREE.SkinnedMesh[] = [];
  if (hero.heroId === 19) model.traverse((mesh) => {
    if (mesh instanceof THREE.SkinnedMesh && !(mesh.parent instanceof THREE.SkinnedMesh)) support.push(mesh);
  });
  const zipline = actions.get('zipline');
  const ride = zipline && createZiplineGrip(model, hero, zipline);
  const gestures = createGestures(model);
  const move = createLocomotion(hero, sampleSeconds, actions);
  const spine = model.getObjectByName('spine_1') ?? model.getObjectByName('spine_0');
  const leftShoulder = model.getObjectByName('arm_upper_L');
  const rightShoulder = model.getObjectByName('arm_upper_R');
  const pivot = model.getObjectByName('root_motion')?.children.find((bone) => bone.name === 'weaponPivot');
  const pivotBase = pivot?.quaternion.clone();
  const pivotPosition = pivot?.position.clone();
  const grip = pivot?.getObjectByName('weaponHand_R') ?? pivot?.getObjectByName('weaponHand_L');
  const hand = model.getObjectByName(grip?.name === 'weaponHand_L' ? 'hand_L' : 'hand_R');
  const held = grip?.parent?.name === 'weapon' && clips.some((clip) =>
    clip.name === 'idle' && clip.tracks.some((track) => track.name === 'weapon.position'));
  const weapon = pivot?.getObjectByName('weapon');
  const idle = actions.get('idle');
  let restGrip: THREE.Vector3 | undefined;
  if (hand && weapon && !held && idle && actions.has('death')) {
    // Rigs without a grip marker still have a known contact point in their idle pose.
    idle.play();
    mixer.update(0);
    restGrip = weapon.worldToLocal(hand.getWorldPosition(new THREE.Vector3()));
    idle.stop();
  }
  for (const action of actions.values()) action.play();
  const wrist = new THREE.Vector3();
  const handle = new THREE.Vector3();
  const center = new THREE.Vector3();
  const base = new THREE.Quaternion();
  const aim = new THREE.Quaternion();
  const parent = new THREE.Quaternion();
  const angles = new THREE.Euler();
  if (spine) base.copy(spine.quaternion);
  const death = actions.get('settle') ?? actions.get('death');
  const shoot = actions.get('shoot');
  return (pose: HeroPose, size = 1) => {
    const { sample, seconds, pitch, turn, sinceShot, sinceCast, ability, sinceDeath } = pose;
    model.position.set(0, 0, 0);
    ride?.restore();
    gestures.restore();
    if (spine) spine.quaternion.copy(base);
    if (pivot) {
      pivot.quaternion.copy(pivotBase!);
      pivot.position.copy(pivotPosition!);
    }
    for (const action of actions.values()) {
      action.enabled = false;
      action.weight = 0;
    }
    const dead = Number.isFinite(sinceDeath);
    const fall = dead ? THREE.MathUtils.smoothstep(sinceDeath, 0, death ? 0.12 : 0.55) : 0;
    const motion = move(pose, fall);
    const { rollPhase, tuck, lean, twist, guard, windup, channel, reload, punch, riding } = motion;
    if (dead) add(death ?? actions.get('idle'), fall, death ? sinceDeath : seconds, !death);
    const specific = actions.get(ability);
    const signature = !specific && signatureMotion(ability);
    const generic = actions.get('cast');
    const cast = specific ?? (signature ? undefined : generic);
    const duration = cast?.getClip().duration || 0.55;
    const casting = dead || !ability ? 0 : (1 - tuck) * THREE.MathUtils.smoothstep(sinceCast, 0, 0.08)
      * (1 - THREE.MathUtils.smoothstep(sinceCast, duration * 0.65, duration));
    const inCast = casting || sinceCast < (pose.channelSeconds ?? 0) + 0.55;
    const kind = !specific && ability && inCast ? castMotion(ability) : 'generic';
    const released = kind === 'throw' && pose.throw && pose.throw.age >= 0;
    const hold = kind === 'weapon' ? guard : Math.max(windup, channel, guard);
    const reloading = reload * (1 - hold) * (1 - casting) * (1 - punch);
    const shot = dead ? 0 : (1 - reloading) * (1 - punch) * (1 - guard) * (1 - THREE.MathUtils.smoothstep(sinceShot, 0.045, SHOOT_HOLD));
    add(shoot, shoot?.blendMode === THREE.AdditiveAnimationBlendMode ? shot : shot * OVERLAY_WEIGHT, sinceShot, false);
    if (!dead) {
      if (specific) add(specific, casting * OVERLAY_WEIGHT, sinceCast, false);
      const length = generic?.getClip().duration ?? 0;
      const release = specific || released || kind === 'rush' || kind === 'weapon' ? 0 : casting;
      const phase = THREE.MathUtils.lerp(release ? Math.min(sinceCast, length) : 0, length * (0.24 + 0.28 * channel), hold);
      if (!signature || !inCast) add(generic, Math.max(hold, release) * OVERLAY_WEIGHT, phase, false);
    }
    mixer.update(0);
    const castLean = dead ? 0 : gestures.apply(released ? 'generic' : kind, pose, motion, reloading);

    const collapse = death ? 0 : fall;
    model.rotation.set(-collapse * Math.PI / 2, 0, 0);
    model.position.y = collapse * 0.29 + lift * (slide?.weight ?? 0);
    if (spine) {
      base.copy(spine.quaternion);
      const recoil = (shoot ? 5 : 11) * shot * Math.exp(-sinceShot * 16);
      const age = pose.sinceMeleeHit ?? Infinity;
      const direction = pose.hitDirection ?? 0;
      const flinch = dead ? 0 : THREE.MathUtils.smoothstep(age, 0, 0.045) * (1 - THREE.MathUtils.smoothstep(age, 0.045, 0.28));
      const bend = lean + castLean - recoil + 12 * reloading - 13 * Math.cos(direction) * flinch;
      angles.set(THREE.MathUtils.degToRad(THREE.MathUtils.clamp(pitch, -55, 55) * 0.75 * (1 - riding) + bend),
        THREE.MathUtils.degToRad(THREE.MathUtils.clamp(turn * (1 - riding) + twist + 15 * reloading, -55, 55)), 0.2 * Math.sin(direction) * flinch - 0.17 * reloading, 'YXZ');
      if (tuck) angles.set(THREE.MathUtils.lerp(angles.x, 1.42, tuck), angles.y * (1 - tuck), -0.24 * tuck);
      if (dead) angles.set(angles.x * (1 - fall) + 0.35 * Math.sin(collapse * Math.PI), angles.y * (1 - fall), 0.15 * collapse);
      parent.identity();
      center.copy(spine.position);
      for (let node = spine.parent; node && node !== model; node = node.parent) {
        parent.premultiply(node.quaternion);
        center.applyQuaternion(node.quaternion).add(node.position);
      }
      const flight = pose.throw;
      const reach = flight && !dead && !punch && !guard && !riding && !tuck ? throwWeight(flight) : 0;
      if (flight && reach && leftShoulder && rightShoulder) {
        // Turn a trailing throwing shoulder out of the chest before extending the arm.
        model.worldToLocal(leftShoulder.getWorldPosition(wrist));
        model.worldToLocal(rightShoulder.getWorldPosition(handle));
        const across = wrist.sub(handle).applyEuler(angles);
        const behind = across.x * flight.x + across.z * flight.z;
        const side = across.x * flight.z - across.z * flight.x;
        if (behind > 0) angles.y += reach * Math.min(Math.PI / 3, Math.atan2(behind, side));
      }
      aim.setFromEuler(angles);
      if (pivot) {
        pivotBase!.copy(pivot.quaternion);
        pivotPosition!.copy(pivot.position);
        pivot.position.sub(center).applyQuaternion(aim).add(center);
        pivot.quaternion.premultiply(aim);
      }
      aim.multiply(parent).premultiply(parent.invert());
      spine.quaternion.premultiply(aim);
      if (flight && reach) gestures.release(flight, reach);
      // The grip lives outside the arm hierarchy, so independent clip blends can separate them.
      if (pivot && hand && (held || (fall && restGrip))) {
        const root = pivot.parent!;
        root.worldToLocal(hand.getWorldPosition(wrist));
        if (held) grip!.getWorldPosition(handle);
        else weapon!.localToWorld(handle.copy(restGrip!));
        pivot.position.addScaledVector(wrist.sub(root.worldToLocal(handle)), held ? 1 : fall);
      }
    }
    gestures.attach(pose);
    if (tuck) gestures.tuck(tuck);
    else if (motion.jump) gestures.launch(motion.jump);
    if (motion.rollSupport && support.length) {
      const standing = model.position.y;
      if (rollPhase) {
        const angle = 2 * Math.PI * (rollPhase + 0.1 * Math.sin(Math.PI * rollPhase));
        // Keep the bank on the leading shoulder as the body turns upside down.
        model.rotation.set(angle, 0, 0.42 * tuck, 'ZXY');
        model.position.set(0, -0.52, -0.12).applyQuaternion(model.quaternion);
        model.position.z += 0.12;
      }
      // During a roll the lowest point moves from boots to shoulder to elbow.
      model.updateMatrixWorld(true);
      let floor = Infinity;
      for (const mesh of support) {
        if (!mesh.visible) continue;
        for (let i = 0; i < mesh.geometry.attributes.position.count; i += 8) {
          mesh.getVertexPosition(i, center).applyQuaternion(model.quaternion);
          floor = Math.min(floor, center.y);
        }
      }
      if (Number.isFinite(floor)) {
        const contact = 0.01 - floor;
        const blend = THREE.MathUtils.smoothstep(Math.min(rollPhase, 1 - rollPhase), 0, 0.1);
        const height = Math.max(contact, THREE.MathUtils.lerp(standing, contact, blend));
        model.position.y = THREE.MathUtils.lerp(standing, height, motion.rollSupport) + 0.14 * Math.max(0, Math.sin(2 * Math.PI * rollPhase));
      }
    }
    if (riding) ride?.apply(riding, size);
    return { slide: slide?.weight ?? 0, riding };
  };
}
