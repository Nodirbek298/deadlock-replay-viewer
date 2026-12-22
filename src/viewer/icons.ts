import type { IncomingDamage, UnitTarget } from '../replay/types.ts';
import unitIcons from '../replay/unitIcons.json' with { type: 'json' };
import assets from './iconAssets.json' with { type: 'json' };

const files: Record<string, string> = { ...assets, ...unitIcons };
const unknown = 'hud/unknown';
const resource = (key: string) => Object.hasOwn(files, key) ? files[key] : undefined;

function image(path: string, alt: string) {
  const icon = new Image();
  icon.alt = alt;
  if (path !== unknown) icon.onerror = () => {
    icon.onerror = null;
    icon.src = 'game/icons/' + unknown + '.webp';
  };
  icon.src = 'game/icons/' + path + '.webp';
  return icon;
}

export function heroImage(id: number, alt = '', minimap = false) {
  const portrait = resource('hero_' + id) ?? unknown;
  return image(minimap ? resource('map_' + id) ?? portrait : portrait, alt);
}

export function abilityImage(name: string, alt: string, primary = '') {
  return image(resource(name) ?? resource(primary) ?? unknown, alt);
}

const damageTypes: Record<IncomingDamage['kind'], string> = {
  'Gun damage': 'hud/bullet', Melee: 'hud/melee', Ability: 'hud/spirit',
  Trooper: 'hud/trooper', 'Medic trooper': 'hud/trooper', Other: 'hud/death',
  'Sinner’s Sacrifice': 'hud/vault', Neutral: 'hud/neutral', Guardian: 'hud/guardian',
  'Mid Boss': 'hud/midboss', 'Base Defense': 'hud/turret', Walker: 'hud/walker',
  'Base Guardian': 'hud/base', Patron: 'hud/patron',
};

export function damageImage(kind: IncomingDamage['kind'], key?: string) {
  return image((key && resource(key)) || damageTypes[kind], '');
}

export function unitImages(requestDraw?: () => void) {
  const icons = new Map<string, HTMLImageElement>();
  return ({ kind, npc }: Pick<UnitTarget, 'kind' | 'npc'>) => {
    if (kind === 'Shrine' || kind === 'Chess Piece' || kind === 'Slide Trap') return;
    const key = npc ?? kind;
    let icon = icons.get(key);
    if (!icon) {
      icon = kind === 'Sentry' ? abilityImage('citadel_ability_shieldedsentry', '') : damageImage(kind, npc);
      if (requestDraw) icon.onload = requestDraw;
      icons.set(key, icon);
    }
    return icon;
  };
}
