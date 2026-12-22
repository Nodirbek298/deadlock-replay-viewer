// The viewer has item names but no item artwork. These marks describe the name, not an inferred shop tier.
const symbols: [RegExp, string, string][] = [
  [/endless|infinite|duration extender/i, '#a25c25', 'M12 9C3-1-5 18 6 18q3 0 6-3c9 10 17-9 6-9q-3 0-6 3Zm-2 3q-6-6-6 0t6 0m4 0q6-6 6 0t-6 0'],
  [/hunter|sharp/i, '#9a551c', 'M2 2q21 0 20 20l-8-6 5 1Q17 8 7 5l1 5ZM2 20 13 9l2 2L4 22Z'],
  [/spellbreaker|rebuttal|piercer|shadow strike|fury trance/i, '#914426', 'M22 2l-2 8-9 6-3-3 6-9ZM3 12l2-2 9 9-2 2-3-3-5 5-3-3 5-5Z'],
  [/haunting shot|suppressor|disarming|slowing/i, '#75447e', 'M12 1a11 11 0 1 0 0 22 11 11 0 1 0 0-22ZM5 16A8 8 0 0 1 16 5Zm14-8A8 8 0 0 1 8 19Z'],
  [/rebirth|enduring spirit|spirit sap|healing rite/i, '#377358', 'M3 19Q-1 4 22 2q0 21-16 19l11-12Z'],
  [/boots|fleetfoot|slipper|shadow step/i, '#33725a', 'M4 2h9v9l8 4 1 4H3l-1-6 3-3ZM3 20h19v2H3Z'],
  [/magic carpet|ethereal|warp|mystical piano/i, '#72448c', 'M1 10l8-8 14 10-8 8Zm5 0 9 6 3-3-9-7ZM1 14l13 8-6-1-7-4Z'],
  [/silenc|inhibitor/i, '#694684', 'M2 9h4l7-6v18l-7-6H2Zm14-2 3 3 3-3 2 2-3 3 3 3-2 2-3-3-3 3-2-2 3-3-3-3Z'],
  [/sacrifice|decay|scourge|curse|death|haunt|debuff|exposure/i, '#724387', 'M2 10a10 9 0 1 1 20 0l-1 5-4 2v5h-3v-3h-1v3h-2v-3h-1v3H7v-5l-4-2Zm4-2v6h5v-3Zm12 0-5 3v3h5Z'],
  [/berserk|frenzy|fury|alchemical fire|burn/i, '#a14728', 'M11 1q-1 6-5 10L4 7Q-4 19 10 23q-4-5 3-11-1 5 2 9 12-5 4-15l-2 5Z'],
  [/trophy|emblem|blessing|gift|egg|signet/i, '#90551c', 'M6 2h12v2h5q0 8-7 9l-2 3v3h4v3H6v-3h4v-3l-2-3Q1 12 1 4h5ZM4 6l3 4-1-4Zm16 0h-2l-1 4Z'],
  [/return fire|ricochet/i, '#9b5526', 'M2 10l10-9v6q10 0 10 15-2-8-10-8v5Z'],
  [/expansion|ray|shard|web|vortex/i, '#643b87', 'M12 1 2 7l10 16L22 7Zm0 4L8 8l4 10 4-10Z'],
  [/shadow|stalker|cloak/i, '#603383', 'M16 1A11 11 0 1 0 23 15Q6 21 16 1m3 3 1 3 3 1-3 1-1 4-1-4-3-1 3-1Z'],
  [/\bice|cold|frost|arctic/i, '#326a8a', 'M10 1h4v8l7-4 2 3-8 4 8 4-2 3-7-4v8h-4v-8l-7 4-2-3 8-4-8-4 2-3 7 4Z'],
  [/infuser|concoction/i, '#724086', 'M7 2h10v3h-2v4l7 10-1 3H3l-1-3L9 9V5H7Zm4 3v5l-3 4h8l-3-4V5Z'],
  [/pulse|beam|rescue/i, '#357452', 'M1 11h5l4-10 4 15 2-5h7v3h-5l-5 10L9 10l-1 4H1Z'],
  [/lifesteal|leech|siphon|vampir|blood/i, '#984337', 'M12 1C11 6 4 11 4 15a8 8 0 0 0 16 0c0-4-7-9-8-14M7 14q1 4 6 6-7 0-6-6'],
  [/health|heal|restor|regen/i, '#287758', 'M9 2h6v7h7v6h-7v7H9v-7H2V9h7Z'],
  [/shield|barrier|resilien|kevlar|armor|vest|skin|fortitude|ward|witchmail|grit|toughness|indomitable|juggernaut|colossus|unstoppable/i, '#34775e', 'M12 1l10 4-2 10-8 8-8-8L2 5Zm0 4v13l5-5 1-6Z'],
  [/stamina|recharging rush/i, '#367451', 'M2 7h18v2h3v6h-3v2H2Zm2 2v6h3V9Zm5 0v6h3V9Zm5 0v6h3V9Z'],
  [/swift|speed|sprint|dash|leap|jump|walker|\bwing|aerial|\brush/i, '#356e57', 'M2 3l16 6 4 8-6 5 1-5-9-2-2-3 8 1L4 8Z'],
  [/charge|capacitor|electric|surge|tesla|lightning/i, '#754884', 'M13 1h8l-7 9h6L5 24l4-11H3Z'],
  [/reload|duration|cooldown|refresh/i, '#6c5189', 'M6 6a9 9 0 1 0 13 1l-2 3a6 6 0 1 1-9-1l3 3V3ZM12 9v6h5l-3-2V9Z'],
  [/head|range|point|sight|target|scope|focus|lens/i, '#91511d', 'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20m0 3a7 7 0 1 1 0 14 7 7 0 1 1 0-14M9 12l3-3 3 3-3 3Z'],
  [/round|ammo|magazine|bullet|weapon|shot|cannon|magnum|barrel|missile/i, '#a25c25', 'M2 17V7l2-4 3 4v10Zm7 0V6l3-5 3 5v11Zm8 0V7l3-4 2 4v10ZM2 19h20v3H2Z'],
  [/punch|melee|fist|knuckle|gauntlet|strike|close quarters|combat|knockdown/i, '#98452b', 'M2 6h4v6h1V4h4v7h1V3h4v8h1V5h4v9l-5 8H7l-5-7Z'],
  [/burst|explosion|blast|shred|impact|rend|tankbuster/i, '#814284', 'M12 0l2 8 7-5-4 7 7 2-8 3 3 7-7-5-4 7v-8l-8 2 6-6-5-7 8 4Z'],
  [/spirit|mystic|magic|hex|spell|aura|enchant/i, '#70458b', 'M12 0l3 8 8 4-8 3-3 9-3-9-8-3 8-4Zm0 7-3 5 3 5 3-5Z'],
];

export function itemBadge(title: string) {
  if (title.endsWith(' - Disabled')) return 'OFF';
  return title.match(/\bv\d+$/i)?.[0] ?? title.split(' ').slice(0, 2).map((part) => part[0]).join('');
}

export function itemMark(title: string) {
  const [, color, mark] = symbols.find(([pattern]) => pattern.test(title)) ??
    [null, '#765833', 'M12 1 2 7v10l10 6 10-6V7Zm0 4 6 4v6l-6 4-6-4V9Zm0 3 4 4-4 4-4-4Z'];
  return { color, mark };
}

export function itemIcon(title: string) {
  const { color, mark } = itemMark(title);
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(icon.namespaceURI!, 'path');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  path.setAttribute('fill-rule', 'evenodd');
  path.setAttribute('fill', color);
  path.setAttribute('d', mark);
  icon.append(path);
  return icon;
}
