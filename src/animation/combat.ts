import * as THREE from 'three';

const smooth = THREE.MathUtils.smoothstep;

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
  const elbowTarget = new THREE.Vector3();
  const bent = new THREE.Vector3();
  const wrist = new THREE.Vector3();
  let applied = false;

  function parentRotation() {
    parent.identity();
    for (let node = upper!.parent; node && node !== model; node = node.parent) parent.premultiply(node.quaternion);
  }

  function point(bone: THREE.Object3D, child: THREE.Object3D, x: number, y: number, z: number) {
    from.copy(child.position).normalize().applyQuaternion(bone.quaternion);
    to.set(x, y, z).normalize().applyQuaternion(parent);
    bone.quaternion.premultiply(delta.setFromUnitVectors(from, to));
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
      // Blend the wrist and elbow positions. Blended rotations flip over when the arm points away from its target.
      bent.copy(lower.position).applyQuaternion(upper.quaternion);
      wrist.lerp(from.copy(hand.position).applyQuaternion(lower.quaternion).applyQuaternion(upper.quaternion).add(bent), 1 - weight);
      if (wrist.lengthSq() < 1e-8) return;
      const distance = THREE.MathUtils.clamp(wrist.length(), Math.abs(a - b) + 0.001, a + b - 0.001);
      const along = (a * a - b * b + distance * distance) / (2 * distance);
      wrist.normalize();
      // Keep the elbow below and outside the wrist, even at full reach.
      parentRotation();
      elbowTarget.set(side === 'L' ? 0.45 : -0.45, -1, -0.25).applyQuaternion(parent.invert()).normalize().lerp(bent.normalize(), 1 - weight);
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
      point(upper, lower, elbowTarget.x, elbowTarget.y, elbowTarget.z);
      parent.copy(upper.quaternion).invert();
      point(lower, hand, wrist.x, wrist.y, wrist.z);
      if (side === 'R') {
        // Bringing the weapon closer must not rotate its barrel with the elbow.
        hand.quaternion.multiplyQuaternions(upper.quaternion, lower.quaternion).invert().multiply(orientation);
      }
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
