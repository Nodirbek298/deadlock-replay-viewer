import * as THREE from 'three';

import { AT, axesOf, ROW } from './effectSim.ts';
import type { Num, System } from './effectSim.ts';
import { TOON } from './heroShading.ts';
import { CHARACTER, EFFECT_MODEL, LIGHT_AT, LIGHT_ON } from './lighting.ts';

/** At once in the picture. Past that, the nearest. */
const MAX_LIGHTS = 32;
const RADIUS = AT[3], COLOR = AT[6], ALPHA = AT[7];
/** Share of a light's range where the game matches its inverse square to the falloff that the effect asks for. */
const MATCHED = 0.15;
/** Below this brightness the game ends a light. */
const DARK = 0.001;
/** Share of a light's range that it fades out over, where the effect does not say. */
const SKIRT = 0.25;
/** What a lumen spread over a whole sphere is worth. */
const LUMEN = 10;

/** The way from the eye to what a pixel shows. `place.xyz` is that way for a depth of 1. */
export const BEHIND = `
  uniform highp sampler2D sceneDepth;
  uniform vec2 view;
  float behindAt(ivec2 pixel) {
    float z = texelFetch(sceneDepth, pixel, 0).r;
    return view.x * view.y / (view.y - z * (view.y - view.x));
  }

  /** The way from a point on a surface to the pixel beside it, taken on whichever side is the same surface. */
  vec3 beside(vec3 way, ivec2 pixel, ivec2 step, vec3 ray, float here) {
    float before = behindAt(pixel - step), after = behindAt(pixel + step);
    return abs(before - here) < abs(after - here) ? way * here - (way - ray) * before : (way + ray) * after - way * here;
  }
`;

const vertexShader = `
  uniform vec4 frame;
  varying vec3 place;
  void main() {
    gl_Position = vec4(mix(frame.xy, frame.zw, position.xy), 0.0, 1.0);
    place = transpose(mat3(modelViewMatrix)) * vec3(gl_Position.x / projectionMatrix[0][0], gl_Position.y / projectionMatrix[1][1], -1.0);
  }`;

const fragmentShader = `
  uniform sampler2D sceneColor;
  uniform vec3 eye, haze;
  uniform vec2 hazeRange;
  // The place from the eye and the range of each light, then its color and how fast it fades before its end.
  // Positive w holds a beam's inverse squared length. Negative w shifts a spotlight's scaled cosine.
  uniform vec4 lights[${MAX_LIGHTS * 3}];
  uniform int count;
  varying vec3 place;
  ${LIGHT_AT}
  ${LIGHT_ON}
  ${TOON}
  ${BEHIND}
  void main() {
    ivec2 pixel = ivec2(gl_FragCoord.xy);
    float behind = behindAt(pixel);
    vec3 at = place * behind;
    vec3 outward = normalize(cross(beside(place, pixel, ivec2(1, 0), dFdx(place), behind), beside(place, pixel, ivec2(0, 1), dFdy(place), behind)));
    if (dot(outward, place) > 0.0) outward = -outward;
    vec3 sum = vec3(0.0);
    for (int i = 0; i < count; i++) {
      vec4 light = lights[i * 3], color = lights[i * 3 + 1], span = lights[i * 3 + 2];
      vec3 to = light.xyz - at;
      vec3 closest = span.w > 0.0 ? to + span.xyz * clamp(-dot(to, span.xyz) * span.w, 0.0, 1.0) : to;
      float square = dot(closest, closest);
      if (square >= light.w * light.w) continue;
      float away = sqrt(square);
      float diffuse;
      if (span.w > 0.0) {
        // Integrate cosine over squared distance along the beam, independent of its particle count.
        vec3 end = to + span.xyz;
        float a = max(length(to), 1e-3), b = max(length(end), 1e-3);
        diffuse = dot(outward, to / a + end / b) / max(a * b + dot(to, end), 1.0);
      } else {
        vec3 direction = to / max(away, 1e-3);
        diffuse = dot(outward, direction);
        if (color.w > 0.0) diffuse /= max(square, 1.0);
        if (span.w < 0.0) diffuse *= smoothstep(0.0, 1.0, dot(-direction, span.xyz) + span.w);
      }
      sum += color.rgb * max(0.0, diffuse) * smoothstep(0.0, 1.0, (1.0 - away / light.w) * abs(color.w));
    }
    // Also leaves out what is not a number, which bloom would spread.
    if (!(sum.r + sum.g + sum.b > 0.0)) discard;
    // What a surface shows is its color times the light it is drawn with, which gives its color.
    vec4 scene = texelFetch(sceneColor, pixel, 0);
    vec3 seen = max(scene.rgb - haze * clamp((behind - hazeRange.x) / (hazeRange.y - hazeRange.x), 0.0, 1.0), 0.0);
    vec3 baked = vec3(0.4);
    if (textureSize(lightColor, 0).x > 1) {
      baked = scene.a > ${CHARACTER / 2}.0 && scene.a < ${(CHARACTER + EFFECT_MODEL) / 2}.0
        ? toonTone(lightColorAt(eye + at)) * exposed(toonFrom(toonUp(0.5 + 0.5 * dot(toonPrimary(vec3(viewMatrix[0][2], -viewMatrix[2][2], 0.0)), outward)), -at))
        : lightOn(eye + at + outward * 24.0, outward);
    }
    vec3 own = seen / max(baked, 1e-3);
    gl_FragColor = vec4(own / max(1.0, max(own.r, max(own.g, own.b))) * sum, 0.0);
  }`;

