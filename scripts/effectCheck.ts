import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as THREE from 'three';
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';

import { effectRecorder, flightAt, MODEL, ORPHANED, SETUP, SHOWN, SLIDING, UNIT_BEAMS, WALKER_BEAM, WALLED } from '../src/replay/effects.ts';
import { abilityId } from '../src/replay/ability.ts';
import modifierParticles from '../src/replay/modifierParticles.json' with { type: 'json' };
import type { Replay } from '../src/replay/types.ts';
import { createEffectDraw } from '../src/viewer/effectDraw.ts';
import type { Material } from '../src/viewer/effectDraw.ts';
import attachments from '../src/viewer/effectAttachments.json' with { type: 'json' };
import { AT, compileEffect, Compiler, duration, POINT_SIZE, ROW, STEP, System, systemsOf, tail } from '../src/viewer/effectSim.ts';
import type { CompiledSystem, Sheet, SystemData } from '../src/viewer/effectSim.ts';

const FX = 'public/game/fx';
const index: { effects: Record<string, string>; sheets: Record<string, Sheet>; materials: Record<string, Material> } = JSON.parse(readFileSync(`${FX}/index.json`, 'utf8'));

function checkSlides() {
  const recorder = effectRecorder(() => [10, 0, 0, 90, 0], () => true, () => 3, () => true);
  recorder.slide('slide 1', 77n, 101, 5);
  recorder.slide('slide 1', 77n, 101, 6);
  recorder.slide('slide 1', 78n, 101, 6);
  recorder.drop('slide 1', 7);
  recorder.slide('slide 1', 78n, 101, 8);
  recorder.drop('slide 1', 9);
  const stream = recorder.finish();
  assert.deepEqual([[...stream.tick], [...stream.stop], [...stream.cut]], [[5, 8], [7, 9], [0, 0]], 'one effect for each slide, whose dust settles after it');
  assert.deepEqual([[...stream.point], [...stream.anchor]], [[0, SLIDING, 0, SLIDING], [0, 0, 0, 0]], 'under the hero and led by how it moves');
  for (const id of Object.values(modifierParticles.slides)) assert.ok(index.effects[BigInt(id).toString(36)], `effect ${id}`);
}

