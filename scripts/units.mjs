// What the exporter needs to know of the game's units: their models, how a demo numbers the clips of
// an animation graph, and how the game's character shader paints them.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { KHRMaterialsDiffuseTransmission } from '@gltf-transform/extensions';
import sharp from 'sharp';

/** What stands around to be broken, and what falls out of it. */
export const PROP_MODELS = {
  crate: 'items/item_crate',
  crate_tough: 'items/item_crate_tough_2',
  crate_tough_christmas: 'items/item_crate_tough_christmas',
  item_container: 'props_gameplay/item_container_breakable/item_container',
  giftbox_1: 'props_gameplay/item_container_breakable/xmas_giftbox',
  giftbox_2: 'props_gameplay/item_container_breakable/xmas_giftbox02',
  giftbox_3: 'props_gameplay/item_container_breakable/xmas_giftbox03',
  wooden_crate_2: 'props_gameplay/wooden_crate_02/wooden_crate_02',
  wooden_crate_3: 'props_gameplay/wooden_crate_03/wooden_crate_03',
  vase: 'props_gameplay/vase_large/vase_large',
  jar: 'props_gameplay/jar_01/jar_01',
  sake_barrel: 'props_gameplay/sake_barrel_01/sake_barrel_01',
  lion_statue: 'props_gameplay/lion_statue_02/lion_statue_02',
  chinatown_bell: 'architecture/arch_chinatown_01/chinatown_bell_tower_sign_02',
  pumpkin_a: 'props/pumpkin_a',
  pumpkin_b: 'props/pumpkin_b',
  pumpkin_c: 'props/pumpkin_c',
  pumpkin_d: 'props/pumpkin_d',
  bridge_troll: 'props_gameplay/bridge_troll/bridge_troll',
  effigy_amber: 'npc/effigy_amber/effigy_amber_model',
  effigy_sapphire: 'npc/effigy_sapphire/effigy_sapphire_model',
  idol: 'props_gameplay/powerup_idol/powerup_idol',
  soul_container: 'props_gameplay/soul_container/soul_container',
  tome_armor: 'props_gameplay/powerup_tomes/powerup_armor_tome',
  tome_battle: 'props_gameplay/powerup_tomes/powerup_battle_tome',
  tome_cooldown: 'props_gameplay/powerup_tomes/powerup_cooldown_tome',
  tome_damage: 'props_gameplay/powerup_tomes/powerup_damage_tome',
  tome_health: 'props_gameplay/powerup_tomes/powerup_health_tome',
  tome_movespeed: 'props_gameplay/powerup_tomes/powerup_movespeed_tome',
  tome_spirit: 'props_gameplay/powerup_tomes/powerup_spirit_tome',
  tome_spiritrange: 'props_gameplay/powerup_tomes/powerup_spiritrange_tome',
  tome_spiritresist: 'props_gameplay/powerup_tomes/powerup_spiritresist_tome',
  tome_weapon: 'props_gameplay/powerup_tomes/powerup_weapon_tome',
};

