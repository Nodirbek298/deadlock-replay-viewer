import assert from 'node:assert/strict';
import type { CUserMsg_ParticleManager } from '@deademx/deadlock/proto';
import * as THREE from 'three';

import { abilityId } from '../src/replay/ability.ts';
import { isPulseLaunch, pulseGrenades } from '../src/replay/pulseGrenade.ts';
import { replayEffects } from '../src/replay/timeline.ts';
import type { Replay, Shot } from '../src/replay/types.ts';
import { replaySounds } from '../src/viewer/audio.ts';
import { createShots } from '../src/viewer/shots.ts';
import { replayFixture } from './replayFixture.ts';

const ability = 'citadel_ability_chrono_pulse_grenade';

export function checkPulseEffects() {
  let owner = -1;
  const parser = pulseGrenades(handle => handle === 12 ? owner : -1);
  const create = (index: number, particleNameIndex: bigint, entityHandle?: number) =>
    parser.record({ index, createParticle: { particleNameIndex, entityHandle } } as CUserMsg_ParticleManager);
  const point = (index: number, controlPoint: number, x: number, y: number, z: number) =>
    parser.record({ index, updateParticleTransform: { controlPoint, position: { x, y, z } } } as CUserMsg_ParticleManager);
  const pulse = (index: number, radius: number) => {
    create(index, 2410319379346819562n);
    point(index, 0, 100, 0, 0);
    point(index, 1, radius, radius, radius);
  };
  function sample(tick: number, radius: number) {
    create(1, 14657815735139113432n, 12);
    point(1, 1, radius, 0.8, 3.2);
    pulse(2, radius);
    parser.sample(tick, 64);
  }
  sample(1, 30);
  owner = 0;
  pulse(3, 30);
  sample(2, 30);
  sample(3, Infinity);
  assert.equal(parser.fields.length, 0, 'orphaned, ambiguous and malformed pulses are ignored');
  const shot: Shot = { tick: 4, hero: 0, team: 0, weapon: abilityId(ability), x: 0, y: 0, z: 40, yaw: 0, pitch: 0 };
  parser.fire(shot);
  sample(24, 30);
  owner = -1;
  sample(76, 40);
  const replay = replayFixture({ shots: [shot], pulseFields: parser.fields });
  const field = parser.fields[0];
  assert.deepEqual(replayEffects(replay), [field]);
  assert.deepEqual([field.launch, field.from, field.end, field.pulses.length], [shot, 0, 77, 2]);
  const listener = { x: 0, y: 0, z: 0, rightX: 1, rightY: 0 };
  assert.equal(replaySounds(replay, 0, 3, 4, listener).size, 0, 'no gunshot on launch');
  assert.ok(replaySounds(replay, 0, 23, 24, listener).get('pulse')!.pan > 0);
  assert.equal(replaySounds(replay, 0, 24, 25, listener).size, 0);
  const scene = new THREE.Group();
  const draw = createShots(replay, scene, () => '#fff');
  const [lines, orbs, rings] = scene.children as THREE.InstancedMesh[];
  const geometry = lines.geometry as THREE.InstancedBufferGeometry;
  draw.update(14);
  assert.equal(orbs.count, 1);
  assert.deepEqual([...orbs.instanceMatrix.array.slice(12, 15)], [50, 0, 30]);
  for (const tick of [24, 76, 120, 76, 24]) {
    draw.update(tick);
    assert.equal(rings.count, tick === 120 ? 0 : 1);
    if (rings.count) assert.equal(geometry.getAttribute('instanceStart').getX(0), tick === 24 ? 130 : 140);
    else assert.equal(geometry.instanceCount, 0);
  }
  shot.yaw = 90;
  const bounce = new THREE.Group();
  createShots(replay, bounce, () => '#fff').update(5);
  assert.equal((bounce.children[1] as THREE.InstancedMesh).count, 0, 'do not interpolate across a deflection');
}

export function checkPulses(replay: Replay) {
  const first = replay.matchId === '149213230';
  if (!first && replay.matchId !== '147726071') return;
  const fields = replay.pulseFields!;
  const times = new Set(fields.flatMap(f => f.pulses.map(p => p.tick)));
  assert.deepEqual([fields.length, times.size], first ? [21, 84] : [49, 280]);
  assert.deepEqual(fields.map(f => f.launch), replay.shots.filter(isPulseLaunch));
  assert.ok(fields.every(f => f.from === f.launch?.hero && f.tick >= f.launch.tick && f.end === f.pulses.at(-1)!.tick + 1));
  assert.ok(replay.incoming!.filter(hit => hit.ability === ability).every(hit => times.has(hit.tick)));
  assert.deepEqual(replayEffects(replay).filter(e => e.ability === ability && e.to === undefined), fields);
}
