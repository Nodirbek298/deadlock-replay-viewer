import * as THREE from 'three';

import { isStanding } from '../replay/sample.ts';
import { firstAtOrAfter, objectiveStatus } from '../replay/timeline.ts';
import type { Objective } from '../replay/types.ts';

function patronCore(color: THREE.Color) {
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { tint: { value: color }, heart: { value: false }, age: { value: 0 }, strength: { value: 0 } },
    vertexShader: `
      varying vec3 axis, eye, facing;
      varying float visibility;
      void main() {
        vec4 p = modelViewMatrix * vec4(position, 1.);
        float distanceInRadii = length(modelViewMatrix[3].xyz) / length(modelViewMatrix[0].xyz);
        visibility = smoothstep(1., 1.6, distanceInRadii) * mix(0.22, 1., smoothstep(1.6, 4., distanceInRadii));
        axis = position;
        eye = -p.xyz;
        facing = normalMatrix * normal;
        gl_Position = projectionMatrix * p;
      }`,
    fragmentShader: `
      varying vec3 axis, eye, facing;
      varying float visibility;
      uniform vec3 tint;
      uniform bool heart;
      uniform float age, strength;
      void main() {
        vec3 p = normalize(axis);
        float facingEye = clamp(dot(normalize(facing), normalize(eye)), 0., 1.);
        float d = 1. - facingEye * facingEye;
        float a = age * 0.62;
        vec3 direction = vec3(0.8 * cos(a), 0.8 * sin(a), 0.6);
        float band = dot(p, direction) + 0.06 * sin(8. * p.y + age * 2.);
        float line = 1. - smoothstep(0., 0.012 + fwidth(band), abs(band));
        float rim = pow(1. - facingEye, 2.);
        float glow = exp(-5. * d) * (0.64 + 0.12 * sin(3. * age));
        vec3 light = heart ? mix(tint, vec3(1.), 0.45) * 1.3 * exp(-4.5 * d)
                           : tint * (glow + 0.26 * rim + 0.42 * line);
        gl_FragColor = vec4(light * strength * visibility, 1.);
      }`,
  });
  const shell = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), material);
  const center = material.clone();
  center.uniforms = { ...material.uniforms, heart: { value: true } };
  const heart = new THREE.Mesh(shell.geometry, center);
  heart.scale.setScalar(0.48);
  shell.add(heart);
  return shell;
}

export function createObjectivePose(objective: Objective, color: THREE.Color, tickRate: number) {
  const { turns, scales, core } = objective;
  const body = new THREE.Group();
  const group = new THREE.Group().add(body);
  group.position.set(objective.x, objective.y, objective.z);
  const focus = core && patronCore(color);
  if (focus && core) {
    focus.position.set(core.x, core.y, core.z).sub(group.position);
    focus.scale.setScalar(core.height);
    group.add(focus);
  }

  function update(tick: number) {
    group.visible = isStanding(objective, tick);
    const status = core && objectiveStatus(objective, tick);
    const exposed = !!status?.core;
    body.visible = group.visible && !exposed;
    if (focus && core) {
      focus.visible = group.visible && exposed;
      if (focus.visible) {
        const age = (tick - core.tick) / tickRate;
        focus.material.uniforms.age.value = age;
        focus.material.uniforms.strength.value = (status?.transforming ? 0.55 : 1) * THREE.MathUtils.smoothstep(age, -0.15, 0.35);
      }
    }
    if (!body.visible) return;
    let yaw = objective.yaw;
    if (turns) {
      const next = firstAtOrAfter(turns, tick, false);
      yaw = turns[next - 1]?.yaw ?? yaw;
      const turn = turns[next];
      // Sparse tracks hold their value right up to the last tick before the change.
      if (turn && turn.tick - tick < 1) yaw += ((turn.yaw - yaw + 540) % 360 - 180) * (1 + tick - turn.tick);
    }
    body.rotation.z = THREE.MathUtils.degToRad(yaw);
    if (scales) {
      const next = firstAtOrAfter(scales, tick, false);
      const scale = scales[next - 1]?.scale ?? 1;
      const to = scales[next];
      body.scale.setScalar(to && to.tick - tick < 1 ? THREE.MathUtils.lerp(scale, to.scale, 1 + tick - to.tick) : scale);
    }
  }
  return { group, body, focus, update };
}
