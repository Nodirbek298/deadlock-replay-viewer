import * as THREE from 'three';

import { HERO_ORDER } from './heroModel.ts';

/** Playback time, which moves the smoke of the veils and the textures of some glows. */
export const mapSeconds = { value: 0 };
/** In the scene, the feet of the hero between whom and the camera veils open, or the camera itself. */
export const veilOpening = { value: new THREE.Vector3() };
/** After every part of a hero and before the effects. */
export const VEIL_ORDER = HERO_ORDER + 0.9;

interface WindowInfo {
  /** How strongly vertex colors tint each layer. */
  paint: number[];
  layers: { tint: number[]; glow: number; offset: number; limit: number; secondUv: boolean }[];
}

interface VeilInfo {
  twoSided: boolean;
  smoke: number[];
  waves: number[];
  hue: number[];
  warpBrightness: number[];
  sides: number[][][];
}

const asColor = (texture: THREE.Texture | null) => {
  if (texture) texture.colorSpace = THREE.SRGBColorSpace;
  return { value: texture };
};

// What the veils show: the screen before the first of them, and the effects, which are drawn after them.
const behindVeil = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(1, 1) });
let copiedFrame = -1;

function copyBehind(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
  const target = renderer.getRenderTarget();
  const { frame } = renderer.info.render;
  if (!target || frame === copiedFrame) return;
  copiedFrame = frame;
  const { width, height } = target;
  if (behindVeil.width !== width || behindVeil.height !== height) behindVeil.setSize(width, height);
  renderer.initRenderTarget(behindVeil);
  const { properties, state } = renderer as unknown as {
    properties: { get(target: THREE.WebGLRenderTarget): Record<string, WebGLFramebuffer | undefined> };
    state: { bindFramebuffer(target: number, framebuffer: WebGLFramebuffer | undefined): void };
  };
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const drawn = properties.get(target).__webglMultisampledFramebuffer ?? properties.get(target).__webglFramebuffer;
  state.bindFramebuffer(gl.READ_FRAMEBUFFER, drawn);
  state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, properties.get(behindVeil).__webglFramebuffer);
  gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST);
  state.bindFramebuffer(gl.FRAMEBUFFER, properties.get(behindVeil).__webglFramebuffer);
  for (const { object, geometry, material, group, renderOrder } of renderer.renderLists.get(scene, 0).transparent) {
    if (renderOrder <= VEIL_ORDER || !geometry) continue;
    object.onBeforeRender(renderer, scene, camera, geometry, material, group!);
    object.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, object.matrixWorld);
    object.normalMatrix.getNormalMatrix(object.modelViewMatrix);
    renderer.renderBufferDirect(camera, scene, geometry, material, object, group as never);
  }
  state.bindFramebuffer(gl.FRAMEBUFFER, drawn);
}

