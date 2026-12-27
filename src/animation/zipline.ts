import * as THREE from 'three';

import { createFist } from './combat.ts';
import type { HeroTrack } from '../replay/types.ts';

function specialGrip(model: THREE.Object3D, anchor: THREE.Vector3) {
  const from = new THREE.Vector3();
  const to = new THREE.Vector3();
  const delta = new THREE.Quaternion();

  function link(joint: THREE.Object3D, end: THREE.Object3D) {
    const rest = joint.quaternion.clone();
    const scale = joint.scale.clone();
    let applied = false;
    return {
      restore() {
        if (!applied) return;
        applied = false;
        joint.quaternion.copy(rest);
        joint.scale.copy(scale);
      },
      blend(weight: number) {
        joint.quaternion.slerp(rest, 1 - weight);
        joint.scale.lerp(scale, 1 - weight);
      },
      aim(target: THREE.Vector3, stretch = true) {
        applied = true;
        rest.copy(joint.quaternion);
        scale.copy(joint.scale);
        const parent = joint.parent!;
        parent.worldToLocal(end.getWorldPosition(from)).sub(joint.position);
        parent.worldToLocal(to.copy(target)).sub(joint.position);
        if (from.lengthSq() < 1e-8 || to.lengthSq() < 1e-8) return;
        if (stretch) joint.scale.multiplyScalar(to.length() / from.length());
        delta.setFromUnitVectors(from.normalize(), to.normalize());
        joint.quaternion.premultiply(delta);
      },
    };
  }

  const frog = model.getObjectByName('frog_root');
  const tongue = frog?.getObjectByName('frog_tongue_0');
  const tip = tongue?.getObjectByName('frog_tongue_end');
  if (frog && tongue && tip) {
    const body = link(frog, tongue);
    const reach = link(tongue, tip);
    return {
      restore() {
        body.restore();
        reach.restore();
      },
      apply(target: THREE.Vector3, weight: number) {
        body.aim(target, false);
        reach.aim(target);
        body.blend(weight);
        reach.blend(weight);
      },
    };
  }

  const hand = model.getObjectByName('darm_cog');
  const finger = hand?.getObjectByName('darm_finger_middle_0_R');
  const base = hand?.getObjectByName('darm_tail_0');
  const end = base?.getObjectByName('darm_tail_end');
  const palm = model.getObjectByName('attachHand_L');
  if (hand && finger && base && end && palm) {
    const origin = hand.position.clone();
    const trail = link(base, end);
    const fist = createFist(model, 'R', 'darm_');
    return {
      restore() {
        hand.position.copy(origin);
        fist.restore();
        trail.restore();
      },
      apply(target: THREE.Vector3, weight: number) {
        fist.close(weight * 0.78);
        hand.parent!.worldToLocal(finger.getWorldPosition(from));
        hand.parent!.worldToLocal(to.copy(target));
        hand.position.addScaledVector(to.sub(from), weight);
        trail.aim(palm.getWorldPosition(target));
        trail.blend(weight);
      },
    };
  }

  if (model.getObjectByName('ivyivy_3')) {
    const tail = [0, 4, 5, 6, 7].map((i) => model.getObjectByName('tail_' + i));
    if (tail.some((bone) => !bone)) return;
    const links = tail.slice(1).map((end, i) => link(tail[i]!, end!));
    // Bend the tip around the cable in the plane across the rider's direction of travel.
    const arc = [[-0.12, -0.1], [-0.1, 0.12], [0.1, 0.12], [0.12, -0.1]]
      .map(([x, y]) => new THREE.Vector3(x, y, 0).add(anchor));
    return {
      restore() {
        for (const segment of links) segment.restore();
      },
      apply(target: THREE.Vector3, weight: number) {
        for (let i = 0; i < links.length; i++) links[i].aim(model.localToWorld(target.copy(arc[i])));
        for (const segment of links) segment.blend(weight);
      },
    };
  }
}

// Contact points in local bone space, measured on the bundled meshes.
const supports: Record<number, [string, number, number, number]> = {
  8: ['rocketPackMain_L', 0.0143, 0.3790, 0.1702],
  19: ['leg_lower_R', -0.2243, -0.1295, 0.0578],
  72: ['jaw_0', 0.2473, -0.0393, -0.0230],
  81: ['leg_lower_L', 0.1674, 0.0926, -0.0067],
};

export function createZiplineGrip(model: THREE.Object3D, hero: HeroTrack, clip: THREE.AnimationAction) {
  if (!hero.ziplineOffset) return;
  const [forward, left, up] = hero.ziplineOffset;
  const anchor = new THREE.Vector3(left, up, forward).multiplyScalar(0.0254);
  const point = new THREE.Vector3();
  const rest = new THREE.Vector3();
  const support = supports[hero.heroId];
  const reach = support ? undefined : specialGrip(model, anchor);
  const offset = new THREE.Vector3();
  let grip: THREE.Object3D | undefined;
  let fist: ReturnType<typeof createFist> | undefined;
  if (!reach) {
    clip.play().getMixer().update(0);
    if (support) {
      grip = model.getObjectByName(support[0]);
      offset.set(support[1], support[2], support[3]);
      if (grip) model.worldToLocal(grip.localToWorld(rest.copy(offset)));
    } else {
      // Pick the supporting hand before blending in the approach pose.
      let nearest = 0.6;
      for (const side of ['L', 'R']) {
        const finger = model.getObjectByName('finger_middle_0_' + side);
        if (!finger) continue;
        model.worldToLocal(finger.getWorldPosition(point));
        const gap = point.distanceTo(anchor);
        if (gap >= nearest) continue;
        nearest = gap;
        grip = finger;
        rest.copy(point);
        fist = createFist(model, side);
      }
    }
    clip.stop();
  }

  return {
    restore() {
      reach?.restore();
      fist?.restore();
    },
    /** A recorded pose holds the cable by itself, which leaves only the size of the hero to allow for. */
    apply(riding: number, size: number, weight = riding) {
      if (weight) reach?.apply(model.localToWorld(point.copy(anchor)), weight);
      model.position.copy(anchor).multiplyScalar((1 / size - 1) * riding);
      if (!grip || !weight) return;
      fist?.close(0.78 * weight);
      model.worldToLocal(grip.localToWorld(point.copy(offset)));
      // Avoid pulling the whole body with the hand as it reaches up or lets go.
      const slip = point.sub(rest).length();
      point.multiplyScalar(weight ** 6 * (1 - THREE.MathUtils.smoothstep(slip, 0.12, 0.24))).add(rest);
      model.position.addScaledVector(point.sub(anchor), -weight);
    },
  };
}
