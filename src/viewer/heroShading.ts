import * as THREE from 'three';

import { loadAsset } from './assets.ts';
import { STATUS_FRAGMENT, STATUS_VERTEX, statusUniforms } from './bodyStatus.ts';
import { FLASH, flashColors, flashUniforms } from './damageFlash.ts';
import { CHARACTER, coverage, LIGHT_AT, LIGHT_ON, lightUniforms } from './lighting.ts';

/** What scripts/heroMaterials.mjs keeps of a game material that glTF has no name for. Whatever it leaves out has the game's usual value. */
interface MaterialExtras {
  masks?: string;
  ao?: number;
  glow?: number;
  glowAlbedo?: number;
  fresnel?: number[];
  rim?: number;
  rimDepth?: number[];
  transmissive?: number[];
  outline?: { width: number; mask: number; tint?: number[]; paint?: number };
  detail?: { mode: number; tint: number[]; blend: number; uv?: number[] };
  uv?: { map?: number[]; glow?: number[] };
  scroll?: { map?: number[]; normal?: number[]; glow?: number[] };
  jitter?: { a: Wave; b: Wave; base: number[]; step: number; frame: number };
  opacity?: number;
  angle?: number;
  boost?: number[];
  alphaScrolls?: number[][];
  pbr?: boolean;
  unlit?: boolean;
  glass?: boolean;
  additive?: boolean;
  matte?: boolean;
  frontNormals?: boolean;
}
interface Wave { frequency: number[]; speed: number; amplitude: number[] }
type Uniforms = Record<string, THREE.IUniform>;

/** What all the materials of one hero share. */
export type HeroUniforms = ReturnType<typeof heroUniforms>;
export const heroUniforms = () => ({
  /** 1 to draw the hero solid, less to see through it. */
  solid: { value: 1 }, near: { value: 0 }, selfShadow: { value: new THREE.Matrix4() }, shadowTile: { value: new THREE.Vector2() },
  ...flashUniforms(), ...statusUniforms(),
});

const seconds = { value: 0 };
const reflection = new THREE.Uniform<THREE.CubeTexture | null>(null);
const heroDepth = new THREE.Uniform<THREE.Texture | null>(null);
const heroShadows = new THREE.Uniform<THREE.Texture | null>(null);

/** Moves what scrolls and jitters on heroes to this time of the replay. */
export function setHeroSeconds(value: number) {
  seconds.value = value;
}

// How scripts/light.mjs lays out the cubemap.
const REFLECTION = { side: 256, levels: 7, peak: 24 };
let reflected: Promise<unknown> | undefined;

/** The cubemap that the game's cartoon shading reflects, whose smaller levels are blurred for rougher surfaces. */
export function loadReflection() {
  return reflected ??= (async () => {
    const { side, levels, peak } = REFLECTION;
    const image = await createImageBitmap(new Blob([await loadAsset('game/reflection.webp')]), { colorSpaceConversion: 'none' });
    const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true })!;
    canvas.drawImage(image, 0, 0);
    image.close();
    const level = (index: number) => {
      const size = side >> index;
      return Array.from({ length: 6 }, (_, face) => {
        const { data } = canvas.getImageData(face * size, side * 2 - ((side * 2) >> index), size, size);
        const texels = Uint16Array.from({ length: size * size }, (_, i) => THREE.DataUtils.toHalfFloat((data[i * 4] / 255) ** 4 * peak));
        return new THREE.DataTexture(texels, size, size, THREE.RedFormat, THREE.HalfFloatType);
      });
    };
    const texture = new THREE.CubeTexture(level(0) as unknown as HTMLImageElement[]);
    texture.mipmaps = Array.from({ length: levels - 1 }, (_, i) => new THREE.CubeTexture(level(i + 1) as unknown as HTMLImageElement[])) as unknown as typeof texture.mipmaps;
    texture.format = THREE.RedFormat;
    texture.type = THREE.HalfFloatType;
    texture.flipY = texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.needsUpdate = true;
    reflection.value = texture;
  })().catch(() => { reflected = undefined; });
}

