import assert from 'node:assert/strict';
import { isStanding, placeFigure } from '../src/replay/sample.ts';
import type { UnitState } from '../src/replay/sample.ts';
import { lastAtOrBefore } from '../src/replay/timeline.ts';
import type { Figure, Replay } from '../src/replay/types.ts';

export function checkObjectives(replay: Replay) {
  const { matchId, objectives, unitHits = [] } = replay;
  const targets = new Set(objectives.map(o => o.target));
  const kinds = new Set<string>(objectives.map(o => o.kind));
  for (const objective of objectives) {
    const { target, figure, spawnTick, destroyedTick } = objective;
    assert.ok(target?.handle !== undefined && target.kind === objective.kind && target.team === objective.team);
    assert.equal(target.states[0].tick, spawnTick);
    let previous = -1;
    for (const { tick, health, maxHealth } of target.states) {
      assert.ok(tick > previous && health >= 0 && health <= maxHealth && maxHealth > 1);
      previous = tick;
    }
    if (destroyedTick !== null) {
      assert.equal(target.until, destroyedTick);
      assert.equal(previous, destroyedTick);
      assert.equal(target.states.at(-1)?.health, 0);
    }
    assert.ok(figure && figure.looks[0].tick === spawnTick && figure.until > (destroyedTick ?? spawnTick), 'drawn on after its destruction');
    const path = figure.path!;
    for (let i = 0; i < path.length; i += 5) assert.ok(path.subarray(i, i + 5).every(Number.isFinite) && (!i || path[i] > path[i - 5]));
  }
  for (const hit of unitHits) {
    if (!hit.target || !kinds.has(hit.target.kind)) continue;
    assert.ok(targets.has(hit.target), 'hero damage shares the complete objective history');
    assert.equal(hit.target.handle, hit.handle);
    assert.equal(lastAtOrBefore(hit.target.states, hit.tick)?.tick, hit.tick);
  }
  if (matchId !== '149213230' && matchId !== '147726071') return;
  const first = matchId === '149213230';
  assert.equal(objectives.length, 31);
  assert.equal(new Set(objectives.map(o => o.target?.handle)).size, 31);
  const objective = (handle: number) => objectives.find(o => o.target?.handle === handle)!;
  const hp = (handle: number, tick: number) => lastAtOrBefore(objective(handle).target!.states, tick)!;
  if (first) {
    const base = 6817529;
    assert.ok(!unitHits.some(hit => hit.handle === base));
    assert.deepEqual([39520, 39521, 41401, 41402, 39520].map(t => hp(base, t).health), [4000, 3962, 22, 0, 4000]);
    assert.deepEqual([29226, 29227, 39132].map(t => hp(15599334, t).maxHealth), [6000, 9000, 12000]);
    assert.deepEqual([40973, 40974].map(t => hp(1361726, t).maxHealth), [5000, 10000]);
  } else {
    assert.deepEqual([34359, 34366, 34372].map(t => hp(15206125, t).health), [5985, 5991, 5998]);
    assert.deepEqual([73351, 73352, 73918].map(t => hp(14535812, t).health), [12500, 12150, 0]);
  }
  const turning = objective(first ? 13814524 : 14535812);
  const turn = first ? 11255 : 73317;
  const place = {} as UnitState;
  const yaw = (tick: number) => {
    placeFigure(turning.figure!, tick, place);
    return Math.round(place.yaw);
  };
  assert.deepEqual([turn - 1, turn, turn + 1, turn - 1].map(yaw), first ? [90, 92, 98, 90] : [0, -103, -106, 0]);

  const id = first ? 12338911 : 14763749;
  const patron = objective(id);
  const loss = first ? 50007 : 88678;
  const end = first ? 51659 : 94609;
  assert.equal(patron.destroyedTick, end);
  assert.deepEqual(patron.phases?.map(p => [p.tick, p.phase, p.aliveState]),
    [[patron.spawnTick, 0, 0], [loss, 2, 1], [loss + 320, 2, 2], [loss + 865, 1, 3]]);
  assert.deepEqual([loss, loss + 864, loss + 865, end].map(t => hp(id, t).health), [1, 1, 12000, 0]);
  assert.deepEqual([loss, end - 1, end, loss].map(t => isStanding(patron, t)), [true, true, false, true]);
  const lookAt = (figure: Figure, tick: number) => lastAtOrBefore(figure.looks, tick)!;
  const scale = (dt: number) => lookAt(patron.figure!, loss + dt).scale;
  // Within the four ticks from one look to the next.
  for (const [dt, size] of [[320, 1], [352, 0.55], [384, 0.1], [320, 1]]) assert.ok(Math.abs(scale(dt) - size) < 0.06 && scale(dt) <= scale(dt - 4));
  const core = patron.core!;
  assert.deepEqual([core.tick, core.x, core.y, core.z, Math.round(core.height)], [loss + 384, -1280, -8034, 982, 474]);
  assert.equal(objectives.filter(o => o.core).length, 1, 'only the owner gains the exposed core');

  const parts = (figure: Figure) => figure.looks.filter(({ mask }, i, looks) => mask !== looks[i - 1]?.mask).map(({ tick, mask }) => [tick - loss, mask]);
  const near = (actual: number[][], expected: number[][]) => {
    assert.deepEqual(actual.map(([, mask]) => mask), expected.map(([, mask]) => mask));
    actual.forEach(([dt], i) => assert.ok(Math.abs(dt - expected[i][0]) < 4));
  };
  near(parts(patron.figure!), [[patron.spawnTick - loss, 1], [161, 2], [205, 4], [257, 8], [276, 16]]);
  near(parts(core.figure!), [[core.tick - loss, 2], [865, 1], first ? [1845, 2] : [6126, 2]]);
  assert.deepEqual(patron.figure!.looks.map(({ skin }) => skin).filter((skin, i, skins) => skin !== skins[i - 1]).length, 2, 'the fight changes its skin');
  // The guardians are safe until troopers of the other team come near.
  const guard = objective(first ? 8358656 : 15206125).figure!;
  assert.ok(guard.looks[0].invulnerable && guard.looks.some(({ invulnerable }) => !invulnerable));
  if (first) assert.deepEqual([3381, 3385, 3649, 5045, 5129].map((tick) => lookAt(guard, tick).invulnerable), [true, false, true, false, true]);
}