/** Models by the name of the file the viewer loads. */
export const UNIT_MODELS = {
  trooper_amber: 'npc_units/troopers/amber_trooper_01/amber_trooper_01',
  trooper_sapphire: 'npc_units/troopers/sapphire_trooper_01/sapphire_trooper_01',
  medic_amber: 'npc_units/troopers/amber_medic_01/amber_medic_01',
  medic_sapphire: 'npc_units/troopers/sapphire_medic_01/sapphire_medic_01',
  melee_amber: 'npc_units/troopers/amber_trooper_01_melee/amber_trooper_01_melee',
  melee_sapphire: 'npc_units/troopers/sapphire_trooper_01_melee/sapphire_trooper_01_melee',
  container_amber: 'npc/trooper_zipline_container/trooper_zipline_container_amber',
  container_sapphire: 'npc/trooper_zipline_container/trooper_zipline_container_sapphire',
  guardian: 'npc/boss_tier_01_brazier_guardian/boss_tier_01_brazier_guardian',
  walker: 'npc/boss_tier_02_sun_walker_v2/boss_tier_02_sun_walker',
  base_guardian_amber: 'props_endgame/t3_watcher/t3_watcher_amber',
  base_guardian_sapphire: 'props_endgame/t3_watcher/t3_watcher_sapphire',
  shrine_amber: 'npc/shrine_amber/shrine_amber',
  shrine_sapphire: 'npc/shrine_sapphire/shrine_sapphire',
  patron_amber: 'npc/patron_amber/patron_amber',
  patron_sapphire: 'npc/patron_sapphire/patron_sapphire',
  core_amber: 'npc/core_amber/core_amber',
  core_sapphire: 'npc/core_sapphire/core_sapphire',
  midboss: 'npc/midboss/midboss',
  gargoyle: 'npc/gargoyle/neutral_gargoyle',
  turret: 'heroes_wip/mcginnis/turret/turret',
  sinners_sacrifice: 'props_gameplay/sinners_sacrifice_vault/sinners_sacrifice',
  drain_creature: 'npc/neutral_drain_creature/neutral_drain_creature',
  drain_creature_large: 'npc/neutral_drain_creature/neutral_drain_creature_large',
  dock_creature: 'npc_units/neutral_dock_creature_01/neutral_dock_creature_01',
  pigeon: 'npc_units/neutral_pigeon_cerberus/neutral_pigeon_cerberus',
  underhand: 'npc_units/neutral_underhand_01/neutral_underhand_01',
  park_watcher: 'npc_units/neutral_park_watcher_01/neutral_park_watcher_01',
  plant_small: 'npc_units/neutral_plant_small_01/neutral_plant_small_01',
  plant_large: 'npc_units/neutral_plant_large_01/neutral_plant_large_01',
  lantern: 'npc_units/neutral_ct_lanterns/neutral_ct_lantern',
  lantern_elite: 'npc_units/neutral_ct_lanterns/neutral_ct_lantern_elite',
  specimen: 'npc_units/neutral_specimens/neutral_specimen_01',
  puppeteer_1: 'npc_units/neutral_theatre_puppeteer_01/neutral_theatre_puppeteer_01',
  puppeteer_2: 'npc_units/neutral_theatre_puppeteer_02/neutral_theatre_puppeteer_02',
  puppeteer_3: 'npc_units/neutral_theatre_puppeteer_03/neutral_theatre_puppeteer_03',
  street_trash: 'npc_units/neutral_street_trash_01/neutral_street_trash_01',
  bookmoth: 'npc_units/neutral_library_bookmoth/neutral_library_bookmoth',
  library_watcher: 'npc_units/neutral_library_watcher_01/neutral_library_watcher_01',
  mushroom_small: 'npc_units/neutral_mushroom_small_01/neutral_mushroom_small_01',
  mushroom_large: 'npc_units/neutral_mushroom_large_01/neutral_mushroom_large_01',
  barrel_mimic_1: 'npc_units/neutral_barrel_mimic_01/neutral_barrel_mimic_01',
  barrel_mimic_2: 'npc_units/neutral_barrel_mimic_02/neutral_barrel_mimic_02',
  bookwyrm: 'heroes_wip/bookworm/bookworm_dragon_fullbody',
  scrap_grenade: 'heroes_wip/ratking/ratking_grenade',
  chess_queen: 'particle/blend/chessmaster_queen',
  chess_bishop: 'particle/blend/chessmaster_chesspiece_bishop',
  rat: 'heroes_wip/ratking/ratking_minion',
  rat_standard: 'heroes_wip/ratking/ratking_ult_diorama',
  doorman_door: 'heroes_wip/doorman/doorman_door',
  healing_canister: 'heroes_wip/mcginnis/healing_canister/healing_canister',
  familiar_helper: 'abilities/familiar/familiar_helper_npc',
  fissure_wall: 'abilities/engineer_wall_physics',
  ...PROP_MODELS,
};

