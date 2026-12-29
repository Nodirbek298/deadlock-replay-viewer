import assert from 'node:assert/strict';
import { openAsBlob } from 'node:fs';
import * as THREE from 'three';
import type { Entity } from '@deademx/deadlock';

import { abilityId, abilityIndex } from '../src/replay/ability.ts';
import { deademParser, recordCooldown } from '../src/replay/deadem.ts';
import { findFights } from '../src/replay/fights.ts';
import { Playback } from '../src/replay/playback.ts';
import { firstAtOrAfter, heroTimeline, lastAtOrBefore } from '../src/replay/timeline.ts';
import { zoomAt } from '../src/replay/zoom.ts';
import { formatClock, sampleHero } from '../src/replay/sample.ts';
import type { HeroState } from '../src/replay/sample.ts';
import { CHANNEL, DASH, LIGHT_MELEE, MANTLE, MELEE, MELEE_LUNGE, MELEE_WINDUP, ON_GROUND, PARRY, RELOAD, RELOAD_STEP, SLIDE, SPRINT, WINDUP, ZIPLINE } from '../src/replay/types.ts';
import type { Cooldown, HeroTrack, Replay } from '../src/replay/types.ts';
import { recordedStride } from '../src/replay/stride.ts';
import { createLocomotion, strideOffsets } from '../src/animation/locomotion.ts';
import { heroAnimator } from '../src/animation/animator.ts';
import { applyLight, coverage, thin } from '../src/viewer/lighting.ts';
import { mapMeshes, orbitCutaway, packMapMesh, prepareMapMesh } from '../src/viewer/map.ts';
import { createWalls } from '../src/viewer/walls.ts';
import { footContacts, grounded } from '../src/viewer/heroModel.ts';
import { damageCounters, damageReport, damageTimeline, reduction, sumShares } from '../src/viewer/damage.ts';
import { flightAt, flightsOf, matchHits } from '../src/viewer/bullets.ts';
import { createShots } from '../src/viewer/shots.ts';
import { checkLightning } from './lightningCheck.ts';
import { checkParts } from './partsCheck.ts';
import { checkSight } from './sightCheck.ts';
import { checkWarps } from './warpCheck.ts';
import { checkBones } from './boneCheck.ts';
import { checkBullets, weapons } from './bulletCheck.ts';
import { checkShots } from './shotCheck.ts';
import { checkFalls } from './fallCheck.ts';
import { checkFlights } from './flightCheck.ts';
import { checkAbsorption } from './absorptionCheck.ts';
import { checkAudio } from './audioCheck.ts';
import { checkRecording } from './recordingCheck.ts';
import { checkRecipes, checkRecorded } from './recipeCheck.ts';
import { checkCharges } from './chargeCheck.ts';
import { checkCombatData, checkUltimate } from './combatDataCheck.ts';
import { checkIcons, checkReplayIcons } from './iconCheck.ts';
import { checkHits } from './hitCheck.ts';
import { checkParticles, checkLifetime } from './particleCheck.ts';
import { checkTasks, testLibrary } from './taskCheck.ts';
import { checkFigures, checkUnits } from './unitCheck.ts';
import { checkMapDraw } from './mapDrawCheck.ts';
import { checkMapLoad } from './mapLoadCheck.ts';
import { checkTextures } from './textureCheck.ts';
import { checkLocomotion } from './locomotionCheck.ts';
import { checkMapMaterials } from './mapMaterialCheck.ts';
import { checkMuzzles } from './muzzleCheck.ts';
import { checkSnow } from './snowCheck.ts';
import { checkGrade } from './gradeCheck.ts';
import { checkShoulder } from './shoulderCheck.ts';
import { checkCamps, checkMinimap } from './minimapCheck.ts';
import { checkCamera } from './cameraCheck.ts';
import { checkDashTrails } from './dashTrailsCheck.ts';
import { switchPlayer } from '../src/replay/spectator.ts';
import { isLowHealth } from '../src/viewer/vitals.ts';
import { checkTransport } from './transportCheck.ts';
import { checkBeamWidth, checkZiplines } from './ziplineCheck.ts';
import { checkStamina } from './staminaCheck.ts';
import { checkDelayedHits } from './delayedHitCheck.ts';
import { checkTransactions } from './transactionCheck.ts';
import { checkModifiers, checkSlots } from './modifierCheck.ts';
import { checkObjectives } from './objectiveCheck.ts';
import { checkPulses, checkPulseEffects } from './pulseCheck.ts';
import { checkPickups } from './pickupCheck.ts';
import { checkEffects, checkEffectStream } from './effectCheck.ts';
import { checkBodies } from './bodyCheck.ts';
import { checkEffectsPlay } from './effectPlayCheck.ts';
import { checkPlates } from './plateCheck.ts';
import { checkAssets } from './assetCheck.ts';
import { checkFieldCache, compareFieldReads } from './fieldCheck.ts';
import { checkUpgrades } from './upgradeCheck.ts';
import { checkKillData } from './killDataCheck.ts';
import { checkHeroes } from './heroCheck.ts';
import { checkPlayerData, checkPlayerState } from './playerDataCheck.ts';
import { checkHeroStats, checkInvestment } from './heroStatsCheck.ts';
import { checkAirJumps } from './airJumpCheck.ts';
import { checkDashTiming } from './dashTimingCheck.ts';
import { checkModels, checkSeeks } from './poses.ts';

function surface(name: string) {
  const material = new THREE.MeshStandardMaterial({ name });
  const geometry = new THREE.PlaneGeometry(128, 128);
  geometry.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 0.5, 0.25, 0, 0, 0, 0, 2, 1, 1], 3));
  return new THREE.Mesh(geometry, material);
}
const focus = new THREE.Vector2();
const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
const hole = { value: 0 };
const cutaway = orbitCutaway(focus, undefined, undefined, hole);
cutaway(shader);
assert.ok(shader.fragmentShader.includes('#include <clipping_planes_fragment>'));
assert.ok(shader.fragmentShader.includes('vViewPosition.z < orbitFocus.x'));
assert.ok(shader.fragmentShader.includes('dot(vNormal, relative) < -base * up') &&
  shader.fragmentShader.includes('height > -base && !slope'), 'orbit cutaway keeps ramps that pass under the hero');
assert.equal(shader.uniforms.holeDepth, hole);
focus.set(320, 75);
assert.equal(shader.uniforms.orbitFocus.value, focus, 'camera changes update the map without recompiling');

const stone = surface('stone');
assert.ok(shader.fragmentShader.includes(coverage('kept')), 'walls thin out smoothly, not in a pattern of holes');
let rest = 0;
stone.onAfterRender = () => { rest++; };
thin(stone, () => hole.value > 0);
const draw = (depth: number) => {
  hole.value = depth;
  const { onBeforeRender, onAfterRender, material } = stone;
  (onBeforeRender as () => void)();
  const during = material.alphaToCoverage;
  (onAfterRender as () => void)();
  return [during, material.alphaToCoverage];
};
assert.deepEqual([draw(60), draw(0)], [[true, false], [false, false]], 'and only while they are drawn, so that they keep their shaders and shadows');
assert.equal(rest, 2, 'a map surface still draws the rest of its stretches');
const map = new THREE.Group().add(surface('voting_machine_npr'), stone);
assert.deepEqual(mapMeshes(map), [stone]);
assert.deepEqual(map.children, [stone]);

