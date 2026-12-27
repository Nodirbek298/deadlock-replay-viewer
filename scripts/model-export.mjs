import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';

const INCH = 0.0254;
const FPS = 30;
/** Larger ones are whole heroes. Those are taken only with the animations that an effect names, as all of a hero's would be most of the download. */
const MOST_TRIANGLES = 60000;
const MOST_OF_A_HERO = 200000;
/** The game's number for no attribute. */
const NONE = 19;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const round = (value, digits) => Math.round(value * 10 ** digits) / 10 ** digits;
/** glTF's x is the game's y, its y the game's z and its z the game's x. */
const FROM = [2, 0, 1];

function multiply(a, b) {
  const out = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return out;
}

function compose([x, y, z], [qx, qy, qz, qw], [sx, sy, sz]) {
  return [
    (1 - 2 * (qy * qy + qz * qz)) * sx, 2 * (qx * qy + qz * qw) * sx, 2 * (qx * qz - qy * qw) * sx, 0,
    2 * (qx * qy - qz * qw) * sy, (1 - 2 * (qx * qx + qz * qz)) * sy, 2 * (qy * qz + qx * qw) * sy, 0,
    2 * (qx * qz + qy * qw) * sz, 2 * (qy * qz - qx * qw) * sz, (1 - 2 * (qx * qx + qy * qy)) * sz, 0,
    x, y, z, 1,
  ];
}

function sampled(sampler, time) {
  const times = sampler.getInput().getArray(), size = sampler.getOutput().getElementSize();
  let k = times.findIndex((t) => t > time);
  k = k < 0 ? times.length - 1 : Math.max(0, k - 1);
  const next = Math.min(times.length - 1, k + 1);
  const t = next > k ? Math.min(1, Math.max(0, (time - times[k]) / (times[next] - times[k]))) : 0;
  const a = sampler.getOutput().getElement(k, []), b = sampler.getOutput().getElement(next, []);
  const flip = size === 4 && a.reduce((sum, v, i) => sum + v * b[i], 0) < 0 ? -1 : 1;
  const out = a.map((v, i) => v + (b[i] * flip - v) * t);
  if (size < 4) return out;
  const length = Math.hypot(...out);
  return out.map((v) => v / length);
}

/** Three rows per bone and frame: how it moves the vertices, in the game's axes. */
function palette(document, skin, animation, bones) {
  const all = skin.listJoints(), joints = bones.map((bone) => all[bone]), inverse = skin.getInverseBindMatrices();
  const tracks = new Map();
  let seconds = 0;
  for (const channel of animation.listChannels()) {
    const node = channel.getTargetNode();
    if (!tracks.has(node)) tracks.set(node, {});
    tracks.get(node)[channel.getTargetPath()] = channel.getSampler();
    seconds = Math.max(seconds, channel.getSampler().getInput().getMax([])[0]);
  }
  const frames = Math.round(seconds * FPS) + 1;
  const out = new Float32Array(frames * joints.length * 12);
  const local = (node, time) => {
    const { translation, rotation, scale } = tracks.get(node) ?? {};
    return compose(translation ? sampled(translation, time) : node.getTranslation(), rotation ? sampled(rotation, time) : node.getRotation(), scale ? sampled(scale, time) : node.getScale());
  };
  for (let frame = 0; frame < frames; frame++) {
    const placed = new Map();
    const place = (node) => {
      if (!node) return IDENTITY;
      if (!placed.has(node)) placed.set(node, multiply(place(node.getParentNode()), local(node, frame / FPS)));
      return placed.get(node);
    };
    joints.forEach((joint, j) => {
      const m = multiply(place(joint), inverse.getElement(bones[j], []));
      for (let r = 0; r < 3; r++) {
        const at = (frame * joints.length + j) * 12 + r * 4;
        for (let c = 0; c < 3; c++) out[at + c] = round(m[FROM[c] * 4 + FROM[r]], 5);
        out[at + 3] = round(m[12 + FROM[r]] / INCH, 3);
      }
    });
  }
  return { name: animation.getName(), frames, bones: joints.length, rows: out };
}

