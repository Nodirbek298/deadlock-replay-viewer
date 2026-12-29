import * as THREE from 'three';
import { Pass } from 'three/addons/postprocessing/Pass.js';
import type { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

import { createEffectBlobs } from './effectBlobs.ts';
import type { Blobs } from './effectBlobs.ts';
import { BEHIND, createEffectLights, lightMaterial } from './effectLights.ts';
import type { Lamp } from './effectLights.ts';
import { createEffectModels, modelMaterial } from './effectModels.ts';
import type { Placing } from './effectModels.ts';
import { AT, axesOf, POINT_SIZE, ROW, sampleGradient, sequenceAt, size3, STEP, textureName } from './effectSim.ts';
import type { CompiledSystem, Fields, Num, Operator, Sheet, System } from './effectSim.ts';
import { CHARACTER, LIGHT_AT, LIGHT_ON, lightUniforms } from './lighting.ts';

/**
 * Draws particle systems the way the game's sprite cards do: every particle becomes a quad or a strip of quads, all of
 * them in one texture of numbers, and one shader reads how its system blends its textures from a row of `params`.
 *
 * To support another field of a renderer, `put` it in the row in `compileLook` and use it in the shader. A new kind of
 * renderer needs a function in SHAPES that writes its quads.
 */

const MAX_QUADS = 24640;
/** Numbers per quad: the place of each corner, each with the width or the way along the texture of an end, then a color per end and what all of it shares. */
const QUAD = 36;
const QUADS_ACROSS = 224;
const MAX_ROWS = 1024;
const TEXELS = 32;
const MAX_STAGES = 6;
const SLOTS = 8;
const GRADIENTS = 512;
const GRADIENT_SIZE = 128;
/** Slots from here on are rows of the gradient texture. */
const FIRST_GRADIENT = 100;
const DECAL = 1, REFRACT = 2, SOLID = 4;
/** Pixels of the picture to one of what is drawn for the glow alone, across and down. */
const GLOW_GRAIN = 4;
/** Depths stay between -(2 ** 30) and 2 ** 30, which are compared without garbage. */
const LAYER = 5e8;
const RADIANS = Math.PI / 180;
const RADIUS = AT[3], ROLL = AT[4], COLOR = AT[6], ALPHA = AT[7], BIRTH = AT[8], NUMBER = AT[11], YAW = AT[12], PITCH = AT[20], NORMAL = AT[21], EXTRA = AT[39], EXTRA2 = AT[40];

const CHANNELS = ['RGB', 'RGBA', 'A', 'RGB_A', 'RGB_ALPHAMASK', 'RGB_RGBMASK', 'RGBA_RGBALPHA', 'A_RGBALPHA', 'RGB_A_RGBALPHA', 'R', 'G', 'B', 'RALPHA', 'GALPHA', 'BALPHA'];
const BLENDS = ['MULTIPLY', 'MOD2X', 'REPLACE', 'ADD', 'SUBTRACT', 'AVERAGE', 'LUMINANCE'];
const STAGES = ['DIFFUSE', 'ZOOM', '1D_COLOR_LOOKUP', 'UVDISTORTION', 'UVDISTORTION_ZOOM'];
const PER_PARTICLE = ['NONE', 'PARTICLE_AGE', 'ANIMATION_FRAME', 'SHADER_EXTRA_DATA1', 'SHADER_EXTRA_DATA2', 'PARTICLE_ALPHA', 'SHADER_RADIUS', 'ROLL', 'YAW', 'PITCH',
  'RANDOM', 'NEG_RANDOM', 'RANDOM_TIME', 'NEG_RANDOM_TIME'];
/** How much a pixel covers what is behind it; below zero it covers and adds. */
const COVER: Record<string, number> = { ALPHA: 1, ADD: 0, BLEND_ADD: -1, HALF_BLEND_ADD: 0.5, NEG_HALF_BLEND_ADD: -0.5 };

/** What a mark on the ground or a cable is made of, as scripts/export-assets.mjs reads it from its material. */
export interface Material {
  color: string;
  tint: number[];
  /** Texture that says where it glows, if not everywhere. */
  glow?: string;
  light?: number;
  /** Width of the hard edge that opacity then moves over the texture. */
  cut?: number;
  edge?: number;
  /** How much it fades on what does not face it, and how fast. */
  slope?: number;
  sharp?: number;
  opacity?: number;
  /** Set if it also covers what stands upright, and if it only darkens. */
  both?: number;
  stain?: number;
}

export interface Textures {
  /** The texture if it is loaded. Asking for it starts loading it. */
  get(name: string): THREE.Texture | undefined;
  sheets: Record<string, Sheet>;
  materials: Record<string, Material>;
}

interface Stage {
  /** Texture name, or the row of a gradient. */
  source: string | number;
  sheet?: Sheet;
  type: number;
  channels: number;
  blendMode: number;
  /** Scale, rotation and blend, then offsets, distortion and zoom. */
  numbers: Num[];
  perParticle: number[];
  random: boolean;
  clamps: boolean;
}

/** Ways to turn a sprite. Those from the fourth on follow the particle's normal. */
const TURNS = ['SCREEN', 'SCREEN_Z_ALIGNED', 'WORLD_Z_ALIGNED', 'FULL_3AXIS_ROTATION', 'SCREENALIGN_TO_PARTICLE_NORMAL'];

export interface Look {
  shape: (look: Look, s: System, row: number) => void;
  /** Set if its particles are models, which need no row. */
  placing?: Placing;
  /** Set if its particles are lights, which need no row either. */
  lamp?: Lamp;
  blobs?: Blobs;
  textures: string[];
  /** Its row of `params`, with everything that never changes, then what does and where the slots of its textures go. */
  row: Float32Array;
  varying: { at: number; value: Num; scale: number; plus?: Num }[];
  sources: { at: number; name: string }[];
  /** Where in the control points a shift of hue is read, or -1. */
  hue: number;
  /** Row of the last batch it was written for, if it is the same for all its systems. */
  written: number;
  batch: number;
  /** Last batch that all its textures are known to be in. */
  held: number;
  sheet?: Sheet;
  cover: number;
  /** Set if it is only seen by the glow it leaves on the picture. */
  glows: boolean;
  /** Place in TURNS. */
  turn: number;
  byNormal: boolean;
  dots: boolean;
  n: Record<string, Num>;
  o: Operator;
  decal?: Material;
  /** `fixed` is the scale as it is applied, if it never changes. */
  tints: { scale: (s: System, i: number, out: number[]) => void; fixed?: number[]; head: number[]; tail: number[]; mode: number };
  gamma: boolean;
  /** Attribute that scales alpha. */
  alpha2: number;
}

interface Item {
  look: Look;
  system: System;
  depth: number;
  part: number;
}

const LINEAR = Float32Array.from({ length: 1026 }, (_, k) => k / 1024 <= 0.04045 ? k / 1024 / 12.92 : ((k / 1024 + 0.055) / 1.055) ** 2.4);
/** Read from a table, as this runs several times for every particle. */
function toLinear(x: number) {
  if (!(x < 1)) return ((x + 0.055) / 1.055) ** 2.4;
  const at = x * 1024, k = at | 0;
  return LINEAR[k] + (LINEAR[k + 1] - LINEAR[k]) * (at - k);
}

const vertexShader = `
  uniform highp sampler2D quads;
  uniform sampler2D params;
  varying vec3 surface;
  varying vec4 color;
  varying vec3 light;
  varying vec4 place;
  flat varying vec4 extra, frames, turn;
  flat varying ivec2 row;
  ${LIGHT_AT}
  ${LIGHT_ON}
  vec4 part(int k) {
    int quad = gl_VertexID >> 2;
    return texelFetch(quads, ivec2(quad % ${QUADS_ACROSS} * ${QUAD / 4} + k, quad / ${QUADS_ACROSS}), 0);
  }
  void main() {
    int corner = gl_VertexID & 3, end = corner >> 1;
    vec3 at = part(corner).xyz;
    vec4 own = part(6), more = part(7), turns = part(8);
    float wide = part(end).w;
    surface = vec3(float(corner & 1) * wide, part(2 + end).w, wide);
    color = part(4 + end);
    row = ivec2(int(own.x + 0.5), int(texelFetch(params, ivec2(0, int(own.x + 0.5)), 0).y + 0.5));
    extra = vec4(own.zw, more.xy);
    frames = vec4(mod(more.z, 4096.0), floor(more.z / 4096.0), turns.x, own.y);
    turn = vec4(turns.yzw, more.w);
    if ((row.y & ${DECAL}) != 0) {
      gl_Position = vec4(at.xy, 0.0, 1.0);
      vec4 ahead = vec4(at.x / projectionMatrix[0][0], at.y / projectionMatrix[1][1], -1.0, 0.0);
      place = vec4(transpose(mat3(modelViewMatrix)) * ahead.xyz, 1.0);
      light = lightAround(texelFetch(params, ivec2(11, row.x), 0).xyz);
      return;
    }
    vec4 p = modelViewMatrix * vec4(at, 1.0);
    place = vec4(at, -p.z);
    vec2 lit = texelFetch(params, ivec2(1, row.x), 0).xy;
    light = lit.y != 0.0 && textureSize(lightColor, 0).x > 1 ? lightAround(at) : vec3(0.4);
    gl_Position = projectionMatrix * p;
    gl_Position.z = 0.0;
  }`;

const fragmentShader = `
  uniform sampler2D maps[${SLOTS}];
  uniform sampler2D params, gradients;
  uniform sampler2D sceneColor;
  uniform float grain;
  uniform vec3 eye, haze;
  uniform vec2 hazeRange;
  varying vec3 surface;
  varying vec4 color;
  varying vec3 light;
  varying vec4 place;
  flat varying vec4 extra, frames, turn;
  flat varying ivec2 row;

  ${BEHIND}
  vec3 toSrgb(vec3 c) {
    return mix(pow(c, vec3(0.41666)) * 1.055 - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
  }
  float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
  float brightness(vec3 c) { return dot(c, vec3(0.2125, 0.7154, 0.0721)); }

  vec4 fetch(int slot, vec2 uv, vec2 dx, vec2 dy) {
    if (slot >= ${FIRST_GRADIENT}) return textureLod(gradients, vec2(uv.x, (float(slot - ${FIRST_GRADIENT}) + 0.5) / ${GRADIENTS}.0), 0.0);
    ${Array.from({ length: SLOTS - 1 }, (_, i) => `if (slot == ${i}) return textureGrad(maps[${i}], uv, dx, dy);`).join('\n    ')}
    return textureGrad(maps[${SLOTS - 1}], uv, dx, dy);
  }

  /** The factor a particle brings to one of a stage's numbers. */
  float own(int kind, float salt) {
    float r = fract(frames.w * salt);
    switch (kind) {
      case 1: return extra.z + 1.0;
      case 2: return frames.x + frames.z;
      case 3: return extra.x;
      case 4: return extra.y;
      case 5: return turn.w;
      case 6: return extra.w;
      case 7: return turn.x;
      case 8: return turn.y;
      case 9: return turn.z;
      case 10: return r;
      case 11: return 2.0 * r - 1.0;
      case 12: return extra.z * r + 1.0;
      case 13: return (2.0 * r - 1.0) * extra.z + sign(2.0 * r - 1.0);
    }
    return 1.0;
  }

  struct Stage {
    int slot, type, channels, blendMode, columns, rows;
    bool clamps, sheet;
    vec2 uv, dx, dy;
    vec4 warp;
  };

  vec4 look(Stage s, vec2 uv, vec2 dx, vec2 dy) {
    if (s.clamps) uv = clamp(uv, 0.0, 1.0);
    if (!s.sheet) return fetch(s.slot, uv, dx, dy);
    vec2 grid = vec2(s.columns, s.rows);
    // Half a texel in, so a frame does not pick up its neighbour.
    uv = clamp(s.clamps ? uv : uv - floor(uv) * vec2(notEqual(clamp(uv, 0.0, 1.0), uv)), 0.004, 0.996);
    dx /= grid;
    dy /= grid;
    vec4 a = fetch(s.slot, (vec2(mod(frames.x, grid.x), floor(frames.x / grid.x)) + uv) / grid, dx, dy);
    if (frames.z <= 0.0) return a;
    return mix(a, fetch(s.slot, (vec2(mod(frames.y, grid.x), floor(frames.y / grid.x)) + uv) / grid, dx, dy), frames.z);
  }

  Stage stageAt(int index, vec2 uv, vec2 dx, vec2 dy) {
    int at = 8 + index * 4;
    vec4 a = texelFetch(params, ivec2(at, row.x), 0), b = texelFetch(params, ivec2(at + 1, row.x), 0);
    vec4 c = texelFetch(params, ivec2(at + 2, row.x), 0), d = texelFetch(params, ivec2(at + 3, row.x), 0);
    int kinds = int(d.x + 0.5), more = int(d.y + 0.5), flags = int(d.z + 0.5), grid = int(d.w + 0.5);
    Stage s;
    s.slot = int(a.x + 0.5);
    s.type = int(a.y + 0.5);
    s.channels = int(a.z + 0.5);
    s.blendMode = int(a.w + 0.5);
    s.clamps = (flags & 2) != 0;
    s.sheet = grid > 0;
    s.columns = grid & 255;
    s.rows = grid >> 8;
    vec2 size = b.xy * own(kinds & 15, 5657.411);
    size = mix(size, vec2(1e-4), vec2(lessThan(abs(size), vec2(1e-4))));
    vec2 shift = c.xy * vec2(own((kinds >> 4) & 15, 2203.75), own((kinds >> 8) & 15, 1493.31));
    vec2 scatter = (flags & 1) != 0 ? fract(vec2(frames.w * 1718.436, frames.w * 1271.89)) : vec2(0.0);
    if (s.type == 2) s.uv = (shift + scatter) * vec2(1.0, 1.0 / size.y);
    else {
      float angle = b.z * own((kinds >> 12) & 15, 2969.862);
      mat2 spin = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
      s.uv = spin * (uv - 0.5) / size + fract(shift + 0.5) + scatter;
      s.dx = spin * dx / size;
      s.dy = spin * dy / size;
    }
    // Inverse width of a lookup, blend, distortion and zoom.
    s.warp = vec4(1.0 / size.x, b.w * own(more & 15, 1861.33), c.z * own((more >> 4) & 15, 3271.77) * 0.125, c.w * own((more >> 8) & 15, 1944.345));
    return s;
  }

  vec4 zoomed(Stage s) {
    float f = fract(s.warp.w);
    float k = f / (-0.4 * (1.0 - f) + 1.0);
    float near = mix(4.0, 1.0, k), far = mix(1.0, 0.0625, k);
    return mix(look(s, (s.uv - 0.5) * far + 0.5, s.dx * far, s.dy * far), look(s, (s.uv - 0.5) * near + 0.5, s.dx * near, s.dy * near), k * k);
  }

  /** Turns the hue and scales saturation and brightness. */
  vec3 shifted(vec3 c, vec3 by) {
    float top = max(max(c.r, max(c.g, c.b)), 1.0);
    c = clamp(c / top, 0.0, 1.0);
    float high = max(c.r, max(c.g, c.b)), wide = high - min(c.r, min(c.g, c.b));
    float hue = wide == 0.0 ? 0.0 : (c.r >= high ? (c.g - c.b) / wide : c.g >= high ? 2.0 + (c.b - c.r) / wide : 4.0 + (c.r - c.g) / wide) / 6.0;
    float full = clamp((high > 0.0 ? wide / high : 0.0) * (1.0 + by.y), 0.0, 1.0);
    vec3 pure = clamp(abs(fract(hue + by.x + vec3(0.0, 2.0, 1.0) / 3.0) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
    return clamp(high * (1.0 + by.z), 0.0, 1.0) * mix(vec3(1.0), pure, full) * top;
  }
  vec4 combine(vec4 was, vec4 t, Stage s) {
    vec4 rest = s.blendMode == 4 ? vec4(0.0) : was;
    vec4 v = t;
    switch (s.channels) {
      case 0: v.a = rest.a; break;
      case 2: v.rgb = rest.rgb; break;
      case 3: v.a = was.a * t.a; break;
      case 4: v = vec4(mix(was.rgb, t.rgb, t.a), was.a); break;
      case 5: v = vec4(mix(was.rgb, t.rgb, luma(t.rgb)), was.a); break;
      case 6: v.a = luma(t.rgb); break;
      case 7: v = vec4(rest.rgb, luma(t.rgb)); break;
      case 8: v = vec4(was.rgb, was.a * luma(t.rgb)); break;
      case 9: v = vec4(t.r, s.blendMode == 4 ? vec3(0.0) : vec3(t.rr, was.a)); break;
      case 10: v = s.blendMode == 4 ? vec4(0.0, t.g, 0.0, 0.0) : vec4(t.ggg, was.a); break;
      case 11: v = s.blendMode == 4 ? vec4(0.0, 0.0, t.b, 0.0) : vec4(t.bbb, was.a); break;
      case 12: v = s.blendMode == 4 ? vec4(t.r, 0.0, 0.0, t.r) : vec4(t.r); break;
      case 13: v = s.blendMode == 4 ? vec4(0.0, t.g, 0.0, t.g) : vec4(t.g); break;
      case 14: v = s.blendMode == 4 ? vec4(0.0, 0.0, t.b, t.b) : vec4(t.b); break;
    }
    switch (s.blendMode) {
      case 0: v = was * v; break;
      case 1: v = was * v * 2.0; break;
      case 3: v = was + v; break;
      case 4: v = was - v; break;
      case 5: v = (was + v) * 0.5; break;
      case 6: v.rgb = was.rgb * brightness(v.rgb); break;
    }
    return clamp(mix(was, v, s.warp.y), 0.0, 1.0);
  }

  /** The game's projected_decals shader, with the light at the mark's center. */
  vec4 decal(vec4 deep) {
    ivec2 pixel = ivec2(gl_FragCoord.xy);
    vec4 scene = texelFetch(sceneColor, pixel, 0);
    float behind = behindAt(pixel);
    vec3 dx = beside(place.xyz, pixel, ivec2(1, 0), dFdx(place.xyz), behind), dy = beside(place.xyz, pixel, ivec2(0, 1), dFdy(place.xyz), behind);
    vec4 at = vec4(eye + place.xyz * behind, 1.0);
    vec4 x = texelFetch(params, ivec2(8, row.x), 0), y = texelFetch(params, ivec2(9, row.x), 0), z = texelFetch(params, ivec2(10, row.x), 0);
    vec4 look = texelFetch(params, ivec2(5, row.x), 0), edges = texelFetch(params, ivec2(6, row.x), 0);
    vec3 p = vec3(0.5 + 0.5 * dot(x, at), 0.5 + 0.5 * dot(y, at), (dot(z, at) - deep.y) / (deep.z - deep.y));
    if (any(lessThan(p, vec3(0.0))) || any(greaterThan(p, vec3(1.0)))) discard;
    vec3 across = normalize(cross(dx, dy));
    if (dot(across, place.xyz) > 0.0) across = -across;
    vec3 facing = vec3(dot(x.xyz, across) / length(x.xyz), dot(y.xyz, across) / length(y.xyz), dot(z.xyz, across));
    vec3 size = 0.5 * vec3(length(x.xyz), length(y.xyz), 2.0 / (deep.z - deep.y));
    vec3 px = 0.5 * vec3(dot(x.xyz, dx), dot(y.xyz, dx), 0.0), py = 0.5 * vec3(dot(x.xyz, dy), dot(y.xyz, dy), 0.0);
    px.z = dot(z.xyz, dx) / (deep.z - deep.y);
    py.z = dot(z.xyz, dy) / (deep.z - deep.y);
    vec2 flip = vec2(1.0, -1.0);
    int slot = int(look.z + 0.5), mask = int(look.w + 0.5);
    vec4 c = vec4(0.0);
    float glow = 0.0;
    vec3 share = vec3(0.0, 0.0, 1.0);
    if (edges.w > 0.5) {
      // Only the two sides it faces most.
      vec3 most = abs(facing);
      share = clamp((most - 0.5773) * 2.365744, 0.0, 1.0);
      float sum = share.x + share.y + share.z;
      share = sum > 0.0 ? share / sum : vec3(greaterThanEqual(most, max(most.yzx, most.zxy)));
    }
    for (int side = 0; side < 3; side++) {
      float part = side == 0 ? share.z : side == 1 ? share.x : share.y;
      if (part == 0.0) continue;
      vec2 uv = side == 0 ? p.xy : side == 1 ? p.yz : p.xz;
      vec2 du = (side == 0 ? px.xy : side == 1 ? px.yz : px.xz) * flip, dv = (side == 0 ? py.xy : side == 1 ? py.yz : py.xz) * flip;
      uv.y = 1.0 - uv.y;
      c += part * fetch(slot, uv, du, dv);
      if (mask >= 0) glow += part * toSrgb(fetch(mask, uv, du, dv).ggg).g;
    }
    float alpha = color.a * (pow(clamp(facing.z, 0.0, 1.0), edges.z) * edges.y + 1.0 - edges.y);
    if (edges.x > 0.0) {
      vec3 rim = min(p, 1.0 - p);
      alpha *= smoothstep(0.0, 1.0, clamp(min(rim.x, min(rim.y, rim.z)) / edges.x, 0.0, 1.0));
    }
    alpha = look.y > 0.0 ? clamp((c.a + alpha - 1.0) / look.y, 0.0, 1.0) : alpha * c.a;
    alpha *= clamp(2.0 - scene.a * 2.0 / ${CHARACTER}.0, 0.0, 1.0);
    if (alpha < 0.004) discard;
    c.rgb *= color.rgb;
    c.rgb *= deep.w > 0.5 ? scene.rgb : light + look.x * (mask >= 0 ? glow : 1.0);
    return vec4(mix(c.rgb, haze, clamp((behind - hazeRange.x) / (hazeRange.y - hazeRange.x), 0.0, 1.0)), 1.0) * alpha;
  }

  void main() {
    vec4 head = texelFetch(params, ivec2(0, row.x), 0), body = texelFetch(params, ivec2(1, row.x), 0);
    vec4 cut = texelFetch(params, ivec2(2, row.x), 0), soft = texelFetch(params, ivec2(3, row.x), 0), deep = texelFetch(params, ivec2(4, row.x), 0);
    if ((row.y & ${DECAL}) != 0) {
      gl_FragColor = decal(deep);
      return;
    }
    float behind = behindAt(ivec2(gl_FragCoord.xy * grain));
    float ahead = place.w;
    float shown = 1.0;
    vec2 uv = vec2(surface.x / surface.z, surface.y);
    if (ahead - deep.x > behind) discard;
    if (deep.z > 0.0) shown = clamp((behind - ahead - deep.y) / max(deep.z - deep.y, 1e-3), 0.0, 1.0);

    vec2 dx = dFdx(uv), dy = dFdy(uv);
    int count = int(head.x + 0.5);
    vec4 c = vec4(1.0);
    Stage last;
    for (int i = 0; i < count; i++) {
      Stage s = stageAt(i, uv, dx, dy);
      vec4 t;
      if (s.type == 0) t = look(s, s.uv, s.dx, s.dy);
      else if (s.type == 1) t = zoomed(s);
      else if (s.type == 2) {
        // Channels decide what is looked up: the color, the color as it shows, or the opacity.
        vec3 key = s.channels == 2 || s.channels == 7 ? c.aaa : s.channels == 0 || s.channels == 4 || s.channels == 5 || (s.channels >= 9 && s.channels <= 11) ? c.rgb : c.rgb * c.a;
        vec2 at = vec2((brightness(toSrgb(key)) + s.uv.x) * s.warp.x, s.uv.y);
        t = look(s, at, vec2(0.0), vec2(0.0));
        t.a = s.channels == 2 || s.channels == 7 ? luma(t.rgb) : c.a;
      } else {
        t = s.type == 4 ? zoomed(s) : look(s, s.uv, s.dx, s.dy);
        if (i > 0) t = look(last, last.uv - (toSrgb(t.rgb).xy - 0.5) * 2.0 * s.warp.z * t.a, last.dx, last.dy);
      }
      c = combine(c, t, s);
      last = s;
    }

    vec3 source = c.rgb;
    c.rgb *= color.rgb;
    vec4 shift = texelFetch(params, ivec2(7, row.x), 0);
    if (shift.w > 0.0) c.rgb = shifted(c.rgb, shift.xyz);
    if (soft.z != 0.0 || soft.w != 1.0) c.a = smoothstep(soft.z, soft.w, c.a);
    vec4 line = texelFetch(params, ivec2(6, row.x), 0);
    vec4 edge = texelFetch(params, ivec2(5, row.x), 0);
    if (edge.w > 0.0 && c.a >= line.x && c.a <= line.w) {
      c = mix(c, vec4(edge.rgb, 1.0), c.a <= line.y ? smoothstep(line.x, line.y, c.a) : smoothstep(line.w, line.z, c.a));
    }
    c.rgb = mix(c.rgb, vec3(brightness(c.rgb)), body.z);
    int reference = int(cut.x + 0.5);
    if (reference > 0) {
      float at = 1.0 - own(reference, 4391.7), wide = own(int(cut.y + 0.5), 1301.1);
      float full = max(cut.z, c.a), low = c.a - soft.x;
      float top = clamp((at - low) / max(c.a - low, 1e-5), 0.0, 1.0) * -full + full;
      // The threshold is often zero at first, which would show the whole square.
      c.a = c.a > 0.0 ? min(clamp((at + wide - c.a) / max(soft.y, 1e-5), 0.0, 1.0) * full, top) * max(cut.w, color.a) : 0.0;
    } else c.a *= color.a;
    c.a *= shown;
    if (c.a <= 0.0) discard;
    if ((row.y & ${REFRACT}) != 0) {
      // Decode the untinted normal and turn its offset with the projected sprite or rope.
      vec2 warp = (toSrgb(source).rg - 0.5) * vec2(1.0, -1.0);
      vec2 size = vec2(textureSize(sceneColor, 0));
      float scale = max(max(dot(dx, dx), dot(dy, dy)), 1.0 / dot(size, size));
      vec2 delta = vec2(dot(warp, dx), dot(warp, dy)) * (body.w * c.a / scale);
      vec2 at = gl_FragCoord.xy + delta;
      float alpha = (row.y & ${SOLID}) != 0 ? 1.0 : c.a * smoothstep(0.0, 1.0, length(delta)) * smoothstep(0.01, 0.025, length(warp));
      if (alpha <= 0.0 || any(lessThan(at, vec2(0.5))) || any(greaterThan(at, size - 0.5))) discard;
      // Bilinear filtering can pull a foreground edge from any of the four neighbors.
      ivec2 lo = ivec2(at - 0.5), hi = ivec2(ceil(at - 0.5));
      if (ahead > min(min(behindAt(lo), behindAt(hi)), min(behindAt(ivec2(lo.x, hi.y)), behindAt(ivec2(hi.x, lo.y))))) discard;
      int radius = int(deep.w);
      if (radius == 0) gl_FragColor = vec4(texture(sceneColor, at / size).rgb, 1.0) * alpha;
      else {
        // Weight partial texels so the box follows the ripple smoothly between pixels.
        ivec2 first = max(lo - radius, ivec2(0)), last = min(hi + radius, ivec2(size) - 1);
        vec4 sum = vec4(0.0);
        for (int y = first.y; y <= last.y; y++) {
          for (int x = first.x; x <= last.x; x++) {
            ivec2 p = ivec2(x, y);
            if (behindAt(p) < ahead) continue;
            vec2 weight = clamp(float(radius + 1) - abs(vec2(p) + 0.5 - at), 0.0, 1.0);
            sum += vec4(texelFetch(sceneColor, p, 0).rgb, 1.0) * weight.x * weight.y;
          }
        }
        gl_FragColor = vec4(sum.rgb / max(sum.a, 1.0), 1.0) * alpha;
      }
      return;
    }
    c.rgb *= (light * body.y + body.x) * head.w;
    c.rgb *= mix(c.a, 1.0, clamp(-head.z, 0.0, 1.0));
    c.a *= abs(head.z);
    float far = clamp((ahead - hazeRange.x) / (hazeRange.y - hazeRange.x), 0.0, 1.0);
    gl_FragColor = vec4(mix(c.rgb, haze * c.a, far), c.a);
  }`;

const up = [0, 0, 1], right = [0, -1, 0], normal = [0, 0, 1], spot = [0, 0, 0], tint = [1, 1, 1], turned = new Float32Array(9), FORWARD = [1, 0, 0], UP = [0, 0, 1];

const cross = (a: ArrayLike<number>, b: ArrayLike<number>, out: number[]) => {
  const x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0];
  const length = size3(x, y, z) || 1;
  out[0] = x / length;
  out[1] = y / length;
  out[2] = z / length;
};