/** The id of a resource, MurmurHash64B of its lower-case path, by which demos name it. */
export function resourceId(path) {
  const bytes = Buffer.from(path.toLowerCase()), M = 0x5bd1e995;
  const mix = (h, k) => {
    k = Math.imul(k, M);
    return Math.imul(h, M) ^ Math.imul(k ^ (k >>> 24), M);
  };
  let a = 0xedabcdef ^ bytes.length, b = 0, i = 0;
  for (; i + 8 <= bytes.length; i += 8) {
    a = mix(a, bytes.readInt32LE(i));
    b = mix(b, bytes.readInt32LE(i + 4));
  }
  if (i + 4 <= bytes.length) {
    a = mix(a, bytes.readInt32LE(i));
    i += 4;
  }
  for (let k = bytes.length - i - 1; k >= 0; k--) b ^= bytes[i + k] << (8 * k);
  if (i < bytes.length) b = Math.imul(b, M);
  a = Math.imul(a ^ (b >>> 18), M);
  b = Math.imul(b ^ (a >>> 22), M);
  a = Math.imul(a ^ (b >>> 17), M);
  b = Math.imul(b ^ (a >>> 19), M);
  return (BigInt(a >>> 0) << 32n) | BigInt(b >>> 0);
}

function slotOf(path) {
  const fold = (h) => h ^ (h >> 33n);
  let h = fold(resourceId(path));
  h = fold(BigInt.asUintN(64, h * 0xff51afd7ed558ccdn));
  h = fold(BigInt.asUintN(64, h * 0xc4ceb9fe1a85ec53n));
  return Number(h & 0xffffffffn);
}

/** The clips of an animation graph in the order demos number them: the order of the hash table the game keeps them in. */
export function clipTable(graph, resources) {
  const paths = new Set();
  const visit = (name) => {
    for (const path of resources.get(name) ?? []) {
      paths.add(path);
      if (resources.has(path)) visit(path);
    }
  };
  visit(graph);
  let slots = Array(32).fill(undefined), count = 0;
  const insert = (path) => {
    const home = slotOf(path) % slots.length;
    let free = home;
    while (slots[free]) free = (free + 1) % slots.length;
    // The newcomer takes the slot, and whoever held it moves on.
    slots[free] = slots[home];
    slots[home] = path;
  };
  for (const path of paths) {
    if ((count + 1) * 4 > slots.length * 3) {
      const held = slots.filter(Boolean).reverse();
      slots = Array(slots.length * 2).fill(undefined);
      held.forEach(insert);
    }
    insert(path);
    count++;
  }
  return slots.filter(Boolean);
}

/** The strings or numbers of the list `name` in a decompiled resource. */
export const listOf = (text, name) => [...(text.match(new RegExp(`\\b${name} =\\s*\\[([^\\]]*)\\]`))?.[1] ?? '').matchAll(/"([^"]*)"|([\d.]+)/g)].map(([, string, number]) => string ?? number);

