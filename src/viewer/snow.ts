import * as THREE from 'three';

import { isFoliage } from './walls.ts';

const SIZE = 1024;
const SCALE = SIZE / 22000;
const CENTER = SIZE / 2 - 0.5;
const SKIP = /nosnowocclusion|portal|foliage|shrub|(?:^|_)tree(?:_|$)|grass|leaves|ivy_|plant|fern|flower|bush|candle|signage|ornament|lamp|light|smoke|decal|trash|newspaper|wreath|decoration|_prop(?:_|$)|^simple_metal_a$/;

/** Highest solid surface at each texel center, before the Z-up map joins the viewer scene. Adds to `texture` if given. */
export function snowExposure(meshes: THREE.Mesh[], texture = new THREE.DataTexture(
  new Float32Array(SIZE * SIZE).fill(-65536), SIZE, SIZE, THREE.RedFormat, THREE.FloatType)) {
  const heights = texture.image.data as Float32Array;
  const identity = new THREE.Matrix4();
  for (const mesh of meshes) {
    const material = mesh.material;
    if (Array.isArray(material) || !material.depthWrite || material.transparent || material.alphaTest ||
        isFoliage(material.name) || SKIP.test(material.name)) continue;
    mesh.updateWorldMatrix(true, false);
    const { position } = mesh.geometry.attributes;
    const vertices = mesh.matrixWorld.equals(identity) ? position : position.clone().applyMatrix4(mesh.matrixWorld);
    const index = mesh.geometry.index?.array;
    const count = index?.length ?? vertices.count;
    for (let i = 0; i < count; i += 3) {
      const a = index ? index[i] : i;
      const b = index ? index[i + 1] : i + 1;
      const c = index ? index[i + 2] : i + 2;
      const ax = vertices.getX(a) * SCALE + CENTER;
      const ay = vertices.getY(a) * SCALE + CENTER;
      const bx = vertices.getX(b) * SCALE + CENTER;
      const by = vertices.getY(b) * SCALE + CENTER;
      const cx = vertices.getX(c) * SCALE + CENTER;
      const cy = vertices.getY(c) * SCALE + CENTER;
      const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(det) < 0.02) continue;
      const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx)));
      const x1 = Math.min(SIZE - 1, Math.floor(Math.max(ax, bx, cx)));
      const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy)));
      const y1 = Math.min(SIZE - 1, Math.floor(Math.max(ay, by, cy)));
      const az = vertices.getZ(a);
      const dzB = vertices.getZ(b) - az;
      const dzC = vertices.getZ(c) - az;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const u = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / det;
          const v = ((y - ay) * (bx - ax) - (x - ax) * (by - ay)) / det;
          if (u < 0 || v < 0 || u + v > 1) continue;
          const k = y * SIZE + x;
          heights[k] = Math.max(heights[k], az + u * dzB + v * dzC);
        }
      }
    }
  }
  texture.needsUpdate = true;
  return texture;
}

