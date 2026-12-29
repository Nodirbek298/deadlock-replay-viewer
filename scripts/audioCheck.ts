import assert from 'node:assert/strict';
import type { Entity } from '@deademx/deadlock';
import { movementSound, recordShieldContact, trooperMeleeSound } from '../src/replay/soundEvents.ts';
import { abilityId } from '../src/replay/ability.ts';
import { Playback } from '../src/replay/playback.ts';
import { replayFixture } from './replayFixture.ts';
import type { ShieldContact, TrooperMeleeSound } from '../src/replay/types.ts';
import { createReplayAudio, replaySounds } from '../src/viewer/audio.ts';

async function checkPlayback() {
  const shot = (tick: number) => ({ tick, hero: 0, x: 0, y: 0, z: 0, pitch: 0, yaw: 0, team: 0 });
  const player = new Playback(replayFixture({ sampleCount: 20, shots: [shot(1), shot(2), shot(5)] }));
  const listener = { x: 0, y: 0, z: 0, rightX: 1, rightY: 0 };
  const { AudioContext, document } = globalThis;
  const heard: number[] = [];
  const stopped: number[] = [];
  let now = 0;
  const connect = (node: unknown) => node;
  class Context {
    state = 'running';
    sampleRate = 8000;
    get currentTime() { return now / 1000; }
    createBuffer(_: number, length: number) { return { duration: length / this.sampleRate, getChannelData: () => new Float32Array(length) }; }
    createGain() { return { gain: { setTargetAtTime() {} }, connect }; }
    createDynamicsCompressor() { return { threshold: {}, ratio: {}, connect }; }
    createStereoPanner() { return { pan: {}, connect }; }
    createBufferSource() {
      return {
        buffer: { duration: 0 }, playbackRate: {}, connect,
        start() { heard.push(player.tick); },
        stop() { stopped.push(this.buffer.duration); },
      };
    }
  }
  try {
    Object.assign(globalThis, { AudioContext: Context, document: { hidden: false } });
    const audio = createReplayAudio();
    await audio.setVolume(0.25);
    const frame = (step: number) => {
      const from = player.tick;
      now += step * 1000 / player.replay.tickRate;
      player.advance(now, 1);
      audio.update(player, 0, from, listener);
    };
    player.seek(1);
    player.markIn();
    player.seek(6);
    player.markOut();
    frame(0);
    assert.equal(heard.length, 0, 'marking the loop while paused is silent');
    player.toggle();
    for (const step of [0, 0, 1, 3, 1]) frame(step);
    assert.deepEqual(heard, [1, 5, 1], 'play the first shot once on entry and again after a nearby shot across the loop boundary');
    assert.equal(replaySounds(player.replay, 0, 4, 1, listener, player).get('shot')?.rate,
      replaySounds(player.replay, 0, 0, 1, listener).get('shot')?.rate, 'equal cues in a single wrap favor the new pass');

    audio.reset();
    player.clearLoop();
    player.seek(0);
    stopped.length = heard.length = 0;
    const strike = (tick: number) => ({ ...shot(tick), attacker: 0, victim: 1, damage: 40, melee: true, handle: 1 });
    player.replay.shots = [1, 2, 3].map(shot);
    player.replay.hits = [1, 2, 3].flatMap(tick => [strike(tick), { ...strike(tick), attacker: 1, victim: 0 }]);
    player.replay.unitHits = [1, 2].map(strike);
    player.replay.casts = [{ tick: 1, hero: 0, ability: 'grenade' }];
    player.replay.soulAwards = [1, 3].map(tick => ({ ...shot(tick), handle: tick, amount: 45, pickup: 'orb' }));
    for (const tick of [1, 2, 3]) {
      now += 50;
      player.tick = tick;
      audio.update(player, 0, tick - 1, listener);
    }
    assert.equal(heard.length, 14, 'a full mix still plays the last hit and soul pickup');
    assert.deepEqual(stopped, [0.12, 0.12], 'replace only the two fading impacts to stay within twelve voices');
  } finally {
    Object.assign(globalThis, { AudioContext, document });
  }
}

