import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';

import { sampleHero } from '../replay/sample.ts';
import type { HeroState } from '../replay/sample.ts';
import { firstAtOrAfter } from '../replay/timeline.ts';
import type { Hit, Replay } from '../replay/types.ts';
import type { HeroModel } from './heroModel.ts';
import { abilityColor, createBeamLines } from './sprites.ts';

const MAX_SEGMENTS = 512;
const BEAMS = {
  tether: abilityColor('ability_artist_tether')!,
  drain: abilityColor('ability_life_drain')!,
  lightning: abilityColor('citadel_ability_storm_cloud')!,
  laser: abilityColor('citadel_ability_bebop_laser_beam')!,
  hook: abilityColor('citadel_ability_hook')!,
  bond: abilityColor('citadel_ability_tangotether')!,
  siphon: abilityColor('citadel_ability_bull_heal')!,
  airlift: abilityColor('citadel_ability_tengu_airlift')!,
};

const LINK_BEAMS: Record<string, keyof typeof BEAMS> = {
  ability_artist_tether: 'tether',
  ability_life_drain: 'drain',
  citadel_ability_hook: 'hook',
  citadel_ability_tangotether: 'bond',
  citadel_ability_bull_heal: 'siphon',
  citadel_ability_tengu_airlift: 'airlift',
};

const contact = {} as HeroState;

export function hitPosition(replay: Replay, hit: Hit, height: number, out: THREE.Vector3) {
  const { x, y, z } = sampleHero(replay, replay.heroes[hit.victim], hit.tick, contact);
  const p = hit.impact;
  // Reject stale origins against the physical chest, independent of camera magnification.
  if (p && Math.hypot(p.x - x, p.y - y, p.z - z - 64) <= 160) return out.set(p.x, p.y, p.z);
  return out.set(x, y, z + height);
}

