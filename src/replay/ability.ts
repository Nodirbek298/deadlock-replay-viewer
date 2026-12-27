// Source 2 subclass IDs use MurmurHash2 on lowercase ASCII names.
export function abilityId(name: string) {
  const m = 0x5bd1e995;
  let h = 0x31415926 ^ name.length;
  let i = 0;
  for (; i + 4 <= name.length; i += 4) {
    const word = name.charCodeAt(i) | name.charCodeAt(i + 1) << 8 | name.charCodeAt(i + 2) << 16 | name.charCodeAt(i + 3) << 24;
    const k = Math.imul(word, m);
    h = Math.imul(h, m) ^ Math.imul(k ^ (k >>> 24), m);
  }
  if (i < name.length) {
    for (let j = i; j < name.length; j++) h ^= name.charCodeAt(j) << (8 * (j - i));
    h = Math.imul(h, m);
  }
  h = Math.imul(h ^ (h >>> 13), m);
  return (h ^ (h >>> 15)) >>> 0;
}

export function isGun(name: string) {
  return /^(citadel_)?weapon_|^ability_\w+_(primary|alt)_weapon/.test(name);
}

/** Whether a gun is the second weapon or alternate fire of its hero. */
export function isAltGun(name: string) {
  return /_alt(_weapon)?$|_set_2$/.test(name);
}

export function abilityIndex(names: Iterable<string>) {
  const index = new Map<number, string>();
  for (const raw of names) {
    if (!/^\w+$/.test(raw)) continue;
    const name = raw.toLowerCase();
    const id = abilityId(name);
    index.set(id, (index.get(id) ?? name) === name ? name : '');
  }
  return index;
}
