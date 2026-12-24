// Exports the Deadlock map, hero models and ability names from a local install to public/game/ with
// Source2Viewer-CLI (https://github.com/ValveResourceFormat/ValveResourceFormat).
//
//   npm run export-assets -- --game "<Steam>/steamapps/common/Deadlock" --cli <path to Source2Viewer-CLI> [--map dl_midtown] [--only map|light|heroes|moves|objectives|troopers|abilities|icons|fonts|effects] [--hero <hero id>] [--allow-mods]
//
// As the game ships them, the map is several GiB and each hero hundreds of MiB, so meshes are
// simplified and textures scaled down.

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP, KHRDracoMeshCompression, KHRMaterialsEmissiveStrength } from '@gltf-transform/extensions';
import { dedup, draco, meshopt, prune, quantize, resample, simplify, weld } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

import { HERO_NAMES } from '../src/replay/heroNames.ts';
import { packLight } from './light.mjs';

const { values: options } = parseArgs({
  options: {
    game: { type: 'string', default: process.env.DEADLOCK_DIR },
    cli: { type: 'string', default: 'Source2Viewer-CLI' },
    map: { type: 'string', default: 'dl_midtown' },
    only: { type: 'string' },
    hero: { type: 'string' },
    'allow-mods': { type: 'boolean', default: false },
  },
});

// Heroes reach about ±9,600 x and ±10,400 y on dl_midtown; past that is backdrop.
const KEEP = { x: 11000, y: 12000, zMin: -3000, zMax: 9000 };
// In Source units (inches).
const SIMPLIFY_ERROR = 3;
// Effects, invisible helpers, and the skyline around the map, which hides the action.
const SKIP = /backdrop|cloud|smoke|fog_plane|_fx|particle|tools|nodraw|_mt_|skybox|water_harbor|ghosts_passive|editor_/;
const MAP_TEXTURE = 1024;

const COMPASS = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];
// Hero clips the viewer plays, by the name it plays them under.
// Each clip is the first of its source names the model has, as named or after a prefix such as
// vampirebat_; heroes name theirs differently.
const HERO_CLIPS = {
  idle: ['primary_stand_idle', 'weapon_stand_idle', 'out_of_combat_stand_idle', 'primary_idle'],
  sprint: ['primary_sprint_n', 'primary_sprint_center', 'primary_sprint_aim', 'weapon_sprint_n', 'overview_sprint', 'sprint_n'],
  ...Object.fromEntries(COMPASS.map((d) => [`run_${d}`, [`primary_run_${d}`, `weapon_run_${d}`, `out_of_combat_run_${d}`]])),
  zipline: ['zipline_loop', 'zipline_attached_loop'],
  air: ['jump_in_air_loop', 'in_air_loop_down', 'in_air_loop_apex', 'jump_loop', 'jump_in_air'],
  slide: ['slide_forward', 'slide_loop'],
  cast: ['generic_cast_end', 'cast_end', 'generic_cast_start', 'cast_start'],
  shoot: ['primary_stand_fire_r', 'primary_fire_r', 'primary_stand_fire', 'primary_idle_fire_one_shot', 'primary_hip_fire', 'shoot_idle_r', 'shoot_idle', 'idle_shoot', 'weapon_shoot', 'primary_shoot', 'primary_fire', 'primary_stand_fire_l', 'shoot'],
  death: ['death_static_1', 'death_running_1', 'death_undefined', 'death_static_2', 'death_running_2', 'death_1', 'death'],
};
// Movement clips of the current animation graphs, which also carry coats and hair. They replace the HERO_CLIPS
// of the same name, and are kept apart from the models so they can change without exporting the meshes again.
const HERO_MOVES = {
  idle: ['weapon_stand_idle', 'primary_stand_idle', 'primary_idle'],
  ...Object.fromEntries(COMPASS.map((d) => [`run_${d}`, [`weapon_run_${d}`, `primary_run_${d}`]])),
  ...Object.fromEntries(COMPASS.map((d) => [`sprint_${d}`, [`out_of_combat_run_${d}`, `out_of_combat_sprint_${d}`]])),
  zipline: ['zipline_attached_loop', 'zipline_loop'],
  air: ['in_air_loop_down', 'in_air_down', 'in_air_down_loop', 'jump_downwards_loop', 'in_air_loop_apex', 'in_air_apex', 'in_air_loop', 'jump_in_air_loop'],
  slide: ['slide_loop', 'slide_forward'],
  dash: ['dash_ground', 'ground_dash', 'leap_forward'],
  dash_air_forward: ['dash_air_forward', 'air_dash_forward', 'primary_airdash'],
  dash_air_back: ['dash_air_back', 'dash_air_backward', 'air_dash_back', 'primary_airdash_bkward'],
  dash_air_left: ['dash_air_left', 'air_dash_left', 'primary_airdash_left'],
  dash_air_right: ['dash_air_right', 'air_dash_right', 'primary_airdash_right'],
  jump: ['jump_ground', 'jump_start'],
  jump_air: ['jump_air'],
  jump_zipline: ['jump_zipline'],
  land: ['landing_impact_idle', 'land_impact_idle', 'landing_impact', 'jump_landing', 'jump_impact'],
  slide_start: ['slide_start', 'slide_intro'],
  slide_end: ['slide_getup'],
  ...Object.fromEntries([32, 64, 96, 128].map((height) => [`mantle_${height}`, [`mantle_${height}`]])),
  crouch: ['weapon_crouch_idle', 'primary_crouch_idle', 'crouch_idle'],
  ...Object.fromEntries(COMPASS.map((d) => [`crouch_${d}`, [`weapon_crouch_run_${d}`, `weapon_crouch_walk_${d}`, `primary_crouch_run_${d}`, `primary_crouch_walk_${d}`]])),
};
// Bones of the clips that play over the legs' run or idle.
const UPPER_BODY = /^(spine_[1-9]|neck_|head$|clavicle_|arm_|hand_|weapon)/;
const HERO_UPPER = { shoot: UPPER_BODY, cast: UPPER_BODY };
const HERO_TRIANGLES = 0.7;
const HERO_TEXTURE = 2048;

function heroOptions(body) {
  const clips = { ...HERO_CLIPS };
  for (const [, ability] of body.matchAll(/ESlot_Signature_\d = "(\w+)"/g)) {
    const name = ability.replace(/^(citadel_)?ability_/, '');
    const short = name.replace(/^[^_]+_/, '');
    clips[ability] = [ability, `ability_${name}`, name, `${name}_cast`, `${name}_start`, `${short}_cast`];
  }
  return { clips, bones: /^(?!root_motion$).+/, upper: HERO_UPPER, triangles: HERO_TRIANGLES };
}

// Objective models by the file the viewer loads, with the clip it plays as idle (null for none).
const OBJECTIVE_MODELS = {
  guardian: ['models/npc/boss_tier_01_brazier_guardian/boss_tier_01_brazier_guardian.vmdl', 'boss_tier1_stand_idle'],
  walker: ['models/npc/boss_tier_02_sun_walker_v2/boss_tier_02_sun_walker.vmdl', 'unshielded_idle'],
  base_guardian_amber: ['models/props_endgame/t3_watcher/t3_watcher_amber.vmdl', 'idle'],
  base_guardian_sapphire: ['models/props_endgame/t3_watcher/t3_watcher_sapphire.vmdl', 'idle'],
  shrine_amber: ['models/npc/shrine_amber/shrine_amber.vmdl', null],
  shrine_sapphire: ['models/npc/shrine_sapphire/shrine_sapphire.vmdl', 'idle'],
  patron_amber: ['models/npc/patron_amber/patron_amber.vmdl', 'idle'],
  patron_sapphire: ['models/npc/patron_sapphire/patron_sapphire.vmdl', 'patron_sapphire_phase1_idle'],
  midboss: ['models/npc/midboss/midboss.vmdl', 'idle'],
};
const OBJECTIVE_TRIANGLES = 0.3;