/** Sets up a map material by what scripts/export-assets.mjs noted in it. */
export function prepareMapMaterial(mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>) {
  const { material, geometry: { attributes } } = mesh;
  const { map, emissiveMap, metalnessMap, aoMap, userData } = material;
  const defines: Record<string, unknown> = {};
  if (userData.additive) material.blending = THREE.AdditiveBlending;
  if (userData.tintedGlow) defines.TINTED_GLOW = userData.tintedGlow === 'layer' ? 2 : 1;
  if (userData.fadedGlow) defines.FADED_GLOW = 1;
  if (userData.paintMask) defines.PAINT_MASK = 1;
  if (userData.glowScroll) defines.GLOW_SCROLL = 1;
  userData.uniforms = {
    mapSeconds, glowLevel: { value: material.emissiveIntensity }, glowScroll: { value: new THREE.Vector3(...(userData.glowScroll ?? [])) },
  };
  if (userData.glass) {
    // Glass multiplies what is behind it. Where it also glows, as neon tubes do, it can only darken that evenly.
    const glows = material.emissive.getHex() > 0;
    defines.GLASS = glows ? 2 : 1;
    material.fog = false;
    material.blending = THREE.CustomBlending;
    material.blendSrc = glows ? THREE.OneFactor : THREE.ZeroFactor;
    material.blendDst = glows ? THREE.OneMinusSrcAlphaFactor : THREE.SrcColorFactor;
  }
  if (userData.window) {
    const { paint, layers } = userData.window as WindowInfo;
    defines.WINDOW = 1;
    if (attributes.uv1) defines.USE_UV1 = '';
    // The exporter keeps the layers in slots that glTF has for other things.
    userData.uniforms = {
      windowNear: asColor(metalnessMap), windowFar: asColor(emissiveMap), windowMask: { value: aoMap },
      windowPaint: { value: new THREE.Vector3(...paint) },
      windowTint: { value: layers.map(({ tint }) => new THREE.Vector3(...tint)) },
      windowLayer: { value: layers.map(({ glow, offset, limit, secondUv }) => new THREE.Vector4(glow, offset, limit, Number(secondUv))) },
    };
    material.metalnessMap = material.roughnessMap = material.aoMap = material.emissiveMap = null;
    material.emissive.set(0);
  }
  if (userData.veil) {
    const { twoSided, smoke, waves, hue, warpBrightness, sides } = userData.veil as VeilInfo;
    defines.VEIL = 1;
    map!.colorSpace = THREE.NoColorSpace;
    map!.wrapS = map!.wrapT = THREE.ClampToEdgeWrapping;
    userData.uniforms = {
      behindVeil: { value: behindVeil.texture }, behindDepth: { value: behindVeil.depthTexture }, mapSeconds, veilOpening,
      veilTwoSided: { value: twoSided },
      veilSmoke: { value: new THREE.Vector4(...smoke) },
      veilWaves: { value: new THREE.Vector2(...waves) },
      veilHue: { value: new THREE.Vector2(...hue) },
      veilWarp: { value: new THREE.Vector2(...warpBrightness) },
      veilSides: { value: sides.flat().map((range) => new THREE.Vector2(...range)) },
    };
    // Effects behind it are in its smoke, so it hides them. In one pass, since a second one turns the back into a front.
    material.depthWrite = material.forceSinglePass = true;
    mesh.renderOrder = VEIL_ORDER;
    mesh.onBeforeRender = copyBehind;
  }
  if (Object.keys(defines).length) material.defines = { ...material.defines, ...defines };
}

