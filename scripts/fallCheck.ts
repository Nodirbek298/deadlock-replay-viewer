import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';

import { createRagdoll } from '../src/animation/ragdoll.ts';
import type { RagdollData } from '../src/animation/ragdoll.ts';
import { alignTurns } from '../src/replay/turns.ts';
import { MANTLE, ON_GROUND } from '../src/replay/types.ts';
import { staysGrounded } from '../src/viewer/heroModel.ts';
import { createSolid } from '../src/viewer/walls.ts';

/** Bodies come to rest on the map below them, alike each time, and turns and rings leave out what lasts a moment. */
export async function checkFalls() {
  const data: RagdollData = JSON.parse(await readFile(new URL('../public/game/ragdolls/12.json', import.meta.url), 'utf8'));
  const count = data.parts.length;
  const tile = (x: number, y: number, size: number, tall: number) => {
    const box = new THREE.BoxGeometry(size, tall, size).translate(x, y - tall / 2, 0);
    box.deleteAttribute('normal').deleteAttribute('uv');
    return box;
  };
  const ground = [tile(0, 300, 200, 8), tile(300, 0, 400, 40)];
  // A triangle without a surface, of which the map has many.
  ground[1].setIndex([...ground[1].index!.array, 0, 0, 1]);
  // Laid out along the joints from the hips, since the file has no pose of its own.
  const poses = data.parts.map(() => new THREE.Matrix4().makeTranslation(0, 340, 0));
  for (const { a, b, from, to } of data.joints) {
    const frame = ([x, y, z, ...turn]: number[]) => new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().fromArray(turn)).setPosition(x, y, z);
    poses[b].copy(poses[a]).multiply(frame(from)).multiply(frame(to).invert());
  }
  const now = new Float32Array(count * 16), before = new Float32Array(count * 16);
  const run = (speed: number, push = new THREE.Vector3()) => {
    const ragdoll = createRagdoll(data);
    poses.forEach((pose, i) => {
      pose.toArray(now, i * 16);
      new THREE.Matrix4().makeTranslation(-speed / 10, 0, 0).multiply(pose).toArray(before, i * 16);
    });
    ragdoll.start(now, before, push, createSolid(ground), 0);
    const at = (seconds: number) => {
      const out = new Float32Array(count * 7 + 1);
      ragdoll.at(seconds, out);
      assert.ok(out.every(Number.isFinite), 'bodies stay whole');
      return out;
    };
    return at;
  };
  const still = run(0), thrown = run(400);
  const low = (out: Float32Array) => out[count * 7];
  assert.ok(Math.abs(low(still(4)) - 300) < 5, `a body without speed stays on its ledge, at ${low(still(4))}`);
  assert.ok(Math.abs(low(thrown(4))) < 5, `and one that ran on lies below it, at ${low(thrown(4))}`);
  assert.deepEqual(run(400)(4), thrown(4), 'the same death always falls alike');
  const pushed = run(400, new THREE.Vector3(-30, 0, 0));
  assert.ok(pushed(0.2)[0] < pushed(0)[0], 'a push takes the place of the speed');

  const board = createSolid([tile(0, 0, 200, 8)]);
  board.around(new THREE.Box3(new THREE.Vector3(-20, -20, -20), new THREE.Vector3(20, 20, 20)));
  for (const y of [1, -2]) {
    const rests: number[] = [];
    board.rests(new THREE.Vector3(-5, y, 1), new THREE.Vector3(5, y, 1), 5, 1, rests);
    assert.ok(rests.length && rests.every((value, i) => i % 7 !== 4 || value === 1), 'a limb sunk into a board comes out at the top');
  }

  // Dead until 3, and moved again at 20.
  const yaws = Array.from({ length: 30 }, (_, i) => i < 3 ? 0 : i < 4 ? 40 : i < 8 ? 170 : i < 21 ? 90 : i < 25 ? 200 : 300);
  const pos = yaws.flatMap((_, i) => [i < 3 ? 0 : i < 20 ? 5000 : 9000, 0, 0]);
  alignTurns(yaws, 1, 1, 0, pos, yaws.map((_, i) => Number(i >= 3)), 125);
  assert.deepEqual(yaws, yaws.map((_, i) => i < 3 ? 0 : i < 20 ? 90 : i < 25 ? 200 : 300), 'turns come along with a respawn and a teleport, and no others move');

  const on = ON_GROUND;
  const moves = [0, 0, 0, 0, 0, 0, on, on, 0, 0, on, on, on, on, on, 0, on, on, on | MANTLE, on];
  assert.deepEqual(moves.map((_, i) => staysGrounded(moves, i)), moves.map((_, i) => i >= 14), 'neither hops nor steps turn it');
  const launch = [on, on, on, on, on, 0, 0, 0, 0, 0, on, on, on, on, on];
  for (const i of [4, 5, 6, 7, 8, 9, 10, 13, 14, 7, 5, 4]) {
    assert.equal(staysGrounded(launch, i), i < 5 || i >= 14, 'hide the ring from takeoff until a settled landing');
  }
}
