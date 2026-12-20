import * as THREE from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';

import { sampleHero } from '../replay/sample.ts';
import type { HeroState } from '../replay/sample.ts';
import { firstAtOrAfter } from '../replay/timeline.ts';
import type { Replay } from '../replay/types.ts';
import type { HeroModel } from './heroModel.ts';

const MAX_SEGMENTS = 512;
const BEAMS = {
  tether: new THREE.Color('#26ffee'),
  drain: new THREE.Color('#ff225e'),
  lightning: new THREE.Color('#628aff'),
  laser: new THREE.Color('#ff6b27'),
};

export function createHits(replay: Replay, world: THREE.Object3D, heroes: { group: THREE.Group; model: HeroModel | null }[],
  teamColor: (team: number) => string) {
  const positions = new Float32Array(MAX_SEGMENTS * 6);
  const colors = new Float32Array(positions.length);
  const geometry = new LineSegmentsGeometry().setPositions(positions).setColors(colors);
  const material = new LineMaterial({
    vertexColors: true, linewidth: 2.5, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const lines = new LineSegments2(geometry, material);
  lines.frustumCulled = false;
  lines.renderOrder = 3;
  world.add(lines);
  const teams = replay.heroes.map((hero) => new THREE.Color(teamColor(hero.team)));
  const from = new THREE.Vector3();
  const to = new THREE.Vector3();
  const point = new THREE.Vector3();
  const seen = new Set<number>();
  const contact = {} as HeroState;
  const sweep = new THREE.Vector3();

  function sparks(offset: number, center: THREE.Vector3, age: number, seed: number) {
    const t = age / 0.18;
    const intensity = 1 - t;
    for (let i = 0; i < 11 && offset < MAX_SEGMENTS; i++) {
      const angle = seed + i * 2.4;
      const reach = (12 + (i * 7) % 18) * (0.6 + 1.3 * Math.sqrt(t));
      sweep.set(Math.cos(angle), Math.sin(angle), 0.2 + Math.sin(i * 4)).normalize().multiplyScalar(reach);
      point.copy(center).addScaledVector(sweep, 0.18 + t * 0.72).toArray(positions, offset * 6);
      point.copy(center).add(sweep).toArray(positions, offset * 6 + 3);
      colors.set([5 * intensity, 3 * intensity, 1.2 * intensity, intensity, 0.3 * intensity, 0], offset * 6);
      offset++;
    }
    return offset;
  }

  function update(tick: number, height: number) {
    seen.clear();
    let drawn = 0;
    const last = firstAtOrAfter(replay.hits, tick, false);
    for (let i = last - 1; i >= 0 && drawn < MAX_SEGMENTS; i--) {
      const hit = replay.hits[i];
      const age = (tick - hit.tick) / replay.tickRate;
      if (age > 0.35) break;
      const { attacker, victim, beam } = hit;
      const duration = beam ? 0.35 : 0.22;
      if (age >= duration) continue;
      const source = heroes[attacker];
      const target = heroes[victim];
      if (!source.group.visible || !target.group.visible) continue;
      if (hit.melee) {
        if (age < 0.18) {
          sampleHero(replay, replay.heroes[victim], hit.tick, contact);
          to.set(contact.x, contact.y, contact.z + height);
          drawn = sparks(drawn, to, age, hit.tick);
        }
        continue;
      }
      if (beam) {
        const pair = attacker * heroes.length + victim;
        if (seen.has(pair)) continue;
        seen.add(pair);
      }
      const hand = beam && source.model?.object.visible && source.model.hand;
      if (hand) world.worldToLocal(hand.getWorldPosition(from));
      else from.copy(source.group.position).setZ(source.group.position.z + height);
      to.copy(target.group.position).setZ(target.group.position.z + height);
      const { r, g, b } = beam ? BEAMS[beam] : teams[attacker];
      const segments = beam ? 12 : 1;
      const alpha = beam ? 1 - THREE.MathUtils.smoothstep(age, 0.16, duration) : 1 - age / duration;
      point.copy(from);
      let intensity = alpha;
      for (let j = 1; j <= segments && drawn < MAX_SEGMENTS; j++) {
        const t = j / segments;
        point.toArray(positions, drawn * 6);
        point.lerpVectors(from, to, t);
        if (beam === 'lightning' && j < segments) {
          const phase = j * 41 + Math.floor(tick * 18 / replay.tickRate);
          point.x += 12 * Math.sin(phase);
          point.z += 24 * Math.cos(phase * 3);
        }
        point.toArray(positions, drawn * 6 + 3);
        const wave = Math.cos(12 * t + (beam === 'drain' ? 1 : -1) * 20 * tick / replay.tickRate);
        const next = alpha * (beam ? 2.2 + wave : 0.3);
        colors.set([r * intensity, g * intensity, b * intensity, r * next, g * next, b * next], drawn * 6);
        intensity = next;
        drawn++;
      }
    }
    geometry.instanceCount = drawn;
    (geometry.attributes.instanceStart as THREE.InterleavedBufferAttribute).data.needsUpdate = true;
    (geometry.attributes.instanceColorStart as THREE.InterleavedBufferAttribute).data.needsUpdate = true;
  }
  return { material, update };
}
