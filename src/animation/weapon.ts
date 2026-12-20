import * as THREE from 'three';

import type { HeroPose } from '../replay/timeline.ts';

const smooth = THREE.MathUtils.smoothstep;

export function createWeaponSwap(model: THREE.Object3D) {
  const bow = model.getObjectByName('crossbow');
  const gun = model.getObjectByName('weapon_scale');
  if (!bow?.parent || !gun?.parent) return;
  const mounts = [bow, gun].map((bone) => ({
    bone, position: bone.position.clone(), rotation: bone.quaternion.clone(), world: new THREE.Matrix4(),
  }));
  const relative = new THREE.Matrix4();
  let swapped = false;
  return {
    restore() {
      if (!swapped) return;
      for (const { bone, position, rotation } of mounts) {
        bone.position.copy(position);
        bone.quaternion.copy(rotation);
      }
      swapped = false;
    },
    apply() {
      for (const { bone, position, rotation, world } of mounts) {
        position.copy(bone.position);
        rotation.copy(bone.quaternion);
        bone.updateWorldMatrix(true, false);
        world.copy(bone.matrixWorld);
      }
      for (const [i, { bone }] of mounts.entries()) {
        relative.copy(bone.parent!.matrixWorld).invert().multiply(mounts[1 - i].world);
        bone.position.setFromMatrixPosition(relative);
        bone.quaternion.setFromRotationMatrix(relative.extractRotation(relative));
      }
      swapped = true;
    },
  };
}

export function createWeaponMotion(model: THREE.Object3D) {
  const parts: { bone: THREE.Object3D; rotation: THREE.Quaternion; position: THREE.Vector3 }[] = [];
  function part(name: string) {
    const bone = model.getObjectByName(name);
    if (bone) parts.push({ bone, rotation: bone.quaternion.clone(), position: bone.position.clone() });
    return bone;
  }

  const cylinder = part('cylinder');
  const hinge = cylinder && part('hinge_0');
  const hammer = cylinder && part('hammer');
  const handle = part('reload_handle');
  const pump = part('pump');
  const breech = part('load_hinge');
  const fore = part('gunFront');
  const inner = fore && part('gunInner');
  const lever = part('lever_0');
  const ejector = part('shiv_gun_ejector_joint');
  const charging = part('gun_charging_handle');
  const chamber = part('gun_chamber_pull');
  const drum = part('gun_drum');
  const slide = drum && part('gun_slide');
  const clip = part('weapon_clip');
  const box = part('magazine_0');
  const feed = box && part('drum_0');
  const magazine = part('magazine');
  const rightMag = magazine ? undefined : part('magazine_R');
  const leftMag = part('magazine_L');
  const latch = part('reload_lever');
  if (!parts.length) return;

  const target = cylinder ?? handle ?? pump ?? breech ?? fore ?? lever ?? drum ?? clip ?? magazine;
  const offset = new THREE.Vector3();
  if (pump) offset.set(0.09, -0.12, 0.42);
  else if (breech) offset.set(0.12, 0.12, 0.14);
  else if (cylinder) offset.set(0.06, 0, 0);
  else if (fore) offset.set(-0.16, 0, -0.08);
  else if (clip) offset.set(0.08, -0.17, 0);

  let applied = false;
  return {
    restore() {
      if (!applied) return;
      for (const { bone, rotation, position } of parts) {
        bone.quaternion.copy(rotation);
        bone.position.copy(position);
      }
      applied = false;
    },

    contact(grip: THREE.Vector3) {
      return target ? target.localToWorld(grip.copy(offset)) : undefined;
    },

    apply({ reloadPhase: phase, reloadCycle }: HeroPose, weight: number) {
      if (phase === undefined || weight <= 0) return;
      for (const { bone, rotation, position } of parts) {
        rotation.copy(bone.quaternion);
        position.copy(bone.position);
      }
      applied = true;
      const cycle = reloadCycle ?? phase;
      const t = cycle % 1;
      const open = weight * smooth(phase, 0.04, 0.24) * (1 - smooth(phase, 0.75, 0.97));
      const insert = weight * smooth(t, 0.2, 0.54) * (1 - smooth(t, 0.6, 0.93));
      const lock = weight * smooth(phase, 0.62, 0.78) * (1 - smooth(phase, 0.8, 0.96));
      hinge?.rotateZ(1.1 * open);
      if (cylinder) {
        const index = Math.floor(cycle) + smooth(t, 0.55, 0.94);
        cylinder.rotateX(index * Math.PI / 3);
        offset.x = 0.06 + 0.12 * (1 - insert);
      }
      hammer?.rotateZ(0.45 * lock);
      handle?.rotateZ(0.85 * insert);
      pump?.translateZ(-0.22 * lock);
      breech?.rotateX(0.82 * open);
      fore?.rotateX(Math.PI * open);
      inner?.translateX(0.09 * open);
      lever?.rotateZ(0.87 * insert);
      ejector?.rotateX(0.52 * open);
      charging?.translateX(0.11 * lock);
      chamber?.translateX(0.1 * open);
      drum?.rotateX(Math.PI * insert);
      slide?.translateZ(-0.08 * lock);
      clip?.translateY(-0.13 * insert);
      box?.translateY(-0.15 * insert);
      feed?.rotateX(Math.PI * open);
      magazine?.translateY(-0.18 * insert);
      rightMag?.translateY(-0.16 * insert);
      leftMag?.translateY(-0.16 * insert);
      latch?.rotateZ(0.58 * insert);
    },
  };
}
