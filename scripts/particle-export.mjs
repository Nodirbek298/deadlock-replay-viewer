// Turns the game's particle systems into the compact form src/viewer/effects.ts plays.

import { existsSync } from 'node:fs';
import { join } from 'node:path';

const curvePoints = (curve) => (curve?.m_spline ?? []).map((p) => [p.x, p.y, p.m_flSlopeIncoming, p.m_flSlopeOutgoing]);

/**
 * The ambient effect of each kind of pickup in misc.vdata, and what the game's code hands it: its color, its size and which icon it shows.
 * For those that fly to a hero, also how, and the effect they start with.
 */
export function pickupParticles(misc, resourceId, subclassId) {
  const pickups = {};
  const id = (path) => path && resourceId(path).toString();
  for (const [name, { _class: kind, m_friendlyParticle: ours, m_enemyParticle: theirs, m_sFriendlyGlowParticle: secured, m_sEnemyGlowParticle: denied, m_Color: color, m_flParticleRadius: size, m_iTempParticleSheetIndex: icon, ...more }] of Object.entries(misc)) {
    const pickup = kind === 'item_xp' ? { ours: id(secured), theirs: id(denied) }
      : /^citadel_pickup(?!.*spawner)/.test(kind) && { ours: id(ours), theirs: theirs === ours ? undefined : id(theirs), color: color?.slice(0, 3) ?? [255, 255, 255], size: size ?? 0, icon: icon ?? 0 };
    if (pickup && more.m_VacuumToPlayerSpeedCurve) {
      pickup.claim = id(more.m_vacuumStartParticle);
      // Both speeds are ranges, but only dropped_necro_pickup has different ends.
      pickup.pull = {
        toward: curvePoints(more.m_VacuumToPlayerSpeedCurve), aside: curvePoints(more.m_VacuumInitialVelSpeedCurve),
        up: more.m_flInitialVacuumUpSpeed[0], side: more.m_flInitialVacuumSideSpeed[0],
      };
    }
    if (pickup.ours) pickups[subclassId(name.toLowerCase())] = pickup;
  }
  return pickups;
}

/** Reads KV3 text as written by Source2Viewer-CLI. Resource references become their path. */
export function parseKv3(text) {
  const token = /\s+|,|\/\/[^\n]*|"""([^]*?)"""|"((?:\\.|[^"\\])*)"|[{}[\]=]|[^\s,{}[\]="]+/g;
  token.lastIndex = text.indexOf('-->') + 3;
  let string;
  const next = () => {
    for (;;) {
      const match = token.exec(text);
      if (!match) throw new Error('Unexpected end of KV3 text.');
      const [all, block, quoted] = match;
      if (/^(\s|,|\/\/)/.test(all)) continue;
      string = block ?? quoted?.replace(/\\(.)/g, '$1');
      return all;
    }
  };
  const value = (first) => {
    if (string !== undefined) return string;
    if (first === '{') {
      const object = {};
      for (let key = next(); key !== '}' || string !== undefined; key = next()) {
        const name = string ?? key;
        next();
        object[name] = value(next());
      }
      return object;
    }
    if (first === '[') {
      const list = [];
      for (let item = next(); item !== ']' || string !== undefined; item = next()) list.push(value(item));
      return list;
    }
    if (first.endsWith(':')) return value(next());
    if (first === 'true' || first === 'false') return first === 'true';
    if (first === 'null') return null;
    const number = Number(first);
    return Number.isNaN(number) ? first : number;
  };
  return value(next());
}