const NO_LOOK: Omit<Look, 'o'> = {
  shape() {}, textures: [], row: new Float32Array(0), varying: [], sources: [], hue: -1, written: 0, batch: -1, held: -1, cover: 0, glows: false, turn: 0, byNormal: false, dots: false,
  n: {}, tints: { scale() {}, head: [], tail: [], mode: 0 }, gamma: false, alpha2: 0,
};

export type EffectDraw = ReturnType<typeof createEffectDraw>;

const quadMaterial = (uniforms: Record<string, THREE.IUniform> = {}) => new THREE.ShaderMaterial({
  uniforms, vertexShader, fragmentShader,
  transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
});

/**
 * To compile the shaders of effects ahead of time. Unless a shader is raw, three.js compiles it again for a mesh with
 * other attributes, so the first two have the ones of the meshes that are drawn: none, and a position.
 */
export const effectShaders = () => new THREE.Group().add(
  new THREE.Mesh(new THREE.BufferGeometry(), quadMaterial()),
  new THREE.Mesh(new THREE.BufferGeometry().setFromPoints([]), lightMaterial()),
  new THREE.Mesh(new THREE.BufferGeometry(), modelMaterial()),
);

export function createEffectDraw(world: THREE.Object3D, textures: Textures, fog: THREE.Fog, requestDraw: () => void) {
  const data = new Float32Array(MAX_QUADS * QUAD);
  // Read by the vertex shader, which needs a third of the numbers that four vertices with all of it would take.
  const corners = new THREE.DataTexture(data, QUADS_ACROSS * QUAD / 4, MAX_QUADS / QUADS_ACROSS, THREE.RGBAFormat, THREE.FloatType);
  const geometry = new THREE.BufferGeometry(), glowGeometry = new THREE.BufferGeometry();
  const index = new Uint32Array(MAX_QUADS * 6);
  for (let i = 0; i < MAX_QUADS; i++) index.set([0, 1, 2, 2, 1, 3].map((k) => i * 4 + k), i * 6);
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  glowGeometry.setIndex(geometry.index);

  const rows = new Float32Array(MAX_ROWS * TEXELS * 4);
  const params = new THREE.DataTexture(rows, TEXELS, MAX_ROWS, THREE.RGBAFormat, THREE.FloatType);
  const stops = new Uint8Array(GRADIENTS * GRADIENT_SIZE * 4);
  const gradients = new THREE.DataTexture(stops, GRADIENT_SIZE, GRADIENTS, THREE.RGBAFormat);
  gradients.colorSpace = THREE.SRGBColorSpace;
  gradients.minFilter = gradients.magFilter = THREE.LinearFilter;
  const gradientRows = new Map<string, number>();
  const blank = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  blank.needsUpdate = true;

  const shared = {
    quads: { value: corners }, params: { value: params }, gradients: { value: gradients }, ...lightUniforms,
    sceneDepth: { value: null as THREE.Texture | null }, sceneColor: { value: null as THREE.Texture | null }, view: { value: new THREE.Vector2() }, eye: { value: new THREE.Vector3() },
    haze: { value: fog.color }, hazeRange: { value: new THREE.Vector2() }, ahead: { value: new THREE.Vector3() },
  };
  const lights = createEffectLights(world, shared, toLinear, unseen);
  const blobs = createEffectBlobs(world, unseen);
  const models = createEffectModels(world, textures, shared, blank, requestDraw);
  const materials: THREE.ShaderMaterial[] = [];
  const makeMaterial = () => quadMaterial({ ...shared, grain: { value: 1 }, maps: { value: Array(SLOTS).fill(blank) } });
  materials.push(makeMaterial());
  const mesh = new THREE.Mesh(geometry, materials);
  mesh.frustumCulled = mesh.matrixAutoUpdate = false;
  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = false;
  mesh.matrixWorld.copy(world.matrixWorld);
  scene.add(mesh);
  const glowMesh = new THREE.Mesh(glowGeometry, materials);
  glowMesh.frustumCulled = glowMesh.matrixAutoUpdate = false;
  glowMesh.matrixWorld.copy(world.matrixWorld);
  const glowScene = new THREE.Scene();
  glowScene.matrixWorldAutoUpdate = false;
  glowScene.add(glowMesh);
  const glowTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });

  let quads = 0, refracted = 0;
  let used = 0;
  const items: Item[] = [], queue: Item[] = [];
  let batch = 0;
  const slots = new Map<string, number>();
  /** Camera in Source coordinates: where it is, then where it looks and what is right and up in the picture. */
  const eye = new THREE.Vector3(), ahead = [1, 0, 0], across = [0, -1, 0], above = [0, 0, 1];
  /** The sides of the picture and the plane of the eye, facing inward. */
  const bounds = new Float64Array(20);

  /** Whether nothing within `reach` of a place can be in the picture. */
  function unseen(x: number, y: number, z: number, reach: number) {
    for (let k = 0; k < 20; k += 4) if (bounds[k] * x + bounds[k + 1] * y + bounds[k + 2] * z + bounds[k + 3] < -reach) return true;
    return false;
  }

  function gradientRow(gradient: number[][]) {
    const key = JSON.stringify(gradient);
    let row = gradientRows.get(key);
    if (row === undefined) {
      gradientRows.set(key, row = gradientRows.size % GRADIENTS);
      const color = [0, 0, 0, 0];
      for (let x = 0; x < GRADIENT_SIZE; x++) {
        sampleGradient(gradient, x / (GRADIENT_SIZE - 1), color);
        for (let k = 0; k < 4; k++) stops[(row * GRADIENT_SIZE + x) * 4 + k] = Math.round(color[k] * 255);
      }
      gradients.needsUpdate = true;
    }
    return row;
  }

  function compileLook(o: Operator, system: CompiledSystem): Look | undefined {
    const z = system.compiler;
    if (o.class === 'RenderModels' && !o.bOnlyRenderInEffectsBloomPass) {
      const placing = models.compile(o, system);
      return placing && { ...NO_LOOK, o, placing };
    }
    if (o.class === 'RenderStandardLight') {
      const kind = (o.nLightType ?? 'PARTICLE_LIGHT_TYPE_POINT').slice('PARTICLE_LIGHT_TYPE_'.length);
      const spot = kind === 'SPOT', modern = o.nAttenuationStyle === 'LIGHT_STYLE_NEW';
      if (!/^(POINT|FX|SPOT)$/.test(kind) ||
        (modern && !(spot && o.flFiftyPercentFalloff >= 0.5 && o.flFiftyPercentFalloff < 1)) || (o.nColorBlendType ?? 'MULTIPLY') !== 'MULTIPLY') {
        z.unsupported.add(`light ${kind} ${o.nAttenuationStyle ?? ''} ${o.nColorBlendType ?? ''}`.trim());
        return;
      }
      return {
        ...NO_LOOK, o, lamp: {
          intensity: z.num(o.flIntensity, 1), reach: z.num(o.flRadiusMultiplier, 8), linearity: z.num(kind === 'FX' ? 1 : o.flFalloffLinearity), scale: z.vec(o.vecColorScale, [1, 1, 1]),
          cone: spot ? { inner: z.num(o.flTheta, 45), outer: z.num(o.flPhi, 60), half: modern ? o.flFiftyPercentFalloff : undefined } : undefined,
        },
      };
    }
    const beam = o.class === 'RenderLightBeam';
    if (beam || o.class === 'RenderOmni2Light') {
      const other = ['nLightType', 'nBrightnessUnit', 'flLuminaireRadius', 'flOuterConeAngle', 'hLightCookie', 'nColorBlendType'].find((field) => field in o);
      if (other) {
        z.unsupported.add('light with ' + other);
        return;
      }
      return {
        ...NO_LOOK, o, lamp: {
          beam, intensity: z.num(beam ? o.flBrightnessLumensPerMeter : o.flBrightnessLumens, 1000), reach: z.num(o.flRange, 512),
          linearity: z.num(0), skirt: z.num(o.flSkirt, 0.1), scale: z.vec(o.vColorBlend, [1, 1, 1]),
        },
      };
    }
    if (o.class === 'RenderBlobs' && textures.materials[o.hMaterial]) {
      const vars = o.MaterialVars ?? [];
      const color = vars.find((v: Fields) => v.strVariable === '$COLOR' || v.strVariable === '$TINT');
      const opacity = vars.find((v: Fields) => v.strVariable === '$OPACITY');
      return {
        ...NO_LOOK, o, textures: [textures.materials[o.hMaterial].color], blobs: {
          width: z.num(o.cubeWidth, 1), cutoff: z.num(o.cutoffRadius, 3.3), radius: z.num(o.renderRadius, 1.3),
          color: color && AT[color.nVariableField ?? 6], opacity: opacity && AT[opacity.nVariableField ?? 18],
        },
      };
    }
    const shape = SHAPES[o.class];
    if (!shape) {
      if (o.class !== 'RenderScreenShake') z.unsupported.add(o.class);
      return;
    }
    if (o.bRefract && o.flRefractAmount === undefined) {
      z.unsupported.add('refraction without strength');
      return;
    }
    const numbers = (list: Record<string, [string, number]>) => Object.fromEntries(Object.entries(list).map(([name, [field, fallback]]) => [name, z.num(o[field], fallback)]));
    const stages = (o.vecTexturesInput ?? []).slice(0, MAX_STAGES).flatMap((stage: Fields): Stage[] => {
      const { TextureControls: c = {}, hTexture, Gradient = stage.bReplaceTextureWithGradient && [], nTextureType = 'DIFFUSE' } = stage;
      if (!STAGES.includes(nTextureType)) {
        z.unsupported.add('texture ' + nTextureType);
        return [];
      }
      if (!hTexture && !Gradient) return [];
      const source = hTexture ? textureName(hTexture) : gradientRow(Gradient);
      return [{
        source, sheet: hTexture ? textures.sheets[source] : undefined,
        type: STAGES.indexOf(nTextureType), channels: CHANNELS.indexOf(stage.nTextureChannels ?? 'RGBA'), blendMode: BLENDS.indexOf(stage.nTextureBlendMode ?? 'MULTIPLY'),
        numbers: [z.num(c.flFinalTextureScaleU, 1), z.num(c.flFinalTextureScaleV, 1), z.num(c.flFinalTextureUVRotation), z.num(stage.flTextureBlend, 1),
          z.num(c.flFinalTextureOffsetU), z.num(c.flFinalTextureOffsetV), z.num(c.flDistortion, 1), z.num(c.flZoomScale)],
        perParticle: [c.nPerParticleScale, c.nPerParticleOffsetU, c.nPerParticleOffsetV, c.nPerParticleRotation, c.nPerParticleBlend, c.nPerParticleDistortion, c.nPerParticleZoom]
          .map((kind) => Math.max(0, PER_PARTICLE.indexOf(kind ?? 'NONE'))),
        random: !!c.bRandomizeOffsets, clamps: !!c.bClampUVs,
      }];
    });
    if (!(o.nOutputBlendMode === undefined || o.nOutputBlendMode in COVER)) z.unsupported.add('blend ' + o.nOutputBlendMode);
    const cable = o.class === 'RenderCables' ? textures.materials[o.hMaterial] : undefined;
    if (o.class === 'RenderCables') {
      if (!cable) {
        z.unsupported.add('cable material');
        return;
      }
      // Half of its round side faces the eye.
      stages.push({ source: cable.color, type: 0, channels: 0, blendMode: 0, perParticle: [0, 0, 0, 0, 0, 0, 0], random: false, clamps: false,
        numbers: [z.num(0.5), z.num(1), z.num(0), z.num(1), z.num(0), z.num(0), z.num(1), z.num(0)] });
    }
    const names = stages.flatMap(({ source }: Stage) => typeof source === 'string' ? [source] : []);
    const decal = textures.materials[o.vecProjectedMaterials?.[0]?.hMaterial];
    if (o.class === 'RenderProjected') {
      if (!decal) {
        z.unsupported.add('ground mark material');
        return;
      }
      names.push(decal.color);
      if (decal.glow) names.push(decal.glow);
    }
    const scale = z.vec(o.vecColorScale, [1, 1, 1]), gamma = o.bGammaCorrectVertexColors !== false;
    const seen = (x: number) => gamma ? toLinear(Math.max(0, x)) : Math.max(0, x);
    const look: Look = {
      shape, decal, textures: [...new Set<string>(names)], sheet: stages.find((stage: Stage) => stage.sheet)?.sheet,
      row: new Float32Array(TEXELS * 4), varying: [], sources: [], hue: o.nHSVShiftControlPoint >= 0 ? o.nHSVShiftControlPoint * POINT_SIZE : -1, written: 0, batch: -1, held: -1,
      turn: TURNS.indexOf(o.nOrientationType ?? 'SCREEN'), byNormal: /NORMAL/.test(o.nOrientationType ?? ''), dots: o.flStartFadeDot !== undefined || o.flEndFadeDot !== undefined,
      cover: COVER[o.nOutputBlendMode ?? 'ALPHA'] ?? 1, glows: !!o.bOnlyRenderInEffectsBloomPass, o, gamma, alpha2: AT[o.nAlpha2Field ?? 16] ?? AT[16],
      n: numbers({
        repeats: ['flTextureRepeatsPerSegment', 1],
        radius: ['flRadiusScale', 1], alpha: ['flAlphaScale', 1], minSize: ['flMinSize', 0], maxSize: ['flMaxSize', 5000], fadeSize: ['flStartFadeSize', o.class === 'RenderSprites' ? 1e8 : 1000],
        goneSize: ['flEndFadeSize', o.class === 'RenderSprites' ? 2e8 : 2000], centerX: ['flCenterXOffset', 0], centerY: ['flCenterYOffset', 0],
        headAlpha: ['flHeadAlphaScale', 1], tailAlpha: ['flTailAlphaScale', 1], taper: ['flRadiusTaper', 1], headTaper: ['flRadiusHeadTaper', 1],
        worldSize: ['flTextureVWorldSize', o.bUseScalarForTextureCoordinate ? 1 : 10], scroll: ['flTextureVScrollRate', 0], shift: ['flTextureVOffset', 0], along: ['flScalarAttributeTextureCoordScale', 1],
        rate: ['flAnimationRate', 0.1], rollScale: ['flRollScale', 1], low: ['flMinProjectionDepth', -128], high: ['flMaxProjectionDepth', 128],
      }),
      tints: {
        scale, fixed: scale.fixed?.map(seen), head: o.vecHeadColorScale ?? [1, 1, 1], tail: o.vecTailColorScale ?? [1, 1, 1],
        mode: ['MULTIPLY', 'REPLACE', 'ADD', 'MOD2X', 'MULTIPLY2X'].indexOf(o.nColorBlendType ?? 'MULTIPLY'),
      },
    };
    const { row, varying, sources } = look;
    const put = (at: number, value: Num, scale = 1, plus?: Num) => {
      if (value.fixed === undefined || (plus && plus.fixed === undefined)) varying.push({ at, value, scale, plus });
      else row[at] = value.fixed * scale + (plus?.fixed ?? 0);
    };
    const { nPerParticleAlphaReference: reference = 'NONE', nPerParticleAlphaRefWindow: window, nAlphaReferenceType: kept = '' } = o;
    row.set([
      stages.length, o.bRefract ? REFRACT : 0, look.cover, 0, 0, 0, 0, 0,
      PER_PARTICLE.indexOf(reference), PER_PARTICLE.indexOf(window ?? 'NONE'), /^OPAQUE_/.test(kept) ? 1 : 0, /_OPAQUE$/.test(kept) ? 1 : 0, 0, 0, 0, 0, 0, 0, 0, 0,
      ...(o.OutlineColor ?? [1, 1, 1]).map(toLinear), o.bOutline ? 1 : 0, o.flOutlineStart0 ?? 0.5, o.flOutlineStart1 ?? 0.6, o.flOutlineEnd0 ?? 0.7, o.flOutlineEnd1 ?? 0.8,
      0, 0, 0, look.hue < 0 ? 0 : 1,
    ]);
    put(3, z.num(o.flOverbrightFactor, 1), 1, z.num(o.flAddSelfAmount));
    put(4, z.num(o.flSelfIllumAmount));
    put(5, z.num(o.flDiffuseAmount, 1));
    put(6, z.num(o.flDesaturation));
    if (o.bRefract) {
      if (o.bRefractSolid) row[1] |= SOLID;
      put(7, z.num(o.flRefractAmount));
      if (o.nRefractBlurType === 'BLURFILTER_BOX') row[19] = Math.min(3, o.nRefractBlurRadius ?? 0);
    }
    put(12, z.num(o.flAlphaReferenceSoftness), window ? 0.5 : 1);
    if (window) put(13, z.num(o.flAlphaReferenceSoftness), 0.5);
    put(14, z.num(o.flSourceAlphaValueToMapToZero));
    put(15, z.num(o.flSourceAlphaValueToMapToOne, 1));
    put(16, z.num(o.flDepthBias), 1, z.num(o.VisibilityInputs?.flCameraBias));
    put(17, z.num(o.flFeatheringMinDist));
    if (o.nFeatheringMode) put(18, z.num(o.flFeatheringMaxDist, 15));
    stages.forEach(({ source, type, channels, blendMode, numbers, perParticle: p, random, clamps, sheet }: Stage, k: number) => {
      const at = 32 + k * 16;
      if (typeof source === 'number') row[at] = FIRST_GRADIENT + source;
      else sources.push({ at, name: source });
      row.set([type, channels, blendMode], at + 1);
      numbers.forEach((value, n) => put(at + 4 + n, value, n === 2 ? RADIANS : 1));
      row.set([p[0] | p[1] << 4 | p[2] << 8 | p[3] << 12, p[4] | p[5] << 4 | p[6] << 8, (random ? 1 : 0) | (clamps ? 2 : 0), sheet ? sheet.columns + sheet.rows * 256 : 0], at + 12);
    });
    return look;
  }

  const looksOf = (system: CompiledSystem) => (system.looks ??= (system.data.render ?? []).flatMap((o) => compileLook(o, system) ?? [])) as Look[];

  function writeRow(look: Look, s: System, row: number) {
    const at = row * TEXELS * 4, { varying, sources, hue } = look;
    rows.set(look.row, at);
    for (const { at: k, value, scale, plus } of varying) rows[at + k] = value(s, -1) * scale + (plus ? plus(s, -1) : 0);
    for (const { at: k, name } of sources) rows[at + k] = slots.get(name)!;
    if (hue >= 0) for (let k = 0; k < 3; k++) rows[at + 28 + k] = s.points[hue + k];
    else if (!varying.length) {
      look.written = row;
      look.batch = batch;
    }
  }

  const frame = [0, 0, 0];
  /** Which two frames of a sheet a particle is between. */
  function pickFrame({ sheet, o, n }: Look, s: System, i: number) {
    frame[0] = frame[1] = frame[2] = 0;
    if (!sheet) return;
    const { now } = s;
    const [first, count, loops] = sequenceAt(sheet, now[i + AT[9]]) ?? [0, 1, 0];
    const age = s.time - now[i + AT[8]];
    let at = o.nAnimationType === 'MANUAL_FRAMES' ? now[i + AT[38]] : o.nAnimationType === 'FIT_LIFETIME' ? age / Math.max(1e-6, now[i + AT[1]]) * count
      : age * n.rate(s, i) * (o.bAnimateInFPS ? 1 : count);
    if (!loops || o.nAnimationType === 'FIT_LIFETIME') at = Math.min(at, count - 1);
    at = Math.max(0, at);
    const whole = Math.floor(at);
    frame[0] = first + whole % count;
    frame[1] = first + (loops ? (whole + 1) % count : Math.min(whole + 1, count - 1));
    frame[2] = o.bBlendFramesSeq0 === false ? 0 : at - whole;
  }

  /** Color and opacity of a particle in `tint` and the result. */
  function shade(look: Look, s: System, i: number) {
    const { now } = s;
    const { gamma, tints: { mode, scale, fixed } } = look;
    let by = fixed;
    if (!by) {
      scale(s, i, by = scaled);
      for (let k = 0; k < 3; k++) by[k] = gamma ? toLinear(Math.max(0, by[k])) : Math.max(0, by[k]);
    }
    for (let k = 0; k < 3; k++) {
      const x = Math.min(1, Math.max(0, now[i + COLOR + k])), c = gamma ? toLinear(x) : x;
      tint[k] = mode === 1 ? by[k] : mode === 2 ? c + by[k] : c * by[k] * (mode >= 3 ? 2 : 1);
    }
    return Math.max(0, now[i + ALPHA]) * now[i + look.alpha2] * look.n.alpha(s, i);
  }
  const scaled = [1, 1, 1];

  /** Starts a quad with what its particle gives all of it, and returns its place in the buffer. */
  function open(s: System, i: number, row: number) {
    const { now } = s;
    const at = quads++ * QUAD;
    data[at + 24] = row;
    data[at + 25] = (now[i + NUMBER] * 0.61803398875 + s.seed / 4294967296) % 1;
    data[at + 26] = now[i + EXTRA];
    data[at + 27] = now[i + EXTRA2];
    data[at + 28] = s.time - now[i + BIRTH];
    data[at + 30] = frame[0] + frame[1] * 4096;
    data[at + 32] = frame[2];
    data[at + 33] = now[i + ROLL];
    data[at + 34] = now[i + YAW];
    data[at + 35] = now[i + PITCH];
    return at;
  }

  /** Paints both ends the same. */
  function paint(at: number, radius: number, alpha: number) {
    for (let k = 0; k < 3; k++) data[at + 16 + k] = data[at + 20 + k] = tint[k];
    data[at + 19] = data[at + 23] = data[at + 31] = alpha;
    data[at + 29] = radius;
  }

  /** Sizes are held between shares of the distance, and fade out where they would fill the picture. */
  function fit(look: Look, s: System, i: number, radius: number, distance: number, limited: boolean) {
    faded = 1;
    if (!limited) return radius;
    const { n } = look;
    const start = n.fadeSize(s, -1) * distance;
    if (radius > start) faded = Math.max(0, 1 - (radius - start) / Math.max(1e-6, n.goneSize(s, -1) * distance - start));
    return Math.min(Math.max(radius, n.minSize(s, i) * distance), n.maxSize(s, i) * distance);
  }
  let faded = 1;

  const order: number[] = [];
  let depths = new Float64Array(64);
  const farthest = (a: number, b: number) => depths[b / ROW] - depths[a / ROW] || a - b;
  /** Particles of a system that covers what is behind it, farthest first. */
  function sorted(look: Look, s: System) {
    order.length = s.count;
    for (let k = 0; k < s.count; k++) order[k] = k * ROW;
    if (look.cover && s.count > 1 && s.system.data.bShouldSort !== false) {
      const { now } = s;
      if (depths.length < s.count) depths = new Float64Array(now.length / ROW);
      for (let k = 0, i = 0; k < s.count; k++, i += ROW) depths[k] = now[i] * ahead[0] + now[i + 1] * ahead[1] + now[i + 2] * ahead[2];
      order.sort(farthest);
    }
    return order;
  }

  /** What is left of something pointing along (a, b, c) at (x, y, z), by how directly it points at the eye. */
  function facingFade(o: any, a: number, b: number, c: number, x: number, y: number, z: number) {
    const start = o.flStartFadeDot ?? 1, end = o.flEndFadeDot ?? 2;
    const dx = x - eye.x, dy = y - eye.y, dz = z - eye.z;
    const facing = Math.abs(a * dx + b * dy + c * dz) / (size3(a, b, c) * size3(dx, dy, dz) || 1);
    const t = Math.min(1, Math.max(0, (facing - start) / (end - start || 1)));
    return 1 - t * t * (3 - 2 * t);
  }

  const SHAPES: Record<string, (look: Look, s: System, row: number) => void> = {
    RenderSprites(look, s, row) {
      const { n, o, turn } = look;
      const { now } = s;
      const dots = look.dots && look.byNormal;
      for (const i of sorted(look, s)) {
        if (quads >= MAX_QUADS) return;
        const x = now[i], y = now[i + 1], z = now[i + 2];
        const distance = size3(x - eye.x, y - eye.y, z - eye.z);
        const radius = fit(look, s, i, now[i + RADIUS] * n.radius(s, i), distance, true);
        if (!(Math.abs(radius) > 1e-3)) continue;
        const cx = n.centerX(s, i), cy = n.centerY(s, i);
        if (unseen(x, y, z, Math.abs(radius) * (2 + Math.abs(cx) + Math.abs(cy)))) continue;
        let alpha = shade(look, s, i) * faded;
        if (!(alpha > 0.004)) continue;
        spot[0] = x - eye.x;
        spot[1] = y - eye.y;
        spot[2] = z - eye.z;
        let spin = now[i + ROLL], yaw = now[i + YAW];
        for (let k = 0; k < 3; k++) normal[k] = now[i + NORMAL + k];
        if (turn === 0) {
          for (let k = 0; k < 3; k++) {
            up[k] = above[k];
            right[k] = across[k];
          }
        } else if (turn === 1) {
          up[0] = up[1] = 0;
          up[2] = 1;
          cross(spot, up, right);
        } else if (turn === 2) {
          up[0] = normal[2] = 1;
          up[1] = up[2] = right[0] = right[2] = normal[0] = normal[1] = 0;
          right[1] = -1;
        } else if (turn === 4) {
          cross(normal, spot, up);
          const length = size3(normal[0], normal[1], normal[2]) || 1;
          for (let k = 0; k < 3; k++) right[k] = normal[k] / length;
        } else if (turn === 3) {
          axesOf(now[i + PITCH] / RADIANS, yaw / RADIANS, spin / RADIANS, turned);
          for (let k = 0; k < 3; k++) {
            normal[k] = turned[k];
            right[k] = -turned[3 + k];
            up[k] = turned[6 + k];
          }
          spin = yaw = 0;
        } else {
          cross(normal, Math.abs(normal[2]) > 0.899 ? FORWARD : UP, up);
          cross(normal, up, right);
          if (!o.bUseYawWithNormalAligned) yaw = 0;
        }
        if (dots) {
          alpha *= facingFade(o, normal[0], normal[1], normal[2], x, y, z);
        }
        if (spin) {
          const c = Math.cos(spin), d = Math.sin(spin);
          for (let k = 0; k < 3; k++) {
            const u = up[k], r = right[k];
            up[k] = u * c - r * d;
            right[k] = r * c + u * d;
          }
        }
        if (yaw) {
          const c = Math.cos(yaw), d = Math.sin(yaw);
          cross(up, right, normal);
          for (let k = 0; k < 3; k++) right[k] = right[k] * c + normal[k] * d;
        }
        pickFrame(look, s, i);
        const at = open(s, i, row);
        paint(at, radius, alpha);
        const left = (cx - 1) * radius, far = (cx + 1) * radius, top = (cy + 1) * radius, low = (cy - 1) * radius;
        for (let k = 0; k < 3; k++) {
          const at0 = now[i + k], r = right[k], u = up[k];
          data[at + k] = at0 + r * left + u * top;
          data[at + 4 + k] = at0 + r * far + u * top;
          data[at + 8 + k] = at0 + r * left + u * low;
          data[at + 12 + k] = at0 + r * far + u * low;
        }
        data[at + 3] = data[at + 7] = data[at + 15] = 1;
        data[at + 11] = 0;
      }
    },

    RenderTrails(look, s, row) {
      const { n, o, tints } = look;
      const { now } = s;
      const { flMaxLength: longest = 2000, flMinLength: shortest = 0, flLengthScale: scale = 1, flLengthFadeInTime: grows = 0, flConstrainRadiusToLengthRatio: ratio = 1, flForwardShift: forward = 0 } = o;
      const { byNormal } = look;
      for (const i of sorted(look, s)) {
        if (quads >= MAX_QUADS) return;
        const dx = now[i] - now[i + 3], dy = now[i + 1] - now[i + 4], dz = now[i + 2] - now[i + 5];
        const moved = size3(dx, dy, dz);
        if (moved < 1e-5) continue;
        const age = s.time - now[i + BIRTH];
        let length = (o.bIgnoreDT ? moved : moved / STEP) * now[i + AT[10]] * scale;
        if (grows > age) length *= age / grows;
        length = Math.min(longest, Math.max(shortest, length));
        if (length < 1e-3) continue;
        spot[0] = now[i] - eye.x;
        spot[1] = now[i + 1] - eye.y;
        spot[2] = now[i + 2] - eye.z;
        const radius = Math.min(fit(look, s, i, now[i + RADIUS] * n.radius(s, i), size3(spot[0], spot[1], spot[2]), !!o.bEnableFadingAndClamping), length * ratio);
        if (!(radius > 1e-3)) continue;
        // The narrower end squeezes its texture sideways, so the picture tapers without a crease.
        const head = Math.max(1e-3, n.headTaper(s, i)), tail = Math.max(1e-3, n.taper(s, i));
        if (unseen(now[i], now[i + 1], now[i + 2], length * (1 + Math.abs(forward)) + radius * Math.max(head, tail))) continue;
        let alpha = shade(look, s, i) * faded;
        if (look.dots) alpha *= facingFade(o, now[i + NORMAL], now[i + NORMAL + 1], now[i + NORMAL + 2], now[i], now[i + 1], now[i + 2]);
        if (!(alpha > 0.004)) continue;
        up[0] = dx / moved;
        up[1] = dy / moved;
        up[2] = dz / moved;
        if (byNormal) for (let k = 0; k < 3; k++) spot[k] = now[i + NORMAL + k];
        cross(up, spot, right);
        pickFrame(look, s, i);
        const at = open(s, i, row);
        data[at + 29] = radius;
        data[at + 31] = alpha;
        for (let end = 0; end < 2; end++) {
          const wide = end ? tail : head, back = (forward - end) * length, out = radius * wide, by = end ? tints.tail : tints.head, to = at + end * 8, color = at + 16 + end * 4;
          for (let k = 0; k < 3; k++) {
            const middle = now[i + k] + up[k] * back, aside = right[k] * out;
            data[to + k] = middle - aside;
            data[to + 4 + k] = middle + aside;
            data[color + k] = tint[k] * (by[k] === 1 ? 1 : toLinear(by[k]));
          }
          data[color + 3] = alpha * (end ? n.tailAlpha(s, i) : n.headAlpha(s, i));
          data[at + 3 + end * 4] = wide;
          data[at + 11 + end * 4] = end;
        }
      }
    },

    RenderRopes: function rope(look, s, row, start = 0, end = -1) {
      if (s.bolt && end < 0) {
        // Interpolation stops at each tip, even when another branch follows in the same buffer.
        for (const stop of s.bolt.ends) {
          rope(look, s, row, start, Math.min(stop, s.count));
          if (stop >= s.count) break;
          start = stop;
        }
        return;
      }
      const { n, o } = look;
      const { now } = s;
      const count = end < 0 ? s.count : end - start;
      if (count < 2) return;
      const { dots, byNormal } = look, closed = !!o.bClosedLoop && count > 2, flat = look.turn === 2, limited = !!o.bEnableFadingAndClamping;
      const least = Math.max(1, o.nMinTesselation ?? 1), top = Math.min(16, Math.max(least, o.nMaxTesselation ?? 128));
      const cable = o.class === 'RenderCables', repeats = cable ? n.repeats(s, -1) : 0;
      // One place in a randomly shifted texture for all of it, or it would break at every particle.
      const own = s.seed / 4294967296;
      const scalar = o.bUseScalarForTextureCoordinate ? AT[o.nScalarFieldForTextureCoordinate ?? 8] : -1;
      const size = n.worldSize(s, -1) || 1;
      let stretch = 1;
      if (o.nScaleCP1 >= 0 && o.nScaleCP2 >= 0) {
        const a = o.nScaleCP1 * POINT_SIZE, b = o.nScaleCP2 * POINT_SIZE;
        stretch = size3(s.points[a] - s.points[b], s.points[a + 1] - s.points[b + 1], s.points[a + 2] - s.points[b + 2]) || 1;
      }
      const shift = n.scroll(s, -1) * s.time + n.shift(s, -1), along = n.along(s, -1);
      const spans = closed ? count : count - 1;
      const at = (k: number) => (start + (closed ? (k + count) % count : Math.min(count - 1, Math.max(0, k)))) * ROW;
      const wideAt = (i: number) => now[i + RADIUS] * n.radius(s, i);
      const reachOf = (i: number, j: number) => size3(now[j] - now[i], now[j + 1] - now[i + 1], now[j + 2] - now[i + 2]);
      let travelled = 0;
      let before = false;
      pickFrame(look, s, at(0));
      // Of the four particles that a piece is bent by, the last three are those of the next one.
      let w0 = 0, w1 = wideAt(at(-1)), w2 = wideAt(at(0)), w3 = wideAt(at(1));
      let last = 0, length = reachOf(at(-1), at(0)), following = reachOf(at(0), at(1));
      let r2 = 0, g2 = 0, b2 = 0, shaded = 0, known = -1;
      for (let k = 0; k < spans; k++) {
        const i0 = at(k - 1), i1 = at(k), i2 = at(k + 1), i3 = at(k + 2);
        w0 = w1;
        w1 = w2;
        w2 = w3;
        w3 = wideAt(i3);
        last = length;
        length = following;
        following = reachOf(i2, i3);
        const v1 = cable ? k * repeats : ((scalar < 0 ? travelled : now[i1 + scalar] * along) + shift) / size / stretch;
        const v2 = cable ? v1 + repeats : scalar < 0 ? v1 + length / size / stretch : (now[i2 + scalar] * along + shift) / size / stretch;
        travelled += length;
        // The curve leaves the straight way between two particles by less than this share of the ways beside it.
        let reach = length / 2 + (last + following) * 0.08 + Math.max(w0, w1, w2, w3) * 1.3;
        const mx = (now[i1] + now[i2]) / 2, my = (now[i1 + 1] + now[i2 + 1]) / 2, mz = (now[i1 + 2] + now[i2 + 2]) / 2;
        if (limited) reach += n.minSize(s, i1) * (size3(mx - eye.x, my - eye.y, mz - eye.z) + reach);
        if (unseen(mx, my, mz, reach)) {
          before = false;
          continue;
        }
        const bend = size3(now[i3] - now[i2] - now[i1] + now[i0], now[i3 + 1] - now[i2 + 1] - now[i1 + 1] + now[i0 + 1], now[i3 + 2] - now[i2 + 2] - now[i1 + 2] + now[i0 + 2]);
        const steps = Math.min(top, Math.max(least, Math.ceil(length ? bend / length * 6 : 1)));
        if (known !== i1) {
          shaded = shade(look, s, i1);
          r2 = tint[0];
          g2 = tint[1];
          b2 = tint[2];
        }
        const r1 = r2, g1 = g2, b1 = b2;
        let a1 = shaded, a2 = shaded = shade(look, s, known = i2);
        r2 = tint[0];
        g2 = tint[1];
        b2 = tint[2];
        if (dots) {
          const h = i0 === i1 ? i2 : i0;
          if (byNormal) {
            a1 *= facingFade(o, now[i1 + NORMAL], now[i1 + NORMAL + 1], now[i1 + NORMAL + 2], now[i0], now[i0 + 1], now[i0 + 2]);
            a2 *= facingFade(o, now[i2 + NORMAL], now[i2 + NORMAL + 1], now[i2 + NORMAL + 2], now[i1], now[i1 + 1], now[i1 + 2]);
          } else {
            a1 *= facingFade(o, now[h] - now[i1], now[h + 1] - now[i1 + 1], now[h + 2] - now[i1 + 2], now[i0], now[i0 + 1], now[i0 + 2]);
            a2 *= facingFade(o, now[i1] - now[i2], now[i1 + 1] - now[i2 + 1], now[i1 + 2] - now[i2 + 2], now[i1], now[i1 + 1], now[i1 + 2]);
          }
        }
        for (let j = before ? 1 : 0; j <= steps; j++) {
          const t = j / steps, t2 = t * t, t3 = t2 * t;
          const c0 = (-t3 + 2 * t2 - t) / 2, c1 = (3 * t3 - 5 * t2 + 2) / 2, c2 = (-3 * t3 + 4 * t2 + t) / 2, c3 = (t3 - t2) / 2;
          const d0 = (-3 * t2 + 4 * t - 1) / 2, d1 = (9 * t2 - 10 * t) / 2, d2 = (-9 * t2 + 8 * t + 1) / 2, d3 = (3 * t2 - 2 * t) / 2;
          for (let c = 0; c < 3; c++) {
            const p0 = now[i0 + c], p1 = now[i1 + c], p2 = now[i2 + c], p3 = now[i3 + c];
            spot[c] = p0 * c0 + p1 * c1 + p2 * c2 + p3 * c3;
            up[c] = p0 * d0 + p1 * d1 + p2 * d2 + p3 * d3;
          }
          // Away from whoever looks at its front.
          if (byNormal) for (let c = 0; c < 3; c++) normal[c] = -now[i1 + NORMAL + c] * (1 - t) - now[i2 + NORMAL + c] * t;
          else if (flat) {
            normal[0] = normal[1] = 0;
            normal[2] = -1;
          } else {
            normal[0] = spot[0] - eye.x;
            normal[1] = spot[1] - eye.y;
            normal[2] = spot[2] - eye.z;
          }
          cross(up, normal, right);
          let wide = Math.max(0, w0 * c0 + w1 * c1 + w2 * c2 + w3 * c3);
          faded = 1;
          if (limited) wide = fit(look, s, i1, wide, size3(spot[0] - eye.x, spot[1] - eye.y, spot[2] - eye.z), true);
          // The end of one piece is the start of the next.
          const kept = edge;
          edge = next;
          next = kept;
          for (let c = 0; c < 3; c++) {
            next[c] = spot[c] - right[c] * wide;
            next[3 + c] = spot[c] + right[c] * wide;
          }
          next[6] = r1 + (r2 - r1) * t;
          next[7] = g1 + (g2 - g1) * t;
          next[8] = b1 + (b2 - b1) * t;
          next[9] = (a1 + (a2 - a1) * t) * faded;
          next[10] = v1 + (v2 - v1) * t;
          if (before && (edge[9] > 0.004 || next[9] > 0.004) && quads < MAX_QUADS) {
            const to = open(s, i1, row);
            for (let c = 0; c < 3; c++) {
              data[to + c] = edge[c];
              data[to + 4 + c] = edge[3 + c];
              data[to + 8 + c] = next[c];
              data[to + 12 + c] = next[3 + c];
            }
            for (let c = 0; c < 4; c++) {
              data[to + 16 + c] = edge[6 + c];
              data[to + 20 + c] = next[6 + c];
            }
            data[to + 3] = data[to + 7] = 1;
            data[to + 11] = edge[10];
            data[to + 15] = next[10];
            data[to + 25] = own;
            data[to + 29] = wide;
            data[to + 31] = next[9];
          }
          before = true;
        }
      }
    },

    RenderProjected(look, s, row) {
      const { n, o } = look;
      const { now } = s;
      const { color, tint: [r, g, b], glow, light = 0, cut = 0, edge = 0, slope = 0, sharp = 1, opacity = 1, both = 0, stain = 0 } = look.decal!;
      for (let i = 0; i < s.count * ROW; i += ROW) {
        const radius = now[i + RADIUS];
        const low = o.bEnableProjectedDepthControls ? n.low(s, i) : -radius, high = o.bEnableProjectedDepthControls ? n.high(s, i) : radius;
        if (!(radius > 1e-3) || quads >= MAX_QUADS || unseen(now[i], now[i + 1], now[i + 2], radius * 1.5 + Math.max(Math.abs(low), Math.abs(high)))) continue;
        const alpha = shade(look, s, i) * opacity;
        if (!(alpha > 0.004)) continue;
        const own = i ? used < MAX_ROWS ? used++ : row : row;
        const spin = now[i + AT[4]] * n.rollScale(s, i), c = Math.cos(spin), d = Math.sin(spin);
        const x = now[i], y = now[i + 1], z = now[i + 2], at = own * TEXELS * 4;
        sides[0].set(d, -c, 0);
        sides[1].set(c, d, 0);
        sides[2].set(0, 0, 1);
        if (o.bOrientToNormal) {
          tilt.setFromUnitVectors(sides[2], projected.fromArray(now, i + AT[21]).normalize());
          for (const side of sides) side.applyQuaternion(tilt);
        }
        rows.fill(0, at, at + TEXELS * 4);
        rows[at + 1] = DECAL;
        rows[at + 17] = low;
        rows[at + 18] = high;
        rows[at + 19] = stain;
        rows[at + 20] = light;
        rows[at + 21] = cut;
        for (const { strVariable, nVariableField = 18, flScale = 1 } of o.MaterialVars ?? []) {
          if (strVariable === '$SELFILLUM') rows[at + 20] = now[i + AT[nVariableField]] * flScale;
          else if (strVariable === '$CUTOFF' && cut) rows[at + 21] = now[i + AT[nVariableField]] * flScale;
        }
        rows[at + 22] = slots.get(color)!;
        rows[at + 23] = glow ? slots.get(glow)! : -1;
        rows[at + 24] = edge;
        rows[at + 25] = slope;
        rows[at + 26] = sharp;
        rows[at + 27] = both;
        for (let k = 0; k < 3; k++) {
          const side = sides[k], scale = k < 2 ? 1 / radius : 1, to = at + 32 + k * 4;
          rows[to] = side.x * scale;
          rows[to + 1] = side.y * scale;
          rows[to + 2] = side.z * scale;
          rows[to + 3] = -(side.x * x + side.y * y + side.z * z) * scale;
        }
        projected.set(x, y, z).addScaledVector(sides[2], 40).toArray(rows, at + 44);
        tint[0] *= r;
        tint[1] *= g;
        tint[2] *= b;
        let x0 = 1, x1 = -1, y0 = 1, y1 = -1;
        for (let k = 0; k < 8; k++) {
          projected.set(x, y, z).addScaledVector(sides[0], k & 1 ? radius : -radius).addScaledVector(sides[1], k & 2 ? radius : -radius)
            .addScaledVector(sides[2], k & 4 ? high : low).applyMatrix4(mesh.matrixWorld).applyMatrix4(toView);
          if (projected.z > -4) {
            x0 = y0 = -1;
            x1 = y1 = 1;
            break;
          }
          projected.applyMatrix4(lens);
          x0 = Math.min(x0, projected.x);
          x1 = Math.max(x1, projected.x);
          y0 = Math.min(y0, projected.y);
          y1 = Math.max(y1, projected.y);
        }
        x0 = Math.max(x0, -1);
        y0 = Math.max(y0, -1);
        x1 = Math.min(x1, 1);
        y1 = Math.min(y1, 1);
        if (x0 >= x1 || y0 >= y1) continue;
        const to = open(s, i, own);
        paint(to, radius, alpha);
        data.fill(0, to, to + 16);
        for (let k = 0; k < 4; k++) {
          data[to + k * 4] = k & 1 ? x1 : x0;
          data[to + k * 4 + 1] = k & 2 ? y1 : y0;
        }
      }
    },
  };

  SHAPES.RenderCables = SHAPES.RenderRopes;
  let edge = new Float64Array(11), next = new Float64Array(11);

  const projected = new THREE.Vector3(), tilt = new THREE.Quaternion();
  const sides = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const view = new THREE.Matrix4();
  let toView = new THREE.Matrix4(), lens = new THREE.Matrix4();
  let length = 0;

  let places = new Float32Array(8 * 6);
  /** Moves the particles back to where they were part of the way through the last step. */
  function lean({ now, before, late, count }: System, part: number) {
    if (places.length < count * 6) places = new Float32Array(now.length);
    for (let k = 0, i = 0; k < count; k++, i += ROW) {
      for (let j = 0; j < 6; j++) places[k * 6 + j] = now[i + j];
      // Those made in this step have no way behind them.
      if (late[k] < 0) for (let j = 0; j < 3; j++) {
        const back = (before[k * 3 + j] - now[i + j]) * (1 - part);
        now[i + j] += back;
        now[i + 3 + j] += back;
      }
    }
  }

  function straighten({ now, count }: System) {
    for (let k = 0, i = 0; k < count; k++, i += ROW) for (let j = 0; j < 6; j++) now[i + j] = places[k * 6 + j];
  }

  function collect(s: System, part: number) {
    if (s.off || s.idle) return;
    const at = (s.count >> 1) * ROW, from = s.count ? s.now : s.points;
    const depth = size3(from[at] - eye.x, from[at + 1] - eye.y, from[at + 2] - eye.z);
    if (depth >= s.system.far) return;
    if (s.count) {
      const near = Math.min(depth, 4e5) * 1024 | 0;
      for (const look of looksOf(s.system)) {
        if (look.glows && pass.bloom?.enabled === false) continue;
        const item = items[length++] ??= {} as Item;
        item.look = look;
        item.system = s;
        item.part = part;
        // The scene texture predates marks and flashes. Bending it over them would erase them.
        item.depth = near + (look.glows ? -2 * LAYER : look.o.bRefract ? LAYER : look.decal ? 0 : -LAYER);
        queue.push(item);
      }
    }
    for (const child of s.children) collect(child, part);
  }

  const cleared = new THREE.Color();
  const pass = new class extends Pass {
    bloom?: UnrealBloomPass;

    constructor() {
      super();
      this.needsSwap = false;
    }

    /** Runs right after a pass that swapped the targets, so the one to write next still holds the scene as it was drawn. */
    render(renderer: THREE.WebGLRenderer, { texture, depthTexture }: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
      const { camera } = draw;
      if (!camera) return;
      const { bloom } = this, glowing = !!bloom?.enabled && glowGeometry.groups.length > 0;
      if (bloom) bloom.materialHighPassFilter.uniforms.effects.value = glowing ? glowTarget.texture : null;
      if (!quads && !lights.count) return;
      // Each new graphics context needs the full allocation before partial uploads.
      if (quads) {
        corners.image.height = renderer.properties.has(corners) ? Math.ceil(quads / QUADS_ACROSS) : MAX_QUADS / QUADS_ACROSS;
        params.image.height = renderer.properties.has(params) ? used : MAX_ROWS;
      }
      shared.sceneColor.value = texture;
      shared.sceneDepth.value = depthTexture;
      shared.view.value.set(camera.near, camera.far);
      const { autoClear } = renderer;
      const update = renderer.shadowMap.needsUpdate;
      renderer.autoClear = renderer.shadowMap.needsUpdate = false;
      if (glowing) {
        glowTarget.setSize(Math.ceil(depthTexture!.width / GLOW_GRAIN), Math.ceil(depthTexture!.height / GLOW_GRAIN));
        renderer.getClearColor(cleared);
        const clearedAlpha = renderer.getClearAlpha();
        renderer.setClearColor(0, 0);
        renderer.setRenderTarget(glowTarget);
        renderer.clear();
        renderer.render(glowScene, camera);
        renderer.setClearColor(cleared, clearedAlpha);
      }
      renderer.setRenderTarget(read);
      const split = lights.count ? refracted * 6 : 0;
      if (split) {
        geometry.setDrawRange(0, split);
        renderer.render(scene, camera);
      }
      if (lights.count) renderer.render(lights.scene, camera);
      if (geometry.groups.length && split < quads * 6) {
        geometry.setDrawRange(split, Infinity);
        renderer.render(scene, camera);
      }
      renderer.autoClear = autoClear;
      renderer.shadowMap.needsUpdate = update;
    }
  }();

  const draw = {
    pass, scene, eye,
    camera: undefined as THREE.PerspectiveCamera | undefined,
    get quads() { return quads; },
    get batches() { return geometry.groups.length; },
    /** Textures that an effect's systems draw with. */
    texturesOf: (system: CompiledSystem) => looksOf(system).flatMap((look) => look.textures),

    /** Points the camera for this frame, before anything asks where it is. */
    aim(camera: THREE.PerspectiveCamera) {
      draw.camera = camera;
      const e = camera.matrixWorld.elements;
      eye.set(e[12], -e[14], e[13]);
      const m = view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld).elements;
      for (let k = 0; k < 5; k++) {
        const row = k >> 1, sign = k & 1 ? -1 : 1, to = k * 4;
        for (let c = 0; c < 4; c++) bounds[to + c] = m[c * 4 + 3] + (k < 4 ? sign * m[c * 4 + row] : 0);
        const length = size3(bounds[to], bounds[to + 1], bounds[to + 2]);
        for (let c = 0; c < 4; c++) bounds[to + c] /= length;
      }
      shared.eye.value.copy(eye);
      shared.hazeRange.value.set(fog.near, fog.far);
      for (const [axis, sign, out] of [[0, 1, across], [4, 1, above], [8, -1, ahead]] as [number, number, number[]][]) {
        out[0] = e[axis] * sign;
        out[1] = -e[axis + 2] * sign;
        out[2] = e[axis + 1] * sign;
      }
      shared.ahead.value.fromArray(ahead);
      toView = camera.matrixWorldInverse;
      lens = camera.projectionMatrix;
    },

    /** Turns the systems of the effects in view into quads, farthest first, in as few draw calls as their textures allow. */
    fill(roots: Iterable<System>, seconds: number) {
      quads = refracted = used = length = queue.length = 0;
      blobs.begin();
      models.begin();
      lights.begin();
      geometry.clearGroups();
      glowGeometry.clearGroups();
      slots.clear();
      batch++;
      for (const root of roots) collect(root, root.part);
      queue.sort((a, b) => b.depth - a.depth);
      let start = 0, glowing = false;
      const close = () => {
        if (quads > start) {
          const k = geometry.groups.length + glowGeometry.groups.length;
          const material = materials[k] ??= makeMaterial();
          material.uniforms.grain.value = glowing ? GLOW_GRAIN : 1;
          const maps = material.uniforms.maps.value as THREE.Texture[];
          for (let slot = 0; slot < SLOTS; slot++) maps[slot] = blank;
          for (const [name, slot] of slots) maps[slot] = textures.get(name)!;
          (glowing ? glowGeometry : geometry).addGroup(start * 6, (quads - start) * 6, k);
        }
        start = quads;
        slots.clear();
        batch++;
      };
      let leant: System | undefined, time = 0;
      const straight = () => {
        if (!leant) return;
        straighten(leant);
        leant.time = time;
        leant = undefined;
      };
      for (let k = 0; k < queue.length && used < MAX_ROWS && quads < MAX_QUADS; k++) {
        const { look, system, part } = queue[k];
        let fresh = 0, ready = true;
        if (look.held !== batch) for (const name of look.textures) {
          if (!textures.get(name)) ready = false;
          if (!slots.has(name)) fresh++;
        }
        if (!ready) continue;
        if (leant !== system) {
          straight();
          if (part < 1) {
            leant = system;
            time = system.time;
            lean(system, part);
            system.time -= (1 - part) * STEP;
          }
        }
        if (look.blobs) {
          const name = look.o.hMaterial;
          blobs.add(look.blobs, system, textures.get(look.textures[0])!, models.tint(name) ?? textures.materials[name].tint);
          continue;
        }
        if (look.placing) {
          models.add(look.placing, system, seconds);
          continue;
        }
        if (look.lamp) {
          lights.add(look.lamp, system, eye, draw.camera!);
          continue;
        }
        if (slots.size + fresh > SLOTS || look.glows !== glowing) close();
        glowing = look.glows;
        if (look.held !== batch) for (const name of look.textures) if (!slots.has(name)) slots.set(name, slots.size);
        look.held = batch;
        const from = quads, written = look.batch === batch, row = written ? look.written : used++;
        look.shape(look, system, row);
        if (look.o.bRefract) refracted = quads;
        if (written) continue;
        if (quads === from) used = row;
        else if (!look.decal) writeRow(look, system, row);
      }
      straight();
      close();
      models.end();
      if (!quads) return;
      corners.needsUpdate = params.needsUpdate = true;
    },

    dispose() {
      blobs.dispose();
      models.dispose();
      lights.dispose();
      geometry.dispose();
      glowGeometry.dispose();
      glowTarget.dispose();
      corners.dispose();
      params.dispose();
      gradients.dispose();
      blank.dispose();
      for (const material of materials) material.dispose();
    },
  };
  return draw;
}
