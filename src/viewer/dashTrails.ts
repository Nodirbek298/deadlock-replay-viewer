import * as THREE from 'three';

import { sampleHero } from '../replay/sample.ts';
import type { HeroState } from '../replay/sample.ts';
import { DASH, ON_GROUND } from '../replay/types.ts';
import type { HeroTrack, Replay } from '../replay/types.ts';
import { HERO_ORDER } from './heroModel.ts';
import type { HeroModel } from './heroModel.ts';
import { abilityColor, createSprites, particles, SPRITE, SPRITE_GLSL } from './sprites.ts';

const STEPS = 96;
const TRAIL_SECONDS = 0.2;
const LIFE = 0.09;

/** The rings and the trail of the game's air_dash particles, for every hero. */
function createAirDashes(replay: Replay, world: THREE.Group, heroes: { hero: HeroTrack; group: THREE.Group; model: HeroModel | null }[]) {
  const RING_SECONDS = 0.7;
  const TRAIL_STEPS = 12;
  const sprites = createSprites(heroes.length * (TRAIL_STEPS + 2));
  world.add(sprites.mesh);
  const blue = abilityColor('dash')!;
  const state = {} as HeroState;
  const from = new THREE.Vector3();
  const to = new THREE.Vector3();
  const step = replay.ticksPerSample;
  const inAir = (moves: number) => (moves & DASH) && !(moves & ON_GROUND);
  const place = (hero: HeroTrack, tick: number, out: THREE.Vector3) => {
    const { x, y, z } = sampleHero(replay, hero, tick, state);
    return out.set(x, y, z + 40);
  };
  return (tick: number) => {
    sprites.clear();
    const at = Math.floor(tick / step);
    const window = Math.ceil(RING_SECONDS * replay.tickRate / step);
    for (const { hero, group } of heroes) {
      if (!group.visible || !hero.health[at]) continue;
      let last = at;
      while (last > at - window && last > 0 && !inAir(hero.moves[last])) last--;
      if (last < 1 || !inAir(hero.moves[last])) continue;
      let first = last;
      while (first > 0 && inAir(hero.moves[first - 1])) first--;
      const age = (tick - first * step) / replay.tickRate;
      place(hero, first * step, from);
      const heading = place(hero, (first + 1) * step, to).sub(from);
      if (age < RING_SECONDS && heading.lengthSq() > 1) {
        const t = age / RING_SECONDS;
        heading.normalize();
        for (const radius of [40, 72]) sprites.lying(from, 5 + radius * (1 - (1 - t) ** 3), blue, 0.45 * (1 - t), SPRITE.ring, heading);
      }
      for (let i = 0; i < TRAIL_STEPS; i++) {
        const newer = tick - i * TRAIL_SECONDS * replay.tickRate / TRAIL_STEPS;
        const older = newer - TRAIL_SECONDS * replay.tickRate / TRAIL_STEPS;
        if (older < first * step) break;
        if (newer > (last + 1) * step) continue;
        place(hero, older, from);
        place(hero, newer, to).sub(from);
        sprites.stretched(from, to, 6, blue, 0.6 * (1 - i / TRAIL_STEPS), SPRITE.beam);
      }
    }
    sprites.flush();
  };
}

export function createDashTrails(replay: Replay, world: THREE.Group,
  heroes: { hero: HeroTrack; group: THREE.Group; model: HeroModel | null }[]) {
  const jets = createBootJets(replay, world, heroes);
  const airDashes = createAirDashes(replay, world, heroes);
  return (tick: number) => {
    jets(tick);
    airDashes(tick);
  };
}

function createBootJets(replay: Replay, world: THREE.Group,
  heroes: { hero: HeroTrack; group: THREE.Group; model: HeroModel | null }[]) {
  const shiv = heroes.find(({ hero }) => hero.heroId === 19);
  if (!shiv) return () => {};
  const jets = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { particles: { value: particles } },
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    vertexShader: `
      varying vec2 offset;
      varying float strength;
      void main() {
        offset = position.xy;
        vec4 center = modelViewMatrix * instanceMatrix[3];
        strength = instanceMatrix[1].y * smoothstep(12.0, 55.0, -center.z);
        center.xy += offset * instanceMatrix[0].x;
        gl_Position = projectionMatrix * center;
      }`,
    fragmentShader: `
      varying vec2 offset;
      varying float strength;
      ${SPRITE_GLSL}
      void main() {
        vec3 color = mix(vec3(0.0, 0.8, 0.3), vec3(0.01, 1.0, 0.73), smoothstep(0.0, 0.2, strength));
        gl_FragColor = vec4(color * particle(${SPRITE.disc}.0, offset) * strength, 1.0);
      }`,
  }), 2 * STEPS);
  jets.frustumCulled = jets.visible = false;
  jets.renderOrder = HERO_ORDER + 1;
  world.add(jets);

  const step = replay.ticksPerSample;
  const { hero, group } = shiv;
  const jet = new THREE.Vector3();
  const point = new THREE.Vector3();
  const frame = new THREE.Matrix4();
  const past = {} as HeroState;
  let sockets: (THREE.Object3D | undefined)[] | undefined;
  return (tick: number) => {
    jets.visible = false;
    jets.count = 0;
    const { model } = shiv;
    const at = Math.floor(tick / step);
    if (!model?.object.visible || !group.visible || !hero.health[at]) return;
    let last = at;
    const span = LIFE * replay.tickRate;
    while (last >= 0 && !(hero.moves[last] & DASH)) {
      if (tick - (last + 1) * step >= span || !hero.health[last]) return;
      last--;
    }
    if (last < 0) return;
    const fade = 1 - THREE.MathUtils.smoothstep(tick - (last + 1) * step, 0, span);
    if (!fade) return;
    sockets ??= ['jet_0_L', 'jet_0_R'].map((name) => model.object.getObjectByName(name));
    for (const socket of sockets) {
      if (!socket) continue;
      world.worldToLocal(socket.getWorldPosition(jet));
      for (let i = 0; i < STEPS; i++) {
        const age = i / STEPS;
        const when = tick - age * replay.tickRate * TRAIL_SECONDS;
        if (when < 0 || (when < last * step && !(hero.moves[Math.floor(when / step)] & DASH))) break;
        point.copy(jet);
        if (i) {
          sampleHero(replay, hero, when, past);
          point.x += past.x - group.position.x;
          point.y += past.y - group.position.y;
          point.z += past.z - group.position.z + age * 10;
          if (point.distanceToSquared(jet) > 200 ** 2) break;
        }
        if (model.lens) world.worldToLocal(model.lens.project(world.localToWorld(point)));
        const radius = (i ? 3.3 - 0.9 * age : 10) * group.scale.x;
        const light = i ? 0.17 * (1 - age) : 1.15;
        frame.makeScale(radius, fade * light, radius).setPosition(point);
        jets.setMatrixAt(jets.count++, frame);
      }
    }
    jets.visible = jets.count > 0;
    if (jets.visible) jets.instanceMatrix.needsUpdate = true;
  };
}
