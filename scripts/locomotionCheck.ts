import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createLocomotion, strideOffsets } from '../src/animation/locomotion.ts';
import { abilityId } from '../src/replay/ability.ts';
import { bodyStances } from '../src/replay/stances.ts';
import type { HeroPose } from '../src/replay/timeline.ts';
import { DASH, DUCKED, MANTLE, ON_GROUND, RELOAD, SLIDE, SPRINT, ZIPLINE } from '../src/replay/types.ts';
import type { HeroTrack } from '../src/replay/types.ts';

export function checkLocomotion() {
  const mixer = new THREE.AnimationMixer(new THREE.Group());
  const actions = new Map(['idle', 'air', 'slide'].map((name) =>
    [name, mixer.clipAction(new THREE.AnimationClip(name, 2, []))]));
  const moves = new Uint16Array(48);
  const health = new Uint16Array(48).fill(100);
  const hero = { moves, health, motion: new Float32Array(48 * 4) } as HeroTrack;

  for (const [name, flags] of [['air', 0], ['slide', SLIDE]] as const) {
    health.fill(100);
    health[40] = 0;
    moves.fill(flags);
    if (name === 'air') moves.fill(MANTLE | ON_GROUND, 8, 12);
    moves.fill(ON_GROUND, 16, 20);
    moves.fill(ON_GROUND, 25, 30);
    const move = createLocomotion(hero, 1 / 32, actions);
    const clip = actions.get(name)!;
    for (const [sample, start] of [[12.81, 0], [20.79, 0], [20.81, 0], [35, 30], [42, 41], [20.81, 0]]) {
      for (const action of actions.values()) action.weight = 0;
      move({ sample, seconds: sample / 32, sinceDeath: Infinity } as HeroPose);
      assert.ok(clip.weight > 0);
      assert.equal(clip.time, (sample - start) / 32, `${name} clock at ${sample}`);
    }
  }
  moves.fill(ON_GROUND);
  moves.fill(0, 8, 11);
  hero.motion[11 * 4 + 1] = 300;
  const idle = actions.get('idle')!;
  const fallback = createLocomotion(hero, 1 / 32, new Map([['idle', idle]]));
  for (const sample of [12, 15, 10]) {
    idle.weight = 0;
    fallback({ sample, seconds: sample / 32, sinceDeath: Infinity } as HeroPose);
    assert.equal(idle.time, sample / 32, 'missing run and air clips keep one idle clock');
  }
  health.fill(100);
  moves.fill(ON_GROUND).fill(ON_GROUND | RELOAD, 0, 18).fill(ON_GROUND | RELOAD, 22, 32);
  const reload = createLocomotion(hero, 1 / 64, actions);
  const loading = (sample: number, shot: number) =>
    reload({ sample, seconds: sample / 64, sinceShot: (sample - shot) / 64, sinceDeath: Infinity } as HeroPose).reload;
  assert.ok(loading(19, -Infinity) > 0.8, 'uninterrupted reload eases out');
  assert.equal(loading(19, 19), 0, 'first shot after reload recoils immediately');
  assert.equal(loading(21.5, 19), 0, 'the old reload does not resume between shots');
  assert.ok(loading(23, 19) > 0 && loading(23, 19) < 0.2, 'a later reload starts independently');
  assert.ok(loading(17, 17) > 0.99, 'retain a recorded active reload during an ability event');
  assert.equal(loading(19, 19), 0);
  moves.fill(ON_GROUND | DUCKED);
  const run = mixer.clipAction(new THREE.AnimationClip('run_n', 0.75, []));
  actions.set('run_n', run);
  for (const speed of [60, 115, 170]) {
    hero.motion.fill(0);
    for (let i = 0; i < moves.length; i++) hero.motion[i * 4 + 1] = speed;
    const move = createLocomotion(hero, 1 / 32, actions);
    idle.weight = run.weight = 0;
    move({ sample: 12, seconds: 12 / 32, sinceDeath: Infinity } as HeroPose);
    assert.ok(Math.abs(run.weight - (speed - 60) / 110) < 1e-6, 'ease into the stride');
    assert.ok(Math.abs(idle.weight + run.weight - 1) < 1e-6);
  }
  hero.stridePhase = Uint16Array.of(0, 0, 35389, 40305, 0);
  const stride = [0, 0.025, 0.05, 0.075, 0.17];
  stride.forEach((phase, i) => { hero.motion[i * 4 + 3] = phase * 0.75; });
  const offsets = strideOffsets(hero, 0.75, 1 / 32)!;
  const resumed = stride[3] + offsets[3] - stride[2] - offsets[2];
  assert.ok(resumed > 0.025 && resumed < 0.05, 'reacquiring a phase cannot quadruple the walk rate');
  assert.ok(stride[4] + offsets[4] - stride[3] - offsets[3] < 0.073, 'cap unrecorded sprint cadence');
  checkStages();
  checkBlends();
  console.log('movement fades, stride reacquisition, resets and rewind ok');
}

