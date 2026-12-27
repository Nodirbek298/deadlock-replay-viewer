// Exports the Deadlock map, hero models and ability names from a local install to public/game/ with
// Source2Viewer-CLI (https://github.com/ValveResourceFormat/ValveResourceFormat).
//
//   npm run export-assets -- --game "<Steam>/steamapps/common/Deadlock" --cli <path to Source2Viewer-CLI> [--map dl_midtown] [--only map|solid|light|sky|sight|heroes|moves|clips|ragdolls|cameras|units|abilities|icons|status|fonts|effects|particles] [--hero <hero id>] [--unit <name>,...] [--allow-mods]
//
// As the game ships them, the map is several GiB and each hero hundreds of MiB, so meshes are
// simplified and textures scaled down.

import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP, KHRDracoMeshCompression, KHRMaterialsEmissiveStrength, KHRMaterialsVariants } from '@gltf-transform/extensions';
import { dedup, draco, mergeDocuments, meshopt, prune, quantize, resample, simplifyPrimitive, weld } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { BufferAttribute, CapsuleGeometry, Euler, Matrix4, Quaternion, Vector3 } from 'three';

import { nearestOnSegments } from '../src/animation/ragdoll.ts';
import { abilityId, isGun } from '../src/replay/ability.ts';
import { HERO_NAMES } from '../src/replay/heroNames.ts';
import { bakeHeroMaterials, toLinear, toSrgb } from './heroMaterials.mjs';
import { overlayLight, packAir, packLightmap, packReflection, packSky } from './light.mjs';
import { exportParticleModels } from './model-export.mjs';
import { compactSystem, controlPointSetups, damageFlashes, parseKv3, particleTexture, pickupParticles, weaponInfos, writeStatusTextures } from './particle-export.mjs';
import { splitMap } from './split-map.ts';
import { clipTable, listOf, modelInfo, modelSequences, paint, PROP_MODELS, resourceId, saturate, UNIT_MODELS } from './units.mjs';

const { values: options } = parseArgs({
  options: {
    game: { type: 'string', default: process.env.DEADLOCK_DIR },
    cli: { type: 'string', default: 'Source2Viewer-CLI' },
    map: { type: 'string', default: 'dl_midtown' },
    only: { type: 'string' },
    hero: { type: 'string' },
    unit: { type: 'string' },
    'allow-mods': { type: 'boolean', default: false },
  },
});

// Heroes reach about ±9,600 x and ±10,400 y on dl_midtown; past that is backdrop.
const KEEP = { x: 11000, y: 12000, zMin: -3000, zMax: 9000 };
// Above this, these are the roofs, clocks and spires of the skyline.
const SKYLINE = { zMin: 5000, parts: /^(black|exchange_clock|stone_museum_artifact_01_glow)$/ };
// In Source units (inches).
const SIMPLIFY_ERROR = 3;
// In linear color. The simplifier averages it over the triangles around, so stripes run into each other from about 0.01.
const PAINT_ERROR = 1 / 255;
// Effects, invisible helpers, the skyline around the map, which hides the action, and what the game
// draws only until the match starts or the viewer draws as an objective.
const SKIP = /backdrop|cloud|smoke|fog_plane|_fx|particle|tools|nodraw|skybox|water_harbor|ghosts_|editor_|^shrine_(amber|sapphire)\.|^game_change_hero_cards|voting_machine|hideout_vertex_color_npr/;
const MAP_TEXTURE = 1024;
// The pieces of the map that the game may light with its lightmap, which has its own coordinates after those of the
// textures. Materials of the second kind have two of those.
const LIGHTMAPPED = /^n\d+_lr\d+_(agg_merge|c\d+)_/;
const TWO_UVS = /^environment_(blend|parallax_layered)/;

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
};
// Movement clips of the current animation graphs, which also carry coats and hair. They replace the HERO_CLIPS
// of the same name, and are kept apart from the models so they can change without exporting the meshes again.
const HERO_MOVES = {
  idle: ['weapon_stand_idle', 'primary_stand_idle', 'primary_idle', 'weapon_idle'],
  ...Object.fromEntries(COMPASS.map((d) => [`run_${d}`, [`weapon_run_${d}`, `primary_run_${d}`, `weapon_run_355_${d}`]])),
  ...Object.fromEntries(COMPASS.map((d) => [`sprint_${d}`, [`out_of_combat_run_${d}`, `out_of_combat_sprint_${d}`, `out_of_combat_${d}`, `primary_sprint_gun_up_${d}`]])),
  zipline_await: ['zipline_awaiting_tether'],
  zipline_reel: ['zipline_tethered_reeling_loop', 'zipline_attached_reeling_loop', 'zipline_tethered_reeling', 'zipline_latched_loop'],
  zipline_start: ['zipline_attached_start', 'zipline_grab'],
  zipline: ['zipline_attached_loop', 'zipline_loop'],
  zipline_boosted: ['zipline_attached_boosted_loop', 'zipline_boosted_loop'],
  air: ['in_air_loop_down', 'in_air_down', 'in_air_down_loop', 'jump_downwards_loop', 'in_air_loop_apex', 'in_air_apex', 'in_air_loop', 'jump_in_air_loop'],
  slide: ['slide_loop', 'slide_forward'],
  dash: ['dash_ground', 'ground_dash', 'leap_forward'],
  dash_air_forward: ['dash_air_forward', 'air_dash_forward', 'primary_airdash'],
  dash_air_back: ['dash_air_back', 'dash_air_backward', 'air_dash_back', 'primary_airdash_bkward'],
  dash_air_left: ['dash_air_left', 'air_dash_left', 'primary_airdash_left'],
  dash_air_right: ['dash_air_right', 'air_dash_right', 'primary_airdash_right'],
  jump: ['jump_ground', 'jump_start'],
  jump_air: ['jump_air'],
  jump_dash: ['jump_dash'],
  jump_zipline: ['jump_zipline'],
  land: ['landing_impact_idle', 'land_impact_idle', 'landing_impact', 'jump_landing', 'jump_impact'],
  slide_start: ['slide_start', 'slide_intro'],
  slide_end: ['slide_getup'],
  ...Object.fromEntries([32, 64, 96, 128].map((height) => [`mantle_${height}`, [`mantle_${height}`]])),
  knockdown_air_start: ['knockdown_inair_start', 'knockdown_in_air_start', 'kockdown_in_air_start', 'knockdown_in_air_intro', 'knockdown_inair_intro', 'knockdown_air_stun_start'],
  knockdown_air: ['knockdown_in_air_loop', 'knockdown_inair_loop', 'knockdown_air_stun_loop', 'lift_loop'],
  knockdown_small: ['knockdown_small', 'knockdown_small_start', 'stagger_n'],
  knockdown_medium_start: ['knockdown_medium_intro', 'knockdown_medium_start', 'knockdown_medium', 'stun_medium_forward'],
  knockdown_medium: ['knockdown_medium_loop', 'knockdown_medium', 'crouching_stunned'],
  knockdown_large_start: ['knockdown_large_intro', 'knockdown_large_start', 'knockdown_large'],
  knockdown_large: ['knockdown_large_loop', 'knockdown_large_loop_on_ground'],
  knockdown_large_getup: ['knockdown_large_getup', 'knockdown_large_get_up'],
  crouch: ['weapon_crouch_idle', 'primary_crouch_idle', 'crouch_idle'],
  ...Object.fromEntries(COMPASS.map((d) => [`crouch_${d}`, [`weapon_crouch_run_${d}`, `weapon_crouch_walk_${d}`, `primary_crouch_run_${d}`, `primary_crouch_walk_${d}`, `weapon_crouch_run_cartoony_${d}`, `out_of_combat_crouch_run_${d}`]])),
};
// Bones of the clip that plays over the legs' run or idle.
const UPPER_BODY = /^(spine_[1-9]|neck_|head$|clavicle_|arm_|hand_|weapon)/;
const HERO_TRIANGLES = 0.7;
// src/animation/cloth.ts moves this dress point by point, and a denser one tears in it.
const SIMULATED_DRESS = 'geist_clothes';
const DRESS_TRIANGLES = 0.3;
const HERO_TEXTURE = 2048;
// Of the map's only env_sky.
const SKY = 'dl_midtown_winter_01';

// Baked cloth would stop the viewer from simulating it.
const HERO_OPTIONS = { clips: HERO_CLIPS, bones: /^(?!root_motion$|\$cloth).+/, triangles: HERO_TRIANGLES, hero: true };

// Lane troopers come by the dozen and most others in small groups. The Patrons and their cores tower over everyone, one to a team.
const unitTriangles = (name) => (/^(trooper|medic|melee)_/.test(name) ? 0.25 : /^(patron|core)_/.test(name) ? 1 : 0.3);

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
const PARTS = { map: exportMap, solid: exportSolid, light: exportLight, sky: exportSky, sight: exportSight, heroes: exportHeroes, moves: exportMoves, clips: exportClips, ragdolls: exportRagdolls, cameras: exportCameras, units: exportUnits, abilities: exportAbilityNames, icons: exportIcons, status: exportUnitStatus, fonts: exportFonts, effects: exportEffects, particles: exportParticles };
if (options.only && !(options.only in PARTS)) fail(`--only takes one of: ${Object.keys(PARTS).join(', ')}.`);

const mapPackage = join(citadel, 'maps', `${options.map}.vpk`);
if ((!options.only || ['map', 'solid', 'light', 'sight'].includes(options.only)) && !existsSync(mapPackage)) {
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
  if (!keepAlpha && !grade?.keepMask) image = image.removeAlpha();
  return new Uint8Array(await image.webp({ quality, alphaQuality: quality, exact: !!grade?.keepMask }).toBuffer());
}

const LINEAR = Float32Array.from({ length: 256 }, (_, i) => toLinear(i / 255));

/** The first channel of a texture, or a single level, at the size of another image. */
async function plane(source, { width, height }) {
  if (typeof source === 'number') return Buffer.alloc(width * height, Math.round(source * 255));
  return sharp(source).removeAlpha().extractChannel(0).resize(width, height, { fit: 'fill' }).raw().toBuffer();
}

/**
 * The color correction of the game's materials: contrast around the texture's average, saturation and brightness.
 * Alpha is the opacity of overlays, or a `mask`, within which `tint` colors the texture.
 */
async function graded(image, { linear, contrast = 1, saturation = 1, brightness = 1, opacity: [low, high, from, to] = [0, 1, 0, 1], mask, tint }) {
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  // Masks of light are linear, and glTF reads the light of a surface as sRGB.
  if (linear) return sharp(data.map((c, i) => (i % 4 === 3 ? c : Math.round(255 * toSrgb(c / 255)))), { raw: info });
  const masked = mask && await plane(mask.source, info);
  const average = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) for (let k = 0; k < 3; k++) average[k] += LINEAR[data[i + k]] / (data.length / 4);
  for (let i = 0; i < data.length; i += 4) {
    let alpha = from + (to - from) * Math.min(1, Math.max(0, (data[i + 3] / 255 - low) / (high - low)));
    if (masked) alpha = maskLevel(masked[i / 4] / 255, mask);
    const [r, g, b] = [0, 1, 2].map((k) => (LINEAR[data[i + k]] - average[k]) * contrast + average[k]);
    // Its luminance weights are squared.
    const gray = 0.0804 * r + 0.9103 * g + 0.0093 * b;
    [r, g, b].forEach((c, k) => {
      const color = (gray + (c - gray) * saturation) * brightness * (tint ? 1 + (tint[k] - 1) * alpha : 1);
      data[i + k] = 255 * toSrgb(Math.min(1, Math.max(0, color))) + 0.5;
    });
    data[i + 3] = 255 * alpha + 0.5;
  }
  return sharp(data, { raw: info });
}

const maskLevel = (value, { contrast = 1, brightness = 0 }) => Math.min(1, Math.max(0, (value - 0.5 + brightness) * contrast + 0.5));

/** What a decompiled material sets: numbers by name, and textures as their file or, for flat ones, their color. */
function readVmat(file, root) {
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const value = (name) => text.match(new RegExp(`"${name}"\\s+"([^"]+)"`))?.[1];
  const vector = (name) => value(name)?.replace(/[[\]]/g, '').split(/\s+/).map(Number);
  return {
    vector,
    number: (name, otherwise) => vector(name)?.[0] ?? otherwise,
    texture(name) {
      const path = value(name);
      if (!path?.endsWith('.png')) return path && vector(name);
      return existsSync(join(root, path)) ? join(root, path) : undefined;
    },
    layers: [...text.matchAll(/"TextureColor(\d*)"/g)].map(([, layer]) => layer),
  };
}

/** Window glass: a pane, and two layers behind it that shift with the view and carry the light of the room. */
function windowInfo({ vector, number, texture }) {
  const layer = (n, glow) => {
    const [contrast, saturation, brightness] = vector(`g_vAlbedoContrastSaturationBrightness${n}`) ?? [1, 1, 1];
    return { color: texture(`TextureColor${n}`) ?? [1, 1, 1], alpha: glow, grade: { contrast, saturation, brightness } };
  };
  const level = (name, otherwise) => {
    const found = texture(name) ?? otherwise;
    return typeof found === 'string' ? found : found[0];
  };
  return {
    pane: layer(1, level('TextureMask1', [0])),
    behind: [2, 3].map((n) => layer(n, level(n === 2 ? 'TextureSelfIllumMask2' : 'TextureLayer3SelfIllumMask', [0]))),
    mask: level('TextureMask2', [0]),
    paint: [1, 2, 3].map((n) => number(`g_fVertexColorStrength${n}`, 1)),
    layers: [2, 3].map((n) => ({
      tint: (vector(`g_vEmissiveTint${n}`) ?? [1, 1, 1]).slice(0, 3).map(toLinear),
      glow: number(`g_flEmissiveLevel${n}`, 0),
      offset: number(`g_flLayer${n}Offset`, 0) / 1024,
      limit: number(`g_flParallaxViewAngleLimit${n}`, 0.5),
      secondUv: number(`g_bLayer${n}UseSecondaryUV`, 0) > 0,
    })),
  };
}

/** How the map draws a material: its textures, how strongly the paint on the vertices colors them, and how it glows and blends. */
async function materialInfo(gltf, material, root, mapRoot) {
  const { ShaderName: shader = '', IntParams: flags = {}, Name: path = '' } = material.extras?.vmat ?? {};
  const vmat = readVmat(join(root, path || 'none'), root);
  const { vector, number, texture } = vmat;
  if (shader === 'cosmic_veil.vfx') {
    return {
      name: material.name, alpha: 'BLEND', tint: [1, 1, 1],
      veil: {
        masks: ['TextureRefractMask', 'TextureHueShiftMask', 'TextureWarpMask'].map(texture),
        twoSided: number('g_bDoubleSidedVeil', 0) > 0,
        smoke: ['g_flSmokeSpeed', 'g_flSmokeRateVariance', 'g_flSmokeStepRotation', 'g_flSmokeStepSize'].map((name) => number(name, 0)),
        waves: vector('g_vSmokeSpatialFrequencies').slice(0, 2),
        hue: vector('g_vHueShiftAmounts').slice(0, 2),
        warpBrightness: (vector('g_vWarpMaskBrightnessAmounts') ?? [1, 1]).slice(0, 2),
        // Of the side that shows the smoke, then of the other.
        sides: ['Veiled', ''].map((side) => ['Blur', 'Noise', 'Brightness'].map((name) => vector(`g_vRefract${name}Amounts${side}`).slice(0, 2))),
      },
    };
  }

  // Flat colors come as textures of a single texel.
  const read = async (slot) => {
    if (!slot) return {};
    const file = join(mapRoot, decodeURIComponent(gltf.images[gltf.textures[slot.index].source].uri));
    const { width, height } = await sharp(file).metadata();
    const [r, g, b, a] = (await sharp(file).stats()).channels.map(({ mean }) => mean / 255);
    return { opacity: a, ...(width * height > 1 ? { file } : { texel: [r, g ?? r, b ?? r] }) };
  };
  const exported = await read(material.pbrMetallicRoughness?.baseColorTexture);
  const overlay = /overlay/.test(shader);
  const layered = /^environment_(layer|blend)/.test(shader);
  const alpha = overlay || flags.F_ADDITIVE_BLEND || flags.F_GLASS ? 'BLEND' : material.alphaMode ? 'MASK' : 'OPAQUE';

  // Blend materials number their layers. The first that is set, to a texture or a color, stands for the material, with its own tint.
  const layer = vmat.layers.find((n) => [texture(`TextureColor${n}`)].flat().some((c) => c)) ?? '';
  const n = layer || 1;
  const own = texture(`TextureColor${layer}`);
  // The materials keep the transparency of overlays in a texture of its own.
  const color = alpha !== 'BLEND' && typeof own === 'string' ? own : exported.file;
  // One without a number is already part of the tint of each piece.
  let tint = (vector(`g_vColorTint${n}`) ?? [1, 1, 1]).slice(0, 3).map(toLinear);
  if (number(`g_nTextureColorTintMode${n}`) === 2) tint = tint.map((c) => c * 2);
  const [contrast, saturation, brightness] = vector(`g_vAlbedoContrastSaturationBrightness${n}`) ?? [1, 1, 1];

  // How strongly the piece and its vertex colors tint it, everywhere or within a mask. Without it, only the piece does.
  let paint;
  let mask;
  if (/^environment/.test(shader)) {
    paint = number(`g_bModelTint${n}`, 1) ? number(`g_fVertexColorStrength${n}`, 1) : 0;
    const source = texture(`TextureTintMask${layered ? n : ''}`);
    const [steepness, lift] = vector(`g_vLayerTintMaskContrastBrightness${n}`) ?? [1, 0];
    if (source) mask = { source, contrast: steepness, brightness: lift };
    if (Array.isArray(source)) {
      // Decompiled materials give 0 for a flat mask nobody set, which is really 1. The compiled texture has it in its alpha.
      const amount = maskLevel(exported.opacity ?? source[0], mask);
      if (number(`g_bMaskColorTint${n}`, 1)) tint = tint.map((c) => 1 + (c - 1) * amount);
      if (number(`g_bMaskVertexColorTint${n}`, 1)) paint *= amount;
      mask = undefined;
    }
  } else if (flags.F_PAINT_VERTEX_COLORS || flags.F_VERTEX_COLOR) paint = 1;

  // A tint within a mask is part of the texture; the rest multiplies it as a whole.
  const inTexture = mask && color && number(`g_bMaskColorTint${n}`, 1) && tint.some((c) => c !== 1);
  const whole = (inTexture ? [1, 1, 1] : tint).map((c, k) => c * brightness * (color ? 1 : toLinear((exported.texel ?? [1, 1, 1])[k])));
  // A world overlay is blended over the layers in overlay mode, which its average color stands in for.
  const over = texture('TextureColorWorldOverlay');
  if (typeof over === 'string') {
    const { channels } = await sharp(over).stats();
    whole.forEach((c, k) => { whole[k] = c * toLinear(Math.min(1, (2 * channels[k].mean) / 255)); });
  }
  const opacity = [...(vector('g_vColorTranslucencyInputRange') ?? [0, 1]).slice(0, 2), ...(vector('g_vColorTranslucencyOutputRange') ?? [0, 1]).slice(0, 2)];
  const plain = [contrast, saturation, ...opacity].join() === '1,1,0,1,0,1' && !inTexture;
  const grade = plain ? undefined : { contrast, saturation, opacity, ...(inTexture && { mask, tint }) };

  let glow;
  if (layered || overlay) {
    const light = texture(layered ? `TextureSelfIllum${n}` : 'TextureSelfIllumMask') ?? [0, 0, 0];
    const flat = Array.isArray(light);
    const scale = number(layered ? `g_fLayerSelfIllumScale${n}` : 'g_flSelfIllumScale', layered ? 1 : 0) * (flat ? light[0] : 1);
    glow = {
      texture: flat ? undefined : light,
      color: (vector(layered ? `g_vLayerSelfIllumTint${n}` : 'g_vSelfIllumTint') ?? [1, 1, 1]).slice(0, 3).map(toLinear),
      brightness: scale,
      tinted: layered || number('g_flSelfIllumAlbedoFactor', 1) > 0.5,
      layered,
    };
  } else if (material.emissiveTexture) {
    const light = await read(material.emissiveTexture);
    const speed = (vector('g_vSelfIllumScrollSpeed1') ?? [0, 0]).slice(0, 2);
    glow = {
      texture: light.file,
      color: (material.emissiveFactor ?? [1, 1, 1]).map((c, k) => c * (light.texel?.[k] ?? 1)),
      brightness: number('g_flSelfIllumScale1', number('g_flSelfIllumScale', 1)),
      // Neon and the like glow in the color of the piece.
      tinted: number('g_flSelfIllumAlbedoFactor1', number('g_flSelfIllumAlbedoFactor', 0)) > 0.5,
      secondUv: number('g_bUseSecondaryUvForSelfIllum1', 0) > 0,
      // Of its texture, per second, and the seconds between its steps.
      scroll: speed.some((v) => v) ? [...speed, number('g_flSelfIllumScrollQuantize1', 0)] : undefined,
    };
  }
  // Most have a black texture for a light they do not have.
  if (glow?.texture && (await sharp(glow.texture).stats()).channels.slice(0, 3).every(({ max }) => max === 0)) glow = undefined;
  // The most the game stores for a surface.
  if (glow) glow.brightness = Math.min(10, glow.brightness);
  const normal = texture('TextureNormal1') ?? texture('TextureNormal');
  const normalMap = typeof normal === 'string' && alpha !== 'BLEND' ? normal : undefined;
  if (shader === 'environment_parallax_layered.vfx') {
    // The layers have their own colors, light and strength of the paint.
    return { name: material.name, alpha, normalMap, tint: [1, 1, 1], paint: 1, window: windowInfo(vmat) };
  }

  return {
    name: material.name,
    texture: color,
    normalMap,
    tint: whole, grade, alpha, paint,
    paintMask: number(`g_bMaskVertexColorTint${n}`, 1) ? mask : undefined,
    additive: !!flags.F_ADDITIVE_BLEND,
    glass: !!flags.F_GLASS,
    twoSided: alpha === 'MASK' || !!flags.F_RENDER_BACKFACES,
    glow: glow && glow.brightness * Math.max(...glow.color, glow.layered ? 0.1 : 0) >= 0.01 ? glow : undefined,

    // Painted props carry their glow and how much of the piece's tint they take beside the vertex colors.
    simple: shader === 'environment_simple.vfx',
    // Where a blend material shows its second layer instead, this layer's glow fades.
    fade: /blend/.test(shader) && glow ? { softness: number('g_flRevealSoftness2', 0.5), level: 0.5 + number('g_flRevealOffset2', 0) / 2 } : undefined,
  };
}

