import type { ActiveEffect, IncomingDamage, ItemTransaction, Kill } from '../replay/types.ts';

let names: Record<string, string> = {};

export const labelsReady = fetch('game/abilities.json')
  .then(response => response.ok ? response.json() : {})
  .then(data => { if (data) names = data; })
  .catch(() => {});

export function killDescription(kill: Kill, describe: (index: number) => string) {
  const { killer, victim, assisters, ability, gold, firstBlood } = kill;
  const parts = [describe(killer) + ' killed ' + describe(victim)];
  if (firstBlood) parts.unshift('First Blood');
  if (ability) parts.push(labelFor(ability));
  if (assisters?.length) parts.push('Assisted by ' + assisters.map(describe).join(', '));
  if (gold) parts.push('+' + gold + ' souls');
  return parts.join(' \u00b7 ');
}

export function transactionLabel({ item, sell, quickbuy, delta }: ItemTransaction, includeName = true) {
  const action = sell ? 'Sold' : quickbuy ? 'Quick Buy' : 'Bought';
  const change = delta === undefined ? '' : ' · ' + (delta > 0 ? '+' : '') + delta + ' souls';
  return action + (includeName ? ' · ' + labelFor(item) : '') + change;
}

export function effectTimer(ticks: number, tickRate: number, stacks?: number) {
  const left = ticks > 0 ? (Math.ceil(10 * ticks / tickRate) / 10).toFixed(1) + 's' : '';
  return stacks ? '×' + stacks + (left ? ' · ' + left : '') : left;
}

export function effectLabel(effect: ActiveEffect) {
  const name = labelFor(effect.ability);
  if (effect.phase === 'warning') return name + ' (Warning)';
  if (effect.phase === 'immobilized') return name + ' (Immobilized)';
  return 'pulses' in effect ? name + ' Area' : name;
}

/** What the damage report calls a source. */
export function sourceLabel({ kind, ability, npc = kind }: Pick<IncomingDamage, 'kind' | 'ability' | 'npc'>, catalog = names) {
  return labelFor(ability ?? (Object.hasOwn(catalog, npc) ? npc : kind), catalog);
}

export function labelFor(key: string, catalog = names) {
  if (Object.hasOwn(catalog, key)) return catalog[key];
  const variant = key.match(/^(.+)_(trigger|cancel)$/);
  if (variant && Object.hasOwn(catalog, variant[1])) {
    return catalog[variant[1]] + (variant[2] === 'trigger' ? ' (Trigger)' : ' (Cancel)');
  }
  return key.replace(/^(citadel_)?(ability|upgrade)_/, '').replaceAll('_', ' ');
}
