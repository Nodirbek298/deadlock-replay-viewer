import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';

import { bindRig, recordedPose } from '../src/animation/recorded.ts';
import { MODEL, SIDE } from '../src/replay/effects.ts';
import { sampleHero } from '../src/replay/sample.ts';
import type { EffectStream, Replay, Team } from '../src/replay/types.ts';
import { statusUniforms } from '../src/viewer/bodyStatus.ts';
import { createEffects } from '../src/viewer/effects.ts';
import type { EffectModel } from '../src/viewer/effects.ts';
import { loadFigure } from '../src/viewer/figureModel.ts';
import { toSource, weaponMuzzle } from '../src/viewer/heroModel.ts';
import { EFFECT_MODEL } from '../src/viewer/lighting.ts';
import type { Stage } from '../src/viewer/stage.ts';
import { model } from './poses.ts';
import { readClips } from './recipeCheck.ts';

/** Effects of the demos that may draw nothing, each for something the viewer does not have. */
const EMPTY = new Set([
  // Only a light.
  'abilities/melee/melee_heavy_activate',
  // Nothing in the file.
  'abilities/heavy_barrage_explode', 'generic/null', 'abilities/ghost/ghost_blood_exchange_caster', 'abilities/doorman/doorman_hotel_cast',
  'abilities/unicorn/unicorn_prismatic_barrier_create', 'npc/neutrals/neutral_book_creature/neutral_attack_sleep_ring_channel_cast',
  // A whole turret, or a hero's own model.
  'abilities/mcginnis/mcginnis_sentry_deploy_projectile', 'abilities/tengu/tengu_stone_form_model', 'abilities/shiv/shiv_dash_trail',
  // As large as a control point that the demo leaves at zero.
  'abilities/doorman/doorman_bell_impact',
  // Over before its chain is due.
  'abilities/punkgoat/punkgoat_tether_rope',
]);

const TICKS = [1, 3, 8, 20, 48, 100];

/** The stream with nothing but one of its effects. */
function only(stream: EffectStream, i: number): EffectStream {
  const from = stream.first[i], to = stream.first[i + 1];
  return {
    ...stream, ids: [stream.ids[stream.effect[i]]], effect: stream.effect.slice(i, i + 1).fill(0), first: Uint32Array.of(0, to - from),
    tick: stream.tick.slice(i, i + 1), stop: stream.stop.slice(i, i + 1), cut: stream.cut.slice(i, i + 1),
    at: stream.at.slice(from, to), point: stream.point.slice(from, to), anchor: stream.anchor.slice(from, to), attachment: stream.attachment.slice(from, to),
    turn: stream.turn.slice(from, to), place: stream.place.slice(from * 3, to * 3),
  };
}

/** Where an effect starts, roughly. */
function placeOf(replay: Replay, stream: EffectStream, i: number) {
  const { ticksPerSample, unitStride } = replay;
  let row = stream.first[i];
  for (let k = row; k < stream.first[i + 1]; k++) if (stream.point[k] === 0) row = k;
  const anchor = stream.anchor[row], sample = Math.floor(stream.tick[i] / ticksPerSample);
  if (anchor < 0) return [...stream.place.subarray(row * 3, row * 3 + 3)];
  const flight = stream.flights.find((other) => other.anchor === anchor);
  if (flight) return flight.from;
  const hero = stream.heroes[anchor], handle = stream.anchors[anchor];
  if (hero >= 0) return [...replay.heroes[hero].pos.subarray(sample * 3, sample * 3 + 3)];
  const rows = stream.tracks.find((track) => track.anchor === anchor)?.rows;
  if (rows) {
    let at = 0;
    while (at + 6 < rows.length && rows[at + 6] <= stream.tick[i]) at += 6;
    return [...rows.subarray(at + 1, at + 4)];
  }
  const unit = replay.units.findLast((item) => item.handle === handle && item.start * unitStride <= sample);
  if (unit) {
    const at = Math.min(unit.pos.length / 4 - 1, Math.floor(sample / unitStride) - unit.start) * 4;
    return [...unit.pos.subarray(at, at + 3)];
  }
  const objective = replay.objectives.find(({ target }) => target?.handle === handle);
  return objective ? [objective.x, objective.y, objective.z] : [0, 0, 0];
}

