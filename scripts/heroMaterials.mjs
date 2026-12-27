// Bakes the game's hero materials into glTF ones: color correction, tint and vertex paint go into the colors, and what
// glTF has no name for goes into the material's extras, which src/viewer/heroShading.ts reads.

import { KHRMaterialsDiffuseTransmission, KHRMaterialsEmissiveStrength } from '@gltf-transform/extensions';
import sharp from 'sharp';

// Color textures are sRGB; vertex colors are linear.
export const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export const toSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

const TEXTURE = 1024;
const WHITE = { width: 1, height: 1, rgb: Uint8Array.of(255, 255, 255) };
const SCALARS = ['r', 'g', 'b'];

/** An image's colors, without the alpha that would darken them when scaled, and its alpha if it has any. */
async function read(input) {
  const image = sharp(input);
  const { hasAlpha } = await image.metadata();
  const fit = (part, [width, height] = [TEXTURE, TEXTURE], how = 'inside') => part
    .resize(width, height, { fit: how, withoutEnlargement: how === 'inside' }).raw().toBuffer({ resolveWithObject: true });
  const { data, info } = await fit(image.clone().removeAlpha().toColourspace('srgb'));
  const { width, height } = info;
  const alpha = hasAlpha ? (await fit(image.clone().extractChannel('alpha'), [width, height], 'fill')).data : undefined;
  return { width, height, rgb: data, alpha };
}

const scaled = async ({ width, height, rgb }, to) => (width === to.width && height === to.height ? rgb
  : sharp(rgb, { raw: { width, height, channels: 3 } }).resize(to.width, to.height, { fit: 'fill' }).raw().toBuffer());

const png = ({ width, height, rgb, alpha }) => {
  const image = sharp(rgb, { raw: { width, height, channels: 3 } });
  return (alpha ? image.joinChannel(Buffer.from(alpha), { raw: { width, height, channels: 1 } }) : image).png({ compressionLevel: 1 }).toBuffer();
};

/** The value of a channel, from 0 to 1, when it is the same all over the image. */
function constant({ rgb }, channel) {
  let low = 255, high = 0;
  for (let i = channel; i < rgb.length; i += 3) {
    low = Math.min(low, rgb[i]);
    high = Math.max(high, rgb[i]);
  }
  return high - low > 2 ? undefined : (low + high) / 510;
}

const constants = (image) => {
  const values = [0, 1, 2].map((channel) => constant(image, channel));
  return values.includes(undefined) ? undefined : values;
};

/** The game's color correction: contrast around the texture's average, then saturation, whose luminance weights are squared, then brightness. */
export function correct([r, g, b], average, [contrast, saturation, brightness]) {
  const color = [r, g, b].map((c, k) => (c - average[k]) * contrast + average[k]);
  const gray = 0.0804 * color[0] + 0.9103 * color[1] + 0.0093 * color[2];
  return color.map((c) => Math.max(0, (gray + (c - gray) * saturation) * brightness));
}

const near = (value, usual) => [value].flat().every((v, k) => Math.abs(v - [usual].flat()[k]) < 1e-4);
const short = (value) => (Array.isArray(value) ? value.map(short) : Number(value.toFixed(4)));

function uvTransform(vectors, floats, [scaleKey, offsetKey, turnKey]) {
  const [sx, sy] = vectors[scaleKey] ?? [1, 1], [ox, oy] = vectors[offsetKey] ?? [0, 0];
  const turn = ((floats[turnKey] ?? 0) * Math.PI) / 180, c = Math.cos(turn), s = Math.sin(turn);
  const matrix = [sx * c, -sx * s, sy * s, sy * c, -0.5 * sx * (c - s) + ox + 0.5, -0.5 * sy * (s + c) + oy + 0.5];
  return near(matrix, [1, 0, 0, 1, 0, 0]) ? undefined : short(matrix);
}