const lit = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
applyLight(lit);
assert.ok(lit.uniforms.lightColor && lit.fragmentShader.includes('reflectedLight.indirectDiffuse ='), 'surfaces receive baked light');
assert.match(lit.fragmentShader, /#ifdef LIGHTMAP\s+if \(vLight\.x > 0\.0\)[^#]*smoothstep\([^;]*\)[^#]*reflectedLight\.indirectDiffuse/,
  'only underlit surfaces with lightmap coordinates keep ambient fill');
assert.ok(lit.uniforms.lightmap && lit.vertexShader.includes('vLight = _light;'), 'walls and streets take theirs from the lightmap');
assert.notEqual(orbitCutaway(focus, new THREE.DataTexture()).cacheKey(), cutaway.cacheKey(), 'snowy streets need their own sampler layout');
const beamMesh = surface('shrine_sapphire_light_beams');
Object.assign(beamMesh.material, { transparent: true, depthWrite: false, userData: { additive: true, tintedGlow: true } });
prepareMapMesh(beamMesh);
assert.equal(beamMesh.material.blending, THREE.AdditiveBlending);
assert.equal(beamMesh.material.defines?.TINTED_GLOW, 1);
assert.ok(beamMesh.material.vertexColors && beamMesh.material.polygonOffset, 'decals keep their tint and stay in front of their wall');
const rayOrigin = new THREE.Vector3(0, 0, 4);
const down = new THREE.Vector3(0, 0, -1);
assert.equal(createWalls(beamMesh)(rayOrigin, down, 12), 12, 'light beams do not block the camera');
assert.equal(createWalls(surface('stone'))(rayOrigin, down, 12), 4);
const leaves = surface('park_tree_leaves_01');
leaves.material.alphaTest = 0.5;
assert.equal(createWalls(leaves)(rayOrigin, down, 12), 12, 'leaf cards do not obstruct the camera');
beamMesh.geometry.rotateX(0.7).translate(300, -200, 50);
const before = beamMesh.geometry.clone().attributes;
packMapMesh(beamMesh);
const { spot, position, uv: placed, color: paint } = beamMesh.geometry.attributes as Record<string, THREE.BufferAttribute>;
const { spotGrid, uvGrid, paintLow, paintRange } = beamMesh.material.userData.uniforms;
const near = (actual: number, expected: number, step: number, what: string) => assert.ok(Math.abs(actual - expected) <= step, `${what}: ${actual} for ${expected}`);
const corner = new THREE.Vector3();
for (let i = 0; i < position.count; i++) {
  corner.fromBufferAttribute(position, i).multiplyScalar(spotGrid.value.w).add(spotGrid.value);
  const code = spot.array[i * 4 + 3], [s, t] = [code % 256 / 127 - 1, (code >> 8) / 127 - 1], facing = new THREE.Vector3(1 - Math.abs(s) - Math.abs(t), s, t).normalize();
  for (let k = 0; k < 3; k++) {
    near(corner.getComponent(k), before.position.getComponent(i, k), 0.002, 'a vertex stays in its place');
    near(facing.getComponent(k), before.normal.getComponent(i, k), 0.006, 'and faces the same way');
  }
  for (let k = 0; k < 2; k++) near(placed.getComponent(i, k) * uvGrid.value.z + uvGrid.value.getComponent(k), before.uv.getComponent(i, k), 1e-5, 'its texture');
  for (let k = 0; k < 4; k++) {
    near(paint.getComponent(i, k) * paintRange.value + paintLow.value.getComponent(k), k < 3 ? before.color.getComponent(i, k) : 0, paintRange.value / 500, 'paint above 1 stays bright and glows nowhere by itself');
  }
}
position.onUploadCallback();
assert.ok(!position.array.length, 'only the graphics card keeps them');
checkMapMaterials();
console.log('map materials ok');
await checkAssets();
await checkHeroes();
checkFieldCache();

const state = {} as HeroState;

const hero: HeroTrack = {
  player: 'p',
  heroId: 1,
  hero: 'h',
  team: 0,
  pos: new Float32Array([0, 0, 0, 100, 0, 0, 5000, 0, 0, 5000, 0, 0]),
  ang: new Float32Array([355, 350, 5, 10, 0, 10, 0, 10]),
  motion: new Float32Array([10, 300, 0, 0, 350, 0, 300, 0.0625, 0, 0, 0, 0, 0, 0, 0, 0]),
  health: new Uint16Array([500, 400, 300, 0]),
  maxHealth: new Uint16Array([500, 500, 500, 500]),
  souls: new Uint32Array(4),
  moves: new Uint16Array(4),
};
const synthetic: Replay = {
  tickRate: 64,
  ticksPerSample: 4,
  sampleCount: 4,
  clock: new Float32Array(4),
  heroes: [hero],
  kills: [],
  hits: [],
  casts: [],
  objectives: [],
  ziplines: [],
  shots: [],
  unitStride: 2,
  units: [],
  projectiles: [],
};

for (const speed of [0.25, 0.5, 1, 1.5, 2, 4, 8, 16]) {
  const player = new Playback({ ...synthetic, sampleCount: 6 });
  player.toggle();
  player.advance(100, speed);
  assert.equal(player.advance(115.625, speed), speed);
  player.toggle();
  assert.equal(player.advance(200, speed), speed, 'pause freezes the clock');
  player.toggle();
  player.seek(3);
  assert.equal(player.advance(5000, speed), 3, 'no time from before the seek');
  assert.equal(player.advance(5015.625, speed), 3 + speed);
  assert.equal(player.advance(5500, 8), player.lastTick);
  assert.equal(player.playing, false);
  player.toggle();
  assert.equal(player.tick, 0, 'play at the end restarts');
  player.seek(-100);
  assert.equal(player.advance(6000, speed), 0);
}

{
  const player = new Playback(synthetic);
  player.toggle();
  player.seek(2.5);
  player.step(-1);
  assert.equal(player.playing, false);
  assert.equal(player.tick, 2);
  player.seek(2.5);
  player.markIn();
  player.markOut();
  assert.equal(player.loopEnd, undefined, 'the same displayed tick cannot start and end a loop');
  player.seek(5.25);
  player.step(1);
  assert.equal(player.tick, 6);
  player.seek(6.8);
  player.markOut();
  assert.equal(player.tick, 6, 'paused end snaps to the selected tick');
  player.toggle();
  assert.equal(player.tick, 2, 'play from loop end restarts at the first tick');
  assert.equal(player.advance(0, 1), 2);
  assert.equal(player.advance(15.625, 1), 3);
  assert.equal(player.advance(46.875, 8), 3, 'carry overshoot through multiple loops');
  assert.equal(player.wraps, 4, 'one frame can traverse the entire loop and land on the same tick');
  player.seek(7);
  assert.equal(player.wraps, 0);
  assert.equal(player.loopStart, undefined, 'seeking outside exits the loop');
  player.markIn();
  player.seek(player.lastTick);
  player.markOut();
  player.toggle();
  assert.equal(player.tick, 7, 'loop to the end of the replay');
  player.clearLoop();
  assert.equal(player.loopEnd, undefined);
  player.seek(player.lastTick);
  player.markIn();
  assert.equal(player.loopStart, undefined);
  player.step(1);
  assert.equal(player.tick, player.lastTick);
  player.seek(0);
  player.step(-1);
  assert.equal(player.tick, 0);
}

