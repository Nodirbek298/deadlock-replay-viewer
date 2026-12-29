import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

import { abilityId } from '../replay/ability.ts';
import { FIGURE_PACE, layerClip, layerMask, layerPhase, layerWeight, sameLayer } from '../replay/layers.ts';
import type { Figure, Look } from '../replay/types.ts';
import { gatherBones } from './bones.ts';
import { STATUS_FRAGMENT, STATUS_VERTEX, statusUniforms } from './bodyStatus.ts';
import { FLASH, flashColors, flashUniforms } from './damageFlash.ts';
import { createDebris, shapeOf } from './debris.ts';
import type { Shape } from './debris.ts';
import { fitBounds, load, shareSkeletons, toSource } from './heroModel.ts';
import { applyLight, markCharacter } from './lighting.ts';

/** How far beyond its rest pose clips take a model, for culling it. */
const SLACK = 1.5;
/** Ticks after which a pose no longer runs on by itself. */
const PAUSE = 4 * FIGURE_PACE;

/** What scripts/units.mjs leaves of the game's material for the shader, some of it as expressions over the uniforms below. */
interface Paint {
  additive?: boolean;
  solid?: boolean;
  shadowless?: boolean;
  scroll?: [number, number];
  /** Reflects nothing where it is entirely rough. */
  matte?: boolean;
  /** Its color shows as it is, without any light. */
  unlit?: boolean;
  /** `scale` times the share `mask` of the surface, which takes on the glow's color there, some of it its `own`. `edge` tints where it faces away. */
  glow?: { scale: number | string; own: number; mask: number; place?: Place; edge?: number[] };
  /** Glowing detail, added to the glow's color. */
  detail?: { tint: number[]; scale: number[]; offset: string };
  /** Two layers over each other: multiplied, added or taken away. */
  cover?: { mode: number; first: Place; second: Place | number };
  /** Lets it fade where it faces the camera, or if negative where it faces away. */
  angle?: number;
  jitter?: { a: Wave; b: Wave; base: string | number[]; step: number; frame: number; local: boolean; mask: number | string };
  /** The second layer of the cover, the detail and its mask. */
  layers?: THREE.Texture;
  /** Whether its vertices tell their places at rest, and how much of the shaking they take. */
  sampled?: boolean;
  /** Contrast around the average color, saturation and brightness. */
  correction?: string;
  average?: number[];
  /** A tint, of which the surface takes as much as the texture's alpha tells. */
  wash?: string;
  cutoff?: string;
  /** Light let through from behind where the game shades it as a cartoon. Empty where it has the color of the surface. */
  transmissive?: number[];
}

/** A layer's scale, how far it slides a second, and the step in seconds it slides by. */
type Place = (number | string)[];
interface Wave { frequency: number[]; speed: number | string; amplitude: number[] }
interface ClipExtras { index?: number; additive?: boolean; seconds?: number }

const unitTime = { value: 0 };
const scrolling = new Set<THREE.Texture>();
const WHITE = new THREE.DataTexture(new Uint8Array(4).fill(255), 1, 1);
WHITE.needsUpdate = true;

/** Moves what glows, pulses and flows by the clock alone. */
export function updateFigureClock(seconds: number) {
  unitTime.value = seconds;
  for (const { offset, userData: { scroll: [u, v] } } of scrolling) offset.set((u * seconds) % 1, (v * seconds) % 1);
}

const expressions = (count: number) => `
  uniform float unitTime, unitHealth, unitInvulnerable, unitFade, unitPhase;
  uniform vec4 numbers[${Math.ceil(count / 4) || 1}];
  #define lerp mix
  #define RemapVal(x, a, b, c, d) mix(c, d, ((x) - (a)) / ((b) - (a)))
`;

