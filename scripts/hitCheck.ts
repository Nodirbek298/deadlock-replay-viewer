import assert from 'node:assert/strict';
import * as THREE from 'three';

import type { HeroTrack, Hit, Objective, Replay, UnitTarget } from '../src/replay/types.ts';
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
  for (const tick of [6, 8.5, 9, 30, 6]) {
    shots.update(tick);
    if (tick < 9) {
      assert.equal(orbs.count, 1);
      orbs.getMatrixAt(0, matrix);
      assert.equal(matrix.elements[12], tick === 6 ? 110 : 120, 'hold the final sample until the collection tick');
    } else {
      assert.equal(orbs.count, 0);
      assert.equal(paths.instanceCount, tick === 9 ? 8 : 0, 'one pickup burst for a split reward');
    }
  }
  const overlay: string[] = [];
  const angles: number[] = [];
  const ctx = {
    canvas: { clientWidth: 800, clientHeight: 600 }, clearRect() { angles.length = overlay.length = 0; },
    arc(_x: number, _y: number, _r: number, a: number, b: number) { angles.push(Math.round((a + b) * 90 / Math.PI)); },
    measureText(text: string) { return { width: text.length * 6 }; },
    fillText(text: string) { overlay.push(text); }, strokeText() {}, moveTo() {}, lineTo() {}, stroke() {},
    beginPath() { overlay.push('hit'); }, fillRect(x: number, y: number, width: number) { overlay.push('bar' + width); },
  } as unknown as CanvasRenderingContext2D;
  const camera = new THREE.OrthographicCamera(-400, 400, 300, -300, -500, 500);
  const draw = createDamageOverlay(battle, ctx, world, camera, () => '#fff');
  for (const tick of [9, 1, 9]) {
    draw(tick, 0, 64);
    assert.deepEqual(overlay, tick === 1 ? [] : ['bar34', 'bar16', '63', '28', 'hit']);
  }
  draw(9, -1, 64);
  assert.deepEqual(overlay, ['63', '63'], 'free camera has no personal hit marker or reward');

  const melee = { tick: 2, attacker: 0, handle: orb.handle, melee: true as const, abilityId: 1, x: 120, y: 0, z: 10 };
  assert.equal(matchImpacts({ ...battle, orbHits: [melee] })[0], strike, 'a melee contact cannot claim a bullet');
  const meleeScene = new THREE.Group();
  const meleeFx = createShots({ ...replay, hits: [], orbHits: [melee] }, meleeScene, () => '#fff');
  const flashes = meleeScene.children[3] as THREE.InstancedMesh;
  for (const tick of [1, 2, 14, 2]) {
    meleeFx.update(tick);
    assert.equal(flashes.count, tick === 2 ? 1 : 0);
    if (tick === 2) {
      flashes.getMatrixAt(0, matrix);
      assert.deepEqual(point.setFromMatrixPosition(matrix).toArray(), [120, 0, 10]);
    }
  }

  const drop = { ...pickup, tick: 2, collector: 1, pickup: 'ground' as const };
  const collected = new THREE.Group();
  const collect = createShots({ ...replay, hits: [], soulAwards: [
    drop, { ...drop, hero: 1 }, { ...pickup, tick: 3, x: 900, y: 1500, z: 50 },
  ] }, collected, () => '#fff');
  const bursts = collected.children[3] as THREE.InstancedMesh;
  for (const tick of [2, 3, 23, 1, 3]) {
    collect.update(tick);
    assert.equal(bursts.count, tick === 2 ? 1 : tick === 3 ? 2 : 0, 'one burst per tick and handle');
    if (!bursts.count) continue;
    bursts.getMatrixAt(bursts.count - 1, matrix);
    assert.deepEqual(point.setFromMatrixPosition(matrix).toArray(), [440, 0, 50], 'collector position stays fixed at payout');
    if (tick === 3) {
      bursts.getMatrixAt(0, matrix);
      assert.equal(matrix.elements[12], 900, 'the next launch uses its own position');
    }
  }
  assert.equal(drop.x, 120, 'drawing a collection preserves the source position');

  collected.rotation.x = -Math.PI / 2;
  collected.updateMatrixWorld();
  const lens = new THREE.PerspectiveCamera(84, 16 / 9, 4, 5000);
  const sparks = (collected.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
  const nearby = (age: number, depth: number, followed = 1) => {
    lens.position.set(440, 50, depth);
    lens.updateMatrixWorld();
    collect.update(drop.tick + age, followed, lens);
    assert.equal(bursts.count, depth > lens.near ? 2 : 1);
    assert.equal(sparks.instanceCount, bursts.count * 8);
    bursts.getMatrixAt(0, matrix);
    assert.equal(matrix.elements[0], 68, 'the distant simultaneous drop keeps its world size');
    if (bursts.count === 1) return 0;
    bursts.getMatrixAt(1, matrix);
    assert.deepEqual(point.setFromMatrixPosition(matrix).toArray(), [440, 0, 50], 'the burst does not follow the camera');
    const radius = matrix.elements[0];
    const projection = lens.projectionMatrix.elements;
    assert.ok(radius > 0 && radius * Math.max(projection[0], projection[5]) / depth <= 0.18);
    for (let i = 8; i < 16; i++) {
      point.fromBufferAttribute(sparks.getAttribute('instanceEnd'), i).applyMatrix4(collected.matrixWorld).project(lens);
      assert.ok(Math.hypot(point.x, point.y) < 0.3 && Math.abs(point.z) <= 1, 'sparks stay close to the burst');
    }
    return radius;
  };
  // Eye-space depths from Shiv's shoulder view, ticks 2136–2141.
  const radii = [117.7, 106.1, 94.8, 83.8, 72.2, 60.9].map((depth, i) => nearby(i + 5, depth));
  assert.ok(radii.every((r, i) => i === 0 || r < radii[i - 1]));
  assert.equal(nearby(8, 83.8, -1), radii[3], 'orbit and shoulder agree from the same point');
  assert.equal(nearby(8, 900, -1), 68);
  assert.equal(nearby(8, 3), 0);
  assert.equal(nearby(8, 83.8), radii[3], 'rewinding restores the same footprint');
  lens.aspect = 0.5;
  lens.zoom = 1.5;
  lens.updateProjectionMatrix();
  assert.ok(nearby(8, 83.8) < radii[3], 'respect zoom and the narrow axis');
  lens.position.set(120, 0, 83.8);
  lens.updateMatrixWorld();
  meleeFx.update(2, -1, lens);
  flashes.getMatrixAt(0, matrix);
  assert.ok(flashes.count === 1 && matrix.elements[0] > 0 && matrix.elements[0] < 34);
  lens.position.z = 3;
  lens.updateMatrixWorld();
  shots.update(6, -1, lens);
  assert.equal(orbs.count, 0, 'an airborne soul in front of the near plane cannot cover the lens');

  const rewards = createDamageOverlay({ ...replay, hits: [], orbHits: [melee], soulAwards: [
    pickup, pickup, { ...pickup, hero: 1 }, { ...pickup, denied: true },
    ...[10, 11, 12, 13].map(tick => ({ ...pickup, tick })),
  ] }, ctx, world, camera, () => '#fff');
  rewards(2, 0, 64);
  assert.deepEqual(overlay, ['hit'], 'a melee strike does not pay souls early');
  for (const tick of [9, 13, 74, 77, 9]) {
    rewards(tick, 0, 64);
    assert.deepEqual(overlay, tick === 9 ? ['Deny 28', '56', 'hit'] : tick === 13 ? ['168', 'Deny 28', 'hit']
      : tick === 74 ? ['168'] : [], 'sum only recorded payouts through this tick and keep denies separate');
  }

  const shield = { ...hit, damage: 0, amount: 33, shield: 92, shieldMax: 125 };
  const protect = createDamageOverlay({ ...replay, heroes: [replay.heroes[0], actor(1, 0)], hits: [],
    absorptions: [shield, { ...shield, tick: 4, amount: 5, shield: 87 },
      { ...shield, tick: 30, shield: undefined, shieldMax: undefined }],
    heals: [{ tick: 3, from: 1, to: 1, amount: 5 }, { tick: 3, from: 0, to: 1, amount: 7 }],
  }, ctx, world, camera, () => '#fff');
  protect(2, 0, 64);
  assert.deepEqual(overlay, ['33 absorbed', 'hit'], 'full block confirms contact without damage');
  protect(3, 0, 64);
  assert.deepEqual(overlay, ['33 absorbed', '+7', 'hit']);
  protect(4, 1, 64);
  assert.deepEqual(overlay, ['5 absorbed', 'Shield 87/125', '+12']);
  const plates = [{ x: 280, bottom: 280, width: 80, height: 24 }];
  protect(4, 1, 64, { nameplates: plates, above: [], below: [], walls: null });
  assert.equal(plates.length, 4);
  for (let i = 1; i < plates.length; i++) {
    assert.ok(plates[i].bottom <= plates[i - 1].bottom - plates[i - 1].height, 'shield and healing clear nearby labels');
  }
  protect(30, 1, 64);
  assert.deepEqual(overlay, ['33 absorbed', '+12'], 'a new block without a shield snapshot clears the old reading');
  for (const tick of [94, 1, 2]) {
    protect(tick, 1, 64);
    assert.deepEqual(overlay, tick === 2 ? ['33 absorbed', 'Shield 92/125'] : []);
  }
  const partial = createDamageOverlay({ ...replay, heroes: [replay.heroes[0], actor(1, 0)],
    absorptions: [{ ...shield, damage: hit.damage, amount: 0.4 }] },
    ctx, world, camera, () => '#fff');
  partial(2, 0, 64);
  assert.deepEqual(overlay, ['20', '<1 absorbed', 'hit'], 'partial block confirms once and keeps health damage separate');

  const victim = actor(1, 0);
  victim.view = Float32Array.of(0, 0, 64, 0, 90, 64);
  const feedback = createDamageOverlay({ ...replay, heroes: [replay.heroes[0], victim], hits: [],
    incoming: [...[0, 1, undefined].map(sourceYaw => ({ ...hit, tick: 0, kind: 'Gun damage' as const, sourceYaw })),
      { ...hit, tick: 0, kind: 'Ability', sourceYaw: 45, periodicAbility: 'ability_afterburn' }],
    absorptions: [{ ...shield, tick: 0, sourceYaw: 90 }, { ...shield, tick: 0, damage: 20, sourceYaw: -90 },
      { ...shield, tick: 0, sourceYaw: -45, periodicAbility: 'ability_afterburn' }],
  }, ctx, world, camera, () => '#fff');
  for (const tick of [0, 4, 26, 0]) {
    feedback(tick, 1, 64);
    assert.deepEqual(angles, tick === 26 ? [] : tick === 4 ? [-90, -1] : [-180, -91],
      'damage bearings rotate with the camera, merge pellets, and expire on seek');
  }
  for (const viewer of [0, -1]) {
    feedback(0, viewer, 64);
    assert.deepEqual(angles, []);
  }
  victim.health[0] = 0;
  feedback(0, 1, 64);
  assert.deepEqual(angles, [], 'no indicators after death');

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
    if (tick === 2) assert.equal(overlay.length, 0);
    else {
      assert.ok(overlay.includes(tick === 3 ? '62' : '84'), 'only count damage through the current tick');
      assert.ok(overlay.includes('hit'), 'a later damage pulse must not cancel a confirmed hit marker');
      assert.deepEqual(overlay.filter((text) => text.startsWith('Neutral')), tick === 6 ? [] : ['Neutral']);
      const [frame, fill] = overlay.filter((text) => text.startsWith('bar')).map((text) => Number(text.slice(3)));
      if (tick !== 6) assert.ok(Math.abs(fill / (frame - 2) - (tick === 3 ? 85 : 63) / camp.states[0].maxHealth) < 0.01, 'the bar shows the remaining health');
    }
  }
  drawCamp(5, 1, 64);
  assert.equal(overlay.length, 0, 'other players do not see this hit confirmation');
  drawCamp(5, -1, 64);
  assert.deepEqual(overlay, ['84'], 'orbit still shows damage without personal feedback');

  const boss: UnitTarget = {
    handle: 18, kind: 'Patron', team: 1, height: 100, until: 80,
    states: [[2, 1000, 1000], [3, 400, 1000], [5, 1, 1000], [8, 12000, 12000], [12, 9000, 12000]]
      .map(([tick, health, maxHealth]) => ({ tick, health, maxHealth, x: -100, y: 0, z: 0 })),
  };
  const patron: Objective = {
    target: boss, kind: 'Patron', team: 1, x: -100, y: 0, z: 0, yaw: 0, spawnTick: 2, destroyedTick: 82,
    phases: [{ tick: 5, phase: 2, aliveState: 1 }, { tick: 8, phase: 1, aliveState: 3 }],
    scales: [{ tick: 6, scale: 0.5 }],
    core: { tick: 7, x: 100, y: 0, z: 20, height: 40 },
  };
  const bossHits = [10, 18, 25, 26].map(tick => ({ ...strike, tick, handle: 18, target: boss, z: tick * 24 }));
  const damageBoss = damageTimeline({ ...replay, hits: [], objectives: [patron], unitHits: bossHits });
  for (const tick of [10, 17, 18, 25, 26, 10]) {
    assert.deepEqual(damageBoss(tick, 0).map(b => b.amount),
      tick === 26 ? [63, 189] : tick === 25 ? [189] : tick === 18 ? [126] : [63], 'sum rapid objective hits only as they occur');
  }
  const towerCamera = new THREE.OrthographicCamera(-400, 400, 300, -300, 4, 5000);
  towerCamera.position.z = 1000;
  towerCamera.updateMatrixWorld();
  const drawBoss = createDamageOverlay({ ...replay, hits: [], objectives: [patron],
    unitHits: [{ ...strike, tick: 12, handle: 18, target: boss }] },
  ctx, new THREE.Group().rotateX(-Math.PI / 2), towerCamera, () => '#fff');
  function objectiveLabel(tick: number, clear: boolean, followed = 0) {
    const nameplates: { x: number; bottom: number; width: number; height: number }[] = [];
    drawBoss(tick, followed, 64, { nameplates, above: [], below: [], walls: (_o, _d, far) => clear ? far : 5 });
    return overlay.filter(txt => txt.includes('Patron')).map(txt => {
      const bar = nameplates.find(p => p.height === 25)!;
      return [txt, Math.round(bar.x), Math.round(bar.bottom)];
    });
  }
  assert.deepEqual(objectiveLabel(1, true), []);
  assert.deepEqual(objectiveLabel(3, false), [], 'the nearby label cannot see through buildings');
  assert.deepEqual(objectiveLabel(3, true), [['Patron', 300, 186]], 'objective damage without a hero hit');
  assert.deepEqual(objectiveLabel(6, true), [['Transforming Patron', 300, 236]]);
  assert.ok(!overlay.some(s => s.startsWith('bar')), 'the transition does not advertise 1 HP');
  assert.deepEqual(objectiveLabel(7, true), [['Transforming Patron', 500, 226]], 'the core is centered above its recorded origin');
  assert.deepEqual(objectiveLabel(8, true), [['Weakened Patron', 500, 226]]);
  assert.deepEqual(objectiveLabel(12, true), [['Weakened Patron', 500, 226]], 'nearby and targeted draw only once');
  assert.deepEqual(objectiveLabel(12, false), [['Weakened Patron', 500, 226]], 'recent hits retain their target');
  assert.deepEqual(objectiveLabel(76, false), [], 'recent feedback expires');
  assert.deepEqual(objectiveLabel(79, true, -1), [], 'orbit omits shoulder bars');
  assert.equal(objectiveLabel(79, true).length, 1);
  assert.deepEqual(objectiveLabel(80, true), [], 'target lifetime can end before recorded destruction');
  assert.deepEqual(objectiveLabel(3, true), [['Patron', 300, 186]], 'rewind restores the original body');

  const npc = { ...camp, handle: 7, until: 6 };
  const drawTargets: number[] = [];
  const previous = globalThis.Image;
  class Portrait { naturalWidth = 32; }
  Object.assign(globalThis, { Image: Portrait });
  try {
    ctx.fillRect = (x: number) => { drawTargets.push(x); };
    ctx.drawImage = () => { drawTargets.push(0); };
    const drawNearby = createDamageOverlay({ ...replay, hits: [], neutrals: [npc] }, ctx, world, camera, () => '#fff');
    const visible = (tick: number, clear: boolean, followed = 0) => {
      drawTargets.length = 0;
      drawNearby(tick, followed, 64, { nameplates: [], above: [], below: [], walls: (_o, _d, far) => clear ? far : 5 });
      return drawTargets[0];
    };
    assert.equal(visible(2, true), undefined, 'the neutral has not spawned');
    const start = visible(3, true);
    assert.equal(visible(4, true), start + 5, 'the bar follows the interpolated target');
    assert.equal(visible(4, false), undefined, 'a wall hides untargeted units');
    assert.equal(visible(4, true, -1), undefined, 'orbit stays clear');
    assert.equal(visible(6, true), undefined, 'do not draw a despawned unit');
    assert.equal(visible(3, true), start, 'rewind restores the prior lifetime');
    const trap = { ...neutral, damage: 20, target: { ...camp, kind: 'Slide Trap' as const, states: [] } };
    const drawTrap = createDamageOverlay({ ...replay, hits: [], unitHits: [trap] }, ctx, world, camera, () => '#fff');
    for (const tick of [3, 67, 2, 3]) {
      drawTargets.length = 0;
      drawTrap(tick, 0, 64);
      assert.equal(drawTargets.length, tick === 3 ? 1 : 0, 'trap hit shows the ability icon without inventing health');
      assert.deepEqual(overlay, tick === 3 ? ['20', 'hit'] : []);
    }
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