/** What a model file says of its body groups: per mesh which it belongs to, per group the choices, and what is on by itself. */
function groupsOf(text) {
  const list = (name) => text.match(new RegExp(`\\t${name} =\\s+\\[([^\\]]*)\\]`))?.[1].split(',').map((item) => item.trim()).filter(Boolean) ?? [];
  const names = list('m_meshGroups').map((name) => name.replaceAll('"', '').replace(/_#&.*$/, '')).map((name) => name.split('_@'));
  const near = list('m_refLODGroupMasks').map((mask) => (BigInt(mask) & 1n) !== 0n);
  const small = (mask) => Number(BigInt.asUintN(24, BigInt(mask)));
  const masks = list('m_refMeshGroupMasks').filter((_, i) => near[i] ?? true).map(small);
  const groups = [...new Set(names.map(([group]) => group))].map((group) => names.flatMap(([name], bit) => name === group ? [1 << bit] : []));
  return { masks, groups, on: small(text.match(/m_nDefaultMeshGroupMask = (\d+)/)?.[1] ?? 0xffffff) };
}

/**
 * The meshes a renderer shows, as bits, chosen the way the viewer does. Undefined if that varies or no choice is made.
 * @param system The particle system of the renderer.
 */
function shownBy({ init = [], op = [] }, { nSubModelFieldType: kind = '', nSubModelField: field = 18, nBodyGroupField: groupField = 9 }, { groups, on }) {
  if (!groups.length || /IGNORED/.test(kind)) return on;
  if (kind) return;
  const value = (at, otherwise) => {
    const writers = [...init, ...op].filter(({ nOutputField, nFieldOutput }) => (nOutputField ?? nFieldOutput) === at);
    if (!writers.length || at === NONE) return otherwise;
    const [{ class: name, InputValue: input = 0 }] = writers;
    return writers.length === 1 && name === 'InitFloat' && typeof input === 'number' ? input : undefined;
  };
  const choice = value(field, 1), group = groups[value(groupField, 0)];
  if (choice === undefined || !group) return;
  return on & ~group.reduce((sum, bit) => sum | bit, 0) | group[Math.min(group.length - 1, choice)];
}

/** The four bones that move a vertex most, whose weights add up to one, of up to eight. */
function strongest(primitive, vertex) {
  const pairs = [0, 1].flatMap((set) => {
    const joints = primitive.getAttribute(`JOINTS_${set}`)?.getElement(vertex, []), weights = primitive.getAttribute(`WEIGHTS_${set}`)?.getElement(vertex, []);
    return joints ? joints.map((joint, k) => [joint, weights[k]]) : [];
  }).sort((a, b) => b[1] - a[1]).slice(0, 4);
  const sum = pairs.reduce((total, [, weight]) => total + weight, 0) || 1;
  return pairs.map(([joint, weight]) => [weight > 0 ? joint : pairs[0][0], weight / sum]);
}

/** Meshes of the nearest level of detail that `shown` has bits of, all without it. */
const meshesOf = (document, { masks }, shown) => document.getRoot().listNodes().filter((node) => node.getMesh())
  .map((node, k) => ({ node, on: masks[k] ?? 0xffffff })).filter(({ on }) => shown === undefined || on & shown);

const trianglesOf = (meshes) => meshes.flatMap(({ node }) => node.getMesh().listPrimitives()).reduce((sum, primitive) => sum + primitive.getIndices().getCount() / 3, 0);

/** Writes a model as a header in JSON and plain arrays behind it. */
function pack(document, text, clips, shown) {
  const { masks, groups, on } = groupsOf(text);
  const buffers = [];
  let size = 0;
  const store = (array) => {
    const at = size;
    buffers.push(Buffer.from(array.buffer, array.byteOffset, array.byteLength), Buffer.alloc(-array.byteLength & 3));
    size += array.byteLength + (-array.byteLength & 3);
    return [at, array.length];
  };
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  const meshes = meshesOf(document, { masks }, shown);
  const animations = document.getRoot().listAnimations().filter((animation) => clips.has('') || clips.has(animation.getName()));
  const skin = animations.length ? document.getRoot().listSkins()[0] : undefined;
  const bones = new Map();
  const parts = meshes.flatMap(({ node, on }) => node.getMesh().listPrimitives().map((primitive) => {
    const read = (name) => primitive.getAttribute(name)?.getArray();
    const from = read('POSITION'), across = read('NORMAL'), count = from.length / 3;
    const position = new Float32Array(from.length), normal = new Int8Array(count * 4);
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < 3; j++) {
        const v = position[i * 3 + j] = round(from[i * 3 + FROM[j]] / INCH, 3);
        low[j] = Math.min(low[j], v);
        high[j] = Math.max(high[j], v);
        normal[i * 4 + j] = Math.round(across[i * 3 + FROM[j]] * 127);
      }
    }
    const index = primitive.getIndices().getArray();
    const part = {
      material: primitive.getMaterial()?.getExtras().vmat?.Name, on,
      position: store(position), normal: store(normal), uv: store((read('TEXCOORD_0') ?? new Float32Array(count * 2)).map((v) => round(v, 5))),
      index: store(count < 65536 ? Uint16Array.from(index) : Uint32Array.from(index)), wide: count >= 65536,
    };
    const paint = primitive.getAttribute('COLOR_0');
    if (paint) part.paint = store(Uint8Array.from({ length: count * 4 }, (_, i) => Math.round((paint.getElement(i >> 2, [])[i & 3] ?? 1) * 255)));
    if (skin && read('JOINTS_0')) {
      const pairs = Array.from({ length: count }, (_, i) => strongest(primitive, i)).flat();
      for (const [joint] of pairs) if (!bones.has(joint)) bones.set(joint, bones.size);
      if (bones.size > 256) part.many = true;
      part.bones = store((part.many ? Uint16Array : Uint8Array).from(pairs, ([joint]) => bones.get(joint)));
      part.weights = store(Uint8Array.from(pairs, ([, weight]) => Math.round(weight * 255)));
    }
    return part;
  }));
  const header = {
    middle: low.map((v, k) => round((v + high[k]) / 2, 2)), parts, on, groups: groups.length > 0 ? groups : undefined,
    clips: skin && animations.map((animation) => {
      const { rows, ...clip } = palette(document, skin, animation, [...bones.keys()]);
      return { ...clip, rows: store(rows) };
    }),
  };
  const json = Buffer.from(JSON.stringify(header));
  const start = Buffer.alloc(4);
  start.writeUInt32LE(json.length);
  return gzipSync(Buffer.concat([start, json, Buffer.alloc(-json.length & 3), ...buffers]), { level: 9 });
}

