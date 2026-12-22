let names: Record<string, string> = {};

export const labelsReady = fetch('game/abilities.json')
  .then(response => response.ok ? response.json() : {})
  .then(data => { if (data) names = data; })
  .catch(() => {});

export function labelFor(key: string) {
  return Object.hasOwn(names, key) ? names[key] : key.replace(/^(citadel_)?(ability|upgrade)_/, '').replaceAll('_', ' ');
}
