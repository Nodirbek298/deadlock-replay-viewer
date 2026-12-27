import * as THREE from 'three';

import { HERO_ORDER } from './heroModel.ts';

const MAX_BARS = 256;

/** The upright health bars beside troopers' heads, 4 by 15 units, brighter to pure white as health runs out. */
export function createTrooperBars() {
  const quad = new THREE.PlaneGeometry();
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute('position', quad.attributes.position);
  const heads = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BARS * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const states = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BARS * 2), 2).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('head', heads);
  geometry.setAttribute('state', states);
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { teams: { value: [new THREE.Color('#e7b659'), new THREE.Color('#5b79e6')] } },
    vertexShader: `
      attribute vec3 head;
      attribute vec2 state;
      varying vec2 at;
      varying vec2 health;
      void main() {
        at = position.xy + 0.5;
        health = state;
        vec4 view = modelViewMatrix * vec4(head, 1.0);
        view.xy += vec2(15.0, 2.5) + position.xy * vec2(4.0, 15.0);
        gl_Position = projectionMatrix * view;
        // The head it belongs to does not cover the bar.
        vec4 nearer = projectionMatrix * (view + vec4(0.0, 0.0, 29.0, 0.0));
        gl_Position.z = nearer.z / nearer.w * gl_Position.w;
      }`,
    fragmentShader: `
      uniform vec3 teams[2];
      varying vec2 at;
      varying vec2 health;
      void main() {
        float left = health.x;
        float light = left < 0.31 ? mix(50.0, 12.5, smoothstep(0.208, 0.31, left)) : mix(12.5, 1.0, smoothstep(0.31, 0.43, left));
        vec3 fill = min(teams[int(health.y + 0.5)] * light, vec3(4.0));
        gl_FragColor = at.y < 0.1 + 0.9 * left ? vec4(fill, 1.0) : vec4(0.0, 0.0, 0.0, 0.765);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = HERO_ORDER + 1;
  mesh.frustumCulled = false;
  let count = 0;
  return {
    mesh,
    clear() { count = 0; },
    add(head: THREE.Vector3, health: number, team: number) {
      if (count >= MAX_BARS) return;
      heads.setXYZ(count, head.x, head.y, head.z);
      states.setXY(count++, health, team);
    },
    flush() {
      geometry.instanceCount = count;
      mesh.visible = count > 0;
      heads.needsUpdate = states.needsUpdate = mesh.visible;
    },
  };
}
