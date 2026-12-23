import type { CModifierTableEntry } from '@deademx/deadlock/proto';
import type { Pickup, StatGain } from './types.ts';

type DropState = Pickup['states'][number];
const SNACK = 1811281044;
const HEALTH_GAINS = new Map([[305643471, 15], [1781761146, 20]]);
// Bridge buffs are self-cast. The drop and its effect have different subclass IDs.
const BRIDGE = new Map<number, { drop: number; buff: DropState['buff'] }>([
  [2661205816, { drop: 828222066, buff: 'vitality' }],
  [2161948557, { drop: 201785745, buff: 'weapon' }],
  [1166470543, { drop: 754654000, buff: 'movement' }],
  [323340124, { drop: 15572055, buff: 'bridge' }],
]);

interface Effect {
  hero: number;
  duration: number;
  buff?: DropState['buff'];
  end?: number;
}

function unique<T>(map: Map<string, T | null>, key: string, value: T) {
  map.set(key, map.has(key) ? null : value);
}

export function pickupModifiers() {
  const effects = new Map<string, Effect | null>();
  const live = new Map<number, Effect>();
  const slots = new Map<number, number>();
  const bonuses = new Map<string, StatGain>();
  const applied = new Set<number>();

  function close(serial: number, tick: number) {
    const effect = live.get(serial);
    if (effect) {
      effect.end = tick;
      live.delete(serial);
    }
  }

  function record(tick: number, hero: number, entry: CModifierTableEntry, entryId?: number) {
    const { serialNumber, modifierSubclass, duration } = entry;
    if (entryId !== undefined) {
      const previous = slots.get(entryId);
      if (previous !== undefined) {
        // A reused table slot can replace the previous buff without an explicit removal.
        if (previous !== serialNumber) close(previous, tick);
        slots.delete(entryId);
      }
    }
    if (entry.entryType === 2) return close(serialNumber, tick);
    if (entry.entryType !== 1 || hero < 0 || entry.abilitySubclass) return;
    const gain = HEALTH_GAINS.get(modifierSubclass);
    if (gain && duration === -1 && !applied.has(serialNumber)) {
      applied.add(serialNumber);
      const key = tick + ':' + hero;
      const pending = bonuses.get(key);
      if (pending) pending.maxHealth += gain;
      else bonuses.set(key, { tick, hero, maxHealth: gain });
      return;
    }
    const bridge = BRIDGE.get(modifierSubclass);
    if (bridge ? entry.caster !== entry.parent : modifierSubclass !== SNACK) return;
    if (!(duration > 0 && Number.isFinite(duration))) return;
    close(serialNumber, tick);
    const effect: Effect = { hero, duration, buff: bridge?.buff };
    const key = bridge ? 'bridge:' + bridge.drop : 'snack:' + entry.caster;
    unique(effects, tick + ':' + key, effect);
    live.set(serialNumber, effect);
    if (entryId !== undefined) slots.set(entryId, serialNumber);
  }

  function finish(pickups: Pickup[], endTick: number, tickRate = 64,
    heroes: readonly { maxHealth: ArrayLike<number> }[] = []) {
    const taken = new Map<string, DropState | null>();
    for (const { kind, states } of pickups) {
      for (let i = 1; i < states.length; i++) {
        const drop = states[i - 1], state = states[i];
        if (!drop.active || (state.active && state.handle === drop.handle)) continue;
        const id = kind === 'bridge' ? drop.subclass : drop.handle;
        if (id !== undefined) unique(taken, state.tick + ':' + kind + ':' + id, state);
      }
    }
    for (const [key, state] of taken) {
      const effect = effects.get(key);
      if (!state || !effect) continue;
      const until = Math.min(effect.end ?? endTick, endTick, state.tick + Math.round(effect.duration * tickRate));
      if (until <= state.tick) continue;
      state.collector = effect.hero;
      state.until = until;
      if (effect.buff) state.buff = effect.buff;
    }

    // The controller can confirm multiple simultaneous grants in one update, up to 100 ms later.
    const gains: StatGain[] = [];
    for (const { tick, hero, maxHealth } of bonuses.values()) {
      const hp = heroes[hero]?.maxHealth;
      if (!hp || !(hp[tick - 1] > 0)) continue;
      const end = Math.min(hp.length, tick + Math.floor(tickRate / 10) + 1);
      for (let i = tick; i < end; i++) {
        if (hp[i] === hp[tick - 1]) continue;
        if (hp[i] - hp[tick - 1] === maxHealth) gains.push({ tick: i, hero, maxHealth });
        break;
      }
    }
    return gains.sort((a, b) => a.tick - b.tick);
  }

  return { record, finish };
}