function checkRecorder() {
  type Packet = Parameters<ReturnType<typeof effectRecorder>['record']>[0];
  const places: Record<number, number[]> = { 101: [10, 0, 0, 90, 0], 202: [0, 50, 0, 0, 0], 404: [7, 0, 0, 0, 0] };
  const pawns: Record<number, number> = { 101: 3 };
  const recorder = effectRecorder((handle) => places[handle], (handle) => handle in pawns, (handle) => pawns[handle] ?? -1, (handle) => !!places[handle]);
  const send = (tick: number, packet: object) => recorder.record({ index: 5, ...packet } as Packet, tick);
  send(1, { createParticle: { particleNameIndex: 77n, entityHandle: 101 } });
  send(1, { updateParticleTransform: { controlPoint: 1, position: { x: 1, y: 2, z: 3 } } });
  send(1, { updateParticleTransform: { controlPoint: 1, position: { x: 4, y: 5, z: 6 } } });
  send(2, { updateParticleTransform: { controlPoint: 1, position: { x: 4, y: 5, z: 6 } } });
  send(3, { updateParticleEnt: { controlPoint: 0, entityHandle: 202, attachment: 2, fallbackPosition: { x: 0, y: 50, z: 9 } } });
  recorder.sample(3);
  places[202] = [0, 60, 0, 0, 5];
  recorder.sample(4);
  recorder.sample(5);
  send(6, { updateParticleShouldDraw: { shouldDraw: false } });
  send(8, { destroyParticle: { destroyImmediately: true } });
  send(9, { updateParticleTransform: { controlPoint: 1, position: { x: 0, y: 0, z: 0 } } });
  send(10, { createParticle: { particleNameIndex: 78n, entityHandle: 0xffffff } });
  recorder.beam('guardian', 79n, 202, 5, [1, 1, 1], 12);
  recorder.beam('guardian', 79n, 202, 5, [2, 2, 2], 13);
  recorder.beam('guardian', 79n, 202, 5, undefined, 14);
  send(20, { createParticle: { particleNameIndex: 80n, entityHandle: 303 } });
  recorder.sample(20);
  places[303] = [0, 0, 0, 0, 0];
  recorder.sample(21);
  send(30, { type: 9 });
  delete places[303];
  recorder.sample(31);
  send(40, { createParticle: { particleNameIndex: 81n, entityHandle: 404 } });
  recorder.sample(40);
  pawns[404] = 4;
  send(41, { index: 6, createParticle: { particleNameIndex: 82n, entityHandle: 404, controlPointConfiguration: 'tier2' } });
  send(41, { index: 6, updateParticleEnt: { controlPoint: 0, entityHandle: 101, attachment: 9 } });
  send(41, { index: 6, updateParticleEnt: { controlPoint: 1, entityHandle: 404, attachment: 8 } });
  recorder.hold('modifier 1', 'poison', 83n, 404, 42);
  recorder.hold('modifier 1', 'poison', 83n, 404, 43);
  recorder.hold('rocket', 'fire', 84n, 404, 43, 6);
  recorder.link('link 1', 'poison', 85n, 101, 404, 43);
  recorder.drop('modifier 1', 44);
  recorder.drop('link 1', 45);
  recorder.sample(46);
  places[505] = [1, 2, 3, 180, 0];
  recorder.meet(505);
  delete places[505];
  send(47, { createParticle: { particleNameIndex: 86n, entityHandle: 505 } });
  const stream = recorder.finish();
  assert.deepEqual([...stream.effect].map((i) => stream.ids[i]), [77, 78, 79, 80, 81, 82, 83, 84, 85, 86].map((id) => id.toString(36)));
  assert.deepEqual([[...stream.tick], [...stream.stop], [...stream.cut]], [[1, 10, 12, 20, 40, 41, 42, 43, 43, 47], [8, -1, 14, 31, -1, -1, 44, -1, 45, -1], [1, 0, 0, ORPHANED, 0, 0, 0, 0, 0, 0]],
    'an effect without an end of its own goes with its owner, even once its index is free');
  const rows = (i: number) => Array.from({ length: stream.first[i + 1] - stream.first[i] }, (_, k) => {
    const row = stream.first[i] + k;
    return [stream.at[row], stream.point[row], stream.anchor[row], stream.attachment[row], ...stream.place.subarray(row * 3, row * 3 + 3)];
  });
  assert.deepEqual(rows(0), [[1, 0, 0, 0, 0, 0, 0], [1, 1, -1, 0, 4, 5, 6], [3, 0, 1, 2, 0, 0, 9], [6, SHOWN, -1, 0, 0, 0, 0]],
    'one row for each change, the owner standing in until a message places the effect');
  assert.deepEqual(rows(1), [], 'an index is used again for another effect');
  assert.deepEqual(rows(2).map(([tick, point]) => [tick, point]), [[12, 0], [12, 1], [13, 1]]);
  assert.deepEqual([[...stream.anchors], [...stream.heroes]], [[101, 202, 303, 404], [3, -1, -1, 4]], 'a pawn that is seen before its hero is known still becomes that hero');
  assert.deepEqual(stream.tracks.map(({ anchor, rows }) => [anchor, ...rows]), [[1, 3, 0, 50, 0, 0, 0, 4, 0, 60, 0, 0, 5], [2, 21, 0, 0, 0, 0, 0]], 'only movement the replay lacks is followed');
  assert.deepEqual(rows(3), [[20, 0, 2, 0, 0, 0, 0]], 'an owner that arrives after its effect still carries it from the start');
  assert.deepEqual(rows(9), [[47, 0, -1, 0, 1, 2, 3]], 'an effect of something that went in the same tick stays where that was');
  assert.deepEqual([...stream.turns].map(Math.round), [0, 0, 1, 0]);
  assert.deepEqual(stream.setups, ['tier2', 'preview']);
  assert.deepEqual(rows(5), [[41, SETUP, 3, 0, 0, 0, 0], [41, 0, 0, 9, 0, 0, 0], [41, 1, 3, 8, 0, 0, 0]], 'the control points of a named setup');
  assert.deepEqual(rows(6), [[42, 0, 3, 0, 0, 0, 0], [42, SETUP, 3, 1, 0, 0, 0]]);
  assert.deepEqual(rows(7), [[43, 0, 3, 0, 0, 0, 0], [43, 5, -1, 0, 1, 0, 0], [43, SETUP, 3, 1, 0, 0, 0], [43, 2, -1, 0, 6, 6, 6]], 'a projectile emits, as wide as it is');
  assert.deepEqual(rows(8), [[43, 0, 0, 9, 0, 0, 0], [43, 1, 3, 8, 0, 0, 0]], 'strung between the attachments that the demo uses between the same two');

  const beside = effectRecorder(() => [100, 0, 0, 90, 0], () => true, () => 0, () => true);
  beside.record({ index: 1, createParticle: { particleNameIndex: 87n, entityHandle: 0xffffff } } as Packet, 1);
  beside.record({ index: 1, updateParticleEnt: { controlPoint: 0, entityHandle: 101, attachment: 0, offsetPosition: { x: 0, y: 45, z: 15 } } } as Packet, 1);
  assert.deepEqual([...beside.finish().place].map(Math.round), [-45, 0, 15], 'an offset turns with the entity it is from');

  const pickup = effectRecorder(() => [0, 0, 0, 0, 0], () => true, () => 0, () => true);
  pickup.record({ index: 2, createParticle: { particleNameIndex: 88n, entityHandle: 101 } } as Packet, 1);
  const select = (tick: number, modelName: string) => pickup.record({ index: 2, setControlPointModel: { controlPoint: 2, modelName } } as Packet, tick);
  select(1, 'models/props_gameplay/powerup_tomes/powerup_health_tome.vmdl');
  select(2, 'models/null.vmdl');
  select(3, 'models/props_gameplay/powerup_tomes/powerup_unknown_tome.vmdl');
  const changes = pickup.finish();
  assert.deepEqual([...changes.point], [0, MODEL + 2, MODEL + 2], 'a model can be set and cleared independently of the anchor');
  assert.equal(changes.models[changes.attachment[1] - 1], 'tome_health');
  assert.equal(changes.attachment[2], 0);

  const recycled = effectRecorder(() => [400, 0, 0, 0, 0], () => false, () => -1, () => true);
  recycled.hold('orb', 'first', 92n, 51, 1);
  recycled.sample(1);
  recycled.drop('orb', 3);
  recycled.reroute(51, [[2, 350, 0, 0, 0, 0], [3, 200, 0, 0, 0, 0]]);
  recycled.hold('orb', 'second', 92n, 51, 5);
  recycled.sample(5);
  const drops = recycled.finish();
  const path = (i: number) => drops.tracks.find(t => t.anchor === drops.anchor[drops.first[i]])!.rows;
  assert.deepEqual([...path(0).slice(-6)], [3, 200, 0, 0, 0, 0], 'a fading pickup stays at its collector when its handle is reused');
  assert.deepEqual([...path(1)], [5, 400, 0, 0, 0, 0]);

  const tornado = effectRecorder(() => [0, 0, 0, 0, 0], () => true, () => 0, () => true);
  tornado.hold('modifier 1', 'cast', BigInt(Object.values(modifierParticles.attached).find((id) => index.effects[BigInt(id).toString(36)] === 'abilities/mirage/mirage_tornado')!), 1, 5);
  const { point, place } = tornado.finish();
  const size = point.lastIndexOf(1) * 3;
  assert.ok(size > point.indexOf(SETUP) * 3, 'the size of a tornado comes after what its file sets up');
  assert.deepEqual([...place.subarray(size, size + 3)].map(Math.round), [157, 20, 315]);
}

function checkAbilities() {
  const recorder = effectRecorder((handle) => handle === 101 ? [0, 0, 0, 0, 0] : undefined, () => false, () => -1, (handle) => handle === 101);
  recorder.beam('hyper', 91n, 101, 46, [100, 0, 0], 2, [1, 2, 3]);
  recorder.beam('hyper', 91n, 101, 46, undefined, 6);
  recorder.zap(101, [1, 2, 3], 4);
  const stream = recorder.finish();
  const rows = [0, 1].map((i) => Array.from({ length: stream.first[i + 1] - stream.first[i] }, (_, k) => {
    const row = stream.first[i] + k;
    return [stream.at[row], stream.point[row], stream.attachment[row], ...stream.place.subarray(row * 3, row * 3 + 3)];
  }));
  assert.deepEqual(rows[0], [[2, 0, 46, 0, 0, 0], [2, 2, 0, 1, 2, 3], [2, 3, 0, 0, 0, 0], [2, 1, WALLED, 100, 0, 0]], 'the Hyper Beam ends at the wall in its way');
  assert.deepEqual(rows[1].at(-1), [4, 1, 0, 1, 2, 3]);
}

