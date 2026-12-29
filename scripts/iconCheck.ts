import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import sharp from 'sharp';

import { isAltGun, isGun } from '../src/replay/ability.ts';
import { replayEffects } from '../src/replay/timeline.ts';
import type { Replay } from '../src/replay/types.ts';
import { HERO_NAMES } from '../src/replay/heroNames.ts';
import unitIcons from '../src/replay/unitIcons.json' with { type: 'json' };
import assets from '../src/viewer/iconAssets.json' with { type: 'json' };
import { abilityImage, damageImage, hasPicture, heroImage, unitImages } from '../src/viewer/icons.ts';
import type { ItemEffect } from '../src/viewer/itemCard.ts';
import { killDescription, labelFor, sourceLabel, transactionLabel } from '../src/viewer/labels.ts';
import { investmentFill, shopItem } from '../src/viewer/shop.ts';
import { itemEffects } from './itemEffects.mjs';

export function checkReplayIcons(replay: Replay) {
  if (replay.matchId !== '149213230' && replay.matchId !== '147726071') return;
  const items = new Set(replay.heroes.flatMap(h => h.stats?.flatMap(row => row.items) ?? []));
  const effects = new Set(replayEffects(replay).map(effect => effect.ability));
  // Every gun draws the bullet.
  const sources = new Set(replay.incoming?.flatMap(hit => hit.ability && !isGun(hit.ability) ? [hit.ability] : []));
  assert.equal(items.size, replay.matchId === '149213230' ? 45 : 85);
  for (const order of replay.transactions ?? []) items.add(order.item);
  for (const key of [...items, ...effects, ...sources]) {
    assert.ok(Object.hasOwn(assets, key), 'no artwork for ' + key);
  }
}

function checkNames(labels: Record<string, string>) {
  for (const [key, name] of Object.entries({
    upgrade_scrooges_ledger: "Scrooge's Ledger", upgrade_six_geese_a_laying_hatched: 'Six Geese A-Laying (Hatched)',
    citadel_ability_zip_line: 'Knocked off Zipline', citadel_ability_tier2boss_stomp: 'Stomp',
    citadel_weapon_chessmaster_shotgun: "Alekhine's Gun", citadel_weapon_bookworm_set2: "Chapter's End",
    citadel_weapon_sumo_set: 'The Vonnegun', citadel_weapon_shiv_alt: 'Busted Flush',
    ability_deadpack_primary_weapon_charge: 'Chimera Peace Bringer', ability_familiar_primary_weapon_bubblegun: 'Long Night',
    upgrade_endurance: 'Extra Regen',
  })) assert.equal(labels[key], name);
  for (const key of Object.keys(unitIcons)) if (key.startsWith('neutral_')) assert.ok(labels[key], 'no name for ' + key);

  for (const [name, gun, alt] of [['citadel_weapon_shiv_set', true, false], ['citadel_weapon_shiv_alt', true, true],
    ['citadel_weapon_viscous_set_2', true, true], ['citadel_weapon_bookworm_set2', true, false],
    ['ability_familiar_primary_weapon_bubblegun', true, false], ['ability_familiar_alt_weapon', true, true],
    ['ability_deadpack_primary_weapon_charge', true, false], ['upgrade_weapon_backstabber', false, false],
    ['ability_priest_weaponswap', false, false]] as const) {
    assert.equal(isGun(name), gun, name);
    if (gun) assert.equal(isAltGun(name), alt, name);
  }

  for (const [source, name] of [
    [{ kind: 'Gun damage' }, 'Gun Damage'], [{ kind: 'Alt gun damage' }, 'Alt Gun Damage'], [{ kind: 'Ability' }, 'Ability Damage'],
    [{ kind: 'Gun damage', ability: 'citadel_weapon_priest_crossbow' }, 'Ira Domini'],
    [{ kind: 'Trooper' }, 'Trooper'], [{ kind: 'Medic trooper' }, 'Medic Trooper'], [{ kind: 'Melee trooper' }, 'Melee Trooper'],
    [{ kind: 'Neutral', npc: 'neutral_theater_strong' }, 'Stage Hand III'], [{ kind: 'Neutral' }, 'Haunt'],
    [{ kind: 'Sinner’s Sacrifice' }, "Sinner's Sacrifice"], [{ kind: 'Guardian', npc: 'npc_boss_tier1' }, 'T1 Guardian'],
    [{ kind: 'Walker', npc: 'npc_boss_tier2' }, 'T2 Walker'], [{ kind: 'Base Guardian' }, 'Shrine Guardians'],
    [{ kind: 'Patron', npc: 'npc_boss_tier3' }, 'Hidden King'], [{ kind: 'Patron', npc: 'alt_npc_boss_tier3' }, 'Archmother'],
    [{ kind: 'Mid Boss' }, 'Temple Guardian'], [{ kind: 'Base Defense' }, 'Gun Damage'], [{ kind: 'Zap' }, 'Zap'],
    [{ kind: 'Melee' }, 'Melee'], [{ kind: 'Melee damage' }, 'Melee Damage'], [{ kind: 'Damage' }, 'Damage'],
    [{ kind: 'Environmental damage' }, 'Environmental Damage'], [{ kind: 'Poison damage' }, 'Poison Damage'],
  ] as const) assert.equal(sourceLabel(source, labels), name);
}

