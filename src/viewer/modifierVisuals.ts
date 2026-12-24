import * as THREE from 'three';

import { sampleHero, type HeroState } from '../replay/sample.ts';
import { firstAtOrAfter, lastAtOrBefore } from '../replay/timeline.ts';
import type { ModifierEffect, Replay } from '../replay/types.ts';
import { HERO_ORDER, type HeroModel } from './heroModel.ts';
import { abilityColor, particles, SPRITE, SPRITE_GLSL } from './sprites.ts';

const BOMB = 0, WARNING = 1, LOCK = 2, FIRE = 3, TOXIC = 4, SHIELD = 5, STORM = 6, FLASH = 7, PULSE = 8, POP = 9;
const visuals: Record<string, number> = {
  citadel_ability_sticky_bomb: BOMB,
  ability_doorman_bomb: BOMB,
  ability_afterburn: FIRE,
  ability_flame_dash: FIRE,
  mirage_fire_beetles: FIRE,
  upgrade_spirit_burn: FIRE,
  upgrade_toxic_bullets: TOXIC,
  ability_bookworm_knightbarrier: SHIELD,
  citadel_ability_storm_cloud: STORM,
  ability_priest_flashbang: FLASH,
  citadel_ability_chrono_pulse_grenade: PULSE,
};

function appearance({ phase, ability }: ModifierEffect): [number, THREE.Color] | undefined {
  const kind = phase === 'warning' ? WARNING : phase === 'immobilized' ? LOCK : visuals[ability];
  return kind === undefined ? undefined : [kind, abilityColor(ability)!];
}

function modifierMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { particles: { value: particles } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    defines: { BOMB, WARNING, LOCK, FIRE, TOXIC, SHIELD, STORM, FLASH, PULSE, POP },
    vertexShader: `
      attribute vec3 effect;
      varying vec3 data, tint, eye, facing;
      varying vec2 surface;
      void main() {
        vec4 center = modelViewMatrix * instanceMatrix[3];
        vec3 size = vec3(instanceMatrix[0].x, instanceMatrix[1].y, instanceMatrix[2].z);
        vec4 p = modelViewMatrix * instanceMatrix * vec4(position, 1.);
        facing = normalMatrix * (normal / size);
        eye = -p.xyz;
        data = effect;
        float extent = max(size.x * projectionMatrix[0].x, size.z * projectionMatrix[1].y);
        tint = instanceColor * smoothstep(0.8, 1.65, -center.z / max(18., extent));
        surface = vec2(uv.x * 6.283185, position.z);
        gl_Position = projectionMatrix * p;
      }`,
    fragmentShader: `
      varying vec3 data, tint, eye, facing;
      varying vec2 surface;
      ${SPRITE_GLSL}
      float stripe(float v, float width) {
        return particle(${SPRITE.beam}., vec2(v / (1.6 * width + clamp(fwidth(v), 0.008, 0.1)), 0.));
      }
      void main() {
        int kind = int(data.x + 0.5);
        float t = data.y, a = surface.x, h = surface.y;
        float front = clamp(dot(normalize(eye), normalize(facing)), 0., 1.);
        float rim = pow(1. - front, 2.);
        float light;
        vec3 color = tint;
        if (kind == BOMB) {
          float beat = pow(0.5 + 0.5 * cos(14. * t), 3.);
          float belt = stripe(h, 0.105);
          color += (0.22 * belt + 0.7 * beat * pow(front, 8.)) * max(tint.r, tint.b);
          light = 0.35 + 1.6 * rim + (0.45 + beat) * belt + beat * front;
        } else if (kind == WARNING) {
          float segment = smoothstep(-0.3, 0., cos(12. * a - 8. * t));
          light = (0.5 + segment) * stripe(h + 0.38, 0.046) + segment * stripe(h - 0.12, 0.025);
        } else if (kind == LOCK) {
          float bars = stripe(sin(6. * a), 0.08) * (1. - smoothstep(0.55, 0.75, abs(h)));
          light = 1.4 * stripe(abs(h) - 0.55, 0.035) + 0.8 * bars;
        } else if (kind == FIRE || kind == TOXIC) {
          float col = a * 3.1831;
          float seed = fract(sin(floor(col) * 14.46 + 1.) * 791.97);
          float rise = fract(seed * 3. + t * (kind == FIRE ? 1.15 : 0.62));
          float x = fract(col) - 0.5 + 0.1 * sin(11. * rise + seed);
          float y = (h + 0.82 - 1.64 * rise) * (kind == FIRE ? 1.65 : 5.);
          float d = length(vec2(x, y));
          float spot = kind == FIRE ? particle(${SPRITE.flame}., 2.2 * vec2(x, y)) * 3. : 1.5 * stripe(d - 0.18, 0.042);
          light = spot * sin(3.14159 * rise);
        } else if (kind == SHIELD) {
          light = 0.04 + 0.94 * rim + 0.24 * stripe(h + 1. - 2. * fract(0.58 * t), 0.018);
        } else if (kind == STORM) {
          float wave = 0.42 * sin(a * 3. + t * 4.) + 0.085 * sin(a * 21. - floor(t * 16.));
          light = 1.7 * stripe(h - wave, 0.024) + 0.39 * rim;
        } else if (kind == FLASH) {
          light = (0.32 + 0.32 * cos(a * 10. + t * 3.)) * exp(-5. * h * h) * (1. + 0.5 * sin(t * 12.));
        } else if (kind == PULSE) {
          float bars = smoothstep(0.7, 1., cos(2. * max(data.z, 1.) * (a - t)));
          light = 0.65 * stripe(h, 0.03) + 1.2 * bars * stripe(h, 0.18);
        } else {
          light = (2. * rim + 0.58 * front) * (1. - data.z);
        }
        gl_FragColor = vec4(color * light, 1.);
      }`,
  });
}