/** The light the game bakes into the map's air and onto its surfaces. */
async function exportLight(temp) {
  const [fog, probes, light, directions] = ['fog_irradiance_volume', 'env_light_probe_volume_atlas', 'directional_irradiance_sh2_dc', 'directional_irradiance_sh2_lum'].map((name) => {
    const path = `maps/${options.map}/lightmaps/${name}.vtex_c`;
    runCli(['--input', mapPackage, '--vpk_filepath', path, '--output', temp], { quiet: true });
    return readFileSync(join(temp, path));
  });
  const volumes = mapEntities().filter((entity) => entity('classname') === '"env_combined_light_probe_volume"' && entity('StartDisabled') !== 'true').map((entity) => {
    const [pitch, yaw, roll] = numbers(entity('angles')).map((degrees) => (degrees * Math.PI) / 180);
    const turn = new Quaternion().setFromEuler(new Euler(roll, pitch, yaw, 'ZYX'));
    const [mins, maxs] = [numbers(entity('box_mins')), numbers(entity('box_maxs'))];
    return {
      origin: numbers(entity('origin')), mins, maxs, scale: numbers(entity('diffuse_scale'))[0] ?? 1,
      axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((axis) => new Vector3(...axis).applyQuaternion(turn).toArray()),
      size: ['x', 'y', 'z'].map((axis) => Number(entity(`light_probe_size_${axis}`))),
      corner: ['x', 'Y', 'Z'].map((axis) => Number(entity(`light_probe_atlas_${axis}`))),
      level: Number(entity('indoor_outdoor_level')), space: maxs.reduce((product, high, i) => product * (high - mins[i]), 1),
    };
  }).sort((a, b) => b.level - a.level || a.space - b.space);
  const images = {
    ...await packAir(fog, probes, volumes),
    ...await packLightmap(light, directions),
  };
  for (const [name, image] of Object.entries(images)) {
    writeFileSync(join(output, name), image);
    console.log(`Wrote ${name} (${(image.length / 2 ** 20).toFixed(1)} MiB)`);
  }
}

/** The sky over the map, and what distance fades into: the constants of HAZE in src/viewer/stage.ts. */
async function exportSky(temp) {
  const folder = 'materials/skybox/';
  runCli(['--input', assetPackage, '--vpk_filepath', folder + SKY, '--output', temp], { quiet: true });
  const texture = readdirSync(join(temp, folder)).find((name) => name.startsWith(SKY) && name.endsWith('.vtex_c'));
  const { image, sides } = await packSky(readFileSync(join(temp, folder, texture)));
  writeFileSync(join(output, 'sky.webp'), image);
  console.log(`Wrote sky.webp (${(image.length / 2 ** 10).toFixed(1)} KiB), sides ${sides.map((side) => side.map((c) => c.toFixed(4)).join()).join(' ')}`);
}

/** What the game works out ahead of what can be seen from where on the map, which src/viewer/sight.ts reads. */
function exportSight(temp) {
  const path = `maps/${options.map}/world_visibility.vvis_c`;
  runCli(['--input', mapPackage, '--vpk_filepath', path, '--output', temp], { quiet: true });
  const text = runCli(['--input', mapPackage, '--vpk_filepath', path, '--block', 'DATA'], { quiet: true });
  const file = readFileSync(join(temp, path));
  let data;
  for (let i = 0, at = 8 + file.readUInt32LE(8); i < file.readUInt32LE(12); i++, at += 12) {
    if (file.toString('latin1', at, at + 4) === 'VXVS') data = file.subarray(at + 4 + file.readUInt32LE(at + 4));
  }
  const block = (name) => {
    const [offset, count] = numbers(text.match(new RegExp(`${name} =\\s*{([^}]*)}`))[1]);
    return { offset, count };
  };
  const [clusters, rowBytes] = ['m_nBaseClusterCount', 'm_nPVSBytesPerCluster'].map((name) => Number(text.match(new RegExp(`${name} = (\\d+)`))[1]));
  const [low, high] = ['m_vMinBounds', 'm_vMaxBounds'].map((name) => numbers(text.match(new RegExp(`${name} = \\[(.*?)\\]`))[1]));
  const [nodes, regions, masks, rows] = ['m_NodeBlock', 'm_RegionBlock', 'm_MasksBlock', 'm_nVisBlocks'].map(block);
  const kinds = Buffer.alloc(nodes.count);
  // A cube is split into the next eight, or a leaf with the next so many regions. The file says which, but they come in order.
  let cube = 1, region = 0;
  for (let i = 0; i < nodes.count; i++) {
    const first = data.readUInt32LE(nodes.offset + i * 8), count = data[nodes.offset + i * 8 + 4], leaf = first & 1;
    if (leaf ? count && first >>> 1 !== region : first >>> 1 !== cube) fail(`${path} is laid out differently.`);
    kinds[i] = leaf ? count : 255;
    if (leaf) region += count;
    else cube += 8;
  }
  const clusterOf = new Uint16Array(regions.count), maskOf = new Uint16Array(regions.count);
  for (let i = 0; i < regions.count; i++) {
    clusterOf[i] = data.readUInt32LE(regions.offset + i * 8);
    maskOf[i] = data.readUInt32LE(regions.offset + i * 8 + 4) >>> 8;
  }
  const header = Int32Array.of(nodes.count, regions.count, masks.count, clusters, ...low, high[0] - low[0]);
  const packed = gzipSync(Buffer.concat([
    Buffer.from(header.buffer), data.subarray(masks.offset, masks.offset + masks.count * 8), Buffer.from(clusterOf.buffer), Buffer.from(maskOf.buffer),
    data.subarray(rows.offset, rows.offset + clusters * rowBytes), kinds,
  ]), { level: 9 });
  writeFileSync(join(output, 'sight.bin'), packed);
  console.log(`Wrote sight.bin (${(packed.length / 2 ** 20).toFixed(1)} MiB)`);
}