function checkShop(items: string[]) {
  for (const item of items) assert.ok(shopItem(item), 'no kind for ' + item);
  assert.deepEqual(shopItem('upgrade_endurance'), { kind: 'vitality', tier: 1, cost: 800 });
  assert.deepEqual(shopItem('upgrade_scrooges_ledger'), { kind: 'weapon', tier: 3, cost: 0 }, 'the Christmas broker is not an investment');
  assert.equal(investmentFill([], 'weapon'), 0);
  assert.equal(investmentFill(['upgrade_endurance'], 'weapon'), 0);
  assert.equal(investmentFill(['upgrade_endurance'], 'vitality'), 7);
  const all = items.filter(item => shopItem(item)!.kind === 'spirit');
  assert.equal(investmentFill(all, 'spirit'), 100);
  // 4,000 souls are halfway from the 3,200 to the 4,800 step.
  assert.equal(investmentFill(Array(5).fill('upgrade_endurance'), 'vitality'), 34.5);
}

function checkItemEffects(items: string[], catalog: Record<string, ItemEffect[]>) {
  assert.deepEqual(Object.keys(catalog).sort(), [...items].sort());
  for (const [item, rows] of Object.entries(catalog)) {
    assert.ok(rows.length && rows.filter(row => row.cooldown).length <= 1, item);
    for (const { kind, text, stats, cooldown } of rows) {
      assert.ok(['Innate', 'Passive', 'Active'].includes(kind), item);
      assert.ok(stats.length || text || cooldown, item);
      assert.doesNotMatch(text ?? '', /[{}<>]|undefined|NaN|\dmm\b/, item);
      for (const [amount, label] of stats) {
        assert.match(amount, /^[+-]?\d/, item);
        assert.ok(label && !/[{}<>]|undefined|NaN|\dmm\b/.test(amount + label), item);
      }
    }
  }
  const [base, passive] = catalog.upgrade_pristine_emblem;
  assert.deepEqual(base.stats, [['+60%', 'Bullet Velocity'], ['+8%', 'Weapon Damage'], ['+7', 'Spirit Power']]);
  assert.match(passive.text!, /above 50% health/);
  assert.deepEqual(passive.stats, [['+25%', 'Weapon Damage']]);
  assert.ok(catalog.upgrade_magic_reach[0].stats.some(([, label]) => label === 'Imbued Ability Range'));
  assert.equal(catalog.upgrade_grit[1].cooldown, 60);
  assert.match(catalog.upgrade_restorative_locket[1].text!, /32m /);
  const sample = {
    m_mapAbilityProperties: {
      AbilityCooldown: { m_strValue: 20 }, StunDuration: { m_strValue: '0.5' },
      Speed: { m_strValue: '-0.7m', m_strLocTokenOverride: '#Move' },
    },
    m_vecTooltipSectionInfo: [{ m_eAbilitySectionType: 'EArea_Active', m_vecSectionAttributes: [{
      m_vecImportantAbilityProperties: [{ m_strImportantProperty: 'StatusEffectStun', m_strStatusEffectValue: 'StunDuration' }],
      m_vecAbilityProperties: ['Speed', 'Missing', 'AbilityCooldown'],
    }] }],
  };
  const strings = new Map([['move_label', 'Move Speed'], ['move_postfix', ' m'], ['move_prefix', '{s:sign}'],
    ['stunduration_label', 'Stun Duration'], ['stunduration_postfix', 's']]);
  assert.deepEqual(itemEffects(sample, strings), [{ kind: 'Active', cooldown: 20, text: undefined,
    stats: [['0.5s', 'Stun Duration'], ['-0.7m/s', 'Move Speed']] }]);
}

