import assert from 'node:assert/strict';

import { abilityId } from '../src/replay/ability.ts';
import { particleLinks } from '../src/replay/particles.ts';
import type { Replay } from '../src/replay/types.ts';

export function checkLifetime() {
  const heroes = [{ heroId: 86 }, { heroId: 85 }];
  const recorder = particleLinks(heroes, (handle) => [101, 202].indexOf(handle));
  type Packet = Parameters<typeof recorder.record>[0];
  const attach = (tick: number, controlPoint: number, entityHandle: number) =>
    recorder.record({ index: 7, updateParticleEnt: { controlPoint, entityHandle } } as Packet, tick);
  const start = (tick: number) => {
    recorder.record({ index: 7, createParticle: { particleNameIndex: 6631019247657997089n, entityHandle: 101 } } as Packet, tick);
    attach(tick, 1, 101);
    attach(tick + 1, 0, 202);
  };

  start(1);
  recorder.record({ index: 7, destroyParticle: {} } as Packet, 6);
  start(10);
  attach(13, 0, 101);
  recorder.record({ index: 7, destroyParticle: {} } as Packet, 15);
  start(20);
  recorder.record({ index: 7, type: 9 } as Packet, 22);
  recorder.record({ index: 7, destroyParticle: {} } as Packet, 25);
  start(30);
  const { links } = recorder.finish(40);
  assert.deepEqual(links.map(({ tick, end, from, to }) => [tick, end, from, to]), [[2, 6, 0, 1], [31, 40, 0, 1]]);

  const dagger = particleLinks([{ heroId: 19 }, { heroId: 25 }], (handle) => [101, 202].indexOf(handle));
  for (const tick of [1, 11]) {
    dagger.record({ index: 1, createParticle: { particleNameIndex: 7863580454293817403n, entityHandle: 202 } } as Packet, tick);
    dagger.record({ index: 1, updateParticleEnt: { controlPoint: 0, entityHandle: 101 } } as Packet, tick);
    dagger.record({ index: 1, updateParticleEnt: { controlPoint: 1, entityHandle: 202 } } as Packet, tick);
    dagger.record({ index: 1, destroyParticle: {} } as Packet, tick + 5);
  }
  dagger.damage(3, 1, 0, abilityId('citadel_ability_shiv_dagger'));
  dagger.damage(4, 0, 1, abilityId('synth_affliction'));
  dagger.damage(13, 0, 1, abilityId('citadel_ability_shiv_dagger'));
  const { statuses } = dagger.finish(20);
  assert.deepEqual(statuses, [{ tick: 11, end: 16, from: 0, to: 1, ability: 'citadel_ability_shiv_dagger' }]);
}

export function checkParticles(replay: Replay) {
  const { heroes, links = [], statuses = [] } = replay;
  for (const [i, status] of statuses.entries()) {
    assert.ok(i === 0 || statuses[i - 1].tick <= status.tick);
    assert.ok(status.tick >= 0 && status.tick < status.end && status.end <= replay.sampleCount * replay.ticksPerSample);
    assert.ok(heroes[status.from] && heroes[status.to] && status.from !== status.to);
  }
  const counts: Record<string, number> = {};
  for (const [i, link] of links.entries()) {
    assert.ok(i === 0 || link.tick >= links[i - 1].tick);
    assert.ok(link.tick >= 0 && link.tick < link.end && link.end <= replay.sampleCount * replay.ticksPerSample);
    assert.ok(heroes[link.from] && heroes[link.to] && link.from !== link.to);
    counts[link.ability] = (counts[link.ability] ?? 0) + 1;
  }
  function checkLink(tick: number, end: number, from: number, to: number, ability: string) {
    assert.ok(links.some((link) => link.tick === tick && link.end === end && link.ability === ability &&
      heroes[link.from].heroId === from && heroes[link.to].heroId === to));
  }
  if (replay.matchId === '149213230') {
    assert.equal(statuses.length, 21);
    assert.ok(statuses.every((s) => s.ability === 'citadel_ability_shiv_dagger' && replay.casts.some((cast) =>
      cast.hero === s.from && cast.ability === s.ability && cast.tick <= s.tick && s.tick - cast.tick < replay.tickRate)));
    const stacked = statuses.filter((s) => heroes[s.to].heroId === 25 && s.tick <= 45100 && s.end > 45100);
    assert.deepEqual(stacked.map((s) => [s.tick, s.end]), [[44597, 45507], [44831, 45507], [45059, 45507]]);
    assert.deepEqual(counts, { ability_artist_tether: 13, ability_life_drain: 12, citadel_ability_hook: 7 });
    checkLink(3068, 3235, 86, 85, 'ability_artist_tether');
    checkLink(5006, 5166, 4, 84, 'ability_life_drain');
    checkLink(11076, 11155, 15, 25, 'citadel_ability_hook');
  }
  if (replay.matchId === '147726071') {
    assert.equal(statuses.length, 11);
    assert.ok(statuses.every((s) => s.ability === 'synth_affliction' && replay.casts.some((cast) =>
      cast.tick === s.tick && cast.hero === s.from && cast.ability === s.ability)));
    const simultaneous = statuses.filter((s) => s.tick === 43707);
    assert.deepEqual(simultaneous.map((s) => [heroes[s.to].heroId, s.end]), [[6, 43758], [80, 43904]]);
    assert.deepEqual(counts, { citadel_ability_tangotether: 80, citadel_ability_bull_heal: 18, citadel_ability_tengu_airlift: 4 });
    checkLink(6391, 6532, 20, 6, 'citadel_ability_tangotether');
    checkLink(20709, 20727, 6, 50, 'citadel_ability_bull_heal');
    checkLink(51097, 52380, 20, 6, 'citadel_ability_tengu_airlift');
  }
  console.log(`  ${links.length} linked hero effects, ${statuses.length} debuffs`);
}
