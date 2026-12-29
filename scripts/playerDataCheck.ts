import assert from 'node:assert/strict';

import { crouchEase } from '../src/replay/crouch.ts';
import { recordChange } from '../src/replay/playerState.ts';
import { lastAtOrBefore } from '../src/replay/timeline.ts';
import type { Change, Replay } from '../src/replay/types.ts';
import { heroPower, itemCost, itemDetails, levelProgress, quickbuyStatus } from '../src/viewer/shop.ts';

export function checkPlayerState() {
  const list: Change<number>[] = [];
  for (const [tick, value] of [[0, 0], [1, 0], [5, 2], [6, 2], [9, 0]]) recordChange(list, tick, value, 0);
  assert.deepEqual(list, [{ tick: 5, value: 2 }, { tick: 9, value: 0 }]);

  const ease = crouchEase();
  const rate = 1 / 64;
  assert.equal(ease(60, false, 0, rate), 60);
  const down = [10, 11, 12, 13, 14, 15, 16, 17, 18].map(tick => ease(40, true, tick, rate));
  assert.ok(down.every((height, i) => !i || height <= down[i - 1]) && down[1] < 60 && down[7] > 40);
  assert.equal(down[8], 40, 'crouching takes 0.112 seconds');
  assert.equal(ease(110, false, 30, rate), 110, 'a transformation does not ease');

  assert.deepEqual([[0, 0], [0, 1e9], [99, 1e9]].map(([level, souls]) => levelProgress(level, souls)), [0, 1, 1]);
  const [cheap, dear] = ['upgrade_endurance', 'upgrade_extra_charge'];
  assert.equal(itemDetails('upgrade_unknown'), undefined);
  assert.equal(itemDetails('__proto__'), undefined);
  assert.equal(itemDetails('upgrade_scrooges_ledger')?.price, undefined, 'zero investment does not mean free');
  assert.deepEqual(itemDetails('upgrade_sharpshooter', ['upgrade_long_range']), {
    kind: 'weapon', tier: 3, total: 3200, price: 1600, weapon: 10, spirit: undefined,
    components: [{ item: 'upgrade_long_range', owned: true }, { item: 'upgrade_high_velocity_mag', owned: false }],
  });
  assert.equal(itemDetails('upgrade_sharpshooter', ['upgrade_long_range', 'upgrade_high_velocity_mag'])?.price, 800);
  assert.equal(itemDetails('upgrade_sharpshooter')?.price, 3200, 'equipped cards show full price');
  const price = itemCost(cheap, []);
  const shop = (items: string[], inventorySlots: number, souls: number, queue = [cheap, dear]) =>
    quickbuyStatus(queue, { items, inventorySlots }, souls);
  assert.deepEqual(shop([], 9, price - 1), { ready: 0, blocked: undefined });
  assert.deepEqual(shop([], 9, price), { ready: 1, blocked: undefined });
  assert.deepEqual(shop([], 9, price + itemCost(dear, [])), { ready: 2, blocked: undefined });
  const upgrades = ['upgrade_sprint_booster', 'upgrade_cardio_calibrator', 'upgrade_trophy_collector'];
  assert.equal(shop([], 9, 1600, upgrades).ready, 2, 'a queued component pays for part of its upgrade');
  assert.equal(shop([], 9, 2400, upgrades).ready, 2, 'only once');
  const carried = Array<string>(8).fill('upgrade_grit');
  const queue = [cheap, dear];
  Object.freeze(carried);
  Object.freeze(queue);
  for (const slots of [9, 10, 9]) {
    assert.deepEqual(shop(carried, slots, 1600, queue), { ready: slots - 8, blocked: undefined }, 'unlock a slot and rewind');
  }
  assert.equal(shop(carried, 9, 1600, upgrades).ready, 2, 'an upgrade can reuse the last slot');
  const full = [...carried, 'upgrade_long_range', 'upgrade_high_velocity_mag'];
  assert.equal(shop(full, 10, 1e5, ['upgrade_sharpshooter', ...queue]).ready, 2, 'consuming two components frees one slot');
  assert.deepEqual(shop(full, 10, 1e5), { ready: 0, blocked: 'locked' });
  assert.deepEqual(shop(Array(12).fill(dear), 12, 1e5), { ready: 0, blocked: 'full' });
}

