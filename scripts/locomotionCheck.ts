import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createLocomotion, strideOffsets } from '../src/animation/locomotion.ts';
import type { HeroPose } from '../src/replay/timeline.ts';
import { DUCKED, MANTLE, ON_GROUND, RELOAD, SLIDE, ZIPLINE } from '../src/replay/types.ts';
import type { HeroTrack } from '../src/replay/types.ts';

export function checkLocomotion() {
  const mixer = new THREE.AnimationMixer(new THREE.Group());
  const actions = new Map(['idle', 'air', 'slide', 'zipline'].map((name) =>
    [name, mixer.clipAction(new THREE.AnimationClip(name, 2, []))]));
  const moves = new Uint16Array(48);
  const health = new Uint16Array(48).fill(100);
  const hero = { moves, health, motion: new Float32Array(48 * 4) } as HeroTrack;

  for (const [name, flags] of [['air', 0], ['slide', SLIDE], ['zipline', ZIPLINE]] as const) {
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
      move({ sample, seconds: sample / 32, sinceDeath: Infinity } as HeroPose, 0);
      assert.ok(clip.weight > 0);
      assert.equal(clip.time, (sample - start) / 32, `${name} clock at ${sample}`);
    }
  }
  health.fill(100);
  moves.fill(0);
  moves.fill(ZIPLINE, 12, 15);
  const ride = createLocomotion({ ...hero, ziplineApproaches: [{ start: 6, end: 12 }] }, 1 / 32, actions);
  for (const sample of [6, 9, 12, 13, 14, 16, 21, 12, 6]) {
    for (const action of actions.values()) action.weight = 0;
    const { riding } = ride({ sample, seconds: sample / 32, sinceDeath: Infinity } as HeroPose, 0);
    if (sample >= 12 && sample < 15) assert.ok(riding > 0.999, 'full grip during a three-sample ride');
    else if (sample === 9 || sample === 16) assert.ok(riding > 0 && riding < 1, 'blend into and out of the cable');
    else assert.equal(riding, 0);
    assert.ok(Math.abs(riding + actions.get('air')!.weight - 1) < 1e-6);
  }
  assert.ok(moves.slice(6, 12).every((m) => m === 0), 'reaching for the line does not start the ride early');
  const quick = createLocomotion({ ...hero, ziplineApproaches: [{ start: 11, end: 12 }] }, 1 / 64, actions);
  for (const sample of [10, 11, 11.5, 12, 14, 16, 25, 12, 11.5]) {
    for (const action of actions.values()) action.weight = 0;
    const { riding } = quick({ sample, seconds: sample / 64, sinceDeath: Infinity } as HeroPose, 0);
    if (sample <= 11 || sample === 25) assert.equal(riding, 0);
    else if (sample === 11.5) assert.equal(riding, 0.5);
    else if (sample <= 14) assert.ok(riding > 0.999, 'short approach reaches full grip at attachment');
    else assert.ok(riding < 1 && riding > 0);
    assert.ok(Math.abs(riding + actions.get('air')!.weight - 1) < 1e-6);
  }
  moves.fill(ON_GROUND);
  moves.fill(0, 8, 11);
  hero.motion[11 * 4 + 1] = 300;
  const idle = actions.get('idle')!;
  const fallback = createLocomotion(hero, 1 / 32, new Map([['idle', idle]]));
  for (const sample of [12, 15, 10]) {
    idle.weight = 0;
    fallback({ sample, seconds: sample / 32, sinceDeath: Infinity } as HeroPose, 0);
    assert.equal(idle.time, sample / 32, 'missing run and air clips keep one idle clock');
  }
  health.fill(100);
  moves.fill(ON_GROUND).fill(ON_GROUND | RELOAD, 0, 18).fill(ON_GROUND | RELOAD, 22, 32);
  const reload = createLocomotion(hero, 1 / 64, actions);
  const loading = (sample: number, shot: number) =>
    reload({ sample, seconds: sample / 64, sinceShot: (sample - shot) / 64, sinceDeath: Infinity } as HeroPose, 0).reload;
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
    const { lean } = move({ sample: 12, seconds: 12 / 32, sinceDeath: Infinity } as HeroPose, 0);
    assert.ok(Math.abs(lean - 18 * idle.weight) < 1e-6, 'blend the crouch with the idle pose');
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
  console.log('movement fades, stride reacquisition, resets and rewind ok');
}