/** A grenade flies from the hand of who throws it to where its first pulse is. */
function checkBullets() {
  const recorder = effectRecorder((handle) => handle === 101 ? [0, 0, 0, 0, 0] : undefined, () => false, () => -1, () => true);
  const grenade = { hero: 0, team: 0 as const, x: 0, y: 0, z: 60, pitch: -45, yaw: 90 };
  assert.ok(!recorder.launch({ ...grenade, tick: 1, weapon: abilityId('citadel_weapon_chrono_set') }, 101, 64, false), 'guns have tracers of their own');
  for (const tick of [2, 80]) assert.ok(recorder.launch({ ...grenade, tick, weapon: abilityId('citadel_ability_chrono_pulse_grenade') }, 101, 64, false));
  const spot = [0, 0, 0], effect = Object.entries(index.effects).find(([, path]) => path === 'abilities/chrono/chrono_time_bomb_aoe')![0];
  const id = [...effect].reduce((sum, digit) => sum * 36n + BigInt(parseInt(digit, 36)), 0n);
  flightAt({ anchor: 0, tick: 2, from: [0, 0, 60], way: [0, 1600 * Math.SQRT1_2, 1600 * Math.SQRT1_2], fall: 800 }, 49, 64, spot);
  assert.ok(spot[1] > 800 && spot[2] > 600, 'on an arc');
  for (let tick = 2; tick < 600; tick++) {
    if (tick === 50) {
      recorder.record({ index: 5, createParticle: { particleNameIndex: id, entityHandle: 0xffffff } } as Parameters<typeof recorder.record>[0], tick);
      recorder.record({ index: 5, updateParticleTransform: { controlPoint: 0, position: { x: spot[0], y: spot[1], z: spot[2] } } } as Parameters<typeof recorder.record>[0], tick);
    }
    recorder.land(tick, 64);
  }
  const { flights, stop } = recorder.finish();
  assert.deepEqual([flights.map(({ struck }) => !!struck), [...stop]], [[true, false], [50, 400, -1]], 'one that strikes nothing flies on until its time is up');
}

