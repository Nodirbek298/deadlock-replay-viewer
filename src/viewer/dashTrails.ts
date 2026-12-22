import * as THREE from 'three';

import { sampleHero } from '../replay/sample.ts';
import type { HeroState } from '../replay/sample.ts';
import { DASH } from '../replay/types.ts';
import type { HeroTrack, Replay } from '../replay/types.ts';
import { HERO_ORDER } from './heroModel.ts';
import type { HeroModel } from './heroModel.ts';

const STEPS = 96;
const TRAIL_SECONDS = 0.2;
const LIFE = 0.09;

export function createDashTrails(replay: Replay, world: THREE.Group,
  heroes: { hero: HeroTrack; group: THREE.Group; model: HeroModel | null }[]) {
  const shiv = heroes.find(({ hero }) => hero.heroId === 19);
  if (!shiv) return () => {};
  const jets = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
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
      void main() {
        float d = dot(offset, offset);
        float flare = exp(-4.0*d) * (1.0-smoothstep(0.6, 1.0, d));
        gl_FragColor = vec4(vec3(0.01, 1.0, 0.73) * flare * strength, 1.0);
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
