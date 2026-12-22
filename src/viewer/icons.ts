import type { IncomingDamage } from '../replay/types.ts';
import { itemMark } from './itemIcon.ts';

const portraits: Record<number, string> = {
  16: 'M3 3l6 4h6l6-4v11l-3 5-6 3-6-3-3-5Zm3 8q1 5 5 4-1-4-5-4m12 0q-4 0-5 4 4 1 5-4m-8 6 2 2 2-2Z',
  21: 'M3 4l8 9-4 7 5-3 5 3-4-7 8-9-3 9 4 2-10 8L2 15l4-2ZM9 7l3-6 3 6-3 4Z',
  38: 'M1 9l5-1 1-6 5 2 5-2 1 6 5 1-6 3H7Zm5 4 6 3 6-3v6l-6 4-6-4Z',
  39: 'M2 4l6 5 4-7 4 7 6-5-3 12H5Zm3 14h14v3H5Z',
  49: 'M12 1 2 6v7l5 9h3l-2-9-3-3 5 1 2 7 2-7 5-1-3 3-2 9h3l5-9V6Z',
  51: 'M3 3h18l2 7H1Zm7 8h4v11h-4Zm-6 3 4 7-7-5Zm16 0-4 7 7-5Z',
  54: 'M7 4l14-3v15a4 4 0 1 1-3-4V7l-8 2v10a4 4 0 1 1-3-4Z',
  56: 'M11 6a8 8 0 1 0 6 5l2-3-5-4ZM6 16q0-6 6-6-3 2-6 6M18 1l2 2 3-1-1 3 1 2-4-1Z',
  57: 'M12 1 2 5l2 11 8 7 8-7 2-11Zm0 4 6 2-1 7-5 5Z',
  70: 'M1 3l9 5 2-4 2 4 9-5-3 7-5 2-3 6-3-6-5-2Zm4 10 5 3 2 4 2-4 5-3-2 6-5 4-5-4Z',
  71: 'M11 20C2 17 2 4 10 3l4 3H9q-6 5 2 14M13 20C22 17 22 4 14 3l-4 3h5q6 5-2 14M9 12l3-4 3 4-3 4Z',
  73: 'M2 3l4 5V2l3 8 3-7 3 7 3-8v6l4-5-2 9-8 11-8-11Zm4 8 4 6v-4Zm12 0-4 2v4Z',
  74: 'M12 1l3 8 8 3-8 3-3 8-3-8-8-3 8-3Zm0 6-2 5 2 5 2-5ZM4 4l5 2-3 3Zm16 0-2 5-3-3ZM4 20l2-5 3 3Zm16 0-5-2 3-3Z',
  75: 'M12 22C9 17 1 13 2 8q2-8 10-2 8-6 10 2 1 5-10 14Zm0-15-3 5 3 5 3-5Z',
  82: 'M2 4q10 4 20 0l-2 11q-8 15-16 0Zm3 5q2 5 6 2Zm14 0-6 2q4 3 6-2m-11 6q4 7 8 0-4 2-8 0',
};

