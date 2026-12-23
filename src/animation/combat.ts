import * as THREE from 'three';

import { createWeaponMotion, createWeaponSwap } from './weapon.ts';
import type { HeroPose } from '../replay/timeline.ts';

const smooth = THREE.MathUtils.smoothstep;

export function signatureMotion(ability: string) {
  if (ability === 'ability_priest_weaponswap') return 'swap';
  if (ability === 'ability_werewolf_transformation') return 'transform';
  if (ability === 'ability_werewolf_frenzy') return 'frenzy';
  if (ability === 'ability_familiar_ability01') return 'naptime';
  if (ability === 'ability_doorman_hotel') return 'hotel';
  if (ability === 'citadel_ability_tengu_airlift') return 'airlift';
  if (ability === 'citadel_ability_rocket_barrage') return 'barrage';
}

export function castMotion(ability: string) {
  const signature = signatureMotion(ability);
  if (signature) return signature;
  if (/kinetic_carbine|unloadgun/.test(ability)) return 'weapon';
  if (/uppercut|cripplingslash|killing_blow|goatflip|kickflip|ratnibble|punkgoat_ult/.test(ability)) return 'strike';
  if (/dash|bull_charge|maulingleap|bull_leap|tornado|sand_phantom|werewolf_leap|familiar_attach/.test(ability)) return 'rush';
  if (/mirage_teleport|storm_cloud|bamboogrove|fissure_wall|time_wall|aoemagic|riot_protocol|standard_bearer|chessmaster_queen|luminousstrike|familiar_helpinghands|synth_affliction/.test(ability)) return 'raise';
  if (/barrier|guard|armor|high_alert|power_surge|defer_damage|knightbuff|stone_form|bull_heal/.test(ability)) return 'guard';
  if (/bomb|grenade|flashbang|dagger|throwbishop|beartrap|shieldedsentry|mobile_resupply|crowd_control|familiar_ability02|tengu_urn|synth_pulse/.test(ability)) return 'throw';
  if (/beam|tether|life_drain|hook|lock_down|health_swap|chrono_swap|static_charge|doorman_doorway/.test(ability)) return 'reach';
  if (/projectile|homingbrush|lightning_ball|blood_shards|forkpiece|fire_beetles|dragonfire|netshot|knockback|radiantblast|plasma_flux|knightcharge|luggage_cart|punkgoat_blasted|synth_barrage/.test(ability)) return 'push';
  return 'generic';
}

