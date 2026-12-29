import * as THREE from 'three';

import { loadAsset } from './assets.ts';

// Written by scripts/export-assets.mjs, which has the same numbers: the light the game bakes into
// the map's air, in horizontal slices laid out in rows from the lowest up.
const CELLS = new THREE.Vector3(367, 407, 70);
const COLUMNS = 11;
const ROWS = 7;
const LOW = new THREE.Vector3(-9120, -10416.7, -1097.7);
const CELL = new THREE.Vector3(51.299, 51.231, 51.347);

// The brightest light in the files that keep fourth roots.
const PEAK = 16;

/** The color of the light in the air, as square roots. */
export const lightColor = new THREE.Uniform<THREE.Texture | null>(null);
/** How much of it comes from +x, +y and +z, and below that from the other way, as fourth roots. In one image, since a material gets 16 at most. */
const lightSides = new THREE.Uniform<THREE.Texture | null>(null);
/** How bright the light on the walls and streets is, as fourth roots, its color, as square roots, and the way it comes from, on the axes of the game's shader. */
const lightmap = new THREE.Uniform<THREE.Texture | null>(null);
const lightmapColor = new THREE.Uniform<THREE.Texture | null>(null);
const lightmapSide = new THREE.Uniform<THREE.Texture | null>(null);

export async function loadLight(signal: AbortSignal) {
  const files = { 'light-probes': lightColor, 'light-sides': lightSides, lightmap, 'lightmap-color': lightmapColor, 'lightmap-side': lightmapSide };
  const images = await Promise.all(Object.keys(files).map(async (name) => createImageBitmap(new Blob([await loadAsset(`game/${name}.webp`)]), {
    colorSpaceConversion: 'none', premultiplyAlpha: 'none',
  })));
  if (signal.aborted) return images.forEach(image => image.close());
  Object.values(files).forEach((uniform, i) => {
    const texture = new THREE.Texture(images[i]);
    texture.flipY = false;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    const release = () => images[i].close();
    texture.onUpdate = release;
    if (uniform === lightmap) texture.format = THREE.RedFormat;
    uniform.value = texture;
    // The next renderer can warm hero shaders before its own map arrives.
    signal.addEventListener('abort', () => {
      if (uniform.value === texture) uniform.value = null;
      texture.dispose();
      release();
    }, { once: true });
  });
}

const vec3 = ({ x, y, z }: THREE.Vector3) => `vec3(${[x, y, z].map((v) => v.toFixed(3)).join()})`;

/** GLSL for the color of the light at a point in Source coordinates. */
export const LIGHT_AT = `
    uniform sampler2D lightColor;
    vec3 lightSlice(sampler2D grid, vec2 cell, float slice, float grids) {
      vec2 tile = vec2(mod(slice, ${COLUMNS}.0), floor(slice / ${COLUMNS}.0));
      return texture2D(grid, (tile * ${vec3(CELLS)}.xy + cell) / (${vec3(CELLS)}.xy * vec2(${COLUMNS}.0, ${ROWS}.0 * grids))).rgb;
    }
    vec3 lightCell(vec3 point) {
      return clamp((point - ${vec3(LOW)}) / ${vec3(CELL)}, vec3(0.5), ${vec3(CELLS)} - 0.501);
    }
    vec3 lightIn(sampler2D grid, vec3 cell, float index, float grids) {
      float slice = floor(cell.z - 0.5), share = cell.z - 0.5 - slice;
      slice += index * ${COLUMNS * ROWS}.0;
      return mix(lightSlice(grid, cell.xy, slice, grids), lightSlice(grid, cell.xy, slice + 1.0, grids), share);
    }
    vec3 lightColorAt(vec3 point) {
      vec3 color = lightIn(lightColor, lightCell(point), 0.0, 1.0);
      return color * color;
    }
`;

/** GLSL for the light on a surface at a point that faces a way, both in Source coordinates, as the game's light probes have it. */
export const LIGHT_ON = `
    uniform sampler2D lightSides;
    vec3 lightOn(vec3 point, vec3 facing) {
      vec3 cell = lightCell(point);
      vec3 sides = mix(lightIn(lightSides, cell, 1.0, 2.0), lightIn(lightSides, cell, 0.0, 2.0), step(0.0, facing));
      sides *= sides;
      return lightColorAt(point) * dot(sides * sides, facing * facing) * ${PEAK}.0;
    }
    /** What reaches a point from everywhere. */
    vec3 lightAround(vec3 point) {
      return 0.5 * (lightOn(point, vec3(0.57735)) + lightOn(point, vec3(-0.57735)));
    }
`;
export const lightUniforms = { lightColor, lightSides };

/** What characters write as opacity, so that nothing is projected onto them. Sprites in front of the map add up to less. */
export const CHARACTER = 16;
/** Depth-writing effects also reject world projections but keep their own lighting. */
export const EFFECT_MODEL = 32;

