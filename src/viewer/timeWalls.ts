import * as THREE from 'three';

import type { Replay, Team } from '../replay/types.ts';
import { HERO_ORDER } from './heroModel.ts';

export function createTimeWalls(replay: Replay, world: THREE.Object3D, teamColor: (team: Team) => string) {
  const geometry = new THREE.BoxGeometry();
  const walls = (replay.timeWalls ?? []).map(wall => {
    const { x, y, z, width, height, depth, pitch, yaw, roll } = wall;
    const material = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: {
        tint: { value: new THREE.Color(teamColor(replay.heroes[wall.hero].team)) },
        size: { value: new THREE.Vector2(width, height) },
        age: { value: 0 },
        remaining: { value: 1 },
      },
      vertexShader: `
        varying vec2 point;
        void main() {
          point = position.yz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform vec3 tint;
        uniform vec2 size;
        uniform float age, remaining;
        varying vec2 point;
        void main() {
          vec2 p = point * size;
          vec2 edge = (0.5 - abs(point)) * size;
          float border = min(edge.x, edge.y);
          float rim = exp(-0.25 * border);
          float d = length(p);
          float aa = max(0.7, fwidth(d));
          float ring = 1.0 - smoothstep(0.6, 0.6 + aa, abs(d - size.y * 0.395));
          float turn = atan(p.x, p.y + 0.0001) / 6.2831853 + 0.5;
          float ticks = smoothstep(0.92, 1.0, cos(75.39822 * turn)) * smoothstep(0.35, 0.39, d / size.y);
          float sweep = exp(-0.12 * abs(d - mod(age * 68.0, size.x * 0.6)));
          float arc = ring * (0.15 + 0.85 * step(turn, remaining));
          float light = rim + 0.54 * arc + 0.21 * sweep + 0.28 * ticks * step(d, size.y * 0.395);
          vec3 glow = mix(tint * 1.4, vec3(1.2, 1.5, 1.55), min(light, 1.0));
          gl_FragColor = vec4(glow, min(0.76, 0.10 + light * 0.64));
        }`,
    });
    const mesh = new THREE.Mesh(geometry, material);
    const rad = THREE.MathUtils.DEG2RAD;
    mesh.position.set(x, y, z);
    mesh.rotation.set(roll * rad, pitch * rad, yaw * rad, 'ZYX');
    mesh.scale.set(depth, width, height);
    mesh.renderOrder = HERO_ORDER + 1;
    mesh.visible = false;
    world.add(mesh);
    return { wall, mesh };
  });

  return (tick: number) => {
    for (const { wall, mesh } of walls) {
      mesh.visible = tick >= wall.tick && tick < wall.end;
      if (!mesh.visible) continue;
      mesh.material.uniforms.age.value = (tick - wall.tick) / replay.tickRate;
      mesh.material.uniforms.remaining.value = (wall.end - tick) / (wall.end - wall.tick);
    }
  };
}
