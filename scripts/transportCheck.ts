import assert from 'node:assert/strict';
import { Playback, replayEvents } from '../src/replay/playback.ts';
import type { Fight } from '../src/replay/fights.ts';
import type { Replay } from '../src/replay/types.ts';

export function checkTransport() {
  const replay = {
    sampleCount: 101, ticksPerSample: 2, tickRate: 64,
    kills: [{ tick: 40, killer: 2, victim: 0 }, { tick: 80, killer: 1, victim: 2 }, { tick: 130, killer: -1, victim: 0 }],
    objectives: [{ destroyedTick: 120 }, { destroyedTick: null }, { destroyedTick: 20 }],
  } as Replay;
  const fights = [{ startTick: 40 }] as Fight[];
  const events = (filter: string, hero = -1) => replayEvents(replay, fights, filter, hero);
  const ticks = (filter: string, hero?: number) => events(filter, hero).map((event) => event.tick);
  assert.deepEqual(ticks('kill'), [40, 80, 130]);
  assert.deepEqual(ticks('kill', 0), [40, 130]);
  assert.deepEqual(ticks('kill', 2), [40, 80]);
  assert.deepEqual(ticks('fight'), [40]);
  assert.deepEqual(ticks('objective'), [20, 120]);
  assert.deepEqual(ticks('all', 0), [20, 40, 40, 80, 120, 130]);
  const player = new Playback(replay);
  const all = events('all');
  player.seekEvent(all, -1);
  assert.equal(player.tick, 0);
  player.seek(39.5);
  player.seekEvent(all, 1);
  assert.equal(player.tick, 40);
  player.seekEvent(all, 1);
  assert.equal(player.tick, 80, 'skip simultaneous markers');
  player.seekEvent(all, -1);
  assert.equal(player.tick, 40);
  assert.ok(!player.playing);
  player.toggle();
  player.seekEvent(events('kill', 0), 1);
  assert.equal(player.tick, 130);
  assert.ok(player.playing);
  player.seekEvent(all, 1);
  player.seekEvent([], -1);
  assert.equal(player.tick, 130);
}