/** Ziplines, jumps, knockdowns, a freeze and kicks off walls, each against the timing in the game's animation graph. */
function checkStages() {
  const mixer = new THREE.AnimationMixer(new THREE.Group());
  const clips: Record<string, number> = {
    idle: 2, run_n: 0.75, air: 2, jump: 1, jump_zipline: 1, dash: 1, slide: 2, slide_start: 0.5, slide_end: 1,
    dash_air_forward: 1, dash_air_back: 1, dash_air_left: 1, dash_air_right: 1,
    zipline_await: 2, zipline_reel: 2, zipline_start: 1, zipline: 4, zipline_boosted: 4,
    knockdown_air_start: 0.5, knockdown_air: 1, knockdown_small: 1, knockdown_medium_start: 0.5, knockdown_medium: 0,
    knockdown_large_start: 0.5, knockdown_large: 1, knockdown_large_getup: 1.5,
  };
  const actions = new Map(Object.entries(clips).map(([name, seconds]) =>
    [name, mixer.clipAction(new THREE.AnimationClip(name, seconds, []))]));
  const size = 700;
  const moves = new Uint16Array(size).fill(ON_GROUND);
  const motion = new Float32Array(size * 4);
  const hero = { moves, motion, health: new Uint16Array(size).fill(100) } as HeroTrack;
  let move = createLocomotion(hero, 1 / 64, actions);
  const at = (sample: number) => {
    for (const action of actions.values()) action.weight = 0;
    const state = move({ sample, seconds: sample / 64, sinceDeath: Infinity } as HeroPose);
    const playing = [...actions.values()].filter((action) => action.weight > 1e-4);
    assert.ok(Math.abs(playing.reduce((sum, action) => sum + action.weight, 0) - 1) < 1e-3, `weights at ${sample}`);
    return { riding: round(state.riding), staged: round(state.staged), name: playing.map((action) => action.getClip().name).join(' '), time: playing[0].time * 64 };
  };
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const near = (value: number, expected: number, what: string) => assert.ok(Math.abs(value - expected) < 0.51, `${what}: ${value}`);

  moves.fill(0, 5, 40).fill(ZIPLINE, 40, 240).fill(SPRINT, 240, 400);
  hero.pos = new Float32Array(size * 3);
  for (let i = 240; i < size; i++) hero.pos[i * 3 + 2] = -((i - 264) ** 2) / 10;
  hero.ziplineApproaches = [{ start: 10, latch: 30, end: 40 }, { start: 300, end: 320 }];
  hero.stances = [{ kind: 'boosted', start: 140, end: 200 }];
  move = createLocomotion(hero, 1 / 64, actions);
  for (const [sample, name, time, riding, staged] of [
    [29, 'zipline_await', 20, 0, 1], [39, 'zipline_reel', 10, 0, 1], [44, 'zipline_start', 5, 1, 0],
    [83, 'zipline_start', 44, 1, 0], [104, 'zipline', 21, 1, 0], [160, 'zipline_boosted', 21, 1, 0],
    [220, 'zipline', 21, 1, 0], [247, 'jump_zipline', 8, 0, 0], [264, 'jump_zipline', 25, 0, 0], [285, 'air', 0, 0, 0], [319, 'zipline_await', 20, 0, 1], [330, 'air', 85, 0, 0], [29, 'zipline_await', 20, 0, 1],
  ] as const) {
    const now = at(sample);
    assert.deepEqual([now.name, now.riding, now.staged], [name, riding, staged], `zipline at ${sample}`);
    if (name !== 'air') near(now.time, time, `${name} at ${sample}`);
  }
  assert.equal(at(41.6).riding, 0.5, 'the hand takes the cable within a twentieth of a second');
  assert.equal(at(274).name, 'air jump_zipline', 'the fall takes over from the top of the jump');
  moves.fill(0, 240, 400);
  move = createLocomotion(hero, 1 / 64, actions);
  assert.equal(at(247).name, 'air', 'a hero dropped at the end of the line does not jump');
  hero.pos = undefined!;

  moves.fill(ON_GROUND).fill(0, 20, 60);
  hero.ziplineApproaches = undefined;
  hero.stances = [{ kind: 'small', start: 20, end: 61 }, { kind: 'large', start: 61, end: 221 },
    { kind: 'medium', start: 300, end: 460 }];
  move = createLocomotion(hero, 1 / 64, actions);
  for (const [sample, name, time] of [
    [30, 'knockdown_air_start', 11], [54, 'knockdown_air', 10], [70, 'knockdown_large_start', 10], [100, 'knockdown_large', 12],
    [156, 'knockdown_large', 68 - 64], [165, 'knockdown_large_getup', 9], [310, 'knockdown_medium_start', 11], [340, 'knockdown_medium', 0],
    [459, 'knockdown_medium', 0], [474, 'idle', 474 - 384],
  ] as const) {
    const now = at(sample);
    assert.equal(now.name, name, `knockdown at ${sample}`);
    assert.equal(now.staged, name === 'idle' ? 0 : 1);
    near(now.time, time, `${name} at ${sample}`);
  }
  assert.ok(at(466).staged > 0.4 && at(466).staged < 0.6, 'a fifth of a second to stand up');
  hero.stances = [{ kind: 'large', start: 100, end: 170, due: 240 }];
  move = createLocomotion(hero, 1 / 64, actions);
  assert.equal(at(168).name, 'knockdown_large', 'a stun cut short never got as far as getting up');
  hero.stances = [{ kind: 'small', start: 20, end: 160 }];
  move = createLocomotion(hero, 1 / 64, actions);
  near(at(64).time, 0.3 * 64 + 5, 'landing joins the clip on the ground a third of the way in');

  moves.fill(0);
  hero.stances = [{ kind: 'frozen', start: 100, end: 158 }];
  move = createLocomotion(hero, 1 / 64, actions);
  for (const [sample, time] of [[99, 99], [120, 100], [158, 100], [170, 112]]) near(at(sample).time, time, 'frozen clip');

  hero.stances = undefined;
  hero.wallJumps = [50, 150, 250, 350];
  for (const [sample, forward, left] of [[50, 300, 100], [150, -100, 300], [250, 100, -300], [350, -300, 100]]) motion.set([90, forward, left], sample * 4);
  moves.fill(DASH, 450, 480).fill(DASH, 550, 580);
  for (let i = 440; i < 600; i++) motion.set([90, 600, i < 450 || i > 500 ? 0 : 400], i * 4);
  move = createLocomotion(hero, 1 / 64, actions);
  assert.deepEqual([54, 154, 254, 354, 454].map((sample) => at(sample).name),
    ['dash_air_forward', 'dash_air_left', 'dash_air_right', 'dash_air_back', 'dash_air_left'], 'a dash goes by its push, not by the speed already there');

  moves.fill(ON_GROUND).fill(ON_GROUND | DASH, 50, 70).fill(ON_GROUND | SLIDE, 70, 120).fill(ON_GROUND | DASH, 200, 220).fill(ON_GROUND | DASH, 222, 260);
  hero.wallJumps = undefined;
  move = createLocomotion(hero, 1 / 64, actions);
  const waiting = [71, 73, 75].map((sample) => {
    at(sample);
    return [actions.get('dash')!.time, actions.get('slide_start')!.time];
  });
  assert.ok(waiting.every((times) => times[0] === waiting[0][0] && times[1] === waiting[0][1]), 'neither clip turns while one takes over from the other');
  near(at(80).time, 11, 'the slide is on time once it has taken over');
  assert.equal(at(223).name, 'dash dash', 'a second dash blends with the first');
  assert.equal(at(134).name, 'slide_end');
  moves.fill(ON_GROUND, 50, 70);
  move = createLocomotion(hero, 1 / 64, actions);
  assert.equal(at(134).name, 'idle', 'only a slide out of a dash ends in getting up');
}