export interface Lamp {
  beam?: boolean;
  cone?: { inner: Num; outer: Num; half?: number };
  /** Lumens if it has a skirt, per meter for a beam. */
  intensity: Num;
  /** Its range, or without a skirt how many times that is its particle's radius. */
  reach: Num;
  linearity: Num;
  /** Share of its range that it fades out over. */
  skirt?: Num;
  scale: (s: System, i: number, out: number[]) => void;
}

export const lightMaterial = (uniforms: Record<string, THREE.IUniform> = {}) => new THREE.ShaderMaterial({
  uniforms, vertexShader, fragmentShader,
  transparent: true, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide,
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
});

/** Lights the picture around particles as the game's deferred lighting does, without the shine. */
export function createEffectLights(world: THREE.Object3D, shared: Record<string, THREE.IUniform>, toLinear: (x: number) => number, unseen: (x: number, y: number, z: number, reach: number) => boolean) {
  const lights = new Float32Array(MAX_LIGHTS * 12), scaled = [1, 1, 1], color = [0, 0, 0];
  const count = { value: 0 }, frame = { value: new THREE.Vector4() };
  const material = lightMaterial({ ...shared, lights: { value: lights }, count, frame });
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 2, 1, 3]);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = mesh.matrixAutoUpdate = false;
  mesh.matrixWorld.copy(world.matrixWorld);
  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = false;
  scene.add(mesh);
  const center = new THREE.Vector3(), axes = new Float32Array(9);
  let added = 0;

  return {
    scene,
    get count() { return count.value; },

    begin() {
      added = count.value = 0;
      frame.value.set(1, 1, -1, -1);
    },

    /** Systems come farthest first, so that the nearest lights are the ones kept. */
    add({ intensity, reach, linearity, skirt, scale, beam, cone }: Lamp, s: System, eye: THREE.Vector3, camera: THREE.PerspectiveCamera) {
      const { now } = s;
      const end = (beam ? s.count - 1 : s.count) * ROW;
      let step = ROW;
      if (beam) {
        // A uniform straight beam needs just one light. Keep the stops of color gradients.
        step = end;
        for (let i = ROW; i <= end; i += ROW) {
          const c = i + COLOR;
          if (now[c] !== now[COLOR] || now[c + 1] !== now[COLOR + 1] || now[c + 2] !== now[COLOR + 2]) {
            step = ROW;
            break;
          }
        }
      }
      for (let i = 0; i < end; i += step) {
        const last = beam ? i + step : i;
        let dx = 0, dy = 0, dz = 0, length = 0, alpha = now[i + ALPHA];
        if (beam) {
          dx = now[last] - now[i];
          dy = now[last + 1] - now[i + 1];
          dz = now[last + 2] - now[i + 2];
          length = Math.hypot(dx, dy, dz);
          if (!(length > 1e-3)) continue;
          for (let j = i + ROW; j <= last; j += ROW) alpha += now[j + ALPHA];
          alpha /= step / ROW + 1;
        }
        const strength = intensity(s, i) * alpha, radius = reach(s, i) * (skirt ? 1 : now[i + RADIUS]);
        if (!(strength > 0 && radius > 0)) continue;
        const x = now[i], y = now[i + 1], z = now[i + 2];
        if (unseen(x + dx / 2, y + dy / 2, z + dz / 2, radius + length / 2)) continue;
        scale(s, i, scaled);
        for (let k = 0; k < 3; k++) {
          const channel = (now[i + COLOR + k] + now[last + COLOR + k]) * 0.5;
          color[k] = toLinear(Math.min(1, Math.max(0, channel * scaled[k]))) * strength;
        }
        let range = radius, match = beam ? LUMEN * length * 0.0254 : LUMEN;
        if (cone?.half) match = 1;
        else if (!skirt) {
          const l = Math.min(1, Math.max(0, linearity(s, -1))), q = 1 - l;
          const line = l < 0.001 ? 0 : l, square = q < 0.001 ? 0 : q;
          // Intensity is how bright it is 100 units away.
          const full = square * 10000 + line * 100;
          const bright = (color[0] * 0.2126 + color[1] * 0.7152 + color[2] * 0.0722) * full / DARK;
          range = Math.min(radius, square ? (Math.sqrt(line * line + 4 * square * bright) - line) / (2 * square) : bright / line);
          const at = range * MATCHED;
          match = full * at / (line + square * at);
        }
        if (!(range > 0)) continue;
        const to = added++ % MAX_LIGHTS * 12;
        lights[to] = x - eye.x;
        lights[to + 1] = y - eye.y;
        lights[to + 2] = z - eye.z;
        lights[to + 3] = range;
        for (let k = 0; k < 3; k++) lights[to + 4 + k] = color[k] * match;
        // Negative means constant intensity up to the fade, whose midpoint is the authored half brightness.
        lights[to + 7] = cone?.half ? -0.5 / (1 - cone.half) : 1 / Math.max(1e-3, skirt ? skirt(s, i) : SKIRT);
        if (cone) {
          const radians = Math.PI / 180;
          axesOf(now[i + AT[20]] / radians, now[i + AT[12]] / radians, 0, axes);
          const outer = Math.cos(Math.min(90, cone.outer(s, i)) * radians);
          const width = Math.max(1e-5, Math.cos(cone.inner(s, i) * radians) - outer);
          for (let k = 0; k < 3; k++) lights[to + 8 + k] = axes[k] / width;
          lights[to + 11] = -outer / width;
        } else {
          lights[to + 8] = dx;
          lights[to + 9] = dy;
          lights[to + 10] = dz;
          lights[to + 11] = beam ? 1 / (length * length) : 0;
        }
        count.value = Math.min(added, MAX_LIGHTS);
        widen(center.set(x, y, z).applyMatrix4(mesh.matrixWorld).applyMatrix4(camera.matrixWorldInverse), range, camera);
        if (beam) widen(center.set(x + dx, y + dy, z + dz).applyMatrix4(mesh.matrixWorld).applyMatrix4(camera.matrixWorldInverse), range, camera);
      }
    },

    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };

  /** Makes room in the picture for all that a light can reach. */
  function widen({ x, y, z }: THREE.Vector3, range: number, { near, projectionMatrix: { elements } }: THREE.PerspectiveCamera) {
    const { value } = frame, close = -z - range, far = -z + range;
    if (close < near) {
      value.set(-1, -1, 1, 1);
      return;
    }
    const side = (from: number, scale: number, outer: number) => from * scale / (from * outer > 0 ? close : far);
    value.x = Math.max(-1, Math.min(value.x, side(x - range, elements[0], -1)));
    value.y = Math.max(-1, Math.min(value.y, side(y - range, elements[5], -1)));
    value.z = Math.min(1, Math.max(value.z, side(x + range, elements[0], 1)));
    value.w = Math.min(1, Math.max(value.w, side(y + range, elements[5], 1)));
  }
}
