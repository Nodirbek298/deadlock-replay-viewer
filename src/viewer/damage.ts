import * as THREE from 'three';

import { firstAtOrAfter } from '../replay/timeline.ts';
import type { Hit, IncomingDamage, Replay } from '../replay/types.ts';
import { hitPosition } from './hits.ts';

export interface DamageSource extends IncomingDamage {
  count: number;
}

export type DamagePeriod = 'life' | 'previous' | 'recent' | 'match';

export function damageTaken(replay: Replay, victim: number) {
  const hits = replay.incoming?.filter((hit) => hit.victim === victim) ?? [];
  const { health } = replay.heroes[victim];
  const lives = health[0] ? [{ tick: 0 }] : [];
  for (let i = 1; i < health.length; i++) {
    if (!health[i - 1] && health[i]) lives.push({ tick: i * replay.ticksPerSample });
  }
  let previousStart = -1;
  let previousEnd = -1;
  let rows: DamageSource[] = [];
  return (tick: number, period: DamagePeriod = 'life') => {
    const life = firstAtOrAfter(lives, tick, false) - 1;
    const since = period === 'recent' ? tick - 30 * replay.tickRate : period === 'match' ? 0
      : lives[period === 'previous' ? life - 1 : life]?.tick ?? 0;
    const start = firstAtOrAfter(hits, since);
    const end = period === 'previous' ? firstAtOrAfter(hits, lives[life]?.tick ?? 0) : firstAtOrAfter(hits, tick, false);
    if (start === previousStart && end === previousEnd) return rows;
    previousStart = start;
    previousEnd = end;
    const bySource = new Map<string, DamageSource>();
    for (let i = start; i < end; i++) {
      const hit = hits[i];
      const key = `${hit.attacker}:${hit.kind}:${hit.ability ?? ''}`;
      const row = bySource.get(key);
      if (row) {
        row.damage += hit.damage;
        row.count++;
      } else bySource.set(key, { ...hit, count: 1 });
    }
    rows = [...bySource.values()].sort((a, b) => b.damage - a.damage);
    return rows;
  };
}

interface Burst {
  tick: number;
  hits: Hit[];
  anchor: THREE.Vector3;
  amount: number;
  age: number;
}

export function damageTimeline(replay: Replay) {
  const groups: Burst[] = [];
  const latest: Burst[] = [];
  const point = new THREE.Vector3();
  for (const hit of replay.hits) {
    const prev = latest[hit.victim];
    hitPosition(replay, hit, 64, point);
    if (prev && hit.tick - prev.tick < replay.tickRate / 4 && prev.anchor.distanceToSquared(point) < 120 ** 2) {
      prev.hits.push(hit);
    } else {
      const group = { tick: hit.tick, hits: [hit], anchor: point.clone(), amount: 0, age: 0 };
      latest[hit.victim] = group;
      groups.push(group);
    }
  }

  const visible: Burst[] = [];
  return (tick: number) => {
    visible.length = 0;
    for (let i = firstAtOrAfter(groups, tick, false) - 1; i >= 0; i--) {
      const group = groups[i];
      group.age = (tick - group.tick) / replay.tickRate;
      if (group.age >= 1) break;
      group.amount = 0;
      for (const hit of group.hits) {
        if (hit.tick > tick) break;
        group.amount += hit.damage;
      }
      visible.push(group);
    }
    return visible;
  };
}