/** Runs the viewer's own effects over effects of the demo without a graphics card, and counts what they would draw. */
async function player(replay: Replay, stream: EffectStream, leaveDuringAdd = false, canvas = new EventTarget(), shots: Replay['shots'] = []) {
  const world = new THREE.Group().rotateX(-Math.PI / 2);
  world.updateMatrixWorld(true);
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 4, 40000);
  type Pass = { render(renderer: object, write: object, read: object): void };
  const passes = new Set<Pass>();
  const nothing = (): EffectModel => ({ group: new THREE.Group(), model: null });
  const heroes = replay.heroes.map(nothing);
  for (const { group } of heroes) world.add(group);
  const anchor = stream.anchor[stream.point.indexOf(0)];
  const wearer = heroes[stream.heroes[anchor]] ?? nothing();
  const effects = createEffects({ ...replay, shots, effects: stream }, {
    world, camera, fog: new THREE.Fog(0, 8000, 40000), renderer: { domElement: canvas },
    async addEffects(pass: Pass) {
      if (leaveDuringAdd) effects.dispose();
      passes.add(pass);
    },
    removeEffects(pass: Pass) { assert.ok(passes.delete(pass)); },
  } as unknown as Stage, heroes, handle => handle === stream.anchors[anchor] ? wearer : undefined, () => {});
  await effects.prepared;
  assert.equal(passes.size, leaveDuringAdd ? 0 : 1, 'only a live view keeps a particle pass');
  const [pass] = passes;
  const frustum = new THREE.Frustum(), matrix = new THREE.Matrix4();
  return {
    effects, heroes, passes, world,
    wearStatus() {
      const uniforms = statusUniforms();
      wearer.model = { object: wearer.group, status: () => uniforms };
      return uniforms;
    },
    update([x, y, z]: number[], tick: number, near = 500, team?: Team, budgetChecks = Infinity, advancing = false) {
      camera.position.set(x - near * 0.8, z + near * 0.5, -y + near * 0.33);
      camera.lookAt(x, z + 40, -y);
      camera.updateMatrixWorld();
      const { now } = performance;
      let checks = 0;
      performance.now = () => ++checks > budgetChecks ? 1000 : 0;
      try {
        effects.update(tick, frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)), team, advancing);
      } finally {
        performance.now = now;
      }
    },
    /** Quads, models and lights of the last update, and where the quads are. */
    drawn() {
      let quads = 0, lights = 0, corners: number[] = [];
      pass.render({
        autoClear: true, properties: new WeakMap(), shadowMap: {}, setRenderTarget() {}, compile() {},
        render(scene: THREE.Scene) {
          const { geometry, material } = scene.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial | THREE.ShaderMaterial[]>;
          if (!Array.isArray(material)) {
            lights = material.uniforms.count.value;
            return;
          }
          const [{ uniforms }] = material;
          quads = geometry.groups.reduce((sum, { count }) => sum + count / 6, 0);
          corners = Array.from(uniforms.quads.value.image.data.subarray(0, quads * 36));
        },
      }, { texture: null, depthTexture: null }, {});
      let models = 0;
      world.traverse((object) => {
        const { geometry, visible } = object as THREE.Mesh<THREE.InstancedBufferGeometry>;
        if (visible && geometry?.isInstancedBufferGeometry) models += geometry.instanceCount;
      });
      return { quads, models, lights, corners };
    },
  };
}

