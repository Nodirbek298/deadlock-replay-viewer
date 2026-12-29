import * as THREE from 'three';
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';

import { AT, ROW } from './effectSim.ts';
import type { Num, System } from './effectSim.ts';
import { upload } from './sprites.ts';

const GRID = 32, MAX_FIELDS = 12;

export interface Blobs {
  width: Num;
  cutoff: Num;
  radius: Num;
  color?: number;
  opacity?: number;
}

export function createEffectBlobs(world: THREE.Object3D, unseen: (x: number, y: number, z: number, reach: number) => boolean) {
  const pool: ReturnType<typeof make>[] = [];
  const sphere = new THREE.SphereGeometry(1, 12, 8), place = new THREE.Matrix4();
  const box = new THREE.Box3(), center = new THREE.Vector3(), size = new THREE.Vector3();
  let used = 0;

  function make() {
    const material = new THREE.MeshStandardMaterial({ roughness: 0.28 });
    const mesh = new MarchingCubes(GRID, material, true);
    const drops = new THREE.InstancedMesh(sphere, material, 256);
    drops.frustumCulled = false;
    mesh.add(drops);
    mesh.isolation = 1;
    mesh.geometry.boundingSphere!.radius = Math.sqrt(3);
    mesh.visible = false;
    world.add(mesh);
    return { mesh, material, drops };
  }

  return {
    begin() {
      while (used) pool[--used].mesh.visible = false;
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
      const width = Math.min(blob.width(s, -1), cutoff / 3);
      const cell = Math.max(width, span / (GRID - 6)), side = GRID * cell;
      const { mesh, material, drops } = pool[used] ??= make();
      drops.count = 0;
      let field = false;
      for (let i = 0; i < end; i += ROW) {
        const radius = now[i + AT[3]], weight = blob.radius(s, i) * Math.min(1, now[i + AT[7]] * now[i + AT[16]]);
        if (!(radius > 0 && weight > 0)) continue;
        const strength = weight * (radius / side) ** 2, subtract = weight * (radius / cutoff) ** 2;
        const dx = (now[i] - x) / side, dy = (now[i + 1] - y) / side, dz = (now[i + 2] - z) / side;
        // When the field expands, a drop smaller than one cell can fall between all samples.
        const r = Math.sqrt(strength / (mesh.isolation + subtract));
        if (cell > width && r * GRID < 1 && drops.count < drops.instanceMatrix.count) {
          place.makeScale(2 * r, 2 * r, 2 * r).setPosition(2 * dx, 2 * dy, 2 * dz);
          drops.setMatrixAt(drops.count++, place);
          continue;
        }
        if (!field) mesh.reset();
        field = true;
        mesh.addBall(0.5 + dx, 0.5 + dy, 0.5 + dz, strength, subtract);
      }
      if (field) mesh.update();
      const count = field ? Math.min(mesh.count, mesh.geometry.attributes.position.count) : 0;
      if (!count && !drops.count) return;
      drops.visible = drops.count > 0;
      if (drops.visible) upload(drops.instanceMatrix, drops.count);
      mesh.geometry.setDrawRange(0, count);
      for (const attribute of Object.values(mesh.geometry.attributes)) if (count && attribute instanceof THREE.BufferAttribute) {
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, count * attribute.itemSize);
      }
      mesh.position.copy(center);
      mesh.scale.setScalar(side / 2);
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
      sphere.dispose();
      for (const { mesh, drops, material } of pool) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
        drops.dispose();
        material.dispose();
      }
      pool.length = used = 0;
    },
  };
}