/** How one clip takes over from another: over the time the game gives it, however soon the next one follows. */
function checkBlends() {
  const mixer = new THREE.AnimationMixer(new THREE.Group());
  const clips: Record<string, number> = {
    idle: 2, air: 2, jump: 1, jump_dash: 1, dash: 1, dash_air_left: 1, slide: 2, slide_start: 0.5, slide_end: 1, land: 1,
    zipline_await: 2, zipline_reel: 2, knockdown_small: 1, knockdown_medium_start: 1,
  };
  const actions = new Map(Object.entries(clips).map(([name, seconds]) =>
    [name, mixer.clipAction(new THREE.AnimationClip(name, seconds, []))]));
  const size = 300;
  const moves = new Uint16Array(size);
  const pos = new Float32Array(size * 3);
  const motion = new Float32Array(size * 4);
  const hero = { moves, pos, motion, health: new Uint16Array(size).fill(100) } as HeroTrack;
  let move: ReturnType<typeof createLocomotion>;
  const at = (sample: number) => {
    for (const action of actions.values()) action.weight = 0;
    return move({ sample, seconds: sample / 64, sinceDeath: Infinity } as HeroPose);
  };
  /** No clip may lose more than its share of a tick, or start over while it shows. */
  const smooth = (from: number, to: number, seconds: number, what: string) => {
    let last = new Map<THREE.AnimationAction, number[]>();
    for (let sample = from; sample <= to; sample++) {
      at(sample);
      for (const [action, [weight, time]] of last) {
        const lost = `${what}: ${action.getClip().name} at ${sample}`;
        assert.ok(weight - action.weight < 1 / 64 / seconds + 1e-6, `${lost} went from ${weight} to ${action.weight}`);
        if (action.weight) assert.ok(action.time >= time, `${lost} went back from ${time} to ${action.time}`);
      }
      last = new Map([...actions.values()].filter((action) => action.weight).map((action) => [action, [action.weight, action.time]]));
    }
  };

  for (const [flags, clip, falling] of [[ON_GROUND, 'jump', 71], [ON_GROUND | DASH, 'jump_dash', 41]] as const) {
    moves.fill(flags, 0, 20).fill(0, 20, 200).fill(ON_GROUND, 200);
    for (let i = 20; i < 200; i++) pos[i * 3 + 2] = Math.max(0, 200 - (i - 40) ** 2 / 2);
    move = createLocomotion(hero, 1 / 64, actions);
    at(falling - 5);
    assert.equal(actions.get(clip)!.weight, 1, `${clip} plays on until the game lets it go`);
    at(falling + 5);
    assert.ok(actions.get(clip)!.weight > 0.5 && actions.get('air')!.weight > 0.2, `${clip} gives way to the fall`);
    // The landing comes while the jump still blends into the fall.
    moves.fill(ON_GROUND, falling + 10, 200);
    move = createLocomotion(hero, 1 / 64, actions);
    smooth(30, falling + 40, 0.05, 'landing out of a jump');
  }

  moves.fill(ON_GROUND).fill(ON_GROUND | SLIDE, 40, 80).fill(ON_GROUND | DASH, 82, 100);
  move = createLocomotion(hero, 1 / 64, actions);
  smooth(50, 130, 0.03, 'a dash right after a slide');

  moves.fill(0);
  hero.wallJumps = [50, 60, 70];
  for (const i of hero.wallJumps) motion.set([90, -100, 300], i * 4);
  move = createLocomotion(hero, 1 / 64, actions);
  smooth(52, 100, 0.05, 'three kicks to one side');

  hero.wallJumps = undefined;
  moves.fill(0).fill(ON_GROUND, 60);
  hero.stances = [{ kind: 'medium', start: 80, end: 200 }];
  move = createLocomotion(hero, 1 / 64, actions);
  at(79);
  assert.ok(actions.get('land')!.weight > 0.9);
  smooth(66, 120, 0.05, 'a stun during a landing');

  hero.stances = undefined;
  hero.ziplineApproaches = [{ start: 82, latch: 140, end: 160 }];
  moves.fill(ON_GROUND).fill(ON_GROUND | SLIDE, 60, 82).fill(0, 82);
  for (const [exit, hanging] of [[undefined, 'zipline_await'], [0, 'zipline_reel']] as const) {
    actions.get('slide_start')!.getClip().userData = { exit };
    move = createLocomotion(hero, 1 / 64, actions);
    at(100);
    assert.equal(actions.get(hanging)!.weight, 1, 'an open marker on the slide lets the cable reel the hero in at once');
  }

  const stances = bodyStances();
  const stun = { parent: 1, serialNumber: 1, modifierSubclass: abilityId('modifier_citadel_knockdown'), duration: 2 };
  stances.record(100, 0, { ...stun, entryType: 1 } as Parameters<typeof stances.record>[2], 0);
  stances.record(150, 0, { ...stun, entryType: 2 } as Parameters<typeof stances.record>[2], 0);
  const health = Array.from({ length: size }, (_, i) => i < 153 ? 100 : 0);
  assert.deepEqual(stances.finish(size, 64, [health]), [[{ kind: 'large', start: 100, end: 153, due: 228 }]], 'a stun that death cut short lasts until then');
}