const events = [
  { tick: 4, hero: 0, ability: 'dash' },
  { tick: 4, hero: 0, ability: 'upgrade_item' },
  { tick: 8, hero: 0, ability: 'throw' },
];
assert.equal(firstAtOrAfter(events, 4), 0);
assert.equal(lastAtOrBefore(events, 4), events[1]);
assert.equal(lastAtOrBefore(events, 3.99), undefined);
assert.equal(firstAtOrAfter([], 8), 0);
const equipment = heroTimeline({ ...synthetic, heroes: [{
  ...hero,
  meshGroups: [
    { tick: 0, mask: 183240753217n },
    { tick: 4, mask: 183240753409n },
    { tick: 8, mask: 183240753217n },
  ],
  bodies: [{ tick: 9, body: 'rabbit' }, { tick: 10 }],
  hidden: [{ tick: 6, active: true }, { tick: 7, active: false }],
  alternateForm: [{ tick: 2, active: true }, { tick: 3, active: false }],
}] }, 0);
for (const tick of [0, 4, 8, 6, 0]) {
  equipment.update(tick);
  assert.equal(equipment.pose.meshMask, tick < 4 || tick >= 8 ? 183240753217n : 183240753409n);
}
for (const tick of [2, 3, 4, 6, 7, 8, 9, 10]) {
  equipment.update(tick - 0.25);
  equipment.update(tick);
  assert.ok(equipment.appearanceChanged, `distant heroes refresh at the change on tick ${tick}`);
  equipment.update(tick + 0.25);
  assert.equal(equipment.appearanceChanged, false, 'a steady appearance allows a shared frame');
  equipment.update(tick - 0.25);
  assert.ok(equipment.appearanceChanged, 'rewinding across a change restores the earlier appearance');
}
checkLocomotion();
const viewHero = { ...hero, view: Float32Array.of(350, 356, 90, 20, 4, 62, 50, 45, 90, 0, 0, 0) };
const cameraSample = sampleHero(synthetic, viewHero, 2, state);
assert.deepEqual([cameraSample.cameraPitch, cameraSample.cameraYaw, cameraSample.viewHeight], [5, 360, 76]);
assert.equal(cameraSample.pitch, 0, 'camera tracking does not overwrite aim');
assert.equal(sampleHero(synthetic, viewHero, 6, state).viewHeight, 62, 'no blending through teleports');
assert.equal(sampleHero(synthetic, hero, 2, state).viewHeight, 64, 'older replays keep the fallback');
const scope = [{ tick: 64, context: 1, from: 0, to: -40, duration: 0, spring: 40, bias: 0.5 },
  { tick: 96, context: 2, from: -40, to: 0, duration: 0.125, spring: 0, bias: 0.75 }];
assert.equal(zoomAt(scope, 63, 64), 0);
assert.ok(zoomAt(scope, 90, 64) < -39);
assert.equal(zoomAt(scope, 104, 64), 0);
assert.ok(zoomAt(scope, 100, 64) < 0);
assert.equal(zoomAt(scope, 64, 64), 0);
checkSnow();
checkGrade();
await checkShoulder();
await checkFalls();
checkMinimap();
checkBeamWidth();
checkCamera();
checkDashTiming();
checkAirJumps();
checkPlayerState();
checkSlots();
checkHeroStats();
checkTransport();
assert.deepEqual([[0, 700], [140, 700], [141, 700], [205, 2050], [287, 2050], [288, 2050], [300, 3000]]
  .map(([health, maxHealth]) => isLowHealth({ health, maxHealth })), [false, true, false, true, true, false, true]);
const lineup = [{ ...hero, team: 0, slot: 1 }, { ...hero, team: 1, slot: 0 }, { ...hero, team: 0, slot: 0 }];
assert.equal(switchPlayer(lineup, -1, 'next'), 2);
assert.equal(switchPlayer(lineup, 2, 'previous'), 0);
assert.equal(switchPlayer(lineup, 0, 'next'), 2);
assert.equal(switchPlayer(lineup, 0, 'team'), 1, 'short roster falls back to its first player');
assert.equal(switchPlayer(lineup, 1, 'team'), 2);
assert.equal(switchPlayer(lineup, 1, 'next'), 1, 'a lone player stays selected');
checkDashTrails();
await checkUnits();
checkMapDraw();
checkBones();
await checkMapLoad();
await checkTextures();
const timeline = heroTimeline({ ...synthetic, casts: events }, 0);
assert.equal(timeline.update(4), events[1], 'the label shows the latest use');
assert.equal(timeline.pose.ability, 'dash', 'an item does not interrupt the cast');
timeline.update(7.5);
const forward = { ...timeline.pose };
timeline.update(12);
assert.equal(timeline.state.x, 5000);
assert.equal(timeline.state.health, 0);
assert.equal(timeline.pose.sinceDeath, 0);
timeline.update(7.5);
assert.deepEqual(timeline.pose, forward);
timeline.update(0);
assert.equal(timeline.pose.ability, '');
assert.equal(timeline.pose.sinceCast, Infinity);
const form = heroTimeline({ ...synthetic, heroes: [{ ...hero, alternateForm: [
  { tick: 2, active: true }, { tick: 8, active: false },
] }] }, 0);
for (const tick of [0, 2, 5, 8, 5, 1]) {
  form.update(tick);
  assert.equal(form.pose.alternateForm, tick >= 2 && tick < 8);
}
const changed = heroTimeline({ ...synthetic, heroes: [{ ...hero, bodies: [{ tick: 2, body: 'wolf' }, { tick: 12, body: undefined }] }] }, 0);
for (const tick of [1, 7.5, 12, 7.5]) {
  changed.update(tick);
  assert.equal(changed.pose.body, tick === 7.5 ? 'wolf' : undefined, 'heroes die in their own body');
}
const barrage = 'citadel_ability_rocket_barrage';
const salvo = heroTimeline({ ...synthetic, casts: [{ tick: 0, hero: 0, ability: barrage }],
  projectiles: [1, 2, 20].map((start) => ({ start, team: hero.team, ability: barrage, radius: 5, pos: new Float32Array(3) })),
}, 0);
salvo.update(5);
assert.equal(salvo.pose.channelSeconds, 2 * synthetic.ticksPerSample / 64);
const charged = heroTimeline({
  ...synthetic,
  heroes: [{ ...hero, moves: Uint16Array.of(WINDUP, WINDUP, CHANNEL, 0) }],
  casts: [{ tick: 8, hero: 0, ability: 'ability_artist_tether' }],
}, 0);
assert.equal(charged.update(4), undefined, 'announce a cast only when it is released');
assert.equal(charged.pose.sinceCast, -4 / 64);
assert.equal(charged.pose.windupSeconds, 8 / 64);
assert.equal(charged.pose.channelSeconds, 4 / 64);
const attackTrack = { ...hero, moves: Uint16Array.of(MELEE_WINDUP, MELEE_LUNGE, MELEE, 0) };
const attack = heroTimeline({ ...synthetic, heroes: [attackTrack] }, 0);
attack.update(2);
assert.equal(attack.pose.melee?.strike, 8 / 64);
attack.update(6);
assert.equal(attack.pose.melee?.lunge, 4 / 64);
attack.update(12);
assert.equal(attack.pose.melee, undefined, 'a death interrupts the swing');
const canceled = heroTimeline({ ...synthetic, heroes: [{ ...hero, moves: Uint16Array.of(MELEE_WINDUP, 0, 0, 0) }] }, 0);
canceled.update(1);
assert.equal(canceled.pose.melee?.strike, Infinity, 'a canceled windup has no strike');
const delayedWeapon = { ...hero, moves: Uint16Array.of(RELOAD, RELOAD, RELOAD, 0), reloads: [
  { tick: 0, resume: 0, duration: 8, ready: 8 }, { tick: 2, resume: 6, duration: 8, ready: 12 },
] };
const pausedReload = heroTimeline({ ...synthetic, heroes: [delayedWeapon] }, 0);
for (const [tick, expected] of [[0, 0], [1, 0.125], [2, 0.25], [5, 0.25], [8, 0.5], [4, 0.25]]) {
  pausedReload.update(tick);
  assert.equal(pausedReload.pose.reloadPhase, expected);
  assert.equal(pausedReload.pose.reloadCycle, expected, 'a held reload also holds the weapon mechanism');
}
const reloads = heroTimeline({ ...synthetic, heroes: [{ ...hero, moves: Uint16Array.of(RELOAD, RELOAD, MELEE | LIGHT_MELEE, 0) }] }, 0);
reloads.update(9);
assert.equal(reloads.pose.reloadPhase, undefined);
assert.ok(reloads.pose.melee?.light);
reloads.update(4);
assert.equal(reloads.pose.reloadPhase, 0.5, 'scrubbing back restores reload progress');
const rounds = heroTimeline({ ...synthetic, heroes: [{ ...hero, moves: Uint16Array.of(RELOAD, RELOAD | RELOAD_STEP, RELOAD, 0) }] }, 0);
rounds.update(4);
assert.equal(rounds.pose.reloadPhase, 1 / 3);
assert.equal(rounds.pose.reloadCycle, 1);
rounds.update(8);
assert.equal(rounds.pose.reloadCycle, 1.5);
rounds.update(12);
assert.equal(rounds.pose.reloadCycle, undefined);
rounds.update(2);
assert.equal(rounds.pose.reloadCycle, 0.5);
console.log('playback and timeline ok');

