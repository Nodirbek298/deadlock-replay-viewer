import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';

import { bindCloth, createClothCollision } from '../src/animation/cloth.ts';
import { prepareClip } from '../src/animation/clips.ts';

export function checkCloth(gltf: GLTF) {
  const { scene, animations } = gltf;
  const dress = scene.getObjectByName('geistghost_4');
  assert.ok(dress instanceof THREE.SkinnedMesh);
  const { skinIndex, skinWeight } = dress.geometry.attributes;
  const panel: number[] = [];
  const waist = new Map<number, THREE.Vector3>();
  scene.updateMatrixWorld(true);
  for (let i = 0; i < skinIndex.count; i++) {
    for (let j = 0; j < 4; j++) {
      if (!skinWeight.getComponent(i, j) || !dress.skeleton.bones[skinIndex.getComponent(i, j)].name.startsWith('$cloth')) continue;
      if (j === 0) panel.push(i);
      const rest = dress.getVertexPosition(i, new THREE.Vector3());
      if (rest.y >= 1.35) waist.set(i, rest);
      break;
    }
  }
  assert.ok(panel.length && waist.size);
  bindCloth(gltf);
  const collide = createClothCollision(scene);
  assert.ok(collide);
  for (const [i, rest] of waist) rest.fromBufferAttribute(dress.geometry.attributes.position, i);
  const pinned = new THREE.Vector3();
  const mixer = new THREE.AnimationMixer(scene);
  const nearest = new THREE.Vector3();
  const legs = ['L', 'R'].map((side) => ({
    hip: scene.getObjectByName('leg_upper_' + side)!,
    knee: scene.getObjectByName('leg_lower_' + side)!,
    ankle: scene.getObjectByName('ankle_' + side)!,
    thigh: new THREE.Line3(), shin: new THREE.Line3(),
  }));
  const cloth = new Set(panel);
  const triangles = dress.geometry.index!.array;
  const edges = [];
  const vertices = new Map<number, THREE.Vector3>();
  function vertex(i: number) {
    if (!vertices.has(i)) vertices.set(i, dress.getVertexPosition(i, new THREE.Vector3()));
    return vertices.get(i)!;
  }
  for (let i = 0; i < triangles.length; i++) {
    const a = triangles[i];
    const b = triangles[i % 3 === 2 ? i - 2 : i + 1];
    if (!cloth.has(a) && !cloth.has(b)) continue;
    const start = vertex(a);
    const end = vertex(b);
    const length = start.distanceTo(end);
    if (length > 1e-5) edges.push({ start, end, length });
  }
  for (const name of ['zipline', 'slide', 'sprint', 'run_n', 'run_ne', 'run_e', 'run_se', 'run_s', 'run_sw', 'run_w', 'run_nw']) {
    const clip = prepareClip(animations.find((c) => c.name === name)!);
    mixer.clipAction(clip).play();
    let inside = 0;
    let stretched = 0;
    for (let i = 0; i < 60; i++) {
      mixer.setTime(i * clip.duration / 60);
      scene.updateMatrixWorld(true);
      collide(name === 'slide' ? 1 : 0);
      for (const [index, rest] of waist) {
        pinned.fromBufferAttribute(dress.geometry.attributes.position, index);
        assert.ok(pinned.equals(rest), 'cloth solver moved the fixed waist during ' + name);
      }
      for (const [i, pos] of vertices) dress.getVertexPosition(i, pos);
      for (const { start, end, length } of edges) if (start.distanceTo(end) > 2 * length) stretched++;
      for (const { hip, knee, ankle, thigh, shin } of legs) {
        hip.getWorldPosition(thigh.start);
        knee.getWorldPosition(thigh.end);
        shin.start.copy(thigh.end);
        ankle.getWorldPosition(shin.end);
        for (const vertex of panel) {
          const point = vertices.get(vertex)!;
          const t = thigh.closestPointToPointParameter(point, true);
          if (t >= 0.3 && point.distanceTo(thigh.at(t, nearest)) < 0.12) inside++;
          if (point.distanceTo(shin.closestPointToPoint(point, true, nearest)) < 0.083) inside++;
        }
      }
    }
    mixer.stopAllAction();
    assert.equal(inside, 0, `${name}: ${inside} cloth samples inside legs`);
    assert.ok(stretched < 0.01 * edges.length * 60, `${name}: over 1% of cloth edges stretched past twice their rest length`);
  }
}