async function checkMissingGroup(replay: Replay, stream: EffectStream) {
  const pair: EffectStream = {
    ...stream, ids: ['1kxuurqru7cyg', '34ggkcd1gexzt'], effect: Uint16Array.of(0, 1),
    tick: Uint32Array.of(10, 10), stop: Int32Array.of(16, 20), cut: Uint8Array.of(1, 1),
    first: Uint32Array.of(0, 1, 2), at: Uint32Array.of(10, 10), point: Uint8Array.of(0, 0),
    anchor: Int32Array.of(-1, -1), attachment: new Uint8Array(2), turn: Int32Array.of(-1, -1), place: new Float32Array(6),
  };
  const { fetch } = globalThis, { warn } = console;
  const missing = new Set(['game/fx/systems/generic.bin', 'game/fx/weapons.json']);
  let warnings = 0;
  globalThis.fetch = (url) => missing.has(String(url).split('?')[0])
    ? Promise.resolve(new Response(null, { status: 404 })) : fetch(url);
  console.warn = (message, ...args) => {
    if (message === 'Skipping particle group generic:' || message === 'Skipping weapon particles:') warnings++;
    else warn(message, ...args);
  };
  try {
    const play = await player(replay, pair);
    assert.equal(warnings, 2);
    for (const tick of [9, 13, 16, 13]) {
      play.update([0, 0, 0], tick);
      assert.equal(play.drawn().lights, tick === 13 ? 1 : 0, 'unrelated light keeps its own lifetime and rewinds');
    }
    play.effects.dispose();
    assert.equal(play.passes.size, 0);
  } finally {
    globalThis.fetch = fetch;
    console.warn = warn;
  }
  await player(replay, pair, true);
}

/** Until what the effects asked for has arrived; large models take longer. */
async function settle(milliseconds = 0) {
  for (let i = 0; i < 6; i++) await new Promise((done) => setImmediate(done));
  if (milliseconds) await new Promise((done) => setTimeout(done, milliseconds));
}

async function checkAttachedModel(replay: Replay, stream: EffectStream, names: Record<string, string>) {
  const i = stream.effect.findIndex((kind) => names[stream.ids[kind]] === 'abilities/bookworm/bookworm_shield');
  if (i < 0) return;
  const shield = only(stream, i), hero = shield.heroes[shield.anchor[0]];
  if (!(hero >= 0)) return;
  const canvas = new EventTarget();
  const play = await player(replay, shield, false, canvas);
  const { fetch } = globalThis;
  let models = 0, symbols = 0;
  globalThis.fetch = (url) => {
    if (String(url).includes('bookworm_shield.bin')) models++;
    if (String(url).includes('particle-symbols-symbol_shield.webp')) symbols++;
    return fetch(url);
  };
  try {
    play.update([0, 0, 0], shield.tick[0] - replay.tickRate * 10);
    play.effects.follow((hero + 1) % replay.heroes.length);
    await settle();
    assert.equal(models, 0, 'no distant shield for another hero');
    play.effects.follow(hero);
    await settle();
    assert.equal(models, 1, 'switching heroes while paused prepares the next attached model');
    assert.equal(play.drawn().models, 0, 'preparing a model does not show it early');
    play.effects.follow(-1);
    play.effects.follow(hero);
    await settle();
    assert.equal(models, 1, 'reuse the pending model');
    assert.equal(symbols, 1);
    const full = await player(replay, shield, false, canvas);
    try {
      play.effects.dispose();
      full.effects.follow(hero);
      full.update([0, 0, 0], shield.tick[0] - replay.tickRate * 10);
      await settle();
      assert.equal(symbols, 1, 'the full replay inherits the opening textures');
      assert.equal(getEventListeners(canvas, 'webglcontextlost').length, 1);
      canvas.dispatchEvent(new Event('webglcontextlost'));
      canvas.dispatchEvent(new Event('webglcontextrestored'));
      full.update([0, 0, 0], shield.tick[0] - replay.tickRate * 9);
      await settle();
      assert.equal(symbols, 2, 'restoring the graphics context needs a fresh texture');
      const at = placeOf(replay, stream, i), tick = shield.tick[0] + 20;
      full.update(at, tick);
      await settle(20);
      for (const t of [tick, shield.tick[0] - 1, tick]) {
        full.update(at, t);
        const layers: THREE.RawShaderMaterial[] = [];
        full.world.traverseVisible(object => {
          const { material } = object as THREE.Mesh;
          if (material instanceof THREE.RawShaderMaterial) layers.push(material);
        });
        if (t < tick) {
          assert.equal(layers.length, 0, 'no stale shield mask on rewind');
          continue;
        }
        const solid = layers.find(layer => !layer.transparent);
        const front = layers.find(layer => layer.transparent && layer.depthWrite);
        const glow = layers.find(layer => !layer.depthWrite);
        assert.ok(solid && front && glow);
        assert.equal(solid.uniforms.surfaceMark.value, EFFECT_MODEL, 'the sword rejects ground projections');
        assert.equal(front.uniforms.surfaceMark.value, EFFECT_MODEL, 'the shield marks its nearest surface');
        assert.deepEqual([front.colorWrite, front.blendSrc, front.blendDst, front.blendSrcAlpha, front.blendDstAlpha],
          [true, THREE.ZeroFactor, THREE.OneFactor, THREE.OneFactor, THREE.ZeroFactor]);
        assert.deepEqual([glow.uniforms.surfaceMark.value, glow.blendSrcAlpha, glow.blendDstAlpha],
          [0, THREE.ZeroFactor, THREE.OneFactor], 'the glow preserves the mask');
      }
    } finally {
      full.effects.dispose();
    }
    assert.equal(getEventListeners(canvas, 'webglcontextlost').length, 0);
    assert.equal(getEventListeners(canvas, 'webglcontextrestored').length, 0);
  } finally {
    globalThis.fetch = fetch;
    play.effects.dispose();
  }
}