sampleHero(synthetic, hero, 2, state);
assert.equal(state.x, 50, 'position lerps between samples');
assert.equal(state.yaw, 360, 'yaw takes the short way across 0/360');
assert.equal(state.health, 500);
assert.equal(state.pitch, 0);
assert.equal(state.bodyYaw, 0, 'body and view turn independently');
assert.equal(sampleHero(synthetic, hero, 6, state).x, 100, 'teleports snap instead of sliding');
assert.equal(sampleHero(synthetic, hero, 10, state).x, 5000, 'no lerp into a dead sample');
assert.equal(sampleHero(synthetic, hero, 999, state).health, 0, 'clamps past the end');
assert.equal(formatClock(75), '1:15');
assert.equal(formatClock(-30), '-0:30');
console.log('interpolation ok');

// Two enemies trade at close range until one dies; a third hero, alone, takes damage far away.
const samples = 40;
const track = (team: number, x: number, health: (i: number) => number): HeroTrack => ({
  player: '', heroId: 1, hero: '', team,
  pos: new Float32Array(samples * 3).map((_, k) => (k % 3 === 0 ? x : 0)),
  ang: new Float32Array(samples * 2),
  motion: new Float32Array(samples * 4), moves: new Uint16Array(samples),
  health: new Uint16Array(samples).map((_, i) => health(i)),
  maxHealth: new Uint16Array(samples).fill(3000),
  souls: new Uint32Array(samples),
});
const duel: Replay = {
  ...synthetic,
  sampleCount: samples,
  clock: new Float32Array(samples),
  heroes: [
    track(0, 0, (i) => Math.max(0, 3000 - i * 200)),
    track(1, 600, () => 3000),
    track(1, 9000, (i) => 3000 - i * 50),
  ],
  kills: [{ tick: 15 * 4, victim: 0, killer: 1 }],
};
const fights = findFights(duel);
assert.equal(fights.length, 1, 'one fight');
assert.deepEqual(fights[0].heroes, [0, 1], 'the lone hero is not in it');
assert.deepEqual(fights[0].kills, [0]);
console.log('fights ok');

const timers: Record<number, Cooldown[]> = {};
const abilityFields = { m_nSubclassID: 123, m_flCooldownStart: 50, m_flCooldownEnd: 55,
  m_flChargeRechargeStart: 50, m_flChargeRechargeEnd: 65, m_iRemainingCharges: 1 };
const abilityEntity = { class: { name: 'Ability' }, getField: (key: keyof typeof abilityFields) => abilityFields[key] } as Entity;
recordCooldown(timers, abilityEntity, 0, 50, 1 / 64);
recordCooldown(timers, abilityEntity, 2, 50 + 2 / 64, 1 / 64);
assert.deepEqual(timers[123], [{ tick: 0, ready: 320, duration: 320 }], 'only store timer changes');
abilityFields.m_iRemainingCharges = 0;
recordCooldown(timers, abilityEntity, 64, 51, 1 / 64);
assert.equal(lastAtOrBefore(timers[123], 64)?.ready, 960, 'last charge waits for recharge');
abilityFields.m_flChargeRechargeEnd = abilityFields.m_flCooldownEnd = 0;
recordCooldown(timers, abilityEntity, 128, 52, 1 / 64);
assert.equal(lastAtOrBefore(timers[123], 129)?.ready, 128, 'a reset cancels the timer');
assert.equal(lastAtOrBefore(timers[123], 63)?.ready, 320, 'rewind restores the original deadline');

const boostId = abilityId('citadel_ability_zipline_boost');
assert.equal(boostId, 875395762);
Object.assign(abilityFields, { m_nSubclassID: boostId, m_flCooldownStart: 48.1875, m_flCooldownEnd: 408.1875 });
recordCooldown(timers, abilityEntity, 1036, 64.34375, 1 / 64);
for (const [tick, seconds] of [[1037, 344], [2125, 327], [5152, 280], [1037, 344]]) {
  assert.equal(Math.ceil((lastAtOrBefore(timers[boostId], tick)!.ready - tick) / 64), seconds);
}

const prefix = 'CBodyComponent.m_animationController.';
const fields = new Map<string, unknown>([
  [prefix + 'm_nSerializePoseRecipeVersionAG2', 3],
  [prefix + 'm_nSerializePoseRecipeAG2ActiveSlot', 1],
  [prefix + 'm_SerializePoseRecipeAG2Slots.0001.m_topology', Uint8Array.of(0xa4, 0x11, 0x06)],
]);
const pawn = { getField: (key: string) => fields.get(key) } as Entity;
for (const width of [8, 9]) {
  const first = width === 8 ? 23n : 306n;
  const pair = first | (0xff00n << BigInt(width)) | (12n << BigInt(width + 16)) | (0xff00n << BigInt(2 * width + 16));
  const bytes = [15, 0, 0, 0, ...Array.from({ length: 7 }, (_, i) => Number((pair >> BigInt(i * 8)) & 255n))];
  fields.set(prefix + 'm_SerializePoseRecipeAG2Dynamic', bytes);
  assert.equal(recordedStride(pawn, 15), 0xff00);
  assert.equal(recordedStride(pawn, 16), 0, 'reject stale server frames');
  bytes[9] ^= 32;
  assert.equal(recordedStride(pawn, 15), 0, 'two tracks must agree');
}
fields.set(prefix + 'm_SerializePoseRecipeAG2Dynamic', [15]);
assert.equal(recordedStride(pawn, 15), 0, 'ignore incomplete data');

