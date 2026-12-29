import { formatClock } from '../replay/sample.ts';
import { effectExpiryAt, itemActivityAt, lastAtOrBefore, type ItemHistory } from '../replay/timeline.ts';
import type { ModifierEffect, Replay } from '../replay/types.ts';
import { write } from './frames.ts';
import { abilityImage, heroImage, hudImage } from './icons.ts';
import { effectTimer, labelFor, transactionLabel } from './labels.ts';
import { itemDetails, shopItem } from './shop.ts';

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V'];
const amount = new Intl.NumberFormat('en-US').format;

export interface ItemEffect {
  kind: 'Innate' | 'Active' | 'Passive';
  text?: string;
  cooldown?: number;
  stats: [string, string][];
}

function effectRow(effect: ItemEffect) {
  const row = document.createElement('section');
  const label = document.createElement('small');
  label.textContent = effect.kind === 'Innate' ? 'Base Stats' : effect.kind;
  row.append(label);
  if (effect.cooldown) {
    const cooldown = document.createElement('span');
    cooldown.textContent = effect.cooldown + 's base cooldown';
    label.append(' ', cooldown);
  }
  if (effect.text) {
    const text = document.createElement('p');
    text.textContent = effect.text;
    row.append(text);
  }
  for (const [value, name] of effect.stats) {
    const stat = document.createElement('span');
    const number = document.createElement('b');
    number.textContent = value;
    stat.append(number, ' ' + name);
    row.append(stat, ' ');
  }
  return row;
}

