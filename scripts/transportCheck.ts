import assert from 'node:assert/strict';
import { Playback, replayEvents } from '../src/replay/playback.ts';
import type { Fight } from '../src/replay/fights.ts';
import { replayFixture } from './replayFixture.ts';
import { adaptiveResolution, overlayFrames, replayFrames } from '../src/viewer/frames.ts';

export function checkTransport() {
  const objective = { kind: 'Guardian' as const, team: 0, x: 0, y: 0, z: 0, yaw: 0, spawnTick: 0 };
  const replay = replayFixture({
    sampleCount: 101, ticksPerSample: 2,
    kills: [{ tick: 40, killer: 2, victim: 0 }, { tick: 80, killer: 1, victim: 2 }, { tick: 130, killer: -1, victim: 0 }],
    links: [{ tick: 52, from: 0, to: 2, end: 64, ability: 'ability_life_drain' }],
    statuses: [{ tick: 98, from: 1, to: 0, end: 129, ability: 'synth_affliction' }],
    objectives: [120, null, 20].map(destroyedTick => ({ ...objective, destroyedTick })),
  });
  const fights = [{ startTick: 40 }] as Fight[];
  const events = (filter: string, hero = -1) => replayEvents(replay, fights, filter, hero);
  const ticks = (filter: string, hero?: number) => events(filter, hero).map((event) => event.tick);
  assert.deepEqual(ticks('kill'), [40, 80, 130]);
  assert.deepEqual(ticks('kill', 0), [40, 130]);
  assert.deepEqual(ticks('kill', 2), [40, 80]);
  assert.deepEqual(ticks('fight'), [40]);
  assert.deepEqual(ticks('objective'), [20, 120]);
  const patron = { ...objective, kind: 'Patron' as const, destroyedTick: 175,
    phases: [{ tick: 75, phase: 2, aliveState: 1 }, { tick: 95, phase: 2, aliveState: 2 }] };
  const phases = replayEvents({ ...replay, objectives: [patron] }, [], 'objective', -1);
  assert.deepEqual(phases, [{ tick: 75, objective: patron, transition: true }, { tick: 175, objective: patron }]);
  assert.deepEqual(ticks('effect'), [52, 98]);
  assert.deepEqual(ticks('effect', 0), [52, 98], 'track both caster and target');
  assert.deepEqual(ticks('effect', 1), [98]);
  assert.deepEqual(ticks('effect', 2), [52]);
  assert.deepEqual(ticks('all', 0), [20, 40, 40, 52, 80, 98, 120, 130]);
  const purchase = { tick: 78, hero: 1, item: 'upgrade_endurance', quickbuy: true, sell: false, delta: -800 };
  const shop = { ...replay, transactions: [purchase, { ...purchase, hero: 0, tick: 114 }] };
  const orders = replayEvents(shop, [], 'shop', 1);
  assert.deepEqual(orders, [{ tick: 78, transaction: purchase }]);
  assert.equal(replayEvents(shop, [], 'shop', -1).length, 2);
  assert.equal(replayEvents(shop, [], 'all', 1).filter(e => 'transaction' in e).length, 2);
  const review = new Playback(shop);
  review.seekMarker(orders[0]);
  assert.equal(review.tick, 78, 'show the receipt when reviewing a paused order');
  const zones = { ...replay, timeWalls: [{ tick: 8, end: 118.5, hero: 0, x: 0, y: 0, z: 0,
    pitch: 0, yaw: 0, roll: 0, width: 100, height: 100, depth: 10 }],
    projectiles: [{ start: 19, hero: 1, team: 1, radius: 16, ability: 'citadel_ability_lightning_ball', pos: new Float32Array(12) }] };
  const byHero = (hero: number) => replayEvents(zones, [], 'effect', hero)
    .flatMap(event => 'effect' in event && event.effect.to === undefined ? [event.effect] : []);
  assert.deepEqual(byHero(0), [{ tick: 8, end: 118.5, from: 0, ability: 'citadel_ability_chrono_time_wall' }]);
  assert.deepEqual(byHero(1), [{ tick: 38, end: 46, from: 1, ability: 'citadel_ability_lightning_ball' }]);
  assert.deepEqual(byHero(2), []);
  const overlays = overlayFrames();
  assert.equal(overlays(0, true), 'both');
  assert.deepEqual([overlays(0, true), overlays(0, true)], ['map', 'hud'], 'ordinary playback alternates the overlays');
  assert.equal(overlays(1, true), 'both', 'the hero panel and minimap switch with the camera');
  assert.equal(overlays(1, false), 'both', 'a seek or loop refreshes both overlays');
  assert.equal(overlays(undefined, true), undefined);
  assert.equal(overlays(1, true), 'both', 'restoring the HUD after clean playback');
  assert.equal(overlays(-1, true), 'both', 'leaving a hero for the overview');

  const resolution = adaptiveResolution();
  let time = 1000, ratio = 1.5;
  const begin = (gap: number, cpu: number, play = true) => ratio = resolution(play, ratio, 1.5, time += gap, cpu);
  begin(0, 0);
  for (let i = 0; i < 30; i++) assert.equal(begin(40, 38), 1.5, 'CPU work does not lower resolution');
  for (let i = 0; i < 29; i++) assert.equal(begin(40, 5), 1.5);
  assert.equal(begin(40, 5), 1.35, 'resize before drawing the next frame');
  for (let i = 0; i < 179; i++) assert.equal(begin(16, 5), 1.35);
  assert.equal(begin(16, 5), 1.5, 'fast playback recovers resolution');
  for (let i = 0; i < 120; i++) begin(40, 5);
  assert.equal(ratio, 1);
  assert.equal(begin(40, 5, false), 1.5, 'pause restores the full picture');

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
    assert.equal(marker.tick, Math.max(0, event.tick - 50), filter + ' retains its lead-in');
  }
  marker.toggle();
  marker.seekMarker(events('effect')[1]);
  assert.equal(marker.tick, 48, 'playing effects keep their lead-in');
  assert.ok(marker.playing);

  const player = new Playback({ ...replay, tickRate: 10 });
  const press = (list: ReturnType<typeof events>, direction: -1 | 1, speed = 1) => {
    player.seekEvent(list, direction, speed);
    return player.tick;
  };
  const all = events('all');
  assert.equal(press(all, -1), 0);
  player.seek(39.5);
  assert.equal(press(all, 1), 40, 'a paused list with effects lands on each event');
  assert.equal(press(all, 1), 52, 'skip simultaneous markers');
  assert.equal(press(all, 1), 80, 'kills keep their place among effects');
  assert.equal(press(all, -1), 52);
  assert.equal(press(all, -1), 40);
  assert.equal(press(events('effect', 1), 1), 98);
  assert.equal(press(events('effect', 0), -1), 52);
  assert.ok(!player.playing);
  const kills = events('kill');
  player.seek(0);
  assert.equal(press(kills, 1), 30, 'kills land five seconds ahead');
  assert.equal(press(kills, 1), 80);
  assert.equal(player.adjacentEvent(kills, 1, 1), undefined);
  assert.equal(press(kills, -1), 30);
  player.toggle();
  player.seek(150);
  assert.equal(press(kills, -1), 80);
  player.tick += 15;
  assert.equal(press(kills, -1), 30, 'pressing again soon after goes one further back');
  player.seek(150);
  press(kills, -1);
  player.tick += 25;
  assert.equal(press(kills, -1), 80, 'later it returns to the start of the same event');
  player.seek(150);
  assert.equal(press(kills, -1, 4), 30);
  player.tick += 60;
  assert.equal(press(kills, -1, 4), 0, 'fast playback does not outrun the presses');
  assert.equal(press(kills, 1, 4), 30);
  assert.ok(player.playing);
  assert.equal(press([], -1), 30);

  const resuming = new Playback({ ...replay, tickRate: 10 });
  resuming.toggle();
  resuming.advance(100, 16);
  const before = resuming.advance(150, 16);
  resuming.suspend();
  assert.equal(resuming.advance(12000, 16), before, 'rebuilding graphics does not advance the replay');
  assert.equal(resuming.advance(12050, 16), before + 8, 'speed resumes from the restored frame');

  const cut = new Playback({ ...replay, firstTick: 50, startTick: 90 });
  assert.equal(cut.tick, 90, 'open a cut replay where its cut begins');
  cut.seek(0);
  assert.equal(cut.tick, 50, 'nothing is recorded before the first tick');
  assert.deepEqual([50, 125, 200].map(tick => cut.progress(tick)), [0, 0.5, 1]);
  cut.seek(cut.lastTick);
  cut.toggle();
  assert.equal(cut.tick, 90, 'play again from the start');

  const part = new Playback(replay, 2 * replay.sampleCount * replay.ticksPerSample);
  assert.ok(part.progress(part.lastTick) < 0.51, 'the timeline is that of the whole match');
  part.toggle();
  part.seek(part.lastTick + 50);
  assert.deepEqual([part.tick, part.aim, part.playing, part.willPlay], [part.lastTick, part.lastTick + 50, false, true], 'wait for what is not read yet');
  const whole = new Playback({ ...replay, sampleCount: 2 * replay.sampleCount });
  whole.goOn(part);
  assert.deepEqual([whole.tick, whole.playing], [part.lastTick + 50, true], 'go on there once it is');
  part.toggle();
  part.seek(10);
  assert.deepEqual([part.tick, part.playing], [10, false], 'come back from there paused');
  part.toggle();
  part.tick = part.lastTick - 1e-3;
  part.advance(0, 1);
  part.advance(100, 1);
  assert.ok(!part.playing && part.willPlay, 'go on by itself when it runs out');
  whole.seek(whole.lastTick + 1);
  whole.toggle();
  assert.ok(whole.playing, 'play again from the end of the whole match');

  const pending = new Playback({ ...replay, tickRate: 10 }, whole.lastTick);
  pending.seek(250.5);
  pending.toggle();
  pending.step(1);
  assert.deepEqual([pending.tick, pending.reviewTick, pending.willPlay], [200, 251, false]);
  pending.step(-1);
  pending.markIn();
  pending.seek(275);
  pending.markOut();
  assert.deepEqual([pending.loopStart, pending.loopEnd, pending.aim], [250, 275, 275]);
  pending.toggle();
  assert.deepEqual([pending.aim, pending.playing, pending.willPlay], [250, false, true], 'restart a pending loop when ready');
  whole.goOn(pending);
  assert.deepEqual([whole.tick, whole.playing, whole.loopStart, whole.loopEnd], [250, true, 250, 275]);
  const fallback = new Playback(replay);
  fallback.goOn(pending);
  assert.deepEqual([fallback.tick, fallback.willPlay, fallback.loopStart, fallback.loopEnd], [200, false, undefined, undefined]);

  pending.seek(150);
  assert.ok(pending.playing && !pending.loopStart, 'seeking into the available part resumes play and leaves the loop');
  pending.markIn();
  pending.seek(270);
  pending.markOut();
  assert.deepEqual([pending.tick, pending.loopEnd, pending.playing], [150, 270, true]);
  pending.seek(220);
  assert.equal(pending.loopEnd, 270, 'use the requested position to test the loop bounds');
  pending.seek(320);
  assert.equal(pending.loopEnd, undefined);
  pending.seekEvent(events('effect'), -1, 1);
  assert.deepEqual([pending.tick, pending.playing], [48, true], 'a pending play request retains the marker lead');
  pending.seek(pending.lastTick);
  assert.ok(!pending.playing && pending.willPlay, 'the last loaded tick is not the end of the match');
  pending.toggle();
  pending.toggle();
  assert.equal(pending.aim, pending.lastTick, 'play at the buffer boundary waits in place');
  pending.seek(pending.endTick + 1);
  assert.deepEqual([pending.aim, pending.willPlay], [pending.endTick, false]);
  pending.toggle();
  assert.deepEqual([pending.tick, pending.playing], [0, true]);
}