const rig = new THREE.Group();
const pelvis = new THREE.Bone();
pelvis.name = 'pelvis';
const spine = new THREE.Bone();
spine.name = 'spine_1';
spine.position.set(0, 0.3, 0);
rig.add(pelvis);
pelvis.add(spine);
const run = new THREE.AnimationClip('run_n', 1, [
  new THREE.VectorKeyframeTrack('pelvis.position', [0, 1], [0, 0, 1.4, 5, 0, 1.4]),
  new THREE.QuaternionKeyframeTrack('pelvis.quaternion', [0], [0, 0, 0, 1]),
]);
const left = new THREE.AnimationClip('run_w', 1, [
  new THREE.VectorKeyframeTrack('pelvis.position', [0], [0.2, 1.4, 0]),
]);
const upper = testLibrary([
  ['aim_weapon_idle', 1, true, { spine_1: [[0, 1], [[0, -1.5, 0], [0, 1.5, 0]]] }],
  ['aim_weapon_idle_down', 1, true, { spine_1: [[0], [[1.5, 0, 0]]] }],
  ['shoot_idle', 0.3, true, { spine_1: [[0, 1], [[-0.2, 0, 0], [0, 0, 0]]] }],
], ['pelvis', 'spine_1']);
const runner = {
  ...hero,
  health: new Uint16Array(16).fill(100),
  moves: new Uint16Array(16).fill(ON_GROUND),
  motion: new Float32Array(16 * 4),
};
for (let i = 0; i < 16; i++) runner.motion.set(i === 8 ? [0, 0, 300, i / 32] : [0, 300, 0, i / 32], i * 4);
const cyclic = { ...runner, stridePhase: Uint16Array.from({ length: 16 }, (_, i) => (61000 + i * 3200) % 65536) };
cyclic.stridePhase[6] = 0;
const offsets = strideOffsets(cyclic, 1, 1 / 32)!;
for (let i = 1; i < offsets.length; i++) {
  const step = 1 / 32 + offsets[i] - offsets[i - 1];
  assert.ok(step > 0 && step <= 0.125, 'stride stays forward across wraps and gaps');
}
assert.equal(offsets[6], offsets[5]);
assert.equal(offsets[7], offsets[6]);
assert.ok(Math.abs(offsets[15] + 15 / 32 - cyclic.stridePhase[15] / 65536) < 0.001);
console.log('stride decoding ok');
checkRecipes();

const animate = heroAnimator(rig, [run, left], runner, 1 / 32, upper);
const pose = { sample: 7, seconds: 7 / 32, pitch: 16, turn: 10, sinceShot: 0.02, sinceCast: Infinity, ability: '', sinceDeath: Infinity };
animate(pose);
assert.ok(pelvis.position.distanceTo(new THREE.Vector3(0, 1.4, 0)) < 1e-5, 'Y up, no accumulated root travel');
assert.ok(Math.abs(spine.position.y - 0.3) < 1e-6, 'additive recoil preserves bone length');
const aimed = spine.quaternion.clone();
assert.ok(aimed.angleTo(new THREE.Quaternion()) > 0.1, 'aim up from the hips');
let previousX = pelvis.position.x;
for (let frame = 14; frame < 30; frame++) {
  animate({ ...pose, sample: frame / 2, seconds: frame / 64, sinceShot: Infinity });
  assert.ok(Math.abs(pelvis.position.x - previousX) < 0.025, 'interrupted turn stays continuous');
  previousX = pelvis.position.x;
}
animate(pose);
assert.ok(aimed.equals(spine.quaternion), 'rewind restores aim');
animate(pose);
assert.ok(aimed.equals(spine.quaternion), 'no drift on pause');
const slide = new THREE.AnimationClip('slide', 1, [
  new THREE.VectorKeyframeTrack('pelvis.position', [0, 1], [0, 0.3, 0, 0, 1.3, 0]),
]);
const native = { ...runner, moves: runner.moves.slice() };
native.moves.fill(ON_GROUND | SLIDE, 4);
native.moves[6] = SLIDE | DASH;
const slidePose = heroAnimator(rig, [run, slide], native, 1 / 32);
slidePose({ ...pose, sample: 12, seconds: 12 / 32 });
assert.ok(Math.abs(pelvis.position.y - 0.55) < 1e-5, 'slide starts at the action tick');
slidePose({ ...pose, sample: 2, seconds: 2 / 32 });
assert.ok(Math.abs(pelvis.position.y - 1.4) < 1e-5, 'seeking before a slide restores the run');
const legs = new THREE.Group();
const heel = new THREE.Bone();
const toe = new THREE.Bone();
heel.name = 'ankle_L';
toe.name = 'ball_L';
heel.position.y = 0.15;
toe.position.set(0, 0.04, 0.2);
legs.add(heel, toe);
assert.ok(grounded(ON_GROUND | SLIDE));
for (const flags of [0, ZIPLINE, ZIPLINE | ON_GROUND, MANTLE | ON_GROUND]) assert.ok(!grounded(flags));
const contact = footContacts(legs, { ...runner, moves: Uint16Array.of(ON_GROUND, 0, ZIPLINE | ON_GROUND) });
const shadow = legs.children.at(-1)!;
for (const tick of [0, 1, 2, 0]) {
  contact({ sample: tick, sinceDeath: Infinity });
  assert.equal(shadow.visible, tick === 0, 'only grounded feet cast contact shadows');
}
contact({ sample: 0, sinceDeath: Infinity }, (_, z) => z / 2);
assert.ok(shadow.position.y > 0.07 && shadow.rotation.x < 0, 'the contact follows an uphill toe');
contact({ sample: 0, sinceDeath: Infinity });
assert.equal(shadow.rotation.x, 0, 'the slope is forgotten on rewind');
contact({ sample: 0, sinceDeath: 0.2 });
assert.equal(shadow.visible, false, 'a falling rig cannot rotate the contact plane');
heel.position.y = toe.position.y = 0.6;
contact({ sample: 0, sinceDeath: Infinity });
assert.equal(shadow.visible, false, 'hide contact while the foot is raised');

console.log('animation ok');
checkTasks();

const names = abilityIndex(['SYNTH_PLASMA_FLUX', 'ability_bookworm_knightcharge', 'upgrade_containment',
  'citadel_ability_tier2boss_rocket_barrage', 'ability_item_pickup_effects']);
assert.equal(names.get(1976701714), 'synth_plasma_flux');
assert.equal(names.get(1841901343), 'ability_bookworm_knightcharge');
assert.equal(names.get(1813726886), 'upgrade_containment');
assert.equal(names.get(1792983333), 'citadel_ability_tier2boss_rocket_barrage');
assert.equal(names.get(2641680935), 'ability_item_pickup_effects');
assert.equal(names.get(0), undefined);