// Per frame the game lights heroes from above, leaning this far towards the camera.
const CAMERA_LEAN = 0.35;
const RIM_REACH = 0.5;
// A tile of the shadow texture for each hero in a match.
const SHADOW_TILE = 512;
const SHADOW_COLUMNS = 4;
const SHADOW_ROWS = 3;
// Beyond this the game draws no outlines, and the rim light is thinner than a pixel.
const NEAR = 1000;
const OUTLINE_COLOR = [0.039216, 0.003922, 0.003922].map((c) => c / 12.92);
const OUTLINE_WEIGHT = 0.74902;

/** GLSL of the game's cartoon light, which comes from above, over the side that is seen and from below in shadow. */
export const TOON = `
  // The game's step from shadow to light: smooth, but nearly all of it in the middle.
  float toonStep(float x) {
    float power = pow(2.0 * min(x, 1.0 - x), 10.0) * 0.5;
    return x > 0.5 ? 1.0 - power : power;
  }
  // How much light heroes get from a direction is the same all over the map; only its color comes from the place.
  float exposed(vec3 direction) {
    vec3 share = direction * direction;
    return dot(share, vec3(0.5, 0.5, direction.z > 0.0 ? 1.0 : 0.1));
  }
  vec3 toonTone(vec3 light) {
    return light / max(dot(light, vec3(0.2125, 0.7154, 0.0721)), 1e-5);
  }
  // Where the light is, given the way back to the camera.
  vec3 toonPrimary(vec3 back) {
    vec2 level = dot(back.xy, back.xy) > 1e-6 ? normalize(back.xy) : vec2(0.0);
    return normalize(mix(vec3(0.0, 0.0, 1.0), vec3(level, 0.0), ${CAMERA_LEAN}));
  }
  // From 0.5 in shadow to 1.5 in the light.
  float toonUp(float lit) {
    float t = clamp(lit * 2.0 - 0.5, 0.0, 1.0);
    return (t < 1.0 ? toonStep(t) : 1.0) + 0.5;
  }
  vec3 toonFrom(float up, vec3 toEye) {
    vec3 level = vec3(normalize(toEye.xy + 1e-5), 0.0);
    return normalize(up < 1.0 ? mix(vec3(0.0, 0.0, -1.0), level, up) : mix(level, vec3(0.0, 0.0, 1.0), up - 1.0));
  }
`;