export function checkEffects() {
  checkSlides();
  checkRecorder();
  checkAbilities();
  checkBullets();
  const mapped = { type: 'RANDOM_UNIFORM', flRandomMin: 2, flRandomMax: 3, map: 'MULT', flMultFactor: 0 };
  const { now } = new System(compileEffect(() => ({ emit: [], op: [] }) as unknown as SystemData, 'mapped')!, 1, { world: { eye: [0, 0, 0], ground: () => undefined }, bodies: [] });
  const value = new Compiler().num(mapped)({ seed: 1, now, time: 0 } as System, 0);
  assert.ok(value >= 2 && value <= 3, 'a random input keeps none of the mapping it had before');
  const systems: Record<string, SystemData> = {};
  for (const file of readdirSync(`${FX}/systems`)) if (/^(abilities-(chrono|familiar|gigawatt|inferno|ratking|shiv|tengu|unicorn|warden)|environment|generic|trooper|npc-tier2boss|weapon_fx-npc|upgrades)\.bin$/.test(file)) Object.assign(systems, JSON.parse(gunzipSync(readFileSync(`${FX}/systems/${file}`)).toString()));
  for (const { id } of [...UNIT_BEAMS.values(), { id: WALKER_BEAM.aim }, { id: WALKER_BEAM.fire }]) assert.ok(index.effects[id.toString(36)], `effect ${id}`);

  const asked = new Set<string>();
  const texture = new THREE.Texture();
  const scene = new THREE.Group().rotateX(-Math.PI / 2);
  const draw = createEffectDraw(scene, {
    sheets: index.sheets, materials: index.materials,
    get(name) {
      asked.add(name);
      return texture;
    },
  }, new THREE.Fog(0, 1, 2), () => {});
  const camera = new THREE.PerspectiveCamera(70, 1.6, 1, 10000);
  camera.position.set(-300, 120, 0);
  camera.lookAt(0, 50, 0);
  camera.updateMatrixWorld();
  draw.aim(camera);

  const known = new Map<string, CompiledSystem>();
  const world = { eye: [-300, 0, 120], ground: (_x: number, _y: number, z: number, reach: number) => z >= 0 && z <= reach ? 0 : undefined };
  const unseen = { hitboxes: [[0, 0, 0, 0, 0, 5, 8]], bones: new Float32Array(12) };
  const start = (system: CompiledSystem) => {
    const root = new System(system, 42, { world, bodies: [unseen] });
    for (let point = 0; point < 8; point++) root.setPoint(point, point * 150, 0, 60);
    root.settle();
    return root;
  };
  const palette = start(compileEffect(() => ({ nInitialParticles: 1, init: [6, 17, 30].map((nFieldOutput, i) => {
    const color = [0, 0, 0];
    color[i] = 1;
    return { class: 'RandomColor', ColorMin: color, ColorMax: color, nFieldOutput };
  }) }), 'palette')!);
  palette.step(STEP);
  for (const [i, field] of [6, 17, 30].entries()) {
    assert.equal(palette.now[AT[field] + i], 1, 'each color initializes its own vector');
  }
  const lock = start(compileEffect(() => ({ nInitialParticles: 1, op: [{ class: 'PositionLock', flJumpThreshold: 30 }] }), 'lock')!);
  for (const [x, expected] of [[0, 0], [30, 30], [100, 30], [115, 45]]) {
    lock.setPoint(0, x, 0, 60);
    lock.step(STEP);
    lock.settle();
    assert.equal(lock.now[0], expected, 'only the single-tick jump exceeds the authored lock distance');
  }
  const ward = compileEffect(name => systems[name], 'particles/upgrades/guardian_ward_buff_shield_detail.vpcf', known)!;
  const bone = { hitboxes: [[0, 0, 0, 0, 0, 0, 0]], bones: Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1, 500, -125, 100) };
  for (const bodies of [[], [bone]]) {
    const glyphs = new System(ward, 42, { world, bodies });
    glyphs.setPoint(0, 500, -125, 40);
    glyphs.settle();
    glyphs.step(STEP);
    assert.equal(glyphs.count, 8);
    for (let i = 0; i < glyphs.count * ROW; i += ROW) {
      const radius = Math.hypot(glyphs.now[i] - 500, glyphs.now[i + 1] + 125);
      assert.ok(Math.abs(radius - 35) < 0.001, 'choosing a target preserves the ward ring, even before the model loads');
    }
  }
  const pull = start(compileEffect(() => ({
    nInitialParticles: 1,
    init: [{ class: 'SetHitboxToModel', nControlPointNumber: 1 }],
    op: [{ class: 'MoveToHitbox', nControlPointNumber: 1, flLifeTimeLerpStart: 0.25, flLifeTimeLerpEnd: 0.5 }],
  }), 'pull')!);
  pull.root.bodies[1] = bone;
  pull.step(STEP);
  assert.deepEqual([...pull.held.slice(0, 3)], [500, -125, 100], 'a particle remembers the hitbox of its own control point');
  assert.equal(pull.now[0], 0);
  bone.bones[9] = 160;
  pull.step(0.375);
  assert.ok(pull.now[0] > 0 && pull.now[0] < 160, 'a glyph moves toward the current bone late in life');
  pull.step(0.125);
  assert.deepEqual([...pull.now.slice(0, 6)], [160, -125, 100, 160, -125, 100]);
  const pinned = start(compileEffect(() => ({
    nInitialParticles: 1, init: [{ class: 'CreateOnModel' }], op: [{ class: 'LockToBone' }],
  }), 'pinned')!);
  pinned.root.bodies[0] = bone;
  pinned.step(STEP);
  pinned.now[AT[14]] = bone.hitboxes.length;
  pinned.step(STEP);
  assert.deepEqual([...pinned.now.slice(0, 3)], [160, -125, 100], 'a missing hitbox leaves the particle in place');
  const flask = start(compileEffect(name => systems[name], 'particles/abilities/warden/warden_flask_grenade.vpcf', known, index.sheets)!);
  const drops = flask.children.find(child => child.system.path.endsWith('_fluid.vpcf'))!;
  flask.step(STEP);
  assert.equal(drops.count, 4);
  for (let i = 0; i < drops.count * ROW; i += ROW) {
    const frames = drops.now[i + AT[9]] === 0 ? 14 : 13;
    assert.equal(drops.now[i + AT[1]], Math.fround(frames / 30), 'each droplet lasts for its selected sequence');
  }
  assert.equal(drops.system.life, 14 / 30);
  for (let i = 0; i < 31; i++) flask.step(STEP);
  assert.equal(drops.count, 0, 'the splash does not hold its final frame');
  const burst = (rate?: number, sheets = index.sheets) => {
    const path = 'particles/abilities/shiv/shiv_stuck_dagger_impact.vpcf';
    const spray = start(compileEffect(name => ({ ...systems[name], init: [{ class: 'SequenceLifeTime', flFramerate: rate }] }), path, new Map(), sheets)!);
    spray.step(STEP);
    return spray.now[AT[1]];
  };
  assert.equal(burst(), Math.fround(24 / 30));
  assert.equal(burst(12), 2);
  assert.equal(burst(0), 1, 'an unusable frame rate keeps the particle lifetime');
  assert.equal(burst(12, {}), 1, 'a missing sheet keeps the particle lifetime');
  const orb = start(compileEffect(name => systems[name], 'particles/environment/spirit_orb_dropped_ambient_model.vpcf', known)!);
  for (let i = 0; i < 83; i++) orb.step(STEP);
  const size = orb.now[AT[3]];
  assert.ok(size > 0.99);
  orb.end();
  for (let i = 0; i < 16; i++) orb.step(STEP);
  assert.ok(orb.now[AT[3]] > size * 0.45 && orb.now[AT[3]] < size * 0.55, 'a collected soul shrinks even while its growth curve is active');
  for (let i = 0; i < 16; i++) orb.step(STEP);
  assert.equal(orb.count, 0);
  const shrink = start(compileEffect(() => ({ nInitialParticles: 1, flConstantRadius: 5, op: [
    { class: 'LerpEndCapScalar', flOutput: 0, flLerpTime: 0.5 },
    { class: 'SetFloat', InputValue: 2, nSetMethod: 'SCALE_INITIAL_VALUE' },
    { class: 'LerpEndCapScalar', nFieldOutput: 7, flOutput: 0, flLerpTime: 0.5 },
    { class: 'SetFloat', nOutputField: 7, InputValue: 0.75, nOpEndCapState: 'ENDCAP_ON' },
  ] }), 'shrink')!);
  shrink.step(STEP);
  assert.equal(shrink.now[AT[3]], 10);
  shrink.end();
  for (let i = 0; i < 16; i++) shrink.step(STEP);
  assert.ok(shrink.now[AT[3]] > 5 && shrink.now[AT[3]] < 5.5);
  assert.equal(shrink.now[AT[7]], 0.75, 'an explicit end cap still controls opacity');
  const apple = start(compileEffect(name => systems[name], 'particles/environment/health_pack_floating_world.vpcf', known)!);
  apple.setPoint(10, 0, 0, 60);
  apple.settle();
  apple.step(STEP);
  const checkHeight = (height: number) => {
    for (const part of apple.children) assert.ok(Math.abs(part.now[2] - height) < 0.001, 'apple and glow float together');
  };
  checkHeight(60);
  apple.step(0.5);
  checkHeight(60 + 10 / Math.PI);
  apple.step(61);
  checkHeight(60 - 10 / Math.PI);
  for (let i = 0; i < 32; i++) apple.step(STEP);
  checkHeight(60);
  const barrage = start(compileEffect(name => systems[name], 'particles/npc/tier2boss/tier2boss_barrage_explosion_ground.vpcf', known)!);
  barrage.setPoint(0, 420, -170, 60);
  barrage.setPoint(1, 240, 360, 0);
  barrage.settle();
  barrage.step(STEP);
  const marks = barrage.children.find(child => child.system.path.endsWith('_ground_trace.vpcf'))!;
  assert.equal(marks.count, 20);
  assert.deepEqual([...marks.points.slice(POINT_SIZE, POINT_SIZE + 3)], [240, 360, 160]);
  assert.equal(barrage.points[POINT_SIZE + 2], 0, 'remapping a child point leaves the parent alone');
  let previous = -1;
  for (let i = 0; i < marks.count * ROW; i += ROW) {
    const radius = Math.hypot(marks.now[i] - 420, marks.now[i + 1] + 170);
    assert.ok(radius > previous && radius <= 240.001, 'Walker scorch marks spread out inside the blast');
    assert.equal(marks.now[i + 2], 3, 'each mark lands just above the ground');
    previous = radius;
  }
  assert.ok(previous > 220);
  for (const suffix of ['cast_bolt_detailed', 'ground_bolt_endcap_bolt']) {
    const system = compileEffect(name => systems[name], `particles/abilities/gigawatt/gigawatt_storm_cloud_${suffix}.vpcf`, known)!;
    const strike = () => {
      const bolt = start(system);
      for (let i = 0; i < 10; i++) {
        bolt.step(STEP);
        bolt.settle();
      }
      return bolt;
    };
    const bolt = strike();
    assert.ok(bolt.count > 65 && bolt.count <= system.max, 'the main bolt has six levels of subdivision and splits into branches');
    assert.deepEqual([...bolt.now.subarray(0, 3)], [0, 0, 560]);
    assert.deepEqual([...bolt.now.subarray(64 * ROW, 64 * ROW + 3)], [0, 0, 60]);
    assert.equal(bolt.now[AT[3]], 20);
    assert.equal(bolt.now[64 * ROW + AT[3]], 0);
    assert.ok(bolt.now[32 * ROW + AT[18]] > 0);
    draw.fill([bolt], 1);
    assert.ok(draw.quads > 0, 'a storm strike draws a rope');
    assert.deepEqual(strike().now, bolt.now, 'rewind recreates the same branches');
  }
  const fork = start(compileEffect(() => ({
    nMaxParticles: 10, pre: [{ class: 'LightningSnapshotGenerator', nCPSnapshot: 11, flSegments: 2, flSplitRate: 1 }],
    emit: [{ class: 'InstantaneousEmitter', nSnapshotControlPoint: 11, nParticlesToEmit: 1 }],
    init: [{ class: 'InitFromCPSnapshot', nControlPointNumber: 11 }],
    render: [{ class: 'RenderRopes', nMaxTesselation: 1 }],
  }), 'fork')!);
  fork.step(STEP);
  assert.equal(fork.count, 10, 'a full lightning pool keeps complete branches');
  draw.fill([fork], 1);
  assert.equal(draw.quads, 7, 'three separate paths have no links from their tips to the next branch');
  const trail = start(compileEffect((name) => systems[name], 'particles/generic/spirit_orb_ambient_trail_dark.vpcf', known)!);
  trail.setPoint(1, 1, 1, 1);
  for (let i = 0; i < 20; i++) {
    trail.setPoint(0, 0, 0, 50 + i * 1.5);
    trail.step(STEP);
    trail.settle();
  }
  draw.fill([trail], 1);
  assert.ok(draw.quads > 0);
  const mesh = draw.scene.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial[]>;
  const corners = mesh.material[0].uniforms.quads.value.image.data;
  const repeats = corners[(draw.quads - 1) * 36 + 15] - corners[11];
  const distance = trail.now[(trail.count - 1) * ROW + AT[26]] - trail.now[AT[26]];
  assert.ok(distance > 0 && Math.abs(repeats - distance / 120) < 1e-5, 'the soul trail repeats once per 120 units of recorded distance');
  const jump = start(compileEffect(name => systems[name], 'particles/generic/wall_jump_directional_flash.vpcf', known)!);
  for (let i = 0; i < 5; i++) jump.step(STEP);
  draw.fill([jump], 1);
  assert.equal(draw.quads, 1, 'a wall jump facing the camera shows its directional flash');
  jump.now.set([0.5, Math.sqrt(0.75), 0], AT[21]);
  draw.fill([jump], 1);
  assert.ok(draw.quads === 1 && Math.abs(corners[31] - 0.5) < 0.01, 'the wall flash fades at an oblique angle');
  jump.now.set([0, 1, 0], AT[21]);
  draw.fill([jump], 1);
  assert.equal(draw.quads, 0, 'the flash fades out when the wall normal is perpendicular to the view');
  const drawWarp = (path: string, radius: number) => {
    const warp = start(compileEffect((name) => systems[name], `particles/${path}.vpcf`, known)!);
    for (let i = 0; i < 4; i++) {
      warp.step(STEP);
      warp.settle();
    }
    draw.fill([warp], 1);
    assert.ok(draw.quads, path);
    assert.equal(params[19], radius, 'each ripple uses its own box blur radius');
    return warp;
  };
  const params = mesh.material[0].uniforms.params.value.image.data;
  drawWarp('abilities/shiv/shiv_dash_impact_ring', 1);
  drawWarp('abilities/shiv/shiv_defer_damage_post_warp', 2);
  drawWarp('abilities/chrono/chrono_time_bomb_aoe_warp', 3);
  drawWarp('abilities/unicorn/unicorn_prismatic_shield_refract', 0);
  assert.equal(params[1], 6, 'the prismatic shield draws its refracted background opaque');
  assert.equal(params[7], Math.fround(0.08));
  const ripple = drawWarp('generic/wall_jump_warp', 0);
  assert.equal(params[1], 2, 'an ordinary ripple still blends with the scene');
  assert.equal(draw.quads, 1, 'the wall jump bends the scene through its ripple');
  assert.ok(asked.has('particle-warp_ripple_normal'));
  assert.equal(params[7], Math.fround(0.05));
  const flash = start(compileEffect(() => ({ nInitialParticles: 1, render: [{ class: 'RenderSprites' }, { class: 'RenderStandardLight' }] }), 'flash')!);
  flash.step(STEP);
  flash.settle();
  const layers: (string | { start: number; count: number })[] = [];
  let lights: number[] = [];
  const properties = new WeakMap();
  const renderer = {
    properties, shadowMap: {}, setRenderTarget() {},
    render(scene: THREE.Scene) {
      if (scene === draw.scene) layers.push({ ...mesh.geometry.drawRange });
      else {
        layers.push('light');
        const { uniforms } = (scene.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material;
        lights = Array.from(uniforms.lights.value.slice(0, uniforms.count.value * 12));
      }
    },
  } as unknown as THREE.WebGLRenderer;
  const target = new THREE.WebGLRenderTarget();
  draw.fill([flash, ripple], 1);
  assert.equal(params[7], Math.fround(0.05));
  draw.pass.render(renderer, target, target);
  draw.fill([flash], 1);
  draw.pass.render(renderer, target, target);
  assert.deepEqual(layers, [
    { start: 0, count: 6 }, 'light', { start: 6, count: Infinity },
    'light', { start: 0, count: Infinity },
  ], 'refraction leaves the flash visible and does not clip the next frame');
  const { params: rows, quads } = mesh.material[0].uniforms;
  const textureHeights = () => [rows.value.image.height, quads.value.image.height];
  const capacity = textureHeights();
  for (const { value } of [rows, quads]) properties.set(value, {});
  draw.pass.render(renderer, target, target);
  assert.deepEqual(textureHeights(), [1, 1], 'uploads only the rows in use');
  for (const { value } of [rows, quads]) properties.delete(value);
  draw.pass.render(renderer, target, target);
  assert.deepEqual(textureHeights(), capacity, 'a restored context can grow beyond the first frame');
  const beam = start(compileEffect((name) => systems[name], 'particles/npc/tier2boss/tier2boss_laser_beam_tgt_light.vpcf', known)!);
  for (let i = 0; i < 16; i++) {
    beam.step(STEP);
    beam.settle();
  }
  const measure = (system: System) => {
    lights = [];
    draw.fill([system], 1);
    draw.pass.render(renderer, target, target);
    return lights;
  };
  const first = measure(beam);
  assert.equal(first.length, 48, 'four segments follow the Walker color gradient');
  assert.deepEqual(first.slice(8, 11), [37.5, 0, 0]);
  assert.ok(first[5] > first[41] && first[41] > 0, 'the light turns red toward the target');
  beam.setPoint(1, 300, 0, 60);
  beam.step(STEP);
  beam.settle();
  assert.ok(Math.abs(measure(beam)[4] / first[4] - 2) < 0.01, 'twice the length emits twice the light');
  for (let i = 1; i < beam.count; i++) beam.now.copyWithin(i * ROW + AT[6], AT[6], AT[6] + 3);
  assert.equal(measure(beam).length, 12, 'a uniform beam takes one light slot');
  beam.setPoint(1, 0, 0, 60);
  beam.step(STEP);
  beam.settle();
  assert.deepEqual(measure(beam), [], 'coincident endpoints give no light');
  assert.equal(measure(flash)[11], 0, 'point lights never reuse the previous beam');
  for (const [suffix, inner, outer] of [['aura', 10, 50], ['exploded_aura', 20, 60]] as const) {
    const aura = start(compileEffect((name) => systems[name], `particles/abilities/ratking/ratking_standard_bearer_${suffix}_light.vpcf`, known)!);
    for (let i = 0; i < 12; i++) {
      aura.step(STEP);
      aura.settle();
    }
    const cone = measure(aura);
    assert.equal(cone.length, 12, `${suffix} contributes a spotlight`);
    const atAngle = (degrees: number) => -cone[10] * Math.cos(degrees * Math.PI / 180) + cone[11];
    assert.ok(Math.abs(atAngle(inner) - 1) < 1e-5 && Math.abs(atAngle(outer)) < 1e-5, 'the aura points down and fades between its two angles');
  }
  const plain = start(compileEffect(() => ({ nInitialParticles: 1, render: [{ class: 'RenderStandardLight', nLightType: 'PARTICLE_LIGHT_TYPE_SPOT' }] }), 'spot')!);
  plain.step(STEP);
  const angle = measure(plain);
  assert.ok(Math.abs(Math.hypot(...angle.slice(8, 11)) * (Math.SQRT1_2 - 0.5) - 1) < 1e-5, 'default spotlight fades from 45 to 60 degrees');
  const sleep = start(compileEffect((name) => systems[name], 'particles/abilities/familiar/familiar_naptime_cone_indicator_light.vpcf', known)!);
  sleep.setPoint(2, 748, 982, 38);
  sleep.step(STEP);
  sleep.settle();
  const wide = measure(sleep);
  assert.ok(wide[8] > 0 && wide[11] < 0 && Math.abs(wide[7] + 5) < 1e-5, 'Rem faces along the control point with half intensity at 90% range');
  sleep.setPoint(2, 748, 982, 20);
  assert.ok(measure(sleep)[8] > wide[8], 'the cone narrows as its control point changes');
  target.dispose();
  const state = (system: System): number[] => [system.count, ...system.now.subarray(0, system.count * ROW), ...system.children.flatMap(state)];
  for (const [path, ticks] of [
    ['generic/headshot', 4], ['generic/sprint', 30], ['trooper/trooper_death_sn', 12], ['trooper/trooper_sapphire_damage', 3], ['weapon_fx/npc/t1_guardian_beam', 40],
    ['npc/tier2boss/tier2boss_electric_beam_charge', 40], ['npc/tier2boss/tier2boss_laser_beam', 40], ['abilities/inferno/inferno_fire_bomb_explode', 12],
  ] as const) {
    const system = compileEffect((name) => systems[name], `particles/${path}.vpcf`, known);
    assert.ok(system, path);
    const once = start(system), again = start(system);
    for (let i = 0; i < ticks; i++) {
      for (const root of [once, again]) {
        root.step(STEP);
        root.settle();
      }
      again.part = 0.3;
      draw.fill([again], 1);
    }
    const seen = state(once);
    assert.ok(seen.every(Number.isFinite), `${path} stays finite`);
    assert.deepEqual(state(again), seen, `${path} looks the same however often a moment is drawn`);
    draw.fill([once], 1);
    assert.ok(draw.quads > 0 && draw.batches <= 3, `${path} draws ${draw.quads} quads in ${draw.batches} batches`);
    for (const part of systemsOf(system)) for (const name of draw.texturesOf(part)) assert.ok(asked.add(name));
  }
  for (const copy of [true, false]) {
    const impact = compileEffect(name => name === 'parent' ? {
      nInitialParticles: 3, flConstantLifespan: 0.5, op: [{ class: 'Decay' }], child: [{ ref: 'fragments' }],
    } : {
      flConstantLifespan: 0.25, op: [{ class: 'Decay' }],
      emit: [{ class: 'InstantaneousEmitter', nParticlesToEmit: 2, flInitFromKilledParentParticles: 1 }],
      init: copy ? [0, 2].map(nAttributeToCopy => ({ class: 'InitFromParentKilled', nAttributeToCopy })) : [{ class: 'CreateFromParentParticles' }],
    }, 'parent')!;
    assert.equal(duration(impact), 0.75);
    assert.equal(tail(impact), 0.75);
    const source = start(impact), [fragments] = source.children;
    source.step(STEP);
    source.step(STEP);
    assert.equal(fragments.count, 0, 'a burst waits for the parent particle to expire');
    for (let k = 0; k < 3; k++) source.now.set([10 + k, 0, 0, 5 + k, 0, 0], k * ROW);
    source.kill(0);
    source.kill(2 * ROW);
    source.step(STEP);
    assert.equal(source.now[0], 11);
    assert.equal(fragments.count, 4);
    for (const [k, x] of [10, 10, 12, 12].entries()) {
      assert.equal(fragments.now[k * ROW], x, 'each burst keeps its own origin through compaction');
      assert.equal(fragments.now[k * ROW + 3], copy ? x - 5 : x);
    }
    source.step(STEP);
    assert.equal(fragments.count, 4, 'each death triggers only once');
    source.end(true);
    source.step(STEP);
    assert.equal(fragments.count, 0, 'cutting the effect clears it without a new burst');
  }

  const repelled = start(compileEffect(() => ({
    nInitialParticles: 3, op: [{ class: 'BasicMovement' }],
    force: [{ class: 'IntraParticleForce', flRepulsionMinDistance: 0, flRepulsionMaxDistance: 20, flRepulsionMaxStrength: 400 }],
  }), 'repelled')!);
  repelled.step(STEP);
  for (const [j, x] of [0, 10, 30].entries()) repelled.now[j * ROW] = repelled.now[j * ROW + 3] = x;
  repelled.step(STEP);
  assert.ok(repelled.now[0] < 0 && repelled.now[ROW] > 10 && Math.abs(repelled.now[0] + repelled.now[ROW] - 10) < 1e-5, 'nearby drops push apart equally');
  assert.equal(repelled.now[2 * ROW], 30, 'repulsion stops at the cutoff');

  const napalm = start(compileEffect(name => systems[name], 'particles/abilities/inferno/inferno_napalm_spray_projectile_child_blob.vpcf', known)!);
  for (let i = 0; i < 4; i++) {
    napalm.step(STEP);
    napalm.settle();
  }
  const before = state(napalm);
  napalm.part = 0.5;
  draw.fill([napalm], 1);
  const surface = scene.children.find(child => child instanceof MarchingCubes);
  assert.ok(surface?.visible && surface.count > 0 && surface.geometry.drawRange.count === surface.count, 'napalm draws a liquid surface');
  const vertices = surface.positionArray.slice(0, 3 * surface.count);
  assert.ok(vertices.every(Number.isFinite) && surface.normalArray.subarray(0, vertices.length).every(Number.isFinite));
  assert.deepEqual(state(napalm), before, 'interpolating the surface preserves the simulation');
  draw.fill([], 1);
  assert.ok(!surface.visible, 'seeking out of the effect clears the surface');
  draw.fill([napalm], 1);
  assert.ok(surface.visible);
  assert.deepEqual(surface.positionArray.subarray(0, 3 * surface.count), vertices, 'rewind rebuilds the same field without residue');
  const spread = start(napalm.system);
  spread.step(STEP);
  for (let i = 0; i < spread.count; i++) spread.now[i * ROW] = i * 16 - 120;
  draw.fill([spread], 1);
  const separated = surface.children.find(child => child instanceof THREE.InstancedMesh);
  assert.ok(separated?.visible && separated.count === spread.count && separated.count > 0, 'each subcell drop stays visible');
  assert.equal(surface.geometry.drawRange.count, 0, 'the dense surface was cleared');
  surface.updateMatrix();
  const transform = new THREE.Matrix4();
  for (let i = 0; i < spread.count; i++) {
    separated.getMatrixAt(i, transform);
    const center = new THREE.Vector3().setFromMatrixPosition(transform).applyMatrix4(surface.matrix);
    assert.ok(center.distanceTo(new THREE.Vector3().fromArray(spread.now, i * ROW)) < 1e-4, 'each drop follows its simulated center');
  }
  draw.fill([napalm], 1);
  assert.ok(!separated.visible && surface.geometry.drawRange.count > 0, 'rewind removes the dispersed drops');

  // Rem asleep on an ally's back, who holds a candle.
  const rem = start(compileEffect((name) => systems[name], 'particles/abilities/familiar/familiar_tagalong_entity.vpcf', known)!);
  for (let i = 0; i < 40; i++) {
    rem.step(STEP);
    rem.settle();
  }
  const find = (system: System, name: string): System | undefined => system.system.path.endsWith(`/${name}.vpcf`) ? system : system.children.map((child) => find(child, name)).find(Boolean);
  const [body, flame] = ['familiar_tagalong_entity_model', 'familiar_tagalong_entity_candle_flame'].map((name) => find(rem, name)!);
  assert.equal(body.count, 1);
  assert.ok(flame.count > 0);
  const { muzzle_fx: wick } = attachments['heroes_wip-familiar-familiar_wip'];
  const candle = Math.hypot(...[0, 1, 2].map((k) => body.points[POINT_SIZE + k] - body.now[k]));
  assert.ok(Math.abs(candle - Math.hypot(...wick) * 0.6) < 1, `the candle is ${candle} from her feet`);

  // Ivy's vine hangs between two allies and does not fall off them.
  const vine = start(compileEffect((name) => systems[name], 'particles/abilities/tengu/tengu_tether_beam_vines_straight_cable.vpcf', known)!);
  for (let i = 0; i < 300; i++) {
    vine.step(STEP);
    vine.settle();
  }
  const heights = Array.from({ length: vine.count }, (_, i) => vine.now[i * ROW + 2]);
  assert.equal(heights.length, 9);
  assert.ok(Math.min(...heights) < 55 && Math.min(...heights) > -20, `the vine hangs down to ${Math.min(...heights)}`);

  const files = new Set(readdirSync(`${FX}/textures`));
  for (const name of asked) assert.ok(files.has(`${name}.webp`), `texture ${name}`);
  draw.dispose();
  assert.equal(surface.parent, null);
}