const TROOPER_CLIPS = { idle: 'primary_idle_no_target', run: 'no_target_run_n', shoot: 'primary_shoot' };
const TROOPER_TRIANGLES = 0.25;

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!options.game) fail('Pass --game <Deadlock install directory> or set DEADLOCK_DIR.');
const citadel = join(options.game, 'game', 'citadel');
if (!existsSync(citadel)) fail(`Not a Deadlock install: ${citadel} does not exist.`);
// Source2Viewer-CLI reads the search paths in gameinfo.gi, which mod managers point at citadel/addons,
// so enabled mods replace the game's own models and textures in the export.
const addons = join(citadel, 'addons');
const mods = existsSync(addons) ? readdirSync(addons).filter((name) => /^pak\d+_dir\.vpk$/.test(name)) : [];
if (mods.length && !options['allow-mods']) {
  fail(`Mods are enabled (${mods.join(', ')} in ${addons}) and would end up in the export. Disable them, or pass --allow-mods.`);
}
const PARTS = { map: exportMap, light: exportLight, heroes: exportHeroes, moves: exportMoves, objectives: exportObjectives, troopers: exportTroopers, abilities: exportAbilityNames, icons: exportIcons, fonts: exportFonts, effects: exportEffects };
if (options.only && !(options.only in PARTS)) fail(`--only takes one of: ${Object.keys(PARTS).join(', ')}.`);

const mapPackage = join(citadel, 'maps', `${options.map}.vpk`);
if ((!options.only || options.only === 'map' || options.only === 'light') && !existsSync(mapPackage)) {
  const available = readdirSync(join(citadel, 'maps')).filter((name) => name.endsWith('.vpk'));
  fail(`Map "${options.map}" not found. Available: ${available.join(', ') || 'none'}`);
}
const assetPackage = join(citadel, 'pak01_dir.vpk');
const output = resolve(import.meta.dirname, '..', 'public', 'game');

function runCli(args, { quiet = false } = {}) {
  if (!quiet) console.log(`${options.cli} ${args.join(' ')}`);
  const { status, error, stdout } = spawnSync(options.cli, args, {
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
    maxBuffer: 1 << 30,
  });
  if (error) throw new Error(`Could not run ${options.cli} (${error.message}). Pass its location with --cli <path>.`);
  if (status !== 0) throw new Error(`${options.cli} failed with exit code ${status}.`);
  return stdout;
}

/** A color texture as WebP, at most `size` texels on a side. */
async function webp(input, size, keepAlpha, quality = 90, grade) {
  let image = sharp(input);
  // Opaque Source 2 materials leave alpha at 0, and resizing premultiplies by it, so it goes first.
  if (!keepAlpha) {
    const { data, info } = await image.removeAlpha().raw().toBuffer({ resolveWithObject: true });
    image = sharp(data, { raw: info });
  }
  image = image.resize(size, size, { fit: 'inside', withoutEnlargement: true });
  if (grade) image = await graded(image, grade);
  return new Uint8Array(await image.webp({ quality, alphaQuality: quality }).toBuffer());
}

// Color textures are sRGB; vertex colors are linear.
const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => toLinear(i / 255));

/** The color correction of the game's materials: contrast around the texture's average, then saturation; and the opacity of overlays. */
async function graded(image, { contrast, saturation, opacity: [low, high, from, to] }) {
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const average = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) for (let k = 0; k < 3; k++) average[k] += LINEAR[data[i + k]] / (data.length / 4);
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [0, 1, 2].map((k) => (LINEAR[data[i + k]] - average[k]) * contrast + average[k]);
    // Its luminance weights are squared.
    const gray = 0.0804 * r + 0.9103 * g + 0.0093 * b;
    [r, g, b].forEach((c, k) => { data[i + k] = 255 * toSrgb(Math.min(1, Math.max(0, gray + (c - gray) * saturation))) + 0.5; });
    data[i + 3] = 255 * (from + (to - from) * Math.min(1, Math.max(0, (data[i + 3] / 255 - low) / (high - low)))) + 0.5;
  }
  return sharp(data, { raw: info });
}

/** How the map draws a material: its color texture, if any, and a linear tint that multiplies it. */
async function materialInfo(vmatFile, root) {
  const text = readFileSync(vmatFile, 'utf8');
  const vector = (name) => text.match(new RegExp(`"${name}"\\s+"\\[?([^\\]"]+)\\]?"`))?.[1].split(/\s+/).map(Number);
  // Blend materials number their layers. The first that is set, to a texture or a color, stands for the material, with its own tint.
  const [, layer = '', texture] = text.match(/"TextureColor(\d*)"\s+"(?!\[0\.0 0\.0 0\.0 )([^"]+)"/) ?? [];
  let tint = (vector(`g_vColorTint${layer || 1}`) ?? vector('g_vColorTint') ?? [1, 1, 1]).slice(0, 3).map(toLinear);
  // A world overlay is blended over the layers in overlay mode, which its average color stands in for.
  const overlay = text.match(/"TextureColorWorldOverlay"\s+"([^"]+\.png)"/)?.[1];
  if (overlay && existsSync(join(root, overlay))) {
    const { channels } = await sharp(join(root, overlay)).stats();
    tint = tint.map((c, k) => c * toLinear(Math.min(1, (2 * channels[k].mean) / 255)));
  }
  if (vector(`g_nTextureColorTintMode${layer || 1}`)?.[0] === 2) tint = tint.map((c) => c * 2);
  const [contrast, saturation, brightness] = vector(`g_vAlbedoContrastSaturationBrightness${layer || 1}`) ?? [1, 1, 1];
  tint = tint.map((c) => c * brightness);
  const opacity = [...(vector('g_vColorTranslucencyInputRange') ?? [0, 1]).slice(0, 2), ...(vector('g_vColorTranslucencyOutputRange') ?? [0, 1]).slice(0, 2)];
  const grade = [contrast, saturation, opacity].join() === '1,1,0,1,0,1' ? undefined : { contrast, saturation, opacity };
  if (texture?.endsWith('.png') && existsSync(join(root, texture))) {
    const normal = text.match(/"TextureNormal\d*"\s+"([^"]+\.png)"/)?.[1];
    const normalMap = normal && existsSync(join(root, normal)) ? join(root, normal) : null;
    return { texture: join(root, texture), normalMap, tint, layer, grade };
  }
  return { tint, layer, grade };
}

/** What only the exported map knows of a material: the textures the vmat names differently, and how it glows and blends. */
async function exportedInfo(gltf, { name, extras, alphaMode, pbrMetallicRoughness, emissiveTexture, emissiveFactor }, root, layer) {
  const shader = extras?.vmat?.ShaderName ?? '';
  const { IntParams: flags = {}, FloatParams: amounts = {} } = extras?.vmat ?? {};
  // Flat colors come as textures of a single texel.
  const read = async (slot) => {
    if (!slot) return {};
    const file = join(root, decodeURIComponent(gltf.images[gltf.textures[slot.index].source].uri));
    const { data, info } = await sharp(file).resize(1, 1, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width, height } = await sharp(file).metadata();
    return width * height > 1 ? { file } : { texel: [0, 1, 2].map((k) => toLinear(data[k % info.channels] / 255)) };
  };
  const color = await read(pbrMetallicRoughness?.baseColorTexture);
  const glow = await read(emissiveTexture);
  const brightness = (amounts.g_flSelfIllumScale1 ?? amounts.g_flSelfIllumScale ?? 1) * 2 ** (amounts.g_flSelfIllumBrightness1 ?? 0);
  const glows = emissiveTexture && brightness > 0 && !glow.texel?.every((c) => c < 0.01);
  return {
    texture: color.file,
    texel: color.texel ?? [1, 1, 1],
    alpha: /overlay/.test(shader) || flags.F_ADDITIVE_BLEND ? 'BLEND' : alphaMode ? 'MASK' : 'OPAQUE',
    additive: !!flags.F_ADDITIVE_BLEND,
    // How strongly the vertex colors tint it.
    paint: /^environment/.test(shader) ? amounts[`g_fVertexColorStrength${layer || 1}`] ?? 1 : flags.F_PAINT_VERTEX_COLORS || flags.F_VERTEX_COLOR ? 1 : 0,
    glow: glows && {
      texture: glow.file,
      color: (emissiveFactor ?? [1, 1, 1]).map((c, k) => c * (glow.texel?.[k] ?? 1)),
      brightness,
      // Neon and the like glow in the color of the piece.
      tinted: (amounts.g_flSelfIllumAlbedoFactor1 ?? amounts.g_flSelfIllumAlbedoFactor ?? 0) > 0.5,
    },
    name,
  };
}

