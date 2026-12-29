import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as THREE from 'three';

import { replayFixture } from './replayFixture.ts';
import { abilityId } from '../src/replay/ability.ts';
import type { Replay, Shot } from '../src/replay/types.ts';
import { bulletEffects, createBullets, flightAt, flightsOf, matchHits, weaponOf } from '../src/viewer/bullets.ts';
import type { Weapons } from '../src/viewer/bullets.ts';
import { compileEffect, drawDistance, System } from '../src/viewer/effectSim.ts';
import type { SystemData } from '../src/viewer/effectSim.ts';

export const weapons: Weapons = JSON.parse(readFileSync(new URL('../public/game/fx/weapons.json', import.meta.url), 'utf8'));
const { effects } = JSON.parse(readFileSync(new URL('../public/game/fx/index.json', import.meta.url), 'utf8'));

const near = (value: THREE.Vector3, expected: number[], what: string) =>
  assert.ok(value.distanceTo(new THREE.Vector3(...expected)) < 0.01, `${what}: ${value.toArray()} instead of ${expected}`);

export function checkBullets() {
  const table: Weapons = { 1: { speed: 3000, tracer: 'a', impact: 'b' }, 2: { speed: 24000, bullets: [[0, 0], [2, 0], [0, 2]], stray: 0.5 } };
  const shot: Shot = { tick: 0, hero: 0, team: 0, weapon: 1, x: 0, y: 0, z: 0, pitch: 0, yaw: 90 };
  const hit = { tick: 20, attacker: 0, victim: 1, damage: 30, impact: { weapon: 1, x: 0, y: 1200, z: 0 } };
  const replay = replayFixture({ tickRate: 64, shots: [shot], hits: [hit] });
  const match = (more: Partial<Replay>) => matchHits({ ...replay, ...more }, table);
  const near12 = { ...hit, impact: { ...hit.impact, y: 12 } };
  assert.equal(match({})[0]?.[0], hit, 'a slow bullet is matched when it arrives');
  assert.ok(!match({ hits: [near12] })[0], 'nearby damage cannot claim a much earlier shot');
  assert.ok(!match({ hits: [{ ...hit, tick: 50 }] })[0], 'stale shot');
  assert.ok(!match({ shots: [{ ...shot, yaw: 60 }] })[0], 'wrong direction');
  assert.ok(!match({ shots: [{ ...shot, maxRange: 500 }] })[0], 'out of range');
  assert.ok(!match({ hits: [{ ...hit, impact: { ...hit.impact, weapon: 2 } }] })[0], 'damage of another weapon');
  const two = match({ shots: [shot, { ...shot, tick: 12 }] });
  assert.ok(two[0] && !two[1], 'the shot that would arrive then did the damage');
  assert.equal(match({ hits: [hit, { ...hit, victim: 2 }] })[0]?.length, 2, 'a shotgun can hit two at once');

  const at = new THREE.Vector3();
  const barrel = new THREE.Vector3(15, 24, 8);
  const [flown] = flightsOf(replay, 0, table[1], [hit], barrel, null);
  near(flightAt(flown, 0, at), [15, 24, 8], 'a bullet leaves the barrel');
  near(flightAt(flown, 20 / 64, at), [0, 1200, 0], 'and arrives on the tick of the damage');
  assert.deepEqual(flown.landings.map(({ on, time }) => [on, time]), [['hero', 20 / 64]]);
  near(flightAt(flightsOf(replay, 0, table[1], [], new THREE.Vector3(500, 0, 0), null)[0], 0, at), [0, 0, 0], 'a stale barrel is ignored');

  const wall = (from: THREE.Vector3, way: THREE.Vector3, far: number) => way.y > 0 ? Math.min(far, Math.max(0, (300 - from.y) / way.y)) : far;
  const [stopped] = flightsOf(replay, 0, table[1], [], barrel, wall);
  near(flightAt(stopped, stopped.time, at), [0, 300, 0], 'the barrel does not redirect the hit on a wall');
  near(stopped.landings[0].normal, [0, -1, 0], 'which faces the bullet');

  const [lobbed] = flightsOf(replay, 0, { speed: 800, gravity: 1, life: 1 }, [], undefined, null);
  near(flightAt(lobbed, 1, at), [0, 800, -400], 'a lob falls');

  const pellets = { ...replay, shots: [{ ...shot, weapon: 2, spread: 2, yaw: 0 }] };
  const spray = flightsOf(pellets, 0, table[2], [], undefined, null);
  const turn = spray.map(({ way }) => [Math.atan2(way.y, way.x), Math.asin(-way.z)].map(THREE.MathUtils.radToDeg));
  assert.ok(Math.abs(turn[0][0]) < 1e-6 && Math.hypot(turn[1][0] - 2, turn[1][1]) <= 1.01 && Math.hypot(turn[2][0], turn[2][1] - 2) <= 1.01, 'pellets keep their pattern');
  assert.deepEqual(flightsOf(pellets, 0, table[2], [], undefined, null).map(({ way }) => way.toArray()), spray.map(({ way }) => way.toArray()), 'also after rewinding');
  const aimed = { ...hit, tick: 1, impact: { weapon: 2, x: 200, y: 7, z: 0 } };
  assert.equal(flightsOf(pellets, 0, table[2], [aimed], undefined, null).filter((flight) => flight.landings.length).length, 3, 'close pellets land on the same hero');

  const trooper = weapons[abilityId('trooper_normal')];
  assert.equal(weaponOf(weapons, { ...shot, weapon: abilityId('trooper_normal'), speed: 900 }), trooper.lob, 'troopers lob at objectives');
  assert.deepEqual([trooper.speed, weapons[abilityId('citadel_weapon_shiv_set')].bullets?.length], [12000, 6]);
  assert.equal(weaponOf(weapons, { ...shot, weapon: abilityId('citadel_ability_chrono_pulse_grenade') }), undefined, 'the demo records grenades itself');
  assert.deepEqual([...bulletEffects({ ...replay, shots: [{ ...shot, extra: [{ id: 'x' }] }] }, table, { x: 'c' })], ['a', 'b', 'c']);
  checkSkipped(replay, table);
  console.log('bullets ok');
}

