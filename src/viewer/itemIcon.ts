// The viewer has item names but no item artwork. These marks describe the name, not an inferred shop tier.
const symbols: [RegExp, string, string][] = [
  [/lifesteal|leech|siphon|vampir/i, '#984337', 'M12 1C11 6 4 11 4 15a8 8 0 0 0 16 0c0-4-7-9-8-14M7 14q1 4 6 6-7 0-6-6'],
  [/health|heal|restor|regen/i, '#287758', 'M9 2h6v7h7v6h-7v7H9v-7H2V9h7Z'],
  [/shield|barrier|resilien|kevlar|armor|vest|skin|fortitude/i, '#34775e', 'M12 1l10 4-2 10-8 8-8-8L2 5Zm0 4v13l5-5 1-6Z'],
  [/stamina|speed|sprint|boot|dash|leap|jump|walker|wing|slipper/i, '#356e57', 'M2 3l16 6 4 8-6 5 1-5-9-2-2-3 8 1L4 8Z'],
  [/charge|capacitor|electric|surge|tesla|lightning/i, '#754884', 'M13 1h8l-7 9h6L5 24l4-11H3Z'],
  [/reload|duration|cooldown/i, '#6c5189', 'M6 6a9 9 0 1 0 13 1l-2 3a6 6 0 1 1-9-1l3 3V3ZM12 9v6h5l-3-2V9Z'],
  [/head|range|point|sharp|sight|target|scope/i, '#91511d', 'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20m0 3a7 7 0 1 1 0 14 7 7 0 1 1 0-14M9 12l3-3 3 3-3 3Z'],
  [/round|ammo|magazine|bullet|weapon|shot|cannon|magnum/i, '#a25c25', 'M2 17V7l2-4 3 4v10Zm7 0V6l3-5 3 5v11Zm8 0V7l3-4 2 4v10ZM2 19h20v3H2Z'],
  [/punch|melee|fist|knuckle|gauntlet|strike/i, '#98452b', 'M2 6h4v6h1V4h4v7h1V3h4v8h1V5h4v9l-5 8H7l-5-7Z'],
  [/burst|explosion|blast|shred|impact|rend/i, '#814284', 'M12 0l2 8 7-5-4 7 7 2-8 3 3 7-7-5-4 7v-8l-8 2 6-6-5-7 8 4Z'],
  [/spirit|mystic|magic|hex|spell|aura|enchant/i, '#70458b', 'M12 0l3 8 8 4-8 3-3 9-3-9-8-3 8-4Zm0 7-3 5 3 5 3-5Z'],
];

export function itemIcon(title: string) {
  const symbol = symbols.find(([pattern]) => pattern.test(title));
  if (!symbol) return;
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(icon.namespaceURI!, 'path');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  path.setAttribute('fill-rule', 'evenodd');
  path.setAttribute('fill', symbol[1]);
  path.setAttribute('d', symbol[2]);
  icon.append(path);
  return icon;
}
