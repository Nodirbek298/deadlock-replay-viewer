import * as THREE from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';

import { isPulseLaunch } from '../replay/pulseGrenade.ts';
import type { HeroState } from '../replay/sample.ts';
import { projectileTrailStart, sampleHero, sampleProjectile } from '../replay/sample.ts';
import { firstAtOrAfter, lastAtOrBefore } from '../replay/timeline.ts';
import type { HeroPose } from '../replay/timeline.ts';
import type { Absorption, Hit, OrbHit, Projectile, PulseField, Replay, Shot, SoulAward, UnitHit } from '../replay/types.ts';
import { HERO_ORDER } from './heroModel.ts';
import type { HeroModel } from './heroModel.ts';
import type { createWalls } from './walls.ts';

// Units per second; slower than the game's bullets so a tracer is on screen for a few frames.
const BULLET_SPEED = 9000;
const TRACER_LENGTH = 450;
// Fallback for shots without a recorded maximum range.
const MISS_RANGE = 2000;
const MAX_TRACERS = 768;
const MAX_RANGE = 10000;
const MAX_PROJECTILES = 256;
// The trail behind a projectile, in seconds of its flight.
const TRAIL_SECONDS = 0.18;
const FLASH_SECONDS = 0.055;
const TRAIL_SEGMENTS = 6;
const MAX_SEGMENTS = MAX_TRACERS + MAX_PROJECTILES * TRAIL_SEGMENTS + 512;

function upload(buffer: THREE.BufferAttribute | THREE.InterleavedBuffer, count: number) {
  if (!count) return;
  buffer.clearUpdateRanges();
  buffer.addUpdateRange(0, count * ('stride' in buffer ? buffer.stride : buffer.itemSize));
  buffer.needsUpdate = true;
}

function effectColor(ability: string, fallback: THREE.Color) {
  if (/lightning_ball|radiantblast/.test(ability)) return new THREE.Color('#53afff');
  if (/containment|withering_whip/.test(ability)) return new THREE.Color('#b4ff43');
  if (/plasma_flux/.test(ability)) return new THREE.Color('#66efd3');
  if (/incendiary|dragonfire|rocket_barrage|drop_bombs/.test(ability)) return new THREE.Color('#ff6423');
  if (/blood_bomb/.test(ability)) return new THREE.Color('#ff244e');
  if (/artist_/.test(ability)) return new THREE.Color('#29e5df');
  if (/knight|prismaticguard|chessmaster/.test(ability)) return new THREE.Color('#bd8aff');
  if (/grenade|flashbang|doorman_bomb/.test(ability)) return new THREE.Color('#ffc14b');
  return fallback;
}

function shotDirection(shot: Shot, out: THREE.Vector3) {
  const pitch = THREE.MathUtils.degToRad(shot.pitch);
  const yaw = THREE.MathUtils.degToRad(shot.yaw);
  return out.set(Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch));
}

function launchArc({ launch, x, y, z }: PulseField) {
  if (!launch) return;
  const yaw = THREE.MathUtils.degToRad(launch.yaw);
  const pitch = THREE.MathUtils.degToRad(launch.pitch);
  const dx = x - launch.x, dy = y - launch.y;
  const distance = dx * Math.cos(yaw) + dy * Math.sin(yaw);
  // A deflected grenade has no recorded intermediate points.
  if (distance <= 0 || Math.abs(dx * Math.sin(yaw) - dy * Math.cos(yaw)) > 1 || Math.cos(pitch) < 0.01) return;
  const rise = launch.z - z - distance * Math.tan(pitch);
  if (rise >= -1 && rise <= MAX_RANGE) return rise;
}