/** What an effect looks like after a jump must not depend on the models that were drawn before it. */
async function checkJumps(replay: Replay, stream: EffectStream) {
  const { effects, models } = JSON.parse(readFileSync('public/game/fx/index.json', 'utf8')) as { effects: Record<string, string>; models: Record<string, { attachments: [string, ...number[]][] }> };
  let tested = 0;
  for (let i = 0; i < stream.effect.length && tested < 3; i++) {
    const row = stream.first[i], hero = stream.heroes[stream.anchor[row]] ?? -1;
    if (stream.first[i + 1] === row || hero < 0 || stream.point[row] !== 0 || !/cast|shield|debuff/.test(effects[stream.ids[stream.effect[i]]])) continue;
    const bone = models[`heroes/${replay.heroes[hero].heroId}`]?.attachments[stream.attachment[row] - 1]?.[0];
    if (!bone || bone === 'root_motion') continue;
    const { effects: playing, heroes, update, drawn } = await player(replay, only(stream, i));
    const at = placeOf(replay, stream, i), tick = stream.tick[i] + 8;
    const jump = () => {
      update(at, tick - 2000);
      update(at, tick);
      return drawn().corners;
    };
    jump();
    await settle();
    const before = jump();
    const object = new THREE.Object3D(), joint = new THREE.Object3D();
    joint.name = bone;
    joint.position.set(0, 3, 0);
    heroes[hero].group.position.fromArray(at);
    heroes[hero].group.add(object.add(joint));
    heroes[hero].model = { object };
    update(at, tick);
    const arrived = drawn().corners;
    const posed = jump();
    assert.deepEqual(arrived, posed, effects[stream.ids[stream.effect[i]]] + ' on model arrival while paused');
    for (const scale of [1.6, 1]) {
      heroes[hero].group.scale.setScalar(scale);
      update(at, tick);
      assert.deepEqual(drawn().corners, jump(), 'orbit zoom follows the resized hero while paused');
    }
    object.visible = false;
    update(at, tick - 1);
    object.visible = true;
    update(at, tick);
    assert.deepEqual(drawn().corners, posed, effects[stream.ids[stream.effect[i]]] + ' on a single step after the model arrived');
    object.visible = false;
    const after = jump();
    playing.dispose();
    if (!before.length || before.every((value, k) => value === posed[k])) continue;
    assert.deepEqual(after, before, `${effects[stream.ids[stream.effect[i]]]} after its model has gone`);
    tested++;
  }
  assert.equal(tested, 3, 'effects that hang from bones');
}

