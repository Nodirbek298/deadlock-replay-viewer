import assert from 'node:assert/strict';
import * as THREE from 'three';

import { isStanding } from '../src/replay/sample.ts';
import { lastAtOrBefore } from '../src/replay/timeline.ts';
import type { Replay } from '../src/replay/types.ts';
import { patronMeshes } from '../src/viewer/heroModel.ts';
import { createObjectivePose } from '../src/viewer/objectives.ts';

export function checkObjectives(replay: Replay) {
  const { matchId, objectives, unitHits = [] } = replay;
  const targets = new Set(objectives.map(o => o.target));
  const kinds = new Set<string>(objectives.map(o => o.kind));
  for (const objective of objectives) {
    const { target, turns = [], spawnTick, destroyedTick } = objective;
    assert.ok(target?.handle !== undefined && target.kind === objective.kind && target.team === objective.team);
    assert.equal(target.states[0].tick, spawnTick);
    let previous = -1;
    for (const { tick, health, maxHealth } of target.states) {
      assert.ok(tick > previous && health >= 0 && health <= maxHealth && maxHealth > 1);
      previous = tick;
    }
    if (destroyedTick !== null) {
      assert.equal(target.until, destroyedTick);
      assert.equal(previous, destroyedTick);
      assert.equal(target.states.at(-1)?.health, 0);
    }
    let yaw = objective.yaw;
    previous = spawnTick - 1;
    for (const turn of turns) {
      assert.ok(turn.tick > previous && isStanding(objective, turn.tick));
      assert.ok(Number.isFinite(turn.yaw) && turn.yaw !== yaw);
      previous = turn.tick;
      yaw = turn.yaw;
    }
  }
  for (const hit of unitHits) {
    if (!hit.target || !kinds.has(hit.target.kind)) continue;
    assert.ok(targets.has(hit.target), 'hero damage shares the complete objective history');
    assert.equal(hit.target.handle, hit.handle);
    assert.equal(lastAtOrBefore(hit.target.states, hit.tick)?.tick, hit.tick);
  }
  if (matchId !== '149213230' && matchId !== '147726071') return;
  const first = matchId === '149213230';
  assert.equal(objectives.length, 31);
  assert.equal(new Set(objectives.map(o => o.target?.handle)).size, 31);
  const objective = (handle: number) => objectives.find(o => o.target?.handle === handle)!;
  const hp = (handle: number, tick: number) => lastAtOrBefore(objective(handle).target!.states, tick)!;
  if (first) {
    const base = 6817529;
    assert.ok(!unitHits.some(hit => hit.handle === base));
    assert.deepEqual([39520, 39521, 41401, 41402, 39520].map(t => hp(base, t).health), [4000, 3962, 22, 0, 4000]);
    assert.deepEqual([29226, 29227, 39132].map(t => hp(15599334, t).maxHealth), [6000, 9000, 12000]);
    assert.deepEqual([40973, 40974].map(t => hp(1361726, t).maxHealth), [5000, 10000]);
  } else {
    assert.deepEqual([34359, 34366, 34372].map(t => hp(15206125, t).health), [5985, 5991, 5998]);
    assert.deepEqual([73351, 73352, 73918].map(t => hp(14535812, t).health), [12500, 12150, 0]);
  }
  const turning = objective(first ? 13814524 : 14535812);
  const turn = first ? 11255 : 73317;
  const yaw = (tick: number) => Math.round(lastAtOrBefore(turning.turns!, tick)?.yaw ?? turning.yaw);
  assert.deepEqual([turn - 1, turn, turn + 1, turn - 1].map(yaw), first ? [90, 92, 98, 90] : [0, -103, -106, 0]);

  const id = first ? 12338911 : 14763749;
  const patron = objective(id);
  const loss = first ? 50007 : 88678;
  const end = first ? 51659 : 94609;
  assert.equal(patron.destroyedTick, end);
  assert.deepEqual(patron.phases?.map(p => [p.tick, p.phase, p.aliveState]),
    [[patron.spawnTick, 0, 0], [loss, 2, 1], [loss + 320, 2, 2], [loss + 865, 1, 3]]);
  assert.deepEqual([loss, loss + 864, loss + 865, end].map(t => hp(id, t).health), [1, 1, 12000, 0]);
  assert.deepEqual([loss, end - 1, end, loss].map(t => isStanding(patron, t)), [true, true, false, true]);
  const scale = (dt: number) => Math.round(100 * (lastAtOrBefore(patron.scales!, loss + dt)?.scale ?? 1));
  assert.deepEqual([320, 352, 384, 320].map(scale), [100, 55, 10, 100]);
  const core = patron.core!;
  assert.deepEqual([core.tick, core.x, core.y, core.z, Math.round(core.height)], [loss + 384, -1280, -8034, 982, 474]);
  assert.equal(objectives.filter(o => o.core).length, 1, 'only the owner gains the exposed core');

  const color = new THREE.Color('#e9a23b');
  const turns = createObjectivePose(turning, color, replay.tickRate);
  for (const t of [turn - 1, turn, turn + 1, turn - 1]) {
    turns.update(t);
    assert.equal(Math.round(THREE.MathUtils.radToDeg(turns.body.rotation.z)), yaw(t));
  }
  assert.deepEqual(patron.meshMasks?.map(m => [m.tick, m.mask]),
    [[patron.spawnTick, 1], [loss + 161, 2], [loss + 205, 4], [loss + 257, 8], [loss + 276, 16]]);
  const pose = createObjectivePose(patron, color, replay.tickRate);
  const world = new THREE.Group().rotateX(-Math.PI / 2).add(pose.group);
  const position = new THREE.Vector3(core.x, core.z, -core.y);
  const camera = new THREE.PerspectiveCamera(55, 16 / 9, 4, 9000);
  camera.position.copy(position).z += 1900;
  camera.updateMatrixWorld();
  const focus = pose.focus!;
  for (const t of [loss, loss + 352, core.tick - 1, core.tick, loss + 865, end, loss + 352, core.tick]) {
    pose.update(t);
    world.updateMatrixWorld();
    assert.equal(pose.body.visible, t < core.tick);
    assert.equal(focus.visible, t >= core.tick && t < end);
    if (pose.body.visible) assert.equal(Math.round(pose.body.scale.x * 100), scale(t - loss));
    if (!focus.visible) continue;
    const center = focus.getWorldPosition(new THREE.Vector3());
    assert.ok(center.distanceTo(position) < 1e-6);
    assert.ok(center.clone().project(camera).lengthSq() < 1);
    const edge = focus.localToWorld(new THREE.Vector3(1, 0, 0)).project(camera);
    assert.ok(Math.abs(edge.x - core.height * camera.projectionMatrix.elements[0] / 1900) < 1e-6,
      'core uses its own bounds after the body shrinks');
  }
  const mesh = (name: string) => Object.assign(new THREE.Mesh(), { name });
  const base = mesh('patron_amberpatron_amber_base_model_1');
  const beams = [1, 2, 3, 4].map(n => mesh('patron_amberpatron_amber_beam' + n + '_model'));
  const amber = new THREE.Group().add(base, ...beams);
  const other = amber.clone();
  const switchParts = patronMeshes(amber);
  for (const mask of [1, 2, 4, 8, 16, 1, 8]) {
    switchParts(mask);
    assert.ok(base.visible && other.children.every(m => m.visible));
    assert.deepEqual(beams.map(m => m.visible), [2, 4, 8, 16].map(bit => bit === mask));
  }
  const normal = mesh('patron_sapphirebase_model_1');
  const alternate = mesh('patron_sapphirephase3_model_1');
  const sapphire = patronMeshes(new THREE.Group().add(normal, alternate));
  for (const mask of [1, 2, 1]) {
    sapphire(mask);
    assert.deepEqual([normal.visible, alternate.visible], [mask === 1, mask === 2]);
  }
}