export function createHits(replay: Replay, world: THREE.Object3D, heroes: { group: THREE.Group; model: HeroModel | null }[],
  teamColor: (team: number) => string) {
  const positions = new Float32Array(MAX_SEGMENTS * 6);
  const colors = new Float32Array(positions.length);
  const geometry = new LineSegmentsGeometry().setPositions(positions).setColors(colors);
  const material = createBeamLines(4);
  const lines = new LineSegments2(geometry, material);
  lines.frustumCulled = false;
  lines.renderOrder = 3;
  world.add(lines);
  const teams = replay.heroes.map((hero) => new THREE.Color(teamColor(hero.team)));
  const from = new THREE.Vector3();
  const to = new THREE.Vector3();
  const point = new THREE.Vector3();
  const side = new THREE.Vector3();
  const up = new THREE.Vector3();
  const seen = new Set<number>();
  const sweep = new THREE.Vector3();

  function sparks(offset: number, center: THREE.Vector3, age: number, seed: number) {
    const t = age / 0.18;
    const intensity = (1 - t) ** 2;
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

  function drawBeam(drawn: number, attacker: number, victim: number, beam: keyof typeof BEAMS,
    tick: number, height: number, alpha: number) {
    const source = heroes[attacker];
    const target = heroes[victim];
    if (!source.group.visible || !target.group.visible) return drawn;
    const pair = attacker * heroes.length + victim;
    if (seen.has(pair)) return drawn;
    seen.add(pair);
    const hand = beam !== 'bond' && beam !== 'airlift' && source.model?.object.visible && source.model.hand;
    if (hand) {
      hand.getWorldPosition(from);
      source.model?.lens?.project(from);
      world.worldToLocal(from);
    } else from.copy(source.group.position).setZ(source.group.position.z + height);
    to.copy(target.group.position).setZ(target.group.position.z + height);
    const { r, g, b } = BEAMS[beam];
    const direct = beam === 'lightning' || beam === 'laser';
    const chain = beam === 'hook';
    const distance = sweep.subVectors(to, from).length();
    if (distance < 1) return drawn;
    side.set(-sweep.y, sweep.x, 0);
    if (side.lengthSq() < 1) side.set(1, 0, 0);
    side.normalize();
    up.crossVectors(sweep, side).normalize();
    const seconds = tick / replay.tickRate;
    const phase = (beam === 'drain' || beam === 'siphon' ? 1 : -1) * seconds * 14;
    const width = Math.min(distance * 0.065, chain ? 4 : 15);
    const segments = direct ? 12 : 24;
    for (let strand = 0; strand < (direct ? 1 : 2); strand++) {
      point.copy(from);
      let intensity = alpha;
      for (let j = 1; j <= segments && drawn < MAX_SEGMENTS; j++) {
        const t = j / segments;
        point.toArray(positions, drawn * 6);
        point.lerpVectors(from, to, t);
        if (beam === 'lightning' && j < segments) {
          const jitter = j * 41 + Math.floor(seconds * 18);
          point.x += 12 * Math.sin(jitter);
          point.z += 24 * Math.cos(jitter * 3);
        } else if (!direct && j < segments) {
          const angle = chain ? j * Math.PI / 2 : 12 * t + phase * 0.4;
          const spread = (strand ? -1 : 1) * width * Math.sin(Math.PI * t);
          point.addScaledVector(side, spread * Math.cos(angle)).addScaledVector(up, spread * Math.sin(angle));
          if (chain) point.z -= Math.min(36, distance * 0.045) * 4 * t * (1 - t);
        }
        point.toArray(positions, drawn * 6 + 3);
        const pulse = chain ? j % 2 : 0.5 + 0.5 * Math.cos(12 * t + phase + strand);
        const next = alpha * (strand ? 0.35 : 1) * (1.1 + 2.4 * pulse);
        colors.set([r * intensity, g * intensity, b * intensity, r * next, g * next, b * next], drawn * 6);
        intensity = next;
        drawn++;
      }
    }
    return drawn;
  }

  const links = replay.links ?? [];
  const covered = new Set<Hit>();
  let longest = 0;
  for (const link of links) {
    longest = Math.max(longest, link.end - link.tick);
    // A recorded stop must also cut off the trailing glow inferred from the final damage pulse.
    for (let i = firstAtOrAfter(replay.hits, link.tick); i < replay.hits.length; i++) {
      const hit = replay.hits[i];
      if (hit.tick > link.end) break;
      if (hit.attacker === link.from && hit.victim === link.to && hit.beam === LINK_BEAMS[link.ability]) covered.add(hit);
    }
  }

  const unitHits = replay.unitHits ?? [];
  function update(tick: number, height: number) {
    seen.clear();
    let drawn = 0;
    for (let i = firstAtOrAfter(links, tick, false) - 1; i >= 0 && drawn < MAX_SEGMENTS; i--) {
      const link = links[i];
      if (link.tick <= tick - longest) break;
      const beam = LINK_BEAMS[link.ability];
      if (beam && tick < link.end) drawn = drawBeam(drawn, link.from, link.to, beam, tick, height, 1);
    }
    const last = firstAtOrAfter(replay.hits, tick, false);
    for (let i = last - 1; i >= 0 && drawn < MAX_SEGMENTS; i--) {
      const hit = replay.hits[i];
      const age = (tick - hit.tick) / replay.tickRate;
      if (age >= 0.35) break;
      if (hit.projectilePulse || (hit.periodicAbility && !hit.impact && !hit.melee && !hit.beam)) continue;
      const { attacker, victim, beam } = hit;
      if (!beam || hit.melee) {
        const burst = hit.melee || (hit.projectileAbility && !hit.impact);
        if (age >= (burst ? 0.18 : 0.22)) continue;
        hitPosition(replay, hit, height, to);
        if (burst) {
          drawn = sparks(drawn, to, age, hit.tick);
          continue;
        }
        const { x, y, z } = sampleHero(replay, replay.heroes[attacker], hit.tick, contact);
        from.set(x, y, z + height).sub(to).clampLength(0, 48).add(to);
        from.toArray(positions, drawn * 6);
        to.toArray(positions, drawn * 6 + 3);
        const { r, g, b } = teams[attacker];
        const light = 1 - age / 0.22;
        colors.set([r * light * 0.2, g * light * 0.2, b * light * 0.2, r * light * 3, g * light * 3, b * light * 3], drawn * 6);
        drawn++;
        continue;
      }
      if (!covered.has(hit)) drawn = drawBeam(drawn, attacker, victim, beam, tick, height, 1 - THREE.MathUtils.smoothstep(age, 0.16, 0.35));
    }
    for (let i = firstAtOrAfter(unitHits, tick, false) - 1; i >= 0 && drawn < MAX_SEGMENTS; i--) {
      const hit = unitHits[i];
      const age = (tick - hit.tick) / replay.tickRate;
      if (age >= 0.18) break;
      if (hit.projectilePulse || (hit.periodicAbility && !hit.impact && !hit.melee)) continue;
      drawn = sparks(drawn, to.set(hit.x, hit.y, hit.z), age, hit.tick + hit.handle);
    }
    geometry.instanceCount = drawn;
    (geometry.attributes.instanceStart as THREE.InterleavedBufferAttribute).data.needsUpdate = true;
    (geometry.attributes.instanceColorStart as THREE.InterleavedBufferAttribute).data.needsUpdate = true;
  }
  return { material, update };
}
