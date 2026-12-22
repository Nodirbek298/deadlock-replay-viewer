import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import sharp from 'sharp';

import { HERO_NAMES } from '../src/replay/heroNames.ts';
import unitIcons from '../src/replay/unitIcons.json' with { type: 'json' };
import assets from '../src/viewer/iconAssets.json' with { type: 'json' };
import { abilityImage, damageImage, heroImage } from '../src/viewer/icons.ts';
import { labelFor } from '../src/viewer/labels.ts';

export async function checkIcons() {
  const data = (file: string) => JSON.parse(readFileSync('public/game/' + file + '.json', 'utf8'));
  const heroes: Record<string, { abilities: string[] }> = data('heroes');
  const ids = new Set([...Object.keys(HERO_NAMES), ...Object.keys(heroes)].map(Number));
  const abilities = new Set(Object.values(heroes).flatMap((hero) => hero.abilities));
  const labels = data('abilities');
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
    assert.equal(abilityImage('__proto__', '').src, unknown);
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