/** Where an attachment point of a model is at the start of a clip, in the model's own space. */
function pointAt(document, text, points, name, clip) {
  const point = points.split(/\n\t+key = /).find((entry) => entry.toLowerCase().startsWith(`"${name.toLowerCase()}"`));
  const [bone] = point?.match(/m_influenceNames =\s+\[\s+"([^"]*)"/)?.slice(1) ?? [];
  const skeleton = text.slice(text.indexOf('m_modelSkeleton'));
  const list = (field) => skeleton.match(new RegExp(`\\t${field} =\\s+\\[([\\s\\S]*?)\\n\\t+\\]\\s`))?.[1] ?? '';
  const rows = (field) => [...list(field).matchAll(/\[([^\]]+)\]/g)].map(([, row]) => row.split(',').map(Number));
  const names = [...list('m_boneName').matchAll(/"([^"]*)"/g)].map(([, bone]) => bone), parents = list('m_nParent').split(',').filter((k) => k.trim()).map(Number);
  const at = names.indexOf(bone);
  if (at < 0) return;
  const places = rows('m_bonePosParent'), turns = rows('m_boneRotParent');
  const bound = (k) => k < 0 ? IDENTITY : multiply(bound(parents[k]), compose(places[k], turns[k], [1, 1, 1]));
  const [x, y, z] = point.match(/m_vInfluenceOffsets =\s+\[\s+\[([^\]]+)\]/)[1].split(',').map(Number);
  const m = bound(at), rest = [0, 1, 2].map((r) => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]);
  const skin = document.getRoot().listSkins()[0], animation = document.getRoot().listAnimations().find((made) => made.getName() === clip);
  const joint = skin?.listJoints().findIndex((node) => node.getName() === bone) ?? -1;
  if (joint < 0 || !animation) return rest.map((v) => round(v, 2));
  const { rows: moved } = palette(document, skin, animation, [joint]);
  return [0, 1, 2].map((r) => round(moved[r * 4] * rest[0] + moved[r * 4 + 1] * rest[1] + moved[r * 4 + 2] * rest[2] + moved[r * 4 + 3], 2));
}

