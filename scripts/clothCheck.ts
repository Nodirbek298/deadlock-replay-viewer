import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';

import { heroAnimator } from '../src/animation/animator.ts';
import { bindCloth, createClothCollision } from '../src/animation/cloth.ts';
import { prepareClip } from '../src/animation/clips.ts';
import { ON_GROUND, ZIPLINE } from '../src/replay/types.ts';
import type { HeroTrack } from '../src/replay/types.ts';

export function checkCloth(gltf: GLTF) {
  const { scene, animations } = gltf;
  const dress = scene.getObjectByName('geistghost_4');
  assert.ok(dress instanceof THREE.SkinnedMesh);
  const { skinIndex, skinWeight } = dress.geometry.attributes;
  const panel: number[] = [];
  const movable = new Set<number>();
  const waist = new Map<number, THREE.Vector3>();
  scene.updateMatrixWorld(true);
  for (let i = 0; i < skinIndex.count; i++) {
    for (let j = 0; j < 4; j++) {
      if (!skinWeight.getComponent(i, j) || !dress.skeleton.bones[skinIndex.getComponent(i, j)].name.startsWith('$cloth')) continue;
      movable.add(i);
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
  const edges: { start: THREE.Vector3; end: THREE.Vector3; length: number }[] = [];
  const anchors = new Map<number, THREE.Vector3>();
  const vertices = new Map<number, THREE.Vector3>();
  const vertex = (i: number) => {
    if (!vertices.has(i)) vertices.set(i, dress.getVertexPosition(i, new THREE.Vector3()));
    return vertices.get(i)!;
  };
  for (let i = 0; i < triangles.length; i++) {
    const a = triangles[i];
    const b = triangles[i % 3 === 2 ? i - 2 : i + 1];
    if (movable.has(a) !== movable.has(b)) {
      const i = movable.has(a) ? b : a;
      if (!anchors.has(i)) anchors.set(i, new THREE.Vector3().fromBufferAttribute(dress.geometry.attributes.position, i));
    }
    if (!cloth.has(a) && !cloth.has(b)) continue;
    const start = vertex(a);
    const end = vertex(b);
    const length = start.distanceTo(end);
    if (length > 1e-5) edges.push({ start, end, length });
  }
  assert.ok(anchors.size);
  const checkFrame = (label: string, slide: number, limit: number) => {
    scene.updateMatrixWorld(true);
    collide(slide);
    for (const [index, rest] of waist) {
      pinned.fromBufferAttribute(dress.geometry.attributes.position, index);
      assert.ok(pinned.equals(rest), 'cloth solver moved the fixed waist during ' + label);
    }
    for (const [index, rest] of anchors) {
      pinned.fromBufferAttribute(dress.geometry.attributes.position, index);
      assert.ok(pinned.equals(rest), 'cloth solver moved a fixed seam anchor during ' + label);
    }
    for (const [i, pos] of vertices) dress.getVertexPosition(i, pos).applyMatrix4(dress.matrixWorld);
    let stretched = 0;
    let peak = 0;
    for (const { start, end, length } of edges) {
      const ratio = start.distanceTo(end) / length;
      peak = Math.max(peak, ratio);
      if (ratio > 2) stretched++;
    }
    assert.ok(peak <= limit, `${label} stretched a cloth edge ${peak} times`);
    assert.ok(stretched < 0.02 * edges.length, `${label} stretched over 2% of cloth edges`);
    let inside = 0;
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
    assert.equal(inside, 0, `${label}: ${inside} cloth samples inside legs`);
    return stretched;
  };

  for (const name of ['air', 'zipline', 'slide', 'sprint_n', 'dash', 'jump', 'run_n', 'run_ne', 'run_e', 'run_se', 'run_s', 'run_sw', 'run_w', 'run_nw']) {
    const clip = prepareClip(animations.find((c) => c.name === name)!);
    mixer.clipAction(clip).play();
    // The previous 60 samples missed both the sprint knee lift and a diagonal hem crossing.
    const frames = name === 'run_ne' || name === 'run_sw' ? 240 : ['sprint_n', 'run_n', 'run_e'].includes(name) ? 180 : 60;
    const limit = name === 'air' || name === 'zipline' ? 2 : name === 'run_sw' ? 5 : 4;
    let stretched = 0;
    for (let i = 0; i < frames; i++) {
      mixer.setTime(i * clip.duration / frames);
      stretched += checkFrame(`${name} frame ${i}`, name === 'slide' ? 1 : 0, limit);
    }
    mixer.stopAllAction();
    assert.ok(stretched < 0.01 * edges.length * frames, `${name}: over 1% of cloth edges stretched past twice their rest length`);
  }

  // The opening ride in 149213230 ends at tick 1346. The landing starts at tick 1410, 0.22s into the stride.
  const moves = new Uint16Array(720).fill(ZIPLINE, 2, 673).fill(ON_GROUND, 705);
  const motion = new Float32Array(moves.length * 4);
  for (let i = 705; i < moves.length; i++) {
    motion[i * 4 + 1] = 300;
    motion[i * 4 + 3] = 0.22 + (i - 705) / 32;
  }
  const hero = { heroId: 4, ziplineOffset: [34, 4, 128], moves, motion, health: new Uint16Array(moves.length).fill(100) } as HeroTrack;
  const animate = heroAnimator(scene, animations, hero, 1 / 32);
  const landing = Array.from({ length: 73 }, (_, i) => 1410 + i / 4);
  for (const tick of [4, 8, 12, 1340, 1346, 1347, 1348, 1349, 1350, 1351, 1352, 1353, 1354, 1355, 1356, 1384, ...landing, 1350]) {
    const { slide } = animate({ sample: tick / 2, seconds: tick / 64, pitch: 0, turn: 0, sinceShot: Infinity,
      sinceCast: Infinity, sinceDeath: Infinity, ability: '' }, 1.6);
    checkFrame(`zipline transition at tick ${tick}`, slide, tick < 1410 ? 2 : 3.5);
  }
}
