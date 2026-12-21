import assert from 'node:assert/strict';
import * as THREE from 'three';

import type { HeroTrack, Hit, Replay } from '../src/replay/types.ts';
import { createHits, hitPosition } from '../src/viewer/hits.ts';

export function checkHits() {
  const actor = (team: number, x: number): HeroTrack => ({
    team, player: '', hero: '', heroId: 1,
    pos: Float32Array.of(x, 0, 0, x + 80, 0, 0), ang: new Float32Array(4), motion: new Float32Array(8),
    health: Uint16Array.of(100, 100), maxHealth: Uint16Array.of(100, 100), moves: new Uint16Array(2), souls: new Uint32Array(2),
  });
  const hit: Hit = { tick: 2, attacker: 0, victim: 1, damage: 20 };
  const replay: Replay = {
    tickRate: 64, ticksPerSample: 4, sampleCount: 2, unitStride: 2, clock: new Float32Array(2),
    heroes: [actor(0, 0), actor(1, 400)], hits: [hit], kills: [], casts: [], objectives: [], shots: [],
    ziplines: [], units: [], projectiles: [],
  };
  const actors = replay.heroes.map(() => ({ group: new THREE.Group(), model: null }));
  const world = new THREE.Group();
  const hits = createHits(replay, world, actors, () => '#fff');
  const lines = (world.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
  const start = lines.getAttribute('instanceStart');
  const end = lines.getAttribute('instanceEnd');
  const point = new THREE.Vector3();
  hits.update(3, 64);
  assert.equal(end.getX(0), 440, 'missing impact uses victim at the fractional hit sample');
  assert.ok(start.getX(0) < 440 && start.getX(0) >= 392, 'directional mark stays local to contact');
  hit.impact = { weapon: 1, x: 1100, y: 0, z: 0 };
  assert.equal(hitPosition(replay, hit, 64, point).x, 440, 'reject distant damage origins');
  hit.impact = { weapon: 1, x: 421, y: 12, z: 51 };
  for (const tick of [2, 9, 24, 3]) {
    actors[0].group.position.set(100 + tick, 30, 0);
    actors[1].group.position.set(600 + tick, -90, 0);
    hits.update(tick, 64);
    if (tick === 24) assert.equal(lines.instanceCount, 0);
    else {
      assert.equal(lines.instanceCount, 1);
      assert.deepEqual(point.fromBufferAttribute(end, 0).toArray(), [421, 12, 51]);
    }
  }
  hit.beam = 'drain';
  for (const x of [200, 450]) {
    actors[1].group.position.x = x;
    hits.update(4, 64);
    assert.equal(end.getX(lines.instanceCount - 1), x, 'a live beam stays attached to the victim');
  }
}
