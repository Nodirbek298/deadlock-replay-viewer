import * as THREE from 'three';

import { loadAsset } from './assets.ts';
import { AT, textureName } from './effectSim.ts';
import type { CompiledSystem, Fields, System } from './effectSim.ts';

const RENDERER = 'RenderStatusEffectCitadel';
/** Turned into radians along with rotations by whatever writes them, although they are none. */
const DEGREES = 180 / Math.PI;
const MODES = ['DETAIL_COMBO_OFF', 'DETAIL_COMBO_ADD', 'DETAIL_COMBO_ADD_SELF_ILLUM', 'DETAIL_COMBO_MOD2X'];

/** What the shader of a body needs to look burnt, frozen and the like. */
export type StatusUniforms = ReturnType<typeof statusUniforms>;
export const statusUniforms = () => ({
  /** How much the effect changes its color, bumps, roughness and metal. */
  statusMix: { value: new THREE.Vector4() },
  /** How much it glows, how much detail there is, how that is laid on, and whether all of it follows the model's texture coordinates. */
  statusGlow: { value: new THREE.Vector4() },
  /** Size of a repeat of the textures and of the detail, in Source units, zero without an effect, and whether it has a texture of its glow. */
  statusSize: { value: new THREE.Vector3() },
  statusShift: { value: new THREE.Vector3() }, statusDrift: { value: new THREE.Vector3() },
  statusWarp: { value: null as THREE.Texture | null }, statusSurface: { value: null as THREE.Texture | null }, statusDetail: { value: null as THREE.Texture | null },
  /** Its bumps or its glow. None has both, and with one more a material would have more textures than graphics cards take. */
  statusExtra: { value: null as THREE.Texture | null },
});

/** Where the body was at rest, which the effect sticks to, and which way it faced there. */
export const STATUS_VERTEX = {
  declare: `
  uniform mat4 rest;
  varying vec3 vRest;
  varying vec2 vRestFacing;`,
  main: `
    vRest = (rest * vec4(position, 1.0)).zxy / 0.0254;
    vec3 faced = abs(normalize(mat3(rest) * normal)).zxy;
    vec2 gap = max(faced.x, max(faced.y, faced.z)) - faced.yz;
    vRestFacing = vec2(lessThan(gap, vec2(0.01)));`,
};

export const STATUS_FRAGMENT = `
  uniform vec4 statusMix, statusGlow;
  uniform vec3 statusSize;
  uniform vec3 statusShift, statusDrift;
  uniform highp sampler3D statusWarp;
  uniform sampler2D statusExtra, statusSurface, statusDetail;
  varying vec3 vRest;
  varying vec2 vRestFacing;
  vec4 around(sampler2D image, vec3 at, vec3 share) {
    return texture2D(image, at.zy) * share.x + texture2D(image, at.xz) * share.y + texture2D(image, at.xy) * share.z;
  }
  vec3 bumped(vec2 at, vec3 along, vec3 across, vec3 N) {
    vec3 bump = texture2D(statusExtra, at).xyz * 2.0 - 1.0;
    return normalize(along * bump.x + across * bump.y + N * bump.z);
  }
  void applyStatus(vec2 uv, vec3 base, inout vec3 N, inout vec3 albedo, inout vec3 orm, inout float mask, inout vec3 glow, inout float power) {
    if (power <= 0.0) {
      mask = 1.0;
      glow = vec3(1.0);
    }
    bool byModel = statusGlow.w > 0.0;
    vec2 facing = clamp(vRestFacing * 2.0, 0.0, 1.0);
    vec3 share = byModel ? vec3(0.0, 0.0, 1.0) : vec3((1.0 - facing.x) * (1.0 - facing.y), facing.x * (1.0 - facing.y), facing.y);
    vec3 at = (byModel ? vec3(uv, 0.0) + statusShift : vRest - statusShift) / statusSize.x;
    if (statusMix.y != 0.0) {
      vec3 first = normalize(cross(vec3(0.0, 0.0, 1.0), base)), second = normalize(cross(vec3(1.0, 0.0, 0.0), base)), third = cross(base, second);
      N = normalize(mix(N, bumped(at.zy, cross(base, first), first * sign(base.x), base) * share.x
        + bumped(at.xz, third, second * sign(base.y), base) * share.y + bumped(at.xy, third, second * -sign(base.z), base) * share.z, statusMix.y));
    }
    orm.gb = mix(orm.gb, around(statusSurface, at, share).rg, statusMix.zw);
    vec4 light = statusSize.z > 0.0 ? around(statusExtra, at, share) : vec4(0.0);
    mask = mix(mask, light.a, statusGlow.x);
    glow = mix(glow, light.rgb, statusGlow.x);
    power = mix(power, 1.0, statusGlow.x);
    albedo = mix(albedo, texture(statusWarp, albedo).rgb, statusMix.x);
    if (statusGlow.z > 0.0) {
      vec3 detail = around(statusDetail, (byModel ? vec3(uv, 0.0) + statusDrift : vRest - statusDrift) / statusSize.y, share).rgb * (byModel ? 1.0 : clamp(statusGlow.y, 0.0, 1.0));
      if (statusGlow.z < 1.5) albedo += detail;
      else if (statusGlow.z < 2.5) {
        mask = max(mask, dot(detail, vec3(0.2125, 0.7154, 0.0721)));
        glow += detail;
      } else albedo *= detail * 2.0;
    }
  }
`;

