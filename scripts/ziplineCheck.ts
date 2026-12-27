import assert from 'node:assert/strict';
import * as THREE from 'three';

import { ziplineTeams } from '../src/replay/timeline.ts';
import type { Replay } from '../src/replay/types.ts';
import { createBeamMaterial } from '../src/viewer/zipline.ts';

/** Every vertex of a beam stays beside its cable, also where the cable passes the eye. */
export function checkBeamWidth() {
  const { vertexShader, uniforms, defines } = createBeamMaterial();
  // The arithmetic below repeats these lines of the shader, which cannot run here.
  for (const line of [
    'cross(mat3(modelViewMatrix) * along, p)',
    'return across * step(1e-4, length(across)) / max(length(across), 1e-4);',
    'across = mix(across, dot(across, next) < 0.0 ? -next : next, end);',
    'vPixel = 2.0 * max(-p.z, 1.0) / (projectionMatrix[1][1] * pixels);',
    'vAcross = position.x * max(mix(9.0, HALO, vShows.x), 3.0 * vPixel);',
    'vec4(p + across * vAcross, 1.0)',
  ]) assert.ok(vertexShader.includes(line), line);
  assert.ok(uniforms.pixels.value >= 480, 'a beam drawn before the first resize is not widened');

  const camera = new THREE.PerspectiveCamera(82, 16 / 9, 4, 60000);
  const slope = camera.projectionMatrix.elements[5];
  const p = new THREE.Vector3();
  const across = new THREE.Vector3();
  const cables = [
    [[-500, 40, -900], [600, 60, -1400]],
    [[0, 30, -400], [0, 30, 700]],
    [[-200, -20, 300], [900, 50, 1200]],
    [[0, 0, -10], [0, 0, -5000]],
    [[0, 0, 0], [0, 0, -100]],
    [[70, 80, -90], [70, 80, -90]],
    [[-20000, 500, -40000], [20000, 500, -40000]],
  ].map(([from, to]) => [new THREE.Vector3(...from), new THREE.Vector3(...to)]);
  for (const width of [9, Number(defines!.HALO)]) for (const pixels of [480, 1080, 2160]) for (const [from, to] of cables) {
    const direction = to.clone().sub(from).normalize();
    for (const end of [0, 1]) {
      p.lerpVectors(from, to, end);
      across.crossVectors(direction, p);
      const length = across.length();
      across.multiplyScalar(length >= 1e-4 ? 1 / length : 0);
      const pixel = 2 * Math.max(-p.z, 1) / (slope * pixels);
      const offset = across.multiplyScalar(Math.max(width, 3 * pixel));
      assert.ok(offset.toArray().every(Number.isFinite));
      assert.ok(offset.length() <= Math.max(width, 3 * pixel) + 1e-6);
      assert.ok(Math.abs(offset.dot(direction)) < 1e-3, 'the beam widens sideways only');
      if (p.z > -camera.near) continue;
      assert.ok(offset.length() / pixel <= Math.max(3, width / pixel) + 1e-6, 'far cables stay three pixels to a side');
    }
  }
}

export function checkZiplines(replay: Replay) {
  const { ziplines } = replay;
  let changes = 0;
  for (const line of ziplines) {
    let team = line.team, tick = -1;
    for (const state of line.states ?? []) {
      assert.ok(state.tick > tick && state.tick < replay.sampleCount * replay.ticksPerSample);
      assert.ok(state.team !== team && [-1, 0, 1].includes(state.team));
      team = state.team;
      tick = state.tick;
      changes++;
    }
  }
  const first = replay.matchId === '149213230';
  if (!first && replay.matchId !== '147726071') return;
  const teamsAt = ziplineTeams(ziplines);
  const counts = (tick: number) => [-1, 0, 1].map(team => teamsAt(tick).filter(owner => owner === team).length);
  assert.deepEqual([ziplines.length, ziplines.filter(z => z.states).length, changes], first ? [331, 129, 625] : [331, 177, 4428]);
  assert.deepEqual(counts(1037), [50, 138, 143]);
  assert.deepEqual(counts(5152), [50, 138, 143]);
  assert.deepEqual(counts(48125), first ? [3, 73, 255] : [11, 146, 174]);
  const middle = ziplines.findIndex(({ curve: c }) => c[0] === 0 && c[1] === 0 && c[2] === 896);
  const approach = ziplines.findIndex(({ curve: c }) => c[0] === 0 && c[1] === -2560 && c[2] === 1024);
  if (first) {
    assert.deepEqual([5152, 32074, 32075, 32383, 32724, 5152].map(t => teamsAt(t)[middle]), [-1, -1, 1, -1, 1, -1]);
    assert.deepEqual([1037, 35807, 35808, 39132].map(t => teamsAt(t)[approach]), [0, 0, -1, 1],
      'the destination changes before the starting node');
  } else {
    assert.deepEqual([31666, 31667, 32356, 32741, 32833, 34353, 31666].map(t => teamsAt(t)[middle]), [-1, 0, -1, 0, -1, 1, -1]);
  }
}