export function createSnowfall() {
  const geometry = new THREE.BufferGeometry();
  const seeds = new Float32Array(12288 * 3);
  let seed = 71;
  for (let i = 0; i < seeds.length; i++) {
    seed = Math.imul(seed, 1664525) + 1013904223 | 0;
    seeds[i] = (seed >>> 0) / 4294967296;
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(seeds, 3));
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { snowHeight: { value: null }, seconds: { value: 0 }, pixels: { value: 0 } },
    vertexShader: `
      uniform sampler2D snowHeight;
      uniform float seconds, pixels;
      varying float opacity;
      void main() {
        vec3 eye = vec3(cameraPosition.x, -cameraPosition.z, cameraPosition.y);
        float phase = position.x * 37.0 + seconds * (0.6 + position.y);
        vec3 drift = vec3(11.0 * seconds + 8.0 * sin(phase), 6.0 * cos(phase), -(36.0 + position.y * 28.0) * seconds);
        vec3 offset = mod(position * 1800.0 + drift - eye, 1800.0) - 900.0;
        vec3 point = eye + offset;
        float roof = texture2D(snowHeight, point.xy / 22000.0 + 0.5).r;
        float distanceToEye = length(offset);
        opacity = smoothstep(0.0, 28.0, point.z - roof) * smoothstep(50.0, 150.0, distanceToEye)
          * (1.0 - smoothstep(480.0, 900.0, distanceToEye)) * (0.04 + 0.15 * position.z);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(point, 1.0);
        gl_PointSize = clamp((1.3 + position.z) * pixels / max(1.0, distanceToEye), 1.0, 5.0);
      }`,
    fragmentShader: `
      varying float opacity;
      void main() {
        float r = length(gl_PointCoord - 0.5);
        gl_FragColor = vec4(0.84, 0.91, 1.0, opacity * (1.0 - smoothstep(0.1, 0.5, r)));
      }`,
  });
  const snow = new THREE.Points(geometry, material);
  snow.frustumCulled = false;
  snow.visible = false;
  return snow;
}

export function applySnow(
  shader: Pick<THREE.WebGLProgramParametersWithUniforms, 'uniforms' | 'vertexShader' | 'fragmentShader'>,
  height: THREE.DataTexture,
) {
  shader.uniforms.snowHeight = { value: height };
  shader.vertexShader = 'varying vec3 mapPoint;\n' + shader.vertexShader.replace('#include <project_vertex>', `
    #include <project_vertex>
    vec3 surface = (modelMatrix * vec4(transformed, 1.0)).xyz;
    mapPoint = vec3(surface.x, -surface.z, surface.y);
  `);
  shader.fragmentShader = `
    varying vec3 mapPoint;
    uniform sampler2D snowHeight;
    float snowNoise(vec2 p) {
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      vec2 cell = floor(p);
      vec4 seed = dot(cell, vec2(13.0, 79.0)) + vec4(0.0, 13.0, 79.0, 92.0);
      vec4 sample4 = fract(sin(seed) * 43758.5453);
      return mix(mix(sample4.x, sample4.y, f.x), mix(sample4.z, sample4.w, f.x), f.y);
    }
  ` + shader.fragmentShader.replace('#include <normal_fragment_maps>', `
    #include <normal_fragment_maps>
    float slope = dot(normal, viewMatrix[1].xyz);
    if (slope > 0.64) {
      vec2 uvSnow = mapPoint.xy / 22000.0 + 0.5;
      float grain = snowNoise(mapPoint.xy / 7.0);
      float drift = snowNoise(mapPoint.xy / 120.0);
      vec2 cell = uvSnow * ${SIZE}.0 - 0.5 + (grain - 0.5) * 0.6;
      ivec2 ij = clamp(ivec2(floor(cell)), ivec2(0), ivec2(${SIZE - 2}));
      vec4 roof = vec4(texelFetch(snowHeight, ij, 0).r,
        texelFetch(snowHeight, ij + ivec2(1, 0), 0).r,
        texelFetch(snowHeight, ij + ivec2(0, 1), 0).r,
        texelFetch(snowHeight, ij + ivec2(1, 1), 0).r);
      vec4 exposed = step(roof, vec4(mapPoint.z + 18.0));
      vec2 f = fract(cell);
      float sky = mix(mix(exposed.x, exposed.y, f.x), mix(exposed.z, exposed.w, f.x), f.y);
      float coverage = smoothstep(0.28, 0.67, sky + 0.18 * (drift - 0.5)) * smoothstep(0.64, 0.94, slope);
      // The color in the game's materials/dev/citadel_snow.vmat.
      vec3 ice = vec3(0.342, 0.451, 0.896) * (0.7 + 0.26 * drift + 0.12 * grain);
      diffuseColor.rgb = mix(diffuseColor.rgb, ice, 0.92 * coverage);
    }
  `);
}
