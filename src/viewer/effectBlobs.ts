import * as THREE from 'three';
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';

import { AT, ROW } from './effectSim.ts';
import type { Num, System } from './effectSim.ts';

const GRID = 32, MAX_FIELDS = 12;

export interface Blobs {
  width: Num;
  cutoff: Num;
  radius: Num;
  color?: number;
  opacity?: number;
}

export function createEffectBlobs(world: THREE.Object3D, unseen: (x: number, y: number, z: number, reach: number) => boolean) {
  const pool: MarchingCubes[] = [];
  const box = new THREE.Box3(), center = new THREE.Vector3(), size = new THREE.Vector3();
  let used = 0;

  function make() {
    const mesh = new MarchingCubes(GRID, new THREE.MeshStandardMaterial({ roughness: 0.28 }), true);
    mesh.isolation = 1;
    mesh.geometry.boundingSphere!.radius = Math.sqrt(3);
    mesh.visible = false;
    world.add(mesh);
    return mesh;
  }

  return {
    begin() {
      while (used) pool[--used].visible = false;
    },

    add(blob: Blobs, s: System, map: THREE.Texture, tint: number[]) {
      if (used === MAX_FIELDS) return;
      const { now } = s, end = s.count * ROW;
      const cutoff = blob.cutoff(s, -1), opacity = blob.opacity === undefined ? 1 : now[blob.opacity];
      if (!(cutoff > 0 && opacity > 0)) return;
      box.makeEmpty();
      for (let i = 0; i < end; i += ROW) {
        if (now[i + AT[3]] > 0 && now[i + AT[7]] * now[i + AT[16]] > 0) box.expandByPoint(center.fromArray(now, i));
      }
      if (box.isEmpty()) return;
      box.getCenter(center);
      box.getSize(size);
      const { x, y, z } = center;
      if (unseen(x, y, z, size.length() / 2 + cutoff)) return;

      // Keep a border for normals when the cloud outgrows its authored cell width.
      const span = Math.max(size.x, size.y, size.z) + 2 * cutoff;
      const side = GRID * Math.max(Math.min(blob.width(s, -1), cutoff / 3), span / (GRID - 6));
      const mesh = pool[used] ??= make();
      mesh.reset();
      for (let i = 0; i < end; i += ROW) {
        const radius = now[i + AT[3]], weight = blob.radius(s, i) * Math.min(1, now[i + AT[7]] * now[i + AT[16]]);
        if (!(radius > 0 && weight > 0)) continue;
        mesh.addBall(0.5 + (now[i] - x) / side, 0.5 + (now[i + 1] - y) / side, 0.5 + (now[i + 2] - z) / side,
          weight * (radius / side) ** 2, weight * (radius / cutoff) ** 2);
      }
      mesh.update();
      const count = Math.min(mesh.count, mesh.geometry.attributes.position.count);
      if (!count) return;
      mesh.geometry.setDrawRange(0, count);
      for (const attribute of Object.values(mesh.geometry.attributes)) if (attribute instanceof THREE.BufferAttribute) {
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, count * attribute.itemSize);
      }
      mesh.position.copy(center);
      mesh.scale.setScalar(side / 2);
      const material = mesh.material as THREE.MeshStandardMaterial;
      material.map = map;
      if (blob.color === undefined) material.color.fromArray(tint);
      else material.color.fromArray(now, blob.color);
      material.color.convertSRGBToLinear();
      material.opacity = Math.min(1, opacity);
      if (material.transparent !== (opacity < 1)) {
        material.transparent = opacity < 1;
        material.depthWrite = !material.transparent;
        material.needsUpdate = true;
      }
      mesh.visible = true;
      used++;
    },

    dispose() {
      for (const mesh of pool) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
      }
      pool.length = used = 0;
    },
  };
}