const round = (value) => typeof value === 'number' ? Number(value.toPrecision(6)) : value;
const deepRound = (value) => Array.isArray(value) ? value.map(deepRound) : round(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Fields each kind of scalar input reads, with the game's defaults, which are left out. */
const SCALAR_FIELDS = {
  RANDOM_UNIFORM: { flRandomMin: 0, flRandomMax: 1, bHasRandomSignFlip: false, nRandomSeed: -1, nRandomMode: 'PF_RANDOM_MODE_CONSTANT' },
  RANDOM_BIASED: { flRandomMin: 0, flRandomMax: 1, bHasRandomSignFlip: false, nRandomSeed: -1, nRandomMode: 'PF_RANDOM_MODE_CONSTANT', nBiasType: 'PF_BIAS_TYPE_STANDARD', flBiasParameter: 0 },
  CONTROL_POINT_COMPONENT: { nControlPoint: 0, nVectorComponent: 0 },
  PARTICLE_FLOAT: { nScalarAttribute: 3 },
  PARTICLE_INITIAL_FLOAT: { nScalarAttribute: 3 },
  PARTICLE_NOISE: { nNoiseInputVectorAttribute: 0, flNoiseOutputMin: 0, flNoiseOutputMax: 1, flNoiseScale: 0.1, vecNoiseOffsetRate: [0, 0, 0], flNoiseOffset: 0, nNoiseOctaves: 1, nNoiseType: 'PF_NOISE_TYPE_PERLIN', nNoiseModifier: 'PF_NOISE_MODIFIER_NONE' },
};
const MAP_FIELDS = {
  MULT: { flMultFactor: 1 },
  REMAP: { flInput0: 0, flInput1: 1, flOutput0: 0, flOutput1: 1, nInputMode: 'PF_INPUT_MODE_CLAMPED', nBiasType: 'PF_BIAS_TYPE_STANDARD', flBiasParameter: 0 },
  NOTCHED: { flNotchedRangeMin: 0, flNotchedRangeMax: 1, flNotchedOutputOutside: 0, flNotchedOutputInside: 1 },
  CURVE: { nInputMode: 'PF_INPUT_MODE_CLAMPED' },
  MOD: { flMultFactor: 1 },
};
const VECTOR_FIELDS = {
  CP_VALUE: { nControlPoint: 0, vCPValueScale: [1, 1, 1] },
  CP_RELATIVE_POSITION: { nControlPoint: 0, vCPRelativePosition: [0, 0, 0] },
  CP_RELATIVE_DIR: { nControlPoint: 0, vCPRelativeDir: [1, 0, 0] },
  PARTICLE_VECTOR: { nVectorAttribute: 6, vVectorAttributeScale: [1, 1, 1] },
  PARTICLE_INITIAL_VECTOR: { nVectorAttribute: 6, vVectorAttributeScale: [1, 1, 1] },
  PARTICLE_VELOCITY: { vVectorAttributeScale: [1, 1, 1] },
  RANDOM_UNIFORM: { vRandomMin: [0, 0, 0], vRandomMax: [0, 0, 0] },
  RANDOM_UNIFORM_OFFSET: { vRandomMin: [0, 0, 0], vRandomMax: [0, 0, 0] },
};

function pick(source, fields, out) {
  for (const [name, fallback] of Object.entries(fields)) {
    const value = source['m_' + name];
    if (value !== undefined && !same(value, fallback)) out[name] = typeof value === 'string' ? value.replace(/^PF_(RANDOM_MODE|INPUT_MODE|BIAS_TYPE|NOISE_TYPE|NOISE_MODIFIER)_/, '') : deepRound(value);
  }
  return out;
}

function scalarInput(source) {
  const type = source.m_nType.replace('PF_TYPE_', '');
  const map = (source.m_nMapType ?? 'PF_MAP_TYPE_DIRECT').replace('PF_MAP_TYPE_', '');
  if (type === 'LITERAL') return round(source.m_flLiteralValue ?? 0);
  if (type === 'INVALID') return undefined;
  const out = pick(source, SCALAR_FIELDS[type] ?? {}, { type });
  if (map !== 'DIRECT') {
    out.map = map;
    pick(source, MAP_FIELDS[map] ?? {}, out);
    if (map === 'CURVE') out.curve = (source.m_Curve?.m_spline ?? []).map((p) => [p.x, p.y, p.m_flSlopeIncoming, p.m_flSlopeOutgoing].map(round));
  }
  return out;
}

const color = ([r, g, b]) => [r, g, b].map((v) => round(v / 255));
const gradient = (source) => (source?.m_Stops ?? []).map((stop) => [round(stop.m_flPosition ?? 0), ...color(stop.m_Color ?? [255, 255, 255]), round((stop.m_Color?.[3] ?? 255) / 255)]);

function vectorInput(source) {
  const type = source.m_nType.replace('PVEC_TYPE_', '');
  if (type === 'LITERAL') return deepRound(source.m_vLiteralValue ?? [0, 0, 0]);
  if (type === 'LITERAL_COLOR') return color(source.m_LiteralColor ?? [0, 0, 0]);
  const out = pick(source, VECTOR_FIELDS[type] ?? {}, { type });
  if (type === 'FLOAT_COMPONENTS') out.components = ['X', 'Y', 'Z'].map((axis) => compact(source['m_FloatComponent' + axis]) ?? 0);
  if (type.startsWith('FLOAT_INTERP')) {
    out.at = compact(source.m_FloatInterp) ?? 0;
    if (type === 'FLOAT_INTERP_GRADIENT') out.gradient = gradient(source.m_Gradient);
    else Object.assign(out, { from: deepRound(source.m_vInterpOutput0), to: deepRound(source.m_vInterpOutput1), low: source.m_flInterpInput0, high: source.m_flInterpInput1 });
  }
  return out;
}

const PREFIXES = /^(PARTICLE_OUTPUT_BLEND_MODE|SPRITECARD_TEXTURE_PP_SCALE|SPRITECARD_TEXTURE_CHANNEL_MIX|SPRITECARD_TEXTURE_BLEND|SPRITECARD_TEXTURE|PARTICLE_SET|PARTICLE_ORIENTATION|PARTICLE_ALPHA_REFERENCE|PARTICLE_DEPTH_FEATHERING|PARTICLE_ENDCAP|VECTOR_FLOAT_EXPRESSION|VECTOR_EXPRESSION|SCALAR_EXPRESSION|ANIMATION_TYPE|PARTICLE_COLOR_BLEND|PARTICLE_CP_AXIS)_/;
const COLOR_FIELD = /^m_(Color|OutlineColor|TintM|DefaultHSVColor)/;

function compact(value, key = '') {
  if (Array.isArray(value)) {
    if (COLOR_FIELD.test(key) && typeof value[0] === 'number') return color(value);
    return value.map((item) => compact(item));
  }
  if (typeof value === 'string') return value.replace(PREFIXES, '');
  if (typeof value !== 'object' || value === null) return round(value);
  if (value.m_nType?.startsWith('PF_TYPE_')) return scalarInput(value);
  if (value.m_nType?.startsWith('PVEC_TYPE_')) return vectorInput(value);
  if (value.m_Stops) return gradient(value);
  const out = {};
  for (const [name, item] of Object.entries(value)) {
    if (name === 'm_Notes' || name === 'm_nToolsState' || item === null || item === '') continue;
    const small = compact(item, name);
    if (small !== undefined) out[name.replace(/^m_/, '')] = small;
  }
  return out;
}

const LISTS = {
  m_PreEmissionOperators: 'pre', m_Emitters: 'emit', m_Initializers: 'init', m_Operators: 'op',
  m_ForceGenerators: 'force', m_Constraints: 'constrain', m_Renderers: 'render',
};
const SYSTEM_FIELDS = [
  'm_nMaxParticles', 'm_nInitialParticles', 'm_flConstantRadius', 'm_flConstantLifespan', 'm_flConstantRotation', 'm_flConstantRotationSpeed',
  'm_ConstantColor', 'm_ConstantNormal', 'm_nConstantSequenceNumber', 'm_nMinimumFrames', 'm_flPreSimulationTime', 'm_nGroupID',
  'm_flMaxDrawDistance', 'm_bShouldSort', 'm_flDepthSortBias',
];

/** What the engine draws where a file names no texture. */
const DEFAULT_TEXTURE = 'materials/particle/base_sprite.vtex';

/**
 * Where the game's code puts the control points of an effect that it attaches to an entity, by the name of the setup:
 * the point, then the attachment it follows, '' for the entity's origin or null for a fixed value, and an offset and angles.
 */
export function controlPointSetups(source) {
  const setups = {};
  for (const { m_name, m_drivers = [] } of source.m_controlPointConfigurations ?? []) {
    const points = m_drivers.flatMap(({ m_iControlPoint: point = 0, m_iAttachType: type = '', m_attachmentName: name = '', m_vecOffset: offset, m_angOffset: angles }) => {
      const fixed = type === 'PATTACH_WORLDORIGIN';
      // Its own point is always the entity: a file that fixes it only does so for the editor's preview.
      if (fixed && (!point || !(offset || angles))) return [];
      return [[point, fixed ? null : name.toLowerCase(), ...(offset || angles ? [deepRound(offset ?? [0, 0, 0])] : []), ...(angles ? [deepRound(angles)] : [])]];
    });
    if (points.length) setups[m_name] = points;
  }
  return setups;
}

/** How files of public/game/fx/textures are named. */
export const particleTexture = (path) => path.replace(/^materials\//, '').replace(/\.\w+$/, '').replaceAll('/', '-');

/**
 * Writes the textures that effects like burning lay over the whole body: tables that change its colors, as their layers below
 * each other, bumps, and roughness and metal together as red and green. `image` tells where a texture was extracted to, without the ending.
 */
export async function writeStatusTextures(systems, image, folder) {
  const { default: sharp } = await import('sharp');
  const write = (from, name, options) => from.webp(options).toFile(join(folder, `${name}.webp`));
  for (const [path, { render = [] }] of systems) {
    const look = render.find((item) => item.class === 'RenderStatusEffectCitadel');
    if (!look) continue;
    const { pTextureColorWarp: warp, pTextureNormal: bumps, pTextureRoughness: roughness, pTextureMetalness: metal, pTextureSelfIllum: light, pTextureDetail: detail } = look;
    if (warp) {
      const layers = existsSync(`${image(warp)}.png`) ? [`${image(warp)}.png`] : [];
      while (existsSync(`${image(warp)}_z${String(layers.length).padStart(3, '0')}.png`)) layers.push(`${image(warp)}_z${String(layers.length).padStart(3, '0')}.png`);
      const { width, height } = await sharp(layers[0]).metadata();
      await write(sharp({ create: { width, height: height * layers.length, channels: 3, background: '#000' } })
        .composite(layers.map((input, i) => ({ input, left: 0, top: i * height }))), particleTexture(warp), { lossless: true });
    }
    if (bumps) await write(sharp(`${image(bumps)}.png`).removeAlpha(), `status-${particleTexture(bumps)}`, { quality: 90 });
    for (const file of [light, detail]) if (file) await write(sharp(`${image(file)}.png`), particleTexture(file), { quality: 90, alphaQuality: 95, exact: true });
    const parts = [roughness, metal].map((file) => file && existsSync(`${image(file)}.png`) ? `${image(file)}.png` : undefined);
    const largest = parts.find(Boolean);
    if (!largest) continue;
    const { width, height } = await sharp(largest).metadata();
    const [red, green] = await Promise.all(parts.map((file) => file
      ? sharp(file).resize(width, height, { fit: 'fill' }).extractChannel(0).raw().toBuffer() : Buffer.alloc(width * height)));
    const texels = Buffer.alloc(width * height * 3);
    for (let i = 0; i < width * height; i++) {
      texels[i * 3] = red[i];
      texels[i * 3 + 1] = green[i];
    }
    await write(sharp(texels, { raw: { width, height, channels: 3 } }), `status-${path.split('/').pop().replace('.vpcf', '')}`, { quality: 90 });
  }
}

/** The flashes of damage and healing on a body, in the order demos number them. Curves run over the flash, colors from the hit outwards or from the edge inwards. */
export function damageFlashes(generic) {
  const range = (value) => deepRound(Array.isArray(value) ? value : [value, value]);
  const curve = ({ m_spline }) => m_spline.map((p) => [p.x, p.y, p.m_flSlopeIncoming, p.m_flSlopeOutgoing].map(round));
  return Object.values(generic.m_mapDamageFlash).map((flash) => ({
    seconds: flash.m_flDuration, brightness: flash.m_flBrightness ?? 1, colors: gradient(flash.m_ColorGradient), alpha: curve(flash.m_AlphaAnimationCurve),
    ...(flash.m_bFlashHit ? { hit: {
      size: range(flash.m_flFlashHitScale), spikes: range(flash.m_nSpikeCount), sharpness: range(flash.m_flSpikeSharpness),
      turn: range(flash.m_flFlashHitRotation ?? [0, 1]), growth: curve(flash.m_RadiusScaleAnimationCurve),
    } } : {}),
  }));
}

/** One particle system without its editor data, disabled parts and textures it names but never reads. */
export function compactSystem(source) {
  const out = {};
  for (const name of SYSTEM_FIELDS) if (source[name] !== undefined) out[name.replace(/^m_/, '')] = compact(source[name], name);
  for (const [name, short] of Object.entries(LISTS)) {
    const list = (source[name] ?? []).filter((item) => !item.m_bDisableOperator);
    if (list.length) {
      out[short] = list.map(({ _class, ...rest }) => ({ class: _class.replace(/^C_(OP|INIT)_/, ''), ...compact(rest) }));
    }
  }
  for (const renderer of out.render ?? []) {
    if (renderer.vecTexturesInput) {
      renderer.vecTexturesInput = renderer.vecTexturesInput.filter((stage) => stage.bEnabled !== false).map((stage) => {
        if (stage.bReplaceTextureWithGradient) delete stage.hTexture;
        else {
          delete stage.Gradient;
          stage.hTexture ??= DEFAULT_TEXTURE;
        }
        return stage;
      });
    }
  }
  const children = (source.m_Children ?? []).filter((child) => child.m_ChildRef && !child.m_bDisableChild);
  if (children.length) {
    out.child = children.map((child) => ({
      ref: child.m_ChildRef.toLowerCase(),
      ...(child.m_flDelay ? { delay: round(child.m_flDelay) } : {}),
      ...(child.m_bEndCap ? { endCap: true } : {}),
    }));
  }
  return out;
}

const effectName = (path) => path?.toLowerCase().replace(/^particles\/|\.vpcf$/g, '') || undefined;

function weaponInfo(info) {
  const count = info.m_iBullets ?? 1, factor = info.m_flPelletScatterFactor ?? 1;
  const effects = info.m_mapImpactEffects ?? {};
  return {
    speed: info.m_flBulletSpeed, gravity: info.m_flBulletGravityScale || undefined, life: info.m_flBulletLifetime, radius: info.m_flBulletRadius,
    range: info.m_flRange,
    ...(count > 1 ? {
      bullets: Array.from({ length: count }, (_, i) => (info.m_vecScatterOffsets?.[i] ?? [0, 0]).map((v) => round(v * factor))),
      stray: info.m_flPelletScatterSpreadFactor,
    } : {}),
    tracer: effectName(info.m_szBulletTravelTracerParticle), impact: effectName(info.m_strWeaponImpactEffect),
    wall: effectName(effects.default?.m_strParticle), flesh: effectName(effects.flesh?.m_strParticle),
  };
}

/** How the bullets of each ability and unit fly and look, by the id shots carry, from the parsed entries of the .vdata files. */
export function weaponInfos(entries, id) {
  const out = {};
  for (const [name, body] of entries) {
    const { primary, boss } = body?.m_mapWeaponInfos ?? {};
    if (!primary?.m_flBulletSpeed) continue;
    const made = weaponInfo(primary);
    if (!made.tracer && !made.impact && !made.wall) continue;
    if (boss) made.lob = weaponInfo(boss);
    out[id(name.toLowerCase())] = made;
  }
  return out;
}
