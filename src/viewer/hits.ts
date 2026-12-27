import * as THREE from 'three';

import { sampleHero } from '../replay/sample.ts';
import type { HeroState } from '../replay/sample.ts';
import type { Hit, Replay } from '../replay/types.ts';

const contact = {} as HeroState;

export function hitPosition(replay: Replay, hit: Hit, height: number, out: THREE.Vector3) {
  const { x, y, z } = sampleHero(replay, replay.heroes[hit.victim], hit.tick, contact);
  const p = hit.impact;
  // Reject stale origins against the physical chest, independent of camera magnification.
  if (p && Math.hypot(p.x - x, p.y - y, p.z - z - 64) <= 160) return out.set(p.x, p.y, p.z);
  return out.set(x, y, z + height);
}
