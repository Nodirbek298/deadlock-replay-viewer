import type { IncomingDamage, UnitTarget } from '../replay/types.ts';
import unitIcons from '../replay/unitIcons.json' with { type: 'json' };
import assets from './iconAssets.json' with { type: 'json' };

const files: Record<string, string> = { ...assets, ...unitIcons };
const unknown = 'hud/unknown';
const resource = (key: string) => Object.hasOwn(files, key) ? files[key] : undefined;

function image(path: string, alt: string, fallback = unknown) {
  const icon = new Image();
  icon.alt = alt;
  function load(key: string, next = unknown) {
    icon.onerror = key === unknown ? null : () => load(next);
    icon.src = 'game/icons/' + key + '.webp';
  }
  load(path, fallback);
  return icon;
}

export function heroImage(id: number, alt = '', variant: boolean | 'top' = false) {
  const portrait = resource('hero_' + id) ?? unknown;
  const art = variant && resource((variant === 'top' ? 'top_' : 'map_') + id);
  return art && art !== portrait ? image(art, alt, portrait) : image(portrait, alt);
}

export function abilityImage(name: string, alt: string, primary = '') {
  return image(resource(name) ?? resource(primary) ?? unknown, alt);
}

const damageTypes: Partial<Record<IncomingDamage['kind'], string>> = {
  'Gun damage': 'hud/bullet', 'Alt gun damage': 'hud/bullet', Melee: 'hud/melee', Ability: 'hud/spirit',
  Trooper: 'hud/trooper', 'Medic trooper': 'hud/trooper', 'Melee trooper': 'hud/trooper',
  'Sinner’s Sacrifice': 'hud/vault', Neutral: 'hud/neutral', Guardian: 'hud/guardian',
  'Mid Boss': 'hud/midboss', 'Base Defense': 'hud/turret', Walker: 'hud/walker',
  'Base Guardian': 'hud/base', Patron: 'hud/patron',
};

/** The game draws no picture for damage it can only name by its type, or for zaps. */
export const hasPicture = (kind: IncomingDamage['kind']) => kind in damageTypes;

export function damageImage(kind: IncomingDamage['kind'], key?: string) {
  return image((key && resource(key)) || (damageTypes[kind] ?? unknown), '');
}

export const hudImage = (name: string) => image('hud/' + name, '');

/** A symbol of the game's minimap. */
export function mapImage(name: string, ready?: () => void) {
  const icon = image('map/' + name, name);
  icon.onerror = null;
  if (ready) icon.decode().then(ready, () => {});
  return icon;
}

export function unitImages(requestDraw?: () => void) {
  const icons = new Map<string, HTMLImageElement>();
  return ({ kind, npc, ability }: Pick<UnitTarget, 'kind' | 'npc' | 'ability'>) => {
    if (kind === 'Shrine') return;
    const key = kind === 'Chess Piece' ? ability : kind === 'Slide Trap' ? 'ability_priest_beartrap'
      : kind === 'Sentry' ? 'citadel_ability_shieldedsentry' : npc ?? kind;
    if (!key) return;
    let icon = icons.get(key);
    if (!icon) {
      if (kind === 'Sentry' || kind === 'Slide Trap' || kind === 'Chess Piece') {
        if (!resource(key)) return;
        icon = abilityImage(key, '');
      } else icon = damageImage(kind, npc);
      if (requestDraw) icon.onload = requestDraw;
      icons.set(key, icon);
    }
    return icon;
  };
}