/** What the demo names has to be there to be played. */
export function checkEffectStream(replay: Replay) {
  const { ids, effect, tick, stop, first, point, anchor, anchors, heroes, setups } = replay.effects!;
  assert.ok(effect.length > 10000);
  assert.deepEqual(ids.filter((id) => !index.effects[id]), [], 'every effect of the demo is exported');
  for (let i = 0; i < effect.length; i++) {
    assert.ok(!i || tick[i] >= tick[i - 1]);
    assert.ok(stop[i] < 0 || stop[i] >= tick[i]);
  }
  assert.equal(first[effect.length], anchor.length);
  assert.ok(anchor.every((i) => i < anchors.length));
  const lost = Array.from(effect.keys()).filter((i) => !point.subarray(first[i], first[i + 1]).some((at) => at === 0 || at === SETUP));
  assert.ok(lost.length <= 5, `${lost.length} effects are nowhere`);
  assert.deepEqual([...new Set(heroes)].filter((i) => i >= 0).sort((a, b) => a - b), replay.heroes.map((_, i) => i), 'effects follow every hero');
  assert.ok(setups.length > 0);

  const { attached } = modifierParticles as { attached: Record<string, string> };
  // One of them names a file that the game does not have.
  assert.ok(Object.values(attached).filter((id) => !index.effects[BigInt(id).toString(36)]).length <= 1, 'the effects of modifiers are exported');
  const starting = new Map<string, number[]>();
  effect.forEach((kind, i) => {
    const name = index.effects[ids[kind]].split('/').at(-1)!;
    const list = starting.get(name);
    if (list) list.push(i);
    else starting.set(name, [i]);
  });
  for (const i of starting.get('health_pack_floating_world') ?? []) {
    const rows = point.subarray(first[i], first[i + 1]);
    const model = rows.indexOf(10);
    assert.ok(model >= 0 && anchor[first[i] + model] === anchor[first[i] + rows.indexOf(0)], 'the apple starts on its pickup');
  }
  /** Whether an effect hangs from all of these heroes over the same time. */
  const shows = (names: string[], from: number, to: number, on: number[]) => names.some((name) => starting.get(name)?.some((i) => {
    if (Math.abs(tick[i] - from) > 8 || Math.abs(stop[i] - to) > 8) return false;
    const held = Array.from(anchor.subarray(first[i], first[i + 1]), (at) => heroes[at]);
    return on.every((hero) => held.includes(hero));
  }));
  for (const event of replay.modifiers ?? []) {
    const names = STATUSES[`${event.phase ?? ''}${event.ability}`];
    assert.ok(names && shows(names, event.tick, event.end, [event.to]), `${event.ability} at ${event.tick} has its effect`);
  }
  /** Whether an effect of that name starts within some ticks, on that hero. */
  const starts = (names: RegExp) => {
    const at = new Set<number>(), on = new Set<string>();
    for (const [name, list] of starting) {
      if (!names.test(name)) continue;
      for (const i of list) {
        at.add(tick[i]);
        for (const held of anchor.subarray(first[i], first[i + 1])) if (heroes[held] >= 0) on.add(`${tick[i]} ${heroes[held]}`);
      }
    }
    return (from: number, within: number, hero = -1, before = within) => Array.from({ length: before + within + 1 }, (_, k) => from - before + k)
      .some((when) => hero < 0 ? at.has(when) : on.has(`${when} ${hero}`));
  };
  const contact = starts(/melee.*impact|melee_impact|parry/), flash = starts(/muzzle_flash|weapon_firing/), travel = starts(/^mirage_teleport/), burst = starts(/explo|impact/);
  assert.ok(replay.hits.every((hit) => !hit.melee || contact(hit.tick, 4)), 'every melee hit has its impact');
  const fired = replay.shots.filter(({ hero }) => hero >= 0);
  // Violet's brush flicks a few ticks before its paint flies. Abilities that throw something also count as shots, without a flash.
  const flashed = fired.filter((shot) => flash(shot.tick, 2, shot.hero, 8)).length;
  assert.ok(flashed > fired.length * 0.94, `${flashed} of ${fired.length} shots have their muzzle flash`);
  assert.ok(replay.casts.every((cast) => cast.ability !== 'mirage_teleport' || travel(cast.tick, 8, cast.hero)), 'travel has its wind');
  for (const { ability, start, pos } of replay.projectiles) {
    if (!/rocket_barrage/.test(ability ?? '')) continue;
    assert.ok(burst((start + pos.length / 3 - 1) * replay.ticksPerSample, 8), 'every rocket has its explosion');
  }
  for (const link of replay.links ?? []) assert.ok(shows(LINKS[link.ability] ?? [], link.tick, link.end, [link.from, link.to]), `${link.ability} at ${link.tick} has its line`);
}