const world = new THREE.Group();
const actors = [0, 1].map(() => ({ group: new THREE.Group(), model: null }));
actors[1].group.position.set(100, 0, 0);
checkHits();
checkBullets();
checkPlates();
checkDelayedHits();
checkEffects();
checkBodies();
checkLifetime();
await checkAudio();
await checkRecording();
checkUltimate();
await checkIcons();
await checkSight();
checkParts();
const hit = { tick: 2, attacker: 1, victim: 0, damage: 18 };
const fight = { ...synthetic, heroes: [{ ...hero, health: Uint16Array.of(100, 50, 0, 100) }, hero], incoming: [
  { tick: 2, attacker: -1, victim: 0, damage: 3, kind: 'Trooper' },
  { tick: 3, attacker: -1, victim: 0, damage: 6, kind: 'Medic trooper' },
  { tick: 4, attacker: 1, victim: 0, damage: 7, preDamage: 14, kind: 'Gun damage' },
  { tick: 5, attacker: 0, victim: 1, damage: 80, kind: 'Gun damage' },
  { tick: 7, attacker: 1, victim: 0, damage: 5, kind: 'Gun damage' },
  { tick: 7, attacker: 1, victim: 0, damage: 4, kind: 'Ability', ability: 'blast', type: 'spirit' },
  { tick: 13, attacker: 0, victim: 1, damage: 51, kind: 'Gun damage' },
  { tick: 14, attacker: 1, victim: 0, damage: 0, preDamage: 7, kind: 'Gun damage' },
], absorptions: [
  { ...hit, tick: 9, amount: 23.75, damage: 0 },
  { ...hit, tick: 10, amount: 4.5, damage: 0 },
  { ...hit, tick: 11, victim: 1, amount: 200, damage: 0 },
  { ...hit, tick: 14, amount: 7, damage: 0 },
] } satisfies Replay;
const report = damageReport(fight, 0);
const taken = (...args: Parameters<typeof report>) => report(...args).rows;
const counters = damageCounters(fight.incoming.filter(({ victim, damage }) => victim === 0 && damage > 0), synthetic.tickRate);
const counted = (tick: number) => counters(tick).map(({ source, total }) => [source, total]);
assert.deepEqual([1, 4, 7].map(counted), [[], [[1, 7], ['Medic trooper', 6], ['Trooper', 3]], [[1, 16], ['Medic trooper', 6], ['Trooper', 3]]]);
assert.deepEqual(counted(131), [[1, 16]], 'a source leaves the count two seconds after its last hit');
assert.equal(report(8).absorbed, 0);
assert.equal(report(9).absorbed, 23.75);
assert.equal(report(14).absorbed, 7);
assert.equal(report(13).absorbed, 28.25);
assert.equal(report(14, 600).absorbed, 35.25);
assert.equal(report(10 + 30 * synthetic.tickRate, 30).absorbed, 11.5);
assert.equal(report(9, 30).absorbed, 23.75);
assert.deepEqual(taken(1), []);
assert.equal(taken(4).length, 3);
assert.equal(reduction(taken(4)[0].damage, taken(4)[0].preDamage), 50);
assert.deepEqual([[97, 100], [96, 100], [105, 100], [0, 7], [0, 0]].map(([damage, before]) => reduction(damage, before)),
  [0, 4, -5, 100, 0], 'the game leaves out changes of 3% and less');
assert.equal(reduction(taken(7)[0].damage, taken(7)[0].preDamage), 0, 'incomplete pre-damage history cannot give a percentage');
assert.deepEqual(taken(8).map((r) => [r.kind, r.count, r.damage]), [
  ['Gun damage', 2, 12], ['Medic trooper', 1, 6], ['Ability', 1, 4], ['Trooper', 1, 3],
]);
assert.deepEqual(sumShares(taken(8)), { weapon: { damage: 21, before: NaN }, spirit: { damage: 4, before: NaN }, pure: 0 });
assert.equal(taken(9), taken(11), 'preserve last life until respawn');
assert.equal(taken(9), taken(13), 'preserve last life until the next one takes a hit');
assert.deepEqual(taken(14).map((r) => [r.kind, r.count, r.damage, r.preDamage]), [['Gun damage', 1, 0, 7]],
  'a hit that shields took whole starts the new life');
assert.deepEqual([7, 8, 13, 14].map(tick => report(tick).ended), [false, true, true, false]);
assert.equal(report(13, 0, false, true).ended, false, 'the full report runs on after death');
assert.equal(damageReport({ ...fight, incoming: fight.incoming.slice(0, -1) }, 0)(40 * synthetic.tickRate, 30).rows.length, 4,
  'periods count back from the death');
assert.equal(taken(14, 600).length, 4);
assert.deepEqual(taken(15 + 30 * synthetic.tickRate, 30), [], 'recent window expires');
assert.equal(taken(7, 30)[0].damage, 12, 'recent window rewinds');
assert.deepEqual(taken(7, 0, true).map((r) => [r.kind, r.victim, r.damage]), [['Gun damage', 1, 80]], 'damage dealt');
assert.equal(taken(13, 0, true)[0].damage, 51, 'the first outgoing hit after respawn starts its own report');
assert.equal(report(13, 0, true).ended, false);
assert.equal(taken(12, 0, true)[0].damage, 80, 'rewind restores the last life before the first new hit');
assert.equal(taken(7)[0].damage, 12, 'rewind and aggregate same-tick hits');
const damageAt = damageTimeline({ ...synthetic, heroes: [hero, hero], hits: [
  hit, { ...hit, tick: 4, damage: 7 }, { ...hit, tick: 8, damage: 40 },
] });
assert.equal(damageAt(1).length, 0);
assert.equal(damageAt(2)[0].age, 0, 'a new number starts at the actual hit time');
assert.equal(damageAt(3)[0].amount, 18, 'no future damage leaks into the sum');
assert.deepEqual(damageAt(4).map((n) => [n.amount, n.anchor.x]), [[25, 50]]);
assert.deepEqual(damageAt(8).map((n) => [n.amount, n.anchor.x]), [[40, 5000], [25, 50]], 'teleport separates impacts');
assert.equal(damageAt(66).length, 1, 'expired totals cannot shrink into a later partial sum');
assert.equal(damageAt(72).length, 0);
assert.equal(damageAt(3)[0].amount, 18, 'rewind rebuilds the exact partial sum');

