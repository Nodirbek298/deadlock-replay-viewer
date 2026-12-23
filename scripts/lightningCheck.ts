import assert from 'node:assert/strict';

import * as THREE from 'three';
import { createShots } from '../src/viewer/shots.ts';
import { createHits } from '../src/viewer/hits.ts';
import type { Replay } from '../src/replay/types.ts';

export function checkLightningEffects() {
  const group = new THREE.Group();
  const ball = {
    team: 1, ability: 'citadel_ability_lightning_ball', radius: 200, start: 5, pos: Float32Array.of(10, 0, 0, 20, 0, 0),
    pulses: [
      { tick: 6, from: [10, 0, 0], to: [355, 10, 0], damage: 7, absorbed: 0 },
      { tick: 7, from: [20, 0, 0], to: [0, 120, 0], damage: 0, absorbed: 9 },
    ],
  };
  const replay = { tickRate: 64, ticksPerSample: 1, heroes: [], shots: [], hits: [], projectiles: [ball],
    unitHits: [{ tick: 6, projectilePulse: true, x: 355, y: 10, z: 0 }] } as unknown as Replay;
  const draw = createShots(replay, group, () => '#fff');
  const lines = (group.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
  const [, orbs, impacts] = group.children as THREE.InstancedMesh[];
  const trace = (tick: number) => {
    draw.update(tick);
    return lines.getAttribute('instanceStart').array.slice(0, lines.instanceCount * 6);
  };
  assert.ok(!trace(5.8).includes(355));
  const hit = trace(6);
  assert.equal(hit[0], 10, 'the bolt starts at the recorded damage source before movement');
  assert.ok(hit.includes(355), 'damage can reach past the particle radius');
  trace(6.9);
  assert.equal(orbs.count, 1);
  const last = trace(7);
  assert.ok(last.includes(120) && last.includes(355), 'removal tick can still carry a pulse');
  assert.equal(orbs.count + impacts.count, 0, 'no explosion on removal');
  assert.equal(trace(14).length, 0);
  assert.deepEqual(trace(6), hit);
  const other = new THREE.Group();
  createHits(replay, other, [], () => '#fff').update(6, 64);
  assert.equal(((other.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry).instanceCount, 0);
}

export function checkLightning(replay: Replay) {
  const balls = replay.projectiles.filter(p => p.ability === 'citadel_ability_lightning_ball');
  assert.ok(replay.projectiles.every(p => !p.pulses || p.ability === 'citadel_ability_lightning_ball'));
  const pulses = balls.flatMap(p => p.pulses ?? []);
  for (const projectile of balls) {
    const start = projectile.start * replay.ticksPerSample;
    const end = start + projectile.pos.length / 3 * replay.ticksPerSample;
    let previous = start;
    for (const pulse of projectile.pulses ?? []) {
      assert.ok(pulse.tick >= previous && pulse.tick <= end);
      assert.ok([...pulse.from, ...pulse.to, pulse.damage, pulse.absorbed].every(Number.isFinite));
      assert.ok(pulse.damage >= 0 && pulse.absorbed >= 0);
      if (replay.matchId === '149213230') {
        const offset = (pulse.tick - start - 1) * 3;
        assert.ok(pulse.from.every((v, axis) => v === projectile.pos[offset + axis]), 'source precedes entity update');
      }
      previous = pulse.tick;
    }
  }
  if (replay.matchId === '147726071') assert.equal(pulses.length, 0);
  if (replay.matchId !== '149213230') return;
  assert.deepEqual([balls.length, pulses.length], [29, 1462]);
  assert.ok(balls.every(ball => ball.hero !== undefined && replay.heroes[ball.hero].heroId === 2));
  assert.deepEqual(balls.map(p => p.start), replay.casts.filter(c => c.ability === 'citadel_ability_lightning_ball').map(c => c.tick));
  assert.ok(balls.every(p => p.pos.length / 3 === (p.start < 22968 ? 320 : 384)));
  assert.deepEqual([...new Set(balls.map(p => Math.round(p.radius)))], [167, 201, 284]);
  assert.deepEqual(pulses[0], {
    tick: 2565, from: [-7903.875, -364.15625, 161.625], to: [-8016.40625, -488.78125, 184], damage: 8, absorbed: 0,
  });
  assert.deepEqual(pulses.find(p => p.tick === 21709)?.to, [-7824, 1808, 288.5711364746094], 'neutral contact');
  assert.equal(pulses.reduce((sum, p) => sum + p.damage, 0), 16376);
  assert.equal(pulses.filter(p => !p.damage && !p.absorbed).length, 78);
  assert.deepEqual(pulses.filter(p => p.absorbed).map(p => p.tick), [22993, 22999, 23006, 23012]);
  const last = balls.find(p => p.start === 45430)!;
  assert.equal(last.pulses!.at(-1)?.tick, 45814, 'the final pulse shares the removal tick');
  assert.equal(last.pulses!.at(-1)?.damage, 20);
}
