import assert from 'node:assert/strict';
import { Playback, replayEvents } from '../src/replay/playback.ts';
import type { Fight } from '../src/replay/fights.ts';
import type { Replay } from '../src/replay/types.ts';
import { replayFrames } from '../src/viewer/frames.ts';

export function checkTransport() {
  const replay = {
    sampleCount: 101, ticksPerSample: 2, tickRate: 64,
    kills: [{ tick: 40, killer: 2, victim: 0 }, { tick: 80, killer: 1, victim: 2 }, { tick: 130, killer: -1, victim: 0 }],
    links: [{ tick: 52, from: 0, to: 2, end: 64, ability: 'ability_life_drain' }],
    statuses: [{ tick: 98, from: 1, to: 0, end: 129, ability: 'synth_affliction' }],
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
  assert.deepEqual(ticks('effect'), [52, 98]);
  assert.deepEqual(ticks('effect', 0), [52, 98], 'track both caster and target');
  assert.deepEqual(ticks('effect', 1), [98]);
  assert.deepEqual(ticks('effect', 2), [52]);
  assert.deepEqual(ticks('all', 0), [20, 40, 40, 52, 80, 98, 120, 130]);
  const frames: FrameRequestCallback[] = [];
  let playing = false;
  const repaint = replayFrames((now) => {
    if (now === 2) repaint();
    return playing;
  }, render => frames.push(render));
  repaint();
  repaint();
  assert.equal(frames.length, 1, 'combine duplicate redraws');
  frames.shift()!(1);
  assert.equal(frames.length, 0, 'no idle redraws');
  repaint();
  frames.shift()!(2);
  assert.equal(frames.length, 1, 'orbit damping can request another frame during a paused draw');
  playing = true;
  frames.shift()!(3);
  assert.equal(frames.length, 1, 'playback continues');
  playing = false;
  frames.shift()!(4);
  assert.equal(frames.length, 0, 'pause settles after the last frame');

  const marker = new Playback({ ...replay, tickRate: 10 });
  marker.seekMarker(events('effect')[0]);
  assert.equal(marker.tick, 52, 'paused effects show their first tick');
  for (const filter of ['kill', 'fight', 'objective']) {
    const event = events(filter).at(-1)!;
    marker.seekMarker(event);
    assert.equal(marker.tick, event.tick - 30, filter + ' retains its lead-in');
  }
  marker.toggle();
  marker.seekMarker(events('effect')[1]);
  assert.equal(marker.tick, 68, 'playing effects keep their lead-in');
  assert.ok(marker.playing);

  const player = new Playback(replay);
  const all = events('all');
  player.seekEvent(all, -1);
  assert.equal(player.tick, 0);
  player.seek(39.5);
  player.seekEvent(all, 1);
  assert.equal(player.tick, 40);
  player.seekEvent(all, 1);
  assert.equal(player.tick, 52, 'skip simultaneous markers');
  player.seekEvent(all, -1);
  assert.equal(player.tick, 40);
  player.seekEvent(events('effect', 1), 1);
  assert.equal(player.tick, 98);
  player.seekEvent(events('effect', 0), -1);
  assert.equal(player.tick, 52);
  assert.ok(!player.playing);
  player.toggle();
  player.seekEvent(events('kill', 0), 1);
  assert.equal(player.tick, 130);
  assert.ok(player.playing);
  player.seekEvent(all, 1);
  player.seekEvent([], -1);
  assert.equal(player.tick, 130);
}
