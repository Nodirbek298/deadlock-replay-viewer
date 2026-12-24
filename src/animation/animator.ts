import * as THREE from 'three';

import type { HeroPose } from '../replay/timeline.ts';
import type { HeroTrack } from '../replay/types.ts';
import { add, prepareClip, prepareSlide } from './clips.ts';
import { castMotion, createGestures, signatureMotion } from './combat.ts';
import { createZiplineGrip } from './zipline.ts';
import { AGAIN, createLocomotion } from './locomotion.ts';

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
  for (const [name, action] of [...actions]) {
    // A second dash can start before the first one has faded.
    if (name.startsWith('dash')) actions.set(name + AGAIN, mixer.clipAction(action.getClip().clone()));
  }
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
    const { body, sliding, lean, twist, guard, windup, channel, reload, punch, riding } = motion;
    if (dead) add(death ?? actions.get('idle'), fall, death ? sinceDeath : seconds, !death);
    const specific = actions.get(ability);
    const signature = !specific && signatureMotion(ability);
    const generic = actions.get('cast');
    const cast = specific ?? (signature ? undefined : generic);
    const duration = cast?.getClip().duration || 0.55;
    const casting = dead || !ability ? 0 : THREE.MathUtils.smoothstep(sinceCast, 0, 0.08)
      * (1 - THREE.MathUtils.smoothstep(sinceCast, duration * 0.65, duration));
    const inCast = casting || sinceCast < (pose.channelSeconds ?? 0) + 0.55;
    const kind = !specific && ability && inCast ? castMotion(ability) : 'generic';
    const released = kind === 'throw' && pose.throw && pose.throw.age >= 0;
    const hold = kind === 'weapon' ? guard : Math.max(windup, channel, guard);
    const reloading = reload * (1 - hold) * (1 - casting) * (1 - punch);
    // Like the hands, the torso is back from the gun when the reload ends.
    const tuck = pose.reloadPhase === undefined ? 0 : reloading * THREE.MathUtils.smoothstep(1 - pose.reloadPhase, 0, 0.2);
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
    model.position.y = collapse * 0.29 + lift * sliding;
    if (spine) {
      base.copy(spine.quaternion);
      const recoil = (shoot ? 5 : 11) * shot * Math.exp(-sinceShot * 16);
      const age = pose.sinceMeleeHit ?? Infinity;
      const direction = pose.hitDirection ?? 0;
      const flinch = dead ? 0 : THREE.MathUtils.smoothstep(age, 0, 0.045) * (1 - THREE.MathUtils.smoothstep(age, 0.045, 0.28));
      // Ease back to the front behind the body, where the shorter way round changes sides.
      const look = Math.sign(turn) * Math.min(Math.abs(turn), 55, 180 - Math.abs(turn));
      const bend = lean + castLean - recoil + 12 * tuck - 13 * Math.cos(direction) * flinch;
      angles.set(THREE.MathUtils.degToRad(THREE.MathUtils.clamp(pitch, -55, 55) * 0.75 * (1 - riding) * (1 - body) + bend),
        THREE.MathUtils.degToRad(THREE.MathUtils.clamp(look * (1 - riding) * (1 - body) + twist + 15 * tuck, -55, 55)), 0.2 * Math.sin(direction) * flinch - 0.17 * tuck, 'YXZ');
      if (dead) angles.set(angles.x * (1 - fall) + 0.35 * Math.sin(collapse * Math.PI), angles.y * (1 - fall), 0.15 * collapse);
      parent.identity();
      center.copy(spine.position);
      for (let node = spine.parent; node && node !== model; node = node.parent) {
        parent.premultiply(node.quaternion);
        center.applyQuaternion(node.quaternion).add(node.position);
      }
      const flight = pose.throw;
      const reach = flight && !dead && !punch && !guard && !riding ? throwWeight(flight) : 0;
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
    if (riding) ride?.apply(riding, size);
    return { slide: sliding, riding };
  };
}