// Rotate towards a direction in model space, leaving bone lengths and the wrist pose intact.
export function createArm(model: THREE.Object3D, side: string) {
  const upper = model.getObjectByName(`arm_upper_${side}`);
  const lower = model.getObjectByName(`arm_lower_${side}`);
  const hand = model.getObjectByName(`hand_${side}`);
  if (!upper || !lower || !hand || lower.parent !== upper || hand.parent !== lower) return;
  const shoulder = upper.quaternion.clone();
  const elbow = lower.quaternion.clone();
  const baseHand = hand.quaternion.clone();
  const orientation = new THREE.Quaternion();
  const parent = new THREE.Quaternion();
  const delta = new THREE.Quaternion();
  const from = new THREE.Vector3();
  const to = new THREE.Vector3();
  const identity = new THREE.Quaternion();
  const elbowTarget = new THREE.Vector3();
  const wrist = new THREE.Vector3();
  let applied = false;

  function parentRotation() {
    parent.identity();
    for (let node = upper!.parent; node && node !== model; node = node.parent) parent.premultiply(node.quaternion);
  }

  function point(bone: THREE.Object3D, child: THREE.Object3D, weight: number, x: number, y: number, z: number) {
    from.copy(child.position).normalize().applyQuaternion(bone.quaternion);
    to.set(x, y, z).normalize().applyQuaternion(parent);
    delta.setFromUnitVectors(from, to).slerp(identity, 1 - weight);
    bone.quaternion.premultiply(delta);
  }

  return {
    restore() {
      if (!applied) return;
      applied = false;
      upper.quaternion.copy(shoulder);
      lower.quaternion.copy(elbow);
      hand.quaternion.copy(baseHand);
    },
    limit(target: THREE.Vector3) {
      const length = lower.position.length() + hand.position.length();
      upper.worldToLocal(target);
      const weight = smooth(target.length(), length * 0.8, length * 0.97);
      upper.localToWorld(target.clampLength(0, length * 0.97));
      return weight;
    },
    place(weight: number, target: THREE.Vector3) {
      if (!upper.parent || weight <= 0) return;
      const a = lower.position.length();
      const b = hand.position.length();
      if (!a || !b) return;
      upper.parent.worldToLocal(wrist.copy(target)).sub(upper.position);
      if (wrist.lengthSq() < 1e-8) return;
      const distance = THREE.MathUtils.clamp(wrist.length(), Math.abs(a - b) + 0.001, a + b - 0.001);
      const along = (a * a - b * b + distance * distance) / (2 * distance);
      wrist.normalize();
      // Keep the elbow below and outside the wrist, even at full reach.
      parentRotation();
      elbowTarget.set(side === 'L' ? 0.45 : -0.45, -1, -0.25).applyQuaternion(parent.invert());
      elbowTarget.addScaledVector(wrist, -elbowTarget.dot(wrist)).setLength(Math.sqrt(Math.max(0, a * a - along * along)));
      elbowTarget.addScaledVector(wrist, along);
      wrist.multiplyScalar(distance).sub(elbowTarget);
      if (!applied) {
        shoulder.copy(upper.quaternion);
        elbow.copy(lower.quaternion);
        baseHand.copy(hand.quaternion);
        applied = true;
      }
      if (side === 'R') orientation.multiplyQuaternions(upper.quaternion, lower.quaternion).multiply(hand.quaternion);
      parent.identity();
      point(upper, lower, weight, elbowTarget.x, elbowTarget.y, elbowTarget.z);
      parent.copy(upper.quaternion).invert();
      point(lower, hand, weight, wrist.x, wrist.y, wrist.z);
      if (side === 'R') {
        // Bringing the weapon closer must not rotate its barrel with the elbow.
        hand.quaternion.multiplyQuaternions(upper.quaternion, lower.quaternion).invert().multiply(orientation);
      }
    },
    reach(weight: number, x: number, y: number, z: number, bend: number, draw = 0) {
      if (!applied) {
        shoulder.copy(upper.quaternion);
        elbow.copy(lower.quaternion);
        baseHand.copy(hand.quaternion);
        applied = true;
      }
      parentRotation();
      parent.invert();
      point(upper, lower, weight, x, y - bend, z - draw);
      parent.premultiply(delta.copy(upper.quaternion).invert());
      point(lower, hand, weight, x, y + bend, z + draw);
    },
  };
}

export function createFist(model: THREE.Object3D, side: string, prefix = '') {
  const fingers: { joint: THREE.Object3D; rest: THREE.Quaternion; curled: THREE.Quaternion }[] = [];
  model.getObjectByName(prefix + 'hand_' + side)?.traverse((joint) => {
    const match = /^finger_(index|middle|ring|pinky)_([012])_[LR]$/.exec(joint.name.slice(prefix.length));
    if (!match || joint.position.x * (side === 'L' ? 1 : -1) <= 0) return;
    const bend = [1.4, 1.65, 1.05][Number(match[2])];
    const curled = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), bend);
    fingers.push({ joint, rest: joint.quaternion.clone(), curled });
  });
  let clenched = false;
  return {
    close(weight: number) {
      for (const { joint, rest, curled } of fingers) {
        rest.copy(joint.quaternion);
        joint.quaternion.slerp(curled, weight);
      }
      clenched = true;
    },
    restore() {
      if (!clenched) return;
      for (const { joint, rest } of fingers) joint.quaternion.copy(rest);
      clenched = false;
    },
  };
}

