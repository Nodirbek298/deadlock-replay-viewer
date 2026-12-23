import type { CCitadelUserMessage_ItemPurchaseNotification, CCitadelUserMsg_AbilitiesChanged,
  CCitadelUserMsg_CurrencyChanged } from '@deademx/deadlock/proto';
import type { ItemTransaction } from './types.ts';

interface Action {
  id: number;
  slot: number;
  sell: boolean;
}

interface Batch {
  notices: (Action & { quickbuy: boolean })[];
  changes: Action[];
  payments: (Action & { delta: number })[];
}

// A proxy notice may omit the buyer. A currency packet may omit the item.
const matches = (action: Action, other: Action) =>
  action.sell === other.sell && (!other.id || action.id === other.id) &&
  (action.slot === other.slot || action.slot === -1 || other.slot === -1);

function unique<T extends Action>(list: T[], action: Action) {
  const candidates = list.filter(candidate => matches(action, candidate));
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function itemTransactions() {
  const batches = new Map<number, Batch>();
  const at = (tick: number): Batch => {
    let batch = batches.get(tick);
    if (!batch) batches.set(tick, batch = { notices: [], changes: [], payments: [] });
    return batch;
  };

  function notice(tick: number, message: Pick<CCitadelUserMessage_ItemPurchaseNotification, 'abilityId' | 'userid' | 'sell' | 'quickbuy'>) {
    const { abilityId: id, userid: slot, sell, quickbuy } = message;
    if (id) at(tick).notices.push({ id, slot, sell, quickbuy });
  }

  function change(tick: number, message: Pick<CCitadelUserMsg_AbilitiesChanged, 'abilityId' | 'purchaserPlayerSlot' | 'change'>) {
    const { abilityId: id, purchaserPlayerSlot: slot, change } = message;
    if (id && slot >= 0 && (change === 0 || change === 2)) at(tick).changes.push({ id, slot, sell: change === 2 });
  }

  function currency(tick: number, message: Pick<CCitadelUserMsg_CurrencyChanged,
    'currencyType' | 'currencySource' | 'delta' | 'userid' | 'abilityId'>) {
    const { currencyType, currencySource, delta, userid: slot, abilityId: id } = message;
    if (currencyType !== 0 || !Number.isFinite(delta)) return;
    if ((currencySource === 0 && delta < 0) || (currencySource === 2 && delta > 0)) {
      at(tick).payments.push({ id, slot, sell: delta > 0, delta });
    }
  }

  function finish(names: Map<number, string>, heroOfSlot: (slot: number) => number) {
    const result: ItemTransaction[] = [];
    for (const [tick, { notices, changes, payments }] of batches) {
      // Upgrading an item can remove components without selling them.
      const resolved = notices.map(n => unique(changes, n));
      for (const [i, notice] of notices.entries()) {
        const action = resolved[i];
        if (!action || resolved.indexOf(action) !== resolved.lastIndexOf(action)) continue;
        const hero = heroOfSlot(action.slot);
        const item = names.get(action.id);
        if (hero < 0 || !item) continue;
        const record: ItemTransaction = { tick, hero, item, sell: notice.sell, quickbuy: notice.quickbuy };
        const payment = unique(payments, action);
        if (payment && !notices.some((n, j) => j !== i && matches(resolved[j] ?? n, payment))) record.delta = payment.delta;
        result.push(record);
      }
    }
    return result;
  }

  return { notice, change, currency, finish };
}
