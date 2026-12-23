import assert from 'node:assert/strict';
import * as THREE from 'three';

import { abilityId } from '../src/replay/ability.ts';
import { periodicAbility } from '../src/replay/deadem.ts';
import type { HeroTrack, Replay } from '../src/replay/types.ts';
import { replaySounds } from '../src/viewer/audio.ts';
import { damageTimeline } from '../src/viewer/damage.ts';
import { createHits } from '../src/viewer/hits.ts';

export function checkDelayedHits() {
  const source = (ability: string, type: number, kind = 2) => periodicAbility(abilityId(ability), type, kind);
  const pulse = 'citadel_ability_chrono_pulse_grenade';
  const bomb = 'ability_blood_bomb';
  const flash = 'ability_priest_flashbang';
  const deferred = 'citadel_ability_shiv_defer_damage';
  assert.equal(source(deferred, 37748736, 7), deferred);
  assert.equal(source(flash, 37748736, 7), flash);
  assert.equal(source(flash, 33554432, 1), undefined, 'preserve the grenade bullet contact');
  assert.equal(source(bomb, 41943040), bomb);
  assert.equal(source(bomb, 33554432), undefined, 'preserve the initial bomb impact');
  assert.equal(source('ability_afterburn', 39845888), 'ability_afterburn');
  assert.equal(source(pulse, 33554432), pulse);
  assert.equal(source(pulse, 33554432, 1), undefined);
  assert.equal(source('ability_artist_tether', 37748736), undefined, 'keep the actual beam');
  assert.equal(source('ability_chessmaster_throwbishop', 41943040), undefined, 'type bits alone are ambiguous');

  const hero = (team: number, x: number): HeroTrack => ({
    team, player: '', hero: '', heroId: 1, pos: Float32Array.of(x, 0, 0, x, 0, 0),
    ang: new Float32Array(4), motion: new Float32Array(8), health: Uint16Array.of(100, 100),
    maxHealth: Uint16Array.of(100, 100), moves: new Uint16Array(2), souls: new Uint32Array(2),
  });
  const hit = { tick: 2, attacker: 0, victim: 1, damage: 20 };
  const unit = { tick: 2, attacker: 0, handle: 9, x: 300, y: 0, z: 36, damage: 12 };
  const impact = { weapon: 1, x: 400, y: 0, z: 60 };
  const replay: Replay = {
    tickRate: 64, ticksPerSample: 64, sampleCount: 2, unitStride: 1, clock: new Float32Array(2),
    heroes: [hero(0, 0), hero(1, 400)], shots: [], kills: [], casts: [], objectives: [], units: [], ziplines: [], projectiles: [],
    hits: [{ ...hit, periodicAbility: deferred }, { ...hit, periodicAbility: pulse },
      { ...hit, tick: 20, impact }, { ...hit, tick: 40, projectileAbility: bomb }],
    unitHits: [{ ...unit, periodicAbility: bomb }, { ...unit, tick: 20, impact }],
  };
  const listener = { x: 0, y: 0, z: 0, rightX: 1, rightY: 0 };
  for (const i of [0, 1]) {
    assert.equal(replaySounds(replay, i, 1, 2, listener).size, 0, 'no contact click for damage over time');
    assert.ok(replaySounds(replay, i, 19, 20, listener).has(i ? 'hurt' : 'hit'), 'keep direct hit feedback');
  }
  const world = new THREE.Group();
  const actors = replay.heroes.map(() => ({ group: new THREE.Group(), model: null }));
  const fx = createHits(replay, world, actors, () => '#fff');
  const lines = (world.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
  for (const [tick, count] of [[2, 0], [20, 12], [40, 11], [60, 0], [2, 0]]) {
    fx.update(tick, 64);
    assert.equal(lines.instanceCount, count, 'show direct contacts and local bursts only at ' + tick);
  }
  const totals = damageTimeline(replay)(2, 0).map((group) => group.amount);
  assert.deepEqual(totals.sort((a, b) => a - b), [12, 40], 'periodic damage still counts on units and heroes');
}