export async function checkAudio() {
  await checkPlayback();
  const listener = { x: 0, y: 0, z: 100, rightX: 0, rightY: -1 };
  const muzzle = { x: 0, y: 0, z: 100, pitch: 0, yaw: 0, team: 0 };
  const barrage = { ...muzzle, hero: 0, effect: true as const, weapon: abilityId('synth_barrage') };
  const salvo = replayFixture({
    sampleCount: 105,
    casts: [{ tick: 8, hero: 0, ability: 'synth_barrage' }],
    shots: [8, 8, 40, 72, 104].map(tick => ({ ...barrage, tick })),
  });
  const first = replaySounds(salvo, 0, 7, 8, listener);
  assert.deepEqual([...first.keys()], ['cast'], 'one cue for a cast and simultaneous projectiles');
  for (const tick of [40, 72, 104, 40]) {
    const launch = replaySounds(salvo, 0, tick - 1, tick, listener);
    assert.deepEqual([...launch.keys()], ['cast'], 'each later projectile has a launch cue, including after rewind');
    assert.equal(launch.get('cast')!.rate, first.get('cast')!.rate);
  }
  assert.equal(replaySounds(salvo, 0, 40, 71, listener).size, 0);
  assert.deepEqual([...replaySounds(salvo, 0, 7, 104, listener)], [...first], 'the initial cast wins during fast playback');
  const nearby = replaySounds(salvo, -1, 39, 40, { ...listener, y: 100 }).get('cast');
  assert.ok(nearby?.spatial && nearby.pan > 0 && nearby.gain < first.get('cast')!.gain);
  assert.equal(replaySounds(salvo, -1, 39, 40, { ...listener, x: 6000 }).size, 0);

  const swings: TrooperMeleeSound[] = [];
  function swing(tick: number, handle: number, y: number, active = true, name = 'CNPC_Trooper', hash = 2559318663) {
    const source = { active, handle, class: { name } } as Entity;
    trooperMeleeSound(tick, hash, source, swings, (_, axis) => [0, y, 100][axis]);
  }
  swing(10, 21, -200);
  swing(25, 21, -200);
  swing(25, 22, 460);
  swing(25, 21, -200);
  swing(26, 21, 1500);
  swing(27, 21, NaN);
  swing(27, 21, 50, false);
  swing(27, 21, 50, true, 'CCitadelPlayerPawn');
  swing(27, 21, 50, true, 'CNPC_Trooper', 3749713206);
  assert.deepEqual(swings.map(s => [s.tick, s.handle]), [[10, 21], [25, 21], [25, 22], [26, 21]]);
  const atPosition = (y: number) => ({
    player: '', hero: '', heroId: 1, team: 0, moves: new Uint16Array(1),
    pos: new Float32Array([0, y, 100]), motion: new Float32Array(4), ang: new Float32Array(2),
    health: new Uint16Array([100]), maxHealth: new Uint16Array([100]), souls: new Uint32Array(1),
  });
  const replay = replayFixture({
    ticksPerSample: 2,
    trooperMeleeSounds: swings,
    heroes: [atPosition(250), atPosition(-300), atPosition(1800)],
    movementSounds: [
      movementSound(15, 0, 2755294615)!,
      movementSound(15, 1, 2755294615)!,
      movementSound(16, 1, 2825882521)!,
      movementSound(17, 0, 3470516830)!,
      movementSound(18, 2, 3470516830)!,
    ],
    shots: [
      { ...muzzle, tick: 1, hero: 0 },
      { ...muzzle, tick: 1, hero: 0 },
      { ...muzzle, tick: 2, hero: 1, y: -350 },
      { ...muzzle, tick: 2, hero: 2, y: 1200 },
      { ...muzzle, tick: 3, hero: -1, y: 350 },
      { ...muzzle, tick: 4, hero: 1, x: 6000 },
    ],
    hits: [{ tick: 5, attacker: 0, victim: 1, damage: 100 }],
    orbHits: [{ tick: 19, attacker: 0, handle: 35, impact: { ...muzzle, weapon: 8 } }],
    unitHits: [
      { ...muzzle, tick: 6, attacker: 0, damage: 0, handle: 50 },
      { ...muzzle, tick: 7, attacker: 0, damage: 15, handle: 50 },
      { ...muzzle, tick: 7, attacker: 0, damage: 60, handle: 51 },
      { ...muzzle, tick: 12, attacker: 0, damage: 60, handle: 51, crit: true },
    ],
    casts: [{ tick: 8, hero: 0, ability: 'grenade' }],
    soulAwards: [
      { ...muzzle, tick: 9, hero: 0, handle: 20, amount: 38, pickup: 'orb' },
      { ...muzzle, tick: 11, hero: 0, handle: 25, amount: 38, denied: true, pickup: 'orb' },
      { ...muzzle, tick: 13, hero: 0, handle: 26, amount: 38, pickup: 'ground' },
      { ...muzzle, tick: 14, hero: 0, handle: 27, amount: 38 },
      { ...muzzle, tick: 22, hero: 1, handle: 35, amount: 42, pickup: 'orb' },
      { ...muzzle, tick: 23, hero: 0, handle: 38, amount: 60, pickup: 'ground' },
      { ...muzzle, tick: 23, hero: 0, handle: 39, amount: 37, pickup: 'orb', denied: true },
    ],
    incoming: [
      { tick: 5, attacker: 0, victim: 1, damage: 100, kind: 'Gun damage', sourceYaw: -90 },
      { tick: 10, attacker: -1, victim: 0, damage: 5, kind: 'Trooper' },
      { tick: 32, attacker: 0, victim: 1, damage: 100, kind: 'Gun damage', crit: true, sourceYaw: -90 },
      { tick: 33, attacker: 0, victim: 1, damage: 30, kind: 'Melee' },
    ],
  });
  const at = (tick: number, hero = 0) => replaySounds(replay, hero, tick - 1, tick, listener);

  assert.deepEqual([...at(1).keys()], ['shot'], 'pellets share one muzzle report and a miss never confirms a hit');
  assert.equal(replaySounds(replay, 0, 1, 1.999, listener).size, 0, 'exclude the previous tick and future shots');
  const loop = { loopStart: 5, loopEnd: 9, wraps: 1 };
  const wrapped = (from: number, tick: number, wraps = 1) =>
    [...replaySounds(replay, 0, from, tick, listener, { ...loop, wraps }).keys()].sort();
  assert.deepEqual(wrapped(7, 5), ['cast', 'hit'], 'play the tail and the first tick without the out point or the skipped middle');
  assert.deepEqual(wrapped(6, 6), ['cast', 'hit', 'unit'], 'a full loop can return to the same tick');
  assert.deepEqual(wrapped(8, 5, 2), wrapped(6, 6), 'multiple wraps include the whole loop once');
  assert.ok(at(2).get('nearby')!.pan > 0, 'prefer the closer shooter on the right');
  assert.ok(at(3, -1).get('nearby')!.pan < 0, 'a trooper in free camera is never a personal shot');
  assert.equal(at(4).size, 0, 'ignore distant shots');
  assert.deepEqual([...at(5).keys()], ['hit']);
  assert.deepEqual([...at(5, 1).keys()], ['hurt'], 'incoming packets and hero hits do not double up');
  assert.equal(at(6).size, 0, 'no hit on zero damage');
  assert.deepEqual([...at(7).keys()], ['unit']);
  assert.deepEqual([...at(8).keys()], ['cast']);
  assert.deepEqual([...at(9).keys()], ['soul']);
  assert.deepEqual([...at(10).keys()], ['hurt'], 'a nearby swing must not double a personal damage cue');
  assert.ok(at(10, -1).get('unit')!.spatial, 'the same swing remains audible in free camera');
  assert.ok(at(25).get('unit')!.pan > 0, 'the closer of two swinging troopers is on the right');
  assert.equal(at(26).size, 0, 'ignore distant swings');
  assert.ok(at(11).get('soul')!.rate < at(9).get('soul')!.rate, 'denies have a lower chime');
  assert.ok(at(12).get('unit')!.rate > at(7).get('unit')!.rate, 'critical hits have a brighter accent');
  assert.ok(at(13).get('soul')!.rate < at(9).get('soul')!.rate, 'ground and orb pickups have distinct pitches');
  assert.ok(at(14).get('soul')!.gain < at(9).get('soul')!.gain, 'indirect rewards are quieter');
  assert.ok([...replaySounds(replay, 1, 5, 10, listener).values()].every(cue => cue.spatial),
    'only nearby sounds remain when following another player');
  assert.deepEqual([...replaySounds(replay, -1, 4, 10, listener).keys()], ['unit']);
  assert.equal(movementSound(15, -1, 2755294615), undefined, 'discard non-pawn emitters');
  assert.equal(movementSound(15, 0, 1709017968), undefined, 'a damage sound must not duplicate a hit');
  assert.deepEqual([...at(15).keys()], ['roll']);
  assert.equal(at(15).get('roll')!.spatial, false, 'prefer the followed player over another simultaneous roll');
  assert.ok(at(16).get('airDash')!.pan > 0, 'nearby air dash on the right');
  assert.ok(at(16).get('airDash')!.gain < at(16, 1).get('airDash')!.gain);
  assert.ok(at(17, -1).get('parry')!.pan < 0, 'parry on the left in free camera');
  assert.equal(at(18).size, 0, 'a distant parry is inaudible');
  assert.equal(at(18, 2).get('parry')!.pan, 0, 'the followed player hears their own parry');
  assert.deepEqual([...at(19).keys()], ['unit'], 'an orb strike confirms contact without predicting a payout');
  assert.equal(at(19, 1).size, 0);
  assert.equal(at(22).size, 0);
  assert.deepEqual([...at(22, 1).keys()], ['soul'], 'only the recorded recipient hears the award');
  assert.equal(at(23).get('soul')!.rate, at(11).get('soul')!.rate, 'a simultaneous pickup cannot hide a deny');
  assert.ok(at(11).get('soul')!.priority > at(9).get('soul')!.priority);
  replay.hits.push({ tick: 24, attacker: 0, victim: 1, damage: 110, beam: 'laser' },
    { tick: 24, attacker: 0, victim: 1, damage: 70, melee: true });
  assert.equal(at(24).get('hit')!.rate, 0.72, 'a larger simultaneous ability packet cannot mask melee feedback');
  for (const kind of ['Guardian', 'Neutral', 'Sentry'] as const) {
    const hit = { ...muzzle, tick: 25, attacker: 0, damage: 42, handle: 55, target: { kind, team: 1, height: 80, states: [] } };
    const cues = replaySounds({ ...replay, unitHits: [hit] }, 0, 24, 25, listener);
    assert.equal(cues.get('unit')?.spatial, false, kind + ' hit takes precedence over a nearby swing');
  }
  const hurt = at(5, 1).get('hurt')!;
  assert.ok(hurt.pan > 0 && !hurt.spatial, 'a directional personal hit keeps its own voice budget');
  const critical = at(32, 1).get('hurt')!;
  assert.equal(critical.rate, hurt.rate * 1.35);
  assert.equal(critical.pan, hurt.pan);
  assert.equal(replaySounds(replay, 1, 31, 33, listener).get('hurt')?.rate, 0.72, 'a melee hit takes priority over a critical hit in the same frame');
  const turned = replaySounds(replay, 1, 4, 5, { ...listener, rightY: 1 });
  assert.equal(turned.get('hurt')?.pan, -hurt.pan, 'turning the camera reverses the bearing');
  assert.equal(at(10).get('hurt')?.pan, 0, 'an unknown source stays centered');
  const contacts: ShieldContact[] = [];
  const block = { tick: 30, victim: 1, attacker: 0, damage: 0, amount: 12 };
  const shield = { ...block, shield: 16, shieldMax: 28, sourceYaw: 0 };
  const mixed: ShieldContact[] = [];
  recordShieldContact(31, 1, 1, [shield, { ...shield, sourceYaw: 90 }], mixed);
  assert.equal(mixed[0].sourceYaw, undefined, 'no invented bearing for simultaneous shield hits');
  recordShieldContact(31, 1, 0, [block], contacts);
  recordShieldContact(32, 1, 0, [shield], contacts);
  recordShieldContact(31, 1, 0, [shield, { ...shield, damage: 3 }], contacts);
  assert.equal(contacts.length, 0, 'no cue for unspecified, stale or partially absorbed damage');
  for (const hero of [1, 0, 1, 2, -1]) recordShieldContact(31, 1, hero, [shield], contacts);
  assert.deepEqual(contacts.map(c => c.hero), [1, 0], 'only confirmed participants, once each');
  replay.shieldContacts = contacts;
  const side = replaySounds(replay, 1, 30, 31, { ...listener, rightX: -1, rightY: 0 });
  assert.ok(side.get('hurt')!.pan < 0, 'zero degrees is a valid shield source');
  assert.equal(contacts[1].sourceYaw, undefined, 'outgoing confirmation stays centered');
  assert.equal(at(30).size, 0, 'wait for the sound tick');
  assert.ok(at(31).get('hit')!.gain < at(5).get('hit')!.gain);
  assert.ok(at(31, 1).get('hurt')!.gain < at(5, 1).get('hurt')!.gain);
  assert.equal(at(31, 2).size, 0);
  assert.equal(at(31, -1).size, 0);
  replay.hits.push({ tick: 31, attacker: 0, victim: 1, damage: 100 });
  assert.deepEqual(at(31), at(5), 'direct damage takes precedence over a concurrent shield cue');
}