// Materials that differ in nothing but numbers share one program. Drawing with a new one stops the picture for a moment.
let numbers: number[] = [];
const numbered = (value: number) => `numbers[${(numbers.push(value) - 1) >> 2}].${'xyzw'[(numbers.length - 1) & 3]}`;
const formula = (text: string) => text.replace(/(?<![\w.])\d+\.?\d*/g, (number) => numbered(Number(number)));
const glsl = (value: number | string) => (typeof value === 'string' ? `float(${formula(value)})` : numbered(Number(value.toFixed(5))));
const vec = (values: (number | string)[]) => `vec${values.length}(${values.map(glsl).join()})`;
const stepped = (time: string, step: number | string) => (step ? `round(${time} / ${glsl(step)}) * ${glsl(step)}` : time);
const placed = (uv: string, [width, height, u, v, step]: Place) => `(${uv} + fract(${vec([u, v])} * (${stepped('unitTime', step)}))) * ${vec([width, height])}`;

/** Shakes the surface: in the space of the bind pose, turned along with the bones, or in that of the world. */
const shaken = ({ a, b, base, step, frame, local, mask }: NonNullable<Paint['jitter']>, sampled?: boolean) => {
  const wave = ({ frequency, speed, amplitude }: Wave) =>
    `wave(from * ${vec(frequency.map(Math.abs))} + ${vec(frequency.map(Math.sign))} * time * ${glsl(speed)}) * mat3(${amplitude.map(glsl).join()})`;
  return `
  #include <project_vertex>
  {
    float time = ${stepped('(unitTime + unitPhase)', frame)};
    vec3 spot = (modelMatrix * vec4(transformed, 1.0)).xyz;
    vec3 from = ${local ? '_jitter.xyz' : 'vec3(spot.x, -spot.z, spot.y)'};
    vec3 shake = ${wave(a)} + ${wave(b)} + ${typeof base === 'string' ? formula(base) : vec(base)};
    ${step ? `shake = round(shake / ${glsl(step)}) * ${glsl(step)};` : ''}
    shake *= ${glsl(mask)}${sampled ? ' * _jitter.w' : ''};
    ${local ? `shake = shake.yzx * 0.0254;
    #ifdef USE_SKINNING
      shake = mat3(skinMatrix) * shake / length(skinMatrix[0].xyz);
    #endif
    shake = mat3(modelMatrix) * shake;` : 'shake = vec3(shake.x, shake.z, -shake.y);'}
    mvPosition.xyz += mat3(viewMatrix) * shake;
    gl_Position = projectionMatrix * mvPosition;
  }`;
};

const glowing = ({ scale, own, mask, place }: NonNullable<Paint['glow']>, textured: boolean, detail: Paint['detail']) => `
    share = ${glsl(mask)}${textured ? ` * texture2D(emissiveMap, ${place ? placed('vEmissiveMapUv', place) : 'vEmissiveMapUv'}).r` : ''};
    power = ${glsl(scale)};
    glow = emissive * mix(vec3(1.0), diffuseColor.rgb, ${glsl(own)});
    ${detail ? `glow += ${vec(detail.tint)} * pow(texture2D(layers, vMapUv * ${vec(detail.scale)} + ${formula(detail.offset)}).g, 2.2) * texture2D(layers, vMapUv).b;` : ''}`;

const tinted = (edge: number[]) => `{
    vec3 edge = mix(${vec(edge.slice(0, 3))}, vec3(1.0),
      clamp((pow(max(0.0, dot(normalize(vViewPosition), normal)), ${glsl(edge[5])}) - ${glsl(edge[3])}) / ${glsl(edge[4] - edge[3])}, 0.0, 1.0));
    glow *= edge;
    diffuseColor.rgb *= mix(vec3(1.0), edge, share);
  }`;

/** What a burn, a freeze and the like make of the surface. */
const afflicted = (uv: string) => `
    if (statusSize.x > 0.0) {
      mat3 toWorld = mat3(viewMatrix);
      vec3 facing = normal * toWorld;
      facing = vec3(facing.x, -facing.z, facing.y);
      vec3 bent = facing, surface = vec3(1.0, roughnessFactor, metalnessFactor);
      applyStatus(${uv}, facing, bent, diffuseColor.rgb, surface, share, glow, power);
      normal = toWorld * vec3(bent.x, bent.z, -bent.y);
      roughnessFactor = surface.g;
      metalnessFactor = surface.b;
    }`;

