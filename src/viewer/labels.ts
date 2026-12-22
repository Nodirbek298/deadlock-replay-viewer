let names: Record<string, string> = {};

export const labelsReady = fetch('game/abilities.json')
  .then(response => response.ok ? response.json() : {})
  .then(data => { if (data) names = data; })
  .catch(() => {});

export function labelFor(key: string, catalog = names) {
  if (Object.hasOwn(catalog, key)) return catalog[key];
  const variant = key.match(/^(.+)_(trigger|cancel)$/);
  if (variant && Object.hasOwn(catalog, variant[1])) {
    return catalog[variant[1]] + (variant[2] === 'trigger' ? ' (Trigger)' : ' (Cancel)');
  }
  return key.replace(/^(citadel_)?(ability|upgrade)_/, '').replaceAll('_', ' ');
}
