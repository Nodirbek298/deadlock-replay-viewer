import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';

import { projectileTrailStart, sampleProjectile } from '../replay/sample.ts';
import { firstAtOrAfter } from '../replay/timeline.ts';
import type { HeroPose } from '../replay/timeline.ts';
import type { Projectile, Replay } from '../replay/types.ts';
import { HERO_ORDER } from './heroModel.ts';
import type { HeroModel } from './heroModel.ts';
import { abilityColor, createBeamLines, createSprites, SPRITE, upload } from './sprites.ts';
import type { createWalls } from './walls.ts';

const MAX_PROJECTILES = 256;
// The trail behind a projectile, in seconds of its flight.
const TRAIL_SECONDS = 0.18;
const FLASH_SECONDS = 0.055;
const TRAIL_SEGMENTS = 6;
const MAX_SEGMENTS = MAX_PROJECTILES * TRAIL_SEGMENTS + 512;

const SOUL_HEIGHT = 50;

/** Ability projectiles with their trails, and souls. */
export function createShots(replay: Replay, parent: THREE.Object3D, teamColor: (team: number) => string,
  heroes: { model: HeroModel | null; group: THREE.Group; timeline: { pose: HeroPose } }[] = []) {
  const colors = [0, 1, -1].map((team) => new THREE.Color(teamColor(team)).lerp(new THREE.Color('#fff4d0'), 0.5));
  const colorOf = (team: number) => colors[team === 0 ? 0 : team === 1 ? 1 : 2];

  const flights = replay.projectiles.map((projectile) => {
    const ability = projectile.ability ?? '';
    const start = projectile.start * replay.ticksPerSample;
    const end = start + (projectile.pos.length / 3 - 1) * replay.ticksPerSample;
    const color = abilityColor(ability) ?? colorOf(projectile.team);
    const rocket = ability.endsWith('rocket_barrage');
    const electric = ability === 'citadel_ability_lightning_ball';
    const bolt = rocket || /homingbrush|throwbishop|incendiary|withering_whip|containment/.test(ability);
    const pickup = ability === 'ability_item_pickup_effects';
    return { projectile, start, end, color, bolt, rocket, electric, pickup };
  });
  const positions = new Float32Array(MAX_SEGMENTS * 6);
  const lineColors = new Float32Array(positions.length);
  const geometry = new LineSegmentsGeometry().setPositions(positions).setColors(lineColors);
  const material = createBeamLines(5);
  const lines = new LineSegments2(geometry, material);
  lines.frustumCulled = false;
  parent.add(lines);

  const orbs = createSprites(MAX_PROJECTILES);
  const glows = createSprites(MAX_PROJECTILES * 2);
  // Heroes write depth during the transparent pass. Draw effects against that depth.
  lines.renderOrder = HERO_ORDER + 1;
  parent.add(orbs.mesh, glows.mesh);
  const tint = new THREE.Color();
  const head = [0, 0, 0];
  const tail = [0, 0, 0];
  const lastPoint = new THREE.Vector3();
  const from = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const glow = glows.facing;

  let drawn = 0;
  function streak(a: THREE.Vector3, b: THREE.Vector3, color: THREE.Color, low: number, high: number) {
    if (drawn >= MAX_SEGMENTS) return;
    a.toArray(positions, drawn * 6);
    b.toArray(positions, drawn * 6 + 3);
    tint.copy(color).multiplyScalar(low).toArray(lineColors, drawn * 6);
    tint.copy(color).multiplyScalar(high).toArray(lineColors, drawn * 6 + 3);
    drawn++;
  }

  const discharge = new THREE.Vector3();
  const mint = abilityColor('soul_gain')!;
  const deny = abilityColor('soul')!;
  // With effects they show as the game's own.
  const soulOrbs = replay.effects ? [] : replay.soulOrbs ?? [];
  const meleeOrbs = replay.orbHits?.filter(hit => hit.melee === true) ?? [];
  const effectView = new THREE.Matrix4();
  const effectPoint = new THREE.Vector3();

  // A collector can move past the burst and pull the shoulder camera through it.
  function effectScale(center: THREE.Vector3, radius: number, camera?: THREE.PerspectiveCamera) {
    if (!camera) return 1;
    const depth = -effectPoint.copy(center).applyMatrix4(effectView).z - camera.near;
    const projection = camera.projectionMatrix.elements;
    const limit = Math.min(0.5, 0.18 / Math.max(projection[0], projection[5]));
    return THREE.MathUtils.clamp(depth * limit / radius, 0, 1);
  }

  const offset = new THREE.Vector3();
  const worldDirection = new THREE.Vector3();
  let walls: ReturnType<typeof createWalls> | null = null;

  const wrist = new THREE.Vector3();
  function releaseTrail(projectile: Projectile, start: number, seconds: number, size: number, color: THREE.Color) {
    const hero = projectile.hero === undefined ? undefined : heroes[projectile.hero];
    const model = hero?.model;
    const pose = hero?.timeline.pose;
    if (!hero?.group.visible || !model?.object.visible || !model.hand || !pose?.throw ||
      pose.ability !== projectile.ability || pose.throw.age !== seconds || seconds >= pose.throw.duration) return;
    if (pose.sinceShot - seconds < FLASH_SECONDS) return;
    const step = replay.ticksPerSample;
    if (projectile.pos.length < 6 || projectileTrailStart(replay, projectile, start + step, step) !== start) return;

    model.hand.getWorldPosition(wrist);
    lastPoint.fromArray(projectile.pos);
    direction.fromArray(projectile.pos, 3).sub(lastPoint).normalize();
    parent.worldToLocal(offset.copy(wrist));
    const gap = worldDirection.subVectors(lastPoint, offset).length();
    const alignment = worldDirection.dot(direction) / gap;
    if (!(gap > size && gap < 80 && alignment > 0.4)) return;
    if (walls && walls(wrist, worldDirection.transformDirection(parent.matrixWorld), gap) < gap) return;

    const progress = seconds / Math.min(FLASH_SECONDS, pose.throw.duration);
    const light = (1 - progress) * THREE.MathUtils.smoothstep(alignment, 0.4, 0.65);
    streak(offset.lerp(lastPoint, progress), lastPoint, color, 0.2 * light, light);
  }

  return {
    setResolution(width: number, height: number) {
      material.resolution.set(width, height);
    },

    setWalls(trace: typeof walls) {
      walls = trace;
    },

    update(tick: number, followed = -1, camera?: THREE.PerspectiveCamera) {
      drawn = 0;
      orbs.clear();
      glows.clear();
      if (camera) effectView.multiplyMatrices(camera.matrixWorldInverse, parent.matrixWorld);

      for (let i = firstAtOrAfter(meleeOrbs, tick, false) - 1; i >= 0; i--) {
        const hit = meleeOrbs[i];
        const t = (tick - hit.tick) / (0.18 * replay.tickRate);
        if (t >= 1) break;
        from.set(hit.x, hit.y, hit.z);
        const factor = effectScale(from, 34, camera);
        if (factor) glow(from, 34 * factor, mint, 2 * (1 - t) * Math.sqrt(factor), SPRITE.flare);
      }

      const team = followed >= 0 ? replay.heroes[followed].team : undefined;
      for (const orb of soulOrbs) {
        if (!orbs.free) break;
        const end = (orb.start + orb.pos.length / 3 - 1) * replay.ticksPerSample;
        if (tick >= end + 1 || tick < orb.start * replay.ticksPerSample) continue;
        if (!sampleProjectile(replay, orb, Math.min(tick, end), head)) continue;
        const color = team !== undefined && orb.team >= 0 && team !== orb.team ? deny : mint;
        const phase = tick * 7 / replay.tickRate + orb.handle;
        const radius = (orb.ground ? 7 : 12) + Math.sin(phase);
        from.fromArray(head);
        if (orb.ground) from.z += 14 + 3 * Math.sin(phase);
        const vacuum = orb.vacuum;
        if (vacuum && tick >= vacuum.tick && end > vacuum.tick && heroes[vacuum.hero]) {
          const t = (Math.min(tick, end) - vacuum.tick) / (end - vacuum.tick);
          lastPoint.copy(heroes[vacuum.hero].group.position);
          lastPoint.z += SOUL_HEIGHT;
          from.lerp(lastPoint, t * t);
          from.z += 48 * Math.sin(Math.PI * t);
        }
        const factor = effectScale(from, radius * 4, camera);
        if (!factor) continue;
        const size = radius * factor;
        const light = Math.sqrt(factor);
        orbs.facing(from, size * 1.6, color, 1.7 * light, SPRITE.disc);
        glow(from, size * 4, color, 0.7 * light);
        for (let j = 0; j < 3; j++) {
          const angle = phase + 2.1 * j;
          lastPoint.set(Math.cos(angle), Math.sin(angle), 0.7 * Math.sin(phase + j)).multiplyScalar(size * 1.45).add(from);
          glow(lastPoint, size * 0.63, color, 1.5 * light);
        }
      }

      for (const { projectile, start, end, color, bolt, rocket, electric, pickup } of flights) {
        if (tick < start || tick >= end + replay.tickRate * 0.24) continue;
        if (projectile.effect) continue;
        if (tick >= end + (electric ? replay.ticksPerSample : 1)) continue;
        if (!orbs.free || !sampleProjectile(replay, projectile, Math.min(tick, end), head)) continue;
        const size = pickup ? 3 : rocket ? 6 : bolt ? 4 : THREE.MathUtils.clamp(projectile.radius * 0.07, 7, 20);
        const trail = replay.tickRate * (rocket ? 0.38 : pickup ? 0.06 : TRAIL_SECONDS);
        from.fromArray(head);
        const trailStart = projectileTrailStart(replay, projectile, tick, trail);
        const seconds = (tick - start) / replay.tickRate;
        glow(from, size * (electric ? 5 : 4), color, electric ? 0.9 + 0.3 * Math.sin(seconds * 15) : 0.6);
        if (electric) {
          const radius = projectile.radius > 0 ? projectile.radius : size * 6;
          glow(from, radius, color, 0.18 + 0.04 * Math.sin(seconds * 15));
          for (let arc = 0; arc < 5; arc++) {
            lastPoint.copy(from);
            for (let i = 1; i <= 8; i++) {
              const phase = arc * 2.4 + seconds * 2 + i * 0.13;
              const jitter = Math.sin(Math.floor(seconds * 18) * 79 + i * 61 + arc);
              const reach = radius * (0.36 + 0.12 * Math.sin(seconds * 8 + arc));
              direction.set(Math.cos(phase), Math.sin(phase), 0.65 * Math.cos(phase * 2) + jitter * 0.35);
              direction.multiplyScalar(reach * (i + jitter) / 8).add(from);
              streak(lastPoint, direction, color, 1.8 - i * 0.2, 1.6 - i * 0.2);
              lastPoint.copy(direction);
            }
          }
        }
        discharge.set(0, 0, 0);
        for (let segment = 0; segment < TRAIL_SEGMENTS; segment++) {
          const at = Math.max(trailStart, tick - trail * (segment + 1) / TRAIL_SEGMENTS);
          if (!sampleProjectile(replay, projectile, at, tail)) break;
          direction.fromArray(head).sub(lastPoint.fromArray(tail));
          if (direction.lengthSq() > 0.01) {
            if (bolt && !segment) discharge.copy(direction).normalize();
            const high = 1 - segment / TRAIL_SEGMENTS;
            const low = 1 - (segment + 1) / TRAIL_SEGMENTS;
            streak(lastPoint, direction.fromArray(head), color, low, high);
          }
          if (at === trailStart) break;
          head[0] = tail[0];
          head[1] = tail[1];
          head[2] = tail[2];
        }
        if (seconds < FLASH_SECONDS && trailStart === start) releaseTrail(projectile, start, seconds, size, color);
        orbs.facing(from, size * 1.6, color, 2.5, SPRITE.disc);
        if (bolt) glows.stretched(from, discharge.multiplyScalar(-10 * size), size * 1.6, color, 2, SPRITE.flash);
      }
      orbs.flush();
      glows.flush();
      geometry.instanceCount = drawn;
      upload((geometry.attributes.instanceStart as THREE.InterleavedBufferAttribute).data, drawn);
      upload((geometry.attributes.instanceColorStart as THREE.InterleavedBufferAttribute).data, drawn);
    },
  };
}
