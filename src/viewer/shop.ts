import rules from '../replay/gameRules.json' with { type: 'json' };
import type { HeroStats } from '../replay/types.ts';
import shop from './shopRules.json' with { type: 'json' };

const shopItems: Record<string, { kind: string; tier: number; cost: number } | undefined> = shop.items;
const items = rules.items as Record<string, { spirit?: number; weapon?: number; components?: string[] }>;
/** Slots of a hero whose team has unlocked every flex slot. */
const ALL_SLOTS = 12;
const STARTING_SOULS = 600;

export const shopItem = (name: string) => Object.hasOwn(shopItems, name) ? shopItems[name] : undefined;

function itemPrice(item: string) {
  const entry = shopItem(item);
  return entry?.cost || rules.prices[entry?.tier ?? 0] || 0;
}

const components = (item: string, carried: readonly string[]) => (items[item]?.components ?? []).filter((part) => carried.includes(part));

/** What an item still costs after the components the hero already carries. */
export const itemCost = (item: string, carried: readonly string[]) =>
  components(item, carried).reduce((cost, part) => cost - itemPrice(part), itemPrice(item));

export function itemDetails(item: string, carried: readonly string[] = []) {
  const entry = shopItem(item);
  if (!entry) return;
  const { kind, tier } = entry;
  const { weapon, spirit, components: parts = [] } = items[item] ?? {};
  // The seasonal broker's zero investment does not establish a soul price.
  const total = entry.cost || undefined;
  return {
    kind, tier, weapon, spirit, total,
    price: total ? itemCost(item, carried) : undefined,
    components: parts.map(item => ({ item, owned: carried.includes(item) })),
  };
}

/** Counts the queued items the hero can buy one after the other, and whether the next one has no slot to go in. */
export function quickbuyStatus(queue: readonly string[], { items: carried, inventorySlots }: Pick<HeroStats, 'items' | 'inventorySlots'>, souls: number) {
  let ready = 0;
  let owned = carried;
  for (const item of queue) {
    const used = components(item, owned);
    if (inventorySlots !== undefined && owned.length - used.length >= inventorySlots) {
      if (ready) break;
      return { ready, blocked: inventorySlots < ALL_SLOTS ? 'locked' : 'full' };
    }
    souls -= itemCost(item, owned);
    if (souls < 0) break;
    ready++;
    owned = [...owned.filter((part) => !used.includes(part)), item];
  }
  return { ready, blocked: undefined };
}

/** How far a hero with this net worth is from their level to the next, from 0 to 1. */
export function levelProgress(level: number, netWorth: number) {
  const from = level ? STARTING_SOULS + shop.levels[level] : 0;
  const to = STARTING_SOULS + shop.levels[level + 1];
  return to > from ? Math.max(0, Math.min(1, (netWorth - from) / (to - from))) : 1;
}

/** Spirit power and weapon damage from the shop investment, the level and the items carried. */
export function heroPower(heroId: number, { level, investment, items: carried }: Pick<HeroStats, 'level' | 'investment' | 'items'>) {
  const perLevel = (rules.heroes as Record<string, { spirit?: number }>)[heroId]?.spirit ?? 0;
  let spirit = (investment?.spirit ?? 0) + level * perLevel;
  let weapon = investment?.weapon ?? 0;
  for (const item of carried) {
    spirit += items[item]?.spirit ?? 0;
    weapon += items[item]?.weapon ?? 0;
  }
  return { spirit: Math.floor(spirit), weapon };
}

/** How far the bar of one kind of item is filled, in percent. */
export function investmentFill(owned: string[], kind: string) {
  let spent = 0;
  for (const name of owned) {
    const item = shopItem(name);
    if (item?.kind === kind) spent += item.cost;
  }
  let from = 0;
  let filled = 0;
  for (const [souls, share] of shop.investment) {
    if (spent < souls) return filled + share * (spent - from) / (souls - from);
    filled += share;
    from = souls;
  }
  return filled;
}
