import * as THREE from 'three';

import { firstAtOrAfter } from '../replay/timeline.ts';
import type { Hit, Replay } from '../replay/types.ts';
import { hitPosition } from './hits.ts';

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
