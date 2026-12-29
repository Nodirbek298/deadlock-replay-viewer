import assert from 'node:assert/strict';
import type { CModifierTableEntry } from '@deademx/deadlock/proto';
import { pickupModifiers } from '../src/replay/pickupModifiers.ts';
import { pullWay } from '../src/replay/pull.ts';
import pickupParticles from '../src/replay/pickupParticles.json' with { type: 'json' };
import { lastAtOrBefore } from '../src/replay/timeline.ts';
import type { Pickup, Replay } from '../src/replay/types.ts';
import unitModels from '../src/replay/unitModels.json' with { type: 'json' };

function checkReplacement() {
  const point: Pickup = { kind: 'snack', x: 0, y: 0, z: 0, states: [
    { tick: 1, active: true, handle: 42 },
    { tick: 5, active: true, handle: 43 },
    { tick: 7, active: false },
  ] };
  const effects = pickupModifiers();
  const receive = (caster: number, serialNumber: number) =>
    ({ entryType: 1, caster, serialNumber, modifierSubclass: 1811281044, duration: 4 } as CModifierTableEntry);
  effects.record(5, 0, receive(42, 8), 1);
  effects.record(6, -1, { entryType: 2, serialNumber: 8 } as CModifierTableEntry, 1);
  effects.record(7, 1, receive(42, 9), 1);
  effects.finish([point], 100);
  assert.equal(point.states[1].collector, 0, 'the previous pickup can be claimed on a replacement tick');
  assert.equal(point.states[1].until, 6, 'removal does not require the parent to remain visible');
  assert.equal(point.states[2].collector, undefined, 'a different pickup handle cannot claim the replacement');
}

function checkPull() {
  const { pull } = Object.values(pickupParticles).find((pickup) => 'pull' in pickup && pickup.pull.side === 200) as { pull: Parameters<typeof pullWay>[0] };
  const way = pullWay(pull, [0, 0, 0], () => [500, 0, 50], 100, 160, 64);
  assert.deepEqual([way.length, way[0]], [61, [100, 0, 0, 0, 0, 0]]);
  assert.ok(Math.min(...way.map((row) => row[1])) < -20, 'an orb first backs away from whom it goes to');
  assert.ok(way[25][2] > 20 && way[25][3] > 0, 'and swings out to the side and up');
  const [, x, y, z] = way.at(-1)!;
  assert.ok(Math.hypot(500 - x, y, 50 - z) < 1, 'and gets there within a second');
}

function checkProps({ props = [], matchId }: Replay) {
  const known = new Set(Object.values(unitModels.models).map(({ name }) => name));
  const standing = new Map<string, number>();
  for (const { model, x, y, z, tick, until } of props) {
    assert.ok(known.has(model), `${model} has a model`);
    const place = [model, x, y, z].join();
    assert.ok(tick >= (standing.get(place) ?? 0), `${model} stands once at ${place}`);
    standing.set(place, until ?? Infinity);
  }
  if (matchId !== '149213230') return;
  assert.deepEqual([props.length, props.filter(({ until }) => until).length, standing.size], [853, 200, 675]);
}

