import assert from 'node:assert/strict';

import { ziplineTeams } from '../src/replay/timeline.ts';
import type { Replay } from '../src/replay/types.ts';

export function checkZiplines(replay: Replay) {
  const { ziplines } = replay;
  let changes = 0;
  for (const line of ziplines) {
    let team = line.team, tick = -1;
    for (const state of line.states ?? []) {
      assert.ok(state.tick > tick && state.tick < replay.sampleCount * replay.ticksPerSample);
      assert.ok(state.team !== team && [-1, 0, 1].includes(state.team));
      team = state.team;
      tick = state.tick;
      changes++;
    }
  }
  const first = replay.matchId === '149213230';
  if (!first && replay.matchId !== '147726071') return;
  const teamsAt = ziplineTeams(ziplines);
  const counts = (tick: number) => [-1, 0, 1].map(team => teamsAt(tick).filter(owner => owner === team).length);
  assert.deepEqual([ziplines.length, ziplines.filter(z => z.states).length, changes], first ? [331, 129, 625] : [331, 177, 4428]);
  assert.deepEqual(counts(1037), [50, 138, 143]);
  assert.deepEqual(counts(5152), [50, 138, 143]);
  assert.deepEqual(counts(48125), first ? [3, 73, 255] : [11, 146, 174]);
  const middle = ziplines.findIndex(({ curve: c }) => c[0] === 0 && c[1] === 0 && c[2] === 896);
  const approach = ziplines.findIndex(({ curve: c }) => c[0] === 0 && c[1] === -2560 && c[2] === 1024);
  if (first) {
    assert.deepEqual([5152, 32074, 32075, 32383, 32724, 5152].map(t => teamsAt(t)[middle]), [-1, -1, 1, -1, 1, -1]);
    assert.deepEqual([1037, 35807, 35808, 39132].map(t => teamsAt(t)[approach]), [0, 0, -1, 1],
      'the destination changes before the starting node');
  } else {
    assert.deepEqual([31666, 31667, 32356, 32741, 32833, 34353, 31666].map(t => teamsAt(t)[middle]), [-1, 0, -1, 0, -1, 1, -1]);
  }
}
