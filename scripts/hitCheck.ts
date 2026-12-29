import assert from 'node:assert/strict';
import * as THREE from 'three';

import type { HeroTrack, Hit, Objective, Replay, UnitTarget } from '../src/replay/types.ts';
import { createDamageOverlay, damageTimeline, pointInSight } from '../src/viewer/damage.ts';
import type { LabelBox } from '../src/viewer/damage.ts';
import { matchHits } from '../src/viewer/bullets.ts';
import { createShots } from '../src/viewer/shots.ts';
import { hitPosition } from '../src/viewer/hits.ts';
import { createTrooperBars } from '../src/viewer/trooperBars.ts';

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
  const point = new THREE.Vector3();
  assert.equal(hitPosition(replay, hit, 64, point).x, 440, 'missing impact uses victim at the fractional hit sample');
  hit.impact = { weapon: 1, x: 1100, y: 0, z: 0 };
  assert.equal(hitPosition(replay, hit, 64, point).x, 440, 'reject distant damage origins');
  hit.impact = { weapon: 1, x: 421, y: 12, z: 51 };
  assert.deepEqual(hitPosition(replay, hit, 64, point).toArray(), [421, 12, 51]);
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
  const gun = { 1: { speed: 5000 } };
  assert.deepEqual(matchHits(battle, gun)[0], [strike]);
  assert.deepEqual(matchHits({ ...battle, unitHits: [], orbHits: [orbHit] }, gun)[0], [orbHit]);
  assert.deepEqual(matchHits({ ...battle, orbHits: [orbHit] }, gun)[0], [strike, orbHit], 'pellets of one shot can land on both');
  const instant = { ...orbHit, tick: 1 };
  assert.deepEqual(matchHits({ ...battle, unitHits: [], orbHits: [instant] }, gun)[0], [instant], 'a shot can reach the soul on its own tick');
  const at = damageTimeline(battle);
  assert.deepEqual(at(38, 0).map(n => n.amount), [64, 63], 'exclude other shooters on the same target');
  assert.deepEqual(at(1, 0), []);
  assert.deepEqual(at(66, 0).map(n => n.amount), [64]);

  const fx = new THREE.Group();
  const shots = createShots(battle, fx, () => '#fff');
  const paths = (fx.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
  const orbs = fx.children[1] as THREE.InstancedMesh;
  const matrix = new THREE.Matrix4();
  for (const tick of [6, 8.5, 9, 30, 137, 6]) {
    shots.update(tick);
    if (tick < 9) {
      assert.equal(orbs.count, 1);
      orbs.getMatrixAt(0, matrix);
      assert.equal(matrix.elements[12], tick === 6 ? 110 : 120, 'hold the final sample until the collection tick');
    } else {
      assert.equal(orbs.count, 0);
      assert.equal(paths.instanceCount, 0, 'the pickup itself plays from the recorded effect');
    }
  }
  const overlay: string[] = [];
  const places = new Map<string, { x: number; y: number }>();
  const angles: number[] = [];
  let origin = { x: 0, y: 0 }, zoom = 1, textSize = 0;
  const ctx = {
    canvas: { clientWidth: 800, clientHeight: 600 }, clearRect() { angles.length = overlay.length = 0; places.clear(); },
    arc(_x: number, _y: number, _r: number, a: number, b: number) { angles.push(Math.round((a + b) * 90 / Math.PI)); },
    measureText(text: string) {
      const width = text.length * 6;
      return { width, actualBoundingBoxLeft: width / 2 + 3, actualBoundingBoxRight: width / 2 };
    },
    save() {}, restore() { origin = { x: 0, y: 0 }; zoom = 1; },
    translate(x: number, y: number) { origin = { x, y }; }, scale(x: number) { zoom = x; },
    fillText(this: CanvasRenderingContext2D, text: string, x: number, y: number) {
      overlay.push(text);
      places.set(text, { x: origin.x + x * zoom, y: origin.y + y * zoom });
      textSize = parseFloat(this.font.split(' ')[1]) * zoom;
    },
    strokeText() {}, moveTo() {}, lineTo() {}, stroke() {}, beginPath() { overlay.push('hit'); },
  } as unknown as CanvasRenderingContext2D;
  const camera = new THREE.OrthographicCamera(-400, 400, 300, -300, -500, 500);
  const draw = createDamageOverlay(battle, ctx, world, camera, () => '#fff');
  for (const tick of [9, 1, 9]) {
    draw(tick, 0, 64);
    assert.deepEqual(overlay, tick === 1 ? [] : ['63', '28', 'hit']);
  }
  const early = places.get('63')!;
  assert.ok(early.x > 400 && early.x < 440, 'a bullet number stands to the right of the unit it hit');
  assert.ok(Math.abs(places.get('28')!.x - 520) < 1, 'souls show over the place they came from');
  const bars = createTrooperBars();
  world.add(bars.mesh);
  bars.add(new THREE.Vector3(early.x - 415, 300 - early.y - 2.5, 0), 0.2, 1);
  bars.add(new THREE.Vector3(500, 0, 0), 1, 0);
  bars.flush();
  const boxes: LabelBox[] = [];
  bars.reserve(camera, 800, 600, boxes);
  assert.equal(boxes.length, 1);
  assert.ok(Math.abs(boxes[0].left - early.x + 2) < 0.001 && Math.abs(boxes[0].top - early.y + 7.5) < 0.001);
  draw(9, 0, 64, boxes);
  assert.ok(places.get('63')!.x - ctx.measureText('63').width / 2 > boxes[0].right, 'damage clears a low trooper health bar');
  assert.ok(Math.abs(places.get('63')!.y - 300) < 16, 'the number fits beside the bar and reticle without switching rows');
  bars.clear();
  bars.flush();
  boxes.length = 0;
  bars.reserve(camera, 800, 600, boxes);
  draw(9, 0, 64, boxes);
  assert.deepEqual(places.get('63'), early, 'no stale reservation when the bar is gone');
  const perspective = new THREE.PerspectiveCamera(90, 390 / 844, 1, 2000);
  bars.add(new THREE.Vector3(0, 0, -211), 1, 1);
  bars.add(new THREE.Vector3(0, 0, 211), 1, 0);
  bars.flush();
  bars.reserve(perspective, 390, 844, boxes);
  assert.equal(boxes.length, 1);
  assert.ok(Math.abs(boxes[0].right - 229) < 0.001 && Math.abs(boxes[0].bottom - 432) < 0.001);
  world.remove(bars.mesh);
  draw(20, 0, 64);
  assert.ok(places.get('63')!.y < early.y, 'numbers rise');
  assert.ok(Math.abs(places.get('63')!.x - early.x) < 4, 'the number stays over the last position when a trooper goes dormant');
  const moving = { ...battle.units[0], dormantTick: undefined, deathTick: 16, pos: Int16Array.of(0, 0, 0, 0, 80, 0, 0, 0) };
  const finish = createDamageOverlay({ ...battle, units: [moving], unitHits: [strike, { ...strike, tick: 16, damage: 65 }] },
    ctx, world, camera, () => '#fff');
  for (const tick of [16, 2, 20]) {
    finish(tick, 0, 64);
    const x = places.get('63')!.x;
    assert.ok(Math.abs(x - early.x - (tick === 2 ? 20 : 80)) < 4, 'follow the struck trooper through death and rewind');
    if (tick >= 16) assert.ok(Math.abs(places.get('65')!.x - x) < 6, 'a killing blow belongs over the same trooper');
  }
  const centered = createDamageOverlay({ ...replay, hits: [], unitHits: [{ ...strike, x: 0, type: 'spirit' }],
    soulAwards: [{ ...pickup, x: 0 }] }, ctx, world, camera, () => '#fff');
  for (const tick of [9, 1, 2, 9]) {
    centered(tick, 0, 64);
    if (tick === 1) assert.deepEqual(overlay, []);
    else {
      assert.ok(overlay.includes('hit') && places.has('63'));
      if (tick === 9) assert.ok(places.has('28'));
      for (const { x, y } of places.values()) {
        assert.ok(Math.max(Math.abs(x - 400), Math.abs(y - 300)) >= 20, 'keep the marker clear of damage and souls');
      }
    }
  }
  centered(2, -1, 64);
  assert.equal(places.get('63')!.y, 300, 'orbit has no crosshair to avoid');

  const rapid = createDamageOverlay({ ...battle, unitHits: [strike, { ...strike, tick: 4, damage: 21 }, { ...strike, tick: 6, damage: 22 }] },
    ctx, world, camera, () => '#fff');
  for (const tick of [9, 2, 9]) {
    rapid(tick, 0, 64);
    if (tick === 2) assert.ok(Math.abs(places.get('63')!.y - early.y) < 4);
    else {
      assert.ok(places.get('22')!.y - places.get('63')!.y >= 8, 'rapid hits on a trooper stay readable');
      assert.ok(places.get('21')!.x - places.get('22')!.x > 18, 'successive bullets alternate columns');
    }
  }
  const volley = createDamageOverlay({ ...replay, heroes: [actor(0, 0), actor(1, 0)], hits: [
    hit, { ...hit, type: 'spirit', damage: 3 }, { ...hit, tick: 4, damage: 11 }, { ...hit, tick: 4, type: 'spirit', damage: 4 },
  ] }, ctx, world, camera, () => '#fff');
  for (const tick of [9, 2, 9]) {
    volley(tick, 0, 64);
    assert.ok(textSize >= 9, 'distant hits stay readable on small screens');
    if (tick === 2) assert.deepEqual(overlay, ['3', '20', 'hit']);
    else {
      assert.ok(places.get('11')!.x - places.get('20')!.x >= 16, 'rapid gun hits spread right');
      assert.ok(places.get('3')!.x - places.get('4')!.x >= 16, 'rapid spirit hits spread left');
    }
  }
  const adjacent = createDamageOverlay({ ...battle, units: [...battle.units, { ...battle.units[0], handle: 10 }],
    unitHits: [strike, { ...strike, handle: 10, damage: 17 }] }, ctx, world, camera, () => '#fff');
  adjacent(9, 0, 64);
  assert.ok(Math.abs(places.get('17')!.y - places.get('63')!.y) >= 8, 'hits on adjacent troopers stay separate at the same screen position');
  for (const tick of [9, 1, 9]) {
    adjacent(tick, -1, 64);
    if (tick === 1) assert.deepEqual(overlay, []);
    else {
      assert.deepEqual(overlay, ['17', '63'], 'orbit keeps both hits without a personal marker');
      assert.ok(Math.abs(places.get('17')!.y - places.get('63')!.y) >= 14, 'simultaneous hits in orbit use separate rows');
    }
  }
  adjacent(9, -1, 64, [{ left: 488, right: 583, top: 262, bottom: 302 }]);
  for (const { y } of places.values()) assert.ok(y <= 255 || y >= 309, 'orbit damage clears the hero name and cast');
  draw(40, 0, 64);
  assert.deepEqual(overlay.filter(text => text !== 'hit'), ['64', '63', '28'], 'every hit has its own number');
  assert.ok(places.get('64')!.y - places.get('63')!.y > 10, 'an earlier number has already risen out of the way');
  draw(9, -1, 64);
  assert.deepEqual(overlay, ['63', '63'], 'free camera has no personal hit marker or reward');

  const melee = { tick: 2, attacker: 0, handle: orb.handle, melee: true as const, abilityId: 1, x: 120, y: 0, z: 10 };
  assert.deepEqual(matchHits({ ...battle, orbHits: [melee] }, gun)[0], [strike], 'a melee contact cannot claim a bullet');
  const meleeScene = new THREE.Group();
  const meleeFx = createShots({ ...replay, hits: [], orbHits: [melee] }, meleeScene, () => '#fff');
  const flashes = meleeScene.children[2] as THREE.InstancedMesh;
  for (const tick of [1, 2, 14, 2]) {
    meleeFx.update(tick);
    assert.equal(flashes.count, tick === 2 ? 1 : 0);
    if (tick === 2) {
      flashes.getMatrixAt(0, matrix);
      assert.deepEqual(point.setFromMatrixPosition(matrix).toArray(), [120, 0, 10]);
    }
  }

  meleeScene.rotation.x = -Math.PI / 2;
  meleeScene.updateMatrixWorld();
  const lens = new THREE.PerspectiveCamera(84, 16 / 9, 4, 5000);
  const nearby = (depth: number) => {
    // The strike is at 120, 10, 0 once the map's up axis is turned to the screen's.
    lens.position.set(120, 10, depth);
    lens.updateMatrixWorld();
    meleeFx.update(2, -1, lens);
    if (!flashes.count) return 0;
    flashes.getMatrixAt(0, matrix);
    assert.deepEqual(point.setFromMatrixPosition(matrix).toArray(), [120, 0, 10], 'the glow does not follow the camera');
    const radius = matrix.elements[0], projection = lens.projectionMatrix.elements;
    assert.ok(radius * Math.max(projection[0], projection[5]) / depth <= 0.18);
    return radius;
  };
  const full = nearby(900);
  const radii = [117.7, 83.8, 60.9, 20].map(nearby);
  assert.ok(radii.every((r, i) => r > 0 && r < (i ? radii[i - 1] : full + 1e-6)), 'a glow next to the lens shrinks');
  assert.equal(nearby(3), 0);
  assert.equal(nearby(83.8), radii[1], 'rewinding restores the same footprint');
  lens.aspect = 0.5;
  lens.zoom = 1.5;
  lens.updateProjectionMatrix();
  assert.ok(nearby(83.8) < radii[1], 'respect zoom and the narrow axis');
  lens.position.set(120, 0, 3);
  lens.updateMatrixWorld();
  shots.update(6, -1, lens);
  assert.equal(orbs.count, 0, 'an airborne soul in front of the near plane cannot cover the lens');

  const rewards = createDamageOverlay({ ...replay, hits: [], orbHits: [melee], soulAwards: [
    pickup, pickup, { ...pickup, hero: 1 }, { ...pickup, denied: true },
    ...[10, 11, 12, 13].map(tick => ({ ...pickup, tick })),
  ] }, ctx, world, camera, () => '#fff');
  rewards(2, 0, 64);
  assert.deepEqual(overlay, ['hit'], 'a melee strike does not pay souls early');
  for (const tick of [9, 13, 70, 77, 9]) {
    rewards(tick, 0, 64);
    assert.deepEqual(overlay, tick === 9 ? ['84', 'hit'] : tick === 13 ? ['196', 'hit']
      : tick === 70 ? ['196'] : [], 'sum only recorded payouts through this tick, denied ones like the rest');
  }

  for (const y of [0, 400, -400]) {
    const award = { ...pickup, y };
    const pair = createDamageOverlay({ ...replay, hits: [], soulAwards: [award, { ...award, handle: 20, amount: 178 }] },
      ctx, world, camera, () => '#fff');
    for (const tick of [15, 8, 15]) {
      pair(tick, 0, 64);
      if (tick === 8) assert.deepEqual(overlay, []);
      else {
        const a = places.get('28')!.y, b = places.get('178')!.y;
        assert.ok(Math.abs(a - b) >= textSize, 'distinct soul pickups at the same spot stay readable');
        assert.ok(Math.min(a, b) >= textSize / 2 && Math.max(a, b) <= 600 - textSize / 2);
      }
    }
  }

  const edges = createDamageOverlay({ ...replay, hits: [], unitHits: [
    { ...strike, x: -399, type: 'spirit', damage: 155, emphasized: true },
    { ...strike, x: 399, damage: 133, emphasized: true },
    { ...strike, x: 900, damage: 11 },
    { ...strike, x: 0, y: 251, type: 'spirit', damage: 65 },
  ] }, ctx, world, camera, () => '#fff');
  const report = [{ left: 700, right: 800, top: 100, bottom: 320 }];
  for (const tick of [14, 1, 14]) {
    edges(tick, 0, 64, report);
    if (tick === 1) assert.deepEqual(overlay, []);
    else {
      assert.ok(places.get('155')!.x >= 0.6 * textSize + 1, 'keep the first digit of a hit at the left edge');
      assert.ok(places.get('133')!.x <= 800 - textSize / 2, 'keep the last digit even when the number drifts off screen');
      assert.ok(places.get('133')!.y > 320, 'move to the closer edge of the damage report');
      assert.ok(places.get('65')!.y >= 4.5, 'keep a rising hit at the upper edge');
      assert.ok(!places.has('11'), 'do not pin distant offscreen hits to the edge');
    }
  }

  edges(14, 0, 64, [...report, { left: 700, right: 800, top: 320, bottom: 600 }, { left: 0, right: 800, top: 0, bottom: 100 }]);
  assert.ok(places.get('133')!.x < 700 && places.get('133')!.y < 600, 'move beside a full column of panels');

  const strip = [{ left: 400, right: 600, top: 0, bottom: 310 }];
  draw(15, 0, 64, strip);
  assert.ok(places.get('63')!.y > 310, 'trooper damage clears the portrait strip');
  assert.ok(places.get('28')!.y - textSize / 2 > 310, 'a reward below the portrait strip clears the full HUD');
  draw(15, 0, 64);
  assert.equal(places.get('28')!.y, 300, 'the reward returns to its source when the HUD moves');

  const rewardAtEdge = createDamageOverlay({ ...replay, hits: [], soulAwards: [{ ...pickup, x: 399, amount: 51 }] },
    ctx, world, camera, () => '#fff');
  rewardAtEdge(15, 0, 64);
  assert.ok(places.get('51')!.x < 800 - 6 * textSize / 20 - textSize / 12, 'keep the outline of the payout inside the right edge');

  const low = createDamageOverlay({ ...replay, hits: [], unitHits: [{ ...strike, x: 0, y: -200, emphasized: true }],
    soulAwards: [{ ...pickup, x: 0, y: -240 }] }, ctx, world, camera, () => '#fff');
  const controls = [{ left: 0, right: 800, top: 530, bottom: 600 }, { left: 300, right: 500, top: 460, bottom: 520 }];
  for (const tick of [15, 1, 15]) {
    low(tick, 0, 64, controls);
    if (tick === 1) assert.deepEqual(overlay, []);
    else {
      assert.ok(places.get('63')!.y < 460, 'damage clears the ability icons');
      assert.ok(places.get('28')!.y + textSize / 2 < 460, 'the payout fits above the abilities and playback bar');
    }
  }

  const shield = { ...hit, damage: 0, amount: 33, shield: 92, shieldMax: 125 };
  const critical = { ...shield, amount: 9.8, crit: true };
  const heavy = { ...shield, amount: 41.2, emphasized: true };
  for (const absorptions of [[heavy, critical], [critical, heavy]]) {
    for (const hits of [[], [hit]]) {
      const [group] = damageTimeline({ ...replay, hits, absorptions })(2, 0);
      assert.equal(group.amount, hits.length ? 70 : 50);
      assert.ok(group.hits[0].crit && group.hits[0].emphasized, 'keep both flags regardless of shield packet order');
    }
  }
  assert.equal(hit.crit, undefined, 'combining shield feedback leaves the health damage unchanged');
  assert.deepEqual(damageTimeline({ ...replay, hits: [], absorptions: [{ ...critical, amount: 0.5 }] })(2), []);
  const protect = createDamageOverlay({ ...replay, heroes: [replay.heroes[0], actor(1, 0)], hits: [],
    absorptions: [shield, { ...shield, tick: 4, amount: 5, shield: 87 },
      { ...shield, tick: 30, shield: undefined, shieldMax: undefined }],
    heals: [{ tick: 3, from: 1, to: 1, amount: 5 }, { tick: 3, from: 0, to: 1, amount: 7 }],
  }, ctx, world, camera, () => '#fff');
  protect(2, 0, 64);
  assert.deepEqual(overlay, ['33', 'hit'], 'the number of a full block counts what the shield took');
  protect(3, 0, 64);
  assert.deepEqual(overlay, ['33', '+7', 'hit'], 'healing shows to the healer');
  const original = [...places.values()];
  protect(3, 0, 64, [{ left: 0, right: 800, top: 0, bottom: 330 }, { left: 0, right: 800, top: 334, bottom: 365 }]);
  for (const value of ['33', '+7']) assert.ok(places.get(value)!.y > 365, 'shield and heal clear the HUD and active effects');
  protect(2, 0, 64);
  protect(3, 0, 64);
  assert.deepEqual([...places.values()], original, 'combat labels return to their own positions after rewind');
  for (const tick of [2, 4, 30]) {
    protect(tick, 1, 64);
    assert.deepEqual(overlay, [], 'the game shows no numbers for healing or shields on oneself');
  }
  for (const tick of [2, 4, 1, 4]) {
    protect(tick, -1, 64);
    assert.deepEqual(overlay, tick === 1 ? [] : [tick === 2 ? '33' : '38'], 'orbit sums only shield hits already seen');
  }
  const partial = createDamageOverlay({ ...replay, heroes: [replay.heroes[0], actor(1, 0)],
    absorptions: [{ ...shield, damage: hit.damage, amount: 7.9 }, { ...shield, attacker: -1, amount: 50 }] },
    ctx, world, camera, () => '#fff');
  partial(2, 0, 64);
  assert.deepEqual(overlay, ['27', 'hit'], 'one number for the damage and the whole points a shield took of it');
  partial(2, -1, 64);
  assert.deepEqual(overlay, ['27'], 'orbit shows the same total without counting nonhero sources or duplicating health loss');

  const victim = actor(1, 0);
  victim.view = Float32Array.of(0, 0, 64, 0, 90, 64);
  const incoming = { tick: 0, attacker: hit.attacker, victim: hit.victim, damage: hit.damage };
  const feedback = createDamageOverlay({ ...replay, heroes: [replay.heroes[0], victim], hits: [],
    incoming: [...[0, 1, undefined].map(sourceYaw => ({ ...incoming, kind: 'Gun damage' as const, sourceYaw })),
      { ...incoming, kind: 'Gun damage', damage: 0, sourceYaw: 90 },
      { ...incoming, kind: 'Ability', sourceYaw: 45, periodicAbility: 'ability_afterburn' }],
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
    assert.deepEqual(overlay, tick === 2 ? [] : tick === 3 ? ['62', 'hit'] : ['22', '62', 'hit'],
      'count hits through the current tick, and keep the marker through a later damage pulse');
  }
  assert.ok(Math.abs(places.get('62')!.y - places.get('22')!.y) >= textSize / 2, 'a large hit leaves room for the next hit');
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
    figure: {
      looks: [1, 0.5].map((scale, i) => ({ tick: 2 + i * 4, model: 'patron_sapphire', skin: 0, scale, mask: 1, invulnerable: false })),
      poses: new Uint32Array(0), width: 1, until: 82,
    },
    core: { tick: 7, x: 100, y: 0, z: 20, height: 40 },
  };
  const bossHits = [10, 18, 25, 26].map(tick => ({ ...strike, tick, handle: 18, target: boss, z: tick * 24 }));
  const damageBoss = damageTimeline({ ...replay, hits: [], objectives: [patron], unitHits: bossHits });
  for (const tick of [10, 17, 18, 25, 26, 10]) {
    assert.deepEqual(damageBoss(tick, 0).map(b => b.amount),
      tick === 26 ? [63, 189] : tick === 25 ? [189] : tick === 18 ? [126] : [63], 'sum rapid objective hits only as they occur');
  }
  const walker = { ...boss, kind: 'Walker' as const, box: { min: [-200, -260, -20], max: [200, 260, 490] } satisfies UnitTarget['box'],
    states: [{ tick: 0, health: 9000, maxHealth: 9000, x: 1500, y: 0, z: 0 }] };
  const upright = new THREE.Group();
  upright.rotation.x = -Math.PI / 2;
  upright.updateMatrixWorld();
  const scope = new THREE.PerspectiveCamera(50, 4 / 3, 4, 9000);
  const turnTo = (yaw: number) => {
    upright.localToWorld(scope.position.set(0, 0, 150));
    scope.lookAt(upright.localToWorld(new THREE.Vector3(Math.cos(yaw), Math.sin(yaw), 150)));
    scope.updateMatrixWorld();
  };
  let aimed = 0;
  const siege = createDamageOverlay({ ...replay, hits: [], unitHits: [{ ...strike, target: walker, handle: 18, damage: 65 }] },
    ctx, upright, scope, () => '#fff', undefined, (_hero, tick, sight) => {
      aimed++;
      assert.equal(tick, 2, 'the shooter aimed when the shot landed, not when it is drawn');
      sight.origin.set(0, 0, 150);
      sight.direction.set(1, 0, 0);
    });
  turnTo(0);
  siege(3, 0, 64);
  const landed = places.get('65')!;
  assert.ok(Math.hypot(landed.x - 400, landed.y - 300) < 45, 'the number for a Walker stands by the crosshair, not at its feet');
  turnTo(0.1);
  siege(4, 0, 64);
  assert.ok(places.get('65')!.x - landed.x > 40 && aimed === 1, 'and stays there as the shooter turns away');
  const hull = new THREE.Box3(new THREE.Vector3(1300, -260, -20), new THREE.Vector3(1700, 260, 490));
  const feet = new THREE.Vector3(1500, 0, 0);
  const along = (from: number[], to: number[]) =>
    pointInSight(new THREE.Ray(new THREE.Vector3(...from), new THREE.Vector3(...to).normalize()), feet, hull, new THREE.Vector3()).toArray().map(Math.round);
  assert.deepEqual(along([0, -900, 150], [0, 1, 0]), [1300, 0, 150], 'a line past the box gets the middle of the stretch beside it');
  assert.deepEqual(along([0, 0, 900], [1, 0, 0]), [1500, 0, 490], 'a line over the box gets its top');
  assert.deepEqual(along([1350, 100, 150], [1, 0, 0]), [1500, 100, 150], 'from inside the box the number is level with the unit');

  const trooper = { ...strike, damage: 200, target: undefined };
  const tall = (hits: Replay['unitHits']) => {
    createDamageOverlay({ ...battle, soulAwards: [], unitHits: hits }, ctx, world, camera, () => '#fff')(40, 0, 64);
    return textSize;
  };
  const plain = tall([trooper]);
  assert.ok(tall([{ ...trooper, emphasized: true }]) > 2 * plain, 'only the game’s own mark makes a trooper’s number big');
  assert.ok(tall([{ ...trooper, target: { ...camp, states: [{ ...camp.states[0], tick: 0 }] } }]) > 2 * plain, 'a quarter of the health does for other units');
  const drawTargets: number[] = [];
  const previous = globalThis.Image;
  class Portrait { naturalWidth = 32; }
  Object.assign(globalThis, { Image: Portrait });
  try {
    ctx.drawImage = (_icon, x, _y, width: number = 0) => { drawTargets.push(x + width); };
    const trap = { ...neutral, damage: 20, target: { ...camp, kind: 'Slide Trap' as const, states: [] } };
    const atEdge = createDamageOverlay({ ...replay, hits: [], unitHits: [{ ...trap, x: 399 }] }, ctx, world, camera, () => '#fff');
    atEdge(3, 0, 64);
    assert.ok(drawTargets[0] <= 800, 'keep the icon beside the damage inside the screen');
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
}