const meleeReplay = { ...synthetic, heroes: [hero, hero], hits: [{ tick: 4, attacker: 0, victim: 1, damage: 50, melee: true }] };
const stagger = heroTimeline(meleeReplay, 1);
stagger.update(6);
assert.equal(stagger.pose.sinceMeleeHit, 2 / 64);
stagger.update(2);
assert.equal(stagger.pose.sinceMeleeHit, Infinity);
const fx = new THREE.Group();
const shots = createShots({
  ...synthetic,
  projectiles: [{ team: 0, start: 0, radius: 7, ability: 'ability_artist_homingbrush',
    pos: Float32Array.of(0, 0, 0, 0, 100, 0, 100, 100, 0) }],
}, fx, () => '#fff');
const paths = (fx.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
shots.update(8);
assert.ok(paths.instanceCount > 1, 'curved trails use the recorded path');
assert.ok(paths.getAttribute('instanceEnd').array.every(Number.isFinite));
const barrier = surface('stone');
barrier.position.z = -200;
const trace = createWalls(barrier);
const bullet = { ...synthetic, shots: [{ tick: 0, hero: 0, team: 0, weapon: 1, x: 0, y: 0, z: 0, pitch: 0, yaw: 90 }] };
const local = (v: THREE.Vector3) => new THREE.Vector3(v.x, v.z, -v.y);
const mapHit = (from: THREE.Vector3, way: THREE.Vector3, far: number) => trace(local(from), local(way), far);
const [stopped] = flightsOf(bullet, 0, { speed: 6400 }, [], new THREE.Vector3(15, 24, 8), mapHit);
const landed = flightAt(stopped, stopped.time, new THREE.Vector3());
assert.ok(Math.abs(landed.y - 200) < 0.01 && Math.abs(landed.x) < 0.01, 'map hit in the rotated world, not redirected by the barrel');
assert.ok(stopped.landings[0].normal.y < -0.99, 'the wall faces the bullet');
const winds = new THREE.Group();
const traveler = { ...pose, ability: 'mirage_teleport', sinceCast: 1, channelSeconds: 2 };
createShots(synthetic, winds, () => '#fff', [{ model: null, group: new THREE.Group(), timeline: { pose: traveler } }]).update(64);
assert.equal(((winds.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry).instanceCount, 0, 'travel plays from its recorded effects');
checkFlights();
checkPulseEffects();
const portals = new THREE.Group();
const crossing = createShots({ ...synthetic, projectiles: [
  { team: 1, radius: 4, start: 0, pos: Float32Array.of(0, 0, 0, 100, 0, 0, 2100, 0, 0, 2200, 0, 0) },
] }, portals, () => '#fff');
const path = (portals.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
for (const tick of [10, 8, 7, 10]) {
  crossing.update(tick);
  if (tick === 8) assert.equal(path.instanceCount, 0);
  else assert.ok(path.instanceCount > 0);
  for (let i = 0; i < path.instanceCount; i++) {
    const x = path.getAttribute('instanceStart').getX(i);
    assert.ok(tick < 8 ? x <= 100 : x >= 2100, 'a trail cannot cross a portal');
  }
}
const effects = new THREE.Group();
const flight = { team: 0 as const, radius: 0, pos: Float32Array.of(0, 0, 0, 16, 0, 8) };
const testShots = createShots({
  ...synthetic,
  projectiles: [
    { ...flight, start: 0, ability: 'ability_item_pickup_effects' },
    { ...flight, start: 10, ability: 'citadel_ability_tier2boss_rocket_barrage' },
    { ...flight, start: 20, ability: 'citadel_ability_lightning_ball' },
  ],
}, effects, () => '#fff');
const trails = (effects.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
const instances = effects.children.slice(1) as THREE.InstancedMesh[];
testShots.update(2);
assert.ok(trails.instanceCount > 0, 'pickups have a flight path');
testShots.update(7);
assert.ok(!trails.instanceCount && instances.every((mesh) => !mesh.count), 'pickups end without an explosion');
testShots.update(42);
assert.ok(trails.instanceCount > 0, 'rockets have a flight path');
testShots.update(49);
assert.ok(!trails.instanceCount && instances.every((mesh) => !mesh.count), 'the explosion plays from its recorded effect');
const vertices = () => trails.getAttribute('instanceStart').array.slice(0, trails.instanceCount * 6);
testShots.update(82);
assert.ok(trails.instanceCount > 6, 'lightning arcs extend beyond the trail');
const arcs = vertices();
testShots.update(109);
assert.ok(!trails.instanceCount && instances.every((mesh) => !mesh.count), 'effects expire');
testShots.update(82);
assert.deepEqual(vertices(), arcs, 'rewind restores the same arcs');
console.log('combat effects ok');

const demoPath = process.argv[2];
if (demoPath) {
  const started = performance.now();
  const replay = await compareFieldReads(async () => deademParser.parse(await openAsBlob(demoPath), () => {}));
  // A cut demo keeps its match's id, but the numbers recorded for that match are of the whole of it.
  if (replay.startTick !== undefined && replay.firstTick! > 1000) delete replay.matchId;
  const seconds = ((performance.now() - started) / 1000).toFixed(1);

  const { lastTick } = new Playback(replay);
  console.log(`parsed ${replay.sampleCount} samples (${formatClock(lastTick / replay.tickRate)}) in ${seconds}s`);
  for (const h of replay.heroes) {
    const alive = h.health.reduce((count, hp) => count + (hp > 0 ? 1 : 0), 0);
    console.log(`  team ${h.team}  ${h.hero.padEnd(14)} alive ${((100 * alive) / replay.sampleCount).toFixed(0)}%`);
  }
  console.log(`  ${replay.kills.length} kills, ${replay.objectives.length} objectives, ${findFights(replay).length} fights, ${replay.hits.length} hits, ${replay.casts.length} casts, ${replay.ziplines.length} zipline spans`);
  const samples = replay.heroes.reduce((sum, h) => sum + h.moves.length, 0);
  const share = (bit: number) => `${((100 * replay.heroes.reduce((sum, h) => sum + h.moves.filter((m) => m & bit).length, 0)) / samples).toFixed(1)}%`;
  const heroShots = replay.shots.filter((s) => s.hero >= 0).length;
  const unitSeconds = replay.units.reduce((sum, u) => sum + u.pos.length / 4, 0) * replay.unitStride * replay.ticksPerSample / replay.tickRate;
  console.log(`  ${heroShots} hero shots, ${replay.shots.length - heroShots} NPC shots, ${replay.units.length} troopers averaging ${(unitSeconds / replay.units.length).toFixed(0)}s, ${replay.projectiles.length} projectiles`);
  console.log(`  heroes on the ground ${share(ON_GROUND)}, on a zipline ${share(ZIPLINE)}`);

  for (const [name, bit] of Object.entries({ SPRINT, SLIDE, DASH, MANTLE, MELEE, PARRY, WINDUP, CHANNEL, RELOAD })) {
    const starts = replay.heroes.reduce((n, h) => n + h.moves.reduce((sum, flags, i) =>
      sum + Number(!!(flags & bit) && !(h.moves[i - 1] & bit)), 0), 0);
    console.log(`  ${name} starts: ${starts}`);
  }

  const phases = replay.heroes.reduce((count, h) => count + (h.stridePhase?.filter(Boolean).length ?? 0), 0);
  console.log(`  ${phases} paired animation samples`);
  assert.ok(replay.sampleCount > 100);
  assert.equal(replay.ticksPerSample, 1, 'retain camera, combat and resource changes on every replay tick');
  for (const { tick, hero, ability } of replay.casts) {
    if (ability !== 'citadel_ability_tengu_stone_form') continue;
    const view = replay.heroes[hero].camera?.back?.[0].find((op) => op.tick >= tick && !op.to);
    assert.ok(view && view.tick - tick < 6 * replay.tickRate, 'the camera returns when Stone Form ends');
  }
  assert.equal(replay.unitStride * replay.ticksPerSample, 1, 'retain lane trooper movement and health on every tick');
  if (replay.matchId === '149213230' || replay.matchId === '147726071') {
    const [heroId, tick, health] = replay.matchId === '149213230' ? [86, 4556, 50] : [80, 25473, 26];
    const target = replay.heroes.findIndex(h => h.heroId === heroId);
    const life = heroTimeline(replay, target);
    for (const offset of [-1, -0.1, 0, 1, -1, 0]) {
      life.update(tick + offset);
      assert.equal(life.state.health, offset < 0 ? health : 0, 'death and HUD health share the exact recorded tick');
      assert.equal(life.pose.sinceDeath, offset < 0 ? Infinity : offset / replay.tickRate);
    }
  }
  assert.ok(replay.heroes.length >= 2);
  assert.ok(replay.heroes.some((h) => h.team === 0) && replay.heroes.some((h) => h.team === 1));
  for (const h of replay.heroes) {
    assert.equal(h.pos.length, replay.sampleCount * 3);
    assert.equal(h.ang.length, replay.sampleCount * 2);
    assert.equal(h.view?.length, replay.sampleCount * 3);
    assert.ok(h.view?.every(Number.isFinite));
    assert.ok(h.zoom?.every((op, i, all) => Number.isFinite(op.from) && op.to <= 0 && (!i || all[i - 1].tick < op.tick)));
    assert.equal(h.motion.length, replay.sampleCount * 4);
    assert.ok(h.motion.every(Number.isFinite));
    assert.equal(h.health.length, replay.sampleCount);
    assert.equal(h.souls.length, replay.sampleCount);
    if (h.balance) {
      assert.equal(h.balance.length, replay.sampleCount);
      // The scoreboard's net worth trails the pawn by a few ticks, and stops while the player is away.
      const behind = Math.floor(replay.tickRate / 5);
      const away = h.connection?.[0]?.tick ?? Infinity;
      assert.ok(h.balance.every((amount, i) => i >= away || h.souls.subarray(i, i + behind).some(worth => amount <= worth)), 'spendable balance excludes purchases');
    }
    if (h.unlocked) {
      assert.equal(h.unlocked.length, replay.sampleCount);
      assert.ok(h.unlocked.every((bits, i, masks) => bits <= 15 && (!i || (bits & masks[i - 1]) === masks[i - 1])));
    }
    assert.equal(replay.heroes.filter((other) => other.team === h.team && other.slot === h.slot).length, 1);
    assert.equal(h.ammo?.length, replay.sampleCount);
    assert.ok(h.ammo?.every((clip, i) => h.health[i] ? clip >= -1 : clip === -1));
    assert.ok(h.souls[replay.sampleCount - 1] > 0, `${h.hero} earns souls`);
    assert.ok(h.pos.every((v) => Math.abs(v) < 16384), `${h.hero} stays inside the world`);
    assert.ok(h.health.some((hp) => hp > 0), `${h.hero} is alive at some point`);
  }
  for (const kill of replay.kills) {
    assert.ok(kill.tick <= lastTick + replay.ticksPerSample);
    const { health, connection } = replay.heroes[kill.victim];
    assert.ok(!health[kill.tick], 'dead on the tick of the kill');
    assert.ok(health[kill.tick - 1] || connection?.length, 'alive until the kill');
  }
  assert.ok(replay.objectives.length > 0);
  assert.ok(replay.objectives.every((o) => Number.isFinite(o.yaw)));
  assert.ok(replay.ziplines.length > 100, 'ziplines');
  assert.ok(replay.ziplines.every((z) => z.curve.length === 12 && z.curve.every(Number.isFinite)));
  assert.ok(replay.heroes.every((h) => h.moves.length === replay.sampleCount));
  assert.ok(replay.heroes.every((h) => h.stridePhase?.length === replay.sampleCount));
  assert.ok(replay.heroes.some((h) => h.moves.some((m) => m & ZIPLINE)), 'someone rides a zipline');
  assert.ok(replay.shots.length > 1000 && replay.shots.every((s, i) => i === 0 || s.tick >= replay.shots[i - 1].tick));
  const dormant = replay.units.filter((unit) => unit.dormantTick !== undefined);
  for (const unit of dormant) {
    assert.equal(unit.deathTick, undefined, 'dormancy is distinct from death');
    assert.equal(unit.dormantTick, (unit.start + unit.pos.length / 4) * replay.unitStride * replay.ticksPerSample);
  }
  console.log(`  ${dormant.length} dormant tracks, ${replay.units.filter((unit) => unit.deathTick !== undefined).length} confirmed deaths`);
  checkCamps(replay);
  checkReplayIcons(replay);
  checkTransactions(replay);
  checkInvestment(replay);
  checkModifiers(replay);
  checkObjectives(replay);
  checkPickups(replay);
  checkStamina(replay);
  checkKillData(replay);
  checkPlayerData(replay);
  checkUpgrades(replay);
  checkZiplines(replay);
  checkCombatData(replay);
  checkAbsorption(replay);
  checkShots(replay);
  checkWarps(replay);
  checkLightning(replay);
  checkPulses(replay);
  checkCharges(replay);
  checkParticles(replay);
  checkEffectStream(replay);
  await checkEffectsPlay(replay);
  const sounds = replay.movementSounds ?? [];
  assert.ok(sounds.every((event, i) => replay.heroes[event.hero] && (!i || event.tick >= sounds[i - 1].tick)));
  if (replay.matchId === '149213230') assert.equal(sounds.length, 937);
  if (replay.matchId === '147726071') assert.equal(sounds.length, 2184);
  const swings = replay.trooperMeleeSounds ?? [];
  if (replay.matchId === '149213230') assert.equal(swings.length, 723);
  if (replay.matchId === '147726071') assert.equal(swings.length, 923);
  assert.equal(new Set(swings.map((s) => s.tick + ':' + s.handle)).size, swings.length);
  assert.ok(swings.every((s, i) => [s.x, s.y, s.z].every(Number.isFinite) && (!i || swings[i - 1].tick <= s.tick)));
  console.log(' ', sounds.length, 'movement sounds,', swings.length, 'trooper swings');
  const endpoints = matchHits(replay, weapons).map((matched) => matched?.[0]);
  const delayedCount = endpoints.filter((h, i) => h && h.tick - replay.shots[i].tick >= replay.ticksPerSample).length;
  assert.ok(endpoints.every((h, i) => !h || (h.attacker === replay.shots[i].hero && h.tick >= replay.shots[i].tick)));
  console.log(`  ${endpoints.filter(Boolean).length} bullet impacts matched, ${delayedCount} delayed by at least one sample`);
  const handles = new Set(replay.units.map((unit) => unit.handle));
  const soldiers = replay.shots.filter((shot) => shot.trooper !== undefined);
  assert.ok(soldiers.every((shot) => shot.hero < 0));
  const matched = soldiers.filter((shot) => handles.has(shot.trooper!)).length;
  console.log(`  ${matched}/${soldiers.length} trooper shots associated with a sampled unit`);
  assert.ok(replay.units.length > 100 && replay.units.every((u) => u.pos.length % 4 === 0 && u.pos.length > 0));
  await checkFigures(replay);
  assert.ok(replay.projectiles.length > 10 && replay.projectiles.every((p) => p.pos.length % 3 === 0 && p.pos.every(Number.isFinite)));
  const uses = replay.casts.filter((c) => !c.ability.startsWith('upgrade_'));
  await checkRecorded(replay);
  console.log(`  ${uses.length} casts, ${replay.hits.filter((h) => h.beam).length} beam hits, ${replay.projectiles.filter((p) => p.ability).length} identified projectiles`);
  console.log('replay ok');
  await checkSeeks(replay);
} else {
  checkMuzzles();
  await checkModels(runner);
}