export function createGestures(model: THREE.Object3D) {
  const joints: { bone: THREE.Object3D; rest: THREE.Quaternion; applied: boolean }[] = [];
  function joint(name: string, axis: 'rotateZ' | 'rotateY' = 'rotateZ') {
    const bone = model.getObjectByName(name);
    if (!bone) return;
    const saved = { bone, rest: bone.quaternion.clone(), applied: false };
    joints.push(saved);
    return (angle: number, direction?: THREE.Vector3) => {
      saved.rest.copy(bone.quaternion);
      saved.applied = true;
      if (direction) bone.rotateOnAxis(direction, angle);
      else bone[axis](angle);
    };
  }
  const wings = ['L', 'R'].map((side) => joint('wing_0_' + side));
  const hatch = joint('rocketPackDoor_0');
  const nod = joint('head');
  function leg(side: string) {
    const hip = joint('leg_upper_' + side);
    const bend = joint('leg_lower_' + side);
    const knee = model.getObjectByName('leg_lower_' + side);
    const foot = model.getObjectByName('ankle_' + side);
    const shin = new THREE.Vector3();
    const axis = new THREE.Vector3();
    const inverse = new THREE.Quaternion();
    function launch(weight: number) {
      if (!hip || !bend || !knee || !foot || foot.parent !== knee || knee.parent?.name !== 'leg_upper_' + side) return;
      // Use the current bend plane. Several rigs have a mirrored or turned-out knee.
      shin.copy(foot.position).applyQuaternion(knee.quaternion);
      axis.crossVectors(knee.position, shin);
      if (axis.lengthSq() < 1e-7) return;
      const angle = knee.position.angleTo(shin);
      const delta = ((weight > 0 ? 2.15 : 0.5) - angle) * Math.abs(weight);
      hip(-0.25 * weight - delta * 0.55, axis.normalize());
      bend(delta, axis.applyQuaternion(inverse.copy(knee.quaternion).invert()));
    }
    return { hip, bend, launch };
  }
  const rightLeg = leg('R');
  const leftLeg = leg('L');
  const wristRoll = joint('hand_R', 'rotateY');
  const balloon = model.getObjectByName('balloon_scale');
  const balloonRest = balloon?.quaternion.clone();
  const up = new THREE.Quaternion();
  const right = createArm(model, 'R');
  const left = createArm(model, 'L');
  const weapon = createWeaponMotion(model);
  const swap = createWeaponSwap(model);
  const wolf = model.getObjectByName('werewolfprimary_weapon_only');
  let loading = 0;
  const fist = createFist(model, 'L');
  const door = model.getObjectByName('door_root');
  const hinge = door?.getObjectByName('door_hinge');
  const closed = hinge?.quaternion.clone();
  const prop = door ?? model.getObjectByName('jar_root');
  const palm = prop && model.getObjectByName('attachHand_L');
  const origin = prop?.position.clone();
  const grip = new THREE.Vector3();
  const support = new THREE.Vector3();
  const wrist = new THREE.Vector3();
  const mainHand = model.getObjectByName('hand_R');

  function carrying({ meshMask = 0n, sinceDeath }: HeroPose) {
    return prop && palm && !Number.isFinite(sinceDeath) && !!(meshMask & (door ? 6n : 2n));
  }

  return {
    restore() {
      if (balloon) balloon.quaternion.copy(balloonRest!);
      for (const joint of joints) {
        if (joint.applied) joint.bone.quaternion.copy(joint.rest);
        joint.applied = false;
      }
      swap?.restore();
      weapon?.restore();
      loading = 0;
      right?.restore();
      left?.restore();
      fist.restore();
    },
    launch(weight: number) {
      rightLeg.launch(weight);
      leftLeg.launch(-0.85 * weight);
    },
    tuck(weight: number) {
      rightLeg.hip?.(-0.42 * weight);
      rightLeg.bend?.(-0.43 * weight);
      wristRoll?.(0.8 * weight);
      leftLeg.hip?.(-0.2 * weight);
      leftLeg.bend?.(-0.43 * weight);
      nod?.(0.42 * weight);
    },
    release({ x, y, z }: NonNullable<HeroPose['throw']>, weight: number) {
      right?.reach(weight, x, y, z, 0.18);
    },
    attach(pose: HeroPose) {
      if (pose.alternateForm) swap?.apply();
      if (balloon?.parent && ((pose.meshMask ?? 0n) & 2n)) {
        balloon.parent.getWorldQuaternion(balloon.quaternion).invert().multiply(model.getWorldQuaternion(up));
        balloon.rotateZ(-0.18 + 0.12 * Math.sin(4 * pose.seconds));
      }
      if (loading && weapon?.contact(grip)) left?.place(loading, grip);
      if (!prop?.parent || !palm) return;
      const active = carrying(pose);
      const phase = pose.meshPhase ?? 0;
      const open = smooth(phase, 0, 0.2) * (1 - smooth(phase, 0.78, 1));
      if (hinge) hinge.quaternion.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, active ? -1.4 * open : 0).multiply(closed!);
      if (!active) {
        prop.position.copy(origin!);
        return;
      }
      prop.parent.worldToLocal(palm.getWorldPosition(grip));
      prop.position.copy(grip);
      if (door) {
        prop.position.y -= 0.44;
        prop.position.z += 0.25;
      }
    },
    apply(kind: ReturnType<typeof castMotion>, pose: HeroPose, motion?: { punch: number; extension: number; guard: number; riding?: number }, reload = 0) {
      const { punch = 0, extension = 0, guard = 0, riding = 0 } = motion ?? {};
      const { sinceCast, windupSeconds = 0, channelSeconds = 0 } = pose;
      const occupied = carrying(pose);
      if (punch > 0 && !occupied) {
        const pull = 1 - extension;
        const power = pose.melee?.light ? 0.46 : 0.78;
        left?.reach(punch, 0.12 + 0.35 * pull, 0.11 + 0.14 * pull, 1 - 0.6 * pull, 0.12 + 0.86 * pull, power * pull);
        fist.close(punch);
        return 0;
      }
      if (guard > 0 && !occupied) {
        left?.reach(guard, -0.38, 0.38, 0.55, 1.1);
        right?.reach(guard, 0.38, 0.28, 0.48, 1.1);
        return 0;
      }
      if (occupied) {
        const phase = pose.meshPhase ?? 0;
        const weight = smooth(phase, 0, 0.12) * (1 - smooth(phase, 0.84, 1));
        left?.reach(weight * (1 - riding), door ? 0.24 : -0.45, 0.15, 1, 0.7);
      }
      const held = sinceCast - channelSeconds;
      const prepare = smooth(sinceCast, -Math.min(windupSeconds, 0.4), windupSeconds ? 0 : 0.08);
      const weight = kind === 'generic' ? 0 : prepare * (1 - smooth(held, 0.1, 0.42)) * (1 - riding);
      const stance = wolf ? smooth(pose.formBlend ?? 0, 0, 1) * (1 - riding) : 0;
      if (stance) {
        left?.reach(0.78 * stance, 0.63, -0.37, 0.67, 0.73);
        right?.reach(0.78 * stance, -0.78, -0.42, 0.48, 0.62);
        if (!weight) return 21 * stance;
      }
      if (kind === 'generic' || held >= 0.42) {
        if (weapon && reload && pose.reloadPhase !== undefined) {
          const phase = pose.reloadPhase;
          loading = reload * smooth(phase, 0, 0.22) * smooth(1 - phase, 0, 0.2);
          weapon.apply(pose, reload);
          if (left && right && mainHand && weapon.contact(grip)) {
            const pull = left.limit(support.copy(grip));
            if (pull) right.place(loading * pull, mainHand.getWorldPosition(wrist).add(support.sub(grip)));
          }
        }
        if (reload && !weapon && !occupied && pose.reloadPhase !== undefined) {
          const phase = pose.reloadPhase;
          const insert = smooth(phase, 0.16, 0.56) * (1 - smooth(phase, 0.75, 1));
          const weight = reload * smooth(1 - phase, 0, 0.2);
          left?.reach(weight, -0.55 - insert * 0.3, -0.8 + insert * 0.85, 0.72, 0.65);
        }
        return 0;
      }
      if (!weight) return 0;
      const crouch = 21 * stance * (1 - weight);
      const release = smooth(held, -0.07, 0.12);
      if (kind === 'swap') {
        const draw = smooth(sinceCast, -0.18, 0.22);
        left?.reach(weight, 0.42 - 0.82 * draw, 0.48 - 0.45 * draw, 0.95 * draw, 0.48, 0.4 * (1 - draw));
        return weight * (14 - 11 * draw);
      }
      if (kind === 'transform') {
        const open = smooth(sinceCast, -0.04, 0.21);
        const spread = 1.25 * open - 0.3;
        left?.reach(weight, spread, 0.5 - 0.7 * open, 0.48, 1.1 - 0.56 * open);
        right?.reach(weight, -spread, 0.5 - 0.7 * open, 0.48, 1.1 - 0.56 * open);
        return crouch + weight * (32 - 48 * open);
      }
      if (kind === 'frenzy') {
        const strike = smooth(sinceCast, -0.02, 0.13);
        right?.reach(weight, -0.9 + 1.3 * strike, 0.68 - 0.82 * strike, 0.18 + 0.88 * strike, 0.7 - 0.55 * strike);
        left?.reach(weight, 0.3 + 0.6 * strike, -0.12, 0.83 - 0.98 * strike, 0.6);
        return crouch + weight * (12 + 24 * strike);
      }
      if (kind === 'naptime') {
        const sway = Math.sin(4 * sinceCast);
        nod?.(weight * (0.3 + 0.08 * sway));
        left?.reach(weight, 0.45 + 0.18 * sway, 0.95, 0.55, 0.42);
        right?.reach(weight, 0.18, 0.45, 0.42, 1.1, 0.65);
        return weight * (8 - 4 * sway);
      }
      if (kind === 'hotel') {
        const sweep = smooth(sinceCast, 0.08, 0.68);
        left?.reach(weight, -0.35 + 1.45 * sweep, 0.12, 0.85 - 0.52 * sweep, 0.85 - 0.7 * sweep);
        return weight * (4 + 19 * sweep);
      }
      if (kind === 'airlift') {
        const flap = 0.42 * Math.sin(sinceCast * 11) + 0.08;
        for (const wing of wings) wing?.(weight * flap);
        return weight * (17 - 6 * flap);
      }
      if (kind === 'barrage') {
        const kick = Math.exp(-22 * (pose.sinceRocket ?? Infinity));
        hatch?.(weight * (1.2 + 0.12 * kick));
        return weight * (12 - 6 * kick);
      }
      if (kind === 'weapon') return 5 * weight;
      if (kind === 'rush') return crouch + 24 * weight;
      if (kind === 'throw' || kind === 'strike') {
        const rise = kind === 'throw' ? 1 - release : release;
        right?.reach(weight, -0.25, 1.6 * rise - 0.35, 0.3 + 0.7 * release, 0.85 - 0.65 * release);
        return crouch + (release * 18 - 6) * weight;
      }
      if (kind === 'reach') {
        right?.reach(weight, -0.08, 0, 1, 0.18);
        return 8 * weight;
      }
      for (let sign = -1; sign <= 1; sign += 2) {
        if (occupied && sign === 1) continue;
        const limb = sign === 1 ? left : right;
        if (kind === 'raise') limb?.reach(weight, sign * 0.45, 1, 0.35, 0.5);
        if (kind === 'guard') limb?.reach(weight, -sign * 0.25, 0.12, 0.4, 1.1);
        if (kind === 'push') limb?.reach(weight, sign * 0.18, 0, 1, 0.9 - 0.7 * release);
      }
      return (kind === 'raise' ? -10 : kind === 'guard' ? 3 : 10) * weight;
    },
  };
}