const abilities: Record<string, string> = {
  ability_afterburn: 'M12 1q2 6-4 10L6 6Q-3 19 11 23q-5-5 2-10-1 5 3 5l1-4q2 4-2 9 10-4 5-16l-3 3Z',
  citadel_ability_hornet_leap: 'M2 4q6 0 9 7L9 20l-2-5H4l3-2-5-2 4-1Zm20 0q-6 0-9 7l2 9 2-5h3l-3-2 5-2-4-1ZM9 6l3-5 3 5-3 2Z',
  citadel_ability_bull_leap: 'M9 1h6v7h4l-7 8-7-8h4ZM1 11l9 6-4 1 1 4-6-6 4 1Zm22 0-9 6 4 1-1 4 6-6-4 1Z',
  citadel_ability_psychic_lift: 'M12 1l6 6-6 6-6-6Zm0 3L9 7h6ZM1 8l6 7 5 1 5-1 6-7-3 10-8 5-8-5Z',
  citadel_ability_nikuman: 'M3 12a9 9 0 0 1 18 0l-3-2a6 6 0 0 0-12 0Zm7-3h4v4h4v4h-4v4h-4v-4H6v-4h4Z',
  ability_ice_grenade: 'M9 2h9l-1 3h-3v2a8 8 0 1 1-5 0Zm1 7v4l-4-2v3l3 1-3 2v2l4-2v4h2v-4l4 2v-2l-3-2 3-1v-3l-4 2V9Z',
  ability_icepath: 'M3 22Q18 16 9 9 3 5 14 1q-4 4 1 7 13 7 2 14ZM2 8l4 3-1 7Zm19-6-1 7-3-3Z',
  ability_sleep_dagger: 'M1 2h10L6 8h4v2H1l5-6H1Zm21-1-2 9-8 6-3-3Zm-17 12 2-2 8 8-2 2-3-3-5 5-3-3 5-5Z',
  ability_lash_flog: 'M2 19Q1 9 16 10q6 0 3-4-6-5-12 2Q10 0 18 2q8 2 4 10-2 3-12 2Zm7-2h9l-7 5Z',
  mirage_fire_beetles: 'M8 7l-4-6 6 3h4l6-3-4 6Zm3 2v13l-5-3-3 3 1-6-3-3 4-1-2-5 5 2Zm2 0v13l5-3 3 3-1-6 3-3-4-1 2-5-5 2Z',
  citadel_ability_vandal_surge: 'M2 6h7l-4 5H1Zm11-5h8l-7 9h6L5 23l5-11H6ZM2 14h5l-3 5H1Z',
  ability_boho_ability02: 'M12 1q8 7 0 14Q4 8 12 1M2 8q9 4 9 13Q1 19 2 8m20 0q-9 4-9 13 10-2 9-13',
  ability_boho_ability03: 'M12 1a11 11 0 1 0 11 11l-5 3q-8 6-11-3Q5 5 12 1m3 1 2 4 5 1-4 3v4l-4-3-5 1 3-4-1-4 4 1Z',
  ability_swan_ult: 'M3 7q5-9 12-3 3 4-3 9 6 0 10-8 2 17-11 16Q1 19 9 11q7-7-1-5l-2 3H1Z',
  ability_druid_leech_seed: 'M12 22Q-6 16 8 1l2 9 4-4q1 9-2 16m3-1q0-13 8-14-1 12-8 14',
  ability_druid_helicopter_seeds: 'M11 9Q9 0 1 4q2 7 10 5m2 0q10 1 10-6-9-2-10 6m-5 3q4-3 8 0l-4 10Z',
  ability_druid_sprout: 'M2 7q9 0 9 7h1Q12 2 23 2q0 10-9 11l-1 5 8 2v2H3v-2l8-2v-2Q3 16 2 7Z',
  ability_druid_ult: 'M12 1 3 9h4l-6 7h9l-1 3-6 3h18l-6-3-1-3h9l-6-7h4Z',
  ability_graf_ability01: 'M2 2h8l5 6-5 6H2l6-6Zm9 20 6-7-3-3 4-5 5 8-6 7Z',
  ability_graf_ability02: 'M2 5l7-4 6 5-7 6Zm9 8 6-5 6 5-6 5ZM2 19l6-5 6 6-6 3Z',
  ability_graf_ability03: 'M12 1 1 20h22Zm0 6 6 10H6Zm0 5-2 4h4Z',
  ability_graf_ult: 'M12 1 1 12l11 11 11-11Zm0 4 7 7-7 7-7-7Zm0 3 4 4-4 4-4-4Z',
  ability_fortuna_ability01: 'M6 2h13v20H6Zm6 3-4 7 4 7 5-7Z',
  ability_fortuna_ability02: 'M3 3h18v18H3Zm2 2v4h4V5Zm10 10v4h4v-4Zm-5-5v4h4v-4ZM5 15v4h4v-4ZM15 5v4h4V5Z',
  ability_testhero_stanceswitch_gunslinger: 'M1 4h22v6H11v4H8l-2 7H1l3-11H1Zm6 6v2h2v-2Z',
  ability_testhero_stanceswitch_swordsman: 'M22 2l-2 8-9 6-3-3 6-9ZM3 12l2-2 9 9-2 2-3-3-5 5-3-3 5-5Z',
  ability_testhero_stanceswitch_archer: 'M2 2q21 0 20 20l-8-6 5 1Q17 8 7 5l1 5ZM2 20 13 9l2 2L4 22Z',
  ability_testhero_stanceswitch_spaceman: 'M4 13Q9 2 22 2q0 12-11 18l-1-6Zm12-7-3 3 3 3 3-3ZM2 22l2-6 4 3Z',
};

