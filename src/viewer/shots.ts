import * as THREE from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';

import { sampleProjectile } from '../replay/sample.ts';
import type { Replay } from '../replay/types.ts';

// Units per second; slower than the game's bullets so a tracer is on screen for a few frames.
const BULLET_SPEED = 9000;
const TRACER_LENGTH = 450;
// How far a shot that hit no hero is drawn.
const MISS_RANGE = 2000;
const MAX_TRACERS = 1024;
// The longest weapon range in the game.
const MAX_RANGE = 7000;
const MAX_PROJECTILES = 256;
// The trail behind a projectile, in seconds of its flight.
const TRAIL_SECONDS = 0.15;

/** Bullet tracers for every shot, and ability projectiles with their trails. */
export function createShots(replay: Replay, parent: THREE.Object3D, teamColor: (team: number) => string, chest: (hero: number) => THREE.Vector3 | null) {
  // The hero each hero's shot hit, from the hits recorded in the same sample.
  const hitVictim = new Map<number, number>();
  for (const hit of replay.hits) hitVictim.set(hit.attacker * 1e7 + Math.floor(hit.tick / replay.ticksPerSample), hit.victim);
  const victims = replay.shots.map((shot) =>
    shot.hero < 0 ? -1 : (hitVictim.get(shot.hero * 1e7 + Math.floor(shot.tick / replay.ticksPerSample)) ?? -1),
  );
  const colors = [0, 1, -1].map((team) => new THREE.Color(teamColor(team)).lerp(new THREE.Color('#fff4d0'), 0.5));
  const colorOf = (team: number) => colors[team === 0 ? 0 : team === 1 ? 1 : 2];

  const positions = new Float32Array(MAX_TRACERS * 6);
  const lineColors = new Float32Array(MAX_TRACERS * 6);
  const geometry = new LineSegmentsGeometry().setPositions(positions).setColors(lineColors);
  const material = new LineMaterial({ vertexColors: true, linewidth: 3, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  const lines = new LineSegments2(geometry, material);
  lines.frustumCulled = false;
  parent.add(lines);

  const orbs = new THREE.InstancedMesh(
    new THREE.IcosahedronGeometry(1, 2),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }),
    MAX_PROJECTILES,
  );
  orbs.frustumCulled = false;
  parent.add(orbs);
  const matrix = new THREE.Matrix4();
  const head = [0, 0, 0];
  const tail = [0, 0, 0];
  const from = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const longest = (MAX_RANGE / BULLET_SPEED) * replay.tickRate;

  let first = 0;

  return {
    setResolution(width: number, height: number) {
      material.resolution.set(width, height);
    },

    update(tick: number) {
      while (first > 0 && replay.shots[first - 1].tick >= tick - longest) first--;
      while (first < replay.shots.length && replay.shots[first].tick < tick - longest) first++;

      let drawn = 0;
      for (let s = first; s < replay.shots.length && drawn < MAX_TRACERS - MAX_PROJECTILES; s++) {
        const shot = replay.shots[s];
        if (shot.tick > tick) break;
        from.set(shot.x, shot.y, shot.z);
        const target = victims[s] >= 0 ? chest(victims[s]) : null;
        let range = MISS_RANGE;
        if (target) {
          direction.subVectors(target, from);
          range = direction.length();
          direction.normalize();
        } else {
          const pitch = THREE.MathUtils.degToRad(shot.pitch);
          const yaw = THREE.MathUtils.degToRad(shot.yaw);
          direction.set(Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch));
        }
        const travelled = ((tick - shot.tick) / replay.tickRate) * BULLET_SPEED;
        if (travelled > range) continue;
        const start = Math.max(0, travelled - TRACER_LENGTH);
        positions.set([
          from.x + direction.x * start, from.y + direction.y * start, from.z + direction.z * start,
          from.x + direction.x * travelled, from.y + direction.y * travelled, from.z + direction.z * travelled,
        ], drawn * 6);
        const { r, g, b } = colorOf(shot.team);
        // Brighter than 1, so the tracer's head stands out on lit streets after tone mapping.
        lineColors.set([r * 0.2, g * 0.2, b * 0.2, r * 3, g * 3, b * 3], drawn * 6);
        drawn++;
      }

      let orbCount = 0;
      const trail = TRAIL_SECONDS * replay.tickRate;
      for (const projectile of replay.projectiles) {
        if (orbCount >= MAX_PROJECTILES) break;
        if (!sampleProjectile(replay, projectile, tick, head)) continue;
        const size = THREE.MathUtils.clamp(projectile.radius * 0.2, 12, 45);
        matrix.makeScale(size, size, size).setPosition(head[0], head[1], head[2]);
        orbs.setMatrixAt(orbCount, matrix);
        orbs.setColorAt(orbCount, colorOf(projectile.team));
        orbCount++;
        if (!sampleProjectile(replay, projectile, tick - trail, tail)) sampleProjectile(replay, projectile, projectile.start * replay.ticksPerSample, tail);
        positions.set([...tail, ...head], drawn * 6);
        const { r, g, b } = colorOf(projectile.team);
        lineColors.set([0, 0, 0, r, g, b], drawn * 6);
        drawn++;
      }
      orbs.count = orbCount;
      orbs.instanceMatrix.needsUpdate = true;
      if (orbs.instanceColor) orbs.instanceColor.needsUpdate = true;

      geometry.instanceCount = drawn;
      (geometry.attributes.instanceStart as THREE.InterleavedBufferAttribute).data.needsUpdate = true;
      (geometry.attributes.instanceColorStart as THREE.InterleavedBufferAttribute).data.needsUpdate = true;
    },
  };
}
