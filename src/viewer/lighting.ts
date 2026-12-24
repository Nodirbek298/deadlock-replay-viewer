import * as THREE from 'three';

import { loadAsset } from './assets.ts';

// Written by scripts/export-assets.mjs, which has the same numbers: the light the game bakes into
// the map's air, as square roots, in horizontal slices laid out in rows from the lowest up.
const CELLS = new THREE.Vector3(367, 407, 70);
const COLUMNS = 11;
const ROWS = 7;
const LOW = new THREE.Vector3(-9120, -10416.7, -1097.7);
const CELL = new THREE.Vector3(51.299, 51.231, 51.347);
const EXPOSURE = 4.2;

const bakedLight = new THREE.Uniform<THREE.Texture | null>(null);

export async function loadLight() {
  const image = await createImageBitmap(new Blob([await loadAsset('game/light.webp')]), {
    colorSpaceConversion: 'none', premultiplyAlpha: 'none',
  });
  const texture = new THREE.Texture(image);
  texture.flipY = false;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  bakedLight.value = texture;
}

const vec3 = ({ x, y, z }: THREE.Vector3) => `vec3(${[x, y, z].map((v) => v.toFixed(3)).join()})`;

/** Lights a standard material as the game's map does. Without the baked light it keeps the scene's own. */
export function applyLight(shader: Pick<THREE.WebGLProgramParametersWithUniforms, 'uniforms' | 'fragmentShader'>) {
  shader.uniforms.bakedLight = bakedLight;
  shader.fragmentShader = `
    uniform sampler2D bakedLight;
    vec3 lightSlice(vec2 cell, float slice) {
      vec2 tile = vec2(mod(slice, ${COLUMNS}.0), floor(slice / ${COLUMNS}.0));
      return texture2D(bakedLight, (tile * ${vec3(CELLS)}.xy + cell) / (${vec3(CELLS)}.xy * vec2(${COLUMNS}.0, ${ROWS}.0))).rgb;
    }
    vec3 lightAt(vec3 point) {
      vec3 cell = clamp((point - ${vec3(LOW)}) / ${vec3(CELL)}, vec3(0.5), ${vec3(CELLS)} - 0.501);
      float slice = floor(cell.z - 0.5);
      vec3 light = mix(lightSlice(cell.xy, slice), lightSlice(cell.xy, slice + 1.0), cell.z - 0.5 - slice);
      return light * light;
    }
  ` + shader.fragmentShader.replace('#include <aomap_fragment>', `
    if (textureSize(bakedLight, 0).x > 1) {
      vec3 eye = vec3(cameraPosition.x, -cameraPosition.z, cameraPosition.y);
      vec3 toEye = vViewPosition * mat3(viewMatrix);
      vec3 facing = normal * mat3(viewMatrix);
      // From in front of the surface, since the cells behind it are inside the wall.
      vec3 point = eye - vec3(toEye.x, -toEye.z, toEye.y);
      vec3 outward = vec3(facing.x, -facing.z, facing.y);
      vec3 near = lightAt(point + outward * 45.0);
      vec3 far = lightAt(point + outward * 130.0);
      vec3 baked = (near * 0.6 + far * 0.4) * ${EXPOSURE.toFixed(2)};
      reflectedLight.indirectDiffuse = diffuseColor.rgb * baked * (0.82 + 0.18 * outward.z);
      reflectedLight.indirectSpecular *= baked * 1.5;
    }
    #include <aomap_fragment>
  `);
}