const mask = 'M3 4l9-3 9 3-1 11-8 8-8-8Zm3 4 2 5 3-1Zm12 0-5 4 3 1Z';
const spark = 'M12 1l3 8 8 3-8 3-3 8-3-8-8-3 8-3Z';

function glyph(path: string, color = '#fff5da', background = '') {
  const backdrop = background ? '<circle cx="12" cy="12" r="12" fill="' + background + '"/>' : '';
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 24 24">' +
    backdrop + '<path fill="' + color + '" fill-rule="evenodd" d="' + path + '"/></svg>';
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}

function image(src: string, alt: string, fallback?: string) {
  const icon = new Image();
  icon.alt = alt;
  if (fallback) icon.onerror = () => {
    icon.onerror = null;
    icon.src = fallback;
  };
  icon.src = src;
  return icon;
}

const unknownHero = glyph(mask, '#e6d3b2', '#30272c');
const unknownAbility = glyph(spark);

export function heroImage(id: number, alt = '') {
  if (portraits[id]) return image(glyph(portraits[id], '#ffe4b4', '#32202e'), alt);
  const icon = image('game/icons/heroes/' + id + (id === 3 ? '_top' : '') + '.webp', alt, unknownHero);
  if (id === 3 && icon.style) {
    icon.style.objectFit = 'cover';
    icon.style.objectPosition = 'top';
    icon.style.borderRadius = '50%';
  }
  return icon;
}

const slotMarks = [
  'M12 1 22 12 12 23 2 12Zm0 6-4 5 4 5 4-5Z',
  'M12 1 22 10 19 13 12 7 5 13 2 10Zm0 10 10 9-3 3-7-6-7 6-3-3Z',
  'M12 1 16 9 12 17 8 9ZM1 9l8 5v8L1 17Zm22 0-8 5v8l8-5Z',
  'M12 1 16 8 23 12 16 16 12 23 8 16 1 12 8 8Zm0 6-5 5 5 5 5-5Z',
];

export function abilityImage(name: string, alt: string, unlistedSlot?: number) {
  if (Object.hasOwn(abilities, name)) return image(glyph(abilities[name]), alt);
  if (unlistedSlot !== undefined) return image(glyph(slotMarks[unlistedSlot]), alt);
  return image('game/icons/abilities/' + encodeURIComponent(name) + '.webp', alt, unknownAbility);
}

export function damageImage(kind: IncomingDamage['kind'], item?: string) {
  if (item || kind === 'Melee') return image(glyph(itemMark(item ?? kind).mark), '');
  if (kind === 'Medic trooper') return image(glyph('M6 3l6 2 6-2v12l4 3v4H2v-4l4-3Zm5 4v3H8v2h3v3h2v-3h3v-2h-3V7Z', '#a4e8bf'), '');
  if (kind === 'Trooper') return image(glyph('M6 3l6 2 6-2v12l4 3v4H2v-4l4-3Zm2 5v4l3 1v-3Zm8 0-3 2v3l3-1Z', '#ffb36b'), '');
  return image(glyph('M3 21v-3h2V9H3V3h4v3h3V3h4v3h3V3h4v6h-2v9h2v3h-7v-6h-4v6Z', '#d5bea1'), '');
}
