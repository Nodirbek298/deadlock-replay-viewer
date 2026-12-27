import * as THREE from 'three';

import type { HeroPose } from '../replay/timeline.ts';

/** Shows the parts of a hero that are in the mesh groups the replay has on, or in the model's own without a word from it. */
export function createEquipment(model: THREE.Object3D) {
  const parts: { object: THREE.Object3D; groups: bigint }[] = [];
  model.traverse((object) => {
    if (object instanceof THREE.Mesh && object.userData.groups) parts.push({ object, groups: BigInt(object.userData.groups) });
  });
  const initial = BigInt(model.userData.groups ?? 1);
  let previous: bigint | undefined;
  return ({ meshMask }: HeroPose) => {
    const mask = meshMask ?? initial;
    if (mask !== previous) for (const { object, groups } of parts) object.visible = (mask & groups) !== 0n;
    previous = mask;
  };
}
