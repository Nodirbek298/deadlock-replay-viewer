import assert from 'node:assert/strict';

import { sampleHero } from '../src/replay/sample.ts';
import { DASH, ON_GROUND, SLIDE, ZIPLINE } from '../src/replay/types.ts';
import { heroTimeline } from '../src/replay/timeline.ts';
import { aimAt, applyCameraLag, approach, cameraAt, recordCamera, verticalFov } from '../src/replay/zoom.ts';
import type { CameraTrack, HeroTrack, Replay } from '../src/replay/types.ts';

export function checkCamera() {
  const health = Uint16Array.of(0, 100, 0, 0, 0, 0, 0, 0, 0, 0, 120, 0);
  const n = health.length;
  const hero: HeroTrack = {
    player: '', heroId: 1, hero: '', team: 0, health, moves: new Uint16Array(n),
    pos: Float32Array.from({ length: n * 3 }, (_, i) => i * 100),
    ang: Float32Array.from({ length: n * 2 }, (_, i) => i * 5),
    motion: Float32Array.from({ length: n * 4 }, (_, i) => i * 3),
    maxHealth: Uint16Array.from(health, (_, i) => 120 + i),
    souls: Uint32Array.from(health, (_, i) => i * 50),
  };
  const replay: Replay = {
    tickRate: 8, ticksPerSample: 4, sampleCount: n, clock: new Float32Array(n), heroes: [hero],
    kills: [], hits: [], casts: [], objectives: [], ziplines: [], shots: [], unitStride: 2, units: [], projectiles: [],
  };
  const { state, pose, update } = heroTimeline(replay, 0);
  for (const tick of [39.5, 8, 31.9, 32, 40, 44, 0, 39.5, 40]) {
    update(tick);
    const sample = Math.floor(tick / 4);
    const anchor = tick >= 40 ? 10 : tick >= 4 ? 1 : 0;
    assert.deepEqual([state.x, state.y, state.z, state.pitch, state.yaw, state.bodyYaw],
      [300 * anchor, 300 * anchor + 100, 300 * anchor + 200, 10 * anchor, 10 * anchor + 5, 12 * anchor]);
    assert.deepEqual([state.health, state.maxHealth, state.souls], [health[sample], 120 + sample, 50 * sample]);
    assert.equal(pose.sinceDeath, tick === 44 ? 0 : tick >= 8 && tick < 40 ? (tick - 8) / 8 : Infinity);
  }

  const moving = {
    ...hero, health: new Uint16Array(n).fill(100), moves: new Uint16Array(n).fill(ON_GROUND),
    pos: Float32Array.from({ length: n * 3 }, (_, i) => i * 2),
    ang: new Float32Array(n * 2), motion: Float32Array.from({ length: n * 4 }, (_, i) => i % 4 ? 0 : i < 20 ? 130 : -130),
  };
  const turnReplay = { ...replay, heroes: [moving], ticksPerSample: 2, tickRate: 64 };
  const raw = {} as typeof state;
  for (const action of [DASH, SLIDE]) {
    moving.moves[5] = ON_GROUND | action;
    const turn = heroTimeline(turnReplay, 0);
    for (const [tick, expected] of [[10, -167.5], [4, 130], [6, 142.5], [14, -130], [9, 180], [8, 167.5], [10, -167.5]]) {
      turn.update(tick);
      sampleHero(turnReplay, moving, tick, raw);
      const { bodyYaw, ...rest } = turn.state;
      assert.deepEqual({ ...rest, bodyYaw: raw.bodyYaw }, raw, 'rendered turns preserve position, aim and camera');
      assert.equal(turn.pose.turn, ((raw.yaw - bodyYaw + 540) % 360) - 180);
      assert.equal(bodyYaw, expected, 'smooth across the signed angle boundary on every seek');
    }
  }
  for (const flag of [0, ZIPLINE]) {
    moving.moves[4] = flag;
    const turn = heroTimeline(turnReplay, 0);
    turn.update(10);
    assert.equal(turn.state.bodyYaw, -130, 'leave airborne and zipline transitions alone');
  }

  moving.moves[4] = ON_GROUND;
  for (const [array, index, value] of [[moving.pos, 15, 500], [moving.health, 4, 0], [moving.ang, 11, 90]] as const) {
    const saved = array[index];
    array[index] = value;
    const turn = heroTimeline(turnReplay, 0);
    turn.update(10);
    assert.equal(turn.state.bodyYaw, -130, 'do not blend teleports, respawns or active aim turns');
    array[index] = saved;
  }

  const camera: CameraTrack = {};
  const tracked = { ...hero, camera };
  const at = (tick: number, back = 100) => cameraAt(tracked, tick, 64, back, 40);
  const send = (tick: number, op: object) => recordCamera(camera, {
    action: 0, priority: 1, contextSymbolId: 1, param: 2, ...op,
  } as Parameters<typeof recordCamera>[1], tick, 64);
  const lag = { param: 4, operation: 6, lag: { lagTime: 0.2, maxSpeed: 150, springStrength: 10 } };
  const rolling = { ...moving, camera, pos: Float32Array.from({ length: n * 3 }, (_, i) => i % 3 ? 0 : -i / 3 * 18) };
  function offsetAt(tick: number, back = 140, framing = 1) {
    const offset = { x: 0, y: -back, z: 0 };
    applyCameraLag(turnReplay, rolling, tick, offset, framing);
    return offset.x;
  }
  send(0, { ...lag, lag: { ...lag.lag, maxSpeed: 0 } });
  send(0, { ...lag, lag: { ...lag.lag, lagTime: 0 } });
  send(0, { ...lag, param: 3 });
  assert.equal(offsetAt(2), 0);
  send(3, lag);
  send(5, { action: 2, contextSymbolId: 2 });
  assert.equal(offsetAt(3), 0);
  assert.equal(offsetAt(5), 18 - 150 * 2 / 64, 'follow only up to the recorded speed');
  assert.equal(offsetAt(9), 30, 'bound a fast roll without clearing an unrelated context');
  assert.equal(offsetAt(9, 0), 0, 'no displacement at the eyes');
  assert.equal(offsetAt(9, 40), 10);
  assert.equal(offsetAt(9, 140, 0.5), 15, 'limit side travel in portrait view');
  assert.equal(offsetAt(64), 0);
  assert.equal(offsetAt(9), 30, 'rewinding restores the same lag');
  send(9, { action: 2 });
  assert.equal(offsetAt(13), 30 * Math.exp(-10 * 4 / 64), 'spring back on release');
  rolling.health[4] = 0;
  assert.equal(offsetAt(13), 0, 'no lag after a respawn');
  rolling.health[4] = 100;
  rolling.pos[12] -= 500;
  assert.equal(offsetAt(13), 0, 'no lag across a teleport');
  rolling.pos[12] += 500;
  send(15, lag);
  send(15, { action: 1 });
  assert.equal(offsetAt(20), 0, 'clear all cancels lag');
  const base = at(-1);
  assert.deepEqual(base, { back: 100, right: 40, up: 0, fov: 90 });
  const focalPixels = 540 / Math.tan(verticalFov() * Math.PI / 360);
  assert.ok(Math.abs(focalPixels - 582) < 1, '1080p spectator projection');
  send(0, { relativeValues: true, lerp: { endFloat: 100, duration: 0.5 } });
  send(0, { maintain: { duration: 1 } });
  send(0, { spring: { springStrength: 10 } });
  send(0, { param: 5, relativeValues: true, spring: { targetFloat: 100, springStrength: 20 } });
  send(0, { param: 6, approach: { approachFloat: -50, speed: 300 } });
  assert.equal(at(16).back, base.back + 50);
  assert.equal(at(40).back, base.back + 100);
  assert.ok(at(40).up > base.up + 99);
  assert.equal(at(40).right, 90, 'a side operation points left and adds to the hero\'s own');
  assert.ok(at(120).back < base.back + 3);
  assert.equal(at(32).back, base.back + 100, 'rewind a queued camera move');
  send(128, { action: 2 });
  assert.deepEqual(at(144), base);
  send(144, { delay: 0.5, lerp: { endFloat: 500, duration: 0.125 } });
  send(152, { action: 2 });
  assert.equal(at(200).back, base.back, 'a canceled windup cannot move the camera');
  send(208, { param: 3, relativeValues: true, approach: { approachFloat: 5, speed: 50 } });
  send(216, { param: 3, priority: 2, contextSymbolId: 3, relativeValues: true, spring: { targetFloat: -40, springStrength: 40 } });
  assert.equal(at(216).fov, base.fov + 5);
  assert.ok(Math.abs(at(250).fov - (base.fov - 40)) < 0.001);
  send(252, { action: 2, contextSymbolId: 4 });
  assert.ok(at(260).fov < base.fov - 39);
  send(268, { action: 2, contextSymbolId: 3 });
  assert.equal(at(280).fov, base.fov + 5, 'lower priority survives a zoom');
  send(282, { action: 1 });
  assert.deepEqual(at(300), base);
  send(310, { spring: { targetFloat: 500, springStrength: 12 } });
  send(320, { maintain: { duration: 1 } });
  assert.equal(at(321).back, at(320).back);
  assert.equal(at(400).back, base.back, 'finite maintain expires without a clear command');
  send(410, { lerp: { endFloat: 300, duration: 0.5 } });
  assert.deepEqual([at(410).back, at(426, 100).back, at(426, 140).back], [100, 200, 220]);
  assert.deepEqual([at(442, 100).back, at(442, 140).back], [300, 300], 'an absolute distance is the same for every hero');
  send(450, { lerp: { duration: 0.5 } });
  assert.deepEqual([at(482, 100).back, at(482, 140).back], [100, 140], 'and returns to their own');

  assert.deepEqual([0, 0.5, 1, 2].map((seconds) => approach(0, 1, 1, seconds)), [0, 0.75, 1, 1]);
  assert.equal(approach(1, 0, 1, 0.5), 0.25);
  const sights = { ...hero, aiming: [{ tick: 10, active: true }, { tick: 40, active: false }] };
  assert.deepEqual([0, 10, 30, 40, 60].map((tick) => aimAt(sights, tick, 64)), [0, 0, 1, 1, 0]);
  assert.ok(aimAt(sights, 14, 64) > 0.6 && aimAt(sights, 44, 64) < 0.4, 'the sights start to move at once');
}