async function checkPickupSides(replay: Replay, stream: EffectStream, names: Record<string, string>) {
  const tested = new Set<string>();
  for (const [i, kind] of stream.effect.entries()) {
    const name = names[stream.ids[kind]];
    if (!/^(environment\/health_pack_dropped_ambient_(amber|sapphire)|generic\/spirit_orb_ambient)(_enemy)?$/.test(name)) continue;
    if (tested.has(name) || stream.stop[i] - stream.tick[i] < 16) continue;
    const one = only(stream, i);
    const side = one.point.indexOf(SIDE);
    if (side < 0) continue;
    const owner = one.place[side * 3];
    const team = name.endsWith('_enemy') ? 1 - owner : owner;
    const play = await player(replay, one);
    const at = placeOf(replay, stream, i), tick = stream.tick[i] + 8;
    const count = (t: number, side: Team) => {
      play.update(at, t, 500, side);
      const { quads, models } = play.drawn();
      return quads + models;
    };
    count(tick, team);
    await settle(20);
    assert.ok(count(tick, team) > 0, name + ' is visible without nearby shots');
    assert.equal(count(tick, 1 - team), 0, name + ' is hidden from the other side');
    assert.equal(count(stream.tick[i] - 1, team), 0);
    assert.ok(count(tick, team) > 0, name + ' returns on seek');
    play.effects.dispose();
    tested.add(name);
  }
  if (replay.matchId === '149213230' || replay.matchId === '147726071') assert.equal(tested.size, 6);
}

async function checkLeapColor(replay: Replay, stream: EffectStream, names: Record<string, string>) {
  const i = stream.effect.findIndex(kind => names[stream.ids[kind]] === 'abilities/abrams/abrams_leap_impact');
  if (i < 0) return;
  const play = await player(replay, only(stream, i));
  const at = placeOf(replay, stream, i), tick = stream.tick[i] + 8;
  play.update(at, tick);
  await settle(20);
  play.update(at, tick);
  let blue = false;
  play.world.traverseVisible(object => {
    const { geometry } = object as THREE.Mesh<THREE.InstancedBufferGeometry>;
    const glow = geometry?.attributes.illum;
    if (glow && glow.getZ(0) > glow.getY(0) && glow.getY(0) > glow.getX(0)) blue = true;
  });
  assert.ok(blue, 'the leap impact keeps all three channels of its blue glow');
  play.effects.dispose();
}

async function checkDebris(replay: Replay, stream: EffectStream, names: Record<string, string>) {
  const i = stream.effect.findIndex(kind => names[stream.ids[kind]]?.endsWith('/neutral_attack_sludge_puddle'));
  if (i < 0) return;
  const play = await player(replay, only(stream, i));
  const at = placeOf(replay, stream, i), tick = stream.tick[i];
  play.update(at, tick + 8);
  await settle(20);
  for (const t of [tick + 8, tick - 1, tick + 8]) {
    play.update(at, t);
    const shapes = new Set<number>();
    play.world.traverseVisible(object => {
      const { geometry } = object as THREE.Mesh<THREE.InstancedBufferGeometry>;
      if (geometry?.isInstancedBufferGeometry) shapes.add(geometry.attributes.position.count);
    });
    if (t < tick) assert.equal(shapes.size, 0);
    else assert.ok(shapes.size > 1, 'debris models loaded together keep distinct shapes despite sharing a material');
  }
  play.effects.dispose();
}

async function checkTomes(replay: Replay, stream: EffectStream) {
  const tested = new Set<string>();
  let pickups = 0;
  for (const i of stream.effect.keys()) {
    const row = stream.point.subarray(stream.first[i], stream.first[i + 1]).indexOf(MODEL + 2);
    if (row < 0) continue;
    const name = stream.models[stream.attachment[stream.first[i] + row] - 1];
    if (!name) continue;
    pickups++;
    if (tested.has(name)) continue;
    const play = await player(replay, only(stream, i));
    const at = placeOf(replay, stream, i), tick = stream.tick[i];
    const visible = (t: number) => {
      play.update(at, t);
      const seen: string[] = [];
      play.world.traverseVisible(object => {
        if (/^powerup_[a-z]+_tome$/.test(object.name)) seen.push(object.name);
      });
      return seen;
    };
    visible(tick + 32);
    await loadFigure(name, 0);
    const expected = ['powerup_' + name.slice(5) + '_tome'];
    assert.deepEqual(visible(tick + 32), expected);
    assert.deepEqual(visible(tick + 130), [], 'the tome disappears before the glow ends');
    assert.deepEqual(visible(tick - 1), [], 'seeking back before the pickup hides the model');
    assert.deepEqual(visible(tick + 32), expected, 'the right tome returns on rewind');
    play.effects.dispose();
    tested.add(name);
  }
  if (replay.matchId === '149213230' || replay.matchId === '147726071') {
    assert.equal(tested.size, 10);
    assert.equal(pickups, replay.matchId === '149213230' ? 46 : 218);
  }
}

