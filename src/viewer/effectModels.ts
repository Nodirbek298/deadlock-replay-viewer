import * as THREE from 'three';

import { loadAsset } from './assets.ts';
import { floatNumbers } from './bones.ts';
import type { Textures } from './effectDraw.ts';
import { AT, modelName, placeOf, random, ROW, VECTORS } from './effectSim.ts';
import type { CompiledSystem, Fields, Operator, System } from './effectSim.ts';
import { createFigureModel, loadFigure } from './figureModel.ts';
import type { FigureKit } from './figureModel.ts';
import { TOON } from './heroShading.ts';
import { EFFECT_MODEL, LIGHT_AT, LIGHT_ON } from './lighting.ts';

/**
 * Draws the particles that are models, each kind of model and material as one instanced mesh among the things of the map.
 * scripts/model-export.mjs writes the models and reads their materials, which the shader treats as the game's pbr shader does.
 */

/** A number, or an attribute that the particle system may set with what it is scaled by. */
type Term = number | [string, number];

interface Made {
  color?: string;
  mask?: string;
  glow?: string;
  veil?: string;
  unlit?: number;
  additive?: number;
  clear?: number;
  cuts?: number;
  both?: number;
  solid?: number;
  glows?: number;
  layered?: number;
  toon?: number;
  painted?: number;
  mix?: number;
  brightness?: number;
  from?: Record<string, Term[]>;
  [value: string]: number | number[] | string | Record<string, Term[]> | undefined;
}

type Slice = [start: number, length: number];
interface Part {
  material?: string;
  on: number;
  position: Slice;
  normal: Slice;
  uv: Slice;
  index: Slice;
  wide: boolean;
  bones?: Slice;
  /** Set where a byte is too small for the number of a bone. */
  many?: boolean;
  weights?: Slice;
  paint?: Slice;
}
interface Header {
  middle: number[];
  parts: Part[];
  on: number;
  /** Per body group the bits of its choices. */
  groups?: number[][];
  clips?: { name: string; frames: number; bones: number; rows: Slice }[];
}
interface Model extends Header {
  name: string;
  geometries: THREE.InstancedBufferGeometry[];
  poses?: { name: string; frames: number; bones: number; texture: THREE.DataTexture }[];
}

type Num = (s: System, i: number) => number;
type Vec = (s: System, i: number, out: number[]) => void;

/** How a renderer places its models. */
export interface Placing {
  o: Operator;
  models: { model: string; share: number }[];
  total: number;
  /** What a body group shows when no operator sets the choice; the game's effects count on the second. */
  choice?: number;
  /** Animations that the system picks one of for each particle. */
  clips?: string[];
  /** Writes the axes a particle's model is drawn along. */
  turned: ReturnType<typeof placeOf>;
  num: Record<string, Num>;
  vec: Record<string, Vec>;
  vars: { name: string; at: number; whole: boolean; scale: number }[];
}

const VALUES = 40;
const NONE = 19;
const toLinear = (x: number) => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;

const PRECISION = `
  precision highp float;
  precision highp int;
  precision highp sampler2D;
  #define texture2D texture`;

