import assert from 'node:assert/strict';
import type { Kill, Replay } from '../src/replay/types.ts';

export function checkKillData(replay: Replay) {
  const { heroes, kills, incoming = [], absorptions = [] } = replay;
  for (const { killer, victim, assisters = [], gold } of kills) {
    assert.ok(heroes[victim] && (killer === -1 || heroes[killer]));
    assert.equal(new Set(assisters).size, assisters.length);
    assert.ok(assisters.every(i => heroes[i] && i !== killer && i !== victim));
    if (gold !== undefined) assert.ok(Number.isInteger(gold) && gold > 0);
  }
  for (const { sourceYaw, attacker, victim } of [...incoming, ...absorptions]) {
    if (sourceYaw !== undefined) assert.ok(attacker !== victim && Math.abs(sourceYaw) <= 180);
  }
  for (const block of absorptions) {
    if (!block.damage) continue;
    assert.ok(incoming.some(e => e.tick === block.tick && e.attacker === block.attacker && e.victim === block.victim &&
      e.damage === block.damage && e.sourceYaw === block.sourceYaw), 'both parts of a partial block share one direction');
  }

  const first = replay.matchId === '149213230';
  if (!first && replay.matchId !== '147726071') return;
  assert.ok(kills.every(k => k.ability && k.gold));
  assert.deepEqual([kills.length, kills.filter(k => k.assisters?.length).length, kills.flatMap(k => k.assisters ?? []).length],
    first ? [50, 30, 47] : [35, 34, 106]);
  const id = (i: number) => heroes[i].heroId;
  const attribution = (k: Kill) => [k.tick, id(k.killer), id(k.victim), k.assisters?.map(id), k.gold, k.ability];
  assert.deepEqual(kills.filter(k => k.firstBlood).map(attribution), first
    ? [[3943, 85, 81, [1], 464, 'ability_chessmaster_throwbishop']]
    : [[4468, 72, 6, [50], 472, 'citadel_weapon_punkgoat_set']]);
  assert.deepEqual(kills.find(k => k.tick === (first ? 49486 : 28470))?.assisters?.map(id),
    first ? [84, 2, 1] : [72, 67, 52]);
  const hurt = incoming.filter(e => e.damage);
  assert.deepEqual([hurt, incoming.filter(e => !e.damage), absorptions].map(events => events.filter(e => e.sourceYaw !== undefined).length),
    first ? [4092, 274, 296] : [9642, 744, 780]);
  const yaw = (tick: number, victim: number, blocked = false) => {
    const hit = (blocked ? absorptions : hurt).find(e => e.tick === tick && id(e.victim) === victim);
    assert.ok(hit);
    return hit.sourceYaw === undefined ? undefined : Number(hit.sourceYaw.toFixed(3));
  };
  if (first) {
    assert.deepEqual(attribution(kills.find(k => k.tick === 19043)!),
      [19043, 86, 1, [], 1221, 'citadel_ability_tier2boss_stomp'], 'the credited hero and the inflictor differ');
    assert.equal(yaw(1382, 15), 101.668);
    assert.equal(yaw(13016, 81), 0);
    assert.equal(yaw(2565, 4), 47.924, 'Lightning Ball position differs from its caster');
    assert.equal(yaw(3947, 67, true), -163.515, 'fully blocked trooper shot');
    assert.equal(yaw(17429, 19), undefined, 'deferred damage');
    assert.equal(yaw(1606, 25), undefined, 'vertical vector');
  } else {
    assert.equal(yaw(2726, 80), -168.919, 'trooper melee');
    assert.equal(yaw(11593, 67, true), -39.554, 'sentry position differs from its owner');
    assert.equal(yaw(27132, 6, true), 102.619, 'partially blocked shot');
    assert.equal(yaw(6636, 79), undefined, 'knockback direction diverges from the inflictor');
  }
}