export function createItemCard(parent: HTMLElement, replay: Replay, effects: Promise<Record<string, ItemEffect[]>>) {
  const card = document.createElement('aside');
  card.className = card.id = 'item-card';
  card.setAttribute('role', 'tooltip');
  card.hidden = true;
  parent.append(card);

  const body = document.createElement('div');
  body.className = 'item-info';
  body.tabIndex = -1;
  card.onpointerdown = event => event.preventDefault();
  const footer = document.createElement('footer');
  const receipt = document.createElement('span');
  const time = document.createElement('b');
  footer.append(receipt, time);
  let target: HTMLElement | undefined;
  const live = document.createElement('div');
  live.className = 'item-live';
  live.append('Active on');
  const used = document.createElement('div');
  used.className = 'item-used';
  let tick = 0;
  let items: string[] = [];
  let balance: number | undefined;
  let queue: string[] | undefined;
  let details: ReturnType<typeof itemDetails>;
  let histories = new Map<string, ItemHistory>();

  let catalog: Record<string, ItemEffect[]> = {};
  effects.then(data => {
    catalog = data;
    if (target?.isConnected) show(target);
  });

  function hide() {
    if (!target) return false;
    target.removeAttribute('aria-describedby');
    target = undefined;
    card.hidden = true;
    return true;
  }

  const clock = (at: number) => formatClock(replay.clock[Math.floor(at / replay.ticksPerSample)]);

  function targets(active: ModifierEffect[]) {
    live.hidden = !active.length;
    for (const [i, effect] of active.entries()) {
      const hero = replay.heroes[effect.to];
      let row = live.children[i] as HTMLElement | undefined;
      if (row?.dataset.hero !== String(effect.to)) {
        const next = document.createElement('span');
        next.dataset.hero = String(effect.to);
        next.append(heroImage(hero.heroId, ''), hero.hero, document.createElement('b'));
        if (row) row.replaceWith(next);
        else live.append(next);
        row = next;
      }
      const count = effect.stacks && lastAtOrBefore(effect.stacks, tick)?.count;
      write(row.lastElementChild!, effectTimer(effectExpiryAt(effect, tick) - tick, replay.tickRate, count));
    }
    while (live.childElementCount > active.length) live.lastElementChild!.remove();
  }

  function refresh() {
    if (!target) return;
    if (!target.isConnected) return hide();
    if (target.parentElement?.classList.contains('queue')) {
      const { price } = details ?? {};
      const status = target.parentElement.dataset.status;
      write(receipt, price === undefined ? 'Quick Buy' : 'Quick Buy · ' + amount(price));
      write(time, status === 'full' ? 'Inventory full' : status === 'locked' ? 'Slot locked'
        : balance === undefined || price === undefined ? '' : balance >= price ? 'Ready' : amount(balance) + ' held · ' + amount(price - balance) + ' short');
      return;
    }
    const activity = itemActivityAt(histories.get(target.dataset.item!), tick);
    const order = activity?.order;
    targets(activity?.active ?? []);
    used.hidden = activity?.last === undefined;
    write(used, activity?.last === undefined ? '' : (activity.uses === 1 ? 'Used at ' : activity.uses + ' uses · Last at ') + clock(activity.last));
    write(receipt, order ? transactionLabel(order, false) + ' · ' + clock(order.tick) : 'Equipped');
    write(time, target.dataset.cooldown && !order?.sell ? target.dataset.cooldown + 's left' : '');
  }

  function show(tile: HTMLElement) {
    hide();
    target = tile;
    const item = tile.dataset.item!;
    const queued = tile.parentElement?.classList.contains('queue');
    details = itemDetails(item, queued ? items : undefined);
    card.className = 'item-card ' + (details?.kind ?? '');
    const header = document.createElement('header');
    const heading = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = labelFor(item);
    heading.append(title);
    if (details) {
      const subtitle = document.createElement('small');
      subtitle.textContent = details.kind + ' · Tier ' + ROMAN[details.tier];
      heading.append(subtitle);
    }
    header.append(abilityImage(item, ''), heading);
    if (details?.total) {
      const price = document.createElement('b');
      price.append(hudImage('soul'), amount(details.total));
      price.setAttribute('aria-label', amount(details.total) + ' souls');
      header.append(price);
    }
    card.replaceChildren(header, body, footer);
    body.replaceChildren();
    if (!queued) body.append(live, used);
    if (Object.hasOwn(catalog, item)) {
      body.append(...catalog[item].map(effectRow));
    } else if (details?.weapon || details?.spirit) {
      const stats: ItemEffect['stats'] = [];
      if (details.weapon) stats.push(['+' + details.weapon + '%', 'Weapon Damage']);
      if (details.spirit) stats.push(['+' + details.spirit, 'Spirit Power']);
      body.append(effectRow({ kind: 'Innate', stats }));
    }
    for (const part of details?.components ?? []) {
      const row = document.createElement('div');
      row.append(abilityImage(part.item, ''), labelFor(part.item));
      const label = document.createElement('small');
      label.textContent = queued ? part.owned ? 'Owned' : 'Needed' : 'Component';
      row.append(label);
      body.append(row);
    }
    if (queued && queue && queue.length > 1) {
      const next = document.createElement('div');
      next.className = 'up-next';
      next.append('Next');
      for (const name of queue.slice(1, 8)) next.append(abilityImage(name, labelFor(name)));
      if (queue.length > 8) next.append('+' + (queue.length - 8));
      body.append(next);
    }
    refresh();
    card.hidden = false;
    tile.setAttribute('aria-describedby', card.id);
    body.scrollTop = 0;
  }

  return {
    hide,
    tile(tile: HTMLElement, item: string) {
      const { kind = '', tier = 0 } = shopItem(item) ?? {};
      tile.className = 'item ' + kind;
      tile.dataset.item = item;
      tile.tabIndex = 0;
      tile.setAttribute('aria-label', labelFor(item));
      tile.append(abilityImage(item, ''));
      if (tier) tile.appendChild(document.createElement('small')).textContent = ROMAN[tier];
      tile.onpointerenter = event => { if (event.pointerType !== 'touch' && target !== tile) show(tile); };
      tile.onpointerleave = () => { if (target === tile && document.activeElement !== tile) hide(); };
      tile.onfocus = () => { if (target !== tile) show(tile); };
      tile.onwheel = event => {
        if (target !== tile || event.ctrlKey || body.scrollHeight <= body.clientHeight) return;
        event.preventDefault();
        body.scrollTop += event.deltaY;
      };
      tile.onkeydown = event => {
        if (target !== tile || !['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(event.key)) return;
        event.preventDefault();
        const step = event.key.startsWith('Page') ? body.clientHeight * 0.9 : 36;
        body.scrollTop += event.key.endsWith('Down') ? step : -step;
      };
      tile.onblur = () => { if (target === tile) hide(); };
      tile.onclick = () => { if (target !== tile) show(tile); };
    },
    update(at: number, carried: string[], records: Map<string, ItemHistory>, wanted?: string[], souls?: number) {
      const changed = items !== carried || queue !== wanted;
      tick = at;
      items = carried;
      histories = records;
      queue = wanted;
      balance = souls;
      if (!target) return;
      if (changed && target.isConnected) show(target);
      else refresh();
    },
  };
}
