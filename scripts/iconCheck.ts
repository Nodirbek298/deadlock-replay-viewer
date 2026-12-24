import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import sharp from 'sharp';

import { replayEffects } from '../src/replay/timeline.ts';
import type { Replay } from '../src/replay/types.ts';
import { HERO_NAMES } from '../src/replay/heroNames.ts';
import unitIcons from '../src/replay/unitIcons.json' with { type: 'json' };
import assets from '../src/viewer/iconAssets.json' with { type: 'json' };
import { abilityImage, damageImage, heroImage, unitImages } from '../src/viewer/icons.ts';
import { killDescription, labelFor, transactionLabel } from '../src/viewer/labels.ts';

export function checkReplayIcons(replay: Replay) {
  if (replay.matchId !== '149213230' && replay.matchId !== '147726071') return;
  const items = new Set(replay.heroes.flatMap(h => h.stats?.flatMap(row => row.items) ?? []));
  const effects = new Set(replayEffects(replay).map(effect => effect.ability));
  const sources = new Set(replay.incoming?.flatMap(hit => hit.ability ? [hit.ability] : []));
  assert.equal(items.size, replay.matchId === '149213230' ? 45 : 85);
  for (const order of replay.transactions ?? []) items.add(order.item);
  for (const key of [...items, ...effects, ...sources]) {
    assert.ok(Object.hasOwn(assets, key), 'no artwork for ' + key);
  }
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
  const items = Object.keys(labels).filter(key => key.startsWith('upgrade_'));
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