interface Look {
  warp?: string;
  /** Uniforms and the textures for them. */
  images: ['statusExtra' | 'statusSurface' | 'statusDetail', string][];
  glows: boolean;
  mode: number;
  flat: number;
  scroll: number[];
  offset: number[];
  drift: number[];
}

/** What an effect that lays itself over a whole body shows, or undefined for any other. */
export function statusLook({ data, path }: CompiledSystem): Look | undefined {
  const look = data.render?.find((o) => o.class === RENDERER);
  if (!look) return;
  const setup: Fields = data.init?.find((o) => o.class === 'StatusEffectCitadel') ?? {};
  const { pTextureColorWarp: warp, pTextureNormal: bumps, pTextureRoughness: roughness, pTextureMetalness: metal, pTextureSelfIllum: light, pTextureDetail: detail } = look;
  const along = (name: string) => ['X', 'Y', 'Z'].map((axis) => setup[name + axis] ?? 0) as number[];
  const images: Look['images'] = [];
  if (light ?? bumps) images.push(['statusExtra', light ? textureName(light) : `status-${textureName(bumps)}`]);
  // One of them is not among the game's files, and another is a table of colors that no effect uses here.
  if ([roughness, metal].some((file) => file && !/primary_black|colorwarp/.test(file))) images.push(['statusSurface', `status-${path.split('/').pop()!.replace('.vpcf', '')}`]);
  if (detail) images.push(['statusDetail', textureName(detail)]);
  return {
    warp: warp && textureName(warp), images, glows: !!light, mode: Math.max(0, MODES.indexOf(setup.nDetailCombo)), flat: setup.flSFXSUseModelUVs ?? 0,
    scroll: along('flSFXSScroll'), offset: along('flSFXSOffset'), drift: along('flSFXSDetailScroll'),
  };
}

/** Lays effects over the bodies they belong to. `texture` gives a texture once it is loaded. */
export function createStatuses(texture: (name: string) => THREE.Texture | undefined, loaded: () => void) {
  const warps = new Map<string, THREE.Data3DTexture | null>();
  /** The last effect to start on each body that has one. */
  const worn = new Map<StatusUniforms, number>();
  let closed = false;

  async function fetchWarp(name: string) {
    const image = await createImageBitmap(new Blob([await loadAsset(`game/fx/textures/${name}.webp`)]), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const { width, height } = image;
    const canvas = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
    canvas.drawImage(image, 0, 0);
    image.close();
    if (closed) return;
    const warp = new THREE.Data3DTexture(new Uint8Array(canvas.getImageData(0, 0, width, height).data), width, width, height / width);
    warp.minFilter = warp.magFilter = THREE.LinearFilter;
    warp.needsUpdate = true;
    warps.set(name, warp);
    loaded();
  }
  const warpOf = (name: string) => {
    if (!warps.has(name)) {
      warps.set(name, null);
      fetchWarp(name).catch(() => {});
    }
    return warps.get(name);
  };

  return {
    /** Fetches what an effect will need. */
    foresee({ warp }: Look) {
      if (warp) warpOf(warp);
    },

    /** Call at the start of a frame. */
    clear() {
      for (const body of worn.keys()) {
        body.statusSize.value.x = 0;
        // Images that no effect shows any more are let go of, and a body holding on to one would load it again.
        body.statusExtra.value = body.statusSurface.value = body.statusDetail.value = null;
      }
      worn.clear();
    },

    /** `wear` is only asked for the uniforms of the body once there is something to show. */
    show(wear: () => StatusUniforms, look: Look, { now, count }: System, id: number, seconds: number) {
      if (!count) return;
      const warp = look.warp ? warpOf(look.warp) : null;
      let ready = !look.warp || !!warp;
      for (const [, name] of look.images) if (!texture(name)) ready = false;
      if (!ready) return;
      const body = wear();
      if (worn.get(body)! > id) return;
      worn.set(body, id);
      body.statusWarp.value = warp ?? null;
      body.statusExtra.value = body.statusSurface.value = body.statusDetail.value = null;
      for (const [uniform, name] of look.images) body[uniform].value = texture(name)!;
      body.statusMix.value.set(warp ? now[AT[3]] : 0, body.statusExtra.value && !look.glows ? now[AT[4]] * DEGREES : 0, now[AT[7]], now[AT[5]] * DEGREES);
      body.statusGlow.value.set(now[AT[10]], now[AT[12]], look.mode, look.flat);
      body.statusSize.value.set(now[AT[16]] || 1, now[AT[13]] || 1, Number(look.glows));
      const { scroll: [x, y, z], offset, drift } = look;
      body.statusShift.value.set(x * seconds + offset[0], y * seconds + offset[1], z * seconds + offset[2]);
      body.statusDrift.value.fromArray(drift).multiplyScalar(seconds);
    },

    dispose() {
      closed = true;
      for (const warp of warps.values()) warp?.dispose();
    },
  };
}