const PARS = `
  uniform float mapSeconds, glowLevel;
  // Of the texture of the glow, per second, and the seconds between its steps.
  uniform vec3 glowScroll;
  #ifdef WINDOW
    uniform sampler2D windowNear, windowFar, windowMask;
    uniform vec3 windowPaint, windowTint[2];
    // Of each layer behind the pane: its light, its distance, how far it shifts, and whether it has a UV map of its own.
    uniform vec4 windowLayer[2];
    varying vec2 layerUv;
    vec2 seenBehind(vec4 layer, vec3 facing, vec3 toEye) {
      vec2 at = layer.w > 0.5 ? layerUv : vMapUv;
      vec3 px = -dFdx(vViewPosition), py = -dFdy(vViewPosition);
      vec3 rx = cross(py, facing), ry = cross(facing, px);
      vec2 ux = dFdx(at), uy = dFdy(at);
      float side = dot(px, rx) < 0.0 ? -1.0 : 1.0;
      vec3 u = rx * ux.x + ry * uy.x, v = rx * ux.y + ry * uy.y;
      vec2 slope = side * vec2(dot(toEye, u) / max(length(u), 1e-9), dot(toEye, v) / max(length(v), 1e-9));
      return at - clamp(slope, -layer.z, layer.z) * layer.y / max(dot(toEye, facing), 0.02);
    }
    vec3 windowPainted(vec3 color, float strength) {
      #if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
        color *= mix(vec3(1.0), vColor.rgb, strength);
      #endif
      return color;
    }
    /** The color of the window, and its glow in w, as environment_parallax_layered.vfx mixes them. */
    vec4 windowAt(vec4 pane) {
      const vec3 luma = vec3(0.2125, 0.7154, 0.0721);
      vec3 facing = normalize(vNormal), toEye = normalize(vViewPosition);
      vec2 nearUv = seenBehind(windowLayer[0], facing, toEye);
      vec4 near = texture2D(windowNear, nearUv);
      vec4 far = texture2D(windowFar, seenBehind(windowLayer[1], facing, toEye));
      float mask = texture2D(windowMask, nearUv).a;
      float open = 1.0 - pane.a, through = open * (1.0 - mask);
      float nearGlow = windowLayer[0].x * near.a * open * dot(windowTint[0], luma);
      float farGlow = windowLayer[1].x * far.a * (1.0 - mask) * dot(windowTint[1], luma);
      vec3 color = mix(mix(windowPainted(far.rgb, windowPaint.z), windowPainted(near.rgb, windowPaint.y), mask),
        windowPainted(pane.rgb, windowPaint.x), pane.a);
      color *= mix(vec3(1.0), windowTint[0], (1.0 - through) * min(1.0, nearGlow));
      color *= mix(vec3(1.0), windowTint[1], through * min(1.0, farGlow));
      return vec4(color, min(10.0, mix(open * nearGlow, farGlow, through)));
    }
  #endif
  #ifdef VEIL
    uniform sampler2D behindVeil, behindDepth;
    uniform vec3 veilOpening;
    uniform bool veilTwoSided;
    // Speed, difference between the two waves, turn and length of a step.
    uniform vec4 veilSmoke;
    uniform vec2 veilWaves, veilHue, veilWarp;
    // Blur, noise and brightness where there is no smoke and where it is thickest, of the smoky side and then the clear one.
    uniform vec2 veilSides[6];
    float veilHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    /** Sine and cosine, from parabolas. */
    vec2 veilWave(float angle) {
      vec2 t = mod(vec2(angle, angle + 1.5707963), 6.2831853) * 0.63661977;
      return clamp(1.0 - (t - 1.0) * (t - 1.0), 0.0, 1.0) - clamp(1.0 - (t - 3.0) * (t - 3.0), 0.0, 1.0);
    }
    vec3 veilShifted(vec3 color, float shift) {
      float high = max(color.r, max(color.g, color.b)), range = high - min(color.r, min(color.g, color.b));
      if (range <= 0.0) return color;
      float hue = color.r >= high ? (color.g - color.b) / range : color.g >= high ? 2.0 + (color.b - color.r) / range : 4.0 + (color.r - color.g) / range;
      hue = (fract(hue / 6.0) + shift) * 6.0;
      float part = floor(hue), into = hue - part;
      vec3 levels = high - range * vec3(1.0, into, 1.0 - into);
      return part == 0.0 ? vec3(high, levels.z, levels.x) : part == 1.0 ? vec3(levels.y, high, levels.x) : part == 2.0 ? vec3(levels.x, high, levels.z)
        : part == 3.0 ? vec3(levels.xy, high) : part == 4.0 ? vec3(levels.zx, high) : vec3(high, levels.xy);
    }
    float veilToEdge(vec3 p, vec3 from, vec3 edge) {
      return length(p - from - edge * clamp(dot(p - from, edge) / max(dot(edge, edge), 1e-6), 0.0, 1.0));
    }
    /** Distance to the triangle of the eye and the feet and head of the hero for whom the veil opens. */
    float veilGap(vec3 p) {
      vec3 feet = (viewMatrix * vec4(veilOpening, 1.0)).xyz, body = 100.0 * viewMatrix[1].xyz, head = feet + body;
      vec3 n = cross(feet, head);
      if (dot(cross(n, feet), p) > 0.0 && dot(cross(n, body), p - feet) > 0.0 && dot(cross(head, n), p) > 0.0) return abs(dot(p, n)) / length(n);
      return min(veilToEdge(p, vec3(0.0), feet), min(veilToEdge(p, feet, body), veilToEdge(p, vec3(0.0), head)));
    }
    /** The smoke of cosmic_veil.vfx, which bends, blurs and darkens what is behind it. The game dithers the edge of the opening. */
    vec4 veilAt(vec2 at) {
      float edge = texture2D(map, at).b;
      vec2 speed = (0.5 + vec2(0.5, -0.5) * veilSmoke.y) * veilSmoke.x * mapSeconds;
      vec2 turn = veilWave(veilSmoke.z);
      vec2 p = at * 2.0 - 1.0;
      for (int i = 0; i < 25; i++) {
        p += veilSmoke.w * vec2(veilWave(veilWaves.y * p.y + speed.x).x, veilWave(veilWaves.x * p.x + speed.y).y);
        p = vec2(turn.y * p.x - turn.x * p.y, turn.x * p.x + turn.y * p.y);
      }
      vec4 smoke = texture2D(map, mix(at, p * 0.5 + 0.5, edge));
      float shown = min(1.0, 0.05 * (veilGap(-vViewPosition) - 64.0) + 2.56 * smoke.r);
      if (shown <= 0.0) discard;
      int side = gl_FrontFacing || veilTwoSided ? 0 : 3;
      float blur = mix(veilSides[side].x, veilSides[side].y, smoke.r);
      float grain = mix(veilSides[side + 1].x, veilSides[side + 1].y, smoke.r);
      vec2 straight = gl_FragCoord.xy / vec2(textureSize(behindVeil, 0));
      vec2 center = straight + (vec2(veilHash(gl_FragCoord.xy), veilHash(gl_FragCoord.yx + 0.5)) * 2.0 - 1.0) * blur * grain;
      vec2 taps[9] = vec2[](vec2(0.0), vec2(-0.0876, 0.9703), vec2(0.4802, 0.5651), vec2(0.1851, 0.158), vec2(-0.2616, -0.0617),
        vec2(-0.5477, -0.6603), vec2(-0.5325, 0.0711), vec2(-0.0751, -0.8954), vec2(0.6384, -0.4054));
      // Without what stands in front of the veil.
      vec4 sum = vec4(0.0);
      for (int i = 0; i < 9; i++) {
        vec2 tap = clamp(center + taps[i] * blur, 0.0, 1.0);
        sum += vec4(textureLod(behindVeil, tap, 0.0).rgb, 1.0) * step(gl_FragCoord.z, textureLod(behindDepth, tap, 0.0).r);
      }
      vec3 seen = sum.a > 0.0 ? sum.rgb / sum.a : textureLod(behindVeil, straight, 0.0).rgb;
      seen = side == 0 ? vec3(dot(seen, vec3(0.2125, 0.7154, 0.0721)))
        : mix(seen, veilShifted(seen, mix(veilHue.x, veilHue.y, smoke.g)), mix(0.7, 1.0, smoke.r));
      return vec4(seen * mix(veilSides[side + 2].x, veilSides[side + 2].y, smoke.r) * mix(veilWarp.x, veilWarp.y, edge), shown);
    }
  #endif
`;