/** A number, or an attribute that the particle system sets with what it is scaled by. */
function term(text) {
  const [, minus, name, by] = text.trim().match(/^(-?)\$(\w+)(?:\*([\d.]+))?$/) ?? [];
  return name ? [name, (minus ? -1 : 1) * Number(by ?? 1)] : Number(text);
}

/** The attributes in an expression of a material. Those that also use the time or a function are left as they are without them. */
function expression(text) {
  const [, inside = text.replace(/^return |;$/g, '')] = text.match(/^return float[23]\((.*)\);$/) ?? [];
  const terms = inside.split(',').map(term);
  return terms.every((value) => Array.isArray(value) || !Number.isNaN(value)) ? terms : undefined;
}

/**
 * Fields of the game's pbr shader that effects use, by the name the viewer knows them under.
 * Many materials also have an expression for g_tColor, but particles only set numbers, and the game then keeps the texture of the file.
 */
const FIELDS = {
  tint: 'g_vColorTint', illum: 'g_vSelfIllumTint', power: 'g_flSelfIllumScale', albedo: 'g_flSelfIllumAlbedoFactor', opacity: 'g_flOpacityScale',
  angle: 'g_flAlphaAnglePower', cut: 'g_flAlphaTestReference', vertex: 'g_fVertexColorStrength', boost: 'g_flUnlitAdditiveScale',
  rim: 'g_vSelfIllumFresnelMaskTint', rimRange: 'g_vSelfIllumFresnelMaskRange', rimPower: 'g_flSelfIllumFresnelMaskExponent',
  scale: 'g_vAlbedoTexcoordScale', shift: 'g_vAlbedoTexcoordOffset', scroll: 'g_vAlbedoScrollSpeed', turn: 'g_flAlbedoTexcoordRotation',
  clearScale: 'g_vTranslucentTexcoordScale0_', clearShift: 'g_vTranslucentTexcoordOffset0_', clearScroll: 'g_vTranslucentScrollSpeed0_',
  veilScale: 'g_vTranslucentTexcoordScale1_', veilShift: 'g_vTranslucentTexcoordOffset1_', veilScroll: 'g_vTranslucentScrollSpeed1_',
  glowScale: 'g_vSelfIllumTexcoordScale', glowShift: 'g_vSelfIllumTexcoordOffset', glowScroll: 'g_vSelfIllumScrollSpeed',
};
const DEFAULTS = {
  tint: [1, 1, 1], illum: [1, 1, 1], power: [1], albedo: [0], opacity: [1], angle: [0], cut: [0.5], vertex: [1], boost: [1], rim: [1, 1, 1], rimRange: [0, 1], rimPower: [5],
  scale: [1, 1], shift: [0, 0], scroll: [0, 0], turn: [0], clearScale: [1, 1], clearShift: [0, 0], clearScroll: [0, 0], veilScale: [1, 1], veilShift: [0, 0], veilScroll: [0, 0],
  glowScale: [1, 1], glowShift: [0, 0], glowScroll: [0, 0],
};
const FLAGS = {
  unlit: 'F_UNLIT', additive: 'F_ADDITIVE_BLEND', clear: 'F_TRANSLUCENT', cuts: 'F_ALPHA_TEST', both: 'F_RENDER_BACKFACES', solid: 'F_WRITE_DEPTH_BEFORE_ALPHA_BLENDING', glows: 'F_SELF_ILLUM',
  layered: 'F_ADVANCED_TRANSLUCENCY', toon: 'F_USE_NPR_LIGHTING', painted: 'F_VERTEX_COLOR', mix: 'g_nTranslucencyBlendMode1',
};

