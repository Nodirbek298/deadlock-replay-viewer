import assert from 'node:assert/strict';
import type { Entity } from '@deademx/deadlock';

import icons from '../src/viewer/iconAssets.json' with { type: 'json' };
import { abilityId } from '../src/replay/ability.ts';
import { recordUltimate } from '../src/replay/deadem.ts';
import { sampleProjectile } from '../src/replay/sample.ts';
import { lastAtOrBefore, ultimateAt } from '../src/replay/timeline.ts';
import type { Replay, UltimateState } from '../src/replay/types.ts';

export function checkUltimate() {
  const entity = (fields: Record<string, number | boolean>) =>
    ({ class: { name: 'Ability' }, getField: (name: string) => fields[name] }) as unknown as Entity;
  const controller = entity({
    'm_PlayerDataGlobal.m_bUltimateTrained': true,
    'm_PlayerDataGlobal.m_flUltimateCooldownStart': 10,
    'm_PlayerDataGlobal.m_flUltimateCooldownEnd': 20,
  });
  const fields = { m_nUpgradeInfo: 0x10000, m_flCooldownStart: 10, m_flCooldownEnd: 20, m_flStoppedCooldownRemaining: 0 };
  const ability = entity(fields);
  const ultimate: UltimateState[] = [];
  const at = (tick: number) => ultimateAt({ ultimate }, tick);
  const record = (tick: number, now: number, pawn = true) =>
    recordUltimate(ultimate, controller, pawn ? ability : undefined, tick, now, 1 / 64);

  record(64, 10);
  record(128, 11, false);
  assert.equal(ultimate.length, 1, 'controller preserves the same cooldown during pawn loss');
  fields.m_flStoppedCooldownRemaining = 8;
  record(192, 12);
  record(320, 14);
  assert.equal(at(320)?.remaining, 512, 'suspended cooldown stays fixed');
  fields.m_flStoppedCooldownRemaining = 0;
  fields.m_flCooldownEnd = 23;
  record(384, 15);
  assert.equal(at(448)?.remaining, 448);
  fields.m_flCooldownEnd = 0;
  record(449, 16);
  assert.equal(at(449)?.remaining, 0, 'cancellation clears the old timer');
  fields.m_nUpgradeInfo = 0;
  record(450, 16);
  assert.equal(at(450)?.trained, false, 'a respec can lock the slot again');
  assert.equal(at(128)?.remaining, 576, 'rewind restores the running timer');
  assert.equal(at(63), undefined);
}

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
  const unitDamage = (kind: string) => unitHits.reduce((sum, hit) => sum + (hit.target?.kind === kind ? hit.damage : 0), 0);
  const categories = ['Trooper', 'Guardian', 'Walker', 'Base Guardian', 'Shrine', 'Patron', 'Mid Boss',
    'Neutral', 'Sinner’s Sacrifice', 'Sentry', 'Chess Piece', 'Slide Trap'];
  const hpAt = (handle: number, at: number) => {
    const target = unitHits.find((hit) => hit.handle === handle && hit.tick === at)?.target;
    assert.ok(target);
    return (tick: number) => lastAtOrBefore(target.states, tick)?.health;
  };
  const neutralTargets = new Set(replay.neutrals);
  const deployments = new Map<number, number>();
  for (const { handle, states, until } of neutralTargets) {
    assert.ok(handle !== undefined && states.length > 0);
    assert.ok(states[0].tick >= (deployments.get(handle) ?? 0), 'reused NPCs have separate lifetimes');
    deployments.set(handle, until ?? Infinity);
    for (const [i, state] of states.entries()) {
      assert.ok(!i || states[i - 1].tick < state.tick);
      assert.ok([state.x, state.y, state.z].every(Number.isFinite));
      assert.ok(state.maxHealth > 1);
      assert.equal(state.health > 0, state.tick !== until);
    }
    if (until !== undefined) assert.equal(states.at(-1)?.tick, until);
  }
  if (replay.matchId === '149213230') {
    const neutral = hpAt(9751911, 9800);
    assert.deepEqual([7682, 7683, 9799, 9800, 9863, 9897, 10000, 15638, 9800].map(neutral),
      [undefined, 147, 147, 85, 85, 23, 0, 0, 85]);
    const moving = replay.neutrals!.find((unit) => unit.handle === 1428838)!;
    assert.equal(moving.npc, 'neutral_specimen_weak');
    const before = lastAtOrBefore(moving.states, 9936)!;
    assert.equal(before.health, 147);
    assert.ok(before.y > moving.states[0].y + 100, 'camp moves before the first hit at 10000');
    assert.equal(hpAt(13814524, 4167)(4167), 5313);
    assert.deepEqual(categories.map(unitDamage), [125127, 8587, 12236, 9828, 2364, 9196, 0, 11739, 3745, 0, 10, 0]);
  }
  if (replay.matchId === '147726071') {
    const sentry = hpAt(1084574, 2963);
    assert.deepEqual([2861, 2862, 2956, 2963, 2990, 3019, 2963].map(sentry), [undefined, 100, 82, 49, 15, 0, 49]);
    const vault = hpAt(14962023, 40075);
    assert.deepEqual([30722, 40075, 40581, 40663, 40664].map(vault), [500, 400, 1, 1, 0]);
    assert.deepEqual(replay.neutrals!.filter((unit) => unit.handle === 104).map((unit) => [unit.states[0].tick, unit.until]),
      [[19222, 20899], [38820, 43035], [61304, 65312], [83233, undefined]]);
    const walker = hpAt(15206125, 34359);
    assert.deepEqual([34359, 34366, 34372, 34374].map(walker), [5985, 5991, 5998, 5983]);
    assert.equal(hpAt(14535812, 73352)(73352), 12150);
    assert.deepEqual(categories.map(unitDamage), [333866, 25823, 27659, 14711, 12470, 15526, 12594, 152712, 14529, 17778, 0, 41]);
  }
  const handles = new Set(units.map((unit) => unit.handle));
  for (const unit of units) {
    assert.equal(unit.health?.length, unit.pos.length / 4);
    assert.ok(unit.health?.every((hp) => hp > 0 && hp <= unit.maxHealth!));
  }
  for (const [i, hit] of unitHits.entries()) {
    assert.ok(i === 0 || unitHits[i - 1].tick <= hit.tick);
    assert.ok(heroes[hit.attacker] && hit.damage > 0 && hit.target);
    if (hit.target.kind === 'Trooper') assert.ok(handles.has(hit.handle));
    if (['Neutral', 'Sentry', 'Sinner’s Sacrifice'].includes(hit.target.kind)) {
      assert.ok(neutralTargets.has(hit.target), 'unit damage shares the complete NPC track');
      assert.equal(hit.target.handle, hit.handle);
      assert.equal(lastAtOrBefore(hit.target.states, hit.tick)?.tick, hit.tick, 'health after damage is exact');
    }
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
    for (const objective of replay.objectives) {
      if (objective.kind === 'Patron') assert.equal(objective.npc, objective.team === 0 ? 'npc_boss_tier3' : 'alt_npc_boss_tier3');
    }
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
    const uses = replay.casts.filter((cast) => cast.ability.startsWith('upgrade_'));
    assert.equal(uses.length, 288);
    for (const { hero, tick, ability } of uses) {
      const track = heroes[hero];
      assert.ok(lastAtOrBefore(track.stats ?? [], tick)?.items.includes(ability));
      const timer = lastAtOrBefore(track.cooldowns?.[abilityId(ability)] ?? [], tick);
      assert.ok(timer && timer.tick === tick && timer.ready > tick, ability + ' at tick ' + tick);
    }
    const pocket = heroes.find((hero) => hero.heroId === 50)!;
    assert.equal(ultimateAt(pocket, 19944)?.trained, false);
    assert.equal(ultimateAt(pocket, 19945)?.trained, true);
    assert.equal(ultimateAt(pocket, 20386)?.remaining, 170 * 64);
    assert.equal(ultimateAt(pocket, 48244)?.duration, 136 * 64);
    const rem = heroes.find((hero) => hero.heroId === 79)!;
    const whip = rem.cooldowns?.[abilityId('upgrade_withering_whip')] ?? [];
    const remaining = (tick: number) => Math.max(0, (lastAtOrBefore(whip, tick)?.ready ?? 0) - tick);
    assert.deepEqual([4420, 5443, 5444, 5501, 5444, 4420, 4419].map(remaining),
      [1024, 1, 0, 1024, 0, 1024, 0], 'active item expires, is used again on an odd tick, and rewinds');
    assert.ok(ultimateAt(rem, 76966)!.remaining > 0);
    assert.equal(ultimateAt(rem, 76967)?.remaining, 0);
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
    const rat = heroes.find((hero) => hero.heroId === 84)!;
    assert.ok(lastAtOrBefore(rat.stats ?? [], 47896)?.items.includes('upgrade_fleetfoot_boots'));
    assert.equal(rat.cooldowns?.[abilityId('upgrade_fleetfoot_boots')], undefined, 'no timer for an unused active item');
    checkSwitch(85, 1, 'ability_chessmaster_knightbuff_trigger', 9782, 10004);
    const solomon = heroes.find((hero) => hero.heroId === 85)!;
    checkSwitch(85, 3, 'ability_chessmaster_queen_trigger', 25690, 26508);
    assert.equal(ultimateAt(solomon, 25690)?.remaining, 2 * 64);
    assert.ok(ultimateAt(solomon, 26000)?.trigger);
    assert.equal(ultimateAt(solomon, 26508)?.remaining, 240 * 64);
    const shiv = heroes.findIndex((hero) => hero.heroId === 19);
    const at = (tick: number) => ultimateAt(heroes[shiv], tick);
    assert.equal(at(26223)?.trained, false);
    assert.equal(at(26224)?.trained, true);
    assert.equal(at(37612)?.remaining, 145 * 64);
    assert.equal(at(37638)?.remaining, 188.5 * 64);
    assert.equal(heroes[shiv].health[38000 / step], 0);
    assert.equal(at(38000)?.remaining, 49702 - 38000, 'cooldown continues during death');
    assert.equal(at(49702)?.remaining, 0);
    assert.equal(at(37611)?.remaining, 0, 'rewind before the cast');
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
  console.log(`  ${unitHits.length} unit hits, ${soulOrbs.length} soul tracks, ${soulAwards.length} awards`);
}