// What a material has is told by uniforms, and three.js adds nothing of its own to raw shaders, so that all share one
// program. Building one stops the picture for a moment.
const vertexShader = `${PRECISION}
  #define attribute in
  #define varying out
  uniform mat4 modelViewMatrix, projectionMatrix;
  attribute vec3 position, normal;
  attribute vec2 uv;
  attribute vec4 m0, m1, m2, tint, base, illum, shift, shift2, extra, bones, weights, paint;
  uniform sampler2D poses;
  uniform bool posed, painted;
  vec4 rowOf(float bone, int k) {
    ivec2 at = ivec2(int(bone + 0.5) * 3 + k, int(extra.z));
    return mix(texelFetch(poses, at, 0), texelFetch(poses, ivec2(at.x, int(extra.w)), 0), fract(extra.z));
  }
  varying vec4 vPaint;
  varying vec3 place, facing;
  varying vec2 surface;
  varying float away;
  flat varying vec4 vTint, vBase, vIllum, vShift, vShift2, vExtra;
  void main() {
    vPaint = painted ? vec4(mix(paint.rgb / 12.92, pow((paint.rgb + 0.055) / 1.055, vec3(2.4)), step(0.04045, paint.rgb)), paint.a) : vec4(1.0);
    vec4 p = vec4(position, 1.0);
    vec3 n = normal;
    if (posed) {
      vec4 a = vec4(0.0), b = vec4(0.0), c = vec4(0.0);
      for (int k = 0; k < 4; k++) {
        a += rowOf(bones[k], 0) * weights[k];
        b += rowOf(bones[k], 1) * weights[k];
        c += rowOf(bones[k], 2) * weights[k];
      }
      p = vec4(dot(a, p), dot(b, p), dot(c, p), 1.0);
      n = vec3(dot(a.xyz, n), dot(b.xyz, n), dot(c.xyz, n));
    }
    place = vec3(dot(m0, p), dot(m1, p), dot(m2, p));
    n /= vec3(m0.x * m0.x + m1.x * m1.x + m2.x * m2.x, m0.y * m0.y + m1.y * m1.y + m2.y * m2.y, m0.z * m0.z + m1.z * m1.z + m2.z * m2.z);
    facing = vec3(dot(m0.xyz, n), dot(m1.xyz, n), dot(m2.xyz, n));
    surface = uv;
    vTint = tint;
    vBase = base;
    vIllum = illum;
    vShift = shift;
    vShift2 = shift2;
    vExtra = extra;
    vec4 seen = modelViewMatrix * vec4(place, 1.0);
    away = -seen.z;
    gl_Position = projectionMatrix * seen;
  }`;

const fragmentShader = `${PRECISION}
  #define varying in
  out vec4 seen;
  uniform sampler2D color, mask, glow, veil;
  uniform vec4 scales, scales2, rim, amounts;
  uniform vec3 rimShape, eye, haze, ahead;
  uniform vec2 hazeRange;
  uniform float surfaceMark;
  uniform bool hasColor, hasMask, hasVeil, hasGlow, glows, clear, cuts, unlit, toon, additive;
  /** How the second reading of the opacity and the veil go together, or -1 without them. */
  uniform int layered;
  varying vec3 place, facing;
  varying vec2 surface;
  varying float away;
  flat varying vec4 vTint, vBase, vIllum, vShift, vShift2, vExtra;
  varying vec4 vPaint;
  ${LIGHT_AT}
  ${LIGHT_ON}
  ${TOON}
  float toSrgb(float c) { return c <= 0.0031308 ? c * 12.92 : pow(c, 0.41666) * 1.055 - 0.055; }
  void main() {
    vec2 at = surface * scales.xy + vShift.xy;
    vec4 c = hasColor ? texture2D(color, at) : vec4(1.0);
    float alpha = c.a;
    vec3 n = normalize(gl_FrontFacing ? facing : -facing);
    float masked = hasMask ? toSrgb(texture2D(mask, at).r) : 1.0;
    c.rgb = mix(c.rgb, c.rgb * vBase.rgb, masked);
    c.rgb = mix(c.rgb, c.rgb * vTint.rgb, masked * amounts.x);
    c.rgb = mix(c.rgb, c.rgb * vPaint.rgb, masked * amounts.x);
    if (layered >= 0) {
      alpha = hasColor ? texture2D(color, surface * scales.zw + vShift.zw).a : 1.0;
      float over = hasVeil ? toSrgb(texture2D(veil, surface * scales2.xy + vShift2.xy).r) : 1.0;
      alpha = layered == 1 ? clamp(alpha + over, 0.0, 1.0) : layered == 2 ? clamp(alpha - over, 0.0, 1.0) : alpha * over;
    }
    if (vExtra.y != 0.0) {
      float turned = abs(dot(ahead, n));
      alpha *= pow(max(0.001, vExtra.y < 0.0 ? 1.0 - turned : turned), abs(vExtra.y));
    }
    float lit = 0.0;
    if (glows) {
      vec3 edge = mix(rim.rgb, vec3(1.0), clamp((pow(max(0.0, dot(normalize(eye - place), n)), rimShape.z) - rimShape.x) / (rimShape.y - rimShape.x), 0.0, 1.0));
      float where = hasGlow ? toSrgb(texture2D(glow, surface * scales2.zw + vShift2.zw).r) : 1.0;
      vec3 own = mix(vIllum.rgb, vIllum.rgb * c.rgb, amounts.y) * edge;
      c.rgb = mix(c.rgb * mix(vec3(1.0), edge, where), own, where * clamp(vBase.a, 0.0, 1.0));
      lit = where * vBase.a;
    }
    alpha *= vTint.a * vExtra.x;
    if (clear) {
      alpha *= vPaint.a;
      if (alpha <= 0.0) discard;
      if (surfaceMark > 0.0) {
        seen = vec4(0.0, 0.0, 0.0, surfaceMark);
        return;
      }
      alpha = min(alpha, 1.0);
    } else {
      if (cuts && alpha < vIllum.a) discard;
      // Interleaved gradient noise stands for the game's screen of dots.
      if (vTint.a < fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))))) discard;
      alpha = 1.0;
    }
    if (unlit) c.rgb *= amounts.z;
    else {
      vec3 baked;
      if (toon) baked = (textureSize(lightColor, 0).x > 1 ? toonTone(lightColorAt(place)) : vec3(1.0)) * exposed(toonFrom(toonUp(0.5 + 0.5 * dot(toonPrimary(-ahead), n)), eye - place));
      else baked = textureSize(lightColor, 0).x > 1 ? lightOn(place, n) : vec3(0.4);
      c.rgb *= baked + lit;
      // Soul orbs ask to glow 500 times. In the game's picture their blue only just reaches full, with a faint halo.
      c.rgb /= max(1.0, max(c.r, max(c.g, c.b)) / 6.0);
    }
    float far = clamp((away - hazeRange.x) / (hazeRange.y - hazeRange.x), 0.0, 1.0);
    seen = additive ? vec4(c.rgb * (1.0 - far) * alpha, 0.0) : vec4(mix(c.rgb, haze, far) * alpha, clear ? alpha : surfaceMark);
  }`;