/** @param compiled The DATA block of a material. @param source Its decompiled file, which spells out the expressions. */
function materialOf(compiled, source, texture) {
  const image = (name) => {
    const path = compiled.match(new RegExp(`"${name}"\\s+m_pValue = resource:"([^"]+)"`))?.[1];
    return path && !path.includes('/default_mask') ? texture(path) : undefined;
  };
  const number = (name) => Number(compiled.match(new RegExp(`"${name}"\\s+m_(?:n|fl)Value = (\\S+)`))?.[1] ?? NaN);
  const vector = (name) => compiled.match(new RegExp(`"${name}"\\s+m_value = \\[([^\\]]+)`))?.[1].split(',').map(Number);
  const made = { color: image('g_tColor'), mask: image('g_tTintMask'), glow: image('g_tSelfIllumMask'), veil: image('g_tAltTranslucency') };
  for (const [name, flag] of Object.entries(FLAGS)) if (number(flag) > 0) made[name] = number(flag);
  if (number('F_PAINT_VERTEX_COLORS') > 0) made.painted = 1;
  for (const [name, field] of Object.entries(FIELDS)) {
    const fallback = DEFAULTS[name], value = vector(`${field}1`)?.slice(0, fallback?.length) ?? [number(`${field}1`)];
    if (fallback && !value.some(Number.isNaN) && value.join() !== fallback.join()) made[name] = value;
  }
  const brightness = vector('g_vAlbedoContrastSaturationBrightness1')?.[2] ?? 1;
  if (brightness !== 1) made.brightness = brightness;
  const dynamic = source.match(/"DynamicParams"\s*\{([^}]*)\}/)?.[1] ?? '';
  for (const [, field, text] of dynamic.matchAll(/"(\w+)1?"\s+"([^"]*)"/g)) {
    const name = Object.keys(FIELDS).find((key) => FIELDS[key] === field.replace(/1$/, '')), terms = name && expression(text);
    if (terms?.some(Array.isArray)) (made.from ??= {})[name] = terms;
  }
  return made;
}

/**
 * Exports the models that particles are drawn as, and what they are made of, to public/game/fx/models/ and models.json.
 * Calls `addTexture` with the path of each texture they need and names it by what that returns.
 * Returns where the attachment points are that effects follow on them, per model.
 */