/** What the game shows on a hero for as long as a status lasts. */
const STATUSES: Record<string, string[]> = {
  citadel_ability_sticky_bomb: ['bebop_sticky_bomb_debuff'],
  ability_ratking_ratarmor: ['ratking_ratshield_start'],
  ability_bookworm_knightbarrier: ['bookworm_shield'],
  ability_flame_dash: ['inferno_flame_dash', 'inferno_flame_dash_tag_enemy'],
  citadel_ability_chrono_pulse_grenade: ['tech_resist_debuff'],
  warningability_warden_lock_down: ['warden_keep_out_debuff'],
  immobilizedability_warden_lock_down: ['warden_lockdown_root'],
  ability_afterburn: ['inferno_afterburn_debuff'],
  citadel_ability_storm_cloud: ['gigawatt_storm_cloud_cast_enemy'],
  ability_doorman_bomb: ['doorman_bell_debuff'],
  ability_priest_flashbang: ['priest_flashbang_burn'],
  mirage_fire_beetles: ['mirage_fire_beetles_debuff'],
  upgrade_toxic_bullets: ['burning_bullets_tgt'],
  upgrade_spirit_burn: ['spirit_burn_debuff'],
};
/** What it strings between two of them. */
const LINKS: Record<string, string[]> = {
  ability_artist_tether: ['artist_immobilize_buildup'],
  ability_life_drain: ['ghost_life_drain'],
  citadel_ability_hook: ['bebop_hook_retrieve'],
  citadel_ability_tangotether: ['tengu_tether'],
  citadel_ability_bull_heal: ['abrams_siphon_life_debuff'],
  citadel_ability_tengu_airlift: ['tengu_airlift_grab'],
};
