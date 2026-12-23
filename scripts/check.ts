import assert from 'node:assert/strict';
import { openAsBlob } from 'node:fs';
import * as THREE from 'three';
import type { Entity } from '@deademx/deadlock';

import { abilityId, abilityIndex } from '../src/replay/ability.ts';
import { deademParser, recordCooldown } from '../src/replay/deadem.ts';
import { findFights } from '../src/replay/fights.ts';
import { Playback } from '../src/replay/playback.ts';
import { firstAtOrAfter, heroTimeline, lastAtOrBefore, trooperAttacks } from '../src/replay/timeline.ts';
import { zoomAt } from '../src/replay/zoom.ts';
import { formatClock, sampleHero } from '../src/replay/sample.ts';
import type { HeroState } from '../src/replay/sample.ts';
import { CHANNEL, DASH, LIGHT_MELEE, MANTLE, MELEE, MELEE_LUNGE, MELEE_WINDUP, ON_GROUND, PARRY, RELOAD, RELOAD_STEP, SLIDE, SPRINT, WINDUP, ZIPLINE } from '../src/replay/types.ts';
import type { Cooldown, HeroTrack, Replay } from '../src/replay/types.ts';
import { recordedStride } from '../src/replay/stride.ts';
import { createLocomotion, strideOffsets } from '../src/animation/locomotion.ts';
import { heroAnimator } from '../src/animation/animator.ts';
import { castMotion, createGestures } from '../src/animation/combat.ts';
import { lampField } from '../src/viewer/lighting.ts';
import { mapMeshes, orbitCutaway, prepareMapMesh } from '../src/viewer/map.ts';
import { createWalls } from '../src/viewer/walls.ts';
import { createEquipment, meshGroupBit } from '../src/viewer/equipment.ts';
import { footContacts, grounded } from '../src/viewer/heroModel.ts';
import { damageTaken, damageTimeline, reduction } from '../src/viewer/damage.ts';
import { createHits } from '../src/viewer/hits.ts';
import { createShots, matchImpacts } from '../src/viewer/shots.ts';
import { checkLightning, checkLightningEffects } from './lightningCheck.ts';
import { checkWarps } from './warpCheck.ts';
import { checkShots } from './shotCheck.ts';
import { checkFlights } from './flightCheck.ts';
import { checkAbsorption } from './absorptionCheck.ts';
import { checkAudio } from './audioCheck.ts';
import { checkRecording } from './recordingCheck.ts';
import { checkCharges } from './chargeCheck.ts';
import { checkCombatData, checkUltimate } from './combatDataCheck.ts';
import { checkIcons, checkReplayIcons } from './iconCheck.ts';
import { checkHits } from './hitCheck.ts';
import { checkParticles, checkLifetime } from './particleCheck.ts';
import { checkTroopers } from './trooperCheck.ts';
import { checkLocomotion } from './locomotionCheck.ts';
import { checkMuzzles } from './muzzleCheck.ts';
import { checkSnow } from './snowCheck.ts';
import { checkShoulder } from './shoulderCheck.ts';
import { checkCamps, checkMinimap } from './minimapCheck.ts';
import { checkCamera } from './cameraCheck.ts';
import { checkDashTrails } from './dashTrailsCheck.ts';
import { switchPlayer } from '../src/replay/spectator.ts';
import { stackNameplates } from '../src/viewer/vitals.ts';
import { checkTransport } from './transportCheck.ts';
import { checkZiplines } from './ziplineCheck.ts';
import { checkStamina } from './staminaCheck.ts';
import { checkDelayedHits } from './delayedHitCheck.ts';
import { checkModifierVisuals } from './modifierVisualCheck.ts';
import { checkTransactions } from './transactionCheck.ts';
import { checkModifiers } from './modifierCheck.ts';
import { checkObjectives } from './objectiveCheck.ts';
import { checkPulses, checkPulseEffects } from './pulseCheck.ts';
import { checkPickups } from './pickupCheck.ts';
import { checkAssets } from './assetCheck.ts';
import { checkFieldCache, compareFieldReads } from './fieldCheck.ts';
import { checkUpgrades } from './upgradeCheck.ts';
import { checkKillData } from './killDataCheck.ts';
import { checkHeroStats, checkInvestment } from './heroStatsCheck.ts';
import { checkAirJumps } from './airJumpCheck.ts';
import { checkDashTiming } from './dashTimingCheck.ts';
import { checkModels, checkSeeks } from './poses.ts';

