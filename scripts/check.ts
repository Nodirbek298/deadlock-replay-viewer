// Self-check: `npm run check` tests interpolation; `npm run check -- match.dem`
// also runs the parser backend over a real replay and sanity-checks the timeline.
import assert from 'node:assert/strict';
import { openAsBlob } from 'node:fs';

import { deademParser } from '../src/replay/deadem.ts';
import { findFights } from '../src/replay/fights.ts';
import { formatClock, sampleHero } from '../src/replay/sample.ts';
import type { HeroState } from '../src/replay/sample.ts';
import { ON_GROUND, ZIPLINE } from '../src/replay/types.ts';
import type { HeroTrack, Replay } from '../src/replay/types.ts';

const state = {} as HeroState;

const hero: HeroTrack = {
  player: 'p',
  heroId: 1,
  hero: 'h',
  team: 0,
  pos: new Float32Array([0, 0, 0, 100, 0, 0, 5000, 0, 0, 5000, 0, 0]),
  ang: new Float32Array([0, 350, 0, 10, 0, 10, 0, 10]),
  health: new Uint16Array([500, 400, 300, 0]),
  maxHealth: new Uint16Array([500, 500, 500, 500]),
  souls: new Uint32Array(4),
  moves: new Uint8Array(4),
};
const synthetic: Replay = {
  tickRate: 64,
  ticksPerSample: 4,
  sampleCount: 4,
  clock: new Float32Array(4),
  heroes: [hero],
  kills: [],
  hits: [],
  casts: [],
  objectives: [],
  ziplines: [],
  shots: [],
  unitStride: 2,
  units: [],
  projectiles: [],
};

sampleHero(synthetic, hero, 2, state);
assert.equal(state.x, 50, 'position lerps between samples');
assert.equal(state.yaw, 360, 'yaw takes the short way across 0/360');
assert.equal(state.health, 500);
assert.equal(sampleHero(synthetic, hero, 6, state).x, 100, 'teleports snap instead of sliding');
assert.equal(sampleHero(synthetic, hero, 10, state).x, 5000, 'no lerp into a dead sample');
assert.equal(sampleHero(synthetic, hero, 999, state).health, 0, 'clamps past the end');
assert.equal(formatClock(75), '1:15');
assert.equal(formatClock(-30), '-0:30');
console.log('interpolation ok');

// Two enemies trade at close range until one dies; a third hero, alone, takes damage far away.
const samples = 40;
const track = (team: number, x: number, health: (i: number) => number): HeroTrack => ({
  player: '', heroId: 1, hero: '', team,
  pos: new Float32Array(samples * 3).map((_, k) => (k % 3 === 0 ? x : 0)),
  ang: new Float32Array(samples * 2),
  health: new Uint16Array(samples).map((_, i) => health(i)),
  maxHealth: new Uint16Array(samples).fill(3000),
  souls: new Uint32Array(samples),
});
const duel: Replay = {
  ...synthetic,
  sampleCount: samples,
  clock: new Float32Array(samples),
  heroes: [
    track(0, 0, (i) => Math.max(0, 3000 - i * 200)),
    track(1, 600, () => 3000),
    track(1, 9000, (i) => 3000 - i * 50),
  ],
  kills: [{ tick: 15 * 4, victim: 0, killer: 1 }],
};
const fights = findFights(duel);
assert.equal(fights.length, 1, 'one fight');
assert.deepEqual(fights[0].heroes, [0, 1], 'the lone hero is not in it');
assert.deepEqual(fights[0].kills, [0]);
console.log('fights ok');

const demoPath = process.argv[2];
if (demoPath) {
  const started = performance.now();
  const replay = await deademParser.parse(await openAsBlob(demoPath), () => {});
  const seconds = ((performance.now() - started) / 1000).toFixed(1);

  const lastTick = (replay.sampleCount - 1) * replay.ticksPerSample;
  console.log(`parsed ${replay.sampleCount} samples (${formatClock(lastTick / replay.tickRate)}) in ${seconds}s`);
  for (const h of replay.heroes) {
    const alive = h.health.reduce((count, hp) => count + (hp > 0 ? 1 : 0), 0);
    console.log(`  team ${h.team}  ${h.hero.padEnd(14)} ${h.player.padEnd(24)} alive ${((100 * alive) / replay.sampleCount).toFixed(0)}%`);
  }
  console.log(`  ${replay.kills.length} kills, ${replay.objectives.length} objectives, ${findFights(replay).length} fights, ${replay.hits.length} hits, ${replay.casts.length} casts, ${replay.ziplines.length} zipline spans`);
  const samples = replay.heroes.reduce((sum, h) => sum + h.moves.length, 0);
  const share = (bit: number) => `${((100 * replay.heroes.reduce((sum, h) => sum + h.moves.filter((m) => m & bit).length, 0)) / samples).toFixed(1)}%`;
  const heroShots = replay.shots.filter((s) => s.hero >= 0).length;
  const unitSeconds = replay.units.reduce((sum, u) => sum + u.pos.length / 4, 0) * replay.unitStride * replay.ticksPerSample / replay.tickRate;
  console.log(`  ${heroShots} hero shots, ${replay.shots.length - heroShots} trooper shots, ${replay.units.length} troopers averaging ${(unitSeconds / replay.units.length).toFixed(0)}s, ${replay.projectiles.length} projectiles`);
  console.log(`  heroes on the ground ${share(ON_GROUND)}, on a zipline ${share(ZIPLINE)}`);

  assert.ok(replay.sampleCount > 100);
  assert.ok(replay.heroes.length >= 2);
  assert.ok(replay.heroes.some((h) => h.team === 0) && replay.heroes.some((h) => h.team === 1));
  for (const h of replay.heroes) {
    assert.equal(h.pos.length, replay.sampleCount * 3);
    assert.equal(h.ang.length, replay.sampleCount * 2);
    assert.equal(h.health.length, replay.sampleCount);
    assert.equal(h.souls.length, replay.sampleCount);
    assert.ok(h.souls[replay.sampleCount - 1] > 0, `${h.hero} earns souls`);
    assert.ok(h.pos.every((v) => Math.abs(v) < 16384), `${h.hero} stays inside the world`);
    assert.ok(h.health.some((hp) => hp > 0), `${h.hero} is alive at some point`);
  }
  for (const kill of replay.kills) {
    assert.ok(kill.tick <= lastTick + replay.ticksPerSample);
    assert.ok(replay.heroes[kill.victim]);
  }
  assert.ok(replay.objectives.length > 0);
  assert.ok(replay.objectives.every((o) => Number.isFinite(o.yaw)));
  assert.ok(replay.ziplines.length > 100, 'ziplines');
  assert.ok(replay.ziplines.every((z) => z.curve.length === 12 && z.curve.every(Number.isFinite)));
  assert.ok(replay.heroes.every((h) => h.moves.length === replay.sampleCount));
  assert.ok(replay.heroes.some((h) => h.moves.some((m) => m & ZIPLINE)), 'someone rides a zipline');
  assert.ok(replay.shots.length > 1000 && replay.shots.every((s, i) => i === 0 || s.tick >= replay.shots[i - 1].tick));
  assert.ok(replay.units.length > 100 && replay.units.every((u) => u.pos.length % 4 === 0 && u.pos.length > 0));
  assert.ok(replay.projectiles.length > 10 && replay.projectiles.every((p) => p.pos.length % 3 === 0));
  console.log('replay ok');
}
