import assert from 'node:assert/strict';
import * as THREE from 'three';

import type { Replay } from '../src/replay/types.ts';
import type { HeroModel } from '../src/viewer/heroModel.ts';
import { createModifierVisuals } from '../src/viewer/modifierVisuals.ts';

export function checkModifierVisuals(replay: Replay) {
  const first = replay.matchId === '149213230';
  if (!first && replay.matchId !== '147726071') return;
  const events = replay.modifiers!;
  const scene = new THREE.Group().rotateX(-Math.PI / 2);
  const heroes = replay.heroes.map((_, i) => {
    const group = new THREE.Group();
    group.position.set(i * 200, -50, 30);
    scene.add(group);
    return { group, model: null as HeroModel | null };
  });
  function layer(starts?: number[]) {
    const modifiers = starts ? events.filter(m => starts.includes(m.tick)) : events;
    const update = createModifierVisuals({ ...replay, modifiers }, scene, heroes);
    const mesh = scene.children.at(-1) as THREE.InstancedMesh;
    const attr = mesh.geometry.getAttribute('effect');
    const state = (tick: number) => {
      update(tick);
      assert.equal(mesh.visible, !!mesh.count);
      return Array.from({ length: mesh.count }, (_, i) => {
        const matrix = new THREE.Matrix4();
        mesh.getMatrixAt(i, matrix);
        assert.ok(matrix.elements.every(Number.isFinite));
        return { kind: attr.getX(i), stacks: attr.getZ(i), size: matrix.elements[0],
          at: new THREE.Vector3().setFromMatrixPosition(matrix).toArray() };
      });
    };
    return state;
  }
  if (first) {
    const bomb = events.find(e => e.tick === 1382)!;
    const actor = heroes[bomb.to];
    const socket = new THREE.Group();
    socket.name = 'arm_upper_R';
    socket.position.set(0, -20, 74);
    actor.group.add(socket);
    actor.model = { object: actor.group, rearExtent: 0, animate() {} };
    const bombs = layer([1382, 16379]);
    assert.equal(bombs(1381).length, 0);
    const armed = bombs(1382)[0];
    socket.position.x = 15;
    assert.equal(bombs(1450)[0].at[0], armed.at[0] + 15);
    actor.group.scale.setScalar(0.625);
    assert.equal(bombs(1605)[0].size, armed.size * 0.625);
    const pop = bombs(1606)[0];
    assert.notEqual(pop.kind, armed.kind);
    actor.group.position.x += 400;
    assert.deepEqual(bombs(1610)[0].at, pop.at, 'a confirmed impact stays at the damage tick');
    assert.equal(bombs(1620).length, 0);
    assert.equal(bombs(16602).length, 1);
    assert.equal(bombs(16603).length, 0, 'removal without matching damage cannot detonate');
    actor.group.visible = false;
    assert.equal(bombs(1450).length, 0);

    const lock = layer([11219, 11399, 14150]);
    const warning = lock(11219)[0];
    assert.deepEqual(lock(11398), [warning]);
    const locked = lock(11399);
    assert.equal(locked.length, 1);
    assert.notEqual(locked[0].kind, warning.kind);
    assert.equal(lock(11511).length, 0);
    assert.equal(lock(14259).length, 0, 'a warning can expire without a lock');
    assert.deepEqual(lock(11219), [warning]);
  } else {
    const mark = layer([43325]);
    assert.deepEqual([43324, 43325, 43484, 43485].map(t => mark(t).length), [0, 1, 1, 0]);
    const pulse = layer([80986]);
    assert.deepEqual([80985, 80986, 81104, 81554, 81721].map(t => pulse(t).length), [0, 3, 2, 1, 0]);
    assert.deepEqual([81293, 81294, 81038].map(t => Math.max(...pulse(t).map(e => e.stacks))), [6, 7, 2]);
    const all = layer();
    const peak = all(81380);
    assert.equal(peak.length, 9, 'several independent modifiers can affect the same target');
    all(82000);
    assert.deepEqual(all(81380), peak);
  }
}