async function checkEffectPose(replay: Replay, stream: EffectStream, names: Record<string, string>, name: string, a: number, b: number, offset = 16) {
  const start = replay.matchId === '149213230' ? a : replay.matchId === '147726071' ? b : 0;
  if (!start) return;
  const id = stream.effect.findIndex((kind, i) => stream.tick[i] === start && names[stream.ids[kind]] === name);
  assert.ok(id >= 0, name);
  const index = stream.heroes[stream.anchor[stream.first[id]]];
  const play = await player(replay, only(stream, id));
  await comparePose(replay, play, index, placeOf(replay, stream, id), start, offset, name);
}

async function checkTracerPose(replay: Replay, stream: EffectStream) {
  const first = replay.matchId === '149213230';
  if (!first && replay.matchId !== '147726071') return;
  const shot = replay.shots.find(s => s.tick === (first ? 1655 : 2828) && replay.heroes[s.hero]?.heroId === (first ? 86 : 65))!;
  const empty = { ...stream, ids: [], effect: new Uint16Array(), tick: new Uint32Array() };
  const play = await player({ ...replay, hits: [] }, empty, false, undefined, [shot]);
  await comparePose(replay, play, shot.hero, [shot.x, shot.y, shot.z], shot.tick, 4, 'a shot without a simultaneous flash');
}

async function comparePose(replay: Replay, play: Awaited<ReturnType<typeof player>>, index: number, at: number[], start: number, offset: number, name: string) {
  const hero = replay.heroes[index], library = await readClips(hero.heroId);
  const read = recordedPose(library, hero, replay.topologies)!;
  const { scene } = await model(hero.heroId);
  const rig = bindRig(scene, library), object = toSource(scene, 1);
  const wearer = play.heroes[index], state = {} as ReturnType<typeof sampleHero>;
  wearer.group.add(object);
  wearer.model = { object, library, muzzle: weaponMuzzle(scene, hero.heroId) };
  const step = (tick: number, advancing = false) => {
    sampleHero(replay, hero, tick, state);
    wearer.group.position.set(state.x, state.y, state.z);
    wearer.group.rotation.z = THREE.MathUtils.degToRad(state.bodyYaw);
    rig.write(read(tick / replay.ticksPerSample)!);
    play.update(at, tick, 500, undefined, Infinity, advancing);
  };
  step(start);
  await settle(20);
  for (const scale of [1, 1.6]) {
    wearer.group.scale.setScalar(scale);
    step(start - 1);
    for (let tick = start; tick <= start + offset; tick++) step(tick, true);
    const live = play.drawn().corners;
    assert.ok(live.length);
    step(start - 1);
    step(start + offset);
    const sought = play.drawn().corners;
    assert.equal(sought.length, live.length);
    assert.ok(sought.every((v, j) => Math.abs(v - live[j]) < 0.001), name + ' keeps its playback positions after a seek');
  }
  play.effects.dispose();
}

