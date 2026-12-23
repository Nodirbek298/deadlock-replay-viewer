import type { CUserMsg_ParticleManager } from '@deademx/deadlock/proto';

import { abilityId } from './ability.ts';
import type { PulseField, Shot } from './types.ts';

const ABILITY = 'citadel_ability_chrono_pulse_grenade';
const WEAPON = abilityId(ABILITY);
const FIELD = 14657815735139113432n;
const PULSE = 2410319379346819562n;

export function isPulseLaunch(shot: Shot) {
  return shot.weapon === WEAPON;
}

interface Points {
  handle?: number;
  center?: { x: number; y: number; z: number };
  radius?: number;
  interval?: number;
}

export function pulseGrenades(owner: (handle: number) => number) {
  const pending = new Map<number, Points>();
  const live = new Map<number, PulseField>();
  const shots = new Map<number, Shot>();
  const fields: PulseField[] = [];

  function record(packet: CUserMsg_ParticleManager) {
    const { index, createParticle } = packet;
    if (createParticle) {
      const { particleNameIndex: id, entityHandle: handle } = createParticle;
      if (id === FIELD && handle > 0 && handle < 0xffffff) pending.set(index, { handle });
      else if (id === PULSE) pending.set(index, {});
      else pending.delete(index);
      return;
    }
    const point = pending.get(index);
    const update = packet.updateParticleTransform ?? packet.updateParticle;
    if (!point || !update?.position) return;
    const { x, y, z } = update.position;
    if (![x, y, z].every(Number.isFinite)) return;
    if (update.controlPoint === 0) point.center = { x, y, z };
    if (update.controlPoint === 1 && x > 0) {
      if (point.handle !== undefined) {
        point.interval = y;
        point.radius = x;
      } else if (x === y && y === z) point.radius = x;
    }
  }

  function sample(tick: number, rate: number) {
    if (!pending.size) return;
    // One packet identifies the field, another gives the center and radius on the same tick.
    const rows = [...pending.values()];
    pending.clear();
    for (const { handle, radius, interval } of rows) {
      if (handle === undefined || !interval || interval <= 0 || !radius) continue;
      const matches = rows.filter(row => row.handle === undefined && row.center && row.radius === radius);
      if (matches.length !== 1 || rows.some(row => row.handle && row.handle !== handle && row.radius === radius)) continue;
      const center = matches[0].center!;
      const spacing = interval * rate;
      if (!(spacing >= 1 && spacing <= rate * 4)) continue;
      let field = live.get(handle);
      if (!field || tick > field.end + Math.round(spacing)) {
        const from = owner(handle);
        if (from < 0) continue;
        field = { ...center, tick, end: tick, from, ability: ABILITY, pulses: [] };
        const shot = shots.get(from);
        if (shot && shot.tick <= tick && tick - shot.tick < rate * 3) {
          field.launch = shot;
          shots.delete(from);
        }
        live.set(handle, field);
        fields.push(field);
      }
      if (field.x !== center.x || field.y !== center.y || field.z !== center.z || field.pulses.at(-1)?.tick === tick) continue;
      field.pulses.push({ tick, radius });
      field.end = tick + 1;
    }
  }

  function fire(shot: Shot) {
    if (isPulseLaunch(shot) && shot.hero >= 0) shots.set(shot.hero, shot);
  }

  return { record, fire, sample, fields };
}
