import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';

import { bindCloth, createClothCollision } from '../src/animation/cloth.ts';
import { prepareClip } from '../src/animation/clips.ts';

export function checkCloth(gltf: GLTF) {
  const { scene, animations } = gltf;
  const dress = scene.getObjectByName('geistghost_4');
  assert.ok(dress instanceof THREE.SkinnedMesh);
  const { skinIndex } = dress.geometry.attributes;
  const panel: number[] = [];
  for (let i = 0; i < skinIndex.count; i++) {
    if (dress.skeleton.bones[skinIndex.getX(i)].name.startsWith('$cloth')) panel.push(i);
  }
  assert.ok(panel.length);
  bindCloth(gltf);
  const collide = createClothCollision(scene);
  assert.ok(collide);
  const mixer = new THREE.AnimationMixer(scene);
  const point = new THREE.Vector3();
  const nearest = new THREE.Vector3();
  const legs = ['L', 'R'].map((side) => ({
    hip: scene.getObjectByName('leg_upper_' + side)!,
    knee: scene.getObjectByName('leg_lower_' + side)!,
    ankle: scene.getObjectByName('ankle_' + side)!,
    thigh: new THREE.Line3(), shin: new THREE.Line3(),
  }));
  for (const name of ['zipline', 'slide', 'run_n', 'run_sw']) {
    const clip = prepareClip(animations.find((c) => c.name === name)!);
    mixer.clipAction(clip).play();
    let inside = 0;
    for (let i = 0; i < 60; i++) {
      mixer.setTime(i * clip.duration / 60);
      scene.updateMatrixWorld(true);
      collide(name === 'slide' ? 1 : 0);
      for (const { hip, knee, ankle, thigh, shin } of legs) {
        hip.getWorldPosition(thigh.start);
        knee.getWorldPosition(thigh.end);
        shin.start.copy(thigh.end);
        ankle.getWorldPosition(shin.end);
        for (const vertex of panel) {
          dress.getVertexPosition(vertex, point);
          const t = thigh.closestPointToPointParameter(point, true);
          if (t >= 0.3 && point.distanceTo(thigh.at(t, nearest)) < 0.12) inside++;
          if (point.distanceTo(shin.closestPointToPoint(point, true, nearest)) < 0.083) inside++;
        }
      }
    }
    mixer.stopAllAction();
    const limit = name.startsWith('run_') ? 0.006 : 0;
    assert.ok(inside <= 60 * panel.length * limit, `${name}: ${inside} cloth samples inside legs`);
  }
}