export const modelMaterial = (parameters: THREE.ShaderMaterialParameters = {}) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader, fragmentShader, ...parameters });

interface Batch {
  mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.RawShaderMaterial>;
  front?: THREE.Mesh;
  buffer: THREE.InstancedInterleavedBuffer;
  data: Float32Array;
  count: number;
  made: Made;
  images: string[];
}

export function createEffectModels(world: THREE.Object3D, textures: Textures, shared: Record<string, THREE.IUniform>, blank: THREE.Texture, loaded: () => void) {
  const group = new THREE.Group();
  world.add(group);
  let kit: { models: Set<string>; materials: Record<string, Made> } | undefined;
  const kitReady = { promise: undefined as Promise<void> | undefined };
  const models = new Map<string, Model | null>();
  const batches = new Map<string, Batch>();
  const figures = new Map<string, { kit?: FigureKit; copies: THREE.Group[]; used: number }>();
  let closed = false;

  const learn = () => kitReady.promise ??= loadAsset('game/fx/models.json').then((bytes) => {
    const { models: names, materials } = JSON.parse(new TextDecoder().decode(bytes));
    kit = { models: new Set(names), materials };
  });

  async function fetchModel(name: string) {
    await learn();
    if (!kit!.models.has(name)) return;
    const bytes = await new Response(new Response(await loadAsset(`game/fx/models/${name}.bin`)).body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    if (closed) return;
    const long = new DataView(bytes).getUint32(0, true);
    const header: Header = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, long)));
    const base = 4 + long + (-long & 3);
    const geometries = header.parts.map(({ position, normal, uv, index, wide, bones, many, weights, paint }) => {
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bytes, base + position[0], position[1]), 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(bytes, base + normal[0], normal[1]), 4, true));
      geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(bytes, base + uv[0], uv[1]), 2));
      geometry.setIndex(new THREE.BufferAttribute(wide ? new Uint32Array(bytes, base + index[0], index[1]) : new Uint16Array(bytes, base + index[0], index[1]), 1));
      if (bones && weights) {
        geometry.setAttribute('bones', floatNumbers(new (many ? Uint16Array : Uint8Array)(bytes, base + bones[0], bones[1])));
        geometry.setAttribute('weights', new THREE.BufferAttribute(new Uint8Array(bytes, base + weights[0], weights[1]), 4, true));
      }
      if (paint) geometry.setAttribute('paint', new THREE.BufferAttribute(new Uint8Array(bytes, base + paint[0], paint[1]), 4, true));
      return geometry;
    });
    const poses = header.clips?.map(({ name: clip, frames, bones, rows }) => {
      const texture = new THREE.DataTexture(new Float32Array(bytes, base + rows[0], rows[1]), bones * 3, frames, THREE.RGBAFormat, THREE.FloatType);
      texture.needsUpdate = true;
      return { name: clip, frames, bones, texture };
    });
    models.set(name, { ...header, name, geometries, poses });
    for (const { material } of header.parts) if (material) imagesOf(kit!.materials[material]).forEach(textures.get);
    loaded();
  }

  const imagesOf = (made?: Made) => made ? [made.color, made.mask, made.glow, made.veil].filter((name): name is string => !!name) : [];

  function get(path: string) {
    const name = modelName(path);
    const model = models.get(name);
    if (model === undefined) {
      models.set(name, null);
      fetchModel(name).catch(() => {});
    }
    return model;
  }

  function figureOf(name: string) {
    let entry = figures.get(name);
    if (!entry) {
      figures.set(name, entry = { copies: [], used: 0 });
      loadFigure(name, 0).then(kit => {
        if (!kit || closed) return;
        entry!.kit = kit;
        loaded();
      }).catch(error => console.warn('Skipping particle model:', name, error));
    }
    if (!entry.kit) return;
    const at = entry.used++;
    if (!entry.copies[at]) {
      const copy = new THREE.Group().add(createFigureModel(entry.kit).object);
      copy.matrixAutoUpdate = false;
      group.add(copy);
      entry.copies.push(copy);
    }
    return entry.copies[at];
  }

  function batchOf(model: Model, part: number, material: string, clip: number) {
    const key = `${model.name} ${part} ${clip} ${material}`;
    let batch = batches.get(key);
    if (batch) return batch;
    const made = kit!.materials[material];
    if (!made) return;
    const value = (name: string, fallback: number[]) => (made[name] as number[] | undefined) ?? fallback;
    const images = imagesOf(made);
    const posed = clip >= 0 && !!model.parts[part].bones;
    const clear = !!(made.clear || made.additive);
    const traits: Record<string, boolean> = {
      posed, clear, hasColor: !!made.color, hasMask: !!made.mask, hasVeil: !!made.veil, hasGlow: !!made.glow, painted: !!(made.painted && model.parts[part].paint),
      cuts: !!made.cuts, unlit: !!made.unlit, additive: !!made.additive, glows: !!made.glows, toon: !!made.toon,
    };
    const shader = modelMaterial({
      uniforms: {
        ...shared, surfaceMark: { value: clear ? 0 : EFFECT_MODEL }, color: { value: blank }, mask: { value: blank }, glow: { value: blank }, veil: { value: blank },
        poses: { value: posed ? model.poses![clip].texture : null },
        scales: { value: [...value('scale', [1, 1]), ...value('clearScale', [1, 1])] }, scales2: { value: [...value('veilScale', [1, 1]), ...value('glowScale', [1, 1])] },
        rim: { value: [...value('rim', [1, 1, 1]).map(toLinear), 0] }, rimShape: { value: [...value('rimRange', [0, 1]), value('rimPower', [5])[0]] },
        amounts: { value: [value('vertex', [1])[0], value('albedo', [0])[0], value('boost', [1])[0], 0] },
        layered: { value: made.layered ? made.mix ?? 0 : -1 }, ...Object.fromEntries(Object.entries(traits).map(([name, value]) => [name, { value }])),
      },
      side: made.both ? THREE.DoubleSide : THREE.FrontSide,
      transparent: clear, depthWrite: !clear, toneMapped: false,
      blending: clear ? THREE.CustomBlending : THREE.NoBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    const geometry = new THREE.InstancedBufferGeometry();
    const { attributes, index } = model.geometries[part];
    for (const name in attributes) geometry.setAttribute(name, attributes[name]);
    geometry.setIndex(index);
    const mesh = new THREE.Mesh(geometry, shader);
    mesh.frustumCulled = false;
    batch = { mesh, buffer: undefined!, data: new Float32Array(0), count: 0, made, images };
    if (made.solid && clear) {
      // The nearest surface writes depth and the projection mask without changing the underlying color.
      const front = modelMaterial({
        uniforms: { ...shader.uniforms, surfaceMark: { value: EFFECT_MODEL } }, side: shader.side, transparent: true,
        blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.OneFactor,
        blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.ZeroFactor,
      });
      batch.front = new THREE.Mesh(geometry, front);
      batch.front.frustumCulled = false;
      batch.front.renderOrder = -1;
      group.add(batch.front);
    }
    grow(batch, 8);
    group.add(mesh);
    batches.set(key, batch);
    return batch;
  }

  function grow(batch: Batch, room: number) {
    const data = new Float32Array(room * VALUES);
    data.set(batch.data);
    batch.data = data;
    const { geometry } = batch.mesh;
    batch.buffer = new THREE.InstancedInterleavedBuffer(data, VALUES).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedInterleavedBuffer;
    ['m0', 'm1', 'm2', 'tint', 'base', 'illum', 'shift', 'shift2', 'extra'].forEach((name, k) => geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(batch.buffer, 4, k * 4)));
  }

  /** Compiles a renderer, and starts fetching what it draws. */
  function compile(o: Operator, { compiler: z, data }: CompiledSystem): Placing | undefined {
    const list = (o.ModelList ?? []).filter(({ model }: Fields) => model && model !== 'models/null.vmdl')
      .map(({ model, flRelativeProbabilityOfSpawn: share = 1 }: Fields) => ({ model, share }));
    if (!list.length && o.modelInput?.nType !== 'PM_TYPE_CONTROL_POINT') return;
    for (const { model } of list) get(model);
    if (o.hOverrideMaterial) learn().then(() => imagesOf(kit!.materials[o.hOverrideMaterial]).forEach(textures.get)).catch(() => {});
    const written = [...data.init ?? [], ...data.op ?? []].some(({ nOutputField, nFieldOutput }: Fields) => (nOutputField ?? nFieldOutput) === 18);
    return {
      o, turned: placeOf(o, z), models: list, choice: written && o.nSubModelField !== NONE ? undefined : 1, clips: data.init?.find((init) => init.class === 'RandomNamedModelSequence')?.names,
      total: list.reduce((sum: number, { share }: { share: number }) => sum + share, 0),
      num: {
        radius: z.num(o.flRadiusScale, 1), alpha: z.num(o.flAlphaScale, 1), rate: z.num(o.flAnimationRate, 30), pick: z.num(o.flManualModelSelection, -1),
      },
      vec: { offset: z.vec(o.vecLocalOffset, [0, 0, 0]), tint: z.vec(o.vecColorScale, [1, 1, 1]) },
      vars: (o.MaterialVars ?? []).map(({ strVariable, nVariableField = 18, flScale = 1 }: Fields) => ({ name: strVariable.slice(1), at: AT[nVariableField], whole: VECTORS.has(nVariableField), scale: flScale })),
    };
  }

  const turned = new Float32Array(9);
  const offset = [0, 0, 0], tint = [1, 1, 1], illum = [1, 1, 1], moved = [0, 0], values = [0, 0, 0];

  /** Reads a value of a material, from the particle where its expression says so and the system sets it. */
  function read(place: Placing, made: Made, name: string, fallback: number[], s: System, i: number, out: number[]) {
    const fixed = made[name] as number[] | undefined;
    for (let k = 0; k < fallback.length; k++) out[k] = (fixed ?? fallback)[k];
    const terms = made.from?.[name];
    if (!terms) return false;
    let k = 0, found = false;
    for (const term of terms) {
      if (typeof term === 'number') {
        if (terms.length > 1) out[k] = term;
        k++;
        continue;
      }
      const item = place.vars.find((other) => other.name === term[0]);
      if (item) {
        found = true;
        const wide = item.whole && fallback.length === 3;
        for (let j = 0; j < (fallback.length === 3 ? 3 : 1); j++) out[k + j] = s.now[i + item.at + (wide ? j : 0)] * item.scale * term[1];
      }
      k++;
    }
    return found;
  }

  function scrolled(place: Placing, made: Made, kind: string, s: System, i: number, seconds: number, data: Float32Array, to: number) {
    const [scale, shift, scroll] = kind ? [`${kind}Scale`, `${kind}Shift`, `${kind}Scroll`] : ['scale', 'shift', 'scroll'];
    read(place, made, scroll, [0, 0], s, i, moved);
    const by = made[scale] as number[] | undefined;
    for (let k = 0; k < 2; k++) {
      const gone = moved[k] * seconds;
      data[to + k] = (gone - Math.floor(gone)) * (by?.[k] ?? 1);
    }
    read(place, made, shift, [0, 0], s, i, moved);
    data[to] += moved[0];
    data[to + 1] += moved[1];
  }

  return {
    compile,
    tint: (name: string) => kit?.materials[name]?.tint as number[] | undefined,

    begin() {
      for (const batch of batches.values()) batch.count = 0;
      for (const entry of figures.values()) while (entry.used) entry.copies[--entry.used].visible = false;
    },

    /** Adds every particle of a system. `seconds` runs the materials that move by themselves. */
    add(place: Placing, s: System, seconds: number) {
      const { o, num, vec } = place;
      const { now } = s;
      for (let i = 0; i < s.count * ROW; i += ROW) {
        const alpha = Math.min(1, Math.max(0, now[i + AT[7]] * now[i + AT[o.nAlpha2Field ?? 16]] * num.alpha(s, i)));
        const radius = o.bIgnoreRadius ? 1 : now[i + AT[3]] * num.radius(s, i);
        if (!(alpha > 0.004) || !(radius > 1e-4)) continue;
        if (!place.models.length) {
          const name = s.root.models?.[o.modelInput.nControlPoint ?? 0];
          const copy = name && figureOf(name);
          if (!copy) continue;
          place.turned(s, i, turned);
          copy.matrix.set(
            turned[0], turned[3], turned[6], now[i],
            turned[1], turned[4], turned[7], now[i + 1],
            turned[2], turned[5], turned[8], now[i + 2],
            0, 0, 0, 1,
          );
          copy.matrixWorldNeedsUpdate = copy.visible = true;
          continue;
        }
        const chosen = num.pick(s, i);
        let path = place.models[0].model;
        if (chosen >= 0) path = place.models[Math.min(place.models.length - 1, Math.floor(chosen))].model;
        else if (place.models.length > 1) {
          let left = random(s.seed, now[i + AT[11]], 977) * place.total;
          for (const { model, share } of place.models) {
            path = model;
            if ((left -= share) < 0) break;
          }
        }
        const model = get(path);
        if (!model) continue;

        place.turned(s, i, turned);
        vec.offset(s, i, offset);
        if (o.bCenterOffset) for (let k = 0; k < 3; k++) offset[k] -= model.middle[k];

        // Blended as the game does, in the colors as they are written.
        vec.tint(s, i, tint);
        for (let k = 0; k < 3; k++) {
          const c = Math.min(1, Math.max(0, now[i + AT[6] + k])), by = tint[k];
          const mode = o.nColorBlendType ?? 'MULTIPLY';
          tint[k] = o.bSuppressTint ? 1 : toLinear(Math.min(1, mode === 'REPLACE' ? by : mode === 'ADD' ? c + by : c * by * (/2X/.test(mode) ? 2 : 1)));
        }

        let clip = -1, first = 0, second = 0;
        if (model.poses?.length) {
          const picked = Math.max(0, Math.round(now[i + AT[o.nAnimationField ?? 13]]));
          const wanted = o.SequenceName || place.clips?.[picked];
          const named = wanted ? model.poses.findIndex(({ name }) => name === wanted) : -1;
          clip = named >= 0 ? named : picked % model.poses.length;
          if (o.bAnimated) {
            const { frames } = model.poses[clip];
            let frame = o.bManualAnimFrame && o.nManualFrameField !== NONE ? now[i + AT[o.nManualFrameField ?? 8]] : (s.time - now[i + AT[8]]) * num.rate(s, i)
              * (o.bScaleAnimationRate && o.nAnimationScaleField !== NONE ? now[i + AT[o.nAnimationScaleField ?? 10]] : 1);
            if (o.bForceLoopingAnimation && frames > 1) frame -= Math.floor(frame / (frames - 1)) * (frames - 1);
            first = Math.min(frames - 1, Math.max(0, frame));
            second = Math.min(frames - 1, Math.floor(first) + 1);
          }
        }

        let on = model.on;
        const { groups } = model;
        if (groups && !/IGNORED/.test(o.nSubModelFieldType ?? '')) {
          const choice = [18, NONE].includes(o.nSubModelField ?? 18) && place.choice !== undefined ? place.choice : Math.max(0, Math.floor(now[i + AT[o.nSubModelField ?? 18]]));
          if (/MASK/.test(o.nSubModelFieldType ?? '')) on = choice;
          else if (/INDEX/.test(o.nSubModelFieldType ?? '')) on = 1 << choice;
          else {
            const bits = groups[o.nBodyGroupField === NONE ? 0 : Math.max(0, Math.floor(now[i + AT[o.nBodyGroupField ?? 9]]))];
            if (bits) on = on & ~bits.reduce((sum, bit) => sum | bit, 0) | bits[Math.min(bits.length - 1, choice)];
          }
        }

        for (let part = 0; part < model.parts.length; part++) {
          if (!(model.parts[part].on & on)) continue;
          const own = model.parts[part].material;
          const replaced = o.hOverrideMaterial && !(o.bOverrideTranslucentMaterials === false && own && kit!.materials[own]?.clear);
          const material = replaced ? o.hOverrideMaterial : own;
          const made = material && kit!.materials[material];
          if (!made) continue;
          const batch = batchOf(model, part, material, clip);
          if (!batch || batch.images.some((name) => !textures.get(name))) continue;
          if (batch.count * VALUES === batch.data.length) grow(batch, batch.count * 2);
          const { data } = batch;
          const to = batch.count++ * VALUES;
          for (let r = 0; r < 3; r++) {
            data[to + r * 4] = turned[r];
            data[to + r * 4 + 1] = turned[3 + r];
            data[to + r * 4 + 2] = turned[6 + r];
            data[to + r * 4 + 3] = now[i + r] + turned[r] * offset[0] + turned[3 + r] * offset[1] + turned[6 + r] * offset[2];
            data[to + 12 + r] = tint[r];
          }
          data[to + 15] = alpha;
          read(place, made, 'tint', [1, 1, 1], s, i, values);
          read(place, made, 'illum', [1, 1, 1], s, i, illum);
          for (let k = 0; k < 3; k++) {
            data[to + 16 + k] = toLinear(Math.max(0, values[k])) * (made.brightness ?? 1);
            data[to + 20 + k] = toLinear(Math.max(0, illum[k]));
          }
          read(place, made, 'power', [1], s, i, values);
          data[to + 19] = values[0];
          read(place, made, 'cut', [0.5], s, i, values);
          data[to + 23] = values[0];
          scrolled(place, made, '', s, i, seconds, data, to + 24);
          scrolled(place, made, 'clear', s, i, seconds, data, to + 26);
          scrolled(place, made, 'veil', s, i, seconds, data, to + 28);
          scrolled(place, made, 'glow', s, i, seconds, data, to + 30);
          read(place, made, 'opacity', [1], s, i, values);
          data[to + 32] = values[0];
          read(place, made, 'angle', [0], s, i, values);
          data[to + 33] = values[0];
          data[to + 34] = first;
          data[to + 35] = second;
        }
      }
    },

    end() {
      for (const { mesh, front, buffer, count, made, images } of batches.values()) {
        mesh.visible = count > 0;
        if (front) front.visible = mesh.visible;
        if (!count) continue;
        mesh.geometry.instanceCount = count;
        const { uniforms } = mesh.material;
        for (const name of ['color', 'mask', 'glow', 'veil'] as const) if (made[name] && images.includes(made[name])) uniforms[name].value = textures.get(made[name]);
        buffer.clearUpdateRanges();
        buffer.addUpdateRange(0, count * VALUES);
        buffer.needsUpdate = true;
      }
    },

    dispose() {
      closed = true;
      world.remove(group);
      for (const { mesh, front } of batches.values()) {
        mesh.geometry.dispose();
        mesh.material.dispose();
        (front?.material as THREE.Material | undefined)?.dispose();
      }
      for (const model of models.values()) {
        model?.geometries.forEach((geometry) => geometry.dispose());
        model?.poses?.forEach(({ texture }) => texture.dispose());
      }
    },
  };
}

export type EffectModels = ReturnType<typeof createEffectModels>;