/** Marks the pixels of a character that is not see-through. */
export function markCharacter(shader: Pick<THREE.WebGLProgramParametersWithUniforms, 'fragmentShader'>) {
  shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
    #include <opaque_fragment>
    #ifdef OPAQUE
      gl_FragColor.a = ${CHARACTER}.0;
    #endif
  `);
}

/**
 * GLSL that leaves a pixel see-through but for the share `kept` of it. The game evens its holes out over several frames.
 * Here the graphics card does it within each pixel, for a mesh passed to `thin`. The least the game keeps is 0.4, but of
 * its four samples only half give an even surface, and the shading of corners picks up any other pattern.
 */
export const coverage = (kept: string) => `if (${kept} < 1.0) gl_FragColor.a = max(0.5, ${kept});`;

export function thin(mesh: THREE.Mesh, active: () => boolean) {
  const { onBeforeRender, onAfterRender } = mesh;
  const material = mesh.material as THREE.Material;
  if (material.alphaToCoverage) return;
  // Only while it is drawn, since three.js picks other shaders and shadows for such a material.
  mesh.onBeforeRender = (...draw) => {
    onBeforeRender.apply(mesh, draw);
    material.alphaToCoverage = active();
  };
  mesh.onAfterRender = (...draw) => {
    onAfterRender.apply(mesh, draw);
    material.alphaToCoverage = false;
  };
}

/** Lights a standard material as the game's map does. Without the baked light it keeps the scene's own. */
export function applyLight(shader: Pick<THREE.WebGLProgramParametersWithUniforms, 'uniforms' | 'vertexShader' | 'fragmentShader'>) {
  Object.assign(shader.uniforms, lightUniforms, { lightmap, lightmapColor, lightmapSide });
  shader.vertexShader = `
    #ifdef LIGHTMAP
      attribute vec2 _light;
      varying vec2 vLight;
    #endif
  ` + shader.vertexShader.replace('#include <uv_vertex>', `
    #include <uv_vertex>
    #ifdef LIGHTMAP
      vLight = _light;
    #endif
  `);
  shader.fragmentShader = `
    #ifdef LIGHTMAP
      uniform sampler2D lightmap, lightmapColor, lightmapSide;
      varying vec2 vLight;
    #endif
    ${LIGHT_AT}
    ${LIGHT_ON}
  ` + shader.fragmentShader.replace('#include <aomap_fragment>', `
    if (textureSize(lightColor, 0).x > 1) {
      vec3 facing = normalize(normal * mat3(viewMatrix));
      vec3 outward = vec3(facing.x, -facing.z, facing.y);
      vec3 baked;
      vec3 ambient = vec3(0.0);
      #ifdef LIGHTMAP
        if (vLight.x > 0.0) {
          float level = texture2D(lightmap, vLight).r;
          level *= level;
          vec3 light = texture2D(lightmapColor, vLight).rgb;
          light *= light;
          light *= level * level * ${PEAK}.0 / dot(light, vec3(0.2126, 0.7152, 0.0722));
          vec3 side = (texture2D(lightmapSide, vLight).rgb * 2.0 - 1.0) * 1.7320508;
          side = vec3(-side.z, -side.x, side.y);
          float along = dot(side, outward), part = length(side), straight = along / max(part, 1e-5);
          // The last term sharpens the light of lamps, by how much of it comes from one side. packLightmap has the same sum.
          baked = light * max(0.0, (0.8862275 + 1.0233277 * along) * RECIPROCAL_PI
            + part * (0.08 + 0.6 * part) * 0.0788479 * (3.0 * straight * straight - 1.0));
          // Some rooms have almost no baked light. Limit the fill so brighter surfaces stay brighter.
          float dim = 1.0 - smoothstep(0.0, 0.075, max(baked.r, max(baked.g, baked.b)));
          ambient = dim * min(0.25 * reflectedLight.indirectDiffuse, 0.04 * diffuseColor.rgb);
        } else
      #endif
      {
        vec3 eye = vec3(cameraPosition.x, -cameraPosition.z, cameraPosition.y);
        vec3 toEye = vViewPosition * mat3(viewMatrix);
        vec3 flatly = normalize(nonPerturbedNormal * mat3(viewMatrix));
        // From in front of the surface, since the probes behind it are inside the wall.
        vec3 point = eye - vec3(toEye.x, -toEye.z, toEye.y) + vec3(flatly.x, -flatly.z, flatly.y) * 24.0;
        baked = lightOn(point, outward);
      }
      reflectedLight.indirectDiffuse = diffuseColor.rgb * baked + ambient;
      // The lamps are not in what the game's surfaces reflect, so only metal gets any of this.
      reflectedLight.indirectSpecular = baked * max(vec3(0.0), material.specularColorBlended - 0.04);
    }
    #include <aomap_fragment>
  `);
}