/** World-geometry meshes are named after their material, e.g. n0_lr0_agg_merge_wood_rough_01_layer_4_fragment1. */
const materialKey = (meshName) => meshName.match(/^n\d+_lr\d+_agg_(?:merge|prop)_(.+?)_\d+_fragment\d+$/)?.[1];

/** The light the game bakes into the map's air. */
async function exportLight(temp) {
  const path = `maps/${options.map}/lightmaps/fog_irradiance_volume.vtex_c`;
  runCli(['--input', mapPackage, '--vpk_filepath', path, '--output', temp], { quiet: true });
  const image = await packLight(readFileSync(join(temp, path)));
  writeFileSync(join(output, 'light.webp'), image);
  console.log(`Wrote light.webp (${(image.length / 2 ** 20).toFixed(1)} MiB)`);
}

async function exportMap(temp) {
  // Materials are exported only for their names: world geometry is also named after its material, but placed models are not.
  runCli(['--input', mapPackage, '--vpk_filepath', `maps/${options.map}.vmap_c`, '--gltf_export_format', 'gltf', '--gltf_export_materials', '--output', temp]);
  const gltf = JSON.parse(readFileSync(join(temp, 'maps', `${options.map}.gltf`), 'utf8'));
  const keyOf = (meshName, primitive) => gltf.materials?.[primitive.material]?.name ?? materialKey(meshName);

  // Decompile the materials the map uses, which also writes their textures as PNG.
  const keys = new Set(gltf.meshes.flatMap((mesh) => mesh.primitives.map((primitive) => keyOf(mesh.name, primitive))).filter(Boolean));
  const materialRoot = join(temp, 'materials');
  const vmatFiles = new Map();
  const wanted = [];
  for (const line of runCli(['--input', assetPackage, '--vpk_extensions', 'vmat_c', '--vpk_list'], { quiet: true }).split('\n')) {
    const path = line.split(' ')[0];
    const name = basename(path, '.vmat_c');
    if ((keys.has(name) || keys.has(`${name}_layer`)) && !vmatFiles.has(name)) {
      vmatFiles.set(name, join(materialRoot, path.replace(/_c$/, '')));
      wanted.push(path);
    }
  }
  // Batches keep the command line under the Windows limit.
  for (let i = 0; i < wanted.length; i += 100) {
    const batch = wanted.slice(i, i + 100).join(',');
    runCli(['--input', assetPackage, '--vpk_filepath', batch, '--decompile', '--threads', '8', '--output', materialRoot], { quiet: true });
  }
  console.log(`Decompiled ${vmatFiles.size} materials for ${keys.size} material names`);

  const infos = new Map();
  for (const key of keys) {
    const file = vmatFiles.get(key) ?? vmatFiles.get(key.replace(/_layer$/, ''));
    const own = file && existsSync(file) ? await materialInfo(file, materialRoot) : { tint: [1, 1, 1] };
    const exported = await exportedInfo(gltf, gltf.materials.find(({ name }) => name === key) ?? {}, join(temp, 'maps'), own.layer);
    // The materials keep the transparency of overlays in a texture of its own.
    const texture = exported.alpha === 'BLEND' ? exported.texture : own.texture ?? exported.texture;
    infos.set(key, { ...exported, ...own, texture, tint: texture ? own.tint : own.tint.map((c, k) => c * exported.texel[k]) });
  }

  const buffers = gltf.buffers.map((buffer) => openSync(join(temp, 'maps', buffer.uri), 'r'));
  const TYPES = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
  const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
  function readAccessor(index) {
    const accessor = gltf.accessors[index];
    const view = gltf.bufferViews[accessor.bufferView];
    const Type = TYPES[accessor.componentType];
    const size = SIZES[accessor.type];
    const stride = (view.byteStride ?? size * Type.BYTES_PER_ELEMENT) / Type.BYTES_PER_ELEMENT;
    const bytes = Buffer.alloc((stride * (accessor.count - 1) + size) * Type.BYTES_PER_ELEMENT);
    readSync(buffers[view.buffer], bytes, 0, bytes.length, (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0));
    const source = new Type(bytes.buffer, bytes.byteOffset, bytes.length / Type.BYTES_PER_ELEMENT);
    const array = new Type(accessor.count * size);
    for (let i = 0; i < accessor.count; i++) for (let k = 0; k < size; k++) array[i * size + k] = source[i * stride + k];
    return { array, size };
  }

  await MeshoptSimplifier.ready;
  // One group, and in the end one primitive, per material.
  const groups = new Map();

  function addPrimitive(meshName, primitive, matrix) {
    const key = keyOf(meshName, primitive);
    if (SKIP.test(meshName) || SKIP.test(key ?? '')) return;
    const material = infos.get(key);
    if (!material) return;
    const group = groups.get(key) ?? { material, positions: [], normals: [], uvs: [], colors: [], indices: [], vertexCount: 0 };
    groups.set(key, group);
    const { array: source } = readAccessor(primitive.attributes.POSITION);
    const textured = (material.texture || material.glow?.texture) && primitive.attributes.TEXCOORD_0 !== undefined;
    const uvSource = textured ? readAccessor(primitive.attributes.TEXCOORD_0).array : null;
    const normalSource = primitive.attributes.NORMAL !== undefined ? readAccessor(primitive.attributes.NORMAL).array : null;
    const indices = primitive.indices !== undefined
      ? readAccessor(primitive.indices).array
      : Uint32Array.from({ length: source.length / 3 }, (_, i) => i);
    // The tint of this placed piece, on top of what is painted on its vertices.
    const piece = gltf.materials[primitive.material]?.pbrMetallicRoughness?.baseColorFactor ?? [1, 1, 1];
    const vertexColors = material.paint && primitive.attributes.COLOR_0 !== undefined ? readAccessor(primitive.attributes.COLOR_0) : null;

    // The simplifier keeps UV seams intact on its own, as long as seam vertices share a position.
    const remap = new Map(), welded = new Map();
    const positions = [], normals = [], uvs = [], colors = [];
    const local = new Uint32Array(indices.length);
    for (let i = 0; i < indices.length; i++) {
      const v = indices[i];
      let r = remap.get(v);
      if (r === undefined) {
        const [x, y, z] = [source[v * 3], source[v * 3 + 1], source[v * 3 + 2]];
        const world = [0, 1, 2].map((k) => matrix[k] * x + matrix[4 + k] * y + matrix[8 + k] * z + matrix[12 + k]);
        // The exporter writes meters, Y up; replays use inches, Z up.
        const p = [world[2] / 0.0254, world[0] / 0.0254, world[1] / 0.0254];
        const uv = uvSource ? [uvSource[v * 2], uvSource[v * 2 + 1]] : [0, 0];
        let n = [0, 0, 1];
        if (normalSource) {
          const [nx, ny, nz] = [normalSource[v * 3], normalSource[v * 3 + 1], normalSource[v * 3 + 2]];
          const turned = [0, 1, 2].map((k) => matrix[k] * nx + matrix[4 + k] * ny + matrix[8 + k] * nz);
          const length = Math.hypot(...turned) || 1;
          n = [turned[2] / length, turned[0] / length, turned[1] / length];
        }
        // Normals are part of the key, so hard edges stay hard.
        const weldKey = [...p.map((c) => Math.round(c * 4)), ...uv.map((c) => Math.round(c * 1024)), ...n.map((c) => Math.round(c * 16))].join();
        r = welded.get(weldKey);
        if (r === undefined) {
          r = welded.size;
          welded.set(weldKey, r);
          positions.push(...p);
          normals.push(...n);
          uvs.push(...uv);
          const rgb = vertexColors?.array.subarray(v * vertexColors.size, v * vertexColors.size + 3);
          // Black marks a piece without paint.
          const painted = rgb?.some((value) => value > 0);
          for (let k = 0; k < 3; k++) {
            const value = !painted ? 1 : rgb instanceof Uint8Array ? toLinear(rgb[k] / 255) : rgb[k];
            colors.push(material.tint[k] * piece[k] * (1 + (value - 1) * material.paint));
          }
        }
        remap.set(v, r);
      }
      local[i] = r;
    }

    const inside = (v) => {
      const [x, y, z] = [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
      return Math.abs(x) <= KEEP.x && Math.abs(y) <= KEEP.y && z > KEEP.zMin && z < KEEP.zMax;
    };
    const kept = [];
    for (let i = 0; i < local.length; i += 3) {
      if (inside(local[i]) && inside(local[i + 1]) && inside(local[i + 2])) kept.push(local[i], local[i + 1], local[i + 2]);
    }
    if (!kept.length) return;

    // Decals lie on their wall, and leaf cards do not simplify.
    const [simplified] = material.alpha !== 'OPAQUE' ? [kept] : MeshoptSimplifier.simplify(
      Uint32Array.from(kept), Float32Array.from(positions), 3, 0, SIMPLIFY_ERROR, ['ErrorAbsolute', 'Prune'],
    );
    const used = new Map();
    group.indices.push(Uint32Array.from(simplified, (v) => {
      let r = used.get(v);
      if (r === undefined) {
        used.set(v, (r = used.size));
        group.positions.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
        group.normals.push(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]);
        group.uvs.push(uvs[v * 2], uvs[v * 2 + 1]);
        group.colors.push(colors[v * 3], colors[v * 3 + 1], colors[v * 3 + 2]);
      }
      return r + group.vertexCount;
    }));
    group.vertexCount += used.size;
  }

  const multiply = (a, b) => Array.from({ length: 16 }, (_, i) => {
    const [c, r] = [Math.floor(i / 4), i % 4];
    return a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  });
  function nodeMatrix({ matrix, rotation: [x, y, z, w] = [0, 0, 0, 1], scale: [sx, sy, sz] = [1, 1, 1], translation = [0, 0, 0] }) {
    return matrix ?? [
      (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
      2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
      2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
      ...translation, 1,
    ];
  }
  function visit(index, parent) {
    const node = gltf.nodes[index];
    const matrix = multiply(parent, nodeMatrix(node));
    if (node.mesh !== undefined) {
      const mesh = gltf.meshes[node.mesh];
      for (const primitive of mesh.primitives) addPrimitive(mesh.name, primitive, matrix);
    }
    for (const child of node.children ?? []) visit(child, matrix);
  }
  for (const root of gltf.scenes[0].nodes) visit(root, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  const document = new Document();
  const buffer = document.createBuffer();
  const accessor = (type, array) => document.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const mesh = document.createMesh('map');
  const strengths = document.createExtension(KHRMaterialsEmissiveStrength);
  const textures = new Map();
  let triangles = 0;
  for (const [key, group] of groups) {
    if (!group.vertexCount) continue;
    const { texture, normalMap, alpha, additive, glow, grade } = group.material;
    const material = document.createMaterial(key).setMetallicFactor(0).setRoughnessFactor(1).setAlphaMode(alpha).setDoubleSided(alpha === 'MASK');
    const indexArray = new Uint32Array(group.indices.reduce((sum, part) => sum + part.length, 0));
    group.indices.reduce((offset, part) => (indexArray.set(part, offset), offset + part.length), 0);
    triangles += indexArray.length / 3;
    const primitive = document.createPrimitive()
      .setMaterial(material)
      .setAttribute('POSITION', accessor('VEC3', new Float32Array(group.positions)))
      .setAttribute('NORMAL', accessor('VEC3', new Float32Array(group.normals)))
      .setAttribute('COLOR_0', accessor('VEC3', new Float32Array(group.colors)))
      .setIndices(accessor('SCALAR', indexArray));
    const add = async (file, size, keepAlpha, grade) => {
      const id = file + JSON.stringify(grade);
      if (!textures.has(id)) textures.set(id, document.createTexture().setMimeType('image/webp').setImage(await webp(file, size, keepAlpha, 80, grade)));
      return textures.get(id);
    };
    if (texture) {
      material.setBaseColorTexture(await add(texture, MAP_TEXTURE, alpha !== 'OPAQUE', grade));
      if (normalMap && alpha !== 'BLEND') material.setNormalTexture(await add(normalMap, 512, false));
    }
    if (glow) {
      material.setEmissiveFactor(glow.color).setExtension('KHR_materials_emissive_strength', strengths.createEmissiveStrength().setEmissiveStrength(glow.brightness));
      if (glow.texture) material.setEmissiveTexture(await add(glow.texture, 1024, false));
    }
    if (additive || glow?.tinted) material.setExtras({ additive, tintedGlow: !!glow?.tinted });
    if (texture || glow?.texture) primitive.setAttribute('TEXCOORD_0', accessor('VEC2', new Float32Array(group.uvs)));
    mesh.addPrimitive(primitive);
  }
  document.createScene().addChild(document.createNode('map').setMesh(mesh));
  document.createExtension(KHRDracoMeshCompression).setRequired(true);
  document.createExtension(EXTTextureWebP).setRequired(true);
  // Tiling UVs span many repeats, so they need more bits than the default.
  await document.transform(weld(), draco({ quantizePosition: 16, quantizeNormal: 8, quantizeColor: 8, quantizeTexcoord: 14 }));

  const io = new NodeIO()
    .registerExtensions([KHRDracoMeshCompression, EXTTextureWebP, KHRMaterialsEmissiveStrength])
    .registerDependencies({ 'draco3d.encoder': await draco3d.createEncoderModule() });
  mkdirSync(output, { recursive: true });
  const file = join(output, 'map.glb');
  await io.write(file, document);
  console.log(`Wrote ${file} (${triangles} triangles, ${textures.size} textures, ${(statSync(file).size / 2 ** 20).toFixed(1)} MiB)`);
}

function* heroModels(temp) {
  runCli(['--input', assetPackage, '--vpk_filepath', 'scripts/heroes.vdata_c', '--decompile', '--output', temp], { quiet: true });
  const vdata = readFileSync(join(temp, 'scripts', 'heroes.vdata'), 'utf8');
  for (const body of vdata.split(/^\t(?=\w+ =\s*$)/m)) {
    const id = Number(body.match(/m_HeroID = (\d+)/)?.[1]);
    const model = body.match(/m_strModelName = resource_name:"([^"]+)"/)?.[1];
    if (!id || !model) continue;
    const name = HERO_NAMES[id] ?? `hero ${id}`;
    // Unfinished heroes use this stand-in; the viewer shows a capsule for them instead.
    if (model.includes('/gen_man/') || (options.hero && options.hero !== String(id))) continue;
    yield { id, model, name, body };
  }
}

/** Exports public/game/heroes/<hero id>.glb: a textured, simplified model with the HERO_CLIPS. */
async function exportHeroes(temp) {
  const heroOutput = join(output, 'heroes');
  mkdirSync(heroOutput, { recursive: true });
  for (const { id, model, name, body } of heroModels(temp)) {
    await exportModel(temp, model, join(heroOutput, `${id}.glb`), name, heroOptions(body));
  }
}

/** Exports public/game/moves/<hero id>.bin: the HERO_MOVES on a bare skeleton, as a gzipped GLB. */
async function exportMoves(temp) {
  const moveOutput = join(output, 'moves');
  mkdirSync(moveOutput, { recursive: true });
  await MeshoptEncoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const modelTemp = join(temp, 'model');
  for (const { id, model, name } of heroModels(temp)) {
    try {
      runCli(['--input', assetPackage, '--vpk_filepath', `${model}_c`, '--gltf_export_format', 'glb', '--gltf_export_animations', '--output', modelTemp], { quiet: true });
      const document = await io.read(join(modelTemp, model.replace(/\.vmdl$/, '.glb')));
      const missing = await slimMoves(document);
      const file = join(moveOutput, `${id}.bin`);
      writeFileSync(file, gzipSync(await io.writeBinary(document), { level: 9 }));
      console.log(`Wrote ${file} (${name}, ${(statSync(file).size / 1024).toFixed(0)} KiB${missing.length ? `, without ${missing.join(', ')}` : ''})`);
    } catch (error) {
      console.warn(`Skipped the moves of ${name}: ${error.message}`);
    } finally {
      rmSync(modelTemp, { recursive: true, force: true });
    }
  }
}

/** When the game starts to leave each clip, in seconds. Clips without a marker play to the end. */
function clipExits(paths) {
  const text = runCli(['--input', assetPackage, '--vpk_filepath', paths.map((path) => `${path}.vnmclip_c`).join(','), '--block', 'DATA'], { quiet: true });
  const exits = new Map();
  for (const body of text.split(/^(?=\[\d+\/\d+\] )/m)) {
    const path = body.match(/\] (\S+)\.vnmclip_c/)?.[1];
    if (!path) continue;
    const duration = Number(body.match(/m_flDuration = ([\d.]+)/)?.[1]);
    const start = body.slice(body.lastIndexOf('m_events =')).split('_class = ').slice(1)
      .filter((event) => event.startsWith('"CNmTransitionEvent"') || event.includes('"TAG_GroundDash_CanExit"'))
      .map((event) => duration * Number(event.match(/m_flStartTime =\s*\{\s*m_flValue = ([\d.]+)/)?.[1]))
      // Markers at the start let another move interrupt the opening.
      .filter((time) => time > 0.3 * duration);
    if (start.length) exits.set(path, Math.min(...start));
  }
  return exits;
}

const multiply = ([ax, ay, az, aw], [bx, by, bz, bw]) => [
  aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
  aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz,
];

const conjugate = ([x, y, z, w]) => [-x, -y, -z, w];
const rotate = (turn, vector) => multiply(multiply(turn, [...vector, 0]), conjugate(turn)).slice(0, 3);

function sampleAt(times, values, time) {
  let i = times.findIndex((t) => t >= time);
  if (i < 0) i = times.length - 1;
  const t = i ? Math.min(1, (time - times[i - 1]) / (times[i] - times[i - 1])) : 0;
  return [0, 1, 2].map((k) => (i ? values[(i - 1) * 3 + k] * (1 - t) : 0) + values[i * 3 + k] * (i ? t : 1));
}

/** Leaves only the skeleton and the HERO_MOVES, in place. Returns the moves the model lacks. */
async function slimMoves(document) {
  const root = document.getRoot();
  // The animation graph plays the clips named by path. Bare names are left over from an older system.
  const sources = new Map(root.listAnimations().filter((a) => a.getName().includes('/')).map((a) => [a.getName().split('/').pop(), a]));
  const chosen = new Map();
  for (const [move, names] of Object.entries(HERO_MOVES)) {
    const source = names.find((name) => sources.has(name)) ?? [...sources.keys()].find((key) => names.some((name) => key.endsWith(`_${name}`)));
    if (source) chosen.set(sources.get(source), move);
  }
  if (!chosen.size) throw new Error('No movement clips.');
  const exits = clipExits([...chosen.keys()].map((animation) => animation.getName()));
  for (const animation of root.listAnimations()) {
    const move = chosen.get(animation);
    const channels = animation.listChannels();
    const additive = move === 'land';
    const track = (bone, path) => channels.find((c) => c.getTargetNode()?.getName() === bone && c.getTargetPath() === path)?.getSampler();
    const replace = (sampler, values) => sampler.setOutput(document.createAccessor().setType(sampler.getOutput().getType()).setArray(values).setBuffer(root.listBuffers()[0]));
    const base = move && root.listNodes().find((node) => node.getName() === 'root_motion');
    if (base) {
      // The root also turns Source axes into glTF axes. Its children take that over, so clips with and without it can blend.
      const turn = track('root_motion', 'rotation')?.getOutput().getArray().slice(0, 4) ?? base.getRotation();
      const axes = multiply(conjugate(base.getRotation()), turn);
      const children = new Set(base.listChildren());
      for (const channel of channels) {
        const path = channel.getTargetPath();
        const node = channel.getTargetNode();
        if (!children.has(node) || path === 'scale') continue;
        const values = channel.getSampler().getOutput().getArray().slice();
        const size = path === 'rotation' ? 4 : 3;
        const rest = node.getRotation(), origin = node.getTranslation();
        // A landing is the difference between a pose in Source axes and a rest pose in glTF axes.
        const change = additive ? multiply(multiply(conjugate(rest), axes), rest) : axes;
        for (let i = 0; i < values.length; i += size) {
          const value = [...values.subarray(i, i + size)];
          if (size === 4) values.set(multiply(change, value), i);
          else values.set(additive ? rotate(axes, value.map((v, k) => v + origin[k])).map((v, k) => v - origin[k]) : rotate(axes, value), i);
        }
        replace(channel.getSampler(), values);
      }
      const pelvis = track('pelvis', 'translation');
      const travel = track('root_motion', 'translation');
      if (pelvis && travel && ![...children].some((node) => node.getName() === 'pelvis')) {
        // The replay already moves the pawn.
        const values = pelvis.getOutput().getArray().slice();
        pelvis.getInput().getArray().forEach((time, i) => {
          sampleAt(travel.getInput().getArray(), travel.getOutput().getArray(), time).forEach((v, k) => { values[i * 3 + k] -= v; });
        });
        replace(pelvis, values);
      }
    }
    // Physics props can keep a baked path that leaves the body behind.
    const strays = new Set(additive ? [] : channels.filter((channel) => {
      const node = channel.getTargetNode();
      if (channel.getTargetPath() !== 'translation' || !node || node === base) return false;
      const [x, y, z] = node.getTranslation(), values = channel.getSampler().getOutput().getArray();
      return values.some((_, i) => i % 3 === 0 && Math.hypot(values[i] - x, values[i + 1] - y, values[i + 2] - z) > 5);
    }).map((channel) => channel.getTargetNode()));
    for (const channel of channels) {
      const node = channel.getTargetNode(), path = channel.getTargetPath(), sampler = channel.getSampler();
      const rest = additive ? { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }[path]
        : { translation: node.getTranslation(), rotation: node.getRotation(), scale: node.getScale() }[path];
      const values = sampler.getOutput().getArray();
      const tolerance = path === 'translation' ? 1e-3 : 1e-4;
      // The viewer keeps the fingers in their idle grip, and places simulated cloth and carried props itself.
      let drop = !move || !rest || strays.has(node) || /^root_motion$|^\$cloth|^door_|^jar|IKTARGET|_OFFSET$/.test(node.getName()) || (move !== 'idle' && node.getName().startsWith('finger_'));
      if (!drop) {
        drop = true;
        for (let i = 0; drop && i < values.length; i += rest.length) {
          const sign = path === 'rotation' && rest.reduce((sum, r, k) => sum + r * values[i + k], 0) < 0 ? -1 : 1;
          drop = rest.every((r, k) => Math.abs(values[i + k] * sign - r) <= tolerance);
        }
      }
      if (!drop) continue;
      channel.dispose();
      sampler.dispose();
    }
    if (!move) {
      animation.dispose();
      continue;
    }
    const exit = exits.get(animation.getName());
    animation.setName(move).setExtras(exit ? { exit: Number(exit.toFixed(3)) } : {});
  }
  for (const item of [...root.listMeshes(), ...root.listSkins(), ...root.listMaterials(), ...root.listTextures()]) item.dispose();
  await document.transform(resample({ tolerance: 5e-4 }), dedup(), prune({ keepLeaves: true }), meshopt({ encoder: MeshoptEncoder, level: 'high' }));
  return Object.keys(HERO_MOVES).filter((move) => ![...chosen.values()].includes(move));
}

/** Exports public/game/objectives/<name>.glb for each of the OBJECTIVE_MODELS, idling. */
async function exportObjectives(temp) {
  const objectiveOutput = join(output, 'objectives');
  mkdirSync(objectiveOutput, { recursive: true });
  for (const [name, [model, idle]] of Object.entries(OBJECTIVE_MODELS)) {
    const clips = idle ? { idle } : {};
    await exportModel(temp, model, join(objectiveOutput, `${name}.glb`), name, { clips, bones: /./, triangles: OBJECTIVE_TRIANGLES });
  }
}

/** Exports public/game/troopers/<team>.glb: each team's lane trooper, with idle, run and shoot clips. */
async function exportTroopers(temp) {
  const trooperOutput = join(output, 'troopers');
  mkdirSync(trooperOutput, { recursive: true });
  for (const team of ['amber', 'sapphire']) {
    const model = `models/npc_units/troopers/${team}_trooper_01/${team}_trooper_01.vmdl`;
    await exportModel(temp, model, join(trooperOutput, `${team}.glb`), `${team} trooper`, { clips: TROOPER_CLIPS, bones: /./, upper: { shoot: UPPER_BODY }, triangles: TROOPER_TRIANGLES });
  }
}

async function exportModel(temp, model, file, name, options) {
  await MeshoptEncoder.ready;
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  const modelTemp = join(temp, 'model');
  try {
    runCli([
      '--input', assetPackage, '--vpk_filepath', `${model}_c`, '--gltf_export_format', 'glb',
      '--gltf_export_animations', '--gltf_export_materials', '--output', modelTemp,
    ], { quiet: true });
    const document = await io.read(join(modelTemp, model.replace(/\.vmdl$/, '.glb')));
    await slimModel(document, options);
    await io.write(file, document);
    console.log(`Wrote ${file} (${name}, ${(statSync(file).size / 1024).toFixed(0)} KiB)`);
  } catch (error) {
    console.warn(`Skipped ${name}: ${error.message}`);
  } finally {
    rmSync(modelTemp, { recursive: true, force: true });
  }
}

/**
 * Keeps `clips` (renamed to their keys) on the `bones` that move, simplified to the fraction `triangles`.
 * A clip named in `upper` keeps only the bones its pattern matches.
 */
async function slimModel(document, { clips, bones, upper = {}, triangles }) {
  const root = document.getRoot();
  // Some models keep clips under a path, as in models/.../clips/primary_shoot.
  const sourceNames = root.listAnimations().map((animation) => animation.getName().split('/').pop());
  const clipOf = new Map();
  const find = (source) => {
    const exact = sourceNames.indexOf(source);
    return exact >= 0 ? exact : sourceNames.findIndex((name) => name.endsWith(`_${source}`));
  };
  for (const [clip, sources] of Object.entries(clips)) {
    const index = [sources].flat().map(find).find((i) => i >= 0) ?? -1;
    if (index >= 0 && !clipOf.has(root.listAnimations()[index])) clipOf.set(root.listAnimations()[index], clip);
  }
  for (const animation of root.listAnimations()) {
    if (clipOf.has(animation)) {
      animation.setName(clipOf.get(animation));
      continue;
    }
    // Disposing an animation leaves its samplers, and with them their keyframes, alive.
    for (const sampler of animation.listSamplers()) sampler.dispose();
    for (const channel of animation.listChannels()) channel.dispose();
    animation.dispose();
  }
  // Ability props such as Abrams's book, and a trooper's broken-apart body and damaged heads.
  for (const node of root.listNodes()) {
    if (/\.book_model$|fractured_model$|head_health_(mid|low)$/.test(node.getMesh()?.getName() ?? '')) node.dispose();
  }
  // Parts the game never draws as-is: occlusion helpers and ability-only forms.
  for (const mesh of root.listMeshes()) {
    for (const primitive of mesh.listPrimitives()) if (/occluder|shadow_form/.test(primitive.getMaterial()?.getName() ?? '')) primitive.dispose();
  }

  for (const material of root.listMaterials()) {
    if (!material.getMetallicRoughnessTexture()) material.setMetallicFactor(0);
  }

  await MeshoptSimplifier.ready;
  await document.transform(
    prune(), dedup(), weld(),
    simplify({ simplifier: MeshoptSimplifier, ratio: triangles, error: 0.01 }),
    resample(),
  );

  // Remove rest tracks only after pruning so bind transforms are final.
  for (const animation of root.listAnimations()) {
    for (const channel of animation.listChannels()) {
      const node = channel.getTargetNode(), path = channel.getTargetPath();
      const rest = { translation: node.getTranslation(), rotation: node.getRotation(), scale: node.getScale() }[path];
      let drop = !bones.test(node.getName()) || !(upper[animation.getName()] ?? bones).test(node.getName());
      if (!drop && rest) {
        const values = channel.getSampler().getOutput().getArray();
        const tolerance = path === 'translation' ? 1e-3 : 1e-4;
        drop = true;
        for (let i = 0; drop && i < values.length; i += rest.length) {
          // q and -q are the same rotation.
          const sign = path === 'rotation' && Math.sign(values[i + 3]) !== Math.sign(rest[3]) ? -1 : 1;
          drop = rest.every((r, k) => Math.abs(values[i + k] * sign - r) <= tolerance);
        }
      }
      if (!drop) continue;
      const sampler = channel.getSampler();
      channel.dispose();
      if (!sampler.listParents().some((parent) => parent.propertyType === 'AnimationChannel')) sampler.dispose();
    }
  }
  await document.transform(prune(), quantize(), meshopt({ encoder: MeshoptEncoder, level: 'high' }));

  // Last, because prune() misreads WebP when it looks for single-color textures.
  document.createExtension(EXTTextureWebP).setRequired(true);
  for (const texture of root.listTextures()) {
    // The viewer draws heroes in the transparent pass, where an opaque material's alpha would show.
    const opaque = texture.listParents().every((parent) => parent.propertyType !== 'Material' || parent.getAlphaMode() === 'OPAQUE');
    texture.setImage(await webp(Buffer.from(texture.getImage()), HERO_TEXTURE, !opaque)).setMimeType('image/webp');
  }
}

/** Writes public/game/abilities.json: the English name of every ability and item, by internal name. */
async function exportAbilityNames(temp) {
  runCli(['--input', assetPackage, '--vpk_filepath', 'scripts/abilities.vdata_c', '--decompile', '--output', temp], { quiet: true });
  const keys = readFileSync(join(temp, 'scripts', 'abilities.vdata'), 'utf8').matchAll(/^\t(\w+) =\s*$/gm);
  const localization = join(citadel, 'resource', 'localization');
  const strings = new Map();
  for (const file of ['citadel_heroes/citadel_heroes_english.txt', 'citadel_gc_mod_names/citadel_gc_mod_names_english.txt']) {
    for (const [, key, value] of readFileSync(join(localization, file), 'utf8').matchAll(/^\s*"([^"]+)"\s+"([^"]*)"/gm)) {
      strings.set(key.toLowerCase(), value);
    }
  }
  const names = Object.fromEntries([...keys].flatMap(([, key]) => (strings.get(key) ? [[key, strings.get(key)]] : [])));
  const file = join(output, 'abilities.json');
  writeFileSync(file, `${JSON.stringify(names, null, 0)}\n`);
  console.log(`Wrote ${file} (${Object.keys(names).length} names)`);
}

/** Resolve Panorama resources by their internal replay keys. */
async function exportIcons(temp) {
  runCli(['--input', assetPackage, '--vpk_filepath', 'scripts/heroes.vdata_c,scripts/abilities.vdata_c,scripts/npc_units.vdata_c', '--decompile', '--output', temp], { quiet: true });
  const entries = (file) => new Map(
    readFileSync(join(temp, 'scripts', file), 'utf8').split(/^\t(?=\w+ =\s*$)/m).slice(1).map((body) => [body.match(/^\w+/)[0].toLowerCase(), body]),
  );
  const image = (body, field) => body.match(new RegExp(field + ' = panorama:"file://\\{images\\}/([\\w./-]+)"'))?.[1];
  const abilities = entries('abilities.vdata');
  const heroes = {};
  const resources = new Map();
  const index = {};
  const file = (path) => 'panorama/images/' + path.toLowerCase().replace(/\.svg$/, '.vsvg_c').replace(/\.(psd|png)$/, '_$1.vtex_c');
  const add = (key, path, target) => {
    if (!path) return;
    const source = file(path);
    if (!resources.has(source)) resources.set(source, target);
    const outputPath = resources.get(source);
    if (key) index[key] = outputPath;
    return outputPath;
  };

  const hud = {
    guardian: 'npcs/tier_1_boss.psd', walker: 'npcs/tier_2_boss.psd', base: 'npcs/tier_3_boss.psd',
    patron: 'npcs/patron.psd', turret: 'npcs/turret.psd', neutral: 'npcs/neutral_bot.psd',
    vault: 'minimap/neutral_vault.psd', midboss: 'minimap/super_neutral_marker.psd',
    bullet: 'hud/abilities/weapon_damage.psd', spirit: 'hud/core/icon_damage_mystic.svg',
    melee: 'hud/abilities/melee_damage.psd', trooper: 'npcs/trooper.psd',
    team1: 'hud/core/icon_team1.psd', team2: 'hud/core/icon_team2.psd',
    weapon: 'hud/core/core_weapon_icon.psd', mystic: 'hud/core/core_spirit_icon.psd',
    armor: 'hud/core/core_armor_icon.psd', soul: 'hud/icons/icon_soul.svg',
    ultimate: 'hud/icons/icon_ultimate_blk.svg', ultimate_off: 'hud/icons/icon_ultimate_off_blk.svg', points: 'hud/levelup_ap_icon.svg',
    arrow: 'hud/kill_feed_arrow.png', crosshair: 'hud/kill_feed_crosshair.png',
    feed_killer: 'hud/kill_feed/feed_killer_bg.svg', feed_victim: 'hud/kill_feed/feed_victim_bg.svg', death: 'hud/icons/skull.svg', unknown: 'hud/ping/ping_icon_question.svg',
    top_ultimate: 'hud/top_bar/icon_ultimate.svg', top_ultimate_off: 'hud/top_bar/icon_ultimate_off.svg',
    health_team1: 'hud/healthbar/healthbar_fill_texture_team1.png', health_team2: 'hud/healthbar/healthbar_fill_texture_team2.png',
    regen: 'hud/healthbar/icon_regen_arrows.svg', jar: 'hud/core/spirit_jar_frame.png', jar_fill: 'hud/core/spirit_jar_fill.png',
    lock: 'hud/shop_ability_upgrades_lock_icon.png', info: 'profile/info.svg', dust: 'masks/dust_01.psd',
    mouse1: 'glyphs/mouse1.svg', mouse2: 'glyphs/mouse2.svg',
    ability_1: 'hud/core/ability_frame_1.svg', ability_2: 'hud/core/ability_frame_2.svg', ability_3: 'hud/core/ability_frame_3.svg',
    play: 'hud/replay/play_icon.psd', pause: 'hud/replay/pause_icon.psd', plus: 'hud/replay/plus_icon.psd', minus: 'hud/replay/minus_icon.psd',
    back2: 'hud/replay/jump_back2_icon.psd', back3: 'hud/replay/jump_back3_icon.psd',
    skip2: 'hud/replay/jump_skip2_icon.psd', skip3: 'hud/replay/jump_skip3_icon.psd',
  };
  for (const [name, path] of Object.entries(hud)) add(null, path, 'hud/' + name);
  const map = {
    plan: 'base/minimap_midtown_mid.psd', plate: 'compass_frame.psd', shop: 'minimap_shop.psd', snack: 'health_pad.psd', bridge: 'gold_crate_marker.psd',
    boss: 'boss_health.psd', boss_fill: 'boss_health_fill.psd', boss_t2: 'boss_health_t2.psd', boss_t2_fill: 'boss_health_fill_t2.psd',
    patron: 'boss_health_final.psd', patron_fill: 'boss_health_final_fill.psd',
    patron_core: 'boss_health_final_stage2.psd', patron_core_fill: 'boss_health_final_stage2_fill.psd',
    camp_small: 'neutral_small.psd', camp_medium: 'neutral_medium.psd', camp_large: 'neutral_large.psd',
    vault: 'neutral_vault.psd', midboss: 'super_neutral_marker.psd', crate: 'item_crate_spawn.psd', health: 'powerup_health.svg', cone: 'player_cone.psd',
  };
  const symbols = Object.entries(map).map(([name, path]) => [file('minimap/' + path), 'map/' + name]);
  add('citadel_ability_zip_line', 'hud/zipline_icon.psd', 'hud/zipline');

  for (const body of entries('heroes.vdata').values()) {
    const id = body.match(/m_HeroID = (\d+)/)?.[1];
    if (!id || id === '0') continue;
    add('hero_' + id, image(body, 'm_strIconImageSmall'), 'heroes/' + id);
    add('map_' + id, image(body, 'm_strMinimapImage'), 'heroes/' + id + '_mm');
    add('top_' + id, image(body, 'm_strIconHeroCard'), 'heroes/' + id + '_top');
    const signature = [...body.matchAll(/ESlot_Signature_\d = "(\w+)"/g)].map(([, name]) => name.toLowerCase());
    const cooldowns = signature.map((name) => {
      const ability = abilities.get(name) ?? '';
      add(name, image(ability, 'm_strAbilityImage'), 'abilities/' + name);
      return Number(ability.match(/AbilityCooldown =\s*\{\s*m_strValue = "?([\d.]+)/)?.[1] ?? 0);
    });
    if (signature.length) heroes[id] = { abilities: signature, cooldowns };
  }

  const labels = JSON.parse(readFileSync(join(output, 'abilities.json'), 'utf8'));
  const tiers = {};
  for (const [name, body] of abilities) {
    const art = image(body, 'm_strAbilityImage');
    if (name.startsWith('upgrade_')) {
      const shop = image(body, 'm_strShopIconLarge');
      if (!shop && !labels[name]) continue;
      const group = shop?.match(/^items\/(\w+)\//)?.[1] ?? 'legacy';
      add(name, shop ?? art, 'items/' + group + '/' + name);
      const tier = body.match(/m_iItemTier = "EModTier_(\d)"/)?.[1];
      if (tier) tiers[name] = Number(tier);
    } else if (!/^(citadel_)?weapon_/.test(name) && !name.startsWith('item_projectile_test_')) {
      add(name, art, 'abilities/' + name);
    }
  }

  const unitIcons = {};
  for (const [name, body] of entries('npc_units.vdata')) {
    const art = image(body, 'm_strCustomUnitIcon');
    if (!art) continue;
    unitIcons[name] = add(null, art, 'npcs/' + basename(art, '.psd'));
  }

  const iconRoot = join(temp, 'icons');
  const wanted = [...new Set([...resources, ...symbols].map(([source]) => source))];
  for (let i = 0; i < wanted.length; i += 100) {
    runCli(['--input', assetPackage, '--vpk_filepath', wanted.slice(i, i + 100).join(','), '--decompile', '--output', iconRoot], { quiet: true });
  }
  const missing = new Set();
  for (const [source, target] of [...resources, ...symbols]) {
    const input = join(iconRoot, source.replace(/\.vtex_c$/, '.png').replace(/\.vsvg_c$/, '.svg'));
    if (!existsSync(input)) {
      if (target.endsWith('_mm') || target.endsWith('_top')) {
        missing.add(target);
        continue;
      }
      throw new Error('Missing HUD image ' + source);
    }
    const file = join(output, 'icons', target + '.webp');
    mkdirSync(join(file, '..'), { recursive: true });
    const svg = input.endsWith('.svg');
    const icon = sharp(input, svg ? { density: 384 } : {});
    const symbol = target.startsWith('map/');
    if (source.startsWith('panorama/images/minimap/') && !symbol) icon.trim();
    const size = svg ? 128 : symbol ? 1024 : 256;
    const data = await icon.resize(size, size, { fit: 'inside', withoutEnlargement: true })
      .webp(svg ? { lossless: true } : { quality: symbol ? 95 : 80 }).toBuffer();
    writeFileSync(file, data);
  }
  for (const [key, target] of Object.entries(index)) if (missing.has(target)) delete index[key];
  writeFileSync(join(output, 'heroes.json'), JSON.stringify(heroes) + '\r\n');
  writeFileSync(resolve(import.meta.dirname, '../src/viewer/iconAssets.json'), JSON.stringify(index) + '\r\n');
  const base = entries('heroes.vdata').get('hero_base');
  const numbers = (field) => [...new Set([...base.matchAll(new RegExp(field + ' = (\\d+)', 'g'))].map(([, value]) => Number(value)))];
  const rules = { tiers, levels: numbers('m_unRequiredGold'), investment: numbers('nGoldThreshold') };
  writeFileSync(resolve(import.meta.dirname, '../src/viewer/shopRules.json'), JSON.stringify(rules) + '\r\n');
  writeFileSync(resolve(import.meta.dirname, '../src/replay/unitIcons.json'), JSON.stringify(unitIcons) + '\r\n');
  console.log('Wrote', resources.size - missing.size, 'images for', Object.keys(index).length, 'keys. Missing optional variants:', [...missing]);
}

function exportFonts() {
  mkdirSync(join(output, 'fonts'), { recursive: true });
  for (const name of ['valvepulp-bold', 'valveoracle-medium', 'valveoracle-semibold']) {
    copyFileSync(join(citadel, 'panorama', 'fonts', name + '.ttf'), join(output, 'fonts', name + '.ttf'));
  }
}

/** Reads textures of the game by their path under materials/, without the extension. */
async function effectTextures(temp, paths) {
  runCli(['--input', assetPackage, '--vpk_filepath', paths.map((path) => `materials/${path}.vtex_c`).join(','), '--decompile', '--output', temp], { quiet: true });
  // A sprite sheet is written as one file per frame.
  return paths.map((path) => ['', '_seq0', '_seq0_10'].map((frame) => join(temp, 'materials', `${path}${frame}.png`)).find(existsSync));
}

async function exportEffects(temp) {
  mkdirSync(join(output, 'fx'), { recursive: true });
  const beams = await effectTextures(temp, ['particle/beams/beam_lightning01', 'particle/beam_plasma_06', 'particle/beam_energy_01']);
  const [red, green, blue] = await Promise.all(beams.map((file) => sharp(file).extractChannel(3).resize(256, 512, { fit: 'fill' }).toBuffer()));
  await sharp(red).toColourspace('b-w').joinChannel([green, blue]).toColourspace('srgb').webp({ quality: 90 }).toFile(join(output, 'fx', 'beam.webp'));

  const cells = await effectTextures(temp, PARTICLES);
  const size = 256;
  const layers = await Promise.all(cells.map(async (file, i) => {
    const image = sharp(file);
    // The flame is drawn on black; every other texture keeps its shape in alpha.
    const mask = (await image.stats()).isOpaque ? image.toColourspace('b-w') : image.extractChannel(3);
    const inside = await mask.resize(size - 8, size - 8, { fit: 'fill' }).toColourspace('srgb').png().toBuffer();
    return { input: inside, left: (i % 4) * size + 4, top: Math.floor(i / 4) * size + 4 };
  }));
  await sharp({ create: { width: 4 * size, height: 3 * size, channels: 3, background: '#000' } })
    .composite(layers).webp({ quality: 90 }).toFile(join(output, 'fx', 'particles.webp'));
  writeFileSync(resolve(import.meta.dirname, '../src/viewer/effectColors.json'), JSON.stringify(effectColors(temp)) + '\r\n');
}

/** Cells of particles.webp, in the order of SPRITE in src/viewer/sprites.ts. */
const PARTICLES = [
  'particle_glow_05', 'glows/glow04', 'particle_flares/particle_flare_004b_mod', 'particle_ring_wavy6',
  'particle_ring_blur', 'glows/glow_anamorphic01', 'muzzle/muzzle_flash', 'sparks/spark_cone',
  'sparks/sparks', 'smoke/clouds/cartoon_cloud', 'lanaya/plasma_flame', 'beam_generic_7',
].map((name) => 'particle/' + name);

const SYSTEM_COLORS = {
  soul: 'particles/generic/generic_gold_ambient',
  soul_enemy: 'particles/generic/generic_gold_ambient_enemy',
  soul_gain: 'particles/generic/gain_gold',
  dash: 'particles/generic/air_dash',
};

/** The most vivid color in the particle systems of each ability, and of the tracer and muzzle flash of each weapon. */
function effectColors(temp) {
  runCli(['--input', assetPackage, '--vpk_filepath', 'scripts/abilities.vdata_c', '--decompile', '--output', temp], { quiet: true });
  const systems = (body, field = '') => [...body.matchAll(new RegExp(field + ' = resource_name:"(particles/[^"]+)\\.vpcf"', 'g'))].map(([, path]) => path);
  const bodies = readFileSync(join(temp, 'scripts', 'abilities.vdata'), 'utf8').split(/^\t(?=\w+ =\s*$)/m).slice(1)
    .map((body) => [body.match(/^\w+/)[0].toLowerCase(), body]);
  const own = (path) => !/\/(generic|impact_fx|blood_impact|status_fx|dev)\/|preview|warning|skillshot|_smoke|_dust|debris|refract|darken|aoe/.test(path);
  const files = new Map();
  for (let wanted = [...new Set(bodies.flatMap(([, body]) => systems(body)).filter(own).concat(Object.values(SYSTEM_COLORS)))], depth = 0; wanted.length && depth < 4; depth++) {
    for (let i = 0; i < wanted.length; i += 100) {
      runCli(['--input', assetPackage, '--vpk_filepath', wanted.slice(i, i + 100).map((path) => path + '.vpcf_c').join(','), '--decompile', '--output', temp], { quiet: true });
    }
    const next = new Set();
    for (const path of wanted) {
      const file = join(temp, path + '.vpcf');
      const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
      const children = [...text.matchAll(/m_ChildRef = resource:"(particles\/[^"]+)\.vpcf"/g)].map(([, child]) => child).filter((child) => own(child) || path.startsWith('particles/generic/'));
      const colors = [...text.matchAll(/m_(?:ConstantColor|ColorMin|ColorMax|LiteralColor)\s*=\s*\[\s*(\d+),\s*(\d+),\s*(\d+)/g)].map((match) => match.slice(1).map(Number));
      files.set(path, { children, colors });
      for (const child of children) next.add(child);
    }
    wanted = [...next].filter((path) => !files.has(path));
  }
  const chroma = (color) => Math.max(...color) - Math.min(...color);
  function vivid(roots) {
    const hues = new Map();
    const seen = new Set();
    const visit = (path) => {
      if (seen.has(path) || !files.has(path)) return;
      seen.add(path);
      const { children, colors } = files.get(path);
      for (const color of colors) {
        const range = chroma(color);
        const [r, g, b] = color;
        // A pure primary is a placeholder that the game tints at run time.
        if (range < 24 || (range === 255 && r + g + b === 255)) continue;
        const top = Math.max(r, g, b);
        const hue = ((top === r ? (g - b) / range : top === g ? 2 + (b - r) / range : 4 + (r - g) / range) + 6) % 6;
        const bin = Math.round(hue * 2) % 12;
        const entry = hues.get(bin) ?? { weight: 0, color };
        entry.weight += range;
        if (range > chroma(entry.color)) entry.color = color;
        hues.set(bin, entry);
      }
      children.forEach(visit);
    };
    roots.forEach(visit);
    const best = [...hues.values()].sort((a, b) => b.weight - a.weight)[0];
    return best && '#' + best.color.map((value) => value.toString(16).padStart(2, '0')).join('');
  }
  const extra = Object.fromEntries(Object.entries(SYSTEM_COLORS).map(([name, path]) => [name, [vivid([path]), null, null]]));
  return Object.assign(extra, Object.fromEntries(bodies.flatMap(([name, body]) => {
    const shot = vivid(systems(body, 'm_szBulletTravelTracerParticle'));
    const flash = vivid(systems(body, 'm_szMuzzleFlashEffectName'));
    const words = name.split('_').filter((word) => word.length > 2 && !/^(citadel|ability|upgrade)$/.test(word));
    const score = (path) => words.filter((word) => basename(path).includes(word)).length;
    const paths = systems(body);
    const best = Math.max(0, ...paths.map(score));
    const color = vivid(paths.filter((path) => score(path) === best));
    return shot || flash || color ? [[name, [color ?? shot ?? flash, shot ?? null, flash ?? null]]] : [];
  })));
}

for (const [part, run] of Object.entries(PARTS)) {
  if (options.only && options.only !== part) continue;
  const temp = mkdtempSync(join(tmpdir(), 'deadlock-export-'));
  try {
    await run(temp);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