async function exportMap(temp) {
  runCli(['--input', mapPackage, '--vpk_filepath', `maps/${options.map}.vmap_c`, '--gltf_export_format', 'gltf', '--gltf_export_materials', '--output', temp]);
  const gltf = JSON.parse(readFileSync(join(temp, 'maps', `${options.map}.gltf`), 'utf8'));
  // Two materials can have the same name, in different folders.
  const keyOf = ({ material }) => gltf.materials[material].extras?.vmat?.Name ?? gltf.materials[material].name;

  // Decompile the materials the map uses, which also writes their textures as PNG.
  const materials = new Map(gltf.meshes.flatMap((mesh) => mesh.primitives.map((primitive) => [keyOf(primitive), gltf.materials[primitive.material]])));
  const materialRoot = join(temp, 'materials');
  const listed = new Set(runCli(['--input', assetPackage, '--vpk_extensions', 'vmat_c', '--vpk_list'], { quiet: true }).split('\n').map((line) => line.split(' ')[0]));
  const wanted = [...materials.keys()].map((path) => `${path}_c`).filter((path) => listed.has(path));
  // Batches keep the command line under the Windows limit.
  for (let i = 0; i < wanted.length; i += 100) {
    const batch = wanted.slice(i, i + 100).join(',');
    runCli(['--input', assetPackage, '--vpk_filepath', batch, '--decompile', '--threads', '8', '--output', materialRoot], { quiet: true });
  }
  console.log(`Decompiled ${wanted.length} of ${materials.size} materials`);

  const infos = new Map();
  for (const [key, material] of materials) infos.set(key, await materialInfo(gltf, material, materialRoot, join(temp, 'maps')));

  const buffers = gltf.buffers.map((buffer) => openSync(join(temp, 'maps', buffer.uri), 'r'));
  const TYPES = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
  const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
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

  const level = (array, i) => (array instanceof Uint8Array ? array[i] / 255 : array instanceof Uint16Array ? array[i] / 65535 : array[i]);

  await MeshoptSimplifier.ready;
  // One group, and in the end one primitive, per material.
  const groups = new Map();

  const usesSecondUv = ({ glow, window }) => (glow?.texture && glow.secondUv) || window?.layers.some(({ secondUv }) => secondUv);

  const shaderOf = ({ material }) => gltf.materials[material].extras?.vmat?.ShaderName ?? '';

  /** Where the vertices of a piece are in the lightmap, if they are. */
  function lightmapUvs(meshName, primitive) {
    const { TEXCOORD_1, TEXCOORD_2 } = primitive.attributes;
    const index = TEXCOORD_2 ?? (TWO_UVS.test(shaderOf(primitive)) ? undefined : TEXCOORD_1);
    const uvs = LIGHTMAPPED.test(meshName) && index !== undefined ? readAccessor(index).array : null;
    return uvs?.every((c) => c >= 0 && c <= 1) ? uvs : null;
  }

  // The exporter writes meters, Y up; replays use inches, Z up.
  function placed(matrix, source, v) {
    const [x, y, z] = [source[v * 3], source[v * 3 + 1], source[v * 3 + 2]];
    const world = [0, 1, 2].map((k) => matrix[k] * x + matrix[4 + k] * y + matrix[8 + k] * z + matrix[12 + k]);
    return [world[2] / 0.0254, world[0] / 0.0254, world[1] / 0.0254];
  }

  /** The lightmap coordinates of each corner of the overlays, by piece. */
  function lightOverlays(pieces) {
    const overlays = pieces.filter(({ primitive }) => shaderOf(primitive) === 'citadel_overlay.vfx');
    const corners = overlays.map(({ primitive, matrix }) => {
      const { array } = readAccessor(primitive.attributes.POSITION);
      return Float32Array.from([...readAccessor(primitive.indices).array].flatMap((v) => placed(matrix, array, v)));
    });
    const all = new Float32Array(corners.reduce((sum, { length }) => sum + length, 0));
    corners.reduce((offset, part) => (all.set(part, offset), offset + part.length), 0);
    const { lights, near, offer } = overlayLight(all);
    for (const { name, primitive, matrix } of pieces) {
      if (shaderOf(primitive) === 'citadel_overlay.vfx') continue;
      const { min, max } = gltf.accessors[primitive.attributes.POSITION];
      const ends = Array.from({ length: 8 }, (_, i) => placed(matrix, [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]], 0));
      const [low, high] = [Math.min, Math.max].map((end) => [0, 1, 2].map((k) => end(...ends.map((p) => p[k]))));
      const uvs = near(low, high) ? lightmapUvs(name, primitive) : null;
      if (!uvs) continue;
      const { array } = readAccessor(primitive.attributes.POSITION);
      const points = new Float32Array(array.length);
      for (let v = 0; v * 3 < array.length; v++) points.set(placed(matrix, array, v), v * 3);
      offer(points, uvs, readAccessor(primitive.indices).array);
    }
    let offset = 0;
    return new Map(overlays.map((piece, i) => {
      const length = (corners[i].length / 3) * 2;
      return [piece, lights.subarray(offset, (offset += length))];
    }));
  }

  function addPrimitive(meshName, primitive, matrix, overlay) {
    const key = keyOf(primitive);
    const material = infos.get(key);
    const group = groups.get(key) ?? { material, positions: [], normals: [], uvs: [], secondUvs: [], lights: [], colors: [], indices: [], vertexCount: 0 };
    groups.set(key, group);
    const { array: source } = readAccessor(primitive.attributes.POSITION);
    const { TEXCOORD_0, TEXCOORD_1, COLOR_0, _TEXCOORD_4 } = primitive.attributes;
    const textured = (material.texture || material.glow?.texture || material.window || material.veil) && TEXCOORD_0 !== undefined;
    const uvSource = textured ? readAccessor(TEXCOORD_0).array : null;
    const secondSource = usesSecondUv(material) && TEXCOORD_1 !== undefined ? readAccessor(TEXCOORD_1).array : null;
    const lightSource = overlay ? null : lightmapUvs(meshName, primitive);
    const normalSource = primitive.attributes.NORMAL !== undefined ? readAccessor(primitive.attributes.NORMAL).array : null;
    const indices = primitive.indices !== undefined
      ? readAccessor(primitive.indices).array
      : Uint32Array.from({ length: source.length / 3 }, (_, i) => i);
    // The tint of this placed piece, on top of what is painted on its vertices.
    const piece = gltf.materials[primitive.material]?.pbrMetallicRoughness?.baseColorFactor ?? [1, 1, 1];
    const paint = material.paint && COLOR_0 !== undefined ? readAccessor(COLOR_0) : null;
    const { simple, fade } = material;
    const extra = (simple || fade) && _TEXCOORD_4 !== undefined ? readAccessor(_TEXCOORD_4).array : null;
    const glowOf = (v) => {
      if (!fade) return extra ? extra[v * 4 + 2] : 0;
      const { softness, level } = fade;
      const second = extra ? Math.min(1, Math.max(0, 0.5 + (extra[v * 4] - level * (1 - 2 * softness) - softness) / (2 * softness))) : 0;
      return 1 - second * second * (3 - 2 * second);
    };
    // What multiplies the material's color, and how much the vertex glows, or shows of the material's glow.
    const colorOf = (v) => {
      const at = v * (paint?.size ?? 0);
      const strength = paint?.size === 4 ? level(paint.array, at + 3) : 1;
      const tinted = simple && extra ? extra[v * 4 + 3] : 1;
      return [...[0, 1, 2].map((k) => {
        const painted = paint ? 1 + (toLinear(level(paint.array, at + k)) - 1) * strength : 1;
        return 1 + ((1 + (piece[k] - 1) * tinted) * painted - 1) * (material.paint ?? 1);
      }), glowOf(v)];
    };

    // The simplifier keeps UV seams intact on its own, as long as seam vertices share a position.
    const remap = new Map(), welded = new Map();
    const positions = [], normals = [], uvs = [], secondUvs = [], lights = [], colors = [];
    const local = new Uint32Array(indices.length);
    for (let i = 0; i < indices.length; i++) {
      const v = indices[i];
      // The triangles of an overlay can share corners and yet lie on different parts of the lightmap.
      let r = overlay ? undefined : remap.get(v);
      if (r === undefined) {
        const p = placed(matrix, source, v);
        const uv = uvSource ? [uvSource[v * 2], uvSource[v * 2 + 1]] : [0, 0];
        const second = secondSource ? [secondSource[v * 2], secondSource[v * 2 + 1]] : [0, 0];
        const light = overlay ? [overlay[i * 2], overlay[i * 2 + 1]] : lightSource ? [lightSource[v * 2], lightSource[v * 2 + 1]] : [0, 0];
        const color = colorOf(v);
        let n = [0, 0, 1];
        if (normalSource) {
          const [nx, ny, nz] = [normalSource[v * 3], normalSource[v * 3 + 1], normalSource[v * 3 + 2]];
          const turned = [0, 1, 2].map((k) => matrix[k] * nx + matrix[4 + k] * ny + matrix[8 + k] * nz);
          const length = Math.hypot(...turned) || 1;
          n = [turned[2] / length, turned[0] / length, turned[1] / length];
        }
        // Normals and colors are part of the key, so hard edges stay hard and paint stays where it is.
        const weldKey = [...p.map((c) => Math.round(c * 4)), ...[...uv, ...second].map((c) => Math.round(c * 1024)), ...light.map((c) => Math.round(c * 32768)), ...n.map((c) => Math.round(c * 16)),
          ...color.map((c) => Math.round(toSrgb(c) * 64))].join();
        r = welded.get(weldKey);
        if (r === undefined) {
          r = welded.size;
          welded.set(weldKey, r);
          positions.push(...p);
          normals.push(...n);
          uvs.push(...uv);
          secondUvs.push(...second);
          lights.push(...light);
          colors.push(...color);
        }
        remap.set(v, r);
      }
      local[i] = r;
    }

    const top = SKYLINE.parts.test(material.name) ? SKYLINE.zMin : KEEP.zMax;
    const inside = (v) => {
      const [x, y, z] = [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
      return Math.abs(x) <= KEEP.x && Math.abs(y) <= KEEP.y && z > KEEP.zMin && z < top;
    };
    const kept = [];
    for (let i = 0; i < local.length; i += 3) {
      if (inside(local[i]) && inside(local[i + 1]) && inside(local[i + 2])) kept.push(local[i], local[i + 1], local[i + 2]);
    }
    if (!kept.length) return;

    // Decals lie on their wall, and leaf cards do not simplify.
    const points = Float32Array.from(positions);
    const extent = Math.max(...[0, 1, 2].map((k) => {
      let low = Infinity, high = -Infinity;
      for (let i = k; i < points.length; i += 3) { low = Math.min(low, points[i]); high = Math.max(high, points[i]); }
      return high - low;
    }));
    // Moving paint so that a color is off by PAINT_ERROR counts as moving the surface by SIMPLIFY_ERROR. Positions are scaled to the extent.
    const weight = SIMPLIFY_ERROR / PAINT_ERROR / extent;
    const [simplified] = material.alpha !== 'OPAQUE' ? [kept] : MeshoptSimplifier.simplifyWithAttributes(
      Uint32Array.from(kept), points, 3, Float32Array.from(colors), 4, [weight, weight, weight, weight], null, 0, SIMPLIFY_ERROR, ['ErrorAbsolute', 'Prune'],
    );
    const used = new Map();
    group.indices.push(Uint32Array.from(simplified, (v) => {
      let r = used.get(v);
      if (r === undefined) {
        used.set(v, (r = used.size));
        group.positions.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
        group.normals.push(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]);
        group.uvs.push(uvs[v * 2], uvs[v * 2 + 1]);
        group.secondUvs.push(secondUvs[v * 2], secondUvs[v * 2 + 1]);
        group.lights.push(lights[v * 2], lights[v * 2 + 1]);
        group.colors.push(...colors.slice(v * 4, v * 4 + 4));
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
    worlds[index] = multiply(parent, nodeMatrix(node));
    for (const child of node.children ?? []) visit(child, worlds[index]);
  }
  const worlds = [];
  for (const root of gltf.scenes[0].nodes) visit(root, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const pieces = gltf.nodes.flatMap(({ mesh: index, skin }, i) => {
    if (index === undefined) return [];
    const { name, primitives } = gltf.meshes[index];
    let matrix = worlds[i];
    if (skin !== undefined) {
      // Models with bones stand where their skeleton does, wherever their own node is. None is posed, so any bone will do.
      const { joints: [bone], inverseBindMatrices } = gltf.skins[skin];
      matrix = multiply(worlds[bone], readAccessor(inverseBindMatrices).array);
    }
    if (SKIP.test(name)) return [];
    return primitives.filter((primitive) => !SKIP.test(infos.get(keyOf(primitive)).name)).map((primitive) => ({ name, primitive, matrix }));
  });
  const overlays = lightOverlays(pieces);
  for (const piece of pieces) addPrimitive(piece.name, piece.primitive, piece.matrix, overlays.get(piece));

  const document = new Document();
  const buffer = document.createBuffer();
  const accessor = (type, array) => document.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const mesh = document.createMesh('map');
  const strengths = document.createExtension(KHRMaterialsEmissiveStrength);
  const textures = new Map();
  let triangles = 0;
  const textureOf = async (id, encode) => {
    if (!textures.has(id)) textures.set(id, document.createTexture().setMimeType('image/webp').setImage(await encode()));
    return textures.get(id);
  };
  const add = (file, size, keepAlpha, grade) => textureOf(file + JSON.stringify(grade), () => webp(file, size, keepAlpha, 80, grade));
  for (const group of groups.values()) {
    if (!group.vertexCount) continue;
    const { name, texture, normalMap, alpha, tint, paintMask, twoSided, additive, glass, glow, window, veil, fade } = group.material;
    let { grade } = group.material;
    const material = document.createMaterial(name).setMetallicFactor(0).setRoughnessFactor(1).setBaseColorFactor([...tint, 1])
      .setAlphaMode(alpha).setDoubleSided(!!(twoSided || veil));
    const indexArray = new Uint32Array(group.indices.reduce((sum, part) => sum + part.length, 0));
    group.indices.reduce((offset, part) => (indexArray.set(part, offset), offset + part.length), 0);
    triangles += indexArray.length / 3;
    const primitive = document.createPrimitive()
      .setMaterial(material)
      .setAttribute('POSITION', accessor('VEC3', new Float32Array(group.positions)))
      .setAttribute('NORMAL', accessor('VEC3', new Float32Array(group.normals)))
      .setIndices(accessor('SCALAR', indexArray));
    const glows = group.colors.some((c, i) => i % 4 === 3 && (fade ? c < 0.998 : c > 0));
    const painted = group.colors.some((c, i) => i % 4 < 3 && Math.abs(c - 1) > 0.002);
    if (glows) primitive.setAttribute('COLOR_0', accessor('VEC4', new Float32Array(group.colors)));
    else if (painted) primitive.setAttribute('COLOR_0', accessor('VEC3', new Float32Array(group.colors.filter((_, i) => i % 4 < 3))));
    const masked = !!(painted && paintMask && texture);
    if (masked) grade = { ...grade, mask: paintMask, keepMask: true };
    if (window) {
      // Core glTF has no slots for these; the viewer knows what they hold.
      const layerTexture = ({ color, alpha: light, grade }) => textureOf(JSON.stringify([color, light, grade]), async () => {
        const flat = Array.isArray(color);
        const { width, height } = flat && typeof light === 'string' ? await sharp(light).metadata() : { width: 1, height: 1 };
        const background = flat && Object.fromEntries(['r', 'g', 'b'].map((c, k) => [c, Math.round(color[k] * 255)]));
        return webp(flat ? { create: { width, height, channels: 3, background } } : color, MAP_TEXTURE, false, 80, { ...grade, mask: { source: light }, keepMask: true });
      });
      material.setBaseColorTexture(await layerTexture(window.pane))
        .setMetallicRoughnessTexture(await layerTexture(window.behind[0]))
        .setEmissiveTexture(await layerTexture(window.behind[1]))
        .setOcclusionTexture(await layerTexture({ color: [1, 1, 1], alpha: window.mask }));
    } else if (veil) {
      material.setBaseColorTexture(await textureOf(veil.masks.join(), async () => {
        const { width, height } = await sharp(veil.masks[0]).metadata();
        const planes = await Promise.all(veil.masks.map((mask) => plane(mask, { width, height })));
        const data = Uint8Array.from({ length: width * height * 3 }, (_, i) => planes[i % 3][Math.floor(i / 3)]);
        return new Uint8Array(await sharp(data, { raw: { width, height, channels: 3 } }).webp({ lossless: true }).toBuffer());
      }));
    } else if (texture) material.setBaseColorTexture(await add(texture, MAP_TEXTURE, alpha !== 'OPAQUE', grade));
    if (normalMap) material.setNormalTexture(await add(normalMap, 512, false));
    if (glow) {
      material.setEmissiveFactor(glow.color).setExtension('KHR_materials_emissive_strength', strengths.createEmissiveStrength().setEmissiveStrength(glow.brightness));
      if (glow.texture) {
        material.setEmissiveTexture(await add(glow.texture, 1024, false, { linear: true }));
        material.getEmissiveTextureInfo().setTexCoord(glow.secondUv ? 1 : 0);
      }
    }
    material.setExtras({
      ...(additive && { additive }), ...(glass && { glass }), ...(glow?.tinted && { tintedGlow: glow.layered ? 'layer' : true }), ...(masked && { paintMask: true }),
      ...(glows && fade && { fadedGlow: true }), ...(glow?.texture && glow.scroll && { glowScroll: glow.scroll }),
      ...(window && { window: { paint: window.paint, layers: window.layers } }), ...(veil && { veil: { ...veil, masks: undefined } }),
    });
    if (texture || glow?.texture || window || veil) primitive.setAttribute('TEXCOORD_0', accessor('VEC2', new Float32Array(group.uvs)));
    if (usesSecondUv(group.material)) primitive.setAttribute('TEXCOORD_1', accessor('VEC2', new Float32Array(group.secondUvs)));
    // Zero where the lightmap has nothing.
    if (group.lights.some(Boolean)) primitive.setAttribute('_LIGHT', accessor('VEC2', new Float32Array(group.lights)));
    mesh.addPrimitive(primitive);
  }
  document.createScene().addChild(document.createNode('map').setMesh(mesh));
  document.createExtension(KHRDracoMeshCompression).setRequired(true);
  document.createExtension(EXTTextureWebP).setRequired(true);
  // Tiling UVs span many repeats, and parts of the lightmap are one texel wide, so they need more bits than the default.
  await document.transform(weld(), draco({ quantizePosition: 16, quantizeNormal: 8, quantizeColor: 8, quantizeTexcoord: 14, quantizeGeneric: 16 }));

  const io = new NodeIO()
    .registerExtensions([KHRDracoMeshCompression, EXTTextureWebP, KHRMaterialsEmissiveStrength])
    .registerDependencies({ 'draco3d.encoder': await draco3d.createEncoderModule() });
  mkdirSync(output, { recursive: true });
  for (const name of readdirSync(output)) if (/^map(-\d+)?\.glb$/.test(name)) rmSync(join(output, name));
  const parts = await splitMap(Buffer.from(await io.writeBinary(document)));
  parts.forEach((part, i) => {
    writeFileSync(join(output, `map-${i + 1}.glb`), part);
    console.log(`Wrote map-${i + 1}.glb (${(part.length / 2 ** 20).toFixed(1)} MiB)`);
  });
  console.log(`${triangles} triangles, ${textures.size} textures`);
}

// What the game's camera traces against, by the interaction layers of its trace filter in client.dll.
const STOPS_CAMERA = ['solid', 'window', 'Citadel_BlockCamera'];
const PASSES_CAMERA = ['Citadel_Camera_Can_Pass_Through', 'Citadel_Skyclip'];
// Side of the tiles the viewer indexes one at a time, in Source units.
const SOLID_TILE = 3000;

const moved = (points, matrix) => new BufferAttribute(Float32Array.from(points), 3).applyMatrix4(matrix).array;

/** The shapes of a model's collision that matter to the camera. It passes through those of `kind` 'open '. */
async function readCollision(input, model) {
  // Printed, the block is longer than the longest string.
  const cli = spawn(options.cli, ['--input', input, '--vpk_filepath', `${model}_c`, '--block', 'PHYS'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const closed = new Promise((done, fail) => cli.on('error', fail).on('close', done));

  const shapes = [], layers = [], bones = [];
  let key = '', attribute = 0, part = -1, blob, blobs = {};
  const shape = (points, corners) => shapes.push({ attribute, part, points, corners });
  const floats = (bytes) => new Float32Array(Uint8Array.from(bytes).buffer);
  function read(name, bytes) {
    blobs[name] = bytes;
    if (name === 'm_Faces') {
      // Four bytes for each half edge: the next one around its face, its twin, the corner it starts from and its face.
      const edges = blobs.m_Edges;
      const corners = [];
      for (const first of bytes) {
        for (let edge = edges[first * 4]; edges[edge * 4] !== first; edge = edges[edge * 4]) {
          corners.push(...[first, edge, edges[edge * 4]].map((e) => edges[e * 4 + 2]));
        }
      }
      shape(floats(blobs.m_VertexPositions), corners);
    } else if (blobs.m_Triangles && blobs.m_Vertices) {
      shape(floats(blobs.m_Vertices), new Uint32Array(Uint8Array.from(blobs.m_Triangles).buffer));
    } else return;
    blobs = {};
  }
  let ends = [];
  for await (const line of createInterface({ input: cli.stdout })) {
    const text = line.trim();
    if (blob) {
      if (text[0] === ']') {
        read(key, Buffer.from(blob.join('').replaceAll(' ', ''), 'hex'));
        blob = undefined;
      } else blob.push(text);
      continue;
    }
    const [, name, value] = text.match(/^(\w+) = ?(.*)$/) ?? [];
    if (name) key = name;
    if ((value ?? text) === '#[') blob = [];
    else if (value?.startsWith('#[')) read(key, Buffer.from(value.slice(2, -1).replaceAll(' ', ''), 'hex'));
    else if (name === 'm_rnShape') part++;
    else if (key === 'm_bindPose' && !name) bones.push(...numbers(text));
    else if (name === 'm_nCollisionAttributeIndex') attribute = Number(value);
    else if (name === 'm_InteractAsStrings') layers.push([]);
    else if (key === 'm_InteractAsStrings' && text[0] === '"') layers.at(-1).push(text.split('"')[1]);
    else if (key === 'm_vCenter' && !name && text.length > 2) ends.push(new Vector3(...text.replace(/[[\]]/g, '').split(',').map(Number)));
    else if (name === 'm_flRadius' && ends.length === 2) {
      const [from, to] = ends;
      const axis = to.clone().sub(from);
      const capsule = new CapsuleGeometry(Number(value), axis.length(), 4, 12)
        .applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis.normalize()))
        .applyMatrix4(new Matrix4().setPosition(from.add(to).multiplyScalar(0.5)));
      shape(capsule.attributes.position.array, capsule.index.array);
      ends = [];
    }
  }
  const status = await closed;
  if (status !== 0) throw new Error(`${options.cli} failed with exit code ${status}.`);

  // Without layers of its own a shape is plainly solid.
  const kinds = layers.map((own) => own.includes('Citadel_Camera_Can_Pass_Through') ? 'open '
    : (!own.length || own.some((layer) => STOPS_CAMERA.includes(layer))) && !own.some((layer) => PASSES_CAMERA.includes(layer)) ? '' : null);
  return shapes.filter(({ attribute }) => kinds[attribute] != null).map(({ attribute, part, points, corners }) => {
    const bone = bones.slice(part * 12, part * 12 + 12);
    return { kind: kinds[attribute], corners, points: bone.length ? moved(points, new Matrix4().set(...bone, 0, 0, 0, 1)) : points };
  });
}

const numbers = (text) => (text.match(/-?[\d.]+(?:e[-+]?\d+)?/g) ?? []).map(Number);

/** The map's entities, as functions that read a property. */
function mapEntities() {
  const text = runCli(['--input', mapPackage, '--vpk_filepath', `maps/${options.map}/entities/default_ents.vents_c`, '--block', 'DATA'], { quiet: true });
  return text.split(/^\s*values =\s*$/m).slice(1).map((body) => (name) => body.match(new RegExp(`^\\s*${name} = (.*?)\\s*$`, 'm'))?.[1] ?? '');
}

/** The map's entities that are solid throughout a match: props, and brushes without a name by which to switch them off. */
function solidEntities() {
  return mapEntities().flatMap((read) => {
    const model = read('model').split('"')[1];
    const brush = read('classname') === '"func_brush"' && read('Solidity') !== '1' && read('targetname') === '""';
    if (!model || SKIP.test(model) || (read('solid') !== '6' && !brush)) return [];
    const [pitch, yaw, roll] = numbers(read('angles')).map((degrees) => (degrees * Math.PI) / 180);
    const turn = new Quaternion().setFromEuler(new Euler(roll, pitch, yaw, 'ZYX'));
    return { model, matrix: new Matrix4().compose(new Vector3(...numbers(read('origin'))), turn, new Vector3(...numbers(read('scales')))) };
  });
}

/** Exports public/game/solid.glb: what stops the game's camera, and what it passes through, which the game then thins out as drawn. */
async function exportSolid() {
  const shapes = await readCollision(mapPackage, `maps/${options.map}/world_physics.vmdl`);
  const models = new Map();
  for (const { model, matrix } of solidEntities()) {
    if (!models.has(model)) models.set(model, await readCollision(model.startsWith('maps/') ? mapPackage : assetPackage, model));
    for (const { kind, points, corners } of models.get(model)) shapes.push({ kind, points: moved(points, matrix), corners });
  }

  const tiles = new Map();
  for (const { kind, points, corners } of shapes) {
    // In one piece where it is small, for the viewer to tell what belongs to one prop.
    const whole = corners.length < 3000 && `${kind}${Math.floor(points[0] / SOLID_TILE)},${Math.floor(points[1] / SOLID_TILE)}`;
    for (let i = 0; i < corners.length; i += 3) {
      const triangle = [0, 1, 2].flatMap((k) => [...points.subarray(corners[i + k] * 3, corners[i + k] * 3 + 3)]);
      const [x, y, z] = triangle;
      if (Math.abs(x) > KEEP.x || Math.abs(y) > KEEP.y || z < KEEP.zMin || z > KEEP.zMax) continue;
      const tile = whole || `${kind}${Math.floor(x / SOLID_TILE)},${Math.floor(y / SOLID_TILE)}`;
      if (!tiles.has(tile)) tiles.set(tile, []);
      const positions = tiles.get(tile);
      for (const value of triangle) positions.push(value);
    }
  }

  const document = new Document();
  const buffer = document.createBuffer();
  const scene = document.createScene();
  let triangles = 0;
  for (const [name, positions] of tiles) {
    const accessor = document.createAccessor().setType('VEC3').setArray(Float32Array.from(positions)).setBuffer(buffer);
    scene.addChild(document.createNode(name).setMesh(document.createMesh(name).addPrimitive(document.createPrimitive().setAttribute('POSITION', accessor))));
    triangles += positions.length / 9;
  }
  document.createExtension(KHRDracoMeshCompression).setRequired(true);
  await document.transform(weld(), draco({ quantizePosition: 14 }));
  const io = new NodeIO()
    .registerExtensions([KHRDracoMeshCompression])
    .registerDependencies({ 'draco3d.encoder': await draco3d.createEncoderModule() });
  const file = join(output, 'solid.glb');
  await io.write(file, document);
  console.log(`Wrote ${file} (${shapes.length} shapes, ${triangles} triangles, ${tiles.size} tiles, ${(statSync(file).size / 2 ** 20).toFixed(1)} MiB)`);
}

function* heroModels(temp) {
  runCli(['--input', assetPackage, '--vpk_filepath', 'scripts/heroes.vdata_c', '--decompile', '--output', temp], { quiet: true });
  const heroes = readFileSync(join(temp, 'scripts', 'heroes.vdata'), 'utf8').split(/^\t(?=\w+ =\s*$)/m).map((body) => ({
    body,
    id: Number(body.match(/m_HeroID = (\d+)/)?.[1]),
    model: body.match(/m_strModelName = resource_name:"([^"]+)"/)?.[1],
    disabled: body.includes('m_bDisabled = true'),
  }));
  for (const { body, id, model, disabled } of heroes) {
    if (!id || !model) continue;
    // Test heroes stand in with the model of a real one.
    if (disabled && heroes.some((other) => !other.disabled && other.model === model)) continue;
    const name = HERO_NAMES[id] ?? `hero ${id}`;
    // Unfinished heroes use this stand-in; the viewer shows a capsule for them instead.
    if (model.includes('/gen_man/') || (options.hero && options.hero !== String(id))) continue;
    yield { id, model, name };
  }
}

/** The heroes, and the models that abilities put in their place, which go by the names of their files. */
function* bodyModels(temp) {
  yield* heroModels(temp);
  runCli(['--input', assetPackage, '--vpk_filepath', 'scripts/abilities.vdata_c,scripts/modifiers.vdata_c', '--decompile', '--output', temp], { quiet: true });
  const text = ['abilities', 'modifiers'].map((name) => readFileSync(join(temp, 'scripts', `${name}.vdata`), 'utf8')).join();
  for (const model of new Set([...text.matchAll(/\bm_ModelName = resource_name:"([^"]+)"/g)].map(([, path]) => path))) {
    const id = basename(model, '.vmdl');
    if (!options.hero || options.hero === id) yield { id, model, name: id };
  }
}

/** Exports public/game/heroes/<hero id>.glb: a textured, simplified model with the HERO_CLIPS; and the cubemap they all reflect. */
async function exportHeroes(temp) {
  const heroOutput = join(output, 'heroes');
  mkdirSync(heroOutput, { recursive: true });
  const cubemap = 'materials/dev/custom_cubemap_001.vtex_c';
  runCli(['--input', assetPackage, '--vpk_filepath', cubemap, '--output', temp], { quiet: true });
  writeFileSync(join(output, 'reflection.webp'), await packReflection(readFileSync(join(temp, cubemap))));
  for (const { id, model, name } of bodyModels(temp)) {
    await exportModel(temp, model, join(heroOutput, `${id}.glb`), name, HERO_OPTIONS);
  }
}

/** Exports public/game/moves/<hero id>.bin: the HERO_MOVES on a bare skeleton, as a gzipped GLB. */
async function exportMoves(temp) {
  const moveOutput = join(output, 'moves');
  mkdirSync(moveOutput, { recursive: true });
  await MeshoptEncoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const modelTemp = join(temp, 'model');
  const speeds = clipSpeeds();
  for (const { id, model, name } of bodyModels(temp)) {
    try {
      runCli(['--input', assetPackage, '--vpk_filepath', `${model}_c`, '--gltf_export_format', 'glb', '--gltf_export_animations', '--output', modelTemp], { quiet: true });
      const document = await io.read(join(modelTemp, model.replace(/\.vmdl$/, '.glb')));
      const missing = await slimMoves(document, speeds);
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

/** The DATA of compiled files, by path without the _c. */
function readData(paths, block = 'DATA') {
  const text = runCli(['--input', assetPackage, '--vpk_filepath', paths.map((path) => `${path}_c`).join(','), '--block', block], { quiet: true });
  return new Map(text.split(/^(?=\[\d+\/\d+\] )/m).flatMap((body) => {
    const path = body.match(/^\[\d+\/\d+\] (.+)_c\r?$/m)?.[1];
    return path ? [[path, body]] : [];
  }));
}

const names = (text, key) => [...(text.match(new RegExp(`\\b${key} =\\s*\\[([^\\]]*)\\]`))?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((match) => match[1]);

const WORD = (1n << 64n) - 1n;
function mix(id) {
  id = ((id ^ (id >> 33n)) * 0xff51afd7ed558ccdn) & WORD;
  id = ((id ^ (id >> 33n)) * 0xc4ceb9fe1a85ec53n) & WORD;
  return Number((id ^ (id >> 33n)) & 0xffffffffn);
}

/**
 * The game numbers the clips of an animation graph by their place in a hash table of its resources.
 * Returns those resources in that order, and the skeleton they move.
 */
function graphClips(root) {
  const graphs = new Map(), ids = new Map();
  for (let level = [root]; level.length;) {
    for (const [path, body] of readData(level, 'RERL,DATA')) {
      for (const [, id, name] of body.matchAll(/^\t([0-9A-F]{16})\s+(.+?)\s*$/gm)) ids.set(name, mix(BigInt(`0x${id}`)));
      graphs.set(path, { resources: names(body, 'm_resources'), skeleton: body.match(/\bm_skeleton = resource:"([^"]+)"/)?.[1] });
    }
    const missing = level.filter((path) => !graphs.has(path));
    if (missing.length) throw new Error(`No ${missing.join(', ')}.`);
    level = [...new Set(level.flatMap((path) => graphs.get(path).resources))].filter((path) => path.includes('.vnmgraph') && !graphs.has(path));
  }

  let slots = new Array(4), count = 0;
  const seen = new Set();
  const insert = (path) => {
    const slot = ids.get(path) & (slots.length - 1);
    let free = slot;
    while (slots[free]) free = (free + 1) % slots.length;
    slots[free] = slots[slot];
    slots[slot] = path;
  };
  const visit = (graph) => {
    for (const path of graphs.get(graph).resources) {
      if (!seen.has(path)) {
        seen.add(path);
        if (++count > slots.length * 0.75) {
          const old = slots.filter(Boolean).reverse();
          slots = new Array(slots.length * 2);
          old.forEach(insert);
        }
        insert(path);
      }
      if (graphs.has(path)) visit(path);
    }
  };
  visit(root);
  return { clips: slots.filter(Boolean), skeleton: graphs.get(root).skeleton };
}

/**
 * The weight of every bone in a mask that lists some of them, filled in the order of the engine: bones below a listed one
 * follow it, bones between two are spread evenly, and the rest stay out. A mask without a list takes the whole body.
 */
function maskWeights(listed, parents) {
  if (!listed.size) return parents.map(() => 1);
  const weights = parents.map((_, bone) => listed.get(bone));
  for (let bone = parents.length - 1; bone > 0; bone--) {
    const weight = weights[bone];
    if (weight !== undefined && weights[parents[bone]] !== undefined) continue;
    const chain = [];
    let above = parents[bone];
    for (; above >= 0 && !listed.has(above); above = parents[above]) chain.push(above);
    const end = listed.get(above) ?? 0;
    if (weight === undefined) for (const joint of [bone, ...chain]) weights[joint] = end;
    else chain.forEach((joint, i) => { weights[joint] = above < 0 ? 0 : weight + (end - weight) * (i + 1) / (chain.length + 1); });
  }
  weights[0] ??= 0;
  return weights;
}

/** Turns Source axes into glTF axes. */
const AXES = [-0.5, -0.5, -0.5, 0.5];
const HELPERS = /target|offset|follow|attach|^weapon_?hand_/i;

/** The rotations and translations of some bones of a clip in every frame, from the packed numbers of the game. */
function clipKeys(data, bones) {
  const words = Buffer.from(data.match(/m_compressedPoseData =\s*#\[([^\]]*)\]/)[1].replace(/\s/g, ''), 'hex');
  const frames = data.match(/m_compressedPoseOffsets =\s*\[([^\]]*)\]/)[1].match(/\d+/g).map(Number);
  const settings = data.slice(data.indexOf('m_trackCompressionSettings ='), data.indexOf('m_compressedPoseOffsets ='));
  const keys = new Map();
  let next = 0;
  settings.split('m_translationRangeX =').slice(1).forEach((track, bone) => {
    const [turns, moves, scales] = ['Rotation', 'Translation', 'Scale'].map((name) => !track.includes(`m_bIs${name}Static = true`));
    const turn = next, move = turn + turns * 3;
    next = move + moves * 3 + scales;
    if (!bones.has(bone)) return;
    const ranges = [...track.matchAll(/m_flRangeStart = (\S+)\s+m_flRangeLength = (\S+)/g)].slice(0, 3).map((range) => range.slice(1).map(Number));
    const constant = track.match(/m_constantRotation =\s*\[([^\]]*)\]/)[1].split(',').map(Number);
    keys.set(bone, frames.map((frame) => {
      const word = (i) => words.readUInt16LE((frame + i) * 2);
      const translation = ranges.map(([start, length], i) => 0.0254 * (moves ? start + word(move + i) / 65535 * length : start));
      if (!turns) return { rotation: constant, translation };
      // Three components in 15 bits. The top bits say which one, the largest, is left out.
      const packed = [word(turn), word(turn + 1), word(turn + 2)];
      const rotation = packed.map((value) => ((value & 0x7fff) / 0x7fff - 0.5) * Math.SQRT2);
      rotation.splice((packed[0] >> 15) * 2 + (packed[1] >> 15), 0, Math.sqrt(Math.max(0, 1 - Math.hypot(...rotation) ** 2)));
      return { rotation, translation };
    }));
  });
  return keys;
}

/** Adds the bones that only the skeleton of the clips has, and moves the ones that hands, feet and props are tied to. */
function addHelpers(document, { bones, parents, rig, clips, data }) {
  const root = document.getRoot();
  const present = new Set(root.listNodes().map((node) => node.getName()));
  const poses = [...rig.match(/\bm_parentSpaceReferencePose =([\s\S]*?)\bm_modelSpaceReferencePose/)[1].matchAll(/\[([^[\]]+)\]/g)].map((pose) => pose[1].split(',').slice(0, 8).map(Number));
  const place = (bone, translation) => (parents[bone] ? translation : rotate(AXES, translation));
  const nodes = new Map(bones.flatMap((name, bone) => {
    if (present.has(name)) return [];
    const [x, y, z, , ...rotation] = poses[bone];
    return [[bone, document.createNode(name).setTranslation(place(bone, [x, y, z].map((v) => v * 0.0254))).setRotation(parents[bone] ? rotation : multiply(AXES, rotation))]];
  }));
  const helpers = new Set([...nodes.keys()].filter((bone) => HELPERS.test(bones[bone])));
  if (!helpers.size) return;
  const animations = new Map(root.listAnimations().map((animation) => [animation.getName(), animation]));
  const accessor = (type, values) => document.createAccessor().setType(type).setArray(new Float32Array(values)).setBuffer(root.listBuffers()[0]);
  clips.forEach((clip, i) => {
    const animation = clip && animations.get(clip[0]);
    if (!animation) return;
    const [, seconds, additive] = clip;
    for (const [bone, frames] of clipKeys(data[i], helpers)) {
      const node = nodes.get(bone);
      const times = accessor('SCALAR', frames.map((_, frame) => frame / Math.max(1, frames.length - 1) * seconds));
      const turned = !parents[bone] && !additive;
      for (const [path, type, values, still] of [
        ['translation', 'VEC3', frames.map(({ translation }) => place(bone, translation)), additive ? [0, 0, 0] : node.getTranslation()],
        ['rotation', 'VEC4', frames.map(({ rotation }) => (turned ? multiply(AXES, rotation) : rotation)), additive ? [0, 0, 0, 1] : node.getRotation()],
      ]) {
        const holds = path === 'rotation' ? (value) => Math.abs(value.reduce((sum, v, k) => sum + v * still[k], 0)) > 1 - 1e-6
          : (value) => value.every((v, k) => Math.abs(v - still[k]) < 1e-3);
        if (values.every(holds)) continue;
        const sampler = document.createAnimationSampler().setInput(times).setOutput(accessor(type, values.flat())).setInterpolation('LINEAR');
        animation.addSampler(sampler).addChannel(document.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(sampler));
      }
    }
  });
}

/**
 * A hero's clips for src/animation/library.ts, gzipped: a JSON header, the rest pose, then the tracks, their key times
 * as fractions of the clip, and their values in 1/4096 as differences between keys, with the low and high bytes apart.
 */
function packClips(document, { clips, bones, parents, masks }) {
  const nodes = new Map(document.getRoot().listNodes().map((node) => [node.getName(), node]));
  const rest = new Float32Array(bones.flatMap((bone) => {
    const node = nodes.get(bone);
    return node ? [...node.getTranslation(), ...node.getRotation(), ...node.getScale()] : [0, 0, 0, 0, 0, 0, 1, 1, 1, 1];
  }));
  const animations = new Map(document.getRoot().listAnimations().map((animation) => [animation.getName(), animation]));
  const tracks = [], times = [], values = [];
  const table = clips.map((clip) => {
    if (!clip) return null;
    const [name, seconds, additive] = clip;
    const channels = (animations.get(name)?.listChannels() ?? []).filter((channel) => bones.includes(channel.getTargetNode().getName()));
    for (const channel of channels) {
      const path = ['translation', 'rotation', 'scale'].indexOf(channel.getTargetPath());
      const input = channel.getSampler().getInput().getArray(), output = channel.getSampler().getOutput().getArray();
      const size = path === 1 ? 4 : 3;
      tracks.push(bones.indexOf(channel.getTargetNode().getName()), input.length * 4 + path);
      for (const time of input) times.push(Math.round(65535 * Math.min(1, time / seconds)));
      for (let k = 0; k < size; k++) {
        let previous = 0;
        for (let i = k; i < output.length; i += size) {
          const value = Math.max(-32767, Math.min(32767, Math.round(output[i] * 4096)));
          values.push(value - previous);
          previous = value;
        }
      }
    }
    return [name, seconds, additive, channels.length];
  });
  const json = Buffer.from(JSON.stringify({ clips: table, bones, parents, masks, tracks: tracks.length, times: times.length, values: values.length }));
  const header = Buffer.alloc(4 + Math.ceil(json.length / 4) * 4, ' ');
  header.writeUInt32LE(header.length - 4);
  json.copy(header, 4);
  // Small differences of either sign become small numbers.
  const folded = values.map((value) => { const wrapped = (value << 16) >> 16; return (wrapped << 1) ^ (wrapped >> 31); });
  const split = (list) => Buffer.concat([Buffer.from(list), Buffer.from(list.map((value) => value >> 8))]);
  return gzipSync(Buffer.concat([header, Buffer.from(rest.buffer), split(tracks), split(times), split(folded)]), { level: 9 });
}

/**
 * Exports public/game/clips/<hero id>.bin: every clip of a hero's animation graph, with the bones and bone masks,
 * in the order in which a replay's recorded animation tasks number them.
 */
async function exportClips(temp) {
  const clipOutput = join(output, 'clips');
  mkdirSync(clipOutput, { recursive: true });
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const modelTemp = join(temp, 'model');
  const sizesFile = resolve(import.meta.dirname, '../src/replay/recipeSizes.json');
  const sizes = existsSync(sizesFile) ? JSON.parse(readFileSync(sizesFile, 'utf8')) : {};
  const bodiesFile = resolve(import.meta.dirname, '../src/replay/bodies.json');
  const bodies = options.hero && existsSync(bodiesFile) ? JSON.parse(readFileSync(bodiesFile, 'utf8')) : {};
  for (const { id, model, name } of bodyModels(temp)) {
    bodies[resourceId(model)] = String(id);
    try {
      const graph = readData([model]).get(model)?.match(/m_sIdentifier = ""\s+m_hGraph = resource:"([^"]+)"/)?.[1];
      if (!graph) throw new Error('No animation graph.');
      const { clips: resources, skeleton } = graphClips(graph);
      const rig = readData([skeleton]).get(skeleton);
      const skeletonBones = names(rig, 'm_boneIDs');
      const parents = rig.match(/\bm_parentIndices =\s*\[([^\]]*)\]/)[1].split(',').map(Number);
      const masks = rig.slice(rig.indexOf('m_maskDefinitions')).split('m_ID = ').slice(1).map((mask) => {
        const weights = mask.match(/m_weights =\s*\[([^\]]*)\]/)[1].split(',').map(Number);
        const listed = new Map(names(mask, 'm_boneIDs').map((bone, i) => [skeletonBones.indexOf(bone), weights[i]]).filter(([bone]) => bone >= 0));
        return [mask.match(/^"(.*)"/)[1], Object.fromEntries(maskWeights(listed, parents).flatMap((weight, i) => (weight ? [[i, Number(weight.toFixed(3))]] : [])))];
      });
      const paths = resources.filter((path) => path.endsWith('.vnmclip'));
      const headers = readData(paths);
      const clips = resources.map((path) => {
        const header = headers.get(path);
        // A child graph takes a number of its own.
        return header ? [basename(path, '.vnmclip'), Number(header.match(/\bm_flDuration = ([\d.]+)/)[1]), Number(/\bm_bIsAdditive = true/.test(header))] : null;
      });
      runCli(['--input', assetPackage, '--vpk_filepath', `${model}_c`, '--gltf_export_format', 'glb',
        '--gltf_animation_list', paths.map((path) => path.replace('.vnmclip', '')).join(','), '--output', modelTemp], { quiet: true });
      const document = await io.read(join(modelTemp, model.replace(/\.vmdl$/, '.glb')));
      const chosen = new Map(resources.map((path, i) => [path.replace('.vnmclip', ''), clips[i]]));
      for (const animation of document.getRoot().listAnimations()) {
        const [clip, , additive] = chosen.get(animation.getName()) ?? [];
        slimClip(document, animation, !!clip, !!additive, CLIP_SKIP);
        animation.setName(clip ?? '');
      }
      // The game does not tell upper from lower case in the names of bones.
      const spelling = new Map(document.getRoot().listNodes().map((node) => [node.getName().toLowerCase(), node.getName()]));
      const bones = skeletonBones.map((bone) => (skeletonBones.includes(spelling.get(bone.toLowerCase())) ? bone : spelling.get(bone.toLowerCase()) ?? bone));
      addHelpers(document, { bones, parents, rig, clips, data: resources.map((path) => headers.get(path)) });
      await document.transform(resample({ tolerance: 5e-4 }));
      const file = join(clipOutput, `${id}.bin`);
      writeFileSync(file, packClips(document, { clips, bones, parents, masks }));
      sizes[id] = [clips.length, bones.length, masks.length];
      const exported = new Set(document.getRoot().listAnimations().map((animation) => animation.getName()));
      const missing = clips.flatMap((clip) => (clip && !exported.has(clip[0]) ? [clip[0]] : []));
      console.log(`Wrote ${file} (${name}, ${paths.length} clips, ${(statSync(file).size / 1024).toFixed(0)} KiB${missing.length ? `, without ${missing.join(', ')}` : ''})`);
    } catch (error) {
      console.warn(`Skipped the clips of ${name}: ${error.message}`);
    } finally {
      rmSync(modelTemp, { recursive: true, force: true });
    }
  }
  writeFileSync(sizesFile, JSON.stringify(sizes) + '\r\n');
  writeFileSync(bodiesFile, JSON.stringify(bodies) + '\r\n');
}

/**
 * Writes src/viewer/cameras.json: where each hero's model puts the camera, by hero id. Heights of the point it turns
 * around, standing and crouching; then for the usual, closest and aiming views how far right of that point it stays,
 * and how far behind it looking straight up, level and straight down; and the place on the back that a body is watched by.
 */
/** Exports public/game/ragdolls/<hero id>.json: the bodies and joints that the game drops a dead hero as, in the space of their bones. */
function exportRagdolls(temp) {
  const ragdollOutput = join(output, 'ragdolls');
  mkdirSync(ragdollOutput, { recursive: true });
  const surfaces = runCli(['--input', assetPackage, '--vpk_filepath', 'surfaceproperties/surfaceproperties.vsurf_c', '--block', 'DATA'], { quiet: true });
  const densities = new Map(surfaces.split('surfacePropertyName').flatMap((body) => {
    const density = body.match(/density = ([\d.]+)/), hash = body.match(/m_nameHash = (\d+)/);
    return density && hash ? [[Number(hash[1]), Number(density[1])]] : [];
  }));
  for (const { id, model, name } of heroModels(temp)) {
    try {
      const text = runCli(['--input', assetPackage, '--vpk_filepath', `${model}_c`, '--block', 'PHYS'], { quiet: true });
      const root = names(readData([model]).get(model), 'm_boneName')[0];
      const file = join(ragdollOutput, `${id}.json`);
      const ragdoll = packRagdoll(parseKv3(text.slice(text.indexOf('<!-- kv3')).replace(/#\[([^\]]*)\]/g, '"$1"')), root, densities);
      writeFileSync(file, JSON.stringify(ragdoll));
      console.log(`Wrote ${file} (${name}, ${ragdoll.parts.length} bodies, ${ragdoll.joints.length} joints)`);
    } catch (error) {
      console.warn(`Skipped the ragdoll of ${name}: ${error.message}`);
    }
  }
}

const INCH = 0.0254;
// The hulls are guns and props, which lie on a few of their corners.
const HULL_CORNERS = 14;

function packRagdoll({ m_boneNames: bones, m_bindPose, m_parts, m_joints, m_surfacePropertyHashes }, root, densities) {
  const round = (value) => Number(value.toPrecision(5));
  const parts = m_parts.map(({ m_rnShape, m_flMass }, i) => {
    const pieces = [];
    const density = ({ m_nSurfacePropertyIndex: k }) => (densities.get(m_surfacePropertyHashes[k]) ?? 2000) * INCH ** 3;
    const capsules = [...m_rnShape.m_capsules.map((shape) => ({ shape, ends: shape.m_Capsule.m_vCenter, radius: shape.m_Capsule.m_flRadius })),
      ...m_rnShape.m_spheres.map((shape) => ({ shape, ends: [shape.m_Sphere.m_vCenter, shape.m_Sphere.m_vCenter], radius: shape.m_Sphere.m_flRadius }))];
    for (const { shape, ends, radius: r } of capsules) {
      const [a, b] = ends.map((end) => new Vector3(...end));
      const way = b.clone().sub(a);
      const h = way.length();
      if (h) way.divideScalar(h);
      const tube = density(shape) * Math.PI * r * r * h, caps = density(shape) * Math.PI * r ** 3 * 4 / 3;
      const along = tube * r * r / 2 + caps * r * r * 2 / 5;
      const across = tube * (r * r / 4 + h * h / 12) + caps * (r * r * 2 / 5 + h * h / 4 + h * r * 3 / 8);
      const inertia = (j, k) => (j === k ? across : 0) + (along - across) * way.getComponent(j) * way.getComponent(k);
      pieces.push({ mass: tube + caps, center: a.add(b).multiplyScalar(0.5), inertia });
    }
    const hulls = m_rnShape.m_hulls.map((shape) => {
      const { m_MassProperties: rows, m_flVolume, m_VertexPositions } = shape.m_Hull;
      pieces.push({ mass: density(shape) * m_flVolume, center: new Vector3(rows[3], rows[7], rows[11]), inertia: (j, k) => density(shape) * rows[j * 4 + k] });
      const corners = new Float32Array(Uint8Array.from(Buffer.from(m_VertexPositions.replace(/\s/g, ''), 'hex')).buffer);
      return spread(corners, HULL_CORNERS).map(round);
    });
    const volume = pieces.reduce((sum, { mass }) => sum + mass, 0);
    const center = pieces.reduce((sum, piece) => sum.addScaledVector(piece.center, piece.mass / volume), new Vector3());
    // Those without a shape weigh as much as the game makes them.
    const mass = m_flMass || volume || 500;
    const inertia = [[0, 0], [1, 1], [2, 2], [0, 1], [0, 2], [1, 2]].map(([j, k]) => pieces.reduce((sum, piece) => {
      const away = piece.center.clone().sub(center);
      return sum + piece.inertia(j, k) + piece.mass * ((j === k ? away.lengthSq() : 0) - away.getComponent(j) * away.getComponent(k));
    }, 0) * mass / volume);
    return { bone: bones[i], mass, center: center.toArray(), inertia, hulls,
      capsules: capsules.map(({ ends: [a, b], radius }) => [...a, ...b, radius].map(round)) };
  });
  const joints = m_joints.map((joint) => {
    const { m_nType: type, m_nBody1: a, m_nBody2: b, m_Frame1, m_Frame2, m_flFriction, m_SwingLimit, m_TwistLimit } = joint;
    if (![3, 4, 6].includes(type)) throw new Error(`it has a joint of type ${type}`);
    const [from, to] = [m_Frame1, m_Frame2].map((frame) => frame.flat()).map(([x, y, z, , ...turn]) => [x, y, z, ...turn].map(round));
    const { mass, center, inertia } = parts[b];
    const reach = Math.max(Math.sqrt((inertia[0] + inertia[1] + inertia[2]) / 3 / mass), Math.hypot(...center.map((value, k) => value - to[k])));
    return { a, b, from, to, swing: type === 4 ? round(m_SwingLimit.m_flMax) : undefined,
      twist: type === 6 ? undefined : [m_TwistLimit.m_flMin, m_TwistLimit.m_flMax].map(round), drag: round(m_flFriction * mass * reach) };
  });
  const rest = parts.map(({ capsules }, i) => {
    const pose = new Matrix4().set(...m_bindPose[i].flat(), 0, 0, 0, 1);
    return capsules.map((values) => ({ a: new Vector3(...values).applyMatrix4(pose), b: new Vector3(...values.slice(3)).applyMatrix4(pose), radius: values[6] }));
  });
  const meet = (one, two) => rest[one].some(({ a, b, radius }) => rest[two].some((other) => {
    const { x, y, z } = nearestOnSegments(...a, ...b.clone().sub(a), ...other.a, ...other.b.clone().sub(other.a));
    return Math.hypot(x, y, z) < radius + other.radius;
  }));
  const total = parts.reduce((sum, { mass }) => sum + mass, 0);
  // A body without a shape is only there for the game to push.
  const solid = parts.filter(({ capsules, hulls }) => capsules.length || hulls.length);
  const pushed = parts.findIndex(({ bone }) => bone === root);
  return {
    mass: round(total), pushed: pushed < 0 ? undefined : solid.indexOf(parts[pushed]),
    parts: solid.map(({ mass, center, inertia, hulls, ...part }) => ({
      ...part, mass: round(mass), center: center.map(round), inertia: inertia.map(round), hulls: hulls.length ? hulls : undefined,
    })),
    joints: joints.map(({ a, b, ...joint }) => ({ a: solid.indexOf(parts[a]), b: solid.indexOf(parts[b]), ...joint })),
    overlaps: solid.flatMap((one, a) => solid.flatMap((two, b) => b > a && meet(parts.indexOf(one), parts.indexOf(two)) ? [[a, b]] : [])),
  };
}

/** Up to `count` corners of a hull that reach the farthest apart. */
function spread(corners, count) {
  const points = Array.from({ length: corners.length / 3 }, (_, i) => new Vector3().fromArray(corners, i * 3));
  const middle = points.reduce((sum, point) => sum.addScaledVector(point, 1 / points.length), new Vector3());
  const kept = [];
  let gaps = points.map((point) => point.distanceTo(middle));
  while (kept.length < Math.min(count, points.length)) {
    const next = gaps.indexOf(Math.max(...gaps));
    if (!gaps[next]) break;
    gaps = kept.length ? gaps : points.map(() => Infinity);
    kept.push(points[next]);
    gaps = points.map((point, i) => Math.min(gaps[i], point.distanceTo(points[next])));
  }
  return kept.flatMap((point) => point.toArray());
}

function exportCameras(temp) {
  const file = resolve(import.meta.dirname, '../src/viewer/cameras.json');
  const cameras = options.hero && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  for (const { id, model, name } of bodyModels(temp)) {
    try {
      cameras[id] = heroCamera(runCli(['--input', assetPackage, '--vpk_filepath', `${model}_c`, '--block', 'MDAT'], { quiet: true }));
    } catch (error) {
      console.warn(`Skipped the camera of ${name}: ${error.message}`);
    }
  }
  writeFileSync(file, JSON.stringify(cameras) + '\r\n');
  console.log(`Wrote ${file} (${Object.keys(cameras).length} heroes)`);
}

function heroCamera(text) {
  const attachment = (key) => {
    const body = text.split(`key = "${key}"`, 2)[1];
    if (!body) return null;
    const row = (field) => body.match(new RegExp(`${field} =\\s*\\[\\s*\\[([^\\]]+)`))[1].split(',').map(Number);
    return { bone: body.match(/m_influenceNames =\s*\[\s*"([^"]*)"/)[1], turn: row('m_vInfluenceRotations'), at: row('m_vInfluenceOffsets') };
  };
  const [standing, crouching, idol] = ['standing_pivot', 'crouching_pivot', 'idol'].map(attachment);
  if (!standing || !crouching) throw new Error('it has no camera pivots');
  const round = (value) => Math.round(value * 100) / 100;
  const view = (key) => {
    const poses = ['00', '01', '02'].map((pose) => attachment(`${key}_${pose}`)).filter(Boolean).map(({ turn, at }) => {
      const [forward, left] = rotate(conjugate(turn), at.map((value, k) => value - standing.at[k]));
      return { up: Math.round(rotate(turn, [1, 0, 0])[2]), back: -forward, right: -left };
    });
    if (!poses.length) throw new Error(`it has no ${key} pose`);
    const back = (up) => (poses.find((pose) => pose.up === up) ?? poses.find((pose) => !pose.up)).back;
    return [poses.reduce((sum, { right }) => sum + right, 0) / poses.length, back(1), back(0), back(-1)].map(round);
  };
  return { pivot: [standing.at[2], crouching.at[2]].map(round), far: view('far'), near: view('near'), aim: view('gunaim'),
    body: idol ? [idol.bone, ...idol.at.map(round)] : undefined };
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
      .map((event) => ({ time: duration * Number(event.match(/m_flStartTime =\s*\{\s*m_flValue = ([\d.]+)/)?.[1]), open: /m_rule = "?AllowTransition/.test(event) }))
      // Markers at the start let another move interrupt the opening, or the boosted loop follow the start of a zipline.
      // An open one on a slide lets a cable reel the hero in at once.
      .filter(({ time, open }) => time > (path.endsWith('zipline_attached_start') ? 0 : 0.3 * duration) || (open && path.endsWith('/slide_start')));
    if (start.length) exits.set(path, Math.min(...start.map(({ time }) => time)));
  }
  return exits;
}

/** How fast the animation graph plays the clips of ziplines and jumps, by path. */
function clipSpeeds() {
  const graphs = ['hero_zipline', 'hero_jump_inair'].map((graph) => `animgraphs/animgraph2/hero/${graph}.vnmgraph+`);
  const text = runCli(['--input', assetPackage, '--vpk_filepath', graphs.join(','), '--block', 'DATA'], { quiet: true });
  const speeds = new Map();
  for (const body of text.split(/^(?=\[\d+\/\d+\] )/m)) {
    const slots = [...body.slice(body.indexOf('m_resources =')).matchAll(/resource:"([^"]*?)(?:\.vnmclip)?"/g)].map((match) => match[1]);
    for (const node of body.split('"CNmClipNode::').slice(1)) {
      const slot = Number(node.match(/m_nDataSlotIdx = (\d+)/)?.[1]);
      speeds.set(slots[slot], Number(node.match(/m_flSpeedMultiplier = ([\d.]+)/)?.[1]));
    }
  }
  return speeds;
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

const MOVE_SKIP = /^root_motion$|^\$cloth|^door_|^jar|IKTARGET|_OFFSET$/;
const MOVE_FINGERS = new RegExp(`${MOVE_SKIP.source}|^finger_`);
const CLIP_SKIP = /^root_motion$|^\$cloth/;

/** Turns a clip into glTF axes, takes out its travel, and drops the tracks that hold still, are named by `skip`, or all when it is not kept. */
function slimClip(document, animation, keep, additive, skip) {
  const root = document.getRoot();
  const channels = animation.listChannels();
  const track = (bone, path) => channels.find((c) => c.getTargetNode()?.getName() === bone && c.getTargetPath() === path)?.getSampler();
  const replace = (sampler, values) => sampler.setOutput(document.createAccessor().setType(sampler.getOutput().getType()).setArray(values).setBuffer(root.listBuffers()[0]));
  const base = keep && root.listNodes().find((node) => node.getName() === 'root_motion');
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
    let drop = !keep || !rest || strays.has(node) || skip.test(node.getName());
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
}

/** Leaves only the skeleton and the HERO_MOVES, in place. Returns the moves the model lacks. */
async function slimMoves(document, speeds) {
  const root = document.getRoot();
  // The animation graph plays the clips named by path. Bare names are left over from an older system.
  const sources = new Map(root.listAnimations().filter((a) => a.getName().includes('/')).map((a) => [a.getName().split('/').pop(), a]));
  const chosen = new Map();
  for (const [move, names] of Object.entries(HERO_MOVES)) {
    // Some heroes prefix the names. The shortest match leaves out "knockdown_in_air_loop" for "in_air_loop".
    const source = names.find((name) => sources.has(name))
      ?? names.flatMap((name) => [...sources.keys()].filter((key) => key.endsWith(`_${name}`)).sort((a, b) => a.length - b.length))[0];
    if (source) chosen.set(sources.get(source), move);
  }
  if (!chosen.size) throw new Error('No movement clips.');
  const exits = clipExits([...chosen.keys()].map((animation) => animation.getName()));
  for (const animation of root.listAnimations()) {
    const move = chosen.get(animation);
    // The viewer keeps the fingers in their idle grip, and places simulated cloth and carried props itself.
    slimClip(document, animation, !!move, move === 'land', move === 'idle' ? MOVE_SKIP : MOVE_FINGERS);
    if (!move) {
      animation.dispose();
      continue;
    }
    const speed = speeds.get(animation.getName()) || 1;
    if (speed !== 1) {
      for (const sampler of animation.listSamplers()) {
        const times = sampler.getInput().getArray().map((time) => time / speed);
        sampler.setInput(document.createAccessor().setType('SCALAR').setArray(times).setBuffer(root.listBuffers()[0]));
      }
    }
    const exit = exits.get(animation.getName()) / speed;
    animation.setName(move).setExtras(exit >= 0 ? { exit: Number(exit.toFixed(3)) } : {});
  }
  for (const item of [...root.listMeshes(), ...root.listSkins(), ...root.listMaterials(), ...root.listTextures()]) item.dispose();
  await document.transform(resample({ tolerance: 5e-4 }), dedup(), prune({ keepLeaves: true }), meshopt({ encoder: MeshoptEncoder, level: 'high' }));
  return Object.keys(HERO_MOVES).filter((move) => ![...chosen.values()].includes(move));
}

/** The text of game resources, by path. */
function readResources(paths, block = 'DATA') {
  const texts = new Map();
  // Batches keep the command line under the Windows limit.
  for (let i = 0; i < paths.length; i += 100) {
    const text = runCli(['--input', assetPackage, '--vpk_filepath', paths.slice(i, i + 100).map((path) => `${path}_c`).join(','), '--block', block], { quiet: true });
    for (const body of text.split(/^(?=\[\d+\/\d+\] )/m)) {
      const path = body.match(/\] (\S+)_c/)?.[1];
      if (path) texts.set(path, body);
    }
  }
  return texts;
}

/** Exports public/game/units/<name>.glb for each of the UNIT_MODELS, with all its skins and the clips its demos can name. */
async function exportUnits(temp) {
  // Without them Source2Viewer-CLI guesses which channels of a texture are what, and leaves most of them out.
  if (!readdirSync(citadel).some((name) => /^shaders_\w+_dir\.vpk$/.test(name))) throw new Error(`The game's shaders_*.vpk are missing from ${citadel}.`);
  const unitOutput = join(output, 'units');
  mkdirSync(unitOutput, { recursive: true });
  const paths = Object.fromEntries(Object.entries(UNIT_MODELS).map(([name, path]) => [name, `models/${path}.vmdl`]));
  const infos = new Map([...readResources(Object.values(paths))].map(([path, text]) => [path, modelInfo(text)]));
  runCli(['--input', assetPackage, '--vpk_filepath', 'scripts/npc_units.vdata_c,scripts/misc.vdata_c', '--decompile', '--output', temp], { quiet: true });
  const units = readFileSync(join(temp, 'scripts', 'npc_units.vdata'), 'utf8').split(/^\t(?=\w+ =\s*$)/m).slice(1);
  // Zipline containers have pieces too, but the game does not let them break into any.
  const breakables = [...vdata(temp, 'misc').values()].filter((body) => /_base = "citadel_breakable/.test(body));
  const breaking = new Set([...units.filter((body) => /m_bSpawnBreakablesOnDeath = true/.test(body)), ...breakables].flatMap((body) => [...body.matchAll(/resource_name:"(models\/[^"]+\.vmdl)"/g)].map(([, path]) => path)));
  for (const [path, info] of infos) if (!breaking.has(path)) info.pieces = [];

  const contents = new Map(), skeletons = new Map(), paces = new Map();
  let wanted = [...new Set([...infos.values()].map((info) => info.graph).filter(Boolean))];
  while (wanted.length) {
    const texts = readResources(wanted);
    for (const graph of wanted) {
      contents.set(graph, listOf(texts.get(graph) ?? '', 'm_resources'));
      skeletons.set(graph, texts.get(graph)?.match(/m_skeleton = resource\w*:"([^"]+)"/)?.[1]);
      paces.set(graph, Number(texts.get(graph)?.match(/m_flSpeedMultiplier = ([\d.]+)/)?.[1] ?? 1));
    }
    wanted = [...new Set([...contents.values()].flat())].filter((path) => path.includes('.vnmgraph') && !contents.has(path));
  }
  const clips = readResources([...new Set([...contents.values()].flat())].filter((path) => path.endsWith('.vnmclip')));
  const bones = readResources([...new Set(skeletons.values())].filter(Boolean));

  const own = Object.values(paths).filter((path) => !infos.get(path).graph);
  const sequences = readResources(own, 'ASEQ'), animations = readResources(own, 'ANIM');

  const places = readResources([...new Set([...infos.values()].flatMap(({ pieces }) => pieces.map((piece) => piece.path)))], 'MDAT');

  const models = {};
  for (const [name, path] of Object.entries(paths)) {
    const { graph, pieces } = infos.get(path);
    let played = graph || name in PROP_MODELS ? [] : modelSequences(sequences.get(path) ?? '', animations.get(path) ?? '');
    // Those that have an idle play it by the clock.
    if (played.some(({ name: sequence }) => sequence === 'idle')) played = [];
    const table = graph ? clipTable(graph, contents) : played.map(({ name: sequence }) => sequence);
    // Demos do not tell where these are in the one clip they have.
    const pace = name in PROP_MODELS ? paces.get(graph) : undefined;
    const skeleton = bones.get(skeletons.get(graph)) ?? '';
    const masks = skeleton.slice(skeleton.indexOf('m_maskDefinitions')).split('m_primaryWeightList').slice(1).map((mask) => {
      const weights = listOf(mask, 'm_weights');
      return listOf(mask, 'm_boneIDs').filter((_, i) => Number(weights[i]) > 0.5);
    });
    models[resourceId(path)] = {
      name,
      clips: pace ? [] : graph ? table.map((clip) => Number(clips.get(clip)?.match(/m_flDuration = ([\d.]+)/)?.[1] ?? 0)) : played.map(({ seconds }) => seconds),
      masks: masks.length,
      ...played.length && { sequences: true },
      // The effect it breaks with.
      puff: pieces.length && infos.get(path).puff ? resourceId(infos.get(path).puff).toString() : undefined,
    };
    if (options.unit && !options.unit.split(',').includes(name)) continue;
    for (const piece of pieces) {
      const [, x, y, z] = places.get(piece.path)?.match(/m_name = "placementOrigin"[\s\S]*?m_vInfluenceOffsets =\s*\[\s*\[ (\S+), (\S+), (\S+) \]/) ?? [];
      // Where the model's origin is from the piece, in Source inches.
      piece.place = [y, z, x].map((v) => -Number(v) * 0.0254);
    }
    const prepare = async (document, read) => {
      await addPieces(document, read, infos.get(path));
      await prepareUnit(temp, document, infos.get(path), table, models[resourceId(path)].clips, masks, pace);
    };
    await exportModel(temp, path, join(unitOutput, `${name}.glb`), name, { prepare, extra: pieces.map((piece) => piece.path), bones: /./, triangles: unitTriangles(name) });
  }

  const skins = {};
  for (const body of units) {
    const group = (key) => body.match(new RegExp(`m_s${key}MaterialGroupName = "([^"]+)"`))?.[1].toLowerCase();
    const teams = /m_bUseTeamRelativeMaterialGroups = false/.test(body) && group('Team1') ? [group('Team1'), group('Team2')] : group('Default');
    if (teams) skins[abilityId(body.match(/^\w+/)[0].toLowerCase())] = teams;
  }
  const file = join(import.meta.dirname, '..', 'src', 'replay', 'unitModels.json');
  writeFileSync(file, `${JSON.stringify({ models, skins })}\n`);
  console.log(`Wrote ${file} (${Object.keys(models).length} models)`);
}

/** Adds what the unit breaks into, each piece where it is part of the whole, with the seconds it lasts and how likely it is to appear. */
async function addPieces(document, read, { pieces, burst }) {
  const root = document.getRoot(), [scene] = root.listScenes(), [buffer] = root.listBuffers();
  const materials = new Map(root.listMaterials().map((material) => [material.getExtras().vmat?.Name, material]));
  for (const { path, place, fade, chance } of pieces) {
    mergeDocuments(document, await read(path));
    const [, merged] = root.listScenes();
    for (const node of merged.listChildren()) {
      if (!node.getMesh()) continue;
      scene.addChild(node.setTranslation(place).setExtras({ piece: [fade, chance] }));
      for (const primitive of node.getMesh().listPrimitives()) {
        const material = primitive.getMaterial(), name = material.getExtras().vmat?.Name;
        if (materials.has(name)) primitive.setMaterial(materials.get(name));
        else materials.set(name, material);
      }
    }
    merged.dispose();
  }
  for (const accessor of root.listAccessors()) accessor.setBuffer(buffer);
  for (const other of root.listBuffers()) if (other !== buffer) other.dispose();
  if (pieces.length) scene.setExtras({ burst });
}

/** Paints a unit in each of its skins, marks the parts that mesh groups switch, and leaves the clips of the `table`, on the spot. With a `pace`, they play by the clock. */
async function prepareUnit(temp, document, { masks, skins }, table, seconds, blendMasks, pace) {
  const root = document.getRoot();
  const materialRoot = join(temp, 'model', 'materials');
  const pathOf = (material) => material.getExtras().vmat?.Name;
  const materials = root.listMaterials().filter(pathOf);
  const [standard, ...others] = skins;
  // Only the player who is placing a turret sees it in the preview skins.
  const swaps = others.filter(({ name }) => !name.startsWith('preview_')).map(({ name, materials: list }) => ({ name, to: new Map(standard.materials.map((path, i) => [path, list[i]]).filter(([from, to]) => to && to !== from)) }))
    .filter(({ to }) => materials.some((material) => to.has(pathOf(material))));
  const vmats = [...new Set([...materials.map(pathOf), ...swaps.flatMap(({ to }) => [...to.values()])])];
  runCli(['--input', assetPackage, '--vpk_filepath', vmats.map((path) => `${path}_c`).join(','), '--decompile', '--output', materialRoot], { quiet: true });

  const variants = document.createExtension(KHRMaterialsVariants);
  const painted = new Map(), looks = new Map();
  for (const { name, to } of swaps) looks.set(name, { variant: variants.createVariant(name), to });
  for (const material of materials) {
    const path = pathOf(material);
    const primitives = root.listMeshes().flatMap((mesh) => mesh.listPrimitives()).filter((p) => p.getMaterial() === material);
    const repaint = async (target) => {
      if (!painted.has(target)) {
        const copy = target === path ? material : material.clone().setName(basename(target, '.vmat'));
        painted.set(target, { copy, ...await paint(document, copy, materialRoot, target, primitives) });
      }
      return painted.get(target).copy;
    };
    const targets = [...looks.values()].map(({ variant, to }) => ({ variant, target: to.get(path) })).filter(({ target }) => target);
    const copies = [];
    for (const { variant, target } of targets) copies.push([variant, await repaint(target)]);
    await repaint(path);
    const { vertexColors, saturation } = painted.get(path);
    for (const primitive of primitives) {
      const colors = primitive.getAttribute('COLOR_0');
      if (colors && !vertexColors) primitive.setAttribute('COLOR_0', null);
      if (colors && vertexColors && saturation !== 1) {
        const values = new Float32Array(colors.getCount() * 3);
        for (let i = 0; i < colors.getCount(); i++) values.set(saturate(colors.getElement(i, []).slice(0, 3), saturation).map((c) => Math.min(1, Math.max(0, c))), i * 3);
        primitive.setAttribute('COLOR_0', document.createAccessor().setType('VEC3').setArray(values).setBuffer(root.listBuffers()[0]));
      }
      if (!copies.length) continue;
      const list = variants.createMappingList();
      for (const [variant, copy] of copies) list.addMapping(variants.createMapping().setMaterial(copy).addVariant(variant));
      primitive.setExtension('KHR_materials_variants', list);
    }
  }

  const parts = root.listNodes().filter((node) => node.getMesh() && !node.getExtras().piece);
  if (parts.length !== masks.length) throw new Error(`${parts.length} meshes for ${masks.length} mesh groups.`);
  parts.forEach((node, i) => { if (masks[i] !== 0xffffffff) node.setExtras({ mask: masks[i] }); });
  if (blendMasks.length) root.listScenes()[0].setExtras({ ...root.listScenes()[0].getExtras(), masks: blendMasks });

  const stand = root.listScenes()[0].listChildren()[0].listChildren().find((node) => /^(root(_motion)?|ability_bone)$/.test(node.getName()) && node.listChildren().length);
  for (const animation of root.listAnimations()) {
    const clip = table.indexOf(`${animation.getName()}.vnmclip`), index = clip < 0 ? table.indexOf(animation.getName()) : clip;
    if (index < 0 && (table.length || animation.getName() !== 'idle')) {
      // Disposing an animation leaves its samplers, and with them their keyframes, alive.
      for (const item of [...animation.listSamplers(), ...animation.listChannels(), animation]) item.dispose();
      continue;
    }
    if (index < 0) continue;
    const additive = !!animation.getExtras().additive;
    if (pace) {
      for (const input of new Set(animation.listSamplers().map((sampler) => sampler.getInput()))) input.setArray(input.getArray().map((time) => time / pace));
      continue;
    }
    animation.setName(basename(animation.getName())).setExtras({ index, additive, seconds: seconds[index] });
    // The clips inside a model already have the axes of its bones.
    if (clip < 0) continue;
    // The game moves the unit itself. What the root does besides, turning Source axes into glTF axes, passes to its children.
    const axes = multiply(conjugate(stand.getRotation()), [-0.5, -0.5, -0.5, 0.5]);
    const children = new Set(stand.listChildren());
    for (const channel of animation.listChannels()) {
      const node = channel.getTargetNode(), path = channel.getTargetPath(), sampler = channel.getSampler();
      if (node === stand || /IKTARGET/.test(node.getName()) || node.getParentNode() === stand.getParentNode() && /^root/.test(node.getName())) {
        channel.dispose();
        sampler.dispose();
        continue;
      }
      if (!children.has(node) || path === 'scale') continue;
      const values = sampler.getOutput().getArray().slice(), size = path === 'rotation' ? 4 : 3;
      const rest = node.getRotation(), origin = node.getTranslation();
      // An additive clip is the difference between a pose in Source axes and a rest pose in glTF axes.
      const change = additive ? multiply(multiply(conjugate(rest), axes), rest) : axes;
      for (let i = 0; i < values.length; i += size) {
        const value = [...values.subarray(i, i + size)];
        if (size === 4) values.set(multiply(change, value), i);
        else values.set(additive ? rotate(axes, value.map((v, k) => v + origin[k])).map((v, k) => v - origin[k]) : rotate(axes, value), i);
      }
      sampler.setOutput(document.createAccessor().setType(sampler.getOutput().getType()).setArray(values).setBuffer(root.listBuffers()[0]));
    }
  }
  if (table.length) stand?.setTranslation([0, 0, 0]);
}

/** Which of its mesh groups the game shows each part of a model in, and the ones it shows by default. */
function meshGroups(model) {
  const block = (name) => runCli(['--input', assetPackage, '--vpk_filepath', `${model}_c`, '--block', name], { quiet: true });
  const data = block('DATA');
  const masks = data.match(/m_refMeshGroupMasks =\s*\[([^\]]*)\]/)?.[1].match(/\d+/g) ?? [];
  const parts = block('CTRL').split(/m_Name = "/).slice(1).map((part) => [part.slice(0, part.indexOf('"')), masks[part.match(/m_nMeshIndex = (\d+)/)?.[1]]]);
  return { masks: new Map(parts), shown: data.match(/m_nDefaultMeshGroupMask = (\d+)/)?.[1] };
}

/** Decodes the game's textures at these paths, and returns the files by path. */
function decodeTextures(paths, folder) {
  // As many as fit on a command line.
  for (let i = 0; i < paths.length; i += 100) {
    runCli(['--input', assetPackage, '--vpk_filepath', paths.slice(i, i + 100).map((path) => `${path}_c`).join(','), '--decompile', '--output', folder], { quiet: true });
  }
  return new Map(paths.map((path) => [path, join(folder, path.replace(/\.vtex$/, '.png'))]).filter(([, file]) => existsSync(file)));
}

async function exportModel(temp, model, file, name, options) {
  await MeshoptEncoder.ready;
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  const modelTemp = join(temp, 'model');
  try {
    runCli([
      '--input', assetPackage, '--vpk_filepath', [model, ...options.extra ?? []].map((path) => `${path}_c`).join(','), '--gltf_export_format', 'glb',
      '--gltf_export_animations', '--gltf_export_materials', ...(options.hero ? ['--gltf_textures_adapt'] : []), '--output', modelTemp,
    ], { quiet: true });
    const read = (path) => io.read(join(modelTemp, path.replace(/\.vmdl$/, '.glb')));
    const document = await read(model);
    if (options.hero) {
      await bakeHeroMaterials(document, (paths) => decodeTextures(paths, join(modelTemp, 'textures')));
      const { masks, shown } = meshGroups(model);
      // As strings, since a mask can have more bits than a number holds.
      for (const mesh of document.getRoot().listMeshes()) mesh.setExtras({ groups: masks.get(mesh.getName().replace(/^[^.]*\./, '')) });
      document.getRoot().listScenes()[0].setExtras({ groups: shown });
    }
    await options.prepare?.(document, read);
    await slimModel(document, options);
    await io.write(file, document);
    console.log(`Wrote ${file} (${name}, ${(statSync(file).size / 1024).toFixed(0)} KiB)`);
  } catch (error) {
    console.warn(`Skipped ${name}: ${error.stack}`);
  } finally {
    rmSync(modelTemp, { recursive: true, force: true });
  }
}

/**
 * Keeps `clips` (renamed to their keys), or all without them, on the `bones` that move, simplified to the fraction `triangles`.
 * A clip named in `upper` keeps only the bones its pattern matches.
 */
async function slimModel(document, { clips, bones, upper = {}, triangles, hero }) {
  const root = document.getRoot();
  // Some models keep clips under a path, as in models/.../clips/primary_shoot.
  const sourceNames = root.listAnimations().map((animation) => animation.getName().split('/').pop());
  const clipOf = new Map();
  const find = (source) => {
    const exact = sourceNames.indexOf(source);
    return exact >= 0 ? exact : sourceNames.findIndex((name) => name.endsWith(`_${source}`));
  };
  for (const [clip, sources] of Object.entries(clips ?? {})) {
    const index = [sources].flat().map(find).find((i) => i >= 0) ?? -1;
    if (index >= 0 && !clipOf.has(root.listAnimations()[index])) clipOf.set(root.listAnimations()[index], clip);
  }
  for (const animation of clips ? root.listAnimations() : []) {
    if (clipOf.has(animation)) {
      animation.setName(clipOf.get(animation));
      continue;
    }
    // Disposing an animation leaves its samplers, and with them their keyframes, alive.
    for (const sampler of animation.listSamplers()) sampler.dispose();
    for (const channel of animation.listChannels()) channel.dispose();
    animation.dispose();
  }
  // Occlusion helpers, which the game never draws as-is.
  for (const mesh of root.listMeshes()) {
    for (const primitive of mesh.listPrimitives()) if (/occluder/.test(primitive.getMaterial()?.getName() ?? '')) primitive.dispose();
  }

  if (!hero) {
    for (const material of root.listMaterials()) {
      if (!material.getMetallicRoughnessTexture()) material.setMetallicFactor(0);
    }
  }

  await MeshoptSimplifier.ready;
  await document.transform(
    prune(), dedup(), weld(),
    () => {
      for (const primitive of root.listMeshes().flatMap((mesh) => mesh.listPrimitives())) {
        const material = primitive.getMaterial();
        // A shell that shows only where it faces a certain way pokes through the body when simplified.
        const shell = material?.getAlphaMode() === 'MASK' && material.getExtras().angle;
        const ratio = shell ? 1 : material?.getName() === SIMULATED_DRESS ? DRESS_TRIANGLES : triangles;
        simplifyPrimitive(primitive, { simplifier: MeshoptSimplifier, ratio, error: 0.01 });
      }
    },
    prune(), resample(),
  );

  // Remove rest tracks only after pruning so bind transforms are final.
  for (const animation of root.listAnimations()) {
    for (const channel of animation.listChannels()) {
      const node = channel.getTargetNode(), path = channel.getTargetPath();
      const rest = animation.getExtras().additive ? { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }[path]
        : { translation: node.getTranslation(), rotation: node.getRotation(), scale: node.getScale() }[path];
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
  // Vertex paint is linear, where eight bits are too few for its darks.
  await document.transform(prune(), quantize({ quantizeColor: 16 }), meshopt({ encoder: MeshoptEncoder, level: 'high', quantizeColor: 16 }));

  // Last, because prune() misreads WebP when it looks for single-color textures.
  document.createExtension(EXTTextureWebP).setRequired(true);
  for (const texture of root.listTextures()) {
    const opaque = texture.listParents().every((parent) => parent.propertyType !== 'Material' || parent.getAlphaMode() === 'OPAQUE');
    const source = Buffer.from(texture.getImage());
    // Alpha that says how much of a tint to take has nothing to do with the color under it.
    const tinted = opaque && root.listMaterials().some((material) => material.getBaseColorTexture() === texture && material.getExtras().wash);
    let image;
    if (tinted) {
      const [color, mask] = await Promise.all([sharp(source).removeAlpha(), sharp(source).ensureAlpha().extractChannel('alpha')].map(async (part) => {
        const { data, info } = await part.raw().toBuffer({ resolveWithObject: true });
        return sharp(data, { raw: info }).resize(HERO_TEXTURE, HERO_TEXTURE, { fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
      }));
      const joined = sharp(color.data, { raw: color.info }).joinChannel(mask.data, { raw: mask.info });
      image = new Uint8Array(await joined.webp({ quality: 90, alphaQuality: 90, exact: true }).toBuffer());
    } else image = await webp(source, HERO_TEXTURE, !opaque);
    texture.setImage(image).setMimeType('image/webp');
  }
}

/** The entries of scripts/<name>.vdata by lowercase name, once it is decompiled to `temp`. */
function vdata(temp, name) {
  return new Map(readFileSync(join(temp, 'scripts', name + '.vdata'), 'utf8').split(/^\t(?=\w+ =\s*$)/m).slice(1)
    .map((body) => [body.match(/^\w+/)[0].toLowerCase(), body]));
}

/** English strings by lowercase key. A later file replaces the strings of an earlier one. */
function localized(...files) {
  return new Map(files.flatMap((file) => [...readFileSync(join(citadel, 'resource', 'localization', `citadel_${file}`, `citadel_${file}_english.txt`), 'utf8')
    .matchAll(/^\s*"([^"]+)"\s+"([^"]*)"/gm)].map(([, key, value]) => [key.toLowerCase(), value])));
}

const INNATE_STATS = { TECH_POWER: 'spirit', WEAPON_DAMAGE_INCREASE: 'weapon' };

const properties = (body) => [...body.matchAll(/^\t\t\t"?(\w+)"? =\s*^\t\t\t\{(.*?)^\t\t\t\}/gms)].map(([, name, property]) => ({
  name, property, provides: property.match(/m_eProvidedPropertyType = "MODIFIER_VALUE_(\w+)"/)?.[1],
  value: Number(property.match(/m_strValue = "?(-?[\d.]+)/)?.[1]),
}));

/** What an item gives for as long as it is carried. */
function innateStats(body) {
  const sections = body.match(/^\t\tm_vecTooltipSectionInfo =(.*?)^\t\t\]/ms)?.[1].split(/^\t\t\t\{/m) ?? [];
  const innate = new Set(sections.filter((section) => section.includes('EArea_Innate')).flatMap((section) => section.match(/\w+/g)));
  const stats = {};
  for (const { name, property, provides, value } of properties(body)) {
    const kind = INNATE_STATS[provides];
    if (kind && value && innate.has(name) && !property.includes('m_eApplyFilter')) stats[kind] = (stats[kind] ?? 0) + value;
  }
  return stats;
}

const STAMINA_STATS = { STAMINA: 'max', STAMINA_REGEN_PER_SECOND_PERCENTAGE: 'percent', STAMINA_REGEN_PER_SECOND_ADDITIVE: 'extra' };

/** What each modifier in an entry of a .vdata file does to stamina, by the id the game sends for it. */
function staminaRules(entry, body) {
  const stats = new Map(properties(body).filter(({ provides }) => STAMINA_STATS[provides]).map((property) => [property.name, property]));
  const upgrades = [...(body.match(/^\t\tm_vecAbilityUpgrades =(.*?)^\t\t\]/ms)?.[1] ?? '').matchAll(/^\t\t\t\{(.*?)^\t\t\t\}/gms)]
    .map(([, upgrade]) => [...upgrade.matchAll(/m_strPropertyName = "(\w+)"\s*m_strBonus = "?(-?[\d.]+)/g)]);
  const rules = {};
  // A nested modifier goes by the path of names that leads to it.
  const visit = (path, text) => {
    for (const [, indent, block] of text.matchAll(/^(\t+)\{\s*?\n(.*?)^\1\}/gms)) {
      const own = (pattern, flags = 'm') => new RegExp('^' + indent + '\\t' + pattern, flags);
      const name = block.match(own('_my_subclass_name = "(\\w+)"'))?.[1];
      const inner = name ? path + '/' + name.toLowerCase() : path;
      visit(inner, block);
      if (!name && indent !== '\t') continue;
      const rule = {};
      for (const [property] of block.match(own('m_vecAutoRegisterModifierValueFromAbilityPropertyName =\\s*\\[(.*?)\\]', 'ms'))?.[1].matchAll(/\w+/g) ?? []) {
        if (!stats.has(property)) continue;
        const { provides, value } = stats.get(property);
        const ranks = [value];
        for (const upgrade of upgrades) {
          ranks.push(upgrade.reduce((sum, [, changed, bonus]) => sum + (changed === property ? Number(bonus) : 0), ranks.at(-1)));
        }
        if (ranks.some(Boolean)) rule[STAMINA_STATS[provides]] = ranks.some((rank) => rank !== value) ? ranks : value;
      }
      for (const [, provides, value] of block.matchAll(own('\\t\\tm_eModifierValue = "MODIFIER_VALUE_(\\w+)"\\s*m_value = (-?[\\d.]+)', 'gm'))) {
        if (STAMINA_STATS[provides]) rule[STAMINA_STATS[provides]] = Number(value);
      }
      // The bridge buff grows with the match, between two times in minutes.
      for (const [, provides, ...ends] of block.matchAll(own('\\t\\tm_eModifierValue = "MODIFIER_VALUE_(\\w+)"\\s*m_valueMin = ([\\d.]+)\\s*m_valueMax = ([\\d.]+)', 'gm'))) {
        if (!STAMINA_STATS[provides]) continue;
        rule[STAMINA_STATS[provides]] = ends.map(Number);
        rule.minutes = ['Min', 'Max'].map((end) => Number(block.match(own('m_flTime' + end + ' = ([\\d.]+)'))[1]));
      }
      if (block.match(own('m_nEnabledStateMask = "(.*)"'))?.[1].includes('STAMINA_REGEN_PAUSED')) rule.paused = true;
      if (Object.keys(rule).length) rules[abilityId(inner)] = rule;
    }
  };
  visit(entry, body);
  return rules;
}

/** The string that names each IncomingDamage kind or boss in the game's damage report. */
const SOURCE_NAMES = {
  'Gun damage': 'citadel_gun_damage',
  'Alt gun damage': 'citadel_gun_damage_alt',
  Ability: 'Citadel_DamageType_CITADEL_DAMAGETYPE_ABILITY',
  'Melee damage': 'Citadel_DamageType_CITADEL_DAMAGETYPE_MELEE',
  'Environmental damage': 'Citadel_DamageType_CITADEL_DAMAGETYPE_ENVIRONMENTAL',
  'Poison damage': 'Citadel_DamageType_CITADEL_DAMAGETYPE_POISON',
  Trooper: 'Citadel_AttackerClass_CLASS_TROOPER',
  'Medic trooper': 'Citadel_AttackerClass_CLASS_TROOPER_MEDIC',
  'Melee trooper': 'Citadel_AttackerClass_CLASS_TROOPER_MELEE',
  Neutral: 'Citadel_AttackerClass_CLASS_TROOPER_NEUTRAL',
  'Sinner’s Sacrifice': 'neutral_sinners',
  Guardian: 'Citadel_AttackerClass_CLASS_TROOPER_BOSS',
  Walker: 'Citadel_AttackerClass_CLASS_BOSS_TIER_2',
  'Base Guardian': 'Citadel_AttackerClass_CLASS_BOSS_BARRACKS',
  Patron: 'Citadel_AttackerClass_CLASS_BOSS_TIER_3',
  npc_boss_tier3: 'Citadel_AttackerClass_CLASS_BOSS_TIER_3_AMBER',
  alt_npc_boss_tier3: 'Citadel_AttackerClass_CLASS_BOSS_TIER_3_SAPPHIRE',
  'Mid Boss': 'Citadel_AttackerClass_CLASS_SUPER_NEUTRAL',
  Zap: 'Citadel_AttackerClass_CLASS_ZAP_TRIGGER',
  // The game has no name for this attacker and shows the type of damage.
  'Base Defense': 'Citadel_DamageType_CITADEL_DAMAGETYPE_BULLET',
};

/** Writes public/game/abilities.json: the English names of abilities, items, neutral creatures and SOURCE_NAMES. */
async function exportAbilityNames(temp) {
  runCli(['--input', assetPackage, '--vpk_filepath', 'scripts/abilities.vdata_c,scripts/heroes.vdata_c,scripts/npc_units.vdata_c', '--decompile', '--output', temp], { quiet: true });
  const strings = localized('main', 'seasonal', 'christmas_items', 'heroes', 'gc_mod_names');
  const names = {};
  const add = (key, string = key) => {
    const name = strings.get(string.toLowerCase());
    if (name) names[key] ??= name;
  };
  // The game names every gun after its hero. The string of a gun's own key is missing or only says "Gun Damage".
  for (const [hero, body] of vdata(temp, 'heroes')) {
    for (const [, gun] of body.matchAll(/ESlot_Weapon_(?:Primary|Secondary) = "(\w+)"/g)) add(gun.toLowerCase(), `citadel_weapon_${hero.replace('hero_', '')}_set`);
  }
  for (const key of vdata(temp, 'abilities').keys()) add(key);
  for (const [key, body] of vdata(temp, 'npc_units')) {
    const string = body.match(/^\t\tm_sLocUnitName = "#(\w+)"/m)?.[1];
    if (string) add(key, string);
  }
  for (const [key, string] of Object.entries(SOURCE_NAMES)) add(key, string);
  const file = join(output, 'abilities.json');
  writeFileSync(file, `${JSON.stringify(names, null, 0)}\n`);
  console.log(`Wrote ${file} (${Object.keys(names).length} names)`);
}

const ITEM_KINDS = { WeaponMod: 'weapon', Tech: 'spirit', Armor: 'vitality' };

/** Writes src/replay/unitStatus.json: the names of units, and how high the game puts their health bars and damage numbers. */
async function exportUnitStatus(temp) {
  runCli(['--input', assetPackage, '--vpk_filepath', 'scripts/npc_units.vdata_c', '--decompile', '--output', temp], { quiet: true });
  const strings = localized('main');
  const heroes = [...heroModels(temp)];
  const units = [...vdata(temp, 'npc_units')]
    .map(([name, body]) => ({ name, body, model: body.match(/m_sModelName = resource_name:"([^"]+)"/)?.[1] }))
    .concat(['shrine_amber', 'shrine_sapphire'].map((name) => ({ name, body: '', model: `models/${UNIT_MODELS[name]}.vmdl` })))
    .filter(({ name, model }) => model && /^(neutral_|shrine_|(alt_)?npc_(boss|barrack_boss)|npc_super_neutral|npc_shielded_sentry|trooper_(normal|medic|melee)$)/.test(name));
  const offsets = new Map();
  const models = [...new Set([...heroes, ...units].map(({ model }) => model))];
  const text = runCli(['--input', assetPackage, '--vpk_filepath', models.map((model) => `${model}_c`).join(','), '--block', 'DATA'], { quiet: true });
  for (const body of text.split(/^(?=\[\d+\/\d+\] )/m)) {
    const model = body.match(/\] (\S+\.vmdl)_c/)?.[1];
    const settings = body.match(/CitadelUnitStatusSettings_t =\s*\{([^}]*)\}/)?.[1];
    if (!model || !settings) continue;
    const height = (field) => Number(settings.match(new RegExp(`${field} = \\[ [-.\\d]+, [-.\\d]+, ([-.\\d]+) \\]`))[1]);
    const attached = /m_strUnitStatusAttachmentName = "\w/.test(settings);
    offsets.set(model, { bar: height('m_vUnitStatusOffset') || (attached ? undefined : 0), numbers: height('m_vDamageNumbersOffset') });
  }
  const status = { heroes: {}, units: {} };
  for (const { id, model } of heroes) {
    const bar = offsets.get(model)?.bar;
    if (bar !== undefined) status.heroes[id] = { bar };
  }
  for (const { name, model, body } of units) {
    const number = (field) => Number(body.match(new RegExp(`^\\t\\t${field} = ([\\d.]+)`, 'm'))?.[1]) || undefined;
    const scale = number('m_flModelScale') ?? 1;
    const { bar = 0, numbers = 0 } = offsets.get(model) ?? {};
    status.units[name] = {
      name: strings.get(body.match(/m_sLocUnitName = "#?(\w+)"/)?.[1].toLowerCase()),
      bar: Math.round(bar * scale), numbers: Math.round(numbers * scale), souls: number('m_flGoldReward'), growth: number('m_flGoldRewardBonusPercentPerMinute'),
    };
  }
  const file = resolve(import.meta.dirname, '../src/replay/unitStatus.json');
  writeFileSync(file, `${JSON.stringify(status)}\r\n`);
  console.log(`Wrote ${file} (${heroes.length} heroes, ${units.length} units)`);
}

/** Resolve Panorama resources by their internal replay keys. */
async function exportIcons(temp) {
  runCli(['--input', assetPackage, '--vpk_filepath', 'scripts/heroes.vdata_c,scripts/abilities.vdata_c,scripts/npc_units.vdata_c,scripts/generic_data.vdata_c,scripts/misc.vdata_c,scripts/modifiers.vdata_c', '--decompile', '--output', temp], { quiet: true });
  const image = (body, field) => body.match(new RegExp(field + ' = panorama:"file://\\{images\\}/([\\w./-]+)"'))?.[1];
  const abilities = vdata(temp, 'abilities');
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
    melee: 'hud/abilities/melee_damage.psd', trooper: 'npcs/trooper.psd', shrine: 'npcs/shield_generator.psd',
    team1: 'hud/core/icon_team1.psd', team2: 'hud/core/icon_team2.psd',
    weapon: 'hud/core/core_weapon_icon.psd', mystic: 'hud/core/core_spirit_icon.psd',
    armor: 'hud/core/core_armor_icon.psd', soul: 'hud/icons/icon_soul.svg',
    ultimate: 'hud/icons/icon_ultimate_blk.svg', ultimate_off: 'hud/icons/icon_ultimate_off_blk.svg', points: 'hud/ap_icon.svg',
    arrow: 'hud/kill_feed_arrow.png', crosshair: 'hud/kill_feed_crosshair.png',
    feed_killer: 'hud/kill_feed/feed_killer_bg.svg', feed_victim: 'hud/kill_feed/feed_victim_bg.svg', unknown: 'hud/ping/ping_icon_question.svg',
    top_ultimate: 'hud/top_bar/icon_ultimate.svg', top_ultimate_off: 'hud/top_bar/icon_ultimate_off.svg',
    health_team1: 'hud/healthbar/healthbar_fill_texture_team1.png', health_team2: 'hud/healthbar/healthbar_fill_texture_team2.png',
    regen: 'hud/healthbar/icon_regen_arrows.svg', jar: 'hud/core/spirit_jar_frame.png', jar_fill: 'hud/core/spirit_jar_fill.png',
    lock: 'hud/shop_ability_upgrades_lock_icon.png', info: 'profile/info.svg', dust: 'masks/dust_01.psd',
    hp_border: 'hud/healthbar/healthbar_backer_vert_border.svg', refresh: 'icons/icon_refresh.svg', close: 'icons/icon_x.svg', open: 'icons/icon_plus_white.png',
    dropdown: 'control_icons/arrow_dropdown.png',
    mouse1: 'glyphs/mouse1.svg', mouse2: 'glyphs/mouse2.svg', wheel_down: 'glyphs/mousewheeldown.svg', wheel_up: 'glyphs/mousewheelup.svg',
    ability_2: 'hud/core/ability_frame_2.svg', ability_3: 'hud/core/ability_frame_3.svg',
    play: 'hud/replay/play_icon.psd', pause: 'hud/replay/pause_icon.psd', plus: 'hud/replay/plus_icon.psd', minus: 'hud/replay/minus_icon.psd',
    back2: 'hud/replay/jump_back2_icon.psd', back3: 'hud/replay/jump_back3_icon.psd',
    skip2: 'hud/replay/jump_skip2_icon.psd', skip3: 'hud/replay/jump_skip3_icon.psd',
    disconnected: 'hud/icons/disconnected.svg', unsecured: 'hud/icons/icon_unsecured.png', rejuvenator: 'hud/icons/rejuvenator.svg',
    lane_yellow: 'hud/icon_lane_yellow.svg', lane_green: 'hud/icon_lane_green.svg', lane_blue: 'hud/icon_lane_blue.svg',
    ...Object.fromEntries([1, 2, 3, 4].map((count) => ['rejuv_' + count, `hud/top_bar/team_rejuv_${count}.png`])),
  };
  for (const [name, path] of Object.entries(hud)) add(null, path, 'hud/' + name);
  const map = {
    plan: 'base/minimap_midtown_mid.psd', plate: 'compass_frame_mask.psd', shop: 'minimap_shop.psd', snack: 'health_pad.psd', bridge: 'gold_crate_marker.psd',
    boss: 'boss_health.psd', boss_fill: 'boss_health_fill.psd', boss_t2: 'boss_health_t2.psd', boss_t2_fill: 'boss_health_fill_t2.psd',
    patron: 'boss_health_final.psd', patron_fill: 'boss_health_final_fill.psd',
    patron_core: 'boss_health_final_stage2.psd', patron_core_fill: 'boss_health_final_stage2_fill.psd',
    camp_small: 'neutral_small.psd', camp_medium: 'neutral_medium.psd', camp_large: 'neutral_large.psd',
    vault: 'neutral_vault.psd', midboss: 'super_neutral_marker.psd', crate: 'item_crate_spawn.psd', health: 'powerup_health.svg', cone: 'player_cone.psd',
  };
  const symbols = Object.entries(map).map(([name, path]) => [file('minimap/' + path), 'map/' + name]);
  add('citadel_ability_zip_line', 'hud/zipline_icon.psd', 'hud/zipline');

  const heroRules = {};
  for (const body of vdata(temp, 'heroes').values()) {
    const id = body.match(/m_HeroID = (\d+)/)?.[1];
    if (!id || id === '0') continue;
    const [stamina, regen, spirit] = ['EStamina', 'EStaminaRegenPerSecond', 'MODIFIER_VALUE_TECH_POWER']
      .map((field) => Number(body.match(new RegExp('^\\t\\t\\t' + field + ' = ([\\d.]+)', 'm'))?.[1]));
    heroRules[id] = { stamina, regen, spirit };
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
  const generic = readFileSync(join(temp, 'scripts', 'generic_data.vdata'), 'utf8');
  const prices = generic.match(/m_nItemPricePerTier =\s*\[([^\]]*)\]/)[1].match(/\d+/g).map(Number);
  const items = {};
  const itemRules = {};
  for (const [name, body] of abilities) {
    const art = image(body, 'm_strAbilityImage');
    if (name.startsWith('upgrade_')) {
      const shop = image(body, 'm_strShopIconLarge');
      if (!shop && !labels[name]) continue;
      const group = shop?.match(/^items\/(\w+)\//)?.[1] ?? 'legacy';
      add(name, shop ?? art, 'items/' + group + '/' + name);
      const tier = Number(body.match(/m_iItemTier = "EModTier_(\d)"/)?.[1] ?? 0);
      const kind = ITEM_KINDS[body.match(/m_eItemSlotType = "EItemSlotType_(\w+)"/)?.[1]];
      // The game leaves what the Christmas broker sells out of the investment.
      const cost = body.includes('m_eChristmasBrokerTier') ? 0 : Number(body.match(/m_nShopPriceOverride = (\d+)/)?.[1] ?? prices[tier]);
      if (kind) items[name] = { kind, tier, cost };
      const rule = innateStats(body);
      const components = [...body.match(/^\t\tm_vecComponentItems =\s*\[(.*?)\]/ms)?.[1].matchAll(/"(\w+)"/g) ?? []].map(([, item]) => item);
      if (components.length) rule.components = components;
      if (Object.keys(rule).length) itemRules[name] = rule;
    } else if (!/^(citadel_)?weapon_/.test(name) && !name.startsWith('item_projectile_test_')) {
      add(name, art, 'abilities/' + name);
    }
  }

  const unitIcons = {};
  for (const [name, body] of vdata(temp, 'npc_units')) {
    const art = image(body, 'm_strCustomUnitIcon');
    if (art) unitIcons[name] = add(null, art, 'npcs/' + basename(art, '.psd'));
    // The parser knows a creature by its key here, so those without a picture of their own are listed too.
    else if (/^neutral_(?!sinners)/.test(name) && body.includes('m_sLocUnitName')) unitIcons[name] = 'hud/neutral';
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
    let icon = sharp(input, svg ? { density: 384 } : {});
    const symbol = target.startsWith('map/');
    if (source.startsWith('panorama/images/minimap/') && !symbol) icon.trim();
    if (MAP_ALPHA[target]) icon = await withAlpha(icon, MAP_ALPHA[target]);
    const size = svg ? 128 : symbol ? 1024 : 256;
    const mask = target === 'hud/dust';
    // The score bar samples this mask without averaging, which is what leaves its specks.
    if (mask) icon.affine([145 / 2048, 0, 0, 34 / 2048], { interpolator: 'bilinear', idx: 0.5 - 1024 / 145, idy: 0.5 - 1024 / 34 });
    else icon.resize(size, size, { fit: 'inside', withoutEnlargement: true });
    const data = await icon.webp(svg || mask ? { lossless: true } : { quality: symbol ? 95 : 80 }).toBuffer();
    writeFileSync(file, data);
  }
  for (const [key, target] of Object.entries(index)) if (missing.has(target)) delete index[key];
  writeFileSync(join(output, 'heroes.json'), JSON.stringify(heroes) + '\r\n');
  writeFileSync(resolve(import.meta.dirname, '../src/viewer/iconAssets.json'), JSON.stringify(index) + '\r\n');
  const base = vdata(temp, 'heroes').get('hero_base');
  const levels = [...new Set([...base.matchAll(/m_unRequiredGold = (\d+)/g)].map(([, value]) => Number(value)))];
  // The souls of each step, and the share of the bar it fills.
  const investment = [...new Map([...base.matchAll(/nGoldThreshold = (\d+)\s+flBonus = [\d.]+\s+flPercentOnGraph = ([\d.]+)/g)]
    .map(([, souls, percent]) => [Number(souls), Number(percent)]))];
  const rules = { items, levels, investment };
  writeFileSync(resolve(import.meta.dirname, '../src/viewer/shopRules.json'), JSON.stringify(rules) + '\r\n');
  writeFileSync(resolve(import.meta.dirname, '../src/replay/unitIcons.json'), JSON.stringify(unitIcons) + '\r\n');

  const strings = localized('main');
  const districts = [...generic.matchAll(/m_strDistrict = "(\w+)"\s*m_strBuilding = "(\w*)"/g)]
    .map(([, ...keys]) => keys.map((key) => strings.get(key) ?? ''));
  const stamina = {};
  for (const source of ['abilities', 'modifiers', 'misc']) {
    for (const [name, body] of vdata(temp, source)) if (body.includes('STAMINA')) Object.assign(stamina, staminaRules(name, body));
  }
  writeFileSync(resolve(import.meta.dirname, '../src/replay/gameRules.json'),
    JSON.stringify({ heroes: heroRules, items: itemRules, stamina, prices, districts }) + '\r\n');
  console.log('Wrote', resources.size - missing.size, 'images for', Object.keys(index).length, 'keys. Missing optional variants:', [...missing]);
}

// The game draws the view cone under the street plan and blends both in linear light. A canvas blends in sRGB,
// where that comes out as roughly the 0.6th power of each opacity.
const MAP_ALPHA = {
  'map/plan': (alpha) => 1 - (1 - alpha) ** 0.6,
  'map/cone': (alpha) => alpha ** 0.6,
};

/** Changes an image's opacity and keeps what it adds over black. */
async function withAlpha(image, change) {
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 3; i < data.length; i += 4) {
    if (!data[i]) continue;
    const alpha = Math.max(1, Math.round(255 * change(data[i] / 255)));
    for (let c = i - 3; c < i; c++) data[c] = Math.min(255, Math.round(data[c] * data[i] / alpha));
    data[i] = alpha;
  }
  return sharp(data, { raw: info });
}

function exportFonts() {
  mkdirSync(join(output, 'fonts'), { recursive: true });
  for (const name of ['valvepulp-bold.ttf', 'valveoracle-medium.ttf', 'valveoracle-semibold.ttf',
    'radiance-regular.otf', 'radiance-semibold.otf', 'radiance-bold.otf']) {
    copyFileSync(join(citadel, 'panorama', 'fonts', name), join(output, 'fonts', name));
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

// Effects the demo names that only animation events and the game's code refer to.
const CODE_PARTICLES = /^particles\/(abilities|weapon_fx)\/.*(_anim_|_reload|slide)|^particles\/(generic\/(headshot|ability_point|holding_gold_neutral)|items\/deflector_shield|abilities\/bookworm\/bookworm_sword_preview(_payoff)?)\.vpcf$/;
const particleGroup = (path) => path.split('/').slice(1, path.split('/').length > 3 ? 3 : 2).join('-');

/**
 * Exports public/game/fx/: every particle system that scripts and animations play, the textures they draw,
 * and the attachment points of the models they hang from, which demos name by number.
 */
async function exportParticles(temp) {
  const fx = join(output, 'fx');
  for (const folder of ['systems', 'textures']) {
    rmSync(join(fx, folder), { recursive: true, force: true });
    mkdirSync(join(fx, folder), { recursive: true });
  }
  runCli(['--input', assetPackage, '--vpk_filepath', 'particles/', '--vpk_extensions', 'vpcf_c', '--decompile', '--threads', '8', '--output', temp], { quiet: true });
  runCli(['--input', assetPackage, '--vpk_filepath', 'scripts/', '--decompile', '--threads', '8', '--output', temp], { quiet: true });

  const list = (folder, pattern) => readdirSync(join(temp, folder), { recursive: true })
    .map((name) => `${folder}/${name.replaceAll('\\', '/')}`).filter((name) => pattern.test(name));
  const { models: units } = JSON.parse(readFileSync(resolve(import.meta.dirname, '../src/replay/unitModels.json'), 'utf8'));
  const puffs = new Set(Object.values(units).map(({ puff }) => puff));
  const roots = new Set(list('particles', /\.vpcf$/).filter((path) => CODE_PARTICLES.test(path) || puffs.has(resourceId(path).toString())));
  for (const file of list('scripts', /\.(vdata|txt)$/)) {
    for (const [path] of readFileSync(join(temp, file), 'utf8').matchAll(/particles\/[\w/\-. ]+?\.vpcf/g)) roots.add(path.toLowerCase());
  }

  const systems = new Map();
  const wanted = [...roots];
  for (const path of wanted) {
    const file = join(temp, path);
    if (systems.has(path) || !existsSync(file)) continue;
    const source = parseKv3(readFileSync(file, 'utf8'));
    const system = compactSystem(source);
    if (roots.has(path)) system.setups = controlPointSetups(source);
    systems.set(path, system);
    for (const { ref } of system.child ?? []) wanted.push(ref);
  }

  const textures = new Set();
  const used = new Set();
  const groups = {};
  for (const [path, system] of systems) {
    (groups[particleGroup(path)] ??= {})[path] = system;
    for (const renderer of system.render ?? []) {
      for (const stage of renderer.vecTexturesInput ?? []) if (stage.hTexture) textures.add(stage.hTexture);
      for (const { hMaterial } of renderer.vecProjectedMaterials ?? [renderer]) if (hMaterial) used.add(hMaterial);
    }
  }
  for (const [group, body] of Object.entries(groups)) {
    writeFileSync(join(fx, 'systems', `${group}.bin`), gzipSync(JSON.stringify(body), { level: 9 }));
  }

  // Read as compiled, since decompiling a material looks its textures up in every search path, mods included.
  const materials = {};
  const compiled = used.size ? runCli(['--input', assetPackage, '--vpk_filepath', [...used].map((path) => `${path}_c`).join(','), '--block', 'DATA'], { quiet: true }) : '';
  for (const material of compiled.split(/(?=m_materialName = )/).slice(1)) {
    const texture = (name) => material.match(new RegExp(`"${name}"\\s+m_pValue = resource:"([^"]+)"`))?.[1];
    // Values that the particle system sets itself are written as an expression instead of a number.
    const number = (name) => Number(material.match(new RegExp(`"${name}"\\s+m_(?:n|fl)Value = (\\S+)`))?.[1] ?? 0);
    const color = texture('g_tColor'), glow = texture('g_tSelfIllum');
    if (!color) continue;
    textures.add(color);
    const made = materials[material.match(/m_materialName = "([^"]+)"/)[1]] = {
      color: particleTexture(color), tint: material.match(/"g_vColorTint"\s+m_value = \[([^\]]+)/)?.[1].split(',').slice(0, 3).map(Number) ?? [1, 1, 1],
    };
    const light = number('g_flSelfIllumScale');
    if (light !== 0 && glow && !glow.includes('/default_mask')) {
      textures.add(glow);
      made.glow = particleTexture(glow);
    }
    const values = {
      light, cut: number('g_bCutoff') ? number('g_flCutoffWidth') : 0, edge: number('g_flEdgeWidth'),
      slope: number('g_flSlopeFade'), sharp: number('g_flSlopeFadeSharpness'), opacity: number('g_flOpacityScale'),
      both: number('F_BIPLANAR_PROJECTION'), stain: number('F_MULTIPLY_ALBEDO'),
    };
    for (const [name, value] of Object.entries(values)) if (value) made[name] = value;
  }

  const flags = ['--threads', '8'];
  const { models, points } = await exportParticleModels({
    systems: [...systems.values()], temp, output: fx,
    extract(paths, to, ...more) {
      // Windows takes no longer command.
      for (let i = 0; i < paths.length; i += 200) runCli(['--input', assetPackage, '--vpk_filepath', paths.slice(i, i + 200).join(','), ...more, ...flags, '--output', to], { quiet: true });
    },
    read: (paths, block = 'DATA') => Array.from({ length: Math.ceil(paths.length / 200) }, (_, i) =>
      runCli(['--input', assetPackage, '--vpk_filepath', paths.slice(i * 200, i * 200 + 200).join(','), '--block', block], { quiet: true })).join('\n'),
    addTexture(path) {
      textures.add(path);
      return particleTexture(path);
    },
  });

  const status = new Set([...systems.values()].flatMap(({ render = [] }) => render).flatMap((item) => Object.entries(item))
    .filter(([field, file]) => field.startsWith('pTexture') && typeof file === 'string').map(([, file]) => file));
  const sheets = {};
  const images = join(temp, 'images');
  const image = (path) => join(images, path.replace(/\.\w+$/, ''));
  for (const source of [assetPackage, join(options.game, 'game', 'core', 'pak01_dir.vpk')]) {
    const missing = [...textures, ...status].filter((path) => !existsSync(`${image(path)}.png`) && !existsSync(`${image(path)}.mks`)).map((path) => `${path}_c`);
    for (let i = 0; i < missing.length; i += 100) {
      runCli(['--input', source, '--vpk_filepath', missing.slice(i, i + 100).join(','), '--decompile', '--threads', '8', '--output', images], { quiet: true });
    }
  }
  for (const path of textures) {
    const base = image(path);
    const file = join(fx, 'textures', `${particleTexture(path)}.webp`);
    if (existsSync(`${base}.mks`)) sheets[particleTexture(path)] = await writeSheet(base, file);
    else if (existsSync(`${base}.png`)) await particleWebp(sharp(`${base}.png`)).toFile(file);
    else console.warn(`No texture ${path}`);
  }

  await writeStatusTextures(systems, image, join(fx, 'textures'));

  const ids = Object.fromEntries([...roots].filter((path) => systems.has(path)).map((path) => [resourceId(path).toString(36), path.replace(/^particles\/|\.vpcf$/g, '')]));
  writeFileSync(join(fx, 'index.json'), JSON.stringify({ effects: ids, sheets, materials, models: modelPoints(temp) }) + '\r\n');
  writeFileSync(resolve(import.meta.dirname, '../src/viewer/effectAttachments.json'), JSON.stringify(points) + '\r\n');
  writeFileSync(resolve(import.meta.dirname, '../src/replay/modifierParticles.json'), JSON.stringify(modifierParticles(temp)) + '\r\n');
  writeFileSync(resolve(import.meta.dirname, '../src/replay/pickupParticles.json'), JSON.stringify(pickupParticles(parseKv3(readFileSync(join(temp, 'scripts', 'misc.vdata'), 'utf8')), resourceId, abilityId)) + '\r\n');
  const generic = parseKv3(readFileSync(join(temp, 'scripts', 'generic_data.vdata'), 'utf8'));
  writeFileSync(resolve(import.meta.dirname, '../src/viewer/damageFlashes.json'), JSON.stringify(damageFlashes(generic)) + '\r\n');
  const abilities = parseKv3(readFileSync(join(temp, 'scripts/abilities.vdata'), 'utf8'));
  writeFileSync(resolve(import.meta.dirname, '../src/replay/abilityBullets.json'), JSON.stringify(abilityBullets(abilities)) + '\r\n');
  const entries = Object.entries(abilities).concat(Object.entries(parseKv3(readFileSync(join(temp, 'scripts/npc_units.vdata'), 'utf8'))));
  writeFileSync(join(fx, 'weapons.json'), JSON.stringify(weaponInfos(entries, abilityId)) + '\r\n');
  console.log(`Wrote ${systems.size} particle systems, ${models} models, ${textures.size} textures for ${Object.keys(ids).length} effects`);
}

/**
 * Abilities that the game fires as bullets, by their id: the effect that flies, how fast, how strongly gravity pulls it and for how many seconds at most,
 * and the ability's other effects, which tell where it struck. Demos carry the shot but not the flight.
 */
function abilityBullets(abilities) {
  const bullets = {};
  for (const [name, body] of Object.entries(abilities)) {
    for (const info of Object.values(body?.m_mapWeaponInfos ?? {})) {
      const { m_szBulletTravelTracerParticle: effect, m_flBulletSpeed: speed, m_flBulletGravityScale: gravity = 1, m_flBulletLifetime: life } = info;
      if (isGun(name) || !effect || effect.endsWith('/default_tracer.vpcf') || !speed) continue;
      const effects = [...JSON.stringify(body).matchAll(/particles\/[\w/]+\.vpcf/g)].map(([path]) => path);
      const ends = [...new Set(effects)].filter((path) => path !== effect && !/_cast(_\w+)?\.vpcf$|preview/.test(path)).map((path) => resourceId(path).toString());
      bullets[abilityId(name.toLowerCase())] ??= { effect: resourceId(effect).toString(), speed, gravity, ...(life ? { life } : {}), ends };
    }
  }
  return bullets;
}

/**
 * What the game attaches to an entity with a modifier, and strings between it and the caster, by the modifier's subclass.
 * Of those that change its whole look, as `statuses`, it shows the one with the highest priority. Demos carry the modifiers but not these effects,
 * nor those of slides, which an ability or a modifier names.
 */
function modifierParticles(temp) {
  const attached = {}, links = {}, statuses = {}, slides = {};
  const visit = (value, path) => {
    if (Array.isArray(value)) for (const item of value) visit(item, path);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return;
    if (value._my_subclass_name) path += '/' + value._my_subclass_name.toLowerCase();
    const { m_strParticleEffect: particle, m_LinkEffect: link, m_strParticleStatusEffect: status, m_nStatusEffectPriority: priority = 0, m_SlideParticle: slide } = value;
    if (particle) attached[abilityId(path)] = resourceId(particle).toString();
    if (link) links[abilityId(path)] = resourceId(link).toString();
    if (status) statuses[abilityId(path)] = [resourceId(status).toString(), priority];
    if (slide) slides[abilityId(path)] = resourceId(slide).toString();
    for (const item of Object.values(value)) visit(item, path);
  };
  for (const file of ['abilities', 'modifiers', 'npc_units', 'misc']) {
    for (const [name, body] of Object.entries(parseKv3(readFileSync(join(temp, 'scripts', `${file}.vdata`), 'utf8')))) visit(body, name.toLowerCase());
  }
  return { attached, links, statuses, slides };
}

// Colors under a clear alpha still show where a renderer reads the channels apart.
const particleWebp = (image) => image.webp({ quality: 90, alphaQuality: 95, exact: true });

/** Packs the frames of a sprite sheet into a grid. Returns its columns, rows and, per sequence, first frame, count and whether it loops. */
async function writeSheet(base, file) {
  const sequences = [];
  const files = [];
  for (const line of readFileSync(`${base}.mks`, 'utf8').split(/\r?\n/)) {
    const [word, name] = line.split(/\s+/);
    if (word.startsWith('sequence')) sequences[Number(name)] = [files.length, 0, 0];
    else if (word === 'LOOP') sequences.at(-1)[2] = 1;
    else if (word === 'frame') {
      sequences.at(-1)[1]++;
      files.push(join(base, '..', name));
    }
  }
  const sizes = await Promise.all(files.map((frame) => sharp(frame).metadata()));
  const width = Math.max(...sizes.map((size) => size.width));
  const height = Math.max(...sizes.map((size) => size.height));
  const columns = Math.max(1, Math.min(files.length, Math.round(Math.sqrt(files.length * height / width))));
  const rows = Math.ceil(files.length / columns);
  const sheet = Buffer.alloc(columns * width * rows * height * 4);
  for (const [i, frame] of files.entries()) {
    const fit = (image) => image.resize(width, height, { fit: 'fill' }).raw().toBuffer();
    const rgb = await fit(sharp(frame).removeAlpha().toColourspace('srgb'));
    const alpha = await fit(sharp(frame).ensureAlpha().extractChannel(3));
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const from = y * width + x;
        const to = ((Math.floor(i / columns) * height + y) * columns * width + (i % columns) * width + x) * 4;
        sheet[to] = rgb[from * 3];
        sheet[to + 1] = rgb[from * 3 + 1];
        sheet[to + 2] = rgb[from * 3 + 2];
        sheet[to + 3] = alpha[from];
      }
    }
  }
  await particleWebp(sharp(sheet, { raw: { width: columns * width, height: rows * height, channels: 4 } })).toFile(file);
  return { columns, rows, sequences: Array.from(sequences, (sequence) => sequence ?? [0, 1, 0]) };
}

/** Per model that effects hang from: the bone and offset of its attachment points, in the order demos count them, and its hitboxes. */
function modelPoints(temp) {
  const models = {};
  for (const { id, model } of bodyModels(temp)) models[`heroes/${id}`] = model;
  for (const [name, path] of Object.entries(UNIT_MODELS)) models[`units/${name}`] = `models/${path}.vmdl`;
  const files = [...new Set(Object.values(models))].map((model) => `${model}_c`);
  // Some heroes in the game's list have no model.
  const text = runCli(['--input', assetPackage, '--vpk_filepath', files.join(','), '--block', 'MDAT'], { quiet: true });
  const points = {};
  for (const part of text.split(/^\[\d+\/\d+\] /m).slice(1)) {
    const list = (name) => {
      const start = part.indexOf(`\n\t${name} = `);
      return start < 0 ? '' : part.slice(start, part.indexOf('\n\t]', start));
    };
    const numbers = (values) => values.split(',').map((value) => Number(Number(value).toFixed(4)));
    points[part.match(/^\S+/)[0]] = {
      names: [...list('m_attachments').matchAll(/\n\t\t\tkey = "([^"]*)"/g)].map(([, name]) => name.toLowerCase()),
      attachments: list('m_attachments').split(/\n\t\t\tkey = /).slice(1).map((entry) => {
        const vector = (field) => numbers(entry.match(new RegExp(`${field} = \\s*\\[\\s*\\[([^\\]]*)\\]`))[1]);
        return [entry.match(/m_influenceNames = \s*\[\s*"([^"]*)"/)?.[1] ?? '', ...vector('m_vInfluenceOffsets'), ...vector('m_vInfluenceRotations')];
      }),
      hitboxes: (list('m_hitboxsets').split(/\n\t\t\tkey = /)[1] ?? '').split('m_sBoneName = "').slice(1).map((entry) => [
        entry.slice(0, entry.indexOf('"')),
        ...numbers(entry.match(/m_vMinBounds = \[([^\]]*)/)[1]), ...numbers(entry.match(/m_vMaxBounds = \[([^\]]*)/)[1]),
        ...numbers(entry.match(/m_flShapeRadius = (\S+)/)[1]),
      ]),
    };
  }
  return Object.fromEntries(Object.entries(models).filter(([, model]) => points[`${model}_c`]).map(([name, model]) => [name, points[`${model}_c`]]));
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
