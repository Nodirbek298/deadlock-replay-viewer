import assert from 'node:assert/strict';

import icons from '../src/viewer/iconAssets.json' with { type: 'json' };
import { abilityId } from '../src/replay/ability.ts';
import { sampleProjectile } from '../src/replay/sample.ts';
import { lastAtOrBefore } from '../src/replay/timeline.ts';
import type { Replay } from '../src/replay/types.ts';

export function checkCombatData(replay: Replay) {
  const { unitHits, units, orbHits, soulAwards, soulOrbs, ticksPerSample: step, heroes } = replay;
  assert.ok(unitHits?.length && soulAwards?.length && soulOrbs?.length);
  for (const hero of heroes) {
    for (const skill of hero.signatures ?? []) {
      if (skill?.name) assert.equal(abilityId(skill.name), skill.id);
      let previous = skill?.id;
      let tick = -1;
      for (const change of skill?.changes ?? []) {
        assert.ok(change.tick > tick && change.id !== previous);
        if (change.name) assert.equal(abilityId(change.name), change.id);
        previous = change.id;
        tick = change.tick;
      }
    }
  }
  const handles = new Set(units.map((unit) => unit.handle));
  for (const unit of units) {
    assert.equal(unit.health?.length, unit.pos.length / 4);
    assert.ok(unit.health?.every((hp) => hp > 0 && hp <= unit.maxHealth!));
  }
  for (const [i, hit] of unitHits.entries()) {
    assert.ok(i === 0 || unitHits[i - 1].tick <= hit.tick);
    assert.ok(heroes[hit.attacker] && hit.damage > 0 && handles.has(hit.handle));
    assert.ok([hit.x, hit.y, hit.z].every(Number.isFinite));
    if (hit.impact) {
      assert.ok(hit.impact.weapon && !hit.melee);
      assert.deepEqual([hit.impact.x, hit.impact.y, hit.impact.z], [hit.x, hit.y, hit.z]);
    }
  }
  for (const [i, hit] of (orbHits ?? []).entries()) {
    assert.ok(i === 0 || orbHits![i - 1].tick <= hit.tick);
    assert.ok(heroes[hit.attacker] && hit.handle && hit.impact.weapon);
    assert.ok([hit.impact.x, hit.impact.y, hit.impact.z].every(Number.isFinite));
  }
  for (const [i, award] of soulAwards.entries()) {
    assert.ok(i === 0 || soulAwards[i - 1].tick <= award.tick);
    assert.ok(heroes[award.hero] && award.amount > 0 && award.handle);
    assert.ok([award.x, award.y, award.z].every(Number.isFinite));
  }
  const ends = new Map<number, number>();
  for (const orb of soulOrbs) {
    const start = orb.start * step;
    const end = start + orb.pos.length / 3 * step;
    assert.ok(start >= (ends.get(orb.handle) ?? 0), 'each use of a pooled pickup has its own lifetime');
    ends.set(orb.handle, end);
    assert.ok(orb.pos.length > 0 && orb.pos.length % 3 === 0 && orb.pos.every(Number.isFinite));
    if (orb.vacuum) {
      assert.ok(orb.ground && heroes[orb.vacuum.hero]);
      assert.ok(orb.vacuum.tick >= start && orb.vacuum.tick < end);
    }
  }

  function checkSwitch(heroId: number, index: number, name: string, start: number, end: number) {
    const skill = heroes.find((hero) => hero.heroId === heroId)?.signatures?.[index];
    assert.ok(skill?.changes);
    const at = (tick: number) => lastAtOrBefore(skill.changes!, tick) ?? skill;
    assert.equal(at(start).name, name);
    assert.equal(at(end - 1).name, name);
    assert.equal(at(end).id, skill.id);
    assert.equal(at(start - 1).id, skill.id);
  }
  if (replay.matchId === '147726071' || replay.matchId === '149213230') {
    for (const hero of heroes) {
      for (const sample of hero.stats ?? []) {
        for (const item of sample.items) assert.ok(Object.hasOwn(icons, item), item);
      }
      for (const slot of hero.signatures ?? []) {
        for (const skill of [slot, ...(slot.changes ?? [])]) assert.ok(skill.name && Object.hasOwn(icons, skill.name), skill.name);
      }
    }
    for (const hit of replay.incoming ?? []) if (hit.ability) assert.ok(Object.hasOwn(icons, hit.ability), hit.ability);
    const unknown = replay.incoming?.filter((event) => event.kind === 'Other');
    assert.equal(unknown?.length, 1, 'only the packet with no source ability remains unidentified');
    assert.ok(replay.incoming?.some((event) => event.kind === 'Patron' && event.npc === 'npc_boss_tier3'));
  }
  if (replay.matchId === '147726071') {
    const paige = heroes.findIndex((hero) => hero.heroId === 67);
    const life = replay.incoming!.filter((hit) => hit.victim === paige && hit.tick >= 8066 && hit.tick <= 47720);
    const totals = (hits: typeof life) => [hits.length, hits.reduce((sum, hit) => sum + hit.damage, 0)];
    assert.deepEqual(totals(life.filter((hit) => hit.kind === 'Sinner’s Sacrifice')), [6, 480]);
    assert.deepEqual(totals(life.filter((hit) => hit.kind === 'Neutral')), [13, 72]);
    assert.deepEqual(totals(life.filter((hit) => hit.npc === 'neutral_underground_normal')), [7, 49]);
    assert.deepEqual(totals(life.filter((hit) => hit.kind === 'Neutral' && !hit.npc)), [3, 9]);
    assert.deepEqual(totals(life.filter((hit) => heroes[hit.attacker]?.heroId === 79 && hit.kind === 'Gun damage')), [17, 342]);
    checkSwitch(20, 1, 'citadel_ability_tangotether_trigger', 6384, 7152);
    checkSwitch(50, 1, 'synth_plasma_flux_trigger', 4128, 4371);
    checkSwitch(69, 1, 'ability_doorman_doorway_close', 23498, 24603);
    checkSwitch(79, 1, 'ability_familiar_attach_trigger', 5307, 5517);
    checkSwitch(80, 0, 'ability_werewolf_frenzy', 54092, 55052);
    checkSwitch(80, 1, 'ability_werewolf_maulingleap', 54092, 55052);
    checkSwitch(80, 2, 'ability_werewolf_cripplingslash', 54092, 55052);
    const unprefixed = replay.incoming?.filter((hit) => /^(mirage|synth)_/.test(hit.ability ?? ''));
    assert.equal(unprefixed?.length, 430);
    assert.ok(unprefixed?.every((hit) => hit.kind === 'Ability' &&
      heroes[hit.attacker].signatures?.some((skill) => skill.name === hit.ability)));
  }
  if (replay.matchId === '149213230') {
    checkSwitch(85, 1, 'ability_chessmaster_knightbuff_trigger', 9782, 10004);
    const shiv = heroes.findIndex((hero) => hero.heroId === 19);
    assert.equal(heroes[shiv].signatures?.[0].name, 'citadel_ability_shiv_dagger');
    const strikes = unitHits.filter((hit) => hit.attacker === shiv && hit.tick >= 5111 && hit.tick <= 5146);
    assert.deepEqual(strikes.map((hit) => [hit.tick, hit.damage]), [[5111, 63], [5146, 64]]);
    assert.ok(strikes.every((hit) => hit.crit && hit.impact && hit.handle === strikes[0].handle));
    for (const tick of [2102, 2131]) {
      const reward = soulAwards.find((award) => award.hero === shiv && award.tick === tick);
      assert.equal(reward?.amount, 28);
      const split = soulAwards.filter((award) => award.tick === tick && award.handle === reward!.handle);
      assert.deepEqual(split.map((award) => award.amount).sort(), [27, 28]);
      const orb = soulOrbs.find((orb) => orb.handle === reward!.handle);
      assert.ok(orb && orb.team === heroes[shiv].team);
      assert.equal(orb.ground, tick === 2131);
      assert.equal(reward!.pickup, orb.ground ? 'ground' : 'orb');
      if (orb.ground) assert.deepEqual(orb.vacuum, { tick: 2078, hero: shiv });
      else assert.ok(orbHits?.some((hit) => hit.handle === orb.handle && hit.tick === tick && hit.attacker === shiv));
      assert.ok(sampleProjectile(replay, orb, tick - step, []));
      assert.equal(sampleProjectile(replay, orb, tick, []), null, 'the pickup has disappeared by the award tick');
    }
  }
  console.log(`  ${unitHits.length} trooper hits, ${soulOrbs.length} soul tracks, ${soulAwards.length} awards`);
}