/** The glow, which takes the place of the surface's color before that is lit. That of solid surfaces goes through a buffer of the game that ends at 10. */
const lit = (solid: boolean) => `{
    diffuseColor.rgb = mix(diffuseColor.rgb, glow, share * clamp(power, 0.0, 1.0));
    totalEmissiveRadiance = diffuseColor.rgb * share * power;
    ${solid ? 'totalEmissiveRadiance *= 10.0 / max(max(10.0, share * power), max(totalEmissiveRadiance.r, max(totalEmissiveRadiance.g, totalEmissiveRadiance.b)));' : ''}
  }`;

const UNLIT = `
  reflectedLight.directDiffuse = reflectedLight.directSpecular = reflectedLight.indirectDiffuse = reflectedLight.indirectSpecular = vec3(0.0);
  totalEmissiveRadiance = diffuseColor.rgb + flashed;`;

/** What is black reflects nothing. */
const reflecting = (matte?: boolean) => `
  #include <lights_physical_fragment>
  float shine = ${matte ? 'clamp((0.996078 - roughnessFactor) * 255.0 + 1.0, 0.0, 1.0)' : '1.0'};
  float gleam = shine * min(1.0, max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b)) * 25.0);
  material.specularColor *= gleam;
  material.specularColorBlended *= gleam;
  material.specularF90 *= shine;`;

/** Cartoon shading gets as much light everywhere: only its color comes from the place. */
const cartoon = (transmissive: number[]) => `
  #include <aomap_fragment>
  {
    mat3 toWorld = mat3(viewMatrix);
    vec3 facing = normal * toWorld, toEye = vViewPosition * toWorld;
    vec3 place = vec3(1.0);
    if (textureSize(lightColor, 0).x > 1) place = lightColorAt(vec3(cameraPosition.x, -cameraPosition.z, cameraPosition.y) - vec3(toEye.x, -toEye.z, toEye.y));
    place /= max(dot(place, vec3(0.2125, 0.7154, 0.0721)), 1e-5);
    vec2 flatView = normalize(vec2(viewMatrix[0][2], viewMatrix[2][2]) + 1e-5);
    vec3 primary = normalize(mix(vec3(0.0, 1.0, 0.0), vec3(flatView.x, 0.0, flatView.y), 0.35));
    float ao = 1.0;
    #ifdef USE_AOMAP
      ao = ambientOcclusion;
    #endif
    float lit = clamp((1.0 + dot(primary, facing)) * ao - 0.5, 0.0, 1.0);
    float edge = pow(2.0 * min(lit, 1.0 - lit), 10.0) * 0.5;
    float up = (lit > 0.5 ? 1.0 - edge : edge) + 0.5;
    vec3 level = normalize(vec3(toEye.x, 0.0, toEye.z) + 1e-5);
    vec3 from = normalize(up < 1.0 ? mix(vec3(0.0, -1.0, 0.0), level, up) : mix(level, vec3(0.0, 1.0, 0.0), up - 1.0));
    float exposed = dot(from * from, vec3(0.5, from.y > 0.0 ? 1.0 : 0.1, 0.5));
    vec3 through = ${transmissive.length ? `vec3(${transmissive.map((c) => numbered(Number(c.toFixed(4))))})` : 'diffuseColor.rgb'};
    reflectedLight.directDiffuse = reflectedLight.directSpecular = vec3(0.0);
    vec3 bounce = place * (exposed + through * (1.0 - up * 0.5));
    vec3 albedo = diffuseColor.rgb;
    vec3 open = ((albedo * 2.0404 - 0.3324) * ao - (albedo * 4.7951 - 0.6417)) * ao * ao + (albedo * 2.7552 + 0.6903) * ao;
    reflectedLight.indirectDiffuse = bounce * mix(vec3(1.0), open, 0.25) * albedo * (1.0 - metalnessFactor * shine);
    reflectedLight.indirectSpecular = bounce * (material.specularColorBlended * material.dfg.x + material.specularF90 * material.dfg.y)
      * clamp(pow(clamp(dot(geometryNormal, geometryViewDir), 0.0, 1.0) + ao, roughnessFactor * roughnessFactor) - 1.0 + ao, 0.0, 1.0);
  }
`;