export function checkPlayerData(replay: Replay) {
  const { heroes, bossKills = [], soulBags = [], rejuvenators = [], tickRate, sampleCount } = replay;
  for (const { hero, respawns = [], stamina = [], cooldowns = {}, charges = {} } of heroes) {
    for (const list of [respawns, stamina, ...Object.values(cooldowns), ...Object.values(charges), ...rejuvenators]) {
      assert.ok(!(list[1]?.tick < replay.firstTick!), hero + ' changes in the ticks a cut demo lacks');
    }
  }
  const first = replay.matchId === '149213230';
  if (!first && replay.matchId !== '147726071') return;
  assert.equal(replay.firstTick, first ? 2 : 1);
  assert.equal(replay.startTick, undefined);
  for (const { hero, health, respawns = [], streaks = [] } of heroes) {
    assert.ok(streaks.every(({ value }) => value >= 0));
    for (const [i, { tick, value }] of respawns.entries()) {
      const next = respawns[i + 1]?.tick ?? sampleCount;
      if (value + tickRate >= Math.min(next, sampleCount)) continue;
      assert.equal(health[tick], 0, hero + ' dead at ' + tick);
      const alive = health.subarray(tick).findIndex(Boolean) + tick;
      assert.ok(Math.abs(alive - value) <= tickRate, `${hero} back at ${alive}, expected ${value}`);
    }
  }
  const at = <T>(id: number, field: (hero: Replay['heroes'][number]) => Change<T>[] | undefined, tick: number) =>
    lastAtOrBefore(field(heroes.find(h => h.heroId === id)!) ?? [], tick)?.value;
  assert.equal(bossKills.length, first ? 14 : 19);
  assert.ok(bossKills.every(({ killer, killerTeam, team }) => killerTeam !== team && (killer < 0 || heroes[killer].team === killerTeam)));
  assert.equal(soulBags.length, first ? 1 : 4);

  const purchases = (replay.transactions ?? []).filter(({ sell }) => !sell);
  assert.equal(purchases.length, first ? 92 : 164);
  for (const [i, { tick, hero, item, delta }] of purchases.entries()) {
    // The recorded items trail a purchase, and several can arrive together.
    const carried = heroes[hero].stats!.findLast(stats => stats.tick < tick - 6)?.items ?? [];
    const together = purchases.slice(0, i).filter(other => other.hero === hero && other.tick > tick - 10).map(other => other.item);
    const owned = [...carried, ...together];
    assert.equal(itemDetails(item, owned)?.price, itemCost(item, owned));
    assert.equal(-itemCost(item, owned), delta, `${heroes[hero].hero} buys ${item} at ${tick}`);
  }
  if (first) {
    const shrine = bossKills.find(({ kind }) => kind === 'Shrine')!;
    assert.deepEqual([shrine.tick, shrine.killer, shrine.gold], [40974, -1, 2000], 'a trooper took the Shrine');
    assert.equal(at(15, h => h.connection, 14665), undefined);
    const shiv = heroes.find(h => h.heroId === 19)!;
    const seen = [1037, 2125, 5152].map((tick) => {
      const stats = lastAtOrBefore(shiv.stats!, tick)!;
      return [stats.level, Math.floor(levelProgress(stats.level, shiv.souls[tick]) * 100), heroPower(19, stats).spirit];
    });
    assert.deepEqual(seen, [[0, 75, 0], [0, 78, 0], [1, 15, 1]], 'level, jar and spirit as in the game');
    const gone = heroes.find(h => h.connection?.length)!;
    assert.deepEqual(gone.connection, [{ tick: 26410, value: 'lost' }, { tick: 45569, value: 'abandoned' }]);
  } else {
    const doorman = heroes.find(h => h.heroId === 69)!;
    const order = lastAtOrBefore(doorman.quickbuy!, 30231)?.value[0];
    assert.equal(order, 'upgrade_pristine_emblem');
    assert.deepEqual(itemDetails(order, lastAtOrBefore(doorman.stats!, 30231)!.items), {
      kind: 'weapon', tier: 2, total: 1600, price: 800, weapon: 8, spirit: 7,
      components: [{ item: 'upgrade_high_velocity_mag', owned: true }],
    });
    assert.deepEqual(rejuvenators[1].map(({ value }) => value.count), [1, 2, 3, 2, 1, 0]);
    assert.equal(rejuvenators[1][0].value.until, 74348 + 180 * tickRate, 'the buff lasts three minutes');
    assert.ok(heroes.every(h => !!h.rejuvenated?.length === (h.team === 1)), 'the whole team is rejuvenated');
    assert.equal(bossKills.filter(({ kind }) => kind === 'Mid Boss').length, 1);
    assert.equal(at(72, h => h.streaks, 81554), 6);
  }
}
