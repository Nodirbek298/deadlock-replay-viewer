import assert from 'node:assert/strict';
import * as THREE from 'three';

import type { HeroTrack, Hit, Replay } from '../src/replay/types.ts';
import { createDamageOverlay, damageTimeline } from '../src/viewer/damage.ts';
import { createShots, matchImpacts } from '../src/viewer/shots.ts';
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
  const impact = { weapon: 1, x: 120, y: 0, z: 0 };
  const strike = { ...impact, tick: 2, attacker: 0, handle: 9, damage: 63, impact };
  const orb = { handle: 19, team: 0, ground: false, start: 1, pos: Float32Array.of(100, 0, 0, 120, 0, 0) };
  const pickup = { ...impact, tick: 9, hero: 0, handle: orb.handle, amount: 28, pickup: 'orb' as const };
  const battle: Replay = {
    ...replay, hits: [], unitHits: [strike, { ...strike, attacker: 1 }, { ...strike, tick: 37, damage: 64 }],
    units: [{ handle: 9, start: 0, team: 1, dormantTick: 16, maxHealth: 300, health: Uint16Array.of(300, 150), pos: new Int16Array(8) }],
    shots: [{ tick: 1, hero: 0, team: 0, weapon: 1, x: 0, y: 0, z: 0, pitch: 0, yaw: 0 }],
    soulOrbs: [orb], soulAwards: [pickup, { ...pickup, hero: 1, amount: 27 }],
  };
  const orbHit = { tick: 2, attacker: 0, handle: orb.handle, impact };
  assert.equal(matchImpacts(battle)[0], strike);
  assert.equal(matchImpacts({ ...battle, unitHits: [], orbHits: [orbHit] })[0], orbHit);
  assert.equal(matchImpacts({ ...battle, orbHits: [orbHit] })[0], null, 'competing endpoints stay ambiguous');
  const instant = new THREE.Group();
  createShots({ ...battle, unitHits: [], orbHits: [{ ...orbHit, tick: 1 }] }, instant, () => '#fff').update(1);
  const tracer = (instant.children[0] as THREE.Mesh).geometry.getAttribute('instanceEnd');
  assert.equal(tracer.getX(0), impact.x, 'a same-tick shot has already reached the soul');
  const at = damageTimeline(battle);
  assert.deepEqual(at(38, 0).map(n => n.amount), [64, 63], 'exclude other shooters on the same target');
  assert.deepEqual(at(1, 0), []);
  assert.deepEqual(at(66, 0).map(n => n.amount), [64]);

  const fx = new THREE.Group();
  const shots = createShots(battle, fx, () => '#fff');
  const orbs = fx.children[1] as THREE.InstancedMesh;
  const paths = (fx.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
  const matrix = new THREE.Matrix4();
  for (const tick of [6, 9, 30, 6]) {
    shots.update(tick);
    if (tick === 6) {
      assert.equal(orbs.count, 1);
      orbs.getMatrixAt(0, matrix);
      assert.equal(matrix.elements[12], 110, 'orb follows its recorded path across seeks');
    } else {
      assert.equal(orbs.count, 0);
      assert.equal(paths.instanceCount, tick === 9 ? 8 : 0, 'one pickup burst for a split reward');
    }
  }
  const overlay: string[] = [];
  const ctx = {
    canvas: { clientWidth: 800, clientHeight: 600 }, clearRect() { overlay.length = 0; },
    measureText(text: string) { return { width: text.length * 6 }; },
    fillText(text: string) { overlay.push(text); }, strokeText() {}, moveTo() {}, lineTo() {}, stroke() {},
    beginPath() { overlay.push('hit'); }, fillRect(x: number, y: number, width: number) { overlay.push('bar' + width); },
  } as unknown as CanvasRenderingContext2D;
  const camera = new THREE.OrthographicCamera(-400, 400, 300, -300, -500, 500);
  const draw = createDamageOverlay(battle, ctx, world, camera, () => '#fff');
  for (const tick of [9, 1, 9]) {
    draw(tick, 0, 64);
    assert.deepEqual(overlay, tick === 1 ? [] : ['bar34', 'bar16', '63', 'hit', '+$28']);
  }
  draw(9, -1, 64);
  assert.deepEqual(overlay, ['63', '63'], 'free camera has no personal hit marker or reward');

  const camp = {
    kind: 'Neutral' as const, team: -1, height: 48,
    states: [
      { tick: 3, health: 85, maxHealth: 147, x: 120, y: 0, z: 0 },
      { tick: 5, health: 63, maxHealth: 147, x: 130, y: 0, z: 0 },
      { tick: 6, health: 0, maxHealth: 147, x: 130, y: 0, z: 0 },
    ],
  };
  const neutral = { ...strike, tick: 3, target: camp, damage: 62 };
  const drawCamp = createDamageOverlay({
    ...replay, hits: [], unitHits: [neutral, { ...neutral, tick: 5, impact: undefined, damage: 22 }],
  }, ctx, world, camera, () => '#fff');
  for (const tick of [3, 5, 6, 2, 3, 5]) {
    drawCamp(tick, 0, 64);
    if (tick === 2) assert.deepEqual(overlay, []);
    else {
      assert.ok(overlay.includes(tick === 3 ? '62' : '84'), 'only count damage through the current tick');
      assert.ok(overlay.includes('hit'), 'a later damage pulse must not cancel a confirmed hit marker');
      assert.deepEqual(overlay.filter((text) => text.startsWith('Neutral')), tick === 6 ? [] : [tick === 3 ? 'Neutral 85' : 'Neutral 63']);
    }
  }
  drawCamp(5, 1, 64);
  assert.deepEqual(overlay, [], 'other players do not see this hit confirmation');
  drawCamp(5, -1, 64);
  assert.deepEqual(overlay, ['84'], 'orbit still shows damage without personal feedback');

  const npc = { ...camp, handle: 7, until: 6 };
  const drawTargets: number[] = [];
  const previous = globalThis.Image;
  class Portrait { naturalWidth = 32; }
  Object.assign(globalThis, { Image: Portrait });
  try {
    ctx.drawImage = (_icon: CanvasImageSource, x: number) => { drawTargets.push(x); };
    const drawNearby = createDamageOverlay({ ...replay, hits: [], neutrals: [npc] }, ctx, world, camera, () => '#fff');
    const visible = (tick: number, clear: boolean, followed = 0) => {
      drawTargets.length = 0;
      drawNearby(tick, followed, 64, { nameplates: [], above: [], below: [], walls: (_o, _d, far) => clear ? far : 5 });
      return drawTargets[0];
    };
    assert.equal(visible(2, true), undefined, 'the neutral has not spawned');
    const start = visible(3, true);
    assert.equal(visible(4, true), start + 5, 'the icon follows the interpolated target');
    assert.equal(visible(4, false), undefined, 'a wall hides untargeted units');
    assert.equal(visible(4, true, -1), undefined, 'orbit stays clear');
    assert.equal(visible(6, true), undefined, 'do not draw a despawned unit');
    assert.equal(visible(3, true), start, 'rewind restores the prior lifetime');
  } finally {
    if (previous) globalThis.Image = previous;
    else Reflect.deleteProperty(globalThis, 'Image');
  }

  const linkWorld = new THREE.Group();
  const linked = createHits({
    ...replay, hits: [{ ...hit, tick: 15, beam: 'drain' }],
    links: [
      { tick: 4, end: 16, from: 0, to: 1, ability: 'ability_life_drain' },
      { tick: 50, end: 900, from: 0, to: 1, ability: 'citadel_ability_tangotether' },
    ],
  }, linkWorld, actors, () => '#fff');
  const beamLines = (linkWorld.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
  for (const tick of [3, 4, 15, 16, 49, 50, 895, 900, 15, 4]) {
    actors[1].group.position.x = 200 + tick;
    linked.update(tick, 64);
    const active = (tick >= 4 && tick < 16) || (tick >= 50 && tick < 900);
    assert.equal(beamLines.instanceCount, active ? 48 : 0, 'recorded links start before damage and stop without duplicate pulses');
    if (active) assert.equal(beamLines.getAttribute('instanceEnd').getX(47), 200 + tick);
  }

  hit.beam = 'drain';
  for (const x of [200, 450]) {
    actors[1].group.position.x = x;
    hits.update(4, 64);
    assert.equal(end.getX(lines.instanceCount - 1), x, 'a live beam stays attached to the victim');
  }
}