export function matchImpacts(replay: Replay) {
  const matches: (Hit | UnitHit | OrbHit | Absorption | null | undefined)[] = new Array(replay.shots.length);
  const aim = new THREE.Vector3();
  const path = new THREE.Vector3();
  const blocked = replay.absorptions?.filter((event) => event.damage === 0 && event.impact && event.attacker >= 0) ?? [];
  for (const hit of [...replay.hits, ...(replay.unitHits ?? []), ...(replay.orbHits ?? []), ...blocked]) {
    const p = hit.impact;
    if (!p || hit.attacker < 0) continue;
    let candidate = -1;
    for (let i = firstAtOrAfter(replay.shots, hit.tick, false) - 1; i >= 0; i--) {
      const shot = replay.shots[i];
      const delay = hit.tick - shot.tick;
      if (delay > replay.tickRate * 0.5) break;
      if (isPulseLaunch(shot) || shot.hero !== hit.attacker || !shot.weapon || shot.weapon !== p.weapon) continue;
      path.set(p.x - shot.x, p.y - shot.y, p.z - shot.z);
      const distance = path.length();
      if (!distance || distance > Math.min(shot.maxRange ?? MAX_RANGE, MAX_RANGE)) continue;
      // Damage packets lack a shot ID. Reject implausibly slow matches to earlier shots.
      const immediate = delay < replay.tickRate / 32;
      if (!immediate && distance < 1000 * delay / replay.tickRate) continue;
      const alignment = shotDirection(shot, aim).dot(path) / distance;
      if (alignment < (immediate ? 0.96 : 0.999)) continue;
      if (candidate >= 0) {
        candidate = -1;
        break;
      }
      candidate = i;
    }
    if (candidate >= 0) matches[candidate] = matches[candidate] === undefined ? hit : null;
  }
  return matches;
}

const SOUL_HEIGHT = 50;

function pickupBursts(replay: Replay) {
  const bursts: SoulAward[] = [];
  const claimed = new Set<number>();
  const state = {} as HeroState;
  for (const award of replay.soulAwards ?? []) {
    if (!award.pickup) continue;
    if (bursts.at(-1)?.tick !== award.tick) claimed.clear();
    if (claimed.has(award.handle)) continue;
    claimed.add(award.handle);
    const target = award.collector === undefined ? undefined : replay.heroes[award.collector];
    if (target) {
      const { x, y, z } = sampleHero(replay, target, award.tick, state);
      bursts.push({ ...award, x, y, z: z + SOUL_HEIGHT });
    } else bursts.push(award);
  }
  return bursts;
}