export async function exportParticleModels({ systems, temp, output, extract, read, addTexture }) {
  const wanted = new Map(), uses = new Map(), used = new Set(), followed = new Map();
  for (const system of systems) {
    const names = system.init?.find((o) => o.class === 'RandomNamedModelSequence')?.names ?? [''];
    for (const renderer of system.render ?? []) {
      const { class: kind, ModelList: models = [], bAnimated: moves, SequenceName: clip, hOverrideMaterial: material, modelInput } = renderer;
      if (kind !== 'RenderModels') continue;
      if (material) used.add(material);
      for (const { model } of models) {
        if (!model || model === 'models/null.vmdl') continue;
        if (!wanted.has(model)) wanted.set(model, new Set());
        if (!uses.has(model)) uses.set(model, []);
        // Some are drawn as whoever they belong to, and the file only names a model to preview them with.
        uses.get(model).push({ shows: (groups) => shownBy(system, renderer, groups), lent: clip && modelInput?.nType === 'PM_TYPE_CONTROL_POINT' });
        for (const { class: kind, AttachmentName: name } of system.op ?? []) {
          if (kind === 'SetControlPointsToModelParticles' && name) followed.set(`${model} ${name}`, { model, name, clip });
        }
        if (moves || clip) for (const name of clip ? [clip] : names) wanted.get(model).add(name);
      }
    }
  }
  const root = join(temp, 'fxmodels');
  const file = (model) => join(root, model.replace(/\.vmdl$/, '.glb'));
  const glb = (models, ...flags) => extract([...models].map((model) => `${model}_c`), root, '--gltf_export_format', 'glb', ...flags);
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  glb(wanted.keys());
  const texts = new Map(read([...wanted.keys()].map((model) => `${model}_c`)).split(/(?=\tm_name = "models\/)/).slice(1).map((text) => [text.match(/"([^"]+)"/)[1], text]));
  const kept = new Map(), shown = new Map(), heroes = new Set();
  for (const [model, clips] of wanted) {
    if (!existsSync(file(model))) continue;
    const document = await io.read(file(model));
    const choices = groupsOf(texts.get(model) ?? ''), masks = uses.get(model).map(({ shows }) => shows(choices));
    shown.set(model, masks.includes(undefined) ? undefined : masks.reduce((sum, mask) => sum | mask, 0));
    const meshes = meshesOf(document, choices, shown.get(model));
    // Destruction that is baked into vertices is not read.
    const baked = meshes.some(({ node }) => node.getMesh().listPrimitives().some((primitive) => primitive.listTargets().length && !primitive.getAttribute('JOINTS_0')));
    const size = trianglesOf(meshes), named = size < MOST_OF_A_HERO && !clips.has('') && uses.get(model).some(({ lent }) => !lent);
    if (baked || size >= MOST_TRIANGLES && !named) continue;
    kept.set(model, clips);
    if (named && size >= MOST_TRIANGLES) heroes.add(model);
  }
  const moving = [...kept.keys()].filter((model) => kept.get(model).size);
  // Models carry their materials' names only if these are exported too.
  glb([...kept.keys()].filter((model) => !kept.get(model).size), '--gltf_export_materials');
  glb(moving, '--gltf_export_materials', '--gltf_export_animations');

  rmSync(join(output, 'models'), { recursive: true, force: true });
  mkdirSync(join(output, 'models'), { recursive: true });
  for (const [model, clips] of kept) {
    const document = await io.read(file(model)), text = texts.get(model) ?? '';
    // Effects still name animations that heroes have no more.
    if (heroes.has(model) && !document.getRoot().listAnimations().some((animation) => clips.has(animation.getName()))) {
      kept.delete(model);
      continue;
    }
    for (const { node } of meshesOf(document, groupsOf(text), shown.get(model))) {
      for (const primitive of node.getMesh().listPrimitives()) if (primitive.getMaterial()?.getExtras().vmat) used.add(primitive.getMaterial().getExtras().vmat.Name);
    }
    writeFileSync(join(output, 'models', `${modelName(model)}.bin`), pack(document, text, clips, shown.get(model)));
  }

  const held = [...followed.values()].filter(({ model }) => kept.has(model)), points = {};
  const holders = [...new Set(held.map(({ model }) => model))];
  const attachments = new Map(read(holders.map((model) => `${model}_c`), 'MDAT').split(/^\[\d+\/\d+\] /m).slice(1).map((part) => [part.match(/^\S+(?=_c)/)[0], part]));
  for (const model of holders) {
    const document = await io.read(file(model));
    for (const { name, clip } of held.filter((point) => point.model === model)) {
      const at = pointAt(document, texts.get(model) ?? '', attachments.get(model) ?? '', name, clip);
      if (at) (points[modelName(model)] ??= {})[name] = at;
    }
  }

  const paths = [...used].map((path) => `${path}_c`);
  extract(paths, root, '--decompile');
  const materials = {};
  for (const compiled of read(paths).split(/(?=m_materialName = )/).slice(1)) {
    const name = compiled.match(/m_materialName = "([^"]+)"/)[1], source = join(root, name);
    materials[name] = materialOf(compiled, existsSync(source) ? readFileSync(source, 'utf8') : '', addTexture);
  }
  writeFileSync(join(output, 'models.json'), JSON.stringify({ models: [...kept.keys()].map(modelName), materials }) + '\r\n');
  return { models: kept.size, points };
}

export const modelName = (path) => path.replace(/^models\/|\.vmdl$/g, '').replaceAll('/', '-');
