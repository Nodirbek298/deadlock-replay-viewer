import assert from 'node:assert/strict';

import { lastAtOrBefore } from '../src/replay/timeline.ts';
import { itemTransactions } from '../src/replay/transactions.ts';
import type { Replay } from '../src/replay/types.ts';

function checkAmbiguity() {
  const batch = itemTransactions();
  const buy = { userid: -1, abilityId: 1, sell: false, quickbuy: true };
  const change = { purchaserPlayerSlot: 0, abilityId: 1, change: 0 };
  const spend = { userid: -1, abilityId: 0, currencyType: 0, currencySource: 0, delta: -800 };
  batch.notice(1, buy);
  batch.change(1, change);
  batch.change(1, { ...change, purchaserPlayerSlot: 1 });
  batch.notice(2, buy);
  batch.change(2, { ...change, change: 5 });
  batch.notice(3, buy);
  batch.notice(3, buy);
  batch.change(3, change);
  batch.notice(4, { ...buy, userid: 1 });
  batch.change(4, change);
  for (const tick of [5, 6]) {
    for (const abilityId of [1, 2]) {
      batch.notice(tick, { ...buy, abilityId });
      batch.change(tick, { ...change, abilityId });
    }
    batch.currency(tick, { ...spend, abilityId: tick === 5 ? 0 : 2 });
  }
  batch.notice(7, buy);
  batch.change(7, change);
  batch.currency(7, spend);
  batch.currency(7, { ...spend, delta: -400 });
  batch.notice(8, buy);
  batch.change(8, change);
  batch.currency(8, { ...spend, currencySource: 9 });
  batch.currency(9, spend);
  const rows = batch.finish(new Map([[1, 'first'], [2, 'second']]), slot => slot);
  assert.deepEqual(rows.map(t => [t.tick, t.item, t.delta]), [
    [5, 'first', undefined], [5, 'second', undefined], [6, 'first', undefined], [6, 'second', -800],
    [7, 'first', undefined], [8, 'first', undefined],
  ], 'reject conflicting buyers and never reuse a payment across purchases or ticks');
}

export function checkTransactions(replay: Replay) {
  checkAmbiguity();
  const { transactions = [], heroes, matchId } = replay;
  for (const [i, tx] of transactions.entries()) {
    assert.ok(heroes[tx.hero] && tx.item);
    assert.ok(!i || transactions[i - 1].tick <= tx.tick);
    if (tx.delta !== undefined) assert.ok(tx.sell ? tx.delta > 0 : tx.delta < 0);
  }
  const first = matchId === '149213230';
  if (!first && matchId !== '147726071') return;
  const sales = transactions.filter(t => t.sell);
  const purchases = transactions.filter(t => !t.sell);
  assert.deepEqual([transactions.length, sales.length, transactions.filter(t => t.quickbuy).length],
    first ? [94, 2, 44] : [179, 15, 122]);
  assert.equal(purchases.reduce((sum, t) => sum + t.delta!, 0), first ? -121600 : -297600);
  assert.equal(sales.reduce((sum, t) => sum + t.delta!, 0), first ? 7200 : 15600);
  const at = (tick: number) => transactions.filter(t => t.tick === tick)
    .map(t => [heroes[t.hero].heroId, t.item, t.sell, t.quickbuy, t.delta]);
  if (first) {
    assert.deepEqual(at(19672), [[86, 'upgrade_soaring_spirit', false, false, -800]]);
    assert.deepEqual(at(20168), [[67, 'upgrade_improved_spirit', false, true, -800]]);
    assert.deepEqual(at(35205), [[25, 'upgrade_cardio_calibrator', true, false, 800]], 'ignore restored components');
    assert.deepEqual(at(42300), [[85, 'upgrade_spirit_burn', true, false, 6400]], 'exclude simultaneous passive income');
  } else {
    assert.deepEqual(at(45116), [[80, 'upgrade_acolytes_glove', true, false, 800]], 'proxy refund');
    assert.deepEqual(at(74984), [
      [65, 'upgrade_medic_bullets', true, true, 400], [65, 'upgrade_inhibitor', false, true, -6400],
    ]);
    assert.deepEqual(at(90564), [
      [52, 'upgrade_ricochet', false, true, -6400], [80, 'upgrade_weapon_shielding', true, false, 1600],
    ]);
  }
  const lagged = transactions.find(t => t.tick === (first ? 4923 : 3902))!;
  const stats = heroes[lagged.hero].stats!;
  const present = (offset: number) => lastAtOrBefore(stats, lagged.tick + offset)?.items.includes(lagged.item);
  assert.deepEqual([5, 6, 0].map(present), [false, true, false], 'notification precedes the replicated inventory update');
}