/** What a model resource says of itself: its animation graph, its skins, the mesh groups of its parts and the pieces it breaks into. */
export function modelInfo(text) {
  const graphs = new Map([...text.matchAll(/m_sIdentifier = "([^"]*)"\s*m_hGraph = resource:"([^"]*)"/g)].map(([, id, path]) => [id, path]));
  const detail = listOf(text, 'm_refLODGroupMasks');
  const skins = [...(text.match(/^\tm_materialGroups =[\s\S]*?^\t\]/m)?.[0] ?? '').matchAll(/m_name = "([^"]*)"\s*m_materials =\s*\[([^\]]*)\]/g)]
    .map(([, name, list]) => ({ name: name.toLowerCase(), materials: [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]) }));
  const broken = text.slice(text.search(/\bbreak_list =/));
  const commands = new Map([...text.matchAll(/\{[^{}]*\bbreak_command = "(\w+)"[^{}]*\}/g)].reverse().map(([block, command]) => [command, block]));
  const force = (command) => ['scale', 'randomize'].map((name) => Number(commands.get(command)?.match(new RegExp(`burst_${name} = ([\\d.]+)`))?.[1] ?? 0));
  const pieces = [...broken.matchAll(/\bmodel = resource:"([^"]+)"[^{}]*?fadetime = ([\d.]+)[^{}]*?random_spawn_chance = ([\d.]+)/g)]
    .map(([, path, fade, chance]) => ({ path, fade: Number(fade), chance: Number(chance) }));
  return {
    burst: [...force('break_uniform_burst'), Number(/center_on_damage_point = true/.test(commands.get('break_uniform_burst'))), ...force('break_twist_pieces')],
    puff: commands.get('break_create_particle')?.match(/\bname = resource:"([^"]+)"/)?.[1],
    pieces: /\bbreak_list =/.test(text) ? pieces : [],
    // Camps get their own graph where a model has several.
    graph: graphs.get('Neutrals') ?? graphs.get(''),
    masks: listOf(text, 'm_refMeshGroupMasks').filter((_, i) => Number(detail[i] ?? 1) & 1).map((mask) => Number(BigInt.asUintN(32, BigInt(mask)))),
    skins,
  };
}

/** The sequences a model without a graph has of its own, in the order entities number them, with their seconds. */
export function modelSequences(sequences, animations) {
  const seconds = new Map(animations.split(/^\t\t\tm_name = "/m).slice(1).map((text) => {
    const [, frames] = text.match(/m_nFrames = (\d+)/) ?? [], [, fps] = text.match(/\bfps = ([\d.]+)/) ?? [];
    return [text.slice(0, text.indexOf('"')), Math.max(1, frames - 1) / fps];
  }));
  return [...sequences.split('m_localMultiSeqDescArray')[0].matchAll(/^\t\t\tm_sName = "([^"]+)"\s*m_flags/gm)].map(([, name]) => ({ name, seconds: seconds.get(name) || 0 }));
}

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const byte = (c) => Math.round(255 * Math.min(1, Math.max(0, c)));
export const saturate = (rgb, amount) => {
  const gray = 0.0804 * rgb[0] + 0.9103 * rgb[1] + 0.0093 * rgb[2];
  return rgb.map((c) => gray + (c - gray) * amount);
};

/** What a parameter that follows the unit comes to: numbers, or GLSL over unitTime, unitHealth and unitInvulnerable. */
export function dynamicValue(text) {
  const variables = new Map();
  let result = '';
  for (const statement of text.replace(/\\n/g, ' ').split(';')) {
    const [, name, value] = statement.match(/^\s*(?:(\w+) = |return )(.+?)\s*$/) ?? [];
    if (!value) continue;
    const code = value.replace(/\bv\d+\b/g, (variable) => variables.get(variable) ?? variable);
    if (name) variables.set(name, `(${code})`);
    else result = code;
  }
  // Only the walker asks for this state, which none is in in the demos.
  result = result.replace(/^\$ent_weakened \? .* : /, '').replace(/\bfloat(?=[234]\()/g, 'vec').replace(/\btime\(\)|\btime\b/g, 'unitTime')
    .replace(/\$ent_health/g, 'unitHealth').replace(/\bfrac\(/g, 'fract(').replace(/(?<![\w.])(\d+)(?![\w.])/g, '$1.0').replace(/(?<![\w.])\.(?=\d)/g, '0.')
    .replace(/\$ent_invuln\b/g, 'unitInvulnerable > 0.5');
  const numbers = result.match(/^(?:vec\d\()?([-\d.,\s]+)\)?$/)?.[1].split(',').map(Number);
  return numbers ?? (result && !result.includes('$') ? result : undefined);
}

/** Leaves each vertex its place in the bind pose, in Source units, and how much of the shaking it takes. */
async function sampleJitter(document, primitives, { file, flat }) {
  const { data, info } = file ? await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true }) : {};
  for (const primitive of primitives) {
    const positions = primitive.getAttribute('POSITION'), uvs = primitive.getAttribute('TEXCOORD_0');
    const values = new Float32Array(positions.getCount() * 4);
    for (let i = 0; i < positions.getCount(); i++) {
      const [x, y, z] = positions.getElement(i, []), uv = file ? uvs.getElement(i, []) : [];
      const [column, row] = uv.map((c, k) => Math.min([info.width, info.height][k] - 1, Math.floor((c - Math.floor(c)) * [info.width, info.height][k])));
      values.set([z / 0.0254, x / 0.0254, y / 0.0254, file ? data[(row * info.width + column) * info.channels] / 255 : flat[0]], i * 4);
    }
    primitive.setAttribute('_JITTER', document.createAccessor().setType('VEC4').setArray(values).setBuffer(document.getRoot().listBuffers()[0]));
  }
}

