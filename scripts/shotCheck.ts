import assert from 'node:assert/strict';
import * as THREE from 'three';

import { heroModelFixture, replayFixture } from './replayFixture.ts';
import { recordNpcImpact } from '../src/replay/npcShots.ts';
import type { Replay, Shot } from '../src/replay/types.ts';
import { flightAt, flightsOf, matchHits } from '../src/viewer/bullets.ts';
import { createShots } from '../src/viewer/shots.ts';
import { checkTracers, weapons } from './bulletCheck.ts';

function checkReleaseTrail() {
  const ability = 'ability_blood_bomb';
  const pos = new Float32Array([50, 5, 0, 70, 5, 0, 90, 5, 0, 110, 5, 0, 130, 5, 0, 150, 5, 0]);
  const replay = replayFixture({ projectiles: [{ start: 8, team: 0, hero: 0, ability, radius: 5, pos }] });
  const scene = new THREE.Group().rotateX(-Math.PI / 2);
  const hand = new THREE.Bone();
  hand.position.set(10, 5, 0);
  const group = new THREE.Group().add(hand);
  const model = heroModelFixture(4, group);
  model.hand = hand;
  const flight = { x: 0, y: 0, z: 1, age: 0, lead: 0.05, duration: 0.3 };
  const pose = { sample: 0, seconds: 0, pitch: 0, turn: 0, sinceShot: Infinity, sinceCast: 0, sinceDeath: Infinity,
    ability, throw: flight };
  const draw = createShots(replay, scene, () => '#fff', [{ model, group, timeline: { pose } }]);
  scene.add(group);
  const lines = (scene.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
  const orbs = scene.children[1] as THREE.InstancedMesh;
  const seek = (tick: number) => {
    flight.age = (tick - 8) / replay.tickRate;
    draw.update(tick);
    const orb = new THREE.Matrix4();
    if (tick < 8) assert.equal(orbs.count, 0);
    else {
      assert.equal(orbs.count, 1);
      orbs.getMatrixAt(0, orb);
      assert.equal(orb.elements[12], 50 + (tick - 8) * 20, 'preserve the recorded projectile');
    }
    return Array.from({ length: lines.instanceCount }, (_, i) =>
      [lines.getAttribute('instanceStart').getX(i), lines.getAttribute('instanceEnd').getX(i)]);
  };
  assert.deepEqual(seek(7), []);
  assert.deepEqual(seek(8), [[10, 50]], 'start at the wrist');
  const [measured, fading] = seek(9);
  assert.deepEqual(measured, [50, 70]);
  assert.ok(fading[0] > 10 && fading[0] < 50 && fading[1] === 50, 'detach by the next frame');
  assert.ok(seek(12).every(([x]) => x >= 50), 'only measured segments survive');
  assert.deepEqual(seek(8), [[10, 50]], 'same release after rewind');
  hand.position.x = 65;
  assert.deepEqual(seek(8), [], 'a backwards gap is not a release');
  hand.position.x = -100;
  assert.deepEqual(seek(8), [], 'reject a stale wrist transform');
  hand.position.x = 10;
  pos[3] = 350;
  assert.deepEqual(seek(8), [], 'never connect a teleport');
  pos[3] = 70;
  draw.setWalls(() => 12);
  assert.deepEqual(seek(8), [], 'do not bridge solid cover');
  draw.setWalls(null);
  pose.sinceShot = 2 / replay.tickRate;
  assert.deepEqual(seek(8), [], 'never double a fresh muzzle flash');
  pose.sinceShot = 4 / replay.tickRate;
  assert.deepEqual(seek(10).at(-1)?.[0], 50, 'keep the release suppressed after the flash fades');
  pose.sinceShot = Infinity;
  pose.ability = '';
  assert.deepEqual(seek(8), [], 'ignore an unrelated cast');
}

export function checkShotMatching() {
  checkReleaseTrail();
  const shot: Shot = { tick: 0, team: -1, hero: -1, npcHandle: 71, x: 0, y: 0, z: 0, pitch: 0, yaw: 0, maxRange: 700 };
  const contact = { x: 600, y: 0, z: 0 };
  const victim = [600, 0, -64];
  const record = (shots: Shot[], tick = 6, origin = contact, target = victim) =>
    recordNpcImpact(shots, 71, tick, 64, origin, target);
  const npc = { ...shot };
  record([npc]);
  assert.deepEqual(npc.npcImpact, { ...contact, tick: 6 });
  const repeated = { ...npc };
  record([repeated], 6, { ...contact, x: 605 });
  assert.equal(repeated.npcImpact, null, 'two contacts on the same tick are ambiguous');
  const competing = [shot, { ...shot, tick: 1 }];
  record(competing);
  assert.ok(competing.every((s) => !s.npcImpact));
  for (const candidate of [{ ...shot, npcHandle: 72 }, { ...shot, maxRange: 500 }, { ...shot, yaw: 1 }]) {
    record([candidate]);
    assert.equal(candidate.npcImpact, undefined);
  }
  record([shot], 40);
  record([shot], 6, { ...contact, x: NaN });
  record([shot], 6, contact, [10, 20, 30]);
  assert.equal(shot.npcImpact, undefined, 'discard stale, invalid or displaced contacts');

  const replay = replayFixture({ shots: [npc] });
  const gun = { speed: 7000 };
  const at = new THREE.Vector3();
  const [flight] = flightsOf(replay, 0, gun, [], undefined, null);
  assert.deepEqual([3, 6, 9].map((tick) => Math.round(flightAt(flight, Math.min(tick / replay.tickRate, flight.time), at).x)).slice(1), [600, 600],
    'an NPC bullet lands at the recorded contact');
  assert.equal(flight.landings[0].on, 'hero');
  const [covered] = flightsOf(replay, 0, gun, [], undefined, (from) => 180 - from.x);
  assert.equal(Math.round(covered.time * gun.speed), 600, 'the wall does not stop what the demo says has hit');
  const traces: number[] = [];
  const [missed] = flightsOf({ ...replay, shots: [{ ...shot, maxRange: 2500 }] }, 0, gun, [], undefined, (_from, _way, far) => { traces.push(far); return far; });
  assert.equal(Math.round(flightAt(missed, missed.time, at).x), 2500);
  assert.deepEqual(traces.map(Math.round), [2500], 'one trace covers the whole range of the shot');
  const [aimed] = flightsOf(replay, 0, gun, [], new THREE.Vector3(31, 8, 4), null);
  assert.deepEqual(flightAt(aimed, 0, at).toArray(), [31, 8, 4], 'the tracer starts at the muzzle');
  assert.deepEqual(flightAt(aimed, aimed.time, at).toArray().map(Math.round), [600, 0, 0], 'which does not move the recorded contact');

  const hero = { ...shot, hero: 0, npcHandle: undefined, weapon: 32 };
  const impact = { ...contact, weapon: 32, y: 100 };
  const absorbed = { tick: 1, attacker: 0, victim: 1, damage: 0, amount: 50, impact };
  for (const ticksPerSample of [1, 2]) {
    const match = { ...replay, ticksPerSample, shots: [hero], absorptions: [absorbed] };
    assert.equal(matchHits(match, { 32: { speed: 24000 } })[0]?.[0], absorbed, 'immediate shield hits depend only on the tick rate');
    const partial = { ...absorbed, damage: 10 };
    const hit = { ...partial };
    assert.deepEqual(matchHits({ ...match, hits: [hit], absorptions: [partial] }, { 32: { speed: 24000 } })[0], [hit]);
    assert.ok(!matchHits({ ...match, shots: [{ ...hero, maxRange: 500 }] }, { 32: { speed: 24000 } })[0]);
  }
}

export function checkShots(replay: Replay) {
  const { shots, matchId } = replay;
  for (const shot of shots) {
    if (shot.hero < 0) assert.notEqual(shot.npcHandle !== undefined, shot.trooper !== undefined);
    const p = shot.npcImpact;
    if (!p) continue;
    assert.equal(shot.hero, -1);
    assert.ok(p.tick >= shot.tick && p.tick - shot.tick <= replay.tickRate / 2);
    assert.ok(shot.maxRange && Math.hypot(p.x - shot.x, p.y - shot.y, p.z - shot.z) <= shot.maxRange);
  }
  if (matchId !== '149213230' && matchId !== '147726071') return;
  const first = matchId === '149213230';
  const npc = shots.filter(s => s.npcHandle !== undefined);
  const troopers = shots.filter(s => s.trooper !== undefined);
  assert.deepEqual([shots.length, troopers.length, npc.length], first ? [15530, 7152, 255] : [39515, 7397, 3556]);
  assert.deepEqual([troopers.filter(s => s.npcImpact).length, npc.filter(s => s.npcImpact).length],
    first ? [4721, 173] : [5699, 1695]);
  const event = npc.find(s => s.tick === (first ? 9889 : 7781) && s.npcHandle === (first ? 1428838 : 3656908));
  assert.equal(event?.npcImpact?.tick, first ? 9893 : 7785);
  assert.equal(event?.maxRange, 500);
  if (!first) {
    const sentry = npc.find(s => s.tick === 2912 && s.npcHandle === 1084574);
    assert.equal(sentry?.maxRange, 2500);
    assert.equal(sentry?.npcImpact?.tick, 2914);
    assert.equal(npc.find(s => s.tick === 2932 && s.npcHandle === 1084574)?.npcImpact, undefined);
  }
  checkTracers(replay);
  const hits = matchHits(replay, weapons).flatMap((matched) => matched ?? []);
  assert.deepEqual([hits.length, hits.filter(h => h && 'amount' in h).length], first ? [4100, 52] : [16132, 286]);
}

if (import.meta.main) checkShotMatching();