/** Rewrites every material of a hero exported with its vmat and the packed textures. `textures` reads the game's own, by path. */
export async function bakeHeroMaterials(document, textures) {
  const root = document.getRoot();
  const strength = document.createExtension(KHRMaterialsEmissiveStrength);
  const transmission = document.createExtension(KHRMaterialsDiffuseTransmission);
  const materials = root.listMaterials().filter((material) => material.getExtras().vmat);
  const used = ['NprTransmissiveColor', 'TintMaskRimLightMask', 'TintMask', 'NprOutlineMask', 'JitterMask', 'Masks1', 'Detail', 'AltTranslucency'];
  const files = await textures([...new Set(materials.flatMap((material) => used.map((slot) => material.getExtras().vmat.TextureParams?.[`g_t${slot}`]).filter(Boolean)))]);
  const images = new Map();
  const load = (input) => {
    if (!images.has(input)) images.set(input, read(input));
    return images.get(input);
  };
  const baked = new Map();
  /** Materials that share a texture and bake it alike keep sharing it. */
  const texture = async (image) => {
    const data = await png(image);
    const key = data.toString('latin1');
    if (!baked.has(key)) baked.set(key, document.createTexture().setMimeType('image/png').setImage(new Uint8Array(data)));
    return baked.get(key);
  };

  for (const material of materials) {
    const { IntParams: ints = {}, FloatParams: floats = {}, VectorParams: vectors = {}, TextureParams = {} } = material.getExtras().vmat;
    const slot = (name) => (files.has(TextureParams[`g_t${name}`]) ? load(files.get(TextureParams[`g_t${name}`])) : undefined);
    const attached = (map) => (map ? load(map.getImage()) : undefined);
    const primitives = root.listMeshes().flatMap((mesh) => mesh.listPrimitives()).filter((primitive) => primitive.getMaterial() === material);
    const npr = !!ints.F_USE_NPR_LIGHTING;
    const translucent = !!(ints.F_TRANSLUCENT || ints.F_ADDITIVE_BLEND);
    /** Stores an image's red channel on the vertices, for what the vertex shader needs of it. */
    const perVertex = (semantic, { width, height, rgb }) => {
      for (const primitive of primitives) {
        const uvs = primitive.getAttribute('TEXCOORD_0'), uv = [0, 0];
        const values = Float32Array.from({ length: uvs.getCount() }, (_, i) => {
          uvs.getElement(i, uv);
          const [x, y] = [width, height].map((size, k) => Math.min(size - 1, Math.floor((uv[k] - Math.floor(uv[k])) * size)));
          return rgb[(y * width + x) * 3] / 255;
        });
        primitive.setAttribute(semantic, document.createAccessor().setType('SCALAR').setArray(values).setBuffer(root.listBuffers()[0]));
      }
    };
    const extras = {};
    const note = (key, value, usual) => {
      if (!near(value, usual)) extras[key] = short(value);
    };

    const masks = (await slot('TintMaskRimLightMask')) ?? (await slot('TintMask')) ?? WHITE;
    const base = (await attached(material.getBaseColorTexture())) ?? WHITE;
    const alpha = material.getAlphaMode() === 'OPAQUE' ? undefined : base.alpha;
    const correction = vectors.g_vAlbedoContrastSaturationBrightness1?.slice(0, 3) ?? [1, 1, 1];
    const twice = ints.g_nTextureColorTintMode1 === 2 ? 2 : 1;
    const tint = (vectors.g_vColorTint1 ?? [1, 1, 1]).slice(0, 3).map((c) => toLinear(c) * twice);
    const flat = constants(base)?.map(toLinear);
    const average = flat ?? [0, 0, 0];
    if (!flat) for (let i = 0; i < base.rgb.length; i++) average[i % 3] += (toLinear(base.rgb[i] / 255) * 3) / base.rgb.length;

    // Vertex paint multiplies the color texture, before or after its correction.
    let paintedFirst = false;
    if (ints.F_VERTEX_COLOR) {
      paintedFirst = !!ints.g_bApplyTintToVertexColors1 && !!flat && !near(correction, [1, 1, 1]);
      const amount = (floats.g_fVertexColorStrength1 ?? 1) * (ints.g_bMaskVertexColorTint1 ? constant(masks, 0) ?? 1 : 1);
      const colors = new Set(primitives.map((primitive) => primitive.getAttribute('COLOR_0')).filter(Boolean));
      for (const color of colors) {
        const source = color.getArray(), size = color.getElementSize(), kept = translucent ? 4 : 3;
        const unit = color.getNormalized() ? { 1: 255, 2: 65535 }[source.BYTES_PER_ELEMENT] ?? 1 : 1;
        const values = new Float32Array((source.length / size) * kept).fill(1);
        for (let i = 0; i < source.length / size; i++) {
          let paint = [0, 1, 2].map((k) => 1 + (toLinear(source[i * size + k] / unit) - 1) * amount);
          if (paintedFirst) paint = correct(paint.map((c, k) => c * flat[k]), flat, correction);
          values.set(paint, i * kept);
          if (kept === 4 && size === 4) values[i * 4 + 3] = source[i * size + 3] / unit;
        }
        const peak = values.reduce((high, value) => Math.max(high, value), 1);
        if (peak > 1) for (let i = 0; i < values.length; i++) if (i % kept < 3) values[i] /= peak;
        const own = document.createAccessor().setType(kept === 4 ? 'VEC4' : 'VEC3').setArray(values).setBuffer(root.listBuffers()[0]);
        for (const primitive of primitives) if (primitive.getAttribute('COLOR_0') === color) primitive.setAttribute('COLOR_0', own);
        extras.paint = peak;
      }
    }

    const paint = extras.paint ?? 1;
    delete extras.paint;
    const masked = ints.g_bMaskColorTint1 && !near(tint, [1, 1, 1]) ? constant(masks, 0) : 1;
    const tinted = (color, amount) => color.map((c, k) => c * (1 + (tint[k] - 1) * amount) * paint);
    const correctable = (color) => (paintedFirst ? [1, 1, 1] : near(correction, [1, 1, 1]) ? color : correct(color, average, correction));
    if (flat && masked !== undefined) {
      material.setBaseColorTexture(alpha ? await texture({ ...base, rgb: new Uint8Array(base.rgb.length).fill(255), alpha }) : null);
      material.setBaseColorFactor([...tinted(correctable(flat), masked), 1]);
    } else {
      const { width, height } = flat ? masks : base;
      const amounts = masked === undefined ? await scaled(masks, { width, height }) : undefined;
      const values = new Float32Array(width * height * 3);
      let peak = 1;
      for (let i = 0; i < values.length; i += 3) {
        const color = correctable(flat ?? [0, 1, 2].map((k) => toLinear(base.rgb[i + k] / 255)));
        tinted(color, amounts ? amounts[i] / 255 : masked).forEach((c, k) => {
          values[i + k] = c;
          peak = Math.max(peak, c);
        });
      }
      const rgb = Uint8Array.from(values, (c) => Math.round(toSrgb(c / peak) * 255));
      material.setBaseColorTexture(await texture({ width, height, rgb, alpha: flat ? undefined : alpha })).setBaseColorFactor([peak, peak, peak, 1]);
    }

    const packed = await attached(material.getMetallicRoughnessTexture());
    const surface = packed && constants(packed);
    material.setOcclusionTexture(null).setMetallicRoughnessTexture(null);
    if (surface || !packed) {
      note('ao', surface?.[0] ?? 1, 1);
      material.setRoughnessFactor(surface?.[1] ?? 1).setMetallicFactor(surface?.[2] ?? 0);
    } else {
      const map = await texture(packed);
      material.setMetallicRoughnessTexture(map).setOcclusionTexture(map).setRoughnessFactor(1).setMetallicFactor(1);
    }

    const normal = await attached(material.getNormalTexture());
    material.setNormalTexture(normal && !constants(normal) ? await texture({ ...normal, alpha: undefined }) : null);

    // One texture holds how much of each texel glows, takes the rim light and shows the detail texture, in place of
    // which it can hold a second layer of the alpha. No hero has both.
    const glow = ints.F_SELF_ILLUM ? floats.g_flSelfIllumScale1 ?? 1 : 0;
    const over = ints.F_ADVANCED_TRANSLUCENCY ? await slot('AltTranslucency') : undefined;
    const emission = glow ? await attached(material.getEmissiveTexture()) : undefined;
    const channels = [[emission, 0], [npr ? masks : undefined, 1], [ints.F_DETAIL ? await slot('Masks1') : over, 0]]
      .map(([image, channel]) => (image ? { image, channel, value: constant(image, channel) } : { value: 1 }));
    const [glows, rims, details] = channels;
    const varied = channels.filter(({ value }) => value === undefined).map(({ image }) => image);
    material.setEmissiveTexture(null).setEmissiveFactor([0, 0, 0]);
    if (varied.length) {
      const { width, height } = varied.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
      const rgb = new Uint8Array(width * height * 3).fill(255);
      for (const [k, { image, channel, value }] of channels.entries()) {
        if (value !== undefined) continue;
        const values = await scaled(image, { width, height });
        for (let i = 0; i < rgb.length; i += 3) rgb[i + k] = values[i + channel];
      }
      material.setEmissiveTexture(await texture({ width, height, rgb }));
      extras.masks = channels.map(({ value }, k) => (value === undefined ? SCALARS[k] : '')).join('');
    }
    if (glow && glows.value !== 0) {
      material.setEmissiveFactor((vectors.g_vSelfIllumTint1 ?? [1, 1, 1]).slice(0, 3).map(toLinear));
      material.setExtension('KHR_materials_emissive_strength', strength.createEmissiveStrength().setEmissiveStrength(short(glow)));
      note('glow', glows.value ?? 1, 1);
      note('glowAlbedo', floats.g_flSelfIllumAlbedoFactor1 ?? 1, 1);
      const edge = (vectors.g_vSelfIllumFresnelMaskTint1 ?? [1, 1, 1]).slice(0, 3).map(toLinear);
      if (!near(edge, [1, 1, 1])) {
        extras.fresnel = short([...edge, ...(vectors.g_vSelfIllumFresnelMaskRange1 ?? [0, 1]).slice(0, 2), floats.g_flSelfIllumFresnelMaskExponent1 ?? 5]);
      }
    }

    if (npr) {
      note('rim', rims.value ?? 1, 1);
      note('rimDepth', [floats.g_flNPRRimOcclusionDepthToleranceMin1 ?? 2.5, floats.g_flNPRRimOcclusionDepthToleranceRange1 ?? 0.5], [2.5, 0.5]);
      const transmissive = await slot('NprTransmissiveColor');
      const through = transmissive ? constants(transmissive)?.map(toLinear) : [0, 0, 0];
      if (through) note('transmissive', through, [0, 0, 0]);
      else {
        const layer = transmission.createDiffuseTransmission().setDiffuseTransmissionColorTexture(await texture({ ...transmissive, alpha: undefined }));
        material.setExtension('KHR_materials_diffuse_transmission', layer);
      }
      const outlineMask = (await slot('NprOutlineMask')) ?? WHITE;
      const covered = constant(outlineMask, 0);
      if (!(ints.F_DISABLE_NPR_OUTLINE || translucent || ints.F_UNLIT || ints.F_CLOAK || ints.F_GLASS || covered === 0)) {
        extras.outline = { width: short((ints.F_OVERRIDE_NPR_OUTLINE ? floats.g_flOverrideNprOutlineThickness1 ?? 0.2 : 0.1)), mask: short(covered ?? 1) };
        if (ints.F_SOLID_COLOR_OUTLINE) {
          extras.outline.tint = short((vectors.g_vSolidOutlineTint1 ?? [0.1, 0.1, 0.1]).slice(0, 3).map(toLinear));
          if (ints.F_VERTEX_COLOR && floats.g_fSolidOutlineVertexColorTint1) extras.outline.paint = short(floats.g_fSolidOutlineVertexColorTint1);
        }
        if (covered === undefined) perVertex('_OUTLINE', outlineMask);
      }
    } else extras.pbr = true;

    if (ints.F_DETAIL && floats.g_flDetailBlendFactor1 !== 0) {
      const detail = await slot('Detail');
      const level = constants(detail);
      // A detail that is the same everywhere adds to the color itself.
      const color = (vectors.g_vDetailColorTint1 ?? [1, 1, 1]).slice(0, 3).map((c, k) => toLinear(c) * (level?.[k] ?? 1));
      extras.detail = {
        mode: ints.g_nDetailBlendMode1 ?? 0,
        tint: short(color),
        blend: short((floats.g_flDetailBlendFactor1 ?? 1) * (details.value ?? 1)),
        uv: uvTransform(vectors, floats, ['g_vDetailTexCoordScale1', 'g_vDetailTexCoordOffset1', 'g_flDetailTexCoordRotation1']),
      };
      if (!level) {
        const layer = material.getExtension('KHR_materials_diffuse_transmission') ?? transmission.createDiffuseTransmission();
        layer.setDiffuseTransmissionTexture(await texture({ ...detail, alpha: undefined }));
        layer.getDiffuseTransmissionTextureInfo().setTexCoord(ints.g_bUseSecondaryUvForDetail1 ? 1 : 0);
        material.setExtension('KHR_materials_diffuse_transmission', layer);
      }
    }

    if (ints.F_UNLIT) {
      extras.unlit = true;
      // Otherwise three.js loads a kind of material that cannot carry the glow.
      material.setExtension('KHR_materials_unlit', null);
    }
    if (ints.F_GLASS) extras.glass = true;
    if (ints.F_ADDITIVE_BLEND) extras.additive = true;
    if (translucent) note('opacity', floats.g_flOpacityScale1 ?? 1, 1);
    if (translucent || ints.F_ALPHA_TEST) note('angle', floats.g_flAlphaAnglePower1 ?? 0, 0);
    if (ints.F_ALPHA_TEST) {
      material.setAlphaMode('MASK').setAlphaCutoff(floats.g_flAlphaTestReference1 ?? 0.5);
      if ((floats.g_flAlphaBoostStrength1 ?? 1) !== 1) extras.boost = short([floats.g_flAlphaBoostStrength1, floats.g_flAlphaBoostDistance1 ?? 20000]);
    }
    if (over) {
      const slides = [0, 1].map((i) => [...(vectors[`g_vTranslucentScrollSpeed${i}_1`] ?? [0, 0]).slice(0, 2), floats[`g_flTranslucentScrollQuantize${i}_1`] ?? 0]);
      if (details.value === undefined || !near(slides[0].slice(0, 2), [0, 0])) extras.alphaScrolls = short(slides);
    }
    if (ints.F_USE_FRONT_FACE_NORMALS_FOR_BACK_FACES) extras.frontNormals = true;
    if (ints.F_NO_SPECULAR_AT_FULL_ROUGHNESS) extras.matte = true;
    for (const [key, name] of [['map', 'Albedo'], ['normal', 'NormalAndRoughness'], ['glow', 'SelfIllum']]) {
      const speed = vectors[`g_v${name}ScrollSpeed1`]?.slice(0, 2) ?? [0, 0];
      if (!near(speed, [0, 0])) (extras.scroll ??= {})[key] = short([...speed, floats[`g_fl${name}ScrollQuantize1`] ?? 0]);
      const place = name === 'NormalAndRoughness' ? undefined : uvTransform(vectors, floats, [`g_v${name}TexcoordScale1`, `g_v${name}TexcoordOffset1`, `g_fl${name}TexcoordRotation1`]);
      if (place && ints.F_ENABLE_TEXTURE_TRANSFORMS) (extras.uv ??= {})[key] = place;
    }
    if (ints.F_JITTER_VERTICES) {
      const vector = (name) => short((vectors[`g_vJitter${name}1`] ?? [0, 0, 0]).slice(0, 3));
      const wave = (letter, speed) => ({
        frequency: vector(`Frequencies${letter}`), speed: short(floats[`g_flJitterSpeed${letter}1`] ?? speed),
        amplitude: ['X', 'Y', 'Z'].flatMap((axis) => vector(`Amplitudes${axis}${letter}`)),
      });
      extras.jitter = {
        a: wave('A', 10), b: wave('B', 7), base: vector('Expression'),
        step: short(floats.g_flJitterQuantizeDisplacement1 ?? 0), frame: short(floats.g_flJitterQuantizeTime1 ?? 0),
      };
      const reach = (await slot('JitterMask')) ?? WHITE;
      if (constant(reach, 0) === undefined) perVertex('_JITTER', reach);
    }
    if (ints.F_RENDER_BACKFACES) material.setDoubleSided(true);
    material.setExtras(extras);
  }
  return materials.length;
}