export async function checkIcons() {
  const data = (file: string) => JSON.parse(readFileSync('public/game/' + file + '.json', 'utf8'));
  const heroes: Record<string, { abilities: string[] }> = data('heroes');
  const ids = new Set([...Object.keys(HERO_NAMES), ...Object.keys(heroes)].map(Number));
  const abilities = new Set(Object.values(heroes).flatMap((hero) => hero.abilities));
  const labels = data('abilities');
  const describe = (index: number) => ['Shiv', 'Paige', 'Billy'][index] ?? 'The map';
  assert.equal(killDescription({ tick: 0, killer: -1, victim: 1 }, describe), 'The map killed Paige');
  assert.equal(killDescription({ tick: 1, killer: 1, victim: 0, assisters: [2], gold: 411, firstBlood: true }, describe),
    'First Blood \u00b7 Paige killed Shiv \u00b7 Assisted by Billy \u00b7 +411 souls');
  const order = { tick: 3, hero: 0, item: 'upgrade_missing_item', quickbuy: true, sell: false };
  assert.equal(transactionLabel(order), 'Quick Buy \u00b7 missing item');
  assert.equal(transactionLabel({ ...order, sell: true, delta: 400 }), 'Sold \u00b7 missing item \u00b7 +400 souls');
  assert.equal(transactionLabel({ ...order, sell: true, delta: 400 }, false), 'Sold \u00b7 +400 souls');
  assert.equal(transactionLabel({ ...order, delta: -800 }, false), 'Quick Buy \u00b7 -800 souls');
  const items = Object.keys(labels).filter(key => key.startsWith('upgrade_'));
  checkNames(labels);
  checkShop(items);
  checkItemEffects(items, data('itemEffects'));
  const files = new Set(readdirSync('public/game/icons', { recursive: true, encoding: 'utf8' })
    .map(path => path.replaceAll('\\', '/')).filter(path => path.endsWith('.webp')));
  const paths = new Set([...Object.values(assets), ...Object.values(unitIcons), ...[...files].filter(p => p.startsWith('hud/')).map(p => p.slice(0, -5))]);

  assert.equal(labelFor('synth_plasma_flux_trigger', labels), 'Flying Cloak (Trigger)');
  assert.equal(labelFor('citadel_ability_fissure_wall_cancel', labels), 'Spectral Wall (Cancel)');
  assert.equal(labelFor('ability_artist_rollingprojectile_trigger', labels), 'Flow State (Trigger)');
  assert.equal(labelFor('ability_artist_bamboogrove_trigger', labels), 'Abstract Landscape (Trigger)');
  assert.equal(labelFor('ability_familiar_attach_trigger', labels), 'Hop To Ally', 'prefer the named alternate ability');
  assert.equal(labelFor('ability_unknown_trigger', labels), 'unknown trigger');

  for (const path of paths) {
    assert.ok(files.has(path + '.webp'), 'missing or incorrectly cased ' + path);
    const rgba = await sharp('public/game/icons/' + path + '.webp').resize(24, 24).ensureAlpha().raw().toBuffer();
    assert.ok(rgba.some((v, i) => i % 4 === 3 && v > 16), 'empty icon ' + path);
  }

  const plate = await sharp('public/game/icons/map/plate.webp').stats();
  assert.equal(plate.channels[3].max, 255, 'the plate masks the whole minimap, so it must be opaque');

  const previous = globalThis.Image;
  Object.assign(globalThis, { Image: class {} });
  try {
    const unknown = 'game/icons/hud/unknown.webp';
    const noArt = new Set(['ability_druid_sprout', ...heroes[83].abilities]);
    for (const file of files) {
      const top = file.match(/^heroes\/(\d+)_top\.webp$/);
      if (top) assert.equal(heroImage(Number(top[1]), '', 'top').src, 'game/icons/' + file);
    }
    for (const id of ids) {
      if (![56, 57, 82].includes(id)) {
        assert.notEqual(heroImage(id).src, unknown, 'portrait ' + id);
        assert.notEqual(heroImage(id, '', true).src, unknown, 'minimap ' + id);
      }
    }
    for (const name of abilities) {
      if (!noArt.has(name)) assert.notEqual(abilityImage(name, '').src, unknown, name);
    }
    for (const key of items) {
      const icon = abilityImage(key, '');
      assert.notEqual(icon.src, unknown, key);
      assert.equal(damageImage('Ability', key).src, icon.src);
    }
    assert.equal(abilityImage('upgrade_endurance', '').src, 'game/icons/items/vitality/upgrade_endurance.webp');
    assert.notEqual(abilityImage('upgrade_grit', '').src, abilityImage('ability_priest_stackingdefense', '').src);
    assert.equal(abilityImage('missing_trigger', '', 'ability_afterburn').src, abilityImage('ability_afterburn', '').src);
    assert.equal(damageImage('Ability', 'mirage_fire_beetles').src, 'game/icons/abilities/mirage_fire_beetles.webp');
    assert.equal(damageImage('Neutral', 'neutral_underground_normal').src, 'game/icons/npcs/neutral_underground_normal.webp');
    assert.equal(damageImage('Sinner’s Sacrifice').src, 'game/icons/hud/vault.webp');
    assert.equal(damageImage('Ability', 'citadel_ability_zip_line').src, 'game/icons/hud/zipline.webp');
    const unit = unitImages();
    assert.equal(unit({ kind: 'Chess Piece' }), undefined);
    for (const [kind, ability] of [['Chess Piece', 'ability_chessmaster_throwbishop'],
      ['Chess Piece', 'ability_chessmaster_queen'], ['Slide Trap', 'ability_priest_beartrap'],
      ['Sentry', 'citadel_ability_shieldedsentry']] as const) {
      const target = { kind, ability: kind === 'Chess Piece' ? ability : undefined };
      assert.equal(unit(target)?.src, abilityImage(ability, '').src);
      assert.equal(unit(target), unit(target));
    }
    assert.equal(abilityImage('__proto__', '').src, unknown);
    assert.equal(heroImage(68, '', 'top').src, heroImage(68).src, 'missing optional top portrait');
    const top = heroImage(19, 'Shiv', 'top');
    assert.equal(top.src, 'game/icons/heroes/19_top.webp');
    top.onerror!(new Event('error'));
    assert.equal(top.src, 'game/icons/heroes/19.webp');
    assert.equal(top.alt, 'Shiv');
    top.onerror!(new Event('error'));
    assert.equal(top.src, unknown);
    assert.equal(top.onerror, null);
    for (const kind of ['Trooper', 'Medic trooper', 'Gun damage', 'Melee', 'Ability'] as const) {
      assert.notEqual(damageImage(kind).src, unknown);
    }
    for (const kind of ['Zap', 'Damage', 'Melee damage', 'Environmental damage', 'Poison damage'] as const) assert.ok(!hasPicture(kind));
    const image = heroImage(3, 'Vindicta');
    assert.equal(image.src, 'game/icons/heroes/3.webp');
    image.onerror!(new Event('error'));
    assert.equal(image.src, unknown);
    assert.equal(image.onerror, null);
    assert.equal(image.alt, 'Vindicta');
  } finally {
    if (previous) globalThis.Image = previous;
    else Reflect.deleteProperty(globalThis, 'Image');
  }
  console.log(paths.size, 'decoded HUD images,', items.length, 'items and', abilities.size, 'signature keys checked');
}

if (import.meta.main) await checkIcons();