const VERTEX = `
  #include <common>
  #include <skinning_pars_vertex>
  #include <fog_pars_vertex>
  uniform float seconds;
  uniform float outlineWidth;
  uniform mat3 jitterA, jitterB;
  uniform vec4 frequencyA, frequencyB, jitterBase;
  uniform float jitterFrame;
  // Whether the mesh has tangents, vertex paint, an outline mask and a jitter mask.
  uniform vec4 has;
  attribute float _outline, _jitter;
  varying vec2 vUv, vUv1;
  varying vec4 vTangent, vPaint;
  varying vec3 vNormal;
  varying vec3 vPoint;
  invariant gl_Position;
  ${STATUS_VERTEX.declare}
  vec3 wave(vec3 point, vec4 frequency, float time) {
    vec3 x = abs(fract(point * abs(frequency.xyz) + sign(frequency.xyz) * time * frequency.w) * 2.0 - 1.0);
    return x * x * (3.0 - x * 2.0) - 0.5;
  }
  void main() {
    #include <beginnormal_vertex>
    #include <begin_vertex>
    #include <skinbase_vertex>
    #include <skinnormal_vertex>
    #include <skinning_vertex>
    vec4 world = modelMatrix * vec4(transformed, 1.0);
    vPoint = vec3(world.x, -world.z, world.y);
    vec3 turned = normalize(mat3(modelMatrix) * objectNormal);
    vNormal = vec3(turned.x, -turned.z, turned.y);
    vec3 along = mat3(modelMatrix) * objectTangent;
    vTangent = has.x * vec4(along.x, -along.z, along.y, tangent.w);
    #ifdef JITTER
      float time = jitterFrame > 0.0 ? round(seconds / jitterFrame) * jitterFrame : seconds;
      vec3 shake = wave(vPoint, frequencyA, time) * jitterA + wave(vPoint, frequencyB, time) * jitterB + jitterBase.xyz;
      if (jitterBase.w > 0.0) shake = round(shake / jitterBase.w) * jitterBase.w;
      vPoint += shake * mix(1.0, _jitter, has.w);
    #endif
    vPoint += vNormal * outlineWidth * mix(1.0, _outline, has.z);
    vUv = uv;
    vUv1 = uv1;
    vPaint = mix(vec4(1.0), color, has.y);
    ${STATUS_VERTEX.main}
    vec4 mvPosition = viewMatrix * vec4(vPoint.x, vPoint.z, -vPoint.y, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const FRAGMENT = `
  #include <common>
  #include <fog_pars_fragment>
  uniform mat4 projectionMatrix;
  ${LIGHT_AT}
  ${LIGHT_ON}
  ${TOON}
  uniform float seconds, near, solid;
  uniform samplerCube reflection;
  uniform sampler2D heroDepth;
  uniform highp sampler2DShadow heroShadows;
  uniform mat4 selfShadow;
  uniform vec2 shadowTile;
  uniform vec3 baseColor;
  uniform float opacity, cover, angle, cutoff, fill, matte, facing;
  uniform vec3 surface;
  uniform vec3 glowTint;
  uniform float glowScale, glowAlbedo;
  uniform vec3 fresnelTint, fresnelRange;
  uniform vec3 transmissive;
  uniform vec2 rimDepth;
  uniform vec3 masks, masked;
  uniform mat3 mapPlace, glowPlace, detailPlace;
  uniform vec3 mapScroll, normalScroll, glowScroll;
  uniform vec3 alphaScrolls[2];
  uniform vec2 boost;
  uniform vec4 detailTint;
  uniform float detailMode, detailUv;
  uniform vec4 outlineTint;
  uniform sampler2D map, normalMap, surfaceMap, masksMap, transmissiveMap, detailMap;
  varying vec2 vUv, vUv1;
  varying vec4 vTangent, vPaint;
  varying vec3 vNormal;
  varying vec3 vPoint;

  ${FLASH}
  ${STATUS_FRAGMENT}

  vec2 scrolled(vec3 scroll) {
    return fract(scroll.xy * (scroll.z > 0.0 ? round(seconds / scroll.z) * scroll.z : seconds));
  }
  float reflectedAt(vec3 direction, float level) {
    return textureLod(reflection, direction, level).r;
  }
  // Fits the integral of the specular lobe: what a black and a white surface reflect.
  vec2 lobe(float roughness, float facing) {
    vec4 r = roughness * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
    float a = min(r.x * r.x, exp2(-9.28 * facing)) * r.x + r.y;
    vec2 fit = vec2(-1.04, 1.04) * a + r.zw;
    return vec2(fit.y, fit.x + fit.y);
  }

  void main() {
    #ifdef SOLID_OUTLINE
      gl_FragColor = vec4(mix(vec3(1.0), outlineTint.rgb * mix(vec3(1.0), vPaint.rgb, outlineTint.a), opacity * solid), 1.0);
      return;
    #endif

    vec4 texel = texture2D(map, (mapPlace * vec3(vUv, 1.0)).xy + scrolled(mapScroll));
    vec3 albedo = baseColor * texel.rgb * vPaint.rgb;
    #ifdef TWO_ALPHAS
      texel.a = texture2D(map, vUv + scrolled(alphaScrolls[0])).a * mix(1.0, texture2D(masksMap, vUv + scrolled(alphaScrolls[1])).b, masked.b);
    #endif
    float alpha = opacity * texel.a * vPaint.a;

    vec3 N = normalize(vNormal);
    vec3 bump = texture2D(normalMap, vUv + scrolled(normalScroll)).xyz * 2.0 - 1.0;
    if (vTangent.w != 0.0) {
      vec3 T = normalize(vTangent.xyz);
      N = normalize(T * bump.x + cross(N, T) * vTangent.w * bump.y + N * bump.z);
    }
    if (!gl_FrontFacing) N *= facing;
    vec3 eye = vec3(cameraPosition.x, -cameraPosition.z, cameraPosition.y);
    vec3 V = normalize(eye - vPoint);
    float NV = clamp(dot(N, V), 0.0, 1.0);

    if (angle != 0.0) {
      // Unlike V, the way the camera looks is the same all over the screen.
      float across = abs(dot(N, vec3(viewMatrix[0][2], -viewMatrix[2][2], viewMatrix[1][2])));
      alpha *= pow(max(0.001, angle < 0.0 ? 1.0 - across : across), abs(angle));
    }
    #ifdef ALPHA_TEST
      float mask = alpha * mix(1.0, boost.x, min(1.0, length(eye - vPoint) / boost.y));
      #ifdef ALPHA_TO_COVERAGE
        float span = 0.5 * fwidth(mask);
        float kept = span > 0.0 ? smoothstep(cutoff - span, cutoff + span, mask) : step(cutoff, mask);
        if (kept <= 0.0) discard;
      #else
        if (mask < cutoff) discard;
      #endif
      alpha = 1.0;
    #endif

    // Occlusion, roughness and metalness; then how much glows, takes the rim light and shows the detail.
    vec3 orm = surface * texture2D(surfaceMap, vUv).rgb;
    vec3 parts = texture2D(masksMap, vUv).rgb;
    parts.r = texture2D(masksMap, (glowPlace * vec3(vUv, 1.0)).xy + scrolled(glowScroll)).r;
    parts = mix(masks, parts, masked);

    vec3 illum = mix(glowTint, glowTint * albedo, glowAlbedo);
    #ifdef DETAIL
      vec3 detail = detailTint.rgb * texture2D(detailMap, (detailPlace * vec3(mix(vUv, vUv1, detailUv), 1.0)).xy).rgb;
      float amount = detailTint.a * parts.b;
      if (detailMode == 0.0) albedo += detail * amount;
      else if (detailMode == 1.0) illum += detail * amount;
      else albedo *= mix(vec3(1.0), detail * 2.0, amount);
    #endif
    float power = glowScale;
    if (statusSize.x > 0.0) {
      applyStatus(vUv, normalize(vNormal) * (gl_FrontFacing ? 1.0 : facing), N, albedo, orm, parts.r, illum, power);
      NV = clamp(dot(N, V), 0.0, 1.0);
    }
    vec3 emission = vec3(0.0), flashed = vec3(0.0);
    if (flash.x > 0.0) {
      vec4 light = flashOn((viewMatrix * vec4(vPoint.x, vPoint.z, -vPoint.y, 1.0)).xyz, max(0.0, dot(N, V)));
      float left = 1.0 - light.a * orm.r;
      flashed = light.rgb * light.a * orm.r;
      albedo *= left;
      parts.g *= left;
      orm = vec3(orm.r * left, mix(orm.g, 1.0, left), orm.b * left);
    }
    if (power > 0.0) {
      vec3 edge = mix(fresnelTint, vec3(1.0), clamp((pow(NV, fresnelRange.z) - fresnelRange.x) / (fresnelRange.y - fresnelRange.x), 0.0, 1.0));
      albedo = mix(albedo * mix(vec3(1.0), edge, parts.r), illum * edge, parts.r * min(1.0, power));
      emission = albedo * parts.r * power;
    }
    #ifdef OUTLINE
      albedo = mix(albedo, vec3(${OUTLINE_COLOR.map((c) => c.toFixed(6)).join()}), ${OUTLINE_WEIGHT});
      emission = vec3(0.0);
    #endif
    emission += flashed;

    #ifdef UNLIT
      vec3 color = albedo + flashed;
    #else
      float ao = orm.r, rough = orm.g, metal = orm.b;
      bool known = textureSize(lightColor, 0).x > 1;
      #ifdef PBR
        vec3 bounce = known ? lightOn(vPoint, N) : vec3(1.0);
        vec3 occlusion = vec3(ao);
      #else
        float lit = 0.5 + 0.5 * dot(toonPrimary(vec3(viewMatrix[0][2], -viewMatrix[2][2], 0.0)), N);
        if (near > 0.5 && lit > 0.5) {
          vec3 spot = (selfShadow * vec4(vPoint + N * 0.5, 1.0)).xyz;
          if (max(abs(spot.x), abs(spot.y)) < 1.0) {
            lit = mix(0.5, lit, texture(heroShadows, vec3((spot.xy * 0.5 + 0.5 + shadowTile) / vec2(${SHADOW_COLUMNS}, ${SHADOW_ROWS}), spot.z * 0.5 + 0.5)));
          }
        }
        float up = toonUp(lit * ao);
        vec3 bounce = (known ? toonTone(lightColorAt(vPoint)) : vec3(1.0)) * (exposed(toonFrom(up, V)) + transmissive * texture2D(transmissiveMap, vUv).rgb * (1.0 - up * 0.5));
        vec3 occlusion = mix(vec3(1.0), ((albedo * 2.0404 - 0.3324) * ao - (albedo * 4.7951 - 0.6417)) * ao * ao + (albedo * 2.7552 + 0.6903) * ao, 0.25);
        #if !defined(OUTLINE)
          float edgeLight = clamp((0.7 - dot(N, V)) / 2.89, 0.0, 1.0);
          if (near > 0.5 && N.z > 0.2 && edgeLight * parts.g > 0.0) {
            vec3 beside = vPoint + normalize(mix(N, vec3(0.0, 0.0, 1.0), 0.5)) * ${RIM_REACH};
            vec4 clip = projectionMatrix * viewMatrix * vec4(beside.x, beside.z, -beside.y, 1.0);
            float behind = texture2D(heroDepth, clip.xy / clip.w * 0.5 + 0.5).r * 2.0 - 1.0;
            float gap = projectionMatrix[3][2] / (behind + projectionMatrix[2][2]) - projectionMatrix[3][2] / (gl_FragCoord.z * 2.0 - 1.0 + projectionMatrix[2][2]);
            emission += bounce * pow(edgeLight, 0.7) * 2.0 * ao * parts.g * smoothstep(0.0, 1.0, (gap - rimDepth.x) / rimDepth.y);
          }
        #endif
      #endif
      float shine = mix(1.0, clamp((0.996078 - rough) * 255.0 + 1.0, 0.0, 1.0), matte);
      vec3 color = bounce * occlusion * albedo * (1.0 - metal * shine) * fill + emission;
      #if !defined(OUTLINE)
        vec3 base = mix(vec3(0.04), albedo, metal) * min(1.0, max(albedo.r, max(albedo.g, albedo.b)) * 25.0);
        float spread = rough * rough;
        vec2 reflects = lobe(rough, NV);
        float still = clamp(1.0 - spread, 0.0, 1.0);
        vec3 R = normalize(mix(N, reflect(-V, N), still * (sqrt(still) + spread)));
        const float DULLEST = ${(REFLECTION.levels - 1).toFixed(1)};
        color += mix(vec3(reflects.x), vec3(reflects.y), base) * shine * bounce
          * reflectedAt(R, DULLEST * sqrt(rough)) / max(reflectedAt(N, DULLEST), 1e-3)
          * clamp(pow(NV + ao, spread) - 1.0 + ao, 0.0, 1.0);
      #endif
    #endif

    #ifdef GLASS_TINT
      // What is seen through the glass, tinted more where it is seen at an angle.
      gl_FragColor = vec4(pow(max(vec3(0.01), albedo), vec3(1.0 / max(0.01, dot(N, V)))) * (1.0 - orm.b), 1.0);
      gl_FragColor.rgb = mix(vec3(1.0), gl_FragColor.rgb, solid);
    #else
      gl_FragColor = vec4(color * alpha, alpha * cover);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      gl_FragColor.rgb = mix(gl_FragColor.rgb, hazeColor() * alpha * min(cover, 1.0), hazeShare());
      if (cover > 1.0) {
        // Blending would show one part of the hero through another.
        ${coverage('solid')}
        #if defined(ALPHA_TEST) && defined(ALPHA_TO_COVERAGE)
          if (kept < 1.0) gl_FragColor.a = min(gl_FragColor.a, kept);
        #endif
      } else gl_FragColor *= solid;
    #endif
  }