async function checkLongSeeks(replay: Replay, stream: EffectStream, names: Record<string, string>) {
  const effects = replay.matchId === '149213230'
    ? [['generic/air_jump', 1248], ['generic/spirit_orb_ambient', 2045]] as const
    : replay.matchId === '147726071' ? [['items/ice_blast', 54309], ['generic/air_dash', 54343]] as const : [];
  for (const [name, start] of effects) {
    const id = stream.effect.findIndex((kind, j) => stream.tick[j] === start && names[stream.ids[kind]] === name);
    assert.ok(id >= 0);
    const origin = placeOf(replay, stream, id);
    const effect = await player(replay, only(stream, id));
    const frame = (offset: number) => {
      effect.update(origin, start + offset);
      return effect.drawn();
    };
    frame(10);
    await settle(20);
    const initial = frame(10);
    assert.ok(initial.quads > 0, name);
    frame(128);
    frame(160);
    assert.equal(frame(320).quads, 0, name + ' expires');
    const rewind = frame(10);
    assert.equal(rewind.quads, initial.quads, name + ' is drawn only once after discovering its actual lifetime');
    assert.deepEqual(rewind, initial);
    effect.effects.dispose();
  }
  if (replay.matchId !== '147726071') return;
  const tick = 77264;
  const i = stream.effect.findIndex((kind, j) => names[stream.ids[kind]] === 'modifiers/respawn_credit_buff' &&
    stream.tick[j] === 74348 && replay.heroes[stream.heroes[stream.anchor[stream.first[j]]]]?.heroId === 65);
  assert.ok(i >= 0);
  const hero = replay.heroes[stream.heroes[stream.anchor[stream.first[i]]]];
  const at = [...hero.pos.subarray(tick * 3, tick * 3 + 3)];
  const play = await player(replay, only(stream, i));
  play.update(at, tick);
  await settle(20);
  play.update(at, tick);
  const { corners } = play.drawn();
  const heights = [];
  for (let k = 0; k < corners.length; k += 36) {
    if (corners[k + 28] < 40) continue;
    // The midpoint of opposite corners is the center of the sprite.
    const [x, y, z] = at.map((v, j) => (corners[k + j] + corners[k + j + 12]) / 2 - v);
    assert.ok(Math.hypot(x, y) < 0.1);
    heights.push(Math.round(z));
  }
  assert.deepEqual(heights.sort((a, b) => a - b), [2, 70], 'the respawn ring and beam follow Venator through fast movement');
  play.effects.dispose();

  const pickup = stream.effect.findIndex((kind, j) => names[stream.ids[kind]] === 'environment/health_pack_floating_world' &&
    stream.tick[j] === 9584 && stream.stop[j] > 79705);
  assert.ok(pickup >= 0);
  const drop = await player(replay, only(stream, pickup));
  const point = placeOf(replay, stream, pickup);
  drop.update(point, 79705, 500, undefined, 32);
  await settle(20);
  drop.update(point, 79705, 500, undefined, 32);
  assert.ok(drop.drawn().quads, 'a stationary pickup catches up without stepping through thousands of leftover ticks');
  drop.effects.dispose();
}

async function checkCatchUp(replay: Replay, stream: EffectStream, names: Record<string, string>) {
  if (replay.matchId !== '149213230' && replay.matchId !== '147726071') return;
  const first = replay.matchId === '149213230';
  const name = first ? 'abilities/shiv/shiv_rage_buff' : 'modifiers/respawn_credit_buff';
  const tick = first ? 46013 : 77264;
  const i = stream.effect.findIndex((kind, j) => names[stream.ids[kind]] === name && stream.tick[j] === (first ? 45313 : 74348));
  assert.ok(i >= 0);
  const hero = stream.heroes[stream.anchor[stream.first[i]]];
  const pos = replay.heroes[hero].pos, at = [...pos.subarray(tick * 3, tick * 3 + 3)];
  const play = await player(replay, only(stream, i));
  play.update(at, tick);
  await settle(20);
  play.update(at, tick);
  const before = play.drawn().corners;
  assert.ok(before.length);
  for (const checks of [3, 5, 7]) {
    play.update(at, stream.tick[i] - 1);
    play.update(at, tick, 500, undefined, checks);
    assert.equal(play.drawn().quads, 0, 'a partial simulation stays hidden');
    play.update(at, tick);
    const after = play.drawn().corners;
    assert.ok(after.length === before.length && before.every((value, j) => value === after[j]), name + ' after a frame runs out of time');
  }
  play.effects.dispose();
}

