import assert from 'node:assert/strict';
import type { Replay } from '../src/replay/types.ts';

export function checkAbsorption(replay: Replay) {
  const { heroes, hits, incoming = [], absorptions = [], heals = [] } = replay;
  for (const [i, event] of absorptions.entries()) {
    assert.ok(!i || absorptions[i - 1].tick <= event.tick);
    assert.ok(heroes[event.victim] && (event.attacker === -1 || heroes[event.attacker]));
    assert.ok(Number.isFinite(event.amount) && event.amount > 0 && event.damage >= 0);
    if (event.shieldMax !== undefined) {
      assert.ok(event.shieldMax > 0 && event.shield !== undefined && event.shield >= 0 && event.shield <= event.shieldMax);
    } else assert.equal(event.shield, undefined);
    if (event.impact) assert.ok([event.impact.x, event.impact.y, event.impact.z].every(Number.isFinite));
  }
  for (const [i, event] of heals.entries()) {
    assert.ok(!i || heals[i - 1].tick <= event.tick);
    assert.ok(heroes[event.from] && heroes[event.to] && event.amount > 0);
  }

  const first = replay.matchId === '149213230';
  if (!first && replay.matchId !== '147726071') return;
  const contacts = replay.shieldContacts ?? [];
  const recipients = (tick: number) => contacts.filter(c => c.tick === tick).map(c => heroes[c.hero].heroId).sort((a, b) => a - b);
  const victims = contacts.filter(c => c.hero === c.victim).length;
  assert.deepEqual([victims, contacts.length - victims], first ? [188, 142] : [615, 417]);
  assert.equal(new Set(contacts.map(c => [c.tick, c.hero, c.victim].join(':'))).size, contacts.length);
  for (const c of contacts) {
    const blocks = absorptions.filter(e => e.tick === c.tick - 1 && e.victim === c.victim && e.shieldMax);
    const directions = new Set(blocks.map(e => e.sourceYaw));
    assert.equal(c.sourceYaw, c.hero === c.victim && directions.size === 1 ? blocks[0].sourceYaw : undefined);
    assert.ok(blocks.every(e => !e.damage) && blocks.some(e => e.victim === c.hero || e.attacker === c.hero));
  }
  const full = absorptions.filter(e => !e.damage).length;
  const shields = absorptions.filter(e => e.shield !== undefined).length;
  const self = heals.filter(e => e.from === e.to).length;
  assert.deepEqual([absorptions.length, full, shields, heals.length, self],
    first ? [308, 286, 213, 1007, 1005] : [793, 756, 782, 8436, 7213]);
  assert.ok(heals.every(e => heroes[e.from].team === heroes[e.to].team));
  const sum = (events: { damage: number }[]) => events.reduce((total, event) => total + event.damage, 0);
  assert.deepEqual([sum(hits), sum(incoming)], first ? [103937, 143281] : [226587, 274043],
    'absorbed amounts stay outside the damage totals');
  for (const { tick, victim, attacker, damage } of absorptions) {
    if (damage) assert.ok(incoming.some(e => e.tick === tick && e.victim === victim && e.attacker === attacker && e.damage === damage));
  }
  const at = (tick: number) => heals.filter(e => e.tick === tick).map(e => [heroes[e.from].heroId, heroes[e.to].heroId, e.amount]);
  if (first) {
    assert.deepEqual(recipients(3948), [67], 'non-hero shooter');
    assert.deepEqual(recipients(4064), [2, 67]);
    assert.deepEqual(recipients(49761), [4, 67, 85], 'two attackers, one victim');
    const block = absorptions.find(e => e.tick === 3947)!;
    assert.deepEqual([block.attacker, block.amount, block.damage, block.shield, block.shieldMax], [-1, 33, 0, 92, 125]);
    assert.equal(absorptions.find(e => e.tick === 5070)!.shield, undefined, 'absorption need not identify a shield');
    assert.deepEqual(at(37202), [[67, 86, 355]]);
    assert.deepEqual(at(37216), [[67, 19, 390]]);
  } else {
    assert.deepEqual(recipients(5616), [67, 79]);
    assert.deepEqual(recipients(22840), [], 'a simultaneous partial block already has damage feedback');
    assert.deepEqual(recipients(27133), [], 'no double sound for a partial block');
    const hits = absorptions.filter(e => e.tick === 22839);
    assert.deepEqual(hits.map(e => [e.damage, e.shield]), [[5, 178], [0, 175]]);
    const partial = absorptions.find(e => e.tick === 27132)!;
    assert.ok(partial.impact && Math.abs(partial.amount - 1.23) < 0.001);
    assert.deepEqual([partial.damage, partial.shield, partial.shieldMax], [25, 0, 200]);
    assert.deepEqual(at(5307), [[79, 79, 29], [79, 8, 20]], 'self and ally popups on one tick');
    assert.deepEqual(at(9224), [[79, 8, 75]]);
  }
}