/** Leaving out what cannot show must not leave out what can. */
function checkSkipped(replay: Replay, table: Weapons) {
  const render = [{ class: 'RenderSprites' }], emit = [{ class: 'InstantaneousEmitter', nParticlesToEmit: 1 }];
  const op = [{ class: 'Decay' }, { class: 'SetChildControlPoints' }, { class: 'SetFloat' }];
  const files: Record<string, SystemData> = {
    near: { emit, render }, astray: { emit, render, init: [{ class: 'CreateWithinSphereTransform', TransformInput: { nControlPoint: 3 } }] },
    brief: { emit, render, op, flConstantLifespan: 0.1, flMaxDrawDistance: 4000 }, holder: { flMaxDrawDistance: 9000, child: [{ ref: 'brief' }] },
  };
  const systemOf = (name: string) => compileEffect((path) => files[path], name);
  const beside = new THREE.Vector3(0, 5000, 4000);
  const flying = (name: string) => {
    const out: System[] = [];
    const bullets = createBullets({ ...replay, hits: [] }, { 1: { ...table[1], tracer: name } }, {}, systemOf, { eye: [0, 0, 0], ground: () => undefined }, () => undefined);
    bullets.setTrace((from, way, far) => Math.min(far, (300 - from.y) / way.y));
    bullets.update(4, 4, 1, Infinity, ({ center, radius }) => center.distanceTo(beside) < radius, out);
    return out.length;
  };
  assert.deepEqual([flying('near'), flying('astray')], [0, 1], 'only a tracer that starts elsewhere shows far beside the way of its bullet');

  let barrel: THREE.Vector3 | undefined;
  const rounds = createBullets({ ...replay, hits: [] }, { 1: { ...table[1], tracer: 'near' } }, {}, systemOf,
    { eye: [0, 0, 0], ground: () => undefined }, () => barrel);
  const tracer = (tick: number, advancing = false) => {
    const drawn: System[] = [];
    rounds.update(tick, tick, 1, Infinity, () => true, drawn, advancing);
    return drawn[0].points[0];
  };
  const unposed = tracer(1);
  barrel = new THREE.Vector3(10, 0, 0);
  assert.equal(tracer(1, true), unposed, 'an in-flight tracer does not jump to a late model during playback');
  assert.ok(tracer(1) > unposed, 'a paused tracer picks up the muzzle when the shooter loads');
  assert.ok(tracer(2, true) > 0);
  barrel.x = -10;
  assert.ok(tracer(3, true) > 0, 'continuous playback keeps the muzzle at the time of the shot');
  rounds.reset();
  assert.ok(tracer(3) < 0, 'seeking rebuilds the tracer from the selected pose');
  barrel = undefined;
  assert.ok(tracer(3, true) < 0, 'losing sight of the shooter does not move a shot in flight');
  const hidden = tracer(3);
  rounds.reset();
  assert.equal(hidden, tracer(3), 'orbiting out of sight while paused matches a fresh seek without the shooter');
  barrel = new THREE.Vector3(10, 0, 0);
  assert.ok(tracer(3) > 0, 'the shot uses the visible muzzle again on the way back');

  const holder = systemOf('holder')!, brief = systemOf('brief')!;
  assert.deepEqual([drawDistance(holder), drawDistance(brief)], [4000, 4000], 'an effect is drawn as far as what it is made of');
  assert.equal(brief.lone.length, 1, 'only control points are set without particles');
  const root = new System(brief, 1, { world: { eye: [0, 0, 0], ground: () => undefined }, bodies: [] });
  root.step(1 / 64);
  assert.deepEqual([root.count, root.over()], [1, false]);
  for (let k = 0; k < 10; k++) root.step(1 / 64);
  assert.deepEqual([root.count, root.over()], [0, true], 'a burst is over with its last particle');
}

/** Every bullet of a demo has its tracer. */
export function checkTracers(replay: Replay) {
  const unknown = new Set(replay.shots.filter((shot) => shot.hero >= 0 && !weaponOf(weapons, shot) && shot.weapon !== abilityId('citadel_ability_chrono_pulse_grenade')).map((shot) => shot.weapon));
  const files = new Map<string, object>();
  const missing = [...bulletEffects(replay, weapons, effects)].filter((name) => {
    const group = name.split('/').slice(0, name.split('/').length > 2 ? 2 : 1).join('-');
    if (!files.has(group)) files.set(group, JSON.parse(gunzipSync(readFileSync(new URL(`../public/game/fx/systems/${group}.bin`, import.meta.url))).toString()));
    return !(`particles/${name}.vpcf` in files.get(group)!);
  });
  console.log('  weapons without a bullet:', [...unknown].join(' ') || 'none');
  assert.deepEqual(missing, [], 'tracers that were not exported');
}

if (import.meta.main) checkBullets();