/** Every effect of the demo has to draw something, for the viewer draws nothing of its own in its place. */
export async function checkEffectsPlay(replay: Replay) {
  const { fetch: realFetch, createImageBitmap: realBitmap, OffscreenCanvas: realCanvas } = globalThis;
  const { self } = globalThis;
  Object.assign(globalThis, { self: globalThis });
  globalThis.fetch = async (url) => String(url instanceof Request ? url.url : url).startsWith('blob:') ? realFetch(url)
    : new Response(String(url).endsWith('.webp') ? '' : new Uint8Array(readFileSync(`public/${String(url).split('?')[0]}`)));
  globalThis.createImageBitmap = (async () => ({ width: 1, height: 1, close() {} })) as unknown as typeof createImageBitmap;
  globalThis.OffscreenCanvas = class {
    getContext() {
      return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) };
    }
  } as unknown as typeof OffscreenCanvas;
  try {
    const stream = replay.effects!;
    await checkMissingGroup(replay, stream);
    await checkJumps(replay, stream);
    const { effects: names } = JSON.parse(readFileSync('public/game/fx/index.json', 'utf8')) as { effects: Record<string, string> };
    await checkAttachedModel(replay, stream, names);
    await checkPickupSides(replay, stream, names);
    await checkLeapColor(replay, stream, names);
    await checkDebris(replay, stream, names);
    await checkTomes(replay, stream);
    await checkCatchUp(replay, stream, names);
    await checkEffectPose(replay, stream, names, 'generic/air_dash', 1440, 54343);
    await checkEffectPose(replay, stream, names, 'generic/generic_health_regen', 2438, 2526);
    await checkEffectPose(replay, stream, names, 'generic/generic_lifesteal', 6986, 3132);
    await checkEffectPose(replay, stream, names, 'environment/zip_line_attach_speed', 469, 992);
    await checkEffectPose(replay, stream, names, 'weapon_fx/bookworm/bookworm_muzzle_flash', 1547, 929, 5);
    await checkEffectPose(replay, stream, names, 'weapon_fx/inferno/inferno_muzzle_flash', 1619, 0, 2);
    await checkEffectPose(replay, stream, names, 'weapon_fx/mcginnis/mcginnis_muzzle_flash', 0, 1419, 5);
    await checkTracerPose(replay, stream);
    await checkLongSeeks(replay, stream, names);
    const all = new Map<number, number[]>();
    stream.effect.forEach((kind, i) => {
      const list = all.get(kind);
      if (list) list.push(i);
      else all.set(kind, [i]);
    });
    let waiting = [...all], lit = 0;
    // Some instances are over at once or show something far from where they start, so others get a try, also from further away.
    for (const [share, near, wait] of [[0.5, 500, 0], [0, 2500, 20], [0.99, 500, 20], [0.25, 2500, 20], [0.75, 500, 20]]) {
      if (!waiting.length) break;
      const left: typeof waiting = [];
      for (const kind of waiting) {
        const i = kind[1][Math.floor(share * kind[1].length)];
        const one = only(stream, i), name = names[one.ids[0]];
        const at = placeOf(replay, stream, i), start = stream.tick[i];
        const side = one.point.indexOf(SIDE) * 3;
        const team = side < 0 ? undefined : one.place[side + 1] ? 1 - one.place[side] : one.place[side];
        if (name === 'weapon_fx/ratking/ratking_tracer' && one.stop[0] === start) {
          // Point-blank shots end before the tracer fades in. Also test a flight that lasts long enough.
          const instant = await player(replay, one);
          instant.update(at, start + 8, near);
          await settle(20);
          instant.update(at, start + 8, near);
          assert.equal(instant.drawn().quads, 0);
          instant.effects.dispose();
          one.stop[0] += 16;
        }
        const play = await player(replay, one);
        const status = play.wearStatus();
        let seen = false;
        for (const later of TICKS) {
          // Textures are asked for by the first update that needs them.
          play.update(at, start + later, near, team);
          await settle(wait);
          play.update(at, start + later, near, team);
          const { quads, models, lights } = play.drawn();
          if (lights) lit++;
          const worn = status.statusSize.value.x > 0;
          seen = name === 'npc/unstable_rift/unstable_rift_trooper' ? worn && quads > 0 : worn || quads + models > 0;
          if (seen) break;
        }
        play.effects.dispose();
        if (!seen && !EMPTY.has(name)) left.push(kind);
      }
      waiting = left;
    }
    assert.deepEqual(waiting.map(([kind]) => names[stream.ids[kind]]), [], 'effects that draw nothing');
    assert(lit > 0, 'effects that light what is around them');
    console.log(`  ${all.size} kinds of effects played, lights seen ${lit} times`);
  } finally {
    Object.assign(globalThis, { self });
    globalThis.fetch = realFetch;
    globalThis.createImageBitmap = realBitmap;
    globalThis.OffscreenCanvas = realCanvas;
  }
}