/** Bullet tracers for every shot, and ability projectiles with their trails. */
export function createShots(replay: Replay, parent: THREE.Object3D, teamColor: (team: number) => string,
  heroes: { model: HeroModel | null; group: THREE.Group; timeline: { pose: HeroPose } }[] = [],
  trooperMuzzle?: (handle: number, shotTick: number) => THREE.Object3D | undefined) {
  const impactsByShot = matchImpacts(replay);
  const fields = (replay.pulseFields ?? []).map(field => ({ field, rise: launchArc(field) }));
  const pulseColor = new THREE.Color('#9186ff');
  const colors = [0, 1, -1].map((team) => new THREE.Color(teamColor(team)).lerp(new THREE.Color('#fff4d0'), 0.5));
  const colorOf = (team: number) => colors[team === 0 ? 0 : team === 1 ? 1 : 2];

  const flights = replay.projectiles.map((projectile) => {
    const ability = projectile.ability ?? '';
    const start = projectile.start * replay.ticksPerSample;
    const end = start + (projectile.pos.length / 3 - 1) * replay.ticksPerSample;
    const color = effectColor(ability, colorOf(projectile.team));
    const rocket = ability.endsWith('rocket_barrage');
    const electric = ability === 'citadel_ability_lightning_ball';
    const bolt = rocket || /homingbrush|throwbishop|incendiary|withering_whip|containment/.test(ability);
    const blast = rocket || /bomb|grenade|flashbang|incendiary/.test(ability);
    const pickup = ability === 'ability_item_pickup_effects';
    return { projectile, start, end, color, bolt, rocket, electric, blast, pickup };
  });
  const positions = new Float32Array(MAX_SEGMENTS * 6);
  const lineColors = new Float32Array(positions.length);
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
  const impacts = new THREE.InstancedMesh(new THREE.RingGeometry(0.84, 1, 32),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
    MAX_PROJECTILES);
  impacts.frustumCulled = false;
  parent.add(impacts);
  const glows = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    vertexShader: `
      varying vec2 offset;
      varying vec3 tint;
      void main() {
        offset = position.xy;
        tint = instanceColor;
        vec4 center = modelViewMatrix * instanceMatrix[3];
        center.xy += offset * instanceMatrix[0].x;
        gl_Position = projectionMatrix * center;
      }`,
    fragmentShader: `
      varying vec2 offset;
      varying vec3 tint;
      void main() {
        float d = dot(offset, offset);
        float light = (exp(-5.0*d) + 2.0*exp(-32.0*d)) * (1.0-smoothstep(0.6, 1.0, d));
        gl_FragColor = vec4(tint * light, 1.0);
      }`,
  }), MAX_PROJECTILES * 2);
  glows.frustumCulled = false;
  // Heroes write depth during the transparent pass. Draw effects against that depth.
  lines.renderOrder = orbs.renderOrder = impacts.renderOrder = glows.renderOrder = HERO_ORDER + 1;
  parent.add(glows);
  const tint = new THREE.Color();
  const matrix = new THREE.Matrix4();
  const head = [0, 0, 0];
  const tail = [0, 0, 0];
  const along = new THREE.Quaternion();
  const lastPoint = new THREE.Vector3();
  const axis = new THREE.Vector3(0, 0, 1);
  const scale = new THREE.Vector3();
  const from = new THREE.Vector3();
  const direction = new THREE.Vector3();
  let glowCount = 0;
  function glow(position: THREE.Vector3, radius: number, color: THREE.Color, brightness: number) {
    if (glowCount >= glows.instanceMatrix.count) return;
    glows.setMatrixAt(glowCount, matrix.makeScale(radius, radius, radius).setPosition(position));
    glows.setColorAt(glowCount++, tint.copy(color).multiplyScalar(brightness));
  }

  let drawn = 0;
  function streak(a: THREE.Vector3, b: THREE.Vector3, color: THREE.Color, low: number, high: number) {
    if (drawn >= MAX_SEGMENTS) return;
    a.toArray(positions, drawn * 6);
    b.toArray(positions, drawn * 6 + 3);
    tint.copy(color).multiplyScalar(low).toArray(lineColors, drawn * 6);
    tint.copy(color).multiplyScalar(high).toArray(lineColors, drawn * 6 + 3);
    drawn++;
  }

  function updateInstances(mesh: THREE.InstancedMesh, count: number) {
    mesh.count = count;
    mesh.visible = count > 0;
    upload(mesh.instanceMatrix, count);
    if (mesh.instanceColor) upload(mesh.instanceColor, count);
  }

  const discharge = new THREE.Vector3();
  const shield = new THREE.Color('#a3eaff');
  function lightning(projectile: Projectile, color: THREE.Color, tick: number) {
    const pulses = projectile.pulses;
    if (!pulses) return;
    for (let i = firstAtOrAfter(pulses, tick, false) - 1; i >= 0; i--) {
      const pulse = pulses[i];
      const age = (tick - pulse.tick) / (0.095 * replay.tickRate);
      if (age >= 1) break;
      from.fromArray(pulse.from);
      discharge.fromArray(pulse.to);
      const span = from.distanceTo(discharge);
      const width = Math.min(18, span * 0.075);
      const intensity = (pulse.damage ? 3.1 : pulse.absorbed ? 2.2 : 0.75) * (1 - age);
      const tint = pulse.absorbed ? shield : color;
      const segments = THREE.MathUtils.clamp(Math.ceil(span / 19), 5, 24);
      lastPoint.copy(from);
      for (let j = 1; j <= segments; j++) {
        const t = j / segments;
        const phase = pulse.tick * 2.1 + i * 13 + j * 71.31 + Math.floor(age * 3) * 17;
        const spread = j === segments ? 0 : width * Math.sin(t * Math.PI);
        direction.set(Math.cos(phase), Math.sin(phase * 2.4), Math.cos(phase * 3.9));
        direction.multiplyScalar(spread).addScaledVector(from, 1 - t).addScaledVector(discharge, t);
        streak(lastPoint, direction, tint, intensity * 0.75, intensity);
        lastPoint.copy(direction);
      }
      glow(discharge, 24, tint, intensity * 0.65);
    }
  }

  const sand = new THREE.Color('#ffbc56');
  const mint = new THREE.Color('#52ffc8');
  const deny = new THREE.Color('#ff7647');
  const soulOrbs = replay.soulOrbs ?? [];
  const awards = pickupBursts(replay);
  const meleeOrbs = replay.orbHits?.filter(hit => hit.melee === true) ?? [];
  const unitHits = replay.unitHits ?? [];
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

  function traveler(group: THREE.Group, age: number, duration: number) {
    if (age < 0 || age >= duration) return;
    const progress = age / duration;
    const fade = THREE.MathUtils.smoothstep(age, 0, 0.2) * THREE.MathUtils.smoothstep(duration - age, 0, 0.12);
    for (let i = 0; i < 36; i++) {
      const rise = (age * 0.78 + i * 0.38197) % 1;
      const angle = age * (4 + 2 * progress) + 2.4 * i;
      const radius = (62 + 12 * Math.sin(7 * rise + i) - 20 * progress) * group.scale.x;
      from.set(radius * Math.cos(angle), radius * Math.sin(angle), (4 + 155 * rise) * group.scale.z).add(group.position);
      const length = 0.08 + 0.06 * (i % 4);
      lastPoint.set(radius * Math.cos(angle - length), radius * Math.sin(angle - length),
        (4 + 155 * rise - length * 22) * group.scale.z).add(group.position);
      const light = Math.sin(Math.PI * rise) * fade;
      streak(lastPoint, from, sand, 0, 1.6 * light);
      if (i % 3 === 0) glow(from, 10 * group.scale.x, sand, light);
    }
  }

  const longest = ((MAX_RANGE + TRACER_LENGTH) / BULLET_SPEED) * replay.tickRate;
  const wallRanges = new Float64Array(replay.shots.length);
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

    // The shoulder lens can make a backwards gap look aligned. Check the actual hand first.
    model.hand.getWorldPosition(wrist);
    lastPoint.fromArray(projectile.pos);
    direction.fromArray(projectile.pos, 3).sub(lastPoint).normalize();
    parent.worldToLocal(offset.copy(wrist));
    const gap = worldDirection.subVectors(lastPoint, offset).length();
    const alignment = worldDirection.dot(direction) / gap;
    if (!(gap > size && gap < 80 && alignment > 0.4)) return;
    if (walls && walls(wrist, worldDirection.transformDirection(parent.matrixWorld), gap) < gap) return;
    model.lens?.project(wrist);
    parent.worldToLocal(wrist);
    const visible = worldDirection.subVectors(lastPoint, wrist).length();
    if (!(visible > size && visible < 128 && worldDirection.dot(direction) > 0.4 * visible)) return;

    const progress = seconds / Math.min(FLASH_SECONDS, pose.throw.duration);
    const light = (1 - progress) * THREE.MathUtils.smoothstep(alignment, 0.4, 0.65);
    streak(wrist.lerp(lastPoint, progress), lastPoint, color, 0.2 * light, light);
  }

  return {
    setResolution(width: number, height: number) {
      material.resolution.set(width, height);
    },

    setWalls(trace: typeof walls) {
      walls = trace;
      wallRanges.fill(-1);
    },

    update(tick: number, followed = -1, camera?: THREE.PerspectiveCamera) {
      const first = firstAtOrAfter(replay.shots, tick - longest);

      drawn = glowCount = 0;
      let orbCount = 0;
      let impactCount = 0;
      for (const { group, timeline: { pose } } of heroes) {
        if (pose.ability === 'mirage_teleport' && !Number.isFinite(pose.sinceDeath)) {
          traveler(group, pose.sinceCast, pose.channelSeconds ?? 0);
        }
      }
      for (let s = first; s < replay.shots.length && drawn < MAX_TRACERS; s++) {
        const shot = replay.shots[s];
        if (shot.tick > tick) break;
        if (isPulseLaunch(shot)) continue;
        from.set(shot.x, shot.y, shot.z);
        const age = (tick - shot.tick) / replay.tickRate;
        const hit = impactsByShot[s];
        const contact = hit?.impact ?? shot.npcImpact;
        const at = hit?.tick ?? shot.npcImpact?.tick;
        let far = Math.min(shot.maxRange ?? MISS_RANGE, MAX_RANGE);
        let travelled = age * BULLET_SPEED;
        if (contact) {
          direction.set(contact.x, contact.y, contact.z).sub(from);
          far = direction.length();
          direction.normalize();
        } else {
          if (travelled - TRACER_LENGTH >= far) continue;
          shotDirection(shot, direction);
        }
        let range = far;
        if (!hit && walls) {
          if (wallRanges[s] < 0) {
            parent.localToWorld(lastPoint.copy(from));
            worldDirection.copy(direction).transformDirection(parent.matrixWorld);
            // Trace long shots in sections so a diagonal ray doesn't query the entire map volume.
            for (let distance = 0; distance < far; distance += MISS_RANGE) {
              const length = Math.min(far - distance, MISS_RANGE);
              const wall = walls(lastPoint, worldDirection, length);
              if (wall < length) {
                range = distance + wall;
                break;
              }
              lastPoint.addScaledVector(worldDirection, length);
            }
            wallRanges[s] = range;
          } else range = wallRanges[s];
        }
        if (at !== undefined && range === far) {
          travelled = tick < at ? range * (tick - shot.tick) / (at - shot.tick)
            : range + (tick - at) * BULLET_SPEED / replay.tickRate;
        }
        const start = Math.max(0, travelled - TRACER_LENGTH);
        const reach = Math.min(range, TRACER_LENGTH);
        const model = heroes[shot.hero]?.model;
        offset.set(0, 0, 0);
        if (start < reach) {
          const muzzle = shot.trooper !== undefined ? trooperMuzzle?.(shot.trooper, shot.tick)
            : model?.object.visible ? model.muzzle : undefined;
          if (muzzle) {
            muzzle.getWorldPosition(offset);
            model?.lens?.project(offset);
            parent.worldToLocal(offset).sub(from);
            if (!(offset.lengthSq() <= 200 ** 2 && offset.dot(direction) < range)) offset.set(0, 0, 0);
          }
        }
        if (age < FLASH_SECONDS && orbCount < MAX_PROJECTILES / 2) {
          const size = (shot.hero >= 0 ? 6 : 3) * (1 - age / FLASH_SECONDS);
          lastPoint.copy(from).add(offset);
          orbs.setMatrixAt(orbCount, matrix.makeScale(size, size, size).setPosition(lastPoint));
          orbs.setColorAt(orbCount++, tint.copy(colorOf(shot.team)).multiplyScalar(4));
          glow(lastPoint, size * 4, colorOf(shot.team), 0.9);
        }
        if (start >= range) continue;
        // Join the animated barrel to the recorded ray without moving the impact.
        const end = Math.min(travelled, range);
        lastPoint.copy(from).addScaledVector(direction, start).addScaledVector(offset, Math.max(0, 1 - start / reach));
        from.addScaledVector(direction, end).addScaledVector(offset, Math.max(0, 1 - end / reach));
        const fade = 1 - Math.max(0, travelled - range) / TRACER_LENGTH;
        streak(lastPoint, from, colorOf(shot.team), 0.2 * fade, 3 * fade);
        if (travelled >= range && range > 0 && range < far) {
          glow(from.addScaledVector(direction, -2), 14 * fade, colorOf(shot.team), 1.4 * fade);
        }
      }

      for (let i = firstAtOrAfter(unitHits, tick, false) - 1; i >= 0; i--) {
        const hit = unitHits[i];
        const t = (tick - hit.tick) / (0.18 * replay.tickRate);
        if (t >= 1) break;
        if (hit.projectilePulse || (hit.periodicAbility && !hit.impact && !hit.melee)) continue;
        glow(from.set(hit.x, hit.y, hit.z), hit.crit ? 52 : 32, sand, 2.2 * (1 - t));
      }

      if (camera) effectView.multiplyMatrices(camera.matrixWorldInverse, parent.matrixWorld);
      for (const { field, rise } of fields) {
        const { launch, pulses } = field;
        if (tick >= field.end + replay.tickRate * 0.5) continue;
        if (tick < field.tick) {
          if (!launch || tick < launch.tick || rise === undefined || orbCount >= MAX_PROJECTILES) continue;
          const duration = field.tick - launch.tick;
          const t = (tick - launch.tick) / duration;
          from.set(launch.x, launch.y, launch.z);
          discharge.set(field.x, field.y, field.z);
          const tail = Math.max(0, t - 0.08 * replay.tickRate / duration);
          for (let j = 0; j <= TRAIL_SEGMENTS; j++) {
            const u = THREE.MathUtils.lerp(tail, t, j / TRAIL_SEGMENTS);
            direction.lerpVectors(from, discharge, u);
            direction.z += rise * u * (1 - u);
            if (j) streak(lastPoint, direction, pulseColor, (j - 1) / 3, j / 3);
            lastPoint.copy(direction);
          }
          const size = 7 * effectScale(direction, 28, camera);
          if (!size) continue;
          orbs.setMatrixAt(orbCount, matrix.makeScale(size, size, size).setPosition(direction));
          orbs.setColorAt(orbCount++, tint.copy(pulseColor).multiplyScalar(2));
          glow(direction, size * 4, pulseColor, 0.8);
          continue;
        }
        const pulse = lastAtOrBefore(pulses, tick);
        if (!pulse) continue;
        const t = (tick - pulse.tick) / (0.5 * replay.tickRate);
        if (t >= 1) continue;
        from.set(field.x, field.y, field.z + 3);
        const light = (1 - t) ** 2;
        const size = 96 * effectScale(from, 96, camera);
        if (size) glow(from, size, pulseColor, 1.5 * light);
        if (impactCount < MAX_PROJECTILES) {
          const radius = pulse.radius * (1 - 0.95 * light);
          impacts.setMatrixAt(impactCount, matrix.makeScale(radius, radius, 1).setPosition(from));
          impacts.setColorAt(impactCount++, tint.copy(pulseColor).multiplyScalar(light));
        }
        for (let j = 0; j <= 64; j++) {
          const angle = Math.PI * j / 32;
          direction.set(Math.cos(angle) * pulse.radius, Math.sin(angle) * pulse.radius, 0).add(from);
          if (j) streak(lastPoint, direction, pulseColor, 0.9 * (1 - t), 0.9 * (1 - t));
          lastPoint.copy(direction);
        }
      }

      for (let i = firstAtOrAfter(meleeOrbs, tick, false) - 1; i >= 0; i--) {
        const hit = meleeOrbs[i];
        const t = (tick - hit.tick) / (0.18 * replay.tickRate);
        if (t >= 1) break;
        from.set(hit.x, hit.y, hit.z);
        const factor = effectScale(from, 34, camera);
        if (factor) glow(from, 34 * factor, mint, 2 * (1 - t) * Math.sqrt(factor));
      }

      const team = followed >= 0 ? replay.heroes[followed].team : undefined;
      for (const orb of soulOrbs) {
        if (orbCount >= MAX_PROJECTILES) break;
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
        orbs.setMatrixAt(orbCount, matrix.makeScale(size, size, size * 1.2).setPosition(from));
        orbs.setColorAt(orbCount++, tint.copy(color).multiplyScalar(1.7 * light));
        glow(from, size * 4, color, 0.7 * light);
        for (let j = 0; j < 3; j++) {
          const angle = phase + 2.1 * j;
          lastPoint.set(Math.cos(angle), Math.sin(angle), 0.7 * Math.sin(phase + j)).multiplyScalar(size * 1.45).add(from);
          glow(lastPoint, size * 0.63, color, 1.5 * light);
        }
      }

      for (let i = firstAtOrAfter(awards, tick, false) - 1; i >= 0; i--) {
        const award = awards[i];
        const t = (tick - award.tick) / (0.3 * replay.tickRate);
        if (t >= 1) break;
        const color = award.denied ? deny : mint;
        from.set(award.x, award.y, award.z);
        const factor = effectScale(from, 68, camera);
        if (!factor) continue;
        const light = Math.sqrt(factor);
        glow(from, 68 * factor, color, 2 * (1 - t) ** 2 * light);
        for (let j = 0; j < 8; j++) {
          const angle = award.handle + j * 2.4;
          direction.set(Math.cos(angle), Math.sin(angle), 0.5 + Math.sin(j * 3.7)).multiplyScalar(48 * Math.sqrt(t) * factor);
          lastPoint.copy(from).addScaledVector(direction, 0.55 + t * 0.4);
          streak(lastPoint, direction.add(from), color, 0, 4 * (1 - t) * light);
        }
      }

      for (const { projectile, start, end, color, bolt, rocket, electric, blast, pickup } of flights) {
        if (tick < start || tick >= end + replay.tickRate * 0.24) continue;
        if (electric) {
          lightning(projectile, color, tick);
          if (tick >= end + replay.ticksPerSample) continue;
        }
        const age = (tick - end) / replay.tickRate;
        if (!electric && age > 0) {
          if (pickup || impactCount >= MAX_PROJECTILES) continue;
          const t = age / 0.24;
          const radius = THREE.MathUtils.clamp(projectile.radius, blast ? 85 : 40, 220) * Math.sqrt(t);
          from.fromArray(projectile.pos, projectile.pos.length - 3);
          from.z += 2;
          matrix.makeScale(radius, radius, 1).setPosition(from);
          impacts.setMatrixAt(impactCount, matrix);
          impacts.setColorAt(impactCount++, tint.copy(color).multiplyScalar(2 * (1 - t)));
          glow(from, radius * 1.6, color, (blast ? 3 : 1) * (1 - t) ** 2);
          if (blast) {
            for (let i = 0; i < 14; i++) {
              const angle = start + i * 2.4;
              const speed = 175 + (i * 73 % 220);
              direction.set(Math.cos(angle), Math.sin(angle), 0.35 + i % 5 * 0.22).multiplyScalar(speed);
              const before = age * 0.7;
              lastPoint.copy(from).addScaledVector(direction, before);
              lastPoint.z -= 400 * before * before;
              direction.multiplyScalar(age).add(from);
              direction.z -= 400 * age * age;
              streak(lastPoint, direction, color, 0, 4 * (1 - t));
            }
          }
          continue;
        }
        if (orbCount >= MAX_PROJECTILES || !sampleProjectile(replay, projectile, Math.min(tick, end), head)) continue;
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
        along.identity();
        for (let segment = 0; segment < TRAIL_SEGMENTS; segment++) {
          const at = Math.max(trailStart, tick - trail * (segment + 1) / TRAIL_SEGMENTS);
          if (!sampleProjectile(replay, projectile, at, tail)) break;
          direction.fromArray(head).sub(lastPoint.fromArray(tail));
          if (direction.lengthSq() > 0.01) {
            if (bolt && !segment) along.setFromUnitVectors(axis, direction.normalize());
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
        matrix.compose(from, along, scale.set(size, size, bolt ? 18 : size));
        orbs.setMatrixAt(orbCount, matrix);
        orbs.setColorAt(orbCount++, tint.copy(color).multiplyScalar(2.5));
      }
      updateInstances(glows, glowCount);
      updateInstances(impacts, impactCount);
      updateInstances(orbs, orbCount);
      geometry.instanceCount = drawn;
      upload((geometry.attributes.instanceStart as THREE.InterleavedBufferAttribute).data, drawn);
      upload((geometry.attributes.instanceColorStart as THREE.InterleavedBufferAttribute).data, drawn);
    },
  };
}