function surface(name: string) {
  const material = new THREE.MeshStandardMaterial({ name });
  const geometry = new THREE.PlaneGeometry(128, 128);
  geometry.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 0.5, 0.25, 0, 0, 0, 0, 1, 1, 1], 3));
  return new THREE.Mesh(geometry, material);
}
const focus = new THREE.Vector2();
const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
const shoulder = new THREE.Vector2();
const cutaway = orbitCutaway(focus, shoulder);
cutaway(shader);
assert.ok(shader.fragmentShader.includes('#include <clipping_planes_fragment>'));
assert.ok(shader.fragmentShader.includes('vViewPosition.z < orbitFocus.x'));
assert.equal(shader.uniforms.shoulderCut.value, shoulder);
assert.ok(shader.fragmentShader.includes('vViewPosition.z < shoulderCut.x'));
focus.set(320, 75);
assert.equal(shader.uniforms.orbitFocus.value, focus, 'camera changes update the map without recompiling');
const bridge = surface('stone');
const shrine = surface('shrine_sapphire_book_cover');
const base = new THREE.Group().add(shrine);
base.position.y = 7900;
const map = new THREE.Group().add(surface('shrine_amber_main'), surface('shrine_sapphire_book_cover'), bridge, base);
assert.deepEqual(mapMeshes(map), [bridge, shrine]);
assert.deepEqual(map.children, [bridge, base]);
assert.equal(lampField([bridge]), undefined, 'no lighting volume on an unlit map');
const fixture = surface('arch_asylum_ceiling_lamp_glass_01');
fixture.scale.setScalar(0.25);
new THREE.Group().add(fixture).position.set(580, -580, 580);
prepareMapMesh(fixture);
assert.ok(fixture.material.emissive.r > 0);
const lamps = lampField([fixture]);
assert.ok(lamps);
const { width: cells, data: energy } = lamps.image;
assert.ok(energy);
const lightAt = (x: number, y: number, z: number) => energy[((z + 18) * cells + y + cells / 2) * cells + x + cells / 2];
assert.ok(lightAt(10, -10, 7) > lightAt(10, -10, 4) && lightAt(10, -10, 4) > 0, 'downward lamp spill falls off with distance');
assert.equal(lightAt(10, -10, 11), 0, 'no spill through the ceiling');
assert.equal(lightAt(14, -10, 7), 0, 'outside the fixture cone');
assert.equal(lightAt(10, 10, 7), 0, 'respect the parent transform and Source coordinates');
const lit = { ...shader, uniforms: {} as Record<string, THREE.IUniform>, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
const litProps = orbitCutaway(focus, shoulder, undefined, lamps);
const litStreet = orbitCutaway(focus, shoulder, new THREE.DataTexture(), lamps);
assert.notEqual(litProps.cacheKey(), litStreet.cacheKey(), 'props and snowy streets need distinct sampler layouts');
assert.notEqual(litProps.cacheKey(), cutaway.cacheKey());
litProps(lit);
assert.equal(lit.uniforms.lampField.value, lamps);
assert.ok(lit.fragmentShader.includes('reflectedLight.indirectDiffuse +='));
lamps.dispose();
const panel = surface('metal_painted_02_layer');
panel.geometry.setAttribute('position', new THREE.Float32BufferAttribute([
  0, 0, 0, 0, 4, 0, -4, 0, 0, 0, 0, 0, 4, 0, 4, 0, 4, 0,
], 3));
panel.geometry.setAttribute('normal', new THREE.Float32BufferAttribute([
  0, 0, 1, 0, 0, 1, 0, 0, 1, -0.707, 0, 0.707, -0.707, 0, 0.707, -0.707, 0, 0.707,
], 3));
panel.geometry.setIndex([0, 1, 2, 3, 4, 5]);
const panelColor = new THREE.Float32BufferAttribute(new Float32Array(18).fill(1), 3);
panel.geometry.setAttribute('color', panelColor);
panel.material.aoMap = new THREE.Texture();
prepareMapMesh(panel);
assert.ok(panelColor.array.every(value => value === 1), 'preserve authored occlusion');
panel.material.aoMap = null;
prepareMapMesh(panel);
assert.ok(panelColor.getX(0) < 0.8 && panelColor.getX(3) < 0.8, 'both faces shade the split crease');
assert.equal(panelColor.getX(2), 1, 'a flat outward edge stays bright');
const crosswalk = surface('asphalt_broadway_01');
prepareMapMesh(crosswalk);
assert.equal(crosswalk.material.defines?.BROADWAY_ROAD, 1);
assert.equal(bridge.material.defines?.BROADWAY_ROAD, undefined);
const beamMesh = surface('shrine_sapphire_light_beams');
assert.ok(prepareMapMesh(beamMesh));
assert.equal(beamMesh.material.depthWrite, false);
const rayOrigin = new THREE.Vector3(0, 0, 4);
const down = new THREE.Vector3(0, 0, -1);
assert.equal(createWalls(beamMesh)(rayOrigin, down, 12), 12, 'light beams do not block the camera');
assert.equal(createWalls(surface('stone'))(rayOrigin, down, 12), 4);
assert.equal(prepareMapMesh(surface('campus_smoke_animated_01')), false);
const decal = surface('sigil_markings_04');
assert.equal(prepareMapMesh(decal), false);
decal.material.map = new THREE.Texture();
assert.ok(prepareMapMesh(decal), 'keep markings that have a texture');
const wood = surface('flat_generic_dark_brown_01_layer');
prepareMapMesh(wood);
assert.ok(wood.geometry.attributes.color.getX(0) < 0.3);
assert.equal(wood.geometry.attributes.color.getX(1), 0.5, 'preserve painted wood');
for (const name of ['shrub_medium', 'shrub_medium_solid']) {
  const shrub = surface(name);
  const color = shrub.geometry.attributes.color;
  color.setXYZ(3, 0.5, 0.5, 0.5);
  prepareMapMesh(shrub);
  assert.ok(color.getY(0) > color.getX(0) && color.getX(0) > color.getZ(0));
  assert.equal(color.getY(3), color.getY(0) / 2, 'preserve leaf shading');
  assert.equal(color.getY(1), 0.25, 'keep the authored color');
  const textured = surface(name);
  textured.material.map = new THREE.Texture();
  prepareMapMesh(textured);
  assert.equal(textured.geometry.attributes.color.getX(0), 1);
}
const leaves = surface('park_tree_leaves_01');
leaves.geometry.deleteAttribute('uv');
leaves.geometry.setIndex([0, 1, 2, 1, 3, 2]);
prepareMapMesh(leaves);
assert.deepEqual([...leaves.geometry.attributes.uv.array], [0, 0, 1, 0, 0, 1, 1, 1]);
assert.ok(leaves.material.alphaMap && leaves.material.alphaTest);
assert.equal(createWalls(leaves)(rayOrigin, down, 12), 12, 'leaf cards do not obstruct the camera');
const fan = surface('shrub_medium');
fan.geometry.deleteAttribute('uv');
fan.geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(15), 3));
fan.geometry.setIndex([0, 1, 2, 2, 1, 3, 3, 1, 4, 1, 0, 4]);
prepareMapMesh(fan);
assert.deepEqual([...fan.geometry.attributes.uv.array], [0, 0, 0.5, 0.5, 0, 1, 1, 1, 1, 0]);
assert.equal(fan.material.alphaMap, leaves.material.alphaMap);
for (const indices of [[0, 1, 2, 1, 3, 2, 3, 4, 2], [0, 1, 2, 2, 1, 3, 1, 4, 3]]) {
  const partial = fan.clone();
  partial.geometry = fan.geometry.clone();
  partial.geometry.deleteAttribute('uv');
  partial.geometry.setIndex(indices);
  partial.material = new THREE.MeshStandardMaterial({ name: 'shrub_medium' });
  prepareMapMesh(partial);
  const uv = partial.geometry.attributes.uv;
  assert.equal(uv.getX(indices[3] === 1 ? 2 : 1), 0.5);
  assert.equal(uv.getY(indices[3] === 1 ? 2 : 1), 0.5);
}
const street = surface('cobblestone_01_waterfront_blend');
const baseUV = street.geometry.attributes.uv.array.slice();
prepareMapMesh(street);
assert.ok(street.material.bumpMap && street.material.bumpMap === street.material.aoMap);
assert.deepEqual(street.geometry.attributes.uv.array, baseUV, 'keep color texture coordinates');
assert.equal(street.geometry.attributes.uv1.getX(1) - street.geometry.attributes.uv1.getX(0), 1);
const authored = surface('cobblestone_02_finance_blend');
authored.material.normalMap = new THREE.Texture();
prepareMapMesh(authored);
assert.equal(authored.material.bumpMap, null);
const asphalt = surface('asphalt_road_01c_layer');
prepareMapMesh(asphalt);
assert.ok(asphalt.geometry.attributes.color.getX(2) > 0.6);
assert.equal(asphalt.geometry.attributes.color.getX(0), 1);
console.log('map materials ok');
await checkAssets();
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

