import assert from 'node:assert/strict';
import type { Replay } from '../src/replay/types.ts';
import { replaySounds } from '../src/viewer/audio.ts';

export function checkAudio() {
  const listener = { x: 0, y: 0, z: 100, rightX: 0, rightY: -1 };
  const muzzle = { x: 0, y: 0, z: 100, pitch: 0, yaw: 0, team: 0 };
  const replay = {
    shots: [
      { ...muzzle, tick: 1, hero: 0 },
      { ...muzzle, tick: 1, hero: 0 },
      { ...muzzle, tick: 2, hero: 1, y: -350 },
      { ...muzzle, tick: 2, hero: 2, y: 1200 },
      { ...muzzle, tick: 3, hero: -1, y: 350 },
      { ...muzzle, tick: 4, hero: 1, x: 6000 },
    ],
    hits: [{ tick: 5, attacker: 0, victim: 1, damage: 100 }],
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
    ],
    incoming: [
      { tick: 5, attacker: 0, victim: 1, damage: 100, kind: 'Gun damage' },
      { tick: 10, attacker: -1, victim: 0, damage: 5, kind: 'Trooper' },
    ],
  } as Replay;
  const at = (tick: number, hero = 0) => replaySounds(replay, hero, tick - 1, tick, listener);

  assert.deepEqual([...at(1).keys()], ['shot'], 'pellets share one muzzle report and a miss never confirms a hit');
  assert.equal(replaySounds(replay, 0, 1, 1.999, listener).size, 0, 'exclude the previous tick and future shots');
  assert.ok(at(2).get('nearby')!.pan > 0, 'prefer the closer shooter on the right');
  assert.ok(at(3, -1).get('nearby')!.pan < 0, 'a trooper in free camera is never a personal shot');
  assert.equal(at(4).size, 0, 'ignore distant shots');
  assert.deepEqual([...at(5).keys()], ['hit']);
  assert.deepEqual([...at(5, 1).keys()], ['hurt'], 'incoming packets and hero hits do not double up');
  assert.equal(at(6).size, 0, 'no hit on zero damage');
  assert.deepEqual([...at(7).keys()], ['unit']);
  assert.deepEqual([...at(8).keys()], ['cast']);
  assert.deepEqual([...at(9).keys()], ['soul']);
  assert.deepEqual([...at(10).keys()], ['hurt']);
  assert.ok(at(11).get('soul')!.rate < at(9).get('soul')!.rate, 'denies have a lower chime');
  assert.ok(at(12).get('unit')!.rate > at(7).get('unit')!.rate, 'critical hits have a brighter accent');
  assert.ok(at(13).get('soul')!.rate < at(9).get('soul')!.rate, 'ground and orb pickups have distinct pitches');
  assert.ok(at(14).get('soul')!.gain < at(9).get('soul')!.gain, 'indirect rewards are quieter');
  assert.equal(replaySounds(replay, 1, 5, 10, listener).size, 0, 'no personal feedback for another player');
  assert.equal(replaySounds(replay, -1, 4, 10, listener).size, 0);
}