/**
 * Paints a glTF material as pbr.vfx does its vmat, decompiled under `root`. Returns what a vertex color goes through first.
 * What glTF has no name for is left to the viewer in the extras, with expressions where it follows the state of the unit.
 */
export async function paint(document, material, root, path, primitives) {
  const text = readFileSync(join(root, path), 'utf8');
  const [settings, dynamic = ''] = text.split('"DynamicParams"');
  const value = (name) => settings.match(new RegExp(`"${name}1?"\\s+"([^"]*)"`))?.[1];
  const live = (name) => dynamicValue(dynamic.match(new RegExp(`"${name}1?"\\s+"([^"]*)"`))?.[1] ?? '');
  const vector = (name, fallback) => {
    const now = live(name);
    return Array.isArray(now) ? now : value(name)?.match(/-?[\d.]+(?:e-?\d+)?/g)?.slice(0, 3).map(Number) ?? fallback;
  };
  const number = (name, fallback = 0) => vector(name, [fallback])[0];
  const expression = (name) => [live(name)].find((code) => typeof code === 'string');
  /** A texture slot, which holds either an image or one flat color. */
  const slot = async (name) => {
    const source = value(`Texture${name}`);
    if (!source?.endsWith('.png')) return { flat: vector(`Texture${name}`, [1, 1, 1]) };
    const file = join(root, source);
    if (!existsSync(file)) return { flat: [1, 1, 1] };
    const { width, height } = await sharp(file).metadata();
    if (width * height > 1) return { file, width, height };
    const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
    return { flat: [0, 1, 2].map((k) => data[k % info.channels] / 255) };
  };
  const pixels = async ({ file, flat }, width, height, channels) => {
    if (!file) return { at: (_, k) => byte(flat[k]) };
    const { data, info } = await sharp(file).removeAlpha().resize(width, height, { fit: 'fill' }).toColourspace(channels === 1 ? 'b-w' : 'srgb').raw().toBuffer({ resolveWithObject: true });
    return { at: (i, k) => data[i * info.channels + (k % info.channels)] };
  };
  /** One image for up to three slots, a channel each. */
  const packed = async (name, slots) => {
    const width = Math.max(...slots.map((s) => s.width ?? 1)), height = Math.max(...slots.map((s) => s.height ?? 1));
    const layers = await Promise.all([0, 1, 2].map((k) => pixels(slots[k] ?? slots[0], width, height, 1)));
    const out = Buffer.alloc(width * height * 3);
    for (let i = 0; i < out.length; i++) out[i] = layers[i % 3].at((i - (i % 3)) / 3, 0);
    const image = new Uint8Array(await sharp(out, { raw: { width, height, channels: 3 } }).png().toBuffer());
    return document.createTexture(`${path} ${name}`).setImage(image).setMimeType('image/png');
  };

  const color = await slot('Color');
  // Glass with a picture on it, McGinnis's wall, is so dark that nothing shows through.
  const glass = !!number('F_GLASS') && !color.file;
  const cutout = !!number('F_ALPHA_TEST'), blend = glass || !!number('F_TRANSLUCENT');
  let cover = cutout || (blend && !glass) ? await slot('Translucency') : { flat: [1, 1, 1] };
  // Compiled as opaque: nothing would be left to draw.
  if (cover.flat && !Math.max(...cover.flat)) cover = { flat: [1, 1, 1] };
  const mask = number('g_bMaskColorTint') ? await slot('TintMask') : { flat: [1, 1, 1] };
  const extras = {};
  const short = (values) => values.map((v) => (typeof v === 'number' ? Number(v.toFixed(4)) : v));
  /** How a layer lies over the surface: its scale, and how far and in what steps it slides a second. */
  const layer = (scale, speed, step) => short([...(number('F_ENABLE_TEXTURE_TRANSFORMS') ? vector(scale, [1, 1]) : [1, 1]).slice(0, 2), ...vector(speed, [0, 0]).slice(0, 2), number(step)]);
  // Up to three more textures share one image: the second layer of the cover, the detail and the mask of the detail.
  const more = [], none = { flat: [0] };
  let second = 0;
  if ((cutout || blend) && number('F_ADVANCED_TRANSLUCENCY')) {
    const alt = await slot('AltTranslucency');
    const [first, last] = [0, 1].map((i) => layer(`g_vTranslucentTexcoordScale${i}_`, `g_vTranslucentScrollSpeed${i}_`, `g_flTranslucentScrollQuantize${i}_`));
    if (cover.file || alt.file) extras.cover = { mode: number('g_nTranslucencyBlendMode'), first: cover.file ? first : last, second: !cover.file ? cover.flat[0] : alt.file ? last : alt.flat[0] };
    if (cover.file && alt.file) more[0] = alt;
    second = number(cover.file ? 'g_bUseSecondaryUvForTranslucency' : 'g_bUseSecondaryUvForAltTranslucency');
    if (!cover.file) cover = alt;
  }
  const correction = expression('g_vAlbedoContrastSaturationBrightness');
  const [contrast, saturation, brightness] = correction ? [1, 1, 1] : vector('g_vAlbedoContrastSaturationBrightness', [1, 1, 1]);
  const still = vector('g_vColorTint', [1, 1, 1]);
  // The tint goes over the corrected color. The texture's alpha tells the viewer how much of it each place takes.
  const wash = expression('g_vColorTint') ?? (correction && still.some((c) => c !== 1) ? `vec3(${still.map((c) => c.toFixed(4))})` : undefined);
  const tint = wash ? [1, 1, 1] : still.map(toLinear);

  const blending = number('F_DETAIL') ? number('g_flDetailBlendFactor') : 0;
  const detail = blending > 0 ? await slot('Detail') : { flat: [0, 0, 0] }, detailMask = blending > 0 ? await slot('DetailMask') : detail;
  const detailTint = vector('g_vDetailColorTint', [1, 1, 1]).map((c) => toLinear(c) * blending);
  // Detail that adds to the color lies still. The rest adds to the glow and slides over it.
  const baked = detail.file && !number('g_nDetailBlendMode');
  if (detail.file && !baked) {
    more.push(...(more.length ? [] : [none]), detail, detailMask);
    extras.detail = { tint: short(detailTint), scale: vector('g_vDetailTexCoordScale', [1, 1]).slice(0, 2), offset: expression('g_vDetailTexCoordOffset') ?? 'vec2(0.0)' };
  }

  const sources = [color, cover, mask, ...(baked ? [detail] : [])].filter(({ file }) => file);
  let factor = [1, 1, 1];
  const vertexColors = !!(number('F_VERTEX_COLOR') || number('F_PAINT_VERTEX_COLORS'));
  let texture = null;
  if (sources.length) {
    const width = Math.max(...sources.map((s) => s.width)), height = Math.max(...sources.map((s) => s.height));
    const [base, alpha, amount] = [await pixels(color, width, height, 3), await pixels(cover, width, height, 1), await pixels(mask, width, height, 1)];
    const [added, where] = baked ? [await pixels(detail, width, height, 3), await pixels(detailMask, width, height, 1)] : [];
    const out = Buffer.alloc(width * height * 4);
    const linear = Float32Array.from({ length: 256 }, (_, i) => toLinear(i / 255));
    const average = [0, 0, 0];
    for (let i = 0; i < width * height; i++) for (let k = 0; k < 3; k++) average[k] += linear[base.at(i, k)] / (width * height);
    // A mask leaves the texture darker than its brightest part allows for, which the factor makes up.
    const peak = mask.file ? Math.max(1, ...tint) : 1;
    for (let i = 0; i < width * height; i++) {
      let rgb = [0, 1, 2].map((k) => (linear[base.at(i, k)] - average[k]) * contrast + average[k]);
      if (color.file) rgb = saturate(rgb, saturation);
      const share = mask.file ? amount.at(i, 0) / 255 : 0;
      for (let k = 0; k < 3; k++) {
        const drawn = rgb[k] * (1 + (tint[k] - 1) * share) + (baked ? linear[added.at(i, k)] * detailTint[k] * where.at(i, 0) / 255 : 0);
        out[i * 4 + k] = byte(toSrgb(Math.max(0, drawn / peak)));
      }
      out[i * 4 + 3] = wash && !blend && !cutout ? amount.at(i, 0) : alpha.at(i, 0);
    }
    if (correction) extras.average = average.map((c) => Number(c.toFixed(4)));
    const png = await sharp(out, { raw: { width, height, channels: 4 } }).png().toBuffer();
    texture = document.createTexture(path).setImage(new Uint8Array(png)).setMimeType('image/png');
    factor = [peak, peak, peak];
  } else {
    factor = saturate(color.flat.map(toLinear), saturation);
  }
  const share = mask.file ? 0 : mask.flat[0];
  factor = factor.map((c, k) => c * brightness * (1 + (tint[k] - 1) * share));
  if (correction) extras.correction = correction;
  if (wash) extras.wash = wash;
  if (number('F_USE_NPR_LIGHTING')) {
    const { file, flat } = await slot('NprTramsissiveColor');
    const dark = file && (await sharp(file).stats()).channels.every(({ max }) => max < 3);
    // Where this is a texture, it is the color texture itself.
    extras.transmissive = file && !dark ? [] : dark ? [0, 0, 0] : flat.map((c) => Number(toLinear(c).toFixed(4)));
  }

  const rough = await slot('Roughness');
  let metal = value('TextureMetalness') ? await slot('Metalness') : none;
  // Compression left specks of metal on many textures that have none.
  if (metal.file && (await sharp(metal.file).stats()).channels[0].max < 5) metal = none;
  material.setMetallicRoughnessTexture(rough.file || metal.file ? await packed('surface', [none, rough, metal]) : null)
    .setRoughnessFactor(rough.file || metal.file ? 1 : rough.flat[0]).setMetallicFactor(rough.file || metal.file ? 1 : metal.flat[0]);
  if (number('F_NO_SPECULAR_AT_FULL_ROUGHNESS')) extras.matte = true;

  // Clear glass shows only what it reflects, and colored glass what it takes away.
  const reflectance = number('g_flGlassReflectance', 0.04);
  const opacity = glass ? Math.max(reflectance, 1 - color.flat.map(toLinear).reduce((a, b) => a + b) / 3) : blend ? number('g_flOpacityScale', 1) : 1;
  material.setBaseColorTexture(texture);
  material.getBaseColorTextureInfo()?.setTexCoord(second);
  material.setBaseColorFactor([...factor, opacity]).setAlphaMode(blend ? 'BLEND' : cutout ? 'MASK' : 'OPAQUE');
  material.setDoubleSided(!!number('F_RENDER_BACKFACES'));
  if (cutout) material.setAlphaCutoff(number('g_flAlphaTestReference', 0.5));
  if (cutout && expression('g_flAlphaTestReference')) extras.cutoff = expression('g_flAlphaTestReference');
  if (number('F_ADDITIVE_BLEND')) extras.additive = true;
  if (number('F_WRITE_DEPTH_BEFORE_ALPHA_BLENDING')) extras.solid = true;
  if (number('F_DO_NOT_CAST_SHADOWS')) extras.shadowless = true;
  // three.js would load it as a kind of material that has no glow.
  material.setExtension('KHR_materials_unlit', null);
  if (number('F_UNLIT')) extras.unlit = true;
  if (blend && number('g_flAlphaAnglePower')) extras.angle = number('g_flAlphaAnglePower');

  const glow = expression('g_flSelfIllumScale') ?? number('g_flSelfIllumScale') * 2 ** number('g_flSelfIllumBrightness') / (glass ? opacity : 1);
  const lit = number('F_SELF_ILLUM') && glow !== 0 ? await slot('SelfIllumMask') : { flat: [0, 0, 0] };
  material.setEmissiveTexture(null).setEmissiveFactor([0, 0, 0]).setExtension('KHR_materials_emissive_strength', null);
  if (lit.file || lit.flat[0] > 0.01) {
    if (lit.file) material.setEmissiveTexture(document.createTexture(`${path} glow`).setImage(new Uint8Array(await sharp(lit.file).removeAlpha().png().toBuffer())).setMimeType('image/png'));
    material.setEmissiveFactor(vector('g_vSelfIllumTint', [1, 1, 1]).map(toLinear));
    const place = layer('g_vSelfIllumTexcoordScale', 'g_vSelfIllumScrollSpeed', 'g_flSelfIllumScrollQuantize'), slide = expression('g_vSelfIllumScrollSpeed');
    const edge = vector('g_vSelfIllumFresnelMaskTint', [1, 1, 1]).map(toLinear);
    extras.glow = {
      scale: glow, own: number('g_flSelfIllumAlbedoFactor'), mask: lit.file ? 1 : lit.flat[0],
      ...(slide || `${place}` !== '1,1,0,0,0' ? { place: slide ? [place[0], place[1], slide, slide, 0] : place } : {}),
      ...(edge.some((c) => c !== 1) ? { edge: short([...edge, ...vector('g_vSelfIllumFresnelMaskRange', [0, 1]).slice(0, 2), number('g_flSelfIllumFresnelMaskExponent', 5)]) } : {}),
    };
  }

  if (more.length) {
    const carrier = document.createExtension(KHRMaterialsDiffuseTransmission).createDiffuseTransmission().setDiffuseTransmissionTexture(await packed('layers', more));
    carrier.getDiffuseTransmissionTextureInfo().setTexCoord(second);
    material.setExtension('KHR_materials_diffuse_transmission', carrier);
  }

  if (number('F_JITTER_VERTICES')) {
    const wave = (letter) => ({
      frequency: vector(`g_vJitterFrequencies${letter}`, [0, 0, 0]), speed: expression(`g_flJitterSpeed${letter}`) ?? number(`g_flJitterSpeed${letter}`),
      amplitude: ['X', 'Y', 'Z'].flatMap((axis) => vector(`g_vJitterAmplitudes${axis}${letter}`, [0, 0, 0])),
    });
    const reach = await slot('JitterMask'), local = number('F_JITTER_VERTICES') === 2;
    const jitter = {
      a: wave('A'), b: wave('B'), base: expression('g_vJitterExpression') ?? vector('g_vJitterExpression', [0, 0, 0]),
      step: number('g_flJitterQuantizeDisplacement'), frame: number('g_flJitterQuantizeTime'), local, mask: live('g_tJitterMask') ?? (reach.file ? 1 : reach.flat[0]),
    };
    const moves = typeof jitter.base === 'string' || [...jitter.base, ...jitter.a.amplitude, ...jitter.b.amplitude].some(Boolean);
    if (moves && jitter.mask !== 0) {
      extras.jitter = jitter;
      if (local || reach.file) await sampleJitter(document, primitives, reach);
    }
  }

  const scroll = vector('g_vAlbedoScrollSpeed', [0, 0]).slice(0, 2);
  if (scroll.some(Boolean)) extras.scroll = scroll;
  material.setExtras(extras);
  return { vertexColors, saturation: color.file ? 1 : saturation };
}