for (const speed of [0.25, 0.5, 1, 2, 4, 8]) {
  const player = new Playback(synthetic);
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
  player.seek(7);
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
const equipment = heroTimeline({ ...synthetic, heroes: [{ ...hero, meshGroups: [
  { tick: 0, mask: 183240753217n },
  { tick: 4, mask: 183240753409n },
  { tick: 8, mask: 183240753217n },
] }] }, 0);
for (const tick of [0, 4, 8, 6, 0]) {
  equipment.update(tick);
  assert.equal(equipment.pose.meshPhase, tick === 6 ? 0.5 : 0);
  const mask = equipment.pose.meshMask!;
  const full = tick < 4 || tick >= 8;
  assert.equal(!!(mask & meshGroupBit('ratkingammo_full')), full);
  assert.equal(!!(mask & meshGroupBit('ratkingammo_17')), !full);
  assert.equal(mask & meshGroupBit('ratkingratking_banner_model_1'), 0n);
}
assert.equal(meshGroupBit('ratkingrattyguard_g_model'), 1n << 38n);

const variants = new THREE.Group();
const items = ['mcginnisturret_carry', 'mcginnishealing_canister_1', 'mcginnishealing_canister_2', 'mcginnisgun',
  'chessmasterchessmaster_hero_picker_1', 'punkgoatpunkgoat_head_jitter01', 'punkgoatpunkgoat_bat_jitter'].map((name) => Object.assign(new THREE.Mesh(), { name }));
variants.add(...items);
const equip = createEquipment(variants);
for (const mask of [undefined, 43n, 51n, 75n, 43n, 51n, undefined]) {
  equip({ ...equipment.pose, meshMask: mask, sinceDeath: Infinity });
  assert.deepEqual(items.map((item) => item.visible), [mask === 51n, mask === 75n, mask === 75n, true, false, false, false]);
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
checkShoulder();
checkMinimap();
checkCamera();
checkDashTiming();
checkAirJumps();
checkHeroStats();
checkTransport();
const plates = [60, 63, 210].map((x) => ({ x, bottom: 120, width: 70, height: 20, center: { y: 1 } }));
stackNameplates(plates);
assert.deepEqual(plates.map((box) => box.bottom), [120, 98, 120], 'separate overlapping nameplates');
plates[1].x = 140;
plates[1].bottom = 120;
stackNameplates(plates);
assert.ok(plates.every((box) => box.center.y === 1), 'restore the head anchor after separation');
for (const box of plates) box.bottom = 26;
plates[1].x = 60;
stackNameplates(plates, [{ top: 0, bottom: 40, left: 0, right: 160 } as DOMRect]);
assert.deepEqual(plates.map((box) => box.bottom), [84, 62, 26], 'move a crowded stack below the roster');
stackNameplates(plates, [], [{ top: 58, bottom: 100, left: 0, right: 160 } as DOMRect]);
assert.deepEqual(plates.map((box) => box.bottom), [56, 34, 26], 'keep both labels above the timers');
const targetBar = { x: 244, bottom: 135, width: 117, height: 25 };
stackNameplates([targetBar], [{ top: 0, bottom: 108, left: 0, right: 600 } as DOMRect],
  [{ top: 117, bottom: 139, left: 170, right: 211 } as DOMRect]);
assert.ok(targetBar.x - targetBar.width / 2 > 211, 'a narrow gap beside health must not hide the target portrait');
const lineup = [{ ...hero, team: 0, slot: 1 }, { ...hero, team: 1, slot: 0 }, { ...hero, team: 0, slot: 0 }];
assert.equal(switchPlayer(lineup, -1, 'next'), 2);
assert.equal(switchPlayer(lineup, 2, 'previous'), 0);
assert.equal(switchPlayer(lineup, 0, 'next'), 2);
assert.equal(switchPlayer(lineup, 0, 'team'), 1, 'short roster falls back to its first player');
assert.equal(switchPlayer(lineup, 1, 'team'), 2);
assert.equal(switchPlayer(lineup, 1, 'next'), 1, 'a lone player stays selected');
checkDashTrails();
await checkTroopers();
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
assert.equal(castMotion('unknown_ability'), 'generic');
assert.equal(castMotion('citadel_ability_tier2boss_rocket_barrage'), 'generic');
const form = heroTimeline({ ...synthetic, heroes: [{ ...hero, alternateForm: [
  { tick: 2, active: true }, { tick: 8, active: false },
] }] }, 0);
for (const tick of [0, 2, 5, 8, 5, 1]) {
  form.update(tick);
  assert.equal(form.pose.alternateForm, tick >= 2 && tick < 8);
}
const barrage = 'citadel_ability_rocket_barrage';
const salvo = heroTimeline({ ...synthetic, casts: [{ tick: 0, hero: 0, ability: barrage }],
  projectiles: [1, 2, 20].map((start) => ({ start, team: hero.team, ability: barrage, radius: 5, pos: new Float32Array(3) })),
}, 0);
salvo.update(0);
assert.equal(salvo.pose.sinceRocket, Infinity);
salvo.update(5);
assert.equal(salvo.pose.sinceRocket, 1 / 64);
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
const abilityEntity = { getField: (key: keyof typeof abilityFields) => abilityFields[key] } as Entity;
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
const recoil = new THREE.AnimationClip('shoot', 0.3, [
  new THREE.VectorKeyframeTrack('spine_1.position', [0], [0, 0, 0]),
  new THREE.QuaternionKeyframeTrack('spine_1.quaternion', [0], [0, 0, 0, 1]),
]);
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

const animate = heroAnimator(rig, [run, left, recoil], runner, 1 / 32);
const pose = { sample: 7, seconds: 7 / 32, pitch: 16, turn: 10, sinceShot: 0.02, sinceCast: Infinity, ability: '', sinceDeath: Infinity };
animate(pose);
assert.ok(pelvis.position.distanceTo(new THREE.Vector3(0, 1.4, 0)) < 1e-5, 'Y up, no accumulated root travel');
assert.ok(Math.abs(spine.position.y - 0.3) < 1e-6, 'additive recoil preserves bone length');
const aimed = spine.quaternion.clone();
let previousX = pelvis.position.x;
for (let frame = 14; frame < 30; frame++) {
  animate({ ...pose, sample: frame / 2, seconds: frame / 64, sinceShot: Infinity });
  assert.ok(Math.abs(pelvis.position.x - previousX) < 0.025, 'interrupted turn stays continuous');
  previousX = pelvis.position.x;
}
animate({ ...pose, sinceDeath: 1 });
assert.ok(rig.rotation.x < -1, 'fall when there is no death clip');
animate(pose);
assert.ok(Math.abs(rig.rotation.x) < 1e-6 && aimed.angleTo(spine.quaternion) < 1e-5, 'rewind restores aim');
animate(pose);
assert.ok(aimed.angleTo(spine.quaternion) < 1e-5, 'no drift on pause');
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
contact({ sample: 0, sinceDeath: 0.2 });
assert.equal(shadow.visible, false, 'a falling rig cannot rotate the contact plane');
heel.position.y = toe.position.y = 0.6;
contact({ sample: 0, sinceDeath: Infinity });
assert.equal(shadow.visible, false, 'hide contact while the foot is raised');

const windup = { ...runner, moves: new Uint16Array(16).fill(ON_GROUND | WINDUP) };
windup.moves.fill(ON_GROUND | CHANNEL, 7);
const cast = new THREE.AnimationClip('cast', 1, [
  new THREE.VectorKeyframeTrack('spine_1.position', [0, 1], [0, 0.3, 0, 0, 1.3, 0]),
]);
const weaponCast = heroAnimator(rig, [run, cast], runner, 1 / 32);
for (const sinceCast of [0.1, 0.6]) {
  weaponCast({ ...pose, sinceCast, ability: 'citadel_ability_chrono_kinetic_carbine' });
  assert.ok(Math.abs(spine.position.y - 0.3) < 1e-6, 'weapon casts keep aim through the full cast clip');
}
const useAbility = heroAnimator(rig, [run, cast], windup, 1 / 32);
useAbility({ ...pose, sample: 6, seconds: 6 / 32 });
const prepared = spine.position.y;
assert.ok(prepared > 0.3, 'windup is visible before the release event');
useAbility({ ...pose, sample: 15, seconds: 15 / 32, sinceCast: 2, ability: 'beam' });
assert.ok(spine.position.y > prepared, 'a long channel outlasts the original release clip');
const arm = new THREE.Bone();
const elbow = new THREE.Bone();
const hand = new THREE.Bone();
arm.name = 'arm_upper_R';
elbow.name = 'arm_lower_R';
hand.name = 'hand_R';
elbow.position.set(0, -0.4, 0);
hand.position.set(0, -0.35, 0);
arm.add(elbow);
elbow.add(hand);
const gestures = createGestures(new THREE.Group().add(arm));
const tip = new THREE.Vector3();
gestures.apply(castMotion('citadel_ability_storm_cloud'), { ...pose, sinceCast: 4, channelSeconds: 7 });
assert.ok(hand.getWorldPosition(tip).y > 0.4, 'arms stay up through a sustained cast');
gestures.restore();
gestures.apply(castMotion('ability_artist_tether'), { ...pose, sinceCast: 1, channelSeconds: 2 });
assert.ok(hand.getWorldPosition(tip).z > 0.65, 'tether reaches forward');
gestures.restore();
assert.ok(arm.quaternion.equals(new THREE.Quaternion()) && elbow.quaternion.equals(new THREE.Quaternion()));
const freeArm = arm.clone();
const freeHand = freeArm.children[0].children[0];
freeArm.name = 'arm_upper_L';
freeArm.children[0].name = 'arm_lower_L';
freeHand.name = 'hand_L';
const finger = new THREE.Bone();
finger.name = 'finger_index_1_L';
finger.position.x = 0.04;
freeHand.add(finger);
const strike = createGestures(new THREE.Group().add(freeArm));
strike.apply('generic', pose, { punch: 1, extension: 0, guard: 0 });
const ready = freeHand.getWorldPosition(tip).z;
strike.restore();
strike.apply('generic', pose, { punch: 1, extension: 1, guard: 0 });
assert.ok(freeHand.getWorldPosition(tip).z > ready + 0.25, 'the hand drives forward at the strike');
assert.ok(finger.rotation.z > 1, 'the fist closes');
strike.restore();
assert.ok(finger.quaternion.equals(new THREE.Quaternion()));
assert.equal(freeHand.position.length(), 0.35);
strike.apply('generic', { ...pose, reloadPhase: 0.2 }, undefined, 1);
const lowered = freeHand.getWorldPosition(tip).y;
strike.restore();
strike.apply('generic', { ...pose, reloadPhase: 0.65 }, undefined, 1);
assert.ok(freeHand.getWorldPosition(tip).y > lowered + 0.2, 'reload brings the hand back up');
strike.restore();
strike.apply('generic', pose, { punch: 0, extension: 0, guard: 1 });
assert.ok(freeHand.getWorldPosition(tip).x < 0, 'parry brings the arm across the body');
strike.restore();
const cylinder = new THREE.Bone();
cylinder.name = 'cylinder';
const revolver = createGestures(new THREE.Group().add(cylinder));
revolver.apply('generic', { ...pose, reloadPhase: 0.5, reloadCycle: 1.4 }, undefined, 1);
assert.ok(Math.abs(cylinder.rotation.x - Math.PI / 3) < 0.001);
revolver.restore();
assert.ok(cylinder.quaternion.equals(new THREE.Quaternion()));
const fighting = createLocomotion(runner, 1 / 32, new Map());
const swing = { tick: 0, start: 0, lunge: 0.16, strike: 0.28, end: 0.6, light: false };
const released = fighting({ ...pose, seconds: 0.32, melee: swing }, 0);
const interrupted = fighting({ ...pose, seconds: 0.32, melee: { ...swing, strike: Infinity } }, 0);
assert.equal(released.extension, 1);
assert.equal(interrupted.extension, 0);
console.log('animation ok');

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
checkDelayedHits();
checkLifetime();
checkAudio();
checkRecording();
checkUltimate();
await checkIcons();
const hit = { tick: 2, attacker: 1, victim: 0, damage: 18 };
const report = damageTaken({ ...synthetic, heroes: [{ ...hero, health: Uint16Array.of(100, 50, 0, 100) }, hero], incoming: [
  { tick: 2, attacker: -1, victim: 0, damage: 3, kind: 'Trooper' },
  { tick: 3, attacker: -1, victim: 0, damage: 6, kind: 'Medic trooper' },
  { tick: 4, attacker: 1, victim: 0, damage: 7, preDamage: 14, kind: 'Gun damage' },
  { tick: 5, attacker: 0, victim: 1, damage: 80, kind: 'Gun damage' },
  { tick: 7, attacker: 1, victim: 0, damage: 5, kind: 'Gun damage' },
  { tick: 7, attacker: 1, victim: 0, damage: 4, kind: 'Ability', ability: 'blast' },
], absorptions: [
  { ...hit, tick: 9, amount: 23.75, damage: 0 },
  { ...hit, tick: 10, amount: 4.5, damage: 0 },
  { ...hit, tick: 11, victim: 1, amount: 200, damage: 0 },
  { ...hit, tick: 12, amount: 7, damage: 0 },
] }, 0);
const taken = (...args: Parameters<typeof report>) => report(...args).rows;
assert.equal(report(7, 'previous').recent, 25, 'the health bar uses this life regardless of the panel filter');
assert.equal(report(12).recent, 0, 'respawn clears recent damage');
assert.equal(report(8).absorbed, 0);
assert.equal(report(9).absorbed, 23.75);
assert.equal(report(12).absorbed, 7);
assert.equal(report(12, 'previous').absorbed, 28.25);
assert.equal(report(12, 'match').absorbed, 35.25);
assert.equal(report(10 + 30 * synthetic.tickRate, 'recent').absorbed, 11.5);
assert.equal(report(9, 'recent').absorbed, 23.75);
assert.deepEqual(taken(1), []);
assert.equal(taken(4).length, 3);
assert.equal(reduction(taken(4)[0]), 50);
assert.equal(reduction(taken(7)[0]), 0, 'incomplete pre-damage history cannot give a percentage');
assert.deepEqual(taken(8).map((r) => [r.kind, r.count, r.damage]), [
  ['Gun damage', 2, 12], ['Medic trooper', 1, 6], ['Ability', 1, 4], ['Trooper', 1, 3],
]);
assert.equal(taken(9), taken(11), 'preserve last life until respawn');
assert.deepEqual(taken(12), [], 'new life');
assert.deepEqual(taken(8, 'previous'), [], 'first life has no preceding life');
assert.equal(taken(12, 'previous')[0].damage, 12, 'previous life ends before respawn');
assert.equal(taken(12, 'match').length, 4);
assert.deepEqual(taken(8 + 30 * synthetic.tickRate, 'recent'), [], 'recent window expires');
assert.equal(taken(7, 'recent')[0].damage, 12, 'recent window rewinds');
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
const beam = { tick: 0, attacker: 0, victim: 1, damage: 5, beam: 'drain' as const };
const links = createHits({ ...synthetic, heroes: [hero, hero], hits: [beam, { ...beam, tick: 4 }] }, world, actors, () => '#fff');
const lines = (world.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
links.update(1, 52);
const segments = lines.instanceCount;
assert.ok(segments > 1);
links.update(5, 52);
assert.equal(lines.instanceCount, segments, 'damage pulses share a beam');
links.update(60, 52);
assert.equal(lines.instanceCount, 0, 'expired beams disappear');
links.update(5, 52);
assert.equal(lines.instanceCount, segments, 'rewind restores the beam');

const contactWorld = new THREE.Group();
const meleeReplay = { ...synthetic, heroes: [hero, hero], hits: [{ tick: 4, attacker: 0, victim: 1, damage: 50, melee: true }] };
const stagger = heroTimeline(meleeReplay, 1);
stagger.update(6);
assert.equal(stagger.pose.sinceMeleeHit, 2 / 64);
stagger.update(2);
assert.equal(stagger.pose.sinceMeleeHit, Infinity);
const impacts = createHits(meleeReplay, contactWorld, actors, () => '#fff');
const contactSparks = (contactWorld.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
impacts.update(5, 52);
assert.ok(contactSparks.instanceCount > 1, 'melee contact emits a burst');
const point = contactSparks.getAttribute('instanceEnd').getX(0);
impacts.update(20, 52);
assert.equal(contactSparks.instanceCount, 0);
impacts.update(5, 52);
assert.equal(contactSparks.getAttribute('instanceEnd').getX(0), point);
const fx = new THREE.Group();
const shots = createShots({
  ...synthetic,
  shots: [{ tick: 0, hero: 0, team: 0, weapon: 1, x: 0, y: 0, z: 0, pitch: 0, yaw: 0 }],
  hits: [{ ...beam, impact: { weapon: 2, x: 500, y: 100, z: 0 } }],
  projectiles: [{ team: 0, start: 0, radius: 7, ability: 'ability_artist_homingbrush',
    pos: Float32Array.of(0, 0, 0, 0, 100, 0, 100, 100, 0) }],
}, fx, () => '#fff');
shots.update(1);
const paths = (fx.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
assert.equal(paths.getAttribute('instanceEnd').getY(0), 0, 'unrelated damage cannot steer a shot');
shots.update(8);
assert.ok(paths.instanceCount > 1, 'curved trails use the recorded path');
assert.ok(paths.getAttribute('instanceEnd').array.every(Number.isFinite));
const rangeWorld = new THREE.Group().rotateX(-Math.PI / 2);
const barrier = surface('stone');
barrier.position.z = -200;
const trace = createWalls(barrier);
const bullet = { ...synthetic, shots: [{ tick: 0, hero: 0, team: 0, weapon: 1, x: 0, y: 0, z: 0, pitch: 0, yaw: 90 }] };
const unit = { team: 0, start: 0, handle: 7, pos: new Int16Array(8) };
const fired = trooperAttacks({ ...bullet, shots: [{ ...bullet.shots[0], tick: 3, hero: -1, trooper: unit.handle }] });
assert.equal(fired(unit, 4).sinceShot, 1 / bullet.tickRate);
assert.equal(fired({ ...unit, handle: 8 }, 4).sinceShot, Infinity, 'stacked allies must not share recoil');
assert.equal(fired({ ...unit, start: 10 }, 100).sinceShot, Infinity, 'a new life starts without recoil');
assert.equal(fired(unit, 2).sinceShot, Infinity, 'rewind before firing');
const barrel = new THREE.Object3D();
barrel.position.set(15, 24, 8);
const gun = { object: barrel, muzzle: barrel, rearExtent: 0, animate() {} };
const blocked = createShots(bullet, rangeWorld, () => '#fff', [{ model: gun, group: rangeWorld, timeline }]);
rangeWorld.add(barrel);
const tracers = (rangeWorld.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
let tests = 0;
blocked.setWalls((origin, direction, far) => {
  tests++;
  return trace(origin, direction, far);
});
blocked.update(2);
assert.equal(tracers.getAttribute('instanceEnd').getY(0), 200, 'map hit in the rotated world');
assert.ok(Math.abs(tracers.getAttribute('instanceEnd').getX(0)) < 0.001, 'the barrel does not redirect the hit');
assert.equal(tracers.getAttribute('instanceStart').getX(0), 15);
const flash = new THREE.Matrix4();
(rangeWorld.children[1] as THREE.InstancedMesh).getMatrixAt(0, flash);
assert.deepEqual(new THREE.Vector3().setFromMatrixPosition(flash), barrel.position);
barrel.position.x = 20;
blocked.update(1);
assert.equal(tracers.getAttribute('instanceStart').getX(0), 20, 'the flash follows the animated weapon on rewind');
barrel.visible = false;
blocked.update(1);
assert.equal(tracers.getAttribute('instanceStart').getX(0), 0, 'a culled weapon uses the demo origin');
blocked.update(4);
assert.ok(tracers.getAttribute('instanceStart').getY(0) > 0, 'the tracer tail catches up to the wall');
blocked.update(5);
assert.equal(tracers.instanceCount, 0);
blocked.update(2);
assert.equal(tests, 1, 'rewinding reuses the static hit');
blocked.setWalls(null);
blocked.update(2);
assert.ok(tracers.getAttribute('instanceEnd').getY(0) > 200, 'unloading the map clears cached hits');
const confirmed = createShots({ ...bullet, hits: [{ ...beam, impact: { weapon: 1, x: 0, y: 350, z: 0 } }] }, rangeWorld, () => '#fff');
confirmed.setWalls(() => assert.fail('a confirmed hit determines its own range'));
confirmed.update(3);
const delayedHit = { tick: 20, attacker: 0, victim: 1, damage: 30, impact: { weapon: 1, x: 0, y: 1200, z: 0 } };
const delayedReplay = { ...bullet, hits: [delayedHit] };
const transit = new THREE.Group();
const delayed = createShots(delayedReplay, transit, () => '#fff');
delayed.setWalls(() => assert.fail('a unique delayed hit determines the endpoint'));
const tracer = (transit.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
for (const [at, y] of [[10, 600], [20, 1200], [21, 1200], [10, 600]]) {
  delayed.update(at);
  assert.equal(tracer.instanceCount, 1);
  assert.equal(tracer.getAttribute('instanceEnd').getY(0), y, 'the tracer arrives on the damage tick');
}
const closeHit = { ...delayedHit, impact: { ...delayedHit.impact, y: 12 } };
assert.ok(!matchImpacts({ ...delayedReplay, hits: [closeHit] }).some(Boolean), 'nearby damage cannot claim a much earlier shot');
const again = { ...bullet.shots[0], tick: 6 };
assert.ok(!matchImpacts({ ...delayedReplay, shots: [...bullet.shots, again] }).some(Boolean), 'two possible shots');
assert.ok(!matchImpacts({ ...delayedReplay, hits: [delayedHit, { ...delayedHit, tick: 23 }] }).some(Boolean), 'two possible hits');
assert.ok(!matchImpacts({ ...delayedReplay, hits: [{ ...delayedHit, tick: 50 }] }).some(Boolean), 'stale shot');
assert.ok(!matchImpacts({ ...delayedReplay, shots: [{ ...again, yaw: 60 }] }).some(Boolean), 'wrong direction');
const winds = new THREE.Group();
const traveler = { ...pose, ability: 'mirage_teleport', sinceCast: 1, channelSeconds: 2 };
const wind = createShots(synthetic, winds, () => '#fff', [{ model: null, group: new THREE.Group(), timeline: { pose: traveler } }]);
const windTrails = (winds.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
wind.update(64);
const gust = windTrails.getAttribute('instanceStart').getX(0);
assert.ok(windTrails.instanceCount > 0);
traveler.sinceCast = 2;
wind.update(128);
assert.equal(windTrails.instanceCount, 0, 'canceled travel does not keep playing');
traveler.sinceCast = 1;
wind.update(64);
assert.equal(windTrails.getAttribute('instanceStart').getX(0), gust, 'travel effects rewind with the cast');
checkFlights();
checkLightningEffects();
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
testShots.update(49);
assert.ok(trails.instanceCount > 0, 'rocket impact emits sparks');
const vertices = () => trails.getAttribute('instanceStart').array.slice(0, trails.instanceCount * 6);
const sparks = vertices();
testShots.update(82);
assert.ok(trails.instanceCount > 6, 'lightning arcs extend beyond the trail');
testShots.update(109);
assert.ok(!trails.instanceCount && instances.every((mesh) => !mesh.count), 'effects expire');
testShots.update(49);
assert.deepEqual(vertices(), sparks, 'rewind restores the same spark trajectories');
console.log('combat effects ok');

const demoPath = process.argv[2];
if (demoPath) {
  const started = performance.now();
  const replay = await compareFieldReads(async () => deademParser.parse(await openAsBlob(demoPath), () => {}));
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
  assert.equal(replay.unitStride * replay.ticksPerSample, 1, 'retain lane trooper movement and health on every tick');
  if (replay.matchId === '149213230' || replay.matchId === '147726071') {
    const [heroId, tick, health] = replay.matchId === '149213230' ? [86, 4559, 49] : [80, 25477, 26];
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
      assert.ok(h.balance.every((amount, i) => amount <= h.souls[i]), 'spendable balance excludes purchases');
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
    assert.ok(replay.heroes[kill.victim]);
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
  checkModifierVisuals(replay);
  checkObjectives(replay);
  checkPickups(replay);
  checkStamina(replay);
  checkKillData(replay);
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
  const endpoints = matchImpacts(replay);
  const delayedCount = endpoints.filter((h, i) => h && h.tick - replay.shots[i].tick >= replay.ticksPerSample).length;
  assert.ok(endpoints.every((h, i) => !h || (h.attacker === replay.shots[i].hero && h.tick >= replay.shots[i].tick)));
  console.log(`  ${endpoints.filter(Boolean).length} bullet impacts matched, ${delayedCount} delayed by at least one sample`);
  const fired = trooperAttacks(replay);
  const handles = new Set(replay.units.map((unit) => unit.handle));
  const soldiers = replay.shots.filter((shot) => shot.trooper !== undefined);
  assert.ok(soldiers.every((shot) => shot.hero < 0));
  const matched = soldiers.filter((shot) => handles.has(shot.trooper!)).length;
  console.log(`  ${matched}/${soldiers.length} trooper shots associated with a sampled unit`);
  for (const unit of replay.units) assert.equal(fired(unit, unit.start * replay.unitStride * replay.ticksPerSample - 1).sinceShot, Infinity);
  assert.ok(replay.units.length > 100 && replay.units.every((u) => u.pos.length % 4 === 0 && u.pos.length > 0));
  assert.ok(replay.projectiles.length > 10 && replay.projectiles.every((p) => p.pos.length % 3 === 0 && p.pos.every(Number.isFinite)));
  const uses = replay.casts.filter((c) => !c.ability.startsWith('upgrade_'));
  const gestures = uses.filter((c) => castMotion(c.ability) !== 'generic');
  console.log(`  ${gestures.length}/${uses.length} casts with classified motion, ${replay.hits.filter((h) => h.beam).length} beam hits, ${replay.projectiles.filter((p) => p.ability).length} identified projectiles`);
  console.log('replay ok');
  await checkSeeks(replay);
} else {
  checkMuzzles();
  await checkModels(runner);
}