export function checkPickups(replay: Replay) {
  checkReplacement();
  checkPull();
  checkProps(replay);
  const { pickups = [], mapSpawns, clock, matchId } = replay;
  for (const pickup of pickups) {
    assert.ok([pickup.x, pickup.y, pickup.z].every(Number.isFinite));
    for (const [i, state] of pickup.states.entries()) {
      const last = pickup.states[i - 1];
      assert.ok(!last || (state.tick > last.tick &&
        (state.active !== last.active || state.next !== last.next || state.handle !== last.handle)));
      if (state.next !== undefined) assert.ok(pickup.kind === 'bridge' && Number.isFinite(state.next));
      if (state.collector !== undefined) {
        assert.ok(last?.active && replay.heroes[state.collector]);
        assert.ok(state.until !== undefined && state.until > state.tick && state.until <= replay.sampleCount);
        assert.equal(!!state.buff, pickup.kind === 'bridge');
      }
    }
  }
  if (matchId !== '149213230' && matchId !== '147726071') return;
  const first = matchId === '149213230';
  const { anchors, tracks } = replay.effects!;
  for (const orb of replay.soulOrbs ?? []) {
    if (!orb.vacuum) continue;
    const { tick } = orb.vacuum;
    const end = (orb.start + orb.pos.length / 3) * replay.ticksPerSample;
    const path = tracks.find(({ anchor, rows }) => anchors[anchor] === orb.handle && rows.at(-6) === end);
    assert.ok(path, 'each pickup path ends at collection, even when another orb uses the same handle');
    const { rows } = path;
    let i = 0;
    while (rows[i] < tick) i += 6;
    const at = (tick / replay.ticksPerSample - orb.start) * 3;
    assert.equal(rows[i], tick);
    assert.deepEqual(rows.subarray(i + 1, i + 4), orb.pos.subarray(at, at + 3), 'a pull starts on the drop being collected, even when the handle is reused');
  }
  assert.deepEqual(mapSpawns, { snacks: 150, crates: 180, bridge: 300, tunnelCrates: 300 });
  const snacks = pickups.filter(p => p.kind === 'snack');
  const bridge = pickups.filter(p => p.kind === 'bridge').sort((a, b) => a.x - b.x);
  assert.equal(snacks.length, 36);
  assert.ok(snacks.every(p => p.states[0].active && p.states[0].tick === (first ? 9588 : 9582)));
  assert.deepEqual(bridge.map(p => [p.x, p.y, p.z]), [[-3936, 136, 912], [3936, -128, 912]]);
  const spawn = first ? 19202 : 19201;
  const taken = first ? 25512 : 19251;
  const west = (tick: number) => lastAtOrBefore(bridge[0].states, tick);
  assert.equal(clock[spawn - 1], mapSpawns.bridge);
  assert.equal(west(spawn - 1), undefined, 'the countdown can reach zero one tick before the item appears');
  const drop = west(spawn)!;
  assert.deepEqual([drop.tick, drop.active, drop.next, drop.subclass], [spawn, true, 600, 201785745]);
  assert.ok(drop.handle);
  assert.equal(west(taken - 1)?.active, true);
  const collected = west(taken)!;
  assert.deepEqual([collected.tick, collected.active, collected.next], [taken, false, 600], 'the item disappears before its spawner resets');
  const after = west(spawn + 19200)!;
  assert.deepEqual([after.tick, after.active, after.next], [spawn + 19200, true, 900]);
  assert.equal(west(spawn - 1), undefined, 'rewind removes the active drop and future timer');
  const claims = pickups.flatMap(p => p.states.filter(s => s.collector !== undefined));
  const at = (tick: number) => {
    const s = claims.find(c => c.tick === tick)!;
    return [replay.heroes[s.collector!].heroId, s.buff, s.until];
  };
  assert.deepEqual([claims.filter(s => s.buff).length, claims.filter(s => !s.buff).length], first ? [3, 1] : [8, 22]);
  assert.deepEqual(at(taken), first ? [19, 'weapon', 31521] : [8, 'weapon', 23764], 'death ends the buff early');
  const gains = replay.statGains ?? [];
  assert.deepEqual([gains.length, gains.reduce((n, g) => n + g.maxHealth, 0)], first ? [11, 195] : [41, 780]);
  for (const g of gains) {
    const hp = replay.heroes[g.hero].maxHealth;
    assert.equal(hp[g.tick] - hp[g.tick - 1], g.maxHealth);
  }
  if (first) {
    assert.deepEqual(at(22552), [25, 'vitality', 32792], 'only one of the two heroes in range received the buff');
    assert.deepEqual(at(20735), [10, undefined, 20991]);
    assert.ok(gains.some(g => g.tick === 48437 && g.maxHealth === 40), 'two grants confirmed in the same update');
  }
  if (!first) {
    assert.deepEqual(at(13867), [72, undefined, 13943]);
    assert.deepEqual(at(13943), [72, undefined, 14379], 'a second snack extends the remaining healing');
    assert.deepEqual(at(78133), [72, 'movement', 84785], 'table-slot replacement without an explicit removal');
    assert.deepEqual(at(57622), [69, 'bridge', 67862]);
    const snack = snacks.find(p => p.x === 1792 && p.y === -1152)!;
    assert.deepEqual([9581, 9582, 9858, 9859, 17550, 9859].map(t => lastAtOrBefore(snack.states, t)?.active),
      [undefined, true, true, false, true, false], 'a snack is collected before three minutes and later respawns');
  }
  const end = first ? 51659 : 94609;
  for (const p of pickups) {
    const last = p.states.at(-1)!;
    assert.ok(last.tick <= end && !last.active && !last.next, 'do not revive pickups or deadlines after game over');
  }
}