`;

const plain = (...color: number[]) => {
  const texture = new THREE.DataTexture(Uint8Array.from(color), 1, 1);
  texture.needsUpdate = true;
  return texture;
};
const white = plain(255, 255, 255, 255);
const flat = plain(128, 128, 255, 255);
const place = ([a, b, c, d, x, y]: number[] = [1, 0, 0, 1, 0, 0]) => new THREE.Matrix3(a, b, x, c, d, y, 0, 0, 1);
const vector = (values: number[] = [0, 0, 0]) => new THREE.Vector3(...values);
const wave = (values: Wave | undefined) => new THREE.Vector4(...(values?.frequency ?? [0, 0, 0]), values?.speed ?? 0);

/** Draws a part of a hero as the game does. `rest` puts its vertices where they are before any clip moves them, in meters. What this returns are the layers to draw, in order; all but the first over the same mesh. */
export function heroLayers(source: THREE.MeshStandardMaterial, geometry: THREE.BufferGeometry, hero: HeroUniforms, rest: THREE.Matrix4) {
  const extras: MaterialExtras = source.userData;
  const { through: transmissive, layers: detail } = source.userData as Record<string, THREE.Texture | undefined>;
  const { map, normalMap, metalnessMap: surfaceMap, emissiveMap: masksMap } = source;
  const blended = source.transparent;
  const { attributes } = geometry;
  // Only what is rare or costly is left out by a define: each combination is a program that takes a while to compile.
  const defines: Record<string, string> = { USE_TANGENT: '', USE_UV1: '', USE_COLOR_ALPHA: '' };
  for (const [name, on] of Object.entries({
    ALPHA_TEST: source.alphaTest, PBR: extras.pbr, UNLIT: extras.unlit, JITTER: extras.jitter, DETAIL: extras.detail, TWO_ALPHAS: extras.alphaScrolls,
  })) if (on) defines[name] = '';
  const { a, b, base = [0, 0, 0], step = 0, frame = 0 } = extras.jitter ?? {};
  const [red, green, blue, low, high, exponent] = extras.fresnel ?? [1, 1, 1, 0, 1, 5];
  const uniforms: Uniforms = {
    ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), ...hero,
    seconds, reflection, heroDepth, heroShadows, flashColors, ...lightUniforms,
    map: { value: map ?? white }, normalMap: { value: normalMap ?? flat }, surfaceMap: { value: surfaceMap ?? white }, masksMap: { value: masksMap ?? white },
    transmissiveMap: { value: transmissive ?? white }, detailMap: { value: detail ?? white },
    has: { value: new THREE.Vector4(+!!attributes.tangent, +!!attributes.color, +!!attributes._outline, +!!attributes._jitter) },
    baseColor: { value: source.color }, surface: { value: new THREE.Vector3(extras.ao ?? 1, source.roughness, source.metalness) },
    opacity: { value: extras.opacity ?? 1 }, cover: { value: extras.additive || extras.glass ? 0 : blended ? 1 : CHARACTER }, angle: { value: extras.angle ?? 0 }, cutoff: { value: source.alphaTest },
    boost: { value: new THREE.Vector2(...(extras.boost ?? [1, 1])) }, alphaScrolls: { value: (extras.alphaScrolls ?? [[0, 0, 0], [0, 0, 0]]).map(vector) },
    fill: { value: extras.glass ? 0 : 1 }, matte: { value: extras.matte ? 1 : 0 }, facing: { value: extras.frontNormals ? 1 : -1 },
    glowTint: { value: source.emissive }, glowScale: { value: Math.max(...source.emissive) && source.emissiveIntensity },
    glowAlbedo: { value: extras.glowAlbedo ?? 1 },
    masks: { value: new THREE.Vector3(extras.glow ?? 1, extras.rim ?? 1, 1) }, masked: { value: new THREE.Vector3(...['r', 'g', 'b'].map((channel) => +!!extras.masks?.includes(channel))) },
    fresnelTint: { value: new THREE.Vector3(red, green, blue) }, fresnelRange: { value: new THREE.Vector3(low, high, exponent) },
    transmissive: { value: transmissive ? new THREE.Vector3(1, 1, 1) : vector(extras.transmissive) },
    rimDepth: { value: new THREE.Vector2(...(extras.rimDepth ?? [2.5, 0.5])) },
    mapPlace: { value: place(extras.uv?.map) }, glowPlace: { value: place(extras.uv?.glow) }, detailPlace: { value: place(extras.detail?.uv) },
    mapScroll: { value: vector(extras.scroll?.map) }, normalScroll: { value: vector(extras.scroll?.normal) }, glowScroll: { value: vector(extras.scroll?.glow) },
    detailTint: { value: new THREE.Vector4(...(extras.detail?.tint ?? [0, 0, 0]), extras.detail?.blend ?? 0) },
    detailMode: { value: extras.detail?.mode ?? 0 }, detailUv: { value: detail?.channel ?? 0 },
    jitterA: { value: new THREE.Matrix3().fromArray(a?.amplitude ?? Array(9).fill(0)) }, frequencyA: { value: wave(a) },
    jitterB: { value: new THREE.Matrix3().fromArray(b?.amplitude ?? Array(9).fill(0)) }, frequencyB: { value: wave(b) },
    jitterBase: { value: new THREE.Vector4(...base, step) }, jitterFrame: { value: frame },
    rest: { value: rest }, outlineWidth: { value: 0 }, outlineTint: { value: new THREE.Vector4() },
  };
  if (map) map.anisotropy = 8;
  if (normalMap) normalMap.anisotropy = 4;
  // The masks are not a color.
  if (masksMap) masksMap.colorSpace = THREE.NoColorSpace;
  if (detail) detail.colorSpace = THREE.SRGBColorSpace;

  // Heroes draw in the transparent pass, after their silhouettes, whether they are see-through or not.
  const layer = (more: Record<string, string>, changes: THREE.ShaderMaterialParameters, own: Uniforms = {}) => new THREE.ShaderMaterial({
    name: source.name, vertexShader: VERTEX, fragmentShader: FRAGMENT, defines: { ...defines, ...more }, uniforms: { ...uniforms, ...own },
    side: source.side, fog: true, transparent: true, forceSinglePass: true, premultipliedAlpha: true,
    blending: THREE.NoBlending, ...changes,
  });
  // What is drawn over a hero leaves it marked as a character.
  const over: THREE.ShaderMaterialParameters = {
    depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  };
  if (extras.glass) {
    return [
      layer({}, { colorWrite: false }),
      layer({ GLASS_TINT: '' }, { depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor }),
      layer({}, over),
    ];
  }
  if (blended) return [layer({}, over)];
  const layers = [layer({}, { alphaToCoverage: source.alphaTest > 0 })];
  if (extras.outline) {
    const { width, mask, tint, paint = 0 } = extras.outline;
    // The hull is drawn from behind, but lit as if from the front.
    const own = { facing: { value: 1 }, outlineWidth: { value: width * mask }, outlineTint: { value: new THREE.Vector4(...(tint ?? [0, 0, 0]), paint) }, opacity: { value: mask } };
    layers.push(tint
      // It darkens what is behind it.
      ? layer({ SOLID_OUTLINE: '' }, { side: THREE.BackSide, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor }, own)
      : layer({ OUTLINE: '' }, { side: THREE.BackSide, depthWrite: false }, own));
  }
  return layers;
}

/** The layer of `solids`, which sets them apart from what is drawn over them. */
export const SOLID_LAYER = 1;

/** `solids` are the parts that take part in the passes below. `bounds` holds the hero at rest, in the space of `object`. */
export interface ShadedHero { object: THREE.Object3D; uniforms: HeroUniforms; solids: THREE.Object3D[]; outlines: THREE.Object3D[]; bounds: THREE.Sphere }

/** Each frame, before heroes are drawn: their depth, which tells the rim light where their edges are, and the shadows they cast on themselves. */
export function createHeroPasses() {
  const heroes = new Set<{ shaded: ShadedHero }>();
  const depth = new THREE.WebGLRenderTarget(1, 1, { format: THREE.RedFormat, depthTexture: new THREE.DepthTexture(1, 1) });
  const shadowTexture = new THREE.DepthTexture(SHADOW_TILE * SHADOW_COLUMNS, SHADOW_TILE * SHADOW_ROWS);
  shadowTexture.compareFunction = THREE.LessEqualCompare;
  shadowTexture.magFilter = shadowTexture.minFilter = THREE.LinearFilter;
  const shadows = new THREE.WebGLRenderTarget(shadowTexture.image.width, shadowTexture.image.height, { format: THREE.RedFormat, depthTexture: shadowTexture });
  shadows.scissorTest = true;
  heroDepth.value = depth.depthTexture;
  heroShadows.value = shadowTexture;

  const material = new THREE.ShaderMaterial({
    vertexShader: `
      #include <common>
      #include <skinning_pars_vertex>
      void main() {
        #include <begin_vertex>
        #include <skinbase_vertex>
        #include <skinning_vertex>
        gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
      }
    `,
    fragmentShader: 'void main() {}',
    side: THREE.DoubleSide, colorWrite: false,
  });
  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = false;
  scene.overrideMaterial = material;
  const light = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 2);
  light.layers.set(SOLID_LAYER);
  const eye = new THREE.Vector3(), primary = new THREE.Vector3();
  const sphere = new THREE.Sphere();
  const view = new THREE.Frustum();
  const projection = new THREE.Matrix4();
  const fromSource = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
  const size = new THREE.Vector2();
  const shown = (object: THREE.Object3D | null): boolean => !object || (object.visible && shown(object.parent));

  const draw = (renderer: THREE.WebGLRenderer, hero: ShadedHero, camera: THREE.Camera) => {
    // Drawn from here without leaving the scene they belong to.
    scene.children = hero.solids;
    renderer.render(scene, camera);
    // It all belongs to one frame, in which three.js works out and uploads each skeleton once.
    renderer.info.render.frame--;
  };

  return {
    /** Draws the body that a hero has in each frame. */
    add: (hero: { shaded: ShadedHero }) => void heroes.add(hero),
    remove: (hero: { shaded: ShadedHero }) => void heroes.delete(hero),

    render(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
      const target = renderer.getRenderTarget();
      const { autoClear } = renderer;
      const { mask } = camera.layers;
      eye.setFromMatrixPosition(camera.matrixWorld);
      view.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      primary.setFromMatrixColumn(camera.matrixWorld, 2).setY(0);
      if (primary.lengthSq() > 1e-6) primary.normalize();
      primary.multiplyScalar(CAMERA_LEAN).setY(1 - CAMERA_LEAN).normalize();
      // A shader may not sample shadows from a texture that is not there yet, even where it does not get to it.
      renderer.initRenderTarget(shadows);
      if (!(camera as THREE.PerspectiveCamera).isPerspectiveCamera) return;
      renderer.autoClear = false;
      let used = 0;
      for (const { shaded: hero } of heroes) {
        sphere.copy(hero.bounds).applyMatrix4(hero.object.matrixWorld);
        const { center, radius } = sphere;
        const near = used < SHADOW_COLUMNS * SHADOW_ROWS && center.distanceTo(eye) < NEAR && view.intersectsSphere(sphere) && shown(hero.object);
        hero.uniforms.near.value = Number(near);
        for (const outline of hero.outlines) outline.visible = near;
        if (!near) continue;
        if (!used) {
          if (target) size.set(target.width, target.height);
          else renderer.getDrawingBufferSize(size);
          depth.setSize(size.x, size.y);
          renderer.setRenderTarget(depth);
          renderer.clear();
        } else renderer.setRenderTarget(depth);
        camera.layers.set(SOLID_LAYER);
        draw(renderer, hero, camera);
        camera.layers.mask = mask;

        const column = used % SHADOW_COLUMNS, row = Math.floor(used / SHADOW_COLUMNS);
        shadows.viewport.set(column * SHADOW_TILE, row * SHADOW_TILE, SHADOW_TILE, SHADOW_TILE);
        shadows.scissor.copy(shadows.viewport);
        renderer.setRenderTarget(shadows);
        renderer.clear();
        light.left = light.bottom = -radius;
        light.right = light.top = radius;
        light.far = radius * 4;
        light.position.copy(center).addScaledVector(primary, radius * 2);
        light.lookAt(center);
        light.updateMatrixWorld();
        light.updateProjectionMatrix();
        draw(renderer, hero, light);
        hero.uniforms.shadowTile.value.set(column, row);
        hero.uniforms.selfShadow.value.multiplyMatrices(light.projectionMatrix, light.matrixWorldInverse).multiply(fromSource);
        used++;
      }
      scene.children = [];
      renderer.autoClear = autoClear;
      renderer.setRenderTarget(target);
    },

    dispose() {
      depth.depthTexture!.dispose();
      shadowTexture.dispose();
      depth.dispose();
      shadows.dispose();
      material.dispose();
    },
  };
}
