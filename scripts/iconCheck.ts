import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import sharp from 'sharp';

import { HERO_NAMES } from '../src/replay/heroNames.ts';
import { abilityImage, damageImage, heroImage } from '../src/viewer/icons.ts';
import { itemBadge, itemMark } from '../src/viewer/itemIcon.ts';

export async function checkIcons() {
  const data = (file: string) => JSON.parse(readFileSync('public/game/' + file + '.json', 'utf8'));
  const heroes: Record<string, { abilities: string[] }> = data('heroes');
  const labels: Record<string, string> = data('abilities');
  const ids = new Set([...Object.keys(HERO_NAMES), ...Object.keys(heroes)].map(Number));
  const abilities = new Set(Object.values(heroes).flatMap((hero) => hero.abilities));
  const items = Object.entries(labels).filter(([key]) => key.startsWith('upgrade_'));
  const files = new Set(['abilities', 'heroes'].flatMap((dir) =>
    readdirSync('public/game/icons/' + dir).map((name) => 'game/icons/' + dir + '/' + name)));
  const vectors = new Set<string>();
  const check = (icon: HTMLImageElement, key: string) => {
    if (icon.src.startsWith('data:image/svg+xml,')) {
      const svg = decodeURIComponent(icon.src.split(',')[1]);
      assert.ok(!vectors.has(svg), 'duplicate symbol for ' + key);
      vectors.add(svg);
    } else assert.ok(files.has(icon.src), 'missing or incorrectly cased ' + icon.src);
  };
  const previous = globalThis.Image;
  Object.assign(globalThis, { Image: class { style = {}; } });
  try {
    for (const id of ids) check(heroImage(id), String(id));
    for (const ability of abilities) check(abilityImage(ability, labels[ability] ?? ability), ability);
    for (let i = 0; i < 4; i++) check(abilityImage('', 'Ability', i), 'slot ' + i);
    for (const kind of ['Trooper', 'Medic trooper', 'Other', 'Melee'] as const) check(damageImage(kind), kind);
    for (const icon of [heroImage(1, 'Hero'), abilityImage('future_ability', 'Ability')]) {
      const alt = icon.alt;
      icon.onerror!(new Event('error'));
      assert.equal(icon.onerror, null);
      assert.equal(icon.alt, alt);
      check(icon, alt);
    }
    const unknown = itemMark('Unknown').mark;
    const marks = new Set<string>();
    const badges = new Map<string, string>();
    for (const [, title] of items) {
      const { mark } = itemMark(title);
      assert.notEqual(mark, unknown, 'unclassified item ' + title);
      const key = mark + itemBadge(title).toUpperCase();
      assert.equal(badges.get(key) ?? title, title, 'indistinguishable item ' + title);
      badges.set(key, title);
      if (marks.has(mark)) continue;
      marks.add(mark);
      const icon = damageImage('Ability', title);
      vectors.add(decodeURIComponent(icon.src.split(',')[1]));
    }
  } finally {
    if (previous) globalThis.Image = previous;
    else Reflect.deleteProperty(globalThis, 'Image');
  }
  for (const svg of vectors) {
    const { channels } = await sharp(Buffer.from(svg)).stats();
    assert.ok(channels[3].max > 0 && channels[0].stdev > 5, 'blank symbol ' + svg);
  }
  console.log(ids.size, 'portraits,', abilities.size, 'abilities,', items.length, 'items and damage symbols ok');
}

if (import.meta.main) await checkIcons();
