import assert from 'node:assert/strict';
import { Playback } from '../src/replay/playback.ts';
import type { Replay } from '../src/replay/types.ts';
import { createRecording } from '../src/viewer/recording.ts';

export async function checkRecording() {
  const player = new Playback({ tickRate: 64, sampleCount: 1000, ticksPerSample: 2 } as Replay);
  player.toggle();
  let starts = 0;
  const media = {
    oncanplay: null as (() => void) | null, onerror: null as (() => void) | null,
    currentTime: 0, readyState: 1, paused: true, ended: false, volume: 1, playbackRate: 1, duration: 4,
    async play() { starts++; this.paused = false; this.ended = false; },
    pause() { this.paused = true; },
    removeAttribute() {}, load() {},
  };
  const doc = { hidden: false };
  const original = { document: globalThis.document, Audio: globalThis.Audio };
  Object.assign(globalThis, { document: doc, Audio: class { constructor() { return media; } } });
  try {
    let ready = 0, failed = 0;
    const file = new File([], 'test.wav');
    const load = () => { ready++; };
    const rejected = createRecording(file, () => { failed++; }, load);
    media.onerror?.();
    rejected.dispose();
    assert.deepEqual([failed, ready], [1, 0], 'a failed attachment never replaces the current track');
    const canceled = createRecording(file, assert.fail, load);
    canceled.dispose();
    media.oncanplay?.();
    assert.equal(ready, 0, 'a superseded recording cannot finish loading');
    const track = createRecording(file, assert.fail, load);
    media.oncanplay?.();
    media.oncanplay?.();
    assert.equal(ready, 1, 'buffering and seeking must not reset recording sync');
    function at(tick: number, rate = 1, gain = 0.25, start = 64) {
      const from = player.tick;
      player.tick = tick;
      track.update(player, from, rate, gain, start);
    }
    at(63);
    assert.ok(media.paused);
    at(64);
    assert.equal(media.currentTime, 0);
    assert.equal(media.volume, 0.25);
    at(128, 2);
    assert.equal(media.currentTime, 1);
    assert.equal(media.playbackRate, 2);
    assert.equal(starts, 1, 'correct drift without restarting playback');
    at(126);
    assert.equal(media.currentTime, 62 / 64, 'loop wrap within tolerance must still seek');
    player.seek(125);
    at(125);
    assert.equal(media.currentTime, 61 / 64, 'manual seek by a single tick');
    player.toggle();
    at(125);
    assert.ok(media.paused);
    player.toggle();
    at(317);
    media.currentTime = media.duration;
    media.ended = media.paused = true;
    at(318);
    assert.ok(media.paused, 'an early media end must not restart the file at zero');
    at(316);
    assert.equal(media.currentTime, 252 / 64, 'an explicit loop can replay the end of the recording');
    assert.ok(!media.paused);
    at(320);
    assert.ok(media.paused, 'recording has ended');
    at(0, 1, 0.5, -32);
    assert.equal(media.currentTime, 0.5);
    at(128, 1, 0);
    assert.ok(media.paused);
    at(129, 0.5, 0.42);
    assert.equal(media.volume, 0.42, 'unmuting a recording restores volume on the media element');
    assert.equal(media.currentTime, 65 / 64);
    assert.ok(!media.paused);
    doc.hidden = true;
    at(129);
    assert.ok(media.paused);
    doc.hidden = false;
    at(130);
    assert.ok(!media.paused);
    media.pause();
    const { play } = media;
    media.play = async () => { throw new DOMException('', 'NotAllowedError'); };
    at(131);
    await null;
    await null;
    assert.ok(media.paused);
    media.play = play;
    at(132);
    assert.ok(!media.paused, 'sound refused before the first click starts after it');
    player.markIn();
    player.seek(136);
    player.markOut();
    player.advance(0, 1);
    at(132);
    media.currentTime = 69 / 64;
    const from = player.tick;
    player.advance(15.625, 4);
    track.update(player, from, 4, 0.42, 64);
    assert.equal(media.currentTime, 68 / 64, 'a complete loop resyncs a recording even inside the drift tolerance');
    track.dispose();
    assert.ok(media.paused);
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) Reflect.deleteProperty(globalThis, key);
      else Reflect.set(globalThis, key, value);
    }
  }
}