const POP_SECONDS = 0.21;

export function createModifierVisuals(replay: Replay, world: THREE.Group,
  heroes: { group: THREE.Group; model: HeroModel | null }[]) {
  const events = replay.modifiers ?? [];
  if (!events.length) return () => {};
  const damage = replay.incoming?.filter(h => h.ability === 'citadel_ability_sticky_bomb' && h.damage > 0) ?? [];
  const state = {} as HeroState;
  let span = 0;
  const entries = events.flatMap(event => {
    const style = appearance(event);
    if (!style || !heroes[event.to]) return [];
    const [kind, tint] = style;
    const { tick, end, to, from } = event;
    let impact: THREE.Vector3 | undefined;
    // Expiration alone can also mean a cleanse or a slot replacement.
    if (event.ability === 'citadel_ability_sticky_bomb' &&
      damage.some(h => h.tick === end && h.attacker === from && h.victim === to)) {
      sampleHero(replay, replay.heroes[to], end, state);
      impact = new THREE.Vector3(state.x, state.y, state.z + state.viewHeight * 0.68);
    }
    span = Math.max(span, end - tick + (impact ? replay.tickRate * POP_SECONDS : 0));
    return [{ tick, event, kind, color: tint, impact }];
  });
  if (!entries.length) return () => {};

  const geometry = new THREE.SphereGeometry(1, 32, 20).rotateX(Math.PI / 2);
  const data = new THREE.InstancedBufferAttribute(new Float32Array(entries.length * 3), 3);
  geometry.setAttribute('effect', data);
  const mesh = new THREE.InstancedMesh(geometry, modifierMaterial(), entries.length);
  mesh.frustumCulled = mesh.visible = false;
  mesh.renderOrder = HERO_ORDER + 1;
  world.add(mesh);
  const shoulders = new WeakMap<HeroModel, THREE.Object3D | null>();
  const point = new THREE.Vector3();
  const matrix = new THREE.Matrix4();

  return (tick: number) => {
    mesh.count = 0;
    const sample = Math.floor(tick / replay.ticksPerSample);
    for (let i = firstAtOrAfter(entries, tick, false) - 1; i >= 0; i--) {
      const { event, kind, color, impact } = entries[i];
      if (tick - event.tick >= span) break;
      const { group, model } = heroes[event.to];
      const scale = group.scale.x;
      if (tick >= event.end) {
        const t = (tick - event.end) / (replay.tickRate * POP_SECONDS);
        if (!impact || t >= 1) continue;
        const size = scale * (12 + 57 * Math.sqrt(t));
        matrix.makeScale(size, size, size).setPosition(impact);
        data.setXYZ(mesh.count, POP, 0, t);
      } else {
        if (!group.visible || !replay.heroes[event.to].health[sample] || (model && !model.object.visible)) continue;
        const head = model?.head;
        if (head) world.worldToLocal(head.getWorldPosition(point));
        else point.copy(group.position).setZ(group.position.z + scale * 112);
        const height = THREE.MathUtils.clamp(point.z - group.position.z, scale * 55, scale * 170);
        let width = scale * 48, vertical = height * 0.66;
        if (kind === BOMB) {
          if (model && !shoulders.has(model)) shoulders.set(model, model.object.getObjectByName('arm_upper_R') ?? null);
          const shoulder = model && shoulders.get(model);
          if (shoulder) world.worldToLocal(shoulder.getWorldPosition(point));
          else point.lerp(group.position, 0.2);
          const reach = (shoulder ? 13 : 33) * scale;
          point.x += Math.sin(group.rotation.z) * reach;
          point.y -= Math.cos(group.rotation.z) * reach;
          width = vertical = scale * 11;
        } else if (kind === FLASH) width = vertical = 30 * scale;
        else {
          point.lerp(group.position, 0.48);
          if (kind === WARNING || kind === PULSE) vertical = height * 0.28;
          if (kind === FIRE || kind === TOXIC) width = scale * 35;
        }
        if (model?.lens) world.worldToLocal(model.lens.project(world.localToWorld(point)));
        matrix.makeScale(width, width, vertical).setPosition(point);
        const stacks = event.stacks && lastAtOrBefore(event.stacks, tick)?.count;
        data.setXYZ(mesh.count, kind, (tick - event.tick) / replay.tickRate, stacks ?? 1);
      }
      mesh.setMatrixAt(mesh.count, matrix);
      mesh.setColorAt(mesh.count++, color);
    }
    mesh.visible = mesh.count > 0;
    if (!mesh.visible) return;
    mesh.instanceMatrix.needsUpdate = data.needsUpdate = true;
    mesh.instanceColor!.needsUpdate = true;
  };
}
