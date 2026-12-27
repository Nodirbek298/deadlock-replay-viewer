import assert from 'node:assert/strict';
import type { Entity } from '@deademx/deadlock';
import type { CModifierTableEntry } from '@deademx/deadlock/proto';

import { abilityId } from '../src/replay/ability.ts';
import { staminaAt, staminaEffects, staminaTrack } from '../src/replay/stamina.ts';
import type { Replay } from '../src/replay/types.ts';

function checkCapacity() {
  const tracker = staminaTrack();
  const pawn = 7;
  const latches = [[0, 103], [2, 2], [402, 3.0286], [1002, 4], [1400, 2.5], [1500, 2.5], [1700, 0.5], [1800, 0.5], [2000, 0.5], [2100, 0.5], [2200, 0.5]];
  for (const [tick, value] of latches) {
    tracker.record({ handle: pawn, getField: (field: string) => field.endsWith('Time') ? tick / 64 : value } as Entity, tick, tick / 64, 1 / 64);
  }
  const effects = staminaEffects();
  const add = (tick: number, slot: number, name: string, { rank = 0, duration = -1, entryType = 1, serial = slot, parent = pawn } = {}) =>
    effects.record(tick, { entryType, serialNumber: serial, parent, duration, modifierSubclass: abilityId(name) } as CModifierTableEntry, slot, 64, () => rank);
  const wallJump = 'citadel_ability_jump/modifier_wall_jump_stamina_regen_reduction';
  add(1002, 1, 'upgrade_improved_stamina/modifier_intrinsic_base');
  add(1500, 2, 'movement_powerup_pickup/movement_powerup_pickup', { duration: 2 });
  add(1500, 3, 'modifier_invis_bush', { parent: pawn + 1 });
  add(1700, 4, wallJump, { duration: 5 });
  add(1702, 4, wallJump, { duration: 5 });
  add(1800, 4, wallJump, { duration: 5, serial: 5 });
  add(1800, 6, wallJump, { duration: 5 });
  add(1990, 4, wallJump, { entryType: 2, serial: 5 });
  add(1990, 6, 'modifier_obscured_by_steam', { serial: 8 });
  add(2100, 6, 'ability_werewolf_netshot/debuff', { serial: 9 });
  add(2200, 6, 'citadel_ability_mobile_resupply/modifier_mobile_resupply_aura/modifier_mobile_resupply', { serial: 10, rank: 2 });
  const health = new Uint16Array(2400).fill(100);
  health.fill(0, 300, 310);
  const shiv = 19;
  const clock = new Float32Array(2400);
  const hero = { health, stamina: tracker.finish(shiv, effects, clock, 64) };
  const at = (tick: number) => staminaAt(hero, tick);
  const near = (tick: number, value: number, max: number) => {
    assert.ok(Math.abs(at(tick)!.value - value) < 0.001 && at(tick)!.max === max, `${tick}: ${JSON.stringify(at(tick))}`);
  };
  near(0, 3, 3);
  near(98, 2.25, 3);
  assert.equal(at(300), undefined, 'dead');
  near(402, 3, 3);
  near(1002, 4, 4);
  // Improved Stamina adds a pip and refills 12% faster, and the bridge buff's 20% stacks on what is left.
  near(1452, 2.5 + 52 / 384 * 1.12, 4);
  near(1564, 2.5 + 64 / 384 * (1 + 1 - 0.88 * 0.8), 6);
  near(1764, 0.5 + 64 / 384 * (1.12 - 0.25), 4);
  near(1864, 0.5 + 64 / 384 * (0.12 + 0.75 * 0.75), 4);
  near(2064, 0.5 - 0.05 * 1.12, 4);
  near(2164, 0.5, 4);
  near(2264, 0.5 + 64 / 384 * 2, 4);
  assert.equal(staminaTrack().finish(shiv, effects, clock, 64), undefined, 'no recording');
  assert.equal(tracker.finish(-1, effects, clock, 64), undefined, 'unknown hero');
}

export function checkStamina(replay: Replay) {
  checkCapacity();
  const first = replay.matchId === '149213230';
  if (!first && replay.matchId !== '147726071') return;
  const errors: number[] = [];
  for (const hero of replay.heroes) {
    assert.ok(hero.health.every((health, tick) => !health || tick < replay.firstTick! || staminaAt(hero, tick)), hero.hero + ' alive without stamina');
    const states = hero.stamina;
    assert.ok(states?.length);
    for (const [i, s] of states.entries()) {
      assert.ok(!i || s.tick > states[i - 1].tick);
      assert.ok(Number.isInteger(s.max) && s.max > 0 && s.max < 9 && s.value >= 0);
      assert.ok(Number.isFinite(s.rate));
      // Apart from whole pips spent or returned, the next recording is what this one had grown to.
      const last = states[i - 1];
      if (!last || s.since - last.since < 60 || !hero.health[s.tick] || !hero.health[s.tick - 1]) continue;
      const grown = Math.max(0, last.value + (s.since - last.since) * last.rate);
      if (grown < last.max) errors.push(Math.abs(s.value - grown - Math.round(s.value - grown)));
    }
  }
  assert.ok(errors.length > (first ? 700 : 1900));
  assert.ok(errors.sort((a, b) => a - b)[Math.floor(errors.length * 0.98)] < 0.01, 'refill rates');
  const hero = replay.heroes.find(h => h.heroId === (first ? 19 : 67))!;
  const at = (tick: number) => staminaAt(hero, tick, replay.ticksPerSample);
  const jump = first ? 23198 : 6915;
  assert.ok(hero.airJumps?.includes(jump));
  assert.ok(Math.abs(at(jump - 1)!.value - at(jump)!.value - 1) < 0.0001);
  if (first) {
    assert.deepEqual(at(617), { value: 3, max: 3 });
    assert.deepEqual(at(1037), { value: 3, max: 3 });
    assert.ok(Math.abs(at(1306)!.value - (2 + 26 / 384)) < 0.0001, 'dash cancellation does not spend stamina twice');
    assert.ok(Math.abs(at(2125)!.value - 2.015625) < 0.0001);
    assert.ok(Math.abs(at(5152)!.value - 1.453134) < 0.0001);
    assert.equal(at(31521), undefined);
    assert.equal(at(42500)!.max, 3);
    const solomon = replay.heroes.find(h => h.heroId === 85)!;
    assert.deepEqual([3646, 38198].map((tick) => staminaAt(solomon, tick)!.value.toFixed(3)), ['0.669', '1.806'], 'slower after a wall jump');
    assert.deepEqual(at(1037), { value: 3, max: 3 });
  } else {
    assert.equal(at(6717)!.max, 3);
    assert.equal(at(40016)!.max, 4);
    assert.ok(Math.abs(at(6817)!.value - (2 + 100 / 288)) < 0.0001);
    assert.ok(Math.abs(at(40036)!.value - (3 + 20 / 257.143)) < 0.0001);
    assert.equal(at(6717)!.max, 3);
  }
}
