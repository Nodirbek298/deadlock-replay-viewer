import * as THREE from 'three';

import type { TrooperAttack } from '../replay/timeline.ts';
import { createArm } from './combat.ts';

const smooth = THREE.MathUtils.smoothstep;
const rad = THREE.MathUtils.DEG2RAD;
const up = new THREE.Vector3(0, 1, 0);

export function createTrooperMotion(model: THREE.Object3D) {
  const spine = model.getObjectByName('spine_1');
  const hand = model.getObjectByName('hand_R');
  const grip = model.getObjectByName('weaponHand_L');
  const muzzle = model.getObjectByName('laser');
  const right = createArm(model, 'R');
  const left = createArm(model, 'L');
  if (!spine?.parent || !hand?.parent || !grip || !muzzle || !right || !left) return;
  const rest = new THREE.Quaternion();
  const frame = new THREE.Quaternion();
  const turn = new THREE.Quaternion();
  const identity = new THREE.Quaternion();
  const forward = new THREE.Vector3();
  const target = new THREE.Vector3();
  let applied = false;

  return {
    muzzle,
    restore() {
      if (!applied) return;
      spine.quaternion.copy(rest);
      right.restore();
      left.restore();
      applied = false;
    },
    apply({ aim, yaw, pitch, sinceShot, sinceSwing }: TrooperAttack) {
      const wind = smooth(sinceSwing, -0.25, -0.1) * (1 - smooth(sinceSwing, -0.1, 0));
      const strike = smooth(sinceSwing, -0.1, 0) * (1 - smooth(sinceSwing, 0.04, 0.32));
      const weight = Math.max(aim, wind + strike);
      if (!weight) return;
      applied = true;
      rest.copy(spine.quaternion);
      const kick = smooth(sinceShot, 0, 0.06) * (1 - smooth(sinceShot, 0.06, 0.21));
      const heading = yaw * rad - wind * 0.85 + strike * 0.22;
      const elevation = pitch * rad - kick * 0.08 - wind * 0.35 + strike * 0.12;
      const twist = heading * 0.65 * weight;
      const local = model.getWorldQuaternion(frame);
      forward.copy(up).applyQuaternion(local).applyQuaternion(spine.parent!.getWorldQuaternion(turn).invert());
      spine.quaternion.premultiply(turn.setFromAxisAngle(forward, twist));
      target.set(-0.13, 0.86 - 0.09 * strike, 0.14 - 0.06 * kick - 0.13 * wind + 0.23 * strike);
      target.applyAxisAngle(up, twist);
      right.place(weight, model.localToWorld(target));

      // Both supplied barrels point down the laser attachment's local X axis.
      target.set(Math.sin(heading) * Math.cos(elevation), -Math.sin(elevation), Math.cos(heading) * Math.cos(elevation));
      target.applyQuaternion(local);
      forward.set(1, 0, 0).applyQuaternion(muzzle.getWorldQuaternion(turn));
      hand.parent!.getWorldQuaternion(frame).invert();
      turn.setFromUnitVectors(forward.applyQuaternion(frame), target.applyQuaternion(frame));
      hand.quaternion.premultiply(turn.slerp(identity, 1 - weight));
      grip.getWorldPosition(target);
      forward.copy(target);
      const support = smooth(weight, 0, 0.2);
      const pull = left.limit(target) * support;
      if (pull) right.place(pull, target.sub(forward).add(hand.getWorldPosition(forward)));
      left.place(support, grip.getWorldPosition(target));
    },
  };
}