let copies = 0;
const createState = () => ({
  unitHealth: { value: 1 }, unitInvulnerable: { value: 0 }, unitFade: { value: 1 }, unitPhase: { value: (copies++ % 97) * 8.31 },
  ...flashUniforms(), ...statusUniforms(), rest: { value: new THREE.Matrix4() },
});

function paint(material: THREE.MeshStandardMaterial, state: ReturnType<typeof createState>, fades = false) {
  const { unlit, glow, detail, cover, angle, jitter, layers, correction, average, wash, cutoff, transmissive, matte, sampled, additive } = material.userData as Paint;
  numbers = [];
  const second = cover && (typeof cover.second === 'number' ? glsl(cover.second) : `texture2D(layers, ${placed('vMapUv', cover.second)}).r`);
  const color = [
    cover && `diffuseColor.a = opacity * clamp(texture2D(map, ${placed('vMapUv', cover.first)}).a ${['*', '+', '-'][cover.mode]} ${second}, 0.0, 1.0);`,
    correction && average && `{
      vec3 average = vec3(${average.map(numbered)}), amounts = ${formula(correction)};
      vec3 corrected = (diffuseColor.rgb - average) * amounts.x + average;
      diffuseColor.rgb = max(vec3(0.0), mix(vec3(dot(corrected, vec3(0.0804, 0.9103, 0.0093))), corrected, amounts.y) * amounts.z);
    }`,
    wash && `diffuseColor.rgb *= mix(vec3(1.0), pow((vec3(${formula(wash)}) + 0.055) / 1.055, vec3(2.4)), diffuseColor.a);`,
    fades && 'if (fract(52.98 * fract(dot(gl_FragCoord.xy, vec2(0.0671, 0.00584)))) >= unitFade) discard;',
  ].filter(Boolean).join('\n');
  const occlusion = material.aoMap ? 'texture2D(aoMap, vAoMapUv).r' : '1.0';
  const glows = [
    `float left = 1.0, share = 1.0, power = 0.0;
    vec3 glow = vec3(1.0);`,
    glow && glowing(glow, !!material.emissiveMap, detail),
    !unlit && !additive && afflicted(material.map ? 'vMapUv' : 'vec2(0.0)'),
    glow?.edge && tinted(glow.edge),
    `
    vec3 flashed = vec3(0.0);
    if (flash.x > 0.0) {
      vec4 light = flashOn(-vViewPosition, max(0.0, dot(normalize(vViewPosition), normal)));
      light.a *= ${occlusion};
      left -= light.a;
      flashed = light.rgb * light.a;
      diffuseColor.rgb *= left;
      roughnessFactor = mix(roughnessFactor, 1.0, left);
      metalnessFactor *= left;
    }`,
    angle && `diffuseColor.a *= pow(max(0.001, ${angle < 0 ? '1.0 - ' : ''}abs(normal.z)), ${glsl(Math.abs(angle))});`,
    `${glow ? '' : 'if (power > 0.0) '}${lit(!material.transparent)}`,
    'totalEmissiveRadiance += flashed;',
  ].filter(Boolean).join('\n');
  const shake = jitter && shaken(jitter, sampled);
  const discarding = cutoff ? `if (diffuseColor.a < ${formula(cutoff)}) discard;` : '#include <alphatest_fragment>';
  const shading = unlit ? UNLIT : transmissive ? cartoon(transmissive) : '#include <aomap_fragment>';
  const declared = expressions(numbers.length), values = Float32Array.from({ length: Math.ceil(numbers.length / 4) * 4 || 4 }, (_, i) => numbers[i] ?? 0);
  material.onBeforeCompile = (shader) => {
    applyLight(shader);
    markCharacter(shader);
    Object.assign(shader.uniforms, { unitTime, flashColors, layers: { value: layers }, numbers: { value: values } }, state);
    shader.vertexShader = `${STATUS_VERTEX.declare}
      ${shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n${STATUS_VERTEX.main}`)}`;
    if (shake) {
      shader.vertexShader = `${declared}
        ${sampled ? 'attribute vec4 _jitter;' : ''}
        vec3 wave(vec3 at) {
          vec3 x = abs(fract(at) * 2.0 - 1.0);
          return x * x * (3.0 - x * 2.0) - 0.5;
        }
        ${shader.vertexShader.replace('#include <project_vertex>', shake)}`;
    }
    shader.fragmentShader = `${declared}
      uniform sampler2D layers;
      ${FLASH}
      ${STATUS_FRAGMENT}
      ${shader.fragmentShader
    .replace('#include <color_fragment>', `#include <color_fragment>\n${color}`)
    .replace('#include <alphatest_fragment>', discarding)
    .replace('#include <emissivemap_fragment>', glows)
    .replace('#include <lights_physical_fragment>', reflecting(matte))
    .replace('#include <aomap_fragment>', shading)}`;
  };
  const key = ['unit', color, discarding, glows, shake, shading, matte].join('\n');
  material.customProgramCacheKey = () => key;
}

/** Whether a material shows the state of the unit that wears it. */
const isLive = ({ userData: { layers, ...paint } }: THREE.Material) => /unitHealth|unitInvulnerable/.test(JSON.stringify(paint));
/** A copy with the same textures. three.js would take the one in userData through JSON. */
function copyOf(material: THREE.MeshStandardMaterial) {
  const { userData } = material;
  material.userData = {};
  const copy = material.clone();
  material.userData = userData;
  copy.userData = { ...userData };
  return copy;
}

function prepareMaterial(material: THREE.MeshStandardMaterial) {
  const { additive, solid, scroll, layers, cover, detail } = material.userData as Paint;
  if (additive) material.blending = THREE.AdditiveBlending;
  else if (material.transparent) {
    // Normal blending that keeps the mark of the character behind it.
    material.blending = THREE.CustomBlending;
    material.blendSrcAlpha = material.blendDstAlpha = THREE.OneFactor;
  }
  if (solid) material.depthWrite = true;
  // three.js only hands a surface its texture coordinates along with a map, which may have failed to load.
  if (layers || cover || detail) material.map ??= WHITE;
  if (material.map) {
    material.map.anisotropy = 8;
    if (scroll) {
      material.map.userData.scroll = scroll;
      scrolling.add(material.map);
    }
  }
  if (material.normalMap) material.normalMap.anisotropy = 4;
  if (material.emissiveMap) material.emissiveMap.colorSpace = THREE.NoColorSpace;
}

export interface FigureKit {
  gltf: GLTF;
  bounds: THREE.Sphere;
  /** In the order the meshes come in. */
  materials: THREE.MeshStandardMaterial[];
  /** What puts the vertices of each mesh where they are before any clip moves them, in meters. */
  rests: THREE.Matrix4[];
  /** Of the pieces it breaks into. */
  shapes: Shape[];
  /** Seconds until the last of them is gone. */
  remains: number;
  /** How fast they fly, how much that varies, and whether from where it was hit rather than from its feet. */
  burst: [speed: number, randomize: number, fromHit: number, twist?: number, turmoil?: number];
}

/** How a unit went to pieces, in the space of its model. */
export interface Burst { center: THREE.Vector3; floor: number; seed: number }

function meshesOf(model: THREE.Object3D) {
  const meshes: THREE.Mesh[] = [];
  model.traverse((object) => { if (object instanceof THREE.Mesh) meshes.push(object); });
  return meshes;
}

/** The numbers of the skins a model has besides its usual one. */
const skinsOf = ({ parser }: GLTF): number[] =>
  (parser.json.extensions?.KHR_materials_variants?.variants ?? []).map(({ name }: { name: string }) => abilityId(name));

export async function createKit(gltf: GLTF, skin: number): Promise<FigureKit> {
  const { parser, scene } = gltf;
  const worn = skinsOf(gltf).indexOf(skin);
  const meshes = meshesOf(scene);
  const materials = await Promise.all(meshes.map(async (mesh) => {
    const place = parser.associations.get(mesh) as { meshes: number; primitives: number };
    const mappings: { material: number; variants: number[] }[] =
      parser.json.meshes[place.meshes].primitives[place.primitives].extensions?.KHR_materials_variants?.mappings ?? [];
    const other = mappings.find(({ variants }) => variants.includes(worn));
    if (!other) return mesh.material as THREE.MeshStandardMaterial;
    const dressed = mesh.clone();
    dressed.material = await parser.getDependency('material', other.material);
    parser.assignFinalMaterial(dressed);
    return dressed.material as THREE.MeshStandardMaterial;
  }));
  materials.forEach((material, i) => { if (meshes[i].geometry.attributes._jitter) material.userData.sampled = true; });
  new Set(materials).forEach(prepareMaterial);
  const skinned = meshes.find((mesh): mesh is THREE.SkinnedMesh => mesh instanceof THREE.SkinnedMesh);
  const box = fitBounds(scene, SLACK);
  const bounds = skinned?.boundingSphere ?? box.setFromObject(scene).getBoundingSphere(new THREE.Sphere());
  const pieces = scene.children.filter(({ userData }) => userData.piece);
  return {
    gltf, bounds, materials,
    rests: meshes.map((mesh) => (mesh instanceof THREE.SkinnedMesh
      ? new THREE.Matrix4().multiplyMatrices(mesh.skeleton.bones[0].matrixWorld, mesh.skeleton.boneInverses[0]) : mesh.matrixWorld)),
    shapes: pieces.map(shapeOf),
    remains: Math.max(0, ...pieces.map(({ userData }) => userData.piece[0])),
    burst: scene.userData.burst ?? [0, 0, 0],
  };
}

const kits = new Map<string, Promise<FigureKit | null>>();

export function forgetFigures() {
  kits.clear();
  scrolling.clear();
}

export const figureUrl = (name: string) => `game/units/${name}.glb`;

/** A model of public/game/units in each of its skins. */
export async function loadSkins(name: string) {
  const gltf = await load(figureUrl(name));
  return Promise.all((gltf ? [0, ...skinsOf(gltf)] : []).map((skin) => loadFigure(name, skin)));
}

/** A model of public/game/units in one of its skins, or null if it is not among them. */
export async function loadFigure(name: string, skin: number): Promise<FigureKit | null> {
  const key = `${name} ${skin}`;
  if (!kits.has(key)) kits.set(key, load(figureUrl(name)).then((gltf) => gltf && createKit(gltf, skin)));
  const kit = await kits.get(key);
  if (!kit) return null;
  // Drawing the ones that stay loaded would keep the renderer of each closed replay alive.
  const own = new Map([...new Set(kit.materials)].map((material) => [material, copyOf(material)]));
  for (const material of own.values()) if (!isLive(material)) paint(material, createState());
  return { ...kit, materials: kit.materials.map((material) => own.get(material)!) };
}

/** The size a figure has, or is growing into, in its look of that number. */
export function sizeOf({ looks }: Figure, number: number, tick: number) {
  const { model, scale, tick: from } = looks[number], next = looks[number + 1];
  if (next?.model !== model) return scale;
  return THREE.MathUtils.lerp(scale, next.scale, Math.max(0, 1 - (next.tick - tick) / Math.min(FIGURE_PACE, next.tick - from)));
}

const wrap = (phase: number) => (phase < 0 || phase > 1 ? phase - Math.floor(phase) : phase);

/** A copy of a model for one unit, in Source units and facing +X. */
export function createFigureModel({ gltf, bounds, materials, rests, shapes, burst: [speed, randomize, , twist = 0, turmoil = 0] }: FigureKit) {
  const model = clone(gltf.scene);
  shareSkeletons(model);
  const state = createState();
  /** The pieces that last as long fade as one. */
  const fades = new Map<number, { value: number }>();
  const own = new Map<string, THREE.MeshStandardMaterial>();
  const meshes = meshesOf(model);
  const last = meshes.map((mesh): number | undefined => {
    let root: THREE.Object3D = mesh;
    while (root.parent !== model) root = root.parent!;
    return root.userData.piece?.[0];
  });
  /** Whether this copy shares materials with the others, has its own, or has one for each mesh, which what sticks to the body takes. */
  let apart = -1;
  const setApart = (how: 0 | 1 | 2) => {
    if (how <= apart) return;
    apart = how;
    meshes.forEach((mesh, i) => {
      const shared = materials[i], lasts = last[i];
      mesh.material = shared;
      if (!how && !lasts && !isLive(shared)) return;
      const key = `${shared.uuid} ${lasts} ${how > 1 ? rests[i].elements : ''}`;
      if (!own.has(key)) {
        const material = copyOf(shared);
        if (lasts && !fades.has(lasts)) fades.set(lasts, { value: 1 });
        paint(material, { ...state, rest: { value: rests[i] }, ...(lasts && { unitFade: fades.get(lasts)! }) }, true);
        own.set(key, material);
      }
      mesh.material = own.get(key)!;
    });
  };
  setApart(0);
  for (const mesh of meshes) {
    mesh.receiveShadow = true;
    if (mesh instanceof THREE.SkinnedMesh) mesh.boundingSphere = bounds;
  }
  const parts: THREE.Object3D[] = [];
  model.traverse((object) => { if (object.userData.mask !== undefined) parts.push(object); });
  gatherBones(model);
  const pieces = model.children.filter(({ userData }) => userData.piece).map((node, i) => {
    node.visible = false;
    const [seconds, chance]: number[] = node.userData.piece;
    return { node, seconds, chance, there: false, from: node.position.clone(), debris: createDebris(shapes[i]) };
  });
  const whole = model.children.filter(({ userData }) => !userData.piece);
  let broken = false;
  const setBroken = (on: boolean) => {
    if (on === broken) return;
    broken = on;
    shown = -1;
    for (const object of whole) object.visible = !on;
    for (const { node } of pieces) node.visible = false;
  };
  let burst: Burst | undefined, elapsed = 0;
  const flight = new THREE.Vector3(), stray = new THREE.Vector3(), whirl = new THREE.Vector3();
  const random = (from: number, to: number) => from + (to - from) * THREE.MathUtils.seededRandom();
  const anywhere = (out: THREE.Vector3) => {
    const up = random(-1, 1), around = random(0, 2 * Math.PI), across = Math.sqrt(1 - up * up);
    return out.set(across * Math.cos(around), up, across * Math.sin(around));
  };

  const mixer = new THREE.AnimationMixer(model);
  const clips = new Map<number, THREE.AnimationClip>();
  for (const clip of gltf.animations) {
    const { index, additive } = clip.userData as ClipExtras;
    if (additive) clip.blendMode = THREE.AdditiveAnimationBlendMode;
    if (index === undefined) mixer.clipAction(clip).play();
    else clips.set(index, clip);
  }
  const actions = new Map<number, THREE.AnimationAction>();
  /** The clip a layer plays, on the bones of its mask if it has one. */
  const actionOf = (layer: number): THREE.AnimationAction | undefined => {
    const key = layer & 511;
    let action = actions.get(key);
    if (action) return action;
    let clip = clips.get(layerClip(layer));
    if (!clip) return undefined;
    if (layerMask(layer)) {
      const bones = new Set<string>(gltf.scene.userData.masks?.[layerMask(layer) - 1]);
      clip = new THREE.AnimationClip(`${clip.name} ${layerMask(layer)}`, clip.duration,
        clip.tracks.filter(({ name }) => bones.has(name.slice(0, name.lastIndexOf('.')))), clip.blendMode);
    }
    action = mixer.clipAction(clip).play();
    action.enabled = false;
    actions.set(key, action);
    return action;
  };
  const playing: THREE.AnimationAction[] = [];
  const isOverlay = (layer: number) => layerMask(layer) > 0 && !clips.get(layerClip(layer))?.userData.additive;

  function play({ poses, width }: Figure, tick: number, tickRate: number) {
    let low = 0, high = poses.length / width;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (poses[middle * width] <= tick) low = middle + 1;
      else high = middle;
    }
    const at = Math.max(0, low - 1) * width;
    const next = at + width < poses.length ? at + width : at;
    const span = poses[next] - poses[at], since = Math.max(0, tick - poses[at]);
    let same = span > 0, over = 0;
    for (let i = 1; i < width; i++) {
      same &&= sameLayer(poses[at + i], poses[next + i]);
      if (isOverlay(poses[at + i])) over += layerWeight(poses[at + i]);
    }
    for (let i = 1; i < width; i++) {
      const layer = poses[at + i];
      const action = layer && actionOf(layer);
      if (!action) continue;
      const { seconds: length = 1 } = clips.get(layerClip(layer))!.userData as ClipExtras;
      let phase = layerPhase(layer), weight = layerWeight(layer);
      if (same) {
        const advance = layerPhase(poses[next + i]) - phase;
        phase = wrap(phase + (advance + Math.round(span / (length * tickRate) - advance)) * since / span);
        weight = THREE.MathUtils.lerp(weight, layerWeight(poses[next + i]), since / span);
      } else if (span && span <= PAUSE) phase = Math.min(1, phase + since / (length * tickRate));
      // The mixer averages by weight, so what covers the rest has to outweigh it.
      action.weight = isOverlay(layer) ? weight / Math.max(0.001, 1 - over) : weight;
      action.time = phase * length;
      action.enabled = true;
      playing.push(action);
    }
  }

  let shown = -1;
  const object = toSource(model, 1);
  return {
    object,
    muzzle: model.getObjectByName('laser'),
    head: model.getObjectByName('head'),
    /** What makes its body flash. */
    flash() {
      setApart(1);
      return state;
    },
    /** What makes it look burnt, frozen and the like. */
    status() {
      setApart(2);
      return state;
    },
    set castShadow(on: boolean) {
      for (const mesh of meshes) mesh.castShadow = on && !(mesh.material as THREE.Material).userData.shadowless && !(mesh.material as THREE.Material).transparent;
    },
    /** Takes on the parts of a look, or the pieces they break into. */
    wear({ mask, invulnerable }: Look, inPieces: boolean, fade = 1) {
      setBroken(inPieces);
      if (fade < 1) setApart(1);
      state.unitFade.value = fade;
      state.unitInvulnerable.value = Number(!!invulnerable);
      if (mask !== shown && !broken) for (const part of parts) part.visible = !!(mask & part.userData.mask);
      shown = mask;
    },
    /** Moves as the figure did at a tick. */
    pose(figure: Figure, tick: number, tickRate: number, health: number) {
      state.unitHealth.value = health;
      for (const action of playing) action.enabled = false;
      playing.length = 0;
      if (figure.poses.length) {
        play(figure, tick, tickRate);
        mixer.update(0);
      } else if (gltf.animations.length) mixer.setTime(tick / tickRate);
    },
    /** Lies in the pieces it burst into some seconds ago. */
    shatter(how: Burst, seconds: number) {
      if (how !== burst || seconds < elapsed) {
        burst = how;
        THREE.MathUtils.seededRandom(how.seed);
        for (const piece of pieces) {
          piece.there = random(0, 1) <= piece.chance;
          anywhere(stray).multiplyScalar(randomize * Math.cbrt(random(0, 1)));
          if (twist) anywhere(whirl).multiplyScalar(THREE.MathUtils.degToRad(twist + random(-turmoil, turmoil)));
          piece.debris.launch(piece.debris.away(how.center, flight).multiplyScalar(speed).add(stray), 1 / object.scale.x, twist ? whirl : undefined);
        }
      }
      elapsed = seconds;
      for (const [lasts, fade] of fades) fade.value = lasts - seconds;
      for (const { node, seconds: lasts, there, from, debris } of pieces) {
        node.visible = there && seconds < lasts;
        if (node.visible) debris.pose(node, from, seconds, how.floor);
      }
    },
  };
}

export type FigureModel = ReturnType<typeof createFigureModel>;
