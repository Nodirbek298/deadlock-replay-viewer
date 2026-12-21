import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createLocomotion } from '../src/animation/locomotion.ts';
import type { HeroPose } from '../src/replay/timeline.ts';
import { MANTLE, ON_GROUND, SLIDE, ZIPLINE } from '../src/replay/types.ts';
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
  console.log('overlapping movement fades, resets and rewind ok');
}