type Shader = Pick<THREE.WebGLProgramParametersWithUniforms, 'uniforms' | 'vertexShader' | 'fragmentShader'>;

/** Draws a material as the game does by what prepareMapMaterial() defined for it. */
export function applyMapMaterial(shader: Shader, uniforms?: Record<string, THREE.IUniform>) {
  Object.assign(shader.uniforms, uniforms);
  shader.vertexShader = `
    #ifdef WINDOW
      varying vec2 layerUv;
    #endif
  ` + shader.vertexShader.replace('#include <uv_vertex>', `
    #include <uv_vertex>
    #ifdef WINDOW
      #ifdef USE_UV1
        layerUv = uv1;
      #else
        layerUv = uv;
      #endif
    #endif
  `);
  shader.fragmentShader = shader.fragmentShader.replace('void main() {', `${PARS}\nvoid main() {`).replace('#include <color_fragment>', `
    float glow = 0.0;
    #if defined( WINDOW )
      vec4 seen = windowAt(sampledDiffuseColor);
      diffuseColor = vec4(diffuse * seen.rgb, 1.0);
      glow = seen.w;
    #elif defined( PAINT_MASK )
      diffuseColor = vec4(diffuse * sampledDiffuseColor.rgb * mix(vec3(1.0), vColor.rgb, sampledDiffuseColor.a), 1.0);
    #elif defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
      diffuseColor.rgb *= vColor.rgb;
    #endif
    #if defined( USE_COLOR_ALPHA ) && ! defined( FADED_GLOW )
      glow = vColor.a;
    #endif
  `).replace('#include <emissivemap_fragment>', `
    vec3 shine = vec3(1.0);
    #ifdef USE_EMISSIVEMAP
      vec2 glowUv = vEmissiveMapUv;
      #ifdef GLOW_SCROLL
        glowUv += fract(glowScroll.xy * (glowScroll.z > 0.0 ? round(mapSeconds / glowScroll.z) * glowScroll.z : mapSeconds));
      #endif
      shine = texture2D(emissiveMap, glowUv).rgb;
    #endif
    #ifdef FADED_GLOW
      shine *= vColor.a;
    #endif
    totalEmissiveRadiance = emissive * shine;
    #ifdef TINTED_GLOW
      #if TINTED_GLOW == 2
        // The weak light of a layer keeps some of the surface's own color.
        float level = glowLevel * shine.r;
        totalEmissiveRadiance = (0.1 + totalEmissiveRadiance) * level / (0.1 + level);
      #endif
      totalEmissiveRadiance *= diffuseColor.rgb;
    #endif
    totalEmissiveRadiance += diffuseColor.rgb * glow;
  `).replace('#include <opaque_fragment>', `
    #include <opaque_fragment>
    #if defined( VEIL )
      gl_FragColor = veilAt(vMapUv);
    #elif defined( GLASS )
      gl_FragColor = GLASS == 2 ? vec4(totalEmissiveRadiance, 1.0 - max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b))) : vec4(diffuseColor.rgb, 1.0);
    #endif
  `);
}
