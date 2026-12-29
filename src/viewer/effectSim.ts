/**
 * Runs the game's particle systems, as exported to public/game/fx/systems, on a fixed clock. The same effect
 * replayed to the same moment always looks the same, since every random choice is hashed from the effect's seed,
 * the particle's number and the place it is asked for.
 *
 * To support another operator, add it to INIT, OP, PRE, FORCE, CONSTRAIN or EMIT below under the name it has in the
 * system files. Each entry turns the operator's fields into a function that runs per new particle or per step.
 */

import ATTACHMENTS from './effectAttachments.json' with { type: 'json' };

// The fields come from hundreds of kinds of operator, each with its own.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Fields = Record<string, any>;
export type Operator = Fields & { class: string };
export interface SystemData extends Fields {
  pre?: Operator[];
  emit?: Operator[];
  init?: Operator[];
  op?: Operator[];
  force?: Operator[];
  constrain?: Operator[];
  render?: Operator[];
  child?: { ref: string; delay?: number; endCap?: boolean }[];
}

export interface Sheet {
  columns: number;
  rows: number;
  /** First frame, number of frames and whether they loop. */
  sequences: [number, number, number][];
}

export function sequenceAt(sheet: Sheet, sequence: number) {
  return sheet.sequences[Math.max(0, Math.round(sequence)) % sheet.sequences.length];
}

/** File name of a texture under public/game/fx/textures, as scripts/export-assets.mjs makes it. */
export const textureName = (path: string) => path.replace(/^materials\//, '').replace(/\.\w+$/, '').replaceAll('/', '-');

/** What effects ask of the scene around them. */
export interface EffectWorld {
  eye: ArrayLike<number>;
  /** Height of the ground at most `reach` below a point. */
  ground(x: number, y: number, z: number, reach: number): number | undefined;
}

/** A model that effects can be spread over: hitboxes and, per hitbox, the bone's matrix as twelve numbers. */
export interface Body {
  hitboxes: ArrayLike<number>[];
  bones: Float32Array;
  pose?(box: number): void;
}

/** The game's client steps effects once a frame; velocities are stored as the distance covered in one of these. */
export const STEP = 1 / 64;
/** A system begins as if its last step had taken 0.05 s, which is what its first particles' velocities are stored for. */
const FIRST = 0.05 / STEP;
export const POINTS = 64;
/** Position, then the forward, left and up axes; now and at the previous step. */
export const POINT_SIZE = 24;
const RADIANS = Math.PI / 180;

/** Place of each of the game's particle attributes in a particle's row. */
export const AT: Record<number, number> = {
  0: 0, 2: 3, 1: 6, 3: 7, 4: 8, 5: 9, 6: 10, 7: 13, 8: 14, 9: 15, 10: 16, 11: 17, 12: 18, 13: 19, 16: 20, 17: 21, 18: 24,
  20: 25, 21: 26, 22: 29, 23: 32, 26: 33, 27: 34, 30: 35, 39: 38, 40: 39, 33: 40, 46: 41, 34: 42, 38: 43, 15: 44, 14: 47,
  47: 48, 45: 49, 19: 50, 32: 52,
};
const PATH = 51;
export const ROW = 55;
const POS = 0, PREV = 3, LIFE = 6, RADIUS = 7, ROLL = 8, ROLL_SPEED = 9, COLOR = 10, ALPHA = 13, BIRTH = 14, SEQUENCE = 15, ID = 17,
  YAW = 18, NORMAL = 26, PARENT = 40, LOCAL = 44, HITBOX = 47;
export const VECTORS = new Set([0, 2, 6, 15, 17, 21, 22, 30, 32]);
/** Attributes the files give in degrees. */
const ANGLES = new Set([4, 5, 12, 20]);

/** An input. `shared` is set if it is the same for every particle of a system, and `fixed` if it never changes at all. */
export interface Num {
  (s: System, i: number): number;
  shared?: boolean;
  fixed?: number;
}
export interface Vec {
  (s: System, i: number, out: number[]): void;
  shared?: boolean;
  fixed?: number[];
}
type PerParticle = (s: System, i: number) => void;
type PerStep = (s: System, dt: number) => void;

const clamp = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x;
const ease = (x: number) => x * x * (3 - 2 * x);
const bias = (x: number, b: number) => x / ((1 / b - 2) * (1 - x) + 1);

export function random(seed: number, id: number, salt: number) {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(id + 1, 0xc2b2ae35) ^ Math.imul(salt + 1, 0x27d4eb2f);
  h = Math.imul(h ^ h >>> 15, 0x2c1b3c6d);
  h = Math.imul(h ^ h >>> 12, 0x297a2d39);
  return ((h ^ h >>> 15) >>> 0) / 4294967296;
}

const SHUFFLED = Uint8Array.from({ length: 256 }, (_, i) => i);
for (let i = 255; i > 0; i--) {
  const j = Math.floor(random(0, i, 0) * (i + 1)), kept = SHUFFLED[i];
  SHUFFLED[i] = SHUFFLED[j];
  SHUFFLED[j] = kept;
}

/** The sixteen directions that noise slopes along, two of the three axes each. Looked up, as branches on them cannot be foreseen. */
const SLOPE_X = new Float64Array(16), SLOPE_Y = new Float64Array(16), SLOPE_Z = new Float64Array(16);
for (let h = 0; h < 16; h++) {
  (h < 8 ? SLOPE_X : SLOPE_Y)[h] = h & 1 ? -1 : 1;
  (h < 4 ? SLOPE_Y : h === 12 || h === 14 ? SLOPE_X : SLOPE_Z)[h] = h & 2 ? -1 : 1;
}
const slope = (h: number, x: number, y: number, z: number) => SLOPE_X[h & 15] * x + SLOPE_Y[h & 15] * y + SLOPE_Z[h & 15] * z;

/** Gradient noise from -1 to 1. */
export function noise(x: number, y: number, z: number) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  x -= ix;
  y -= iy;
  z -= iz;
  const u = x * x * x * (x * (x * 6 - 15) + 10), v = y * y * y * (y * (y * 6 - 15) + 10), w = z * z * z * (z * (z * 6 - 15) + 10);
  // Eight corners, with the shuffling of their places written out: this runs a dozen times for a particle that swirls.
  const x0 = SHUFFLED[ix & 255], x1 = SHUFFLED[ix + 1 & 255];
  const x0y0 = SHUFFLED[x0 + iy & 255], x0y1 = SHUFFLED[x0 + iy + 1 & 255], x1y0 = SHUFFLED[x1 + iy & 255], x1y1 = SHUFFLED[x1 + iy + 1 & 255];
  const a = slope(SHUFFLED[x0y0 + iz & 255], x, y, z), b = slope(SHUFFLED[x0y1 + iz & 255], x, y - 1, z);
  const c = slope(SHUFFLED[x0y0 + iz + 1 & 255], x, y, z - 1), d = slope(SHUFFLED[x0y1 + iz + 1 & 255], x, y - 1, z - 1);
  const e = a + (slope(SHUFFLED[x1y0 + iz & 255], x - 1, y, z) - a) * u, f = b + (slope(SHUFFLED[x1y1 + iz & 255], x - 1, y - 1, z) - b) * u;
  const g = c + (slope(SHUFFLED[x1y0 + iz + 1 & 255], x - 1, y, z - 1) - c) * u, h = d + (slope(SHUFFLED[x1y1 + iz + 1 & 255], x - 1, y - 1, z - 1) - d) * u;
  const low = e + (f - e) * v;
  return low + (g + (h - g) * v - low) * w;
}

function curl(x: number, y: number, z: number, out: number[]) {
  const e = 0.05;
  const bx = x + 31.4, by = y - 17.2, bz = z + 5.8, cx = x - 9.1, cy = y + 47.3, cz = z - 23.9;
  out[0] = (noise(cx, cy + e, cz) - noise(cx, cy - e, cz) - noise(bx, by, bz + e) + noise(bx, by, bz - e)) / (2 * e);
  out[1] = (noise(x, y, z + e) - noise(x, y, z - e) - noise(cx + e, cy, cz) + noise(cx - e, cy, cz)) / (2 * e);
  out[2] = (noise(bx + e, by, bz) - noise(bx - e, by, bz) - noise(x, y + e, z) + noise(x, y - e, z)) / (2 * e);
}

const fixed = (value: number): Num => Object.assign(() => value, { shared: true, fixed: value });
/** An input that is as shared as those it is made of. */
const numFrom = (sources: (Num | Vec)[], run: Num): Num => Object.assign(run, { shared: sources.every((source) => source.shared) });
const vecFrom = (sources: (Num | Vec)[], run: Vec): Vec => Object.assign(run, { shared: sources.every((source) => source.shared) });

/** One of a file's inputs worked out per system or, for particle `i`, per particle. */
export class Compiler {
  unsupported = new Set<string>();
  jumps: ((points: Float32Array) => boolean)[] = [];
  salt = 0;
  slots = 0;
  /** The renderer of the system that draws models, if any. */
  model?: Operator;
  sheet?: Sheet;
  boltPoint?: number;

  /** A number that lasts between steps, per running system. */
  slot() {
    return this.slots++;
  }

  num(input: unknown, fallback = 0): Num {
    if (input === undefined) return fixed(fallback);
    if (typeof input === 'number') return fixed(input);
    if (typeof input === 'boolean') return fixed(input ? 1 : 0);
    const field = input as Fields;
    const source = this.source(field);
    const { map } = field;
    // Files keep the mapping of an input that was later made random, which the game no longer applies.
    if (!map || /^RANDOM/.test(field.type)) return source;
    if (map === 'MULT') {
      const { flMultFactor: factor = 1 } = field;
      return numFrom([source], (s, i) => source(s, i) * factor);
    }
    if (map === 'MOD') {
      const { flMultFactor: factor = 1 } = field;
      return numFrom([source], (s, i) => source(s, i) % factor);
    }
    if (map === 'REMAP') {
      const { flInput0 = 0, flInput1 = 1, flOutput0 = 0, flOutput1 = 1, nInputMode, flBiasParameter: by = 0, nBiasType } = field;
      const looped = nInputMode === 'LOOPED', per = flInput1 === flInput0 ? 0 : 1 / (flInput1 - flInput0);
      return numFrom([source], (s, i) => {
        let t = per && (source(s, i) - flInput0) * per;
        t = looped ? t - Math.floor(t) : clamp(t);
        return flOutput0 + (flOutput1 - flOutput0) * (by ? shape(t, by, nBiasType) : t);
      });
    }
    if (map === 'NOTCHED') {
      const { flNotchedRangeMin: low = 0, flNotchedRangeMax: high = 1, flNotchedOutputOutside: outside = 0, flNotchedOutputInside: inside = 1 } = field;
      return numFrom([source], (s, i) => {
        const x = source(s, i);
        return x >= low && x <= high ? inside : outside;
      });
    }
    if (map === 'CURVE') {
      const points = field.curve as number[][];
      if (!points.length) return fixed(0);
      const last = points.length - 1, low = points[0][0], high = points[last][0];
      const looped = field.nInputMode === 'LOOPED' && high > low;
      // Per piece: where it starts, one over its length, and the cubic from there.
      const pieces = new Float64Array(last * 6);
      for (let k = 0; k < last; k++) {
        const [x0, y0, , out] = points[k], [x1, y1, into] = points[k + 1];
        const h = x1 - x0, up = h * out, down = h * into, rise = y1 - y0;
        pieces.set([x0, h ? 1 / h : 0, y0, up, 3 * rise - 2 * up - down, up + down - 2 * rise], k * 6);
      }
      const first = points[0][1], end = points[last][1];
      return numFrom([source], (s, i) => {
        let x = source(s, i);
        if (looped) x = low + (((x - low) % (high - low)) + high - low) % (high - low);
        if (x <= low) return first;
        if (x >= high) return end;
        let k = pieces.length - 6;
        while (pieces[k] >= x) k -= 6;
        const t = (x - pieces[k]) * pieces[k + 1];
        return pieces[k + 2] + t * (pieces[k + 3] + t * (pieces[k + 4] + t * pieces[k + 5]));
      });
    }
    this.unsupported.add('input map ' + map);
    return source;
  }

  private source(field: Fields): Num {
    const salt = this.salt++;
    const { type } = field;
    const component = field.nVectorComponent ?? 0;
    switch (type) {
      case 'RANDOM_UNIFORM':
      case 'RANDOM_BIASED': {
        const { flRandomMin: low = 0, flRandomMax: high = 1, bHasRandomSignFlip: flips, flBiasParameter: by = 0, nBiasType } = field;
        const varying = field.nRandomMode === 'VARYING';
        const bent = type === 'RANDOM_BIASED' ? by : 0;
        return (s, i) => {
          const id = (i < 0 ? -1 : s.now[i + ID]) + (varying ? Math.round(s.time / STEP) * 7919 : 0);
          const t = random(s.seed, id, salt), value = low + (high - low) * (bent ? shape(t, bent, nBiasType) : t);
          return flips && random(s.seed, id, salt + 5e5) < 0.5 ? -value : value;
        };
      }
      case 'COLLECTION_AGE': return numFrom([], (s) => s.time);
      case 'ENDCAP_AGE': return numFrom([], (s) => s.ended < 0 ? 0 : s.time - s.ended);
      case 'PARTICLE_AGE': return (s, i) => i < 0 ? s.time : s.time - s.now[i + BIRTH];
      case 'PARTICLE_AGE_NORMALIZED': return (s, i) => i < 0 ? 0 : clamp(lived(s, i));
      case 'PARTICLE_NUMBER': return (s, i) => i < 0 ? 0 : s.now[i + ID];
      case 'PARTICLE_NUMBER_NORMALIZED': return (s, i) => s.count > 1 ? Math.max(0, i / ROW) / (s.count - 1) : 0;
      case 'PARTICLE_FLOAT':
      case 'PARTICLE_INITIAL_FLOAT': {
        const attribute = field.nScalarAttribute ?? 3;
        const at = AT[attribute], unit = ANGLES.has(attribute) ? 1 / RADIANS : 1;
        return type === 'PARTICLE_FLOAT' ? (s, i) => i < 0 ? 0 : s.now[i + at] * unit : (s, i) => i < 0 ? 0 : s.born[i + at] * unit;
      }
      case 'PARTICLE_VECTOR_COMPONENT': {
        const at = AT[field.nVectorAttribute ?? 6] + component;
        return (s, i) => i < 0 ? 0 : s.now[i + at];
      }
      case 'PARTICLE_SPEED': return (s, i) => i < 0 ? 0
        : size3(s.now[i] - s.now[i + PREV], s.now[i + 1] - s.now[i + PREV + 1], s.now[i + 2] - s.now[i + PREV + 2]) / STEP;
      case 'CONTROL_POINT_COMPONENT': {
        const at = (field.nControlPoint ?? 0) * POINT_SIZE + component;
        return numFrom([], (s) => s.points[at]);
      }
      case 'PARTICLE_NOISE': {
        const { flNoiseOutputMin: low = 0, flNoiseOutputMax: high = 1, flNoiseScale: scale = 0.1, vecNoiseOffsetRate: rate = [0, 0, 0], flNoiseOffset: offset = 0 } = field;
        const at = AT[field.nNoiseInputVectorAttribute ?? 0];
        return (s, i) => {
          if (i < 0) return low;
          const { now, time } = s;
          const n = noise((now[i + at] + rate[0] * time) * scale + offset, (now[i + at + 1] + rate[1] * time) * scale, (now[i + at + 2] + rate[2] * time) * scale);
          return low + (high - low) * clamp(n * 0.5 + 0.5);
        };
      }
      case undefined: return fixed(0);
    }
    this.unsupported.add('input ' + type);
    return fixed(0);
  }

  vec(input: unknown, fallback: number[] = [0, 0, 0]): Vec {
    const value = input ?? fallback;
    if (Array.isArray(value)) {
      const [x, y, z] = value as number[];
      return Object.assign((_s: System, _i: number, out: number[]) => {
        out[0] = x;
        out[1] = y;
        out[2] = z;
      }, { shared: true, fixed: [x, y, z] });
    }
    const field = value as Fields;
    const [sx, sy, sz] = field.vVectorAttributeScale ?? field.vCPValueScale ?? [1, 1, 1];
    const point = (field.nControlPoint ?? 0) * POINT_SIZE;
    switch (field.type) {
      case 'FLOAT_COMPONENTS': {
        const [x, y, z] = (field.components as unknown[]).map((part) => this.num(part));
        return vecFrom([x, y, z], (s, i, out) => {
          out[0] = x(s, i);
          out[1] = y(s, i);
          out[2] = z(s, i);
        });
      }
      case 'FLOAT_INTERP_GRADIENT': {
        const at = this.num(field.at);
        const stops = field.gradient as number[][];
        return vecFrom([at], (s, i, out) => sampleGradient(stops, at(s, i), out));
      }
      case 'FLOAT_INTERP_CLAMPED':
      case 'FLOAT_INTERP_OPEN': {
        const at = this.num(field.at);
        const { from: start = [0, 0, 0], to = [0, 0, 0], low = 0, high = 1 } = field;
        const held = field.type === 'FLOAT_INTERP_CLAMPED', per = 1 / ((high - low) || 1);
        return vecFrom([at], (s, i, out) => {
          let t = (at(s, i) - low) * per;
          if (held) t = clamp(t);
          for (let k = 0; k < 3; k++) out[k] = start[k] + (to[k] - start[k]) * t;
        });
      }
      case 'RANDOM_UNIFORM':
      case 'RANDOM_UNIFORM_OFFSET': {
        const salt = this.salt;
        this.salt += 3;
        const { vRandomMin: low = [0, 0, 0], vRandomMax: high = [0, 0, 0] } = field;
        return (s, i, out) => {
          const id = i < 0 ? -1 : s.now[i + ID];
          for (let k = 0; k < 3; k++) out[k] = low[k] + (high[k] - low[k]) * random(s.seed, id, salt + k);
        };
      }
      case 'CP_VALUE': return vecFrom([], (s, _i, out) => {
        out[0] = s.points[point] * sx;
        out[1] = s.points[point + 1] * sy;
        out[2] = s.points[point + 2] * sz;
      });
      case 'CP_RELATIVE_POSITION':
      case 'CP_RELATIVE_DIR': {
        const [x, y, z] = field.vCPRelativePosition ?? field.vCPRelativeDir ?? (field.type === 'CP_RELATIVE_DIR' ? [1, 0, 0] : [0, 0, 0]);
        const relative = field.type === 'CP_RELATIVE_POSITION';
        return vecFrom([], (s, _i, out) => {
          out[0] = x;
          out[1] = y;
          out[2] = z;
          rotate(s.points, point + 3, out);
          if (relative) for (let k = 0; k < 3; k++) out[k] += s.points[point + k];
        });
      }
      case 'PARTICLE_VECTOR':
      case 'PARTICLE_INITIAL_VECTOR': {
        const at = AT[field.nVectorAttribute ?? 6];
        const initial = field.type === 'PARTICLE_INITIAL_VECTOR';
        return (s, i, out) => {
          const from = initial ? s.born : s.now;
          out[0] = i < 0 ? 0 : from[i + at] * sx;
          out[1] = i < 0 ? 0 : from[i + at + 1] * sy;
          out[2] = i < 0 ? 0 : from[i + at + 2] * sz;
        };
      }
      case 'PARTICLE_VELOCITY': return ({ now }, i, out) => {
        out[0] = i < 0 ? 0 : (now[i] - now[i + PREV]) / STEP * sx;
        out[1] = i < 0 ? 0 : (now[i + 1] - now[i + PREV + 1]) / STEP * sy;
        out[2] = i < 0 ? 0 : (now[i + 2] - now[i + PREV + 2]) / STEP * sz;
      };
    }
    this.unsupported.add('vector ' + field.type);
    return (_s, _i, out) => out.fill(0);
  }

  /** The control point an operator works around, or -1 for the world's own origin and axes. */
  point(input: Fields | undefined) {
    return input?.nType === 'PT_TYPE_INVALID' ? -1 : input?.nControlPoint ?? 0;
  }
}

/** The engine's three bias curves; their parameter runs from -1 to 1 and does nothing at 0. */
function shape(x: number, by: number, type?: string) {
  if (!by) return x;
  if (type === 'EXPONENTIAL') return x ** (by < 0 ? 20 - 19 * clamp(by + 1) : 1 - clamp(by));
  const b = clamp((by + 1) / 2);
  if (b === 0 || b === 1) return b;
  if (type === 'GAIN') return x < 0.5 ? bias(x * 2, b) / 2 : 1 - bias(2 - x * 2, b) / 2;
  return bias(x, b);
}

export function sampleGradient(stops: number[][], x: number, out: number[]) {
  let k = 0;
  while (k < stops.length && stops[k][0] < x) k++;
  const b = stops[Math.min(k, stops.length - 1)], a = stops[Math.max(0, k - 1)];
  if (!a) return out.fill(1);
  const t = b[0] > a[0] ? clamp((x - a[0]) / (b[0] - a[0])) : 0;
  for (let c = 0, n = out.length; c < n; c++) out[c] = a[c + 1] + (b[c + 1] - a[c + 1]) * t;
}

/** From a point's own axes, starting at `at`, to the world's. */
export function rotate(axes: ArrayLike<number>, at: number, v: number[]) {
  const x = v[0], y = v[1], z = v[2];
  v[0] = axes[at] * x + axes[at + 3] * y + axes[at + 6] * z;
  v[1] = axes[at + 1] * x + axes[at + 4] * y + axes[at + 7] * z;
  v[2] = axes[at + 2] * x + axes[at + 5] * y + axes[at + 8] * z;
}

function unrotate(axes: ArrayLike<number>, at: number, v: number[]) {
  const x = v[0], y = v[1], z = v[2];
  v[0] = axes[at] * x + axes[at + 1] * y + axes[at + 2] * z;
  v[1] = axes[at + 3] * x + axes[at + 4] * y + axes[at + 5] * z;
  v[2] = axes[at + 6] * x + axes[at + 7] * y + axes[at + 8] * z;
}

/** Math.hypot takes several times as long. */
export const size3 = (x: number, y: number, z: number) => Math.sqrt(x * x + y * y + z * z);

function normalize(v: number[]) {
  const length = size3(v[0], v[1], v[2]);
  if (length > 1e-6) {
    v[0] /= length;
    v[1] /= length;
    v[2] /= length;
  }
  return length;
}

/** Forward, left and up axes of the game's pitch, yaw and roll, in degrees. */
export function axesOf(pitch: number, yaw: number, roll: number, out: { [index: number]: number }, at = 0) {
  const sp = pitch ? Math.sin(pitch * RADIANS) : 0, cp = pitch ? Math.cos(pitch * RADIANS) : 1, sy = yaw ? Math.sin(yaw * RADIANS) : 0, cy = yaw ? Math.cos(yaw * RADIANS) : 1,
    sr = roll ? Math.sin(roll * RADIANS) : 0, cr = roll ? Math.cos(roll * RADIANS) : 1;
  out[at] = cp * cy;
  out[at + 1] = cp * sy;
  out[at + 2] = -sp;
  out[at + 3] = sr * sp * cy - cr * sy;
  out[at + 4] = sr * sp * sy + cr * cy;
  out[at + 5] = sr * cp;
  out[at + 6] = cr * sp * cy + sr * sy;
  out[at + 7] = cr * sp * sy - sr * cy;
  out[at + 8] = cr * cp;
}

/** Axes with the given forward, level where they can be. */
export function axesToward(x: number, y: number, z: number, out: { [index: number]: number }, at = 0) {
  const flat = Math.hypot(x, y);
  axesOf(Math.atan2(-z, flat) / RADIANS, flat > 1e-6 ? Math.atan2(y, x) / RADIANS : 0, 0, out, at);
}

function spinAbout(v: number[], axis: number[], angle: number) {
  const [x, y, z] = v, [ax, ay, az] = axis;
  const c = Math.cos(angle), s = Math.sin(angle), dot = (x * ax + y * ay + z * az) * (1 - c);
  v[0] = x * c + (ay * z - az * y) * s + ax * dot;
  v[1] = y * c + (az * x - ax * z) * s + ay * dot;
  v[2] = z * c + (ax * y - ay * x) * s + az * dot;
}

const a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0];

const METHODS = [undefined, 'SCALE_INITIAL_VALUE', 'ADD_TO_INITIAL_VALUE', 'SCALE_CURRENT_VALUE', 'ADD_TO_CURRENT_VALUE', 'RAMP_CURRENT_VALUE'];
const slotOf = (field: number) => AT[field] ?? AT[19];
const methodOf = (method: string | undefined) => Math.max(0, METHODS.indexOf(method));
const unitOf = (field: number, method: number) => ANGLES.has(field) && method !== 1 && method !== 3 ? RADIANS : 1;

/** A value set the way an operator's method says, from what the attribute began with and what it is now. */
function combined(method: number, value: number, initial: number, old: number, dt: number) {
  switch (method) {
    case 1: return value * initial;
    case 2: return value + initial;
    case 3: return value * old;
    case 4: return value + old;
    case 5: return old + value * dt;
  }
  return value;
}

/** Writes an attribute the way the operator's set method says. `base` holds the values that "initial" refers to. */
function writer(field: number, name: string | undefined) {
  const at = slotOf(field), method = methodOf(name), unit = unitOf(field, method);
  return (s: System, i: number, k: number, value: number, base: Float32Array, weight = 1) => {
    const j = i + at + k, old = s.now[j];
    s.now[j] = old + (combined(method, value * unit, base[j], old, s.dt) - old) * clamp(weight);
  };
}

function scalarExpression(name = 'ADD'): (x: number, y: number) => number {
  switch (name) {
    case 'ADD': return (x, y) => x + y;
    case 'SUBTRACT': return (x, y) => x - y;
    case 'MUL': return (x, y) => x * y;
    case 'DIVIDE': return (x, y) => y ? x / y : 0;
    case 'INPUT_1': return (x) => x;
    case 'MIN': return Math.min;
    case 'MAX': return Math.max;
    case 'MOD': return (x, y) => y ? x % y : 0;
    case 'EQUAL': return (x, y) => x === y ? 1 : 0;
    case 'GT': return (x, y) => x > y ? 1 : 0;
    case 'LT': return (x, y) => x < y ? 1 : 0;
  }
  return (x) => x;
}

function vectorExpression(name: string | undefined, x: number[], y: number[], t: number, out: number[]) {
  if (name === 'CROSS') {
    const [x0, x1, x2] = x, [y0, y1, y2] = y;
    out[0] = x1 * y2 - x2 * y1;
    out[1] = x2 * y0 - x0 * y2;
    out[2] = x0 * y1 - x1 * y0;
    return;
  }
  for (let k = 0; k < 3; k++) {
    out[k] = name === 'SUBTRACT' ? x[k] - y[k] : name === 'MUL' ? x[k] * y[k] : name === 'DIVIDE' ? (y[k] ? x[k] / y[k] : 0)
      : name === 'INPUT_1' ? x[k] : name === 'MIN' ? Math.min(x[k], y[k]) : name === 'MAX' ? Math.max(x[k], y[k])
        : name === 'LERP' ? x[k] + (y[k] - x[k]) * t : x[k] + y[k];
  }
}

/** A curve between two control points, bent through its middle. */
function path(o: Fields = {}) {
  const from = (o.nStartControlPointNumber ?? 0) * POINT_SIZE, to = (o.nEndControlPointNumber ?? 0) * POINT_SIZE;
  const { flMidPoint: middle = 0.5, flBulge: bulge = 0, nBulgeControl: control = 0,
    vStartPointOffset: start = [0, 0, 0], vMidPointOffset: mid = [0, 0, 0], vEndOffset: end = [0, 0, 0] } = o;
  return ({ points, seed }: System, t: number, out: number[]) => {
    const length = bulge && size3(points[to] - points[from], points[to + 1] - points[from + 1], points[to + 2] - points[from + 2]);
    const axes = (control === 2 ? to : from) + 3;
    for (let k = 0; k < 3; k++) {
      const p0 = points[from + k] + start[k], p2 = points[to + k] + end[k];
      const bend = !bulge ? 0 : control ? points[axes + k] * bulge * length : (random(seed, k, 77) * 2 - 1) * bulge * length;
      const p1 = p0 + (p2 - p0) * middle + mid[k] + bend;
      out[k] = (1 - t) * ((1 - t) * p0 + t * p1) + t * ((1 - t) * p1 + t * p2);
    }
  };
}

/** Where a control point was when particle `i` was born, partway through this step. */
function placeAt({ points, late, dt }: System, point: number, i: number, out: number[]) {
  const at = point * POINT_SIZE, back = dt > 0 ? late[i / ROW] / dt : 0;
  if (point < 0) out[0] = out[1] = out[2] = 0;
  else for (let k = 0; k < 3; k++) out[k] = points[at + k] + (points[at + 12 + k] - points[at + k]) * back;
}

function addVelocity({ now }: System, i: number, v: number[], scale = STEP) {
  for (let k = 0; k < 3; k++) now[i + PREV + k] -= v[k] * scale;
}

function setPosition({ now }: System, i: number, v: number[]) {
  for (let k = 0; k < 3; k++) now[i + POS + k] = now[i + PREV + k] = v[k];
}

/** A random spot in one of a body's hitboxes, kept as the place it has on that bone. */
function onBody(s: System, i: number, body: Body, salt: number, scale: number[], up: number[]) {
  const id = s.now[i + ID];
  const box = Math.min(body.hitboxes.length - 1, Math.floor(random(s.seed, id, salt) * body.hitboxes.length));
  const h = body.hitboxes[box];
  const t = random(s.seed, id, salt + 1);
  const z = random(s.seed, id, salt + 2) * 2 - 1, angle = random(s.seed, id, salt + 3) * Math.PI * 2, flat = Math.sqrt(1 - z * z);
  a[0] = flat * Math.cos(angle);
  a[1] = flat * Math.sin(angle);
  a[2] = z;
  const radius = h[6] * Math.cbrt(random(s.seed, id, salt + 4));
  for (let k = 0; k < 3; k++) {
    s.now[i + LOCAL + k] = h[6] ? h[k] + (h[k + 3] - h[k]) * t + a[k] * radius * scale[k]
      : (h[k] + h[k + 3]) / 2 + (h[k + 3] - h[k]) * (random(s.seed, id, salt + 5 + k) - 0.5) * scale[k];
  }
  s.now[i + HITBOX] = box;
  bodyPosition(s, i, body, b);
  if (up[0] || up[1] || up[2]) {
    // Leans toward one side of the hitbox, in the world's directions.
    const reach = h[6] || size3(h[3] - h[0], h[4] - h[1], h[5] - h[2]) / 2;
    const m = box * 12;
    for (let k = 0; k < 3; k++) {
      const centre = body.bones[m + 9 + k] + [0, 1, 2].reduce((sum, axis) => sum + body.bones[m + axis * 3 + k] * (h[axis] + h[axis + 3]) / 2, 0);
      b[k] += (centre + reach * up[k] - b[k]) * Math.min(1, Math.abs(up[k]));
    }
    toBody(s, i, body);
  }
  for (let k = 0; k < 3; k++) s.held[i / ROW * 3 + k] = b[k];
  return b;
}

function bodyPosition({ now }: System, i: number, body: Body, out: number[]) {
  const box = now[i + HITBOX], m = box * 12;
  body.pose?.(box);
  const { bones } = body;
  for (let k = 0; k < 3; k++) {
    out[k] = bones[m + k] * now[i + LOCAL] + bones[m + 3 + k] * now[i + LOCAL + 1] + bones[m + 6 + k] * now[i + LOCAL + 2] + bones[m + 9 + k];
  }
}

/** Remembers the place `b` as seen from the particle's bone. */
function toBody({ now }: System, i: number, { bones }: Body) {
  const m = now[i + HITBOX] * 12;
  for (let k = 0; k < 3; k++) c[k] = b[k] - bones[m + 9 + k];
  // Bones are zero while there is no model to take them from.
  for (let k = 0; k < 3; k++) {
    const size = bones[m + k * 3] ** 2 + bones[m + k * 3 + 1] ** 2 + bones[m + k * 3 + 2] ** 2;
    now[i + LOCAL + k] = (bones[m + k * 3] * c[0] + bones[m + k * 3 + 1] * c[1] + bones[m + k * 3 + 2] * c[2]) / (size || 1);
  }
}

const modelPoint = (o: Fields) => (o.modelInput?.nControlPoint ?? o.nControlPointNumber ?? 0) as number;

/** The set of numbers an operator remaps between, as inputs or plain numbers. */
function remap(z: Compiler, o: Fields, highest: number) {
  const low = z.num(o.flInputMin), high = z.num(o.flInputMax, highest), from = z.num(o.flOutputMin), to = z.num(o.flOutputMax, 1);
  return (s: System, i: number, x: number) => {
    const p = low(s, i), q = high(s, i), y = from(s, i);
    return y + (to(s, i) - y) * (q === p ? (x >= q ? 1 : 0) : clamp((x - p) / (q - p)));
  };
}

type Maker<T> = (o: Operator, z: Compiler) => T;

const initFloat: Maker<PerParticle> = (o, z) => {
  const value = z.num(o.InputValue), write = writer(o.nOutputField ?? 3, o.nSetMethod);
  return (s, i) => write(s, i, 0, value(s, i), s.now);
};

const path2: Maker<PerParticle> = (o, z) => {
  const count = z.num(o.flNumToAssign, 100), wander = z.num(o.fMaxDistance), along = path(o.PathParams), salt = z.salt += 3;
  return (s, i) => {
    const n = Math.max(2, Math.round(count(s, i)));
    const id = s.now[i + ID];
    const t = o.bLoop === false ? Math.min(1, id / (n - 1)) : (id % n) / (n - 1);
    s.now[i + PATH] = t;
    along(s, t, a);
    const reach = wander(s, i);
    if (reach) for (let k = 0; k < 3; k++) a[k] += (random(s.seed, id, salt + k) * 2 - 1) * reach;
    setPosition(s, i, a);
  };
};

export const INIT: Record<string, Maker<PerParticle>> = {
  InitFromCPSnapshot(o, z) {
    const field = o.nAttributeToWrite ?? 0;
    if (z.boltPoint === undefined || o.nControlPointNumber !== z.boltPoint || ![0, 3, 16, 18].includes(field)) {
      z.unsupported.add('InitFromCPSnapshot');
      return () => {};
    }
    return (s, i) => {
      const vertex = s.bolt?.nodes[s.now[i + ID]];
      if (!vertex) return;
      if (!field) setPosition(s, i, vertex);
      else s.now[i + AT[field]] = field === 3 ? vertex[3] : field === 18 ? vertex[4] : 1;
    };
  },
  /** What src/viewer/bodyStatus.ts lays over a body, in attributes that other operators fade. */
  StatusEffectCitadel(o) {
    const { flSFXColorWarpAmount: warp = 0, flSFXNormalAmount: bumps = 0, flSFXMetalnessAmount: metal = 0, flSFXRoughnessAmount: roughness = 0,
      flSFXSelfIllumAmount: glow = 0, flSFXSDetailAmount: detail = 0, flSFXSDetailScale: detailSize = 1, flSFXSScale: size = 1 } = o;
    const values = [[3, warp], [4, bumps * RADIANS], [5, metal * RADIANS], [7, roughness], [10, glow], [12, detail], [13, detailSize], [16, size]].map(([field, value]) => [AT[field], value]);
    return ({ now }, i) => {
      for (const [at, value] of values) now[i + at] = value;
    };
  },
  InitFloat: initFloat,
  InitVec(o, z) {
    const value = z.vec(o.InputValue), field = o.nOutputField ?? 6;
    const write = writer(field, o.InputValue?.type === 'RANDOM_UNIFORM_OFFSET' && !o.nSetMethod ? 'ADD_TO_CURRENT_VALUE' : o.nSetMethod);
    const both = field === 0 ? writer(2, o.nSetMethod) : undefined;
    return (s, i) => {
      value(s, i, a);
      if (o.bNormalizedOutput) normalize(a);
      for (let k = 0; k < 3; k++) {
        write(s, i, k, a[k], s.now);
        if (both && o.bWritePreviousPosition !== false) both(s, i, k, a[k], s.now);
      }
    };
  },
  CreateWithinSphereTransform(o, z) {
    const point = z.point(o.TransformInput), salt = z.salt += 12;
    const low = z.num(o.fRadiusMin), high = z.num(o.fRadiusMax), slow = z.num(o.fSpeedMin), fast = z.num(o.fSpeedMax);
    const squash = z.vec(o.vecDistanceBias, [1, 1, 1]), from = z.vec(o.LocalCoordinateSystemSpeedMin), to = z.vec(o.LocalCoordinateSystemSpeedMax);
    const [sideX, sideY, sideZ] = o.vecDistanceBiasAbs ?? [0, 0, 0];
    const power = o.fSpeedRandExp ?? 1;
    const spot = [0, 0, 0], away = [0, 0, 0];
    return (s, i) => {
      const id = s.now[i + ID];
      const up = random(s.seed, id, salt) * 2 - 1, angle = random(s.seed, id, salt + 1) * Math.PI * 2, flat = Math.sqrt(1 - up * up);
      squash(s, i, b);
      a[0] = (sideX ? Math.abs(flat * Math.cos(angle)) : flat * Math.cos(angle)) * b[0];
      a[1] = (sideY ? Math.abs(flat * Math.sin(angle)) : flat * Math.sin(angle)) * b[1];
      a[2] = (sideZ ? Math.abs(up) : up) * b[2];
      normalize(a);
      if (o.bLocalCoords && point >= 0) rotate(s.points, point * POINT_SIZE + 3, a);
      for (let k = 0; k < 3; k++) away[k] = a[k];
      const r = low(s, i) + (high(s, i) - low(s, i)) * Math.cbrt(random(s.seed, id, salt + 2));
      placeAt(s, point, i, spot);
      for (let k = 0; k < 3; k++) spot[k] += away[k] * r;
      setPosition(s, i, spot);
      const speed = slow(s, i) + (fast(s, i) - slow(s, i)) * random(s.seed, id, salt + 3) ** power;
      from(s, i, a);
      to(s, i, b);
      for (let k = 0; k < 3; k++) a[k] += (b[k] - a[k]) * random(s.seed, id, salt + 4 + k);
      if (point >= 0) rotate(s.points, point * POINT_SIZE + 3, a);
      for (let k = 0; k < 3; k++) a[k] += away[k] * speed;
      addVelocity(s, i, a);
    };
  },
  PositionOffset(o, z) {
    const point = z.point(o.TransformInput), salt = z.salt += 3, low = z.vec(o.OffsetMin), high = z.vec(o.OffsetMax);
    const turned = o.bLocalCoords && point >= 0 && o.TransformInput?.bUseOrientation !== false;
    return (s, i) => {
      low(s, i, a);
      high(s, i, b);
      const size = o.bProportional ? s.now[i + RADIUS] : 1;
      for (let k = 0; k < 3; k++) a[k] = (a[k] + (b[k] - a[k]) * random(s.seed, s.now[i + ID], salt + k)) * size;
      if (turned) rotate(s.points, point * POINT_SIZE + 3, a);
      for (let k = 0; k < 3; k++) {
        s.now[i + k] += a[k];
        s.now[i + PREV + k] += a[k];
      }
    };
  },
  RandomColor(o, z) {
    const at = AT[o.nFieldOutput ?? 6];
    const salt = z.salt++, { ColorMin: low = [1, 1, 1], ColorMax: high = [1, 1, 1] } = o;
    return (s, i) => {
      const t = random(s.seed, s.now[i + ID], salt);
      for (let k = 0; k < 3; k++) s.now[i + at + k] = low[k] + (high[k] - low[k]) * t;
    };
  },
  SequenceLifeTime({ flFramerate = 30 }, { sheet }) {
    return (s, i) => {
      const frames = sheet && sequenceAt(sheet, s.now[i + SEQUENCE])?.[1];
      if (frames && flFramerate > 0) s.now[i + LIFE] = frames / flFramerate;
    };
  },
  RandomSequence: (o, z) => randomSequence(o, z, SEQUENCE),
  RandomNamedModelSequence: (o, z) => randomSequence({ bShuffle: o.bShuffle, nSequenceMax: o.names.length - 1 }, z, AT[o.nFieldOutput ?? 9]),
  RandomSecondSequence: (o, z) => randomSequence(o, z, AT[13]),
  RingWave(o, z) {
    const point = z.point(o.TransformInput), salt = z.salt += 4;
    const perOrbit = z.num(o.flParticlesPerOrbit, -1), radius = z.num(o.flInitialRadius), thick = z.num(o.flThickness);
    const slow = z.num(o.flInitialSpeedMin), fast = z.num(o.flInitialSpeedMax);
    const roll = z.num(o.flRoll), pitch = z.num(o.flPitch), yaw = z.num(o.flYaw);
    const axes: number[] = [];
    return (s, i) => {
      const id = s.now[i + ID];
      const n = perOrbit(s, i);
      const angle = o.bEvenDistribution ? id / (n > 0 ? n : Math.max(1, s.batch)) * Math.PI * 2 : random(s.seed, id, salt) * Math.PI * 2;
      axesOf(pitch(s, i), yaw(s, i), roll(s, i), axes);
      const r = radius(s, i) + (random(s.seed, id, salt + 1) * 2 - 1) * thick(s, i);
      a[0] = Math.cos(angle);
      a[1] = Math.sin(angle);
      a[2] = 0;
      rotate(axes, 0, a);
      const turned = point >= 0 && o.TransformInput?.bUseOrientation !== false;
      if (turned) rotate(s.points, point * POINT_SIZE + 3, a);
      placeAt(s, point, i, b);
      for (let k = 0; k < 3; k++) b[k] += a[k] * r;
      setPosition(s, i, b);
      if (o.bXYVelocityOnly !== false && !turned) a[2] = 0;
      const low = slow(s, i);
      addVelocity(s, i, a, STEP * (low + (fast(s, i) - low) * random(s.seed, id, salt + 2)));
    };
  },
  CreateInEpitrochoid(o, z) {
    const point = z.point(o.TransformInput), { nComponent1: along = 0, nComponent2: across = 1 } = o;
    const density = z.num(o.flParticleDensity, 1), offset = z.num(o.flOffset, 4), big = z.num(o.flRadius1, 40), small = z.num(o.flRadius2, 24);
    return (s, i) => {
      const angle = (o.bUseCount ? s.now[i + ID] : s.now[i + BIRTH]) * density(s, i), r = small(s, i), reach = big(s, i) + r;
      const far = r ? offset(s, i) : 0, turn = r ? reach / r * angle : 0;
      a[0] = a[1] = a[2] = 0;
      if (along >= 0) a[along] += reach * Math.cos(angle) - far * Math.cos(turn);
      if (across >= 0) a[across] += reach * Math.sin(angle) - far * Math.sin(turn);
      if (o.bUseLocalCoords && point >= 0) rotate(s.points, point * POINT_SIZE + 3, a);
      if (!o.bOffsetExistingPos) {
        placeAt(s, point, i, b);
        setPosition(s, i, b);
      }
      for (let k = 0; k < 3; k++) {
        s.now[i + k] += a[k];
        s.now[i + PREV + k] += a[k];
      }
    };
  },
  RandomYawFlip(o, z) {
    const salt = z.salt++, chance = o.flPercent ?? 0.5;
    return (s, i) => {
      if (random(s.seed, s.now[i + ID], salt) < chance) s.now[i + YAW] += Math.PI;
    };
  },
  InitialVelocityNoise(o, z) {
    const point = z.point(o.TransformInput), low = z.vec(o.vecOutputMin), high = z.vec(o.vecOutputMax, [1, 1, 1]);
    const place = z.num(o.flNoiseScaleLoc, 0.01), pace = z.num(o.flNoiseScale, 1), offset = z.num(o.flOffset);
    const salt = z.salt++;
    return (s, i) => {
      const { now } = s;
      const by = place(s, i), t = (now[i + BIRTH] + offset(s, i)) * pace(s, i) + random(s.seed, -1, salt) * 1000;
      low(s, i, a);
      high(s, i, b);
      for (let k = 0; k < 3; k++) {
        const n = noise(now[i] * by + t + k * 1000.5, now[i + 1] * by + t + k * 310.7, now[i + 2] * by + t + k * 91.3);
        a[k] = (a[k] + b[k]) / 2 + (b[k] - a[k]) / 2 * Math.max(-1, Math.min(1, n * 1.4));
      }
      if (point >= 0) rotate(s.points, point * POINT_SIZE + 3, a);
      addVelocity(s, i, a);
    };
  },
  NormalAlignToCP(o, z) {
    const point = z.point(o.transformInput) * POINT_SIZE + 3;
    const axis = String(o.nControlPointAxis ?? 'X');
    const at = axis.endsWith('Z') ? 6 : axis.endsWith('Y') ? 3 : 0, sign = axis.startsWith('NEGATIVE') ? -1 : 1;
    return ({ now, points }, i) => {
      for (let k = 0; k < 3; k++) now[i + NORMAL + k] = points[point + at + k] * sign;
    };
  },
  VelocityRandom(o, z) {
    const point = (o.nControlPointNumber ?? 0) * POINT_SIZE + 3, salt = z.salt += 6;
    const slow = z.num(o.fSpeedMin), fast = z.num(o.fSpeedMax), from = z.vec(o.LocalCoordinateSystemSpeedMin), to = z.vec(o.LocalCoordinateSystemSpeedMax);
    return (s, i) => {
      const id = s.now[i + ID];
      from(s, i, a);
      to(s, i, b);
      for (let k = 0; k < 3; k++) a[k] += (b[k] - a[k]) * random(s.seed, id, salt + k);
      rotate(s.points, point, a);
      const up = random(s.seed, id, salt + 3) * 2 - 1, angle = random(s.seed, id, salt + 4) * Math.PI * 2, flat = Math.sqrt(1 - up * up);
      const speed = slow(s, i) + (fast(s, i) - slow(s, i)) * random(s.seed, id, salt + 5);
      a[0] += flat * Math.cos(angle) * speed;
      a[1] += flat * Math.sin(angle) * speed;
      a[2] += up * speed;
      addVelocity(s, i, a, o.bIgnoreDT ? 1 : STEP);
    };
  },
  VelocityRadialRandom(o, z) {
    const point = (o.nControlPointNumber ?? 0) * POINT_SIZE, salt = z.salt++, slow = z.num(o.fSpeedMin), fast = z.num(o.fSpeedMax);
    const scale = o.vecLocalCoordinateSystemSpeedScale ?? [1, 1, 1];
    return (s, i) => {
      for (let k = 0; k < 3; k++) a[k] = s.now[i + k] - s.points[point + k];
      normalize(a);
      const speed = slow(s, i) + (fast(s, i) - slow(s, i)) * random(s.seed, s.now[i + ID], salt);
      for (let k = 0; k < 3; k++) a[k] *= scale[k] * speed;
      addVelocity(s, i, a, o.bIgnoreDelta ? 1 : STEP);
    };
  },
  VelocityFromNormal(o, z) {
    const salt = z.salt++, { fSpeedMin: slow = 0, fSpeedMax: fast = 0 } = o;
    return (s, i) => {
      for (let k = 0; k < 3; k++) a[k] = s.now[i + NORMAL + k];
      addVelocity(s, i, a, STEP * (slow + (fast - slow) * random(s.seed, s.now[i + ID], salt)));
    };
  },
  InheritVelocity(o) {
    const at = (o.nControlPointNumber ?? 0) * POINT_SIZE, scale = o.flVelocityScale ?? 1;
    return (s, i) => {
      if (s.dt <= 0) return;
      for (let k = 0; k < 3; k++) s.now[i + PREV + k] -= (s.points[at + k] - s.points[at + 12 + k]) * STEP / s.dt * scale;
    };
  },
  RemapInitialDirectionToTransformToVector: (o, z) => directionFrom(o, z.point(o.TransformInput)),
  RemapTransformOrientationToRotations: (o, z) => orientation(o, z.point(o.TransformInput)),
  RemapInitialTransformDirectionToRotation(o, z) {
    const at = z.point(o.TransformInput) * POINT_SIZE + 3 + (o.nComponent ?? 0) * 3, field = AT[o.nFieldOutput ?? 12], turn = (o.flOffsetRot ?? 0) * RADIANS;
    return ({ now, points }, i) => {
      now[i + field] = Math.atan2(points[at + 1], points[at]) + turn;
    };
  },
  Orient2DRelToCP: (o) => orient2D(o, (o.nCP ?? 0) as number),
  PositionWarpScalar(o, z) {
    const at = (o.nControlPointNumber ?? 0) * POINT_SIZE, input = z.num(o.InputValue), { vecWarpMin: low = [1, 1, 1], vecWarpMax: high = [1, 1, 1] } = o;
    return (s, i) => {
      const t = input(s, i);
      warp(s, i, at, (k) => low[k] + (high[k] - low[k]) * t);
    };
  },
  PositionWarp(o, z) {
    const at = (o.nControlPointNumber ?? 0) * POINT_SIZE, low = z.vec(o.vecWarpMin, [1, 1, 1]), high = z.vec(o.vecWarpMax, [1, 1, 1]);
    const { flWarpTime: time = 0, flWarpStartTime: start = 0 } = o;
    return (s, i) => {
      const t = o.bUseCount ? (s.count > 1 ? i / ROW / (s.count - 1) : 0) : time ? clamp((s.now[i + BIRTH] - start) / time) : 1;
      low(s, i, a);
      high(s, i, b);
      warp(s, i, at, (k) => a[k] + (b[k] - a[k]) * t);
    };
  },
  InitFromParentKilled(o, z) {
    const copy = INIT.InheritFromParentParticles({ ...o, nFieldOutput: o.nAttributeToCopy ?? 0 }, z);
    return (s, i) => {
      if (s.killedRow !== undefined) copy(s, i);
    };
  },
  InheritFromParentParticles(o, z) {
    const at = AT[o.nFieldOutput ?? 3], size = VECTORS.has(o.nFieldOutput ?? 3) ? 3 : 1, scale = o.flScale ?? 1, salt = z.salt++;
    return (s, i) => {
      const from = parentRow(s, i, o.bRandomDistribution ? salt : -1);
      if (from >= 0) for (let k = 0; k < size; k++) s.now[i + at + k] = s.parent!.now[from + at + k] * scale;
    };
  },
  CreateFromParentParticles(o, z) {
    const scale = z.num(o.flVelocityScale), salt = z.salt++, increment = z.num(o.flIncrement, 1);
    return (s, i) => {
      const parent = s.parent;
      if (!parent?.count) return s.kill(i);
      const id = s.now[i + ID];
      const step = Math.max(0.0001, increment(s, i));
      const row = s.killedRow ?? (o.bRandomDistribution ? Math.floor(random(s.seed, id, salt) * parent.count) : Math.floor(id * step) % parent.count) * ROW;
      const back = o.bSubFrame === false || !s.dt ? 0 : clamp(s.late[i / ROW] / STEP);
      for (let k = 0; k < 3; k++) {
        a[k] = parent.now[row + k] + (parent.now[row + PREV + k] - parent.now[row + k]) * back;
        b[k] = (parent.now[row + k] - parent.now[row + PREV + k]) / STEP;
      }
      setPosition(s, i, a);
      addVelocity(s, i, b, STEP * scale(s, i));
      s.now[i + PARENT] = row / ROW;
      s.now[i + AT[46]] = parent.now[row + ID];
    };
  },
  CreateWithinBox(o, z) {
    const point = (o.nControlPointNumber ?? 0) as number, salt = z.salt += 3, low = z.vec(o.vecMin), high = z.vec(o.vecMax);
    return (s, i) => {
      low(s, i, a);
      high(s, i, b);
      for (let k = 0; k < 3; k++) a[k] += (b[k] - a[k]) * random(s.seed, s.now[i + ID], salt + k);
      if (o.bLocalSpace) rotate(s.points, point * POINT_SIZE + 3, a);
      placeAt(s, point, i, b);
      for (let k = 0; k < 3; k++) a[k] += b[k];
      setPosition(s, i, a);
    };
  },
  CreatePhyllotaxis(o) {
    const point = o.nControlPointNumber ?? 0, step = (o.fpointAngle ?? 137.508) * RADIANS;
    const scale = o.nScaleCP >= 0 ? o.nScaleCP * POINT_SIZE + (o.nComponent ?? 0) : -1;
    const size = o.fsizeOverall ?? 60;
    return (s, i) => {
      const id = s.now[i + ID], angle = id * step;
      // Equal areas between successive radii keep the center from piling up.
      const radius = size * (scale < 0 ? 1 : s.points[scale]) * Math.sqrt(id / Math.max(1, s.batch - 1));
      placeAt(s, point, i, a);
      a[0] += radius * Math.cos(angle);
      a[1] += radius * Math.sin(angle);
      setPosition(s, i, a);
    };
  },
  CreateOnGrid(o, z) {
    const point = (o.nControlPointNumber ?? 0) as number;
    const count = [z.num(o.nXCount), z.num(o.nYCount), z.num(o.nZCount)], gap = [z.num(o.nXSpacing), z.num(o.nYSpacing), z.num(o.nZSpacing)];
    return (s, i) => {
      let id = s.now[i + ID];
      for (let k = 0; k < 3; k++) {
        const n = Math.max(1, Math.round(count[k](s, i)));
        a[k] = ((id % n) - (o.bCenter === false ? 0 : (n - 1) / 2)) * gap[k](s, i);
        id = Math.floor(id / n);
      }
      if (o.bLocalSpace !== false) rotate(s.points, point * POINT_SIZE + 3, a);
      placeAt(s, point, i, b);
      for (let k = 0; k < 3; k++) a[k] += b[k];
      setPosition(s, i, a);
    };
  },
  CreateWithinCone(o, z) {
    const point = z.point(o.TransformInput), salt = z.salt += 2;
    const inner = z.num(o.flInnerAngle), outer = z.num(o.flOuterAngle, 30), speed = z.num(o.flSpeed), offset = z.num(o.flOffset);
    return (s, i) => {
      const id = s.now[i + ID];
      const tilt = (inner(s, i) + (outer(s, i) - inner(s, i)) * Math.sqrt(random(s.seed, id, salt))) * RADIANS, angle = random(s.seed, id, salt + 1) * Math.PI * 2;
      a[0] = Math.cos(tilt);
      a[1] = Math.sin(tilt) * Math.cos(angle);
      a[2] = Math.sin(tilt) * Math.sin(angle);
      if (point >= 0) rotate(s.points, point * POINT_SIZE + 3, a);
      placeAt(s, point, i, b);
      const reach = offset(s, i);
      for (let k = 0; k < 3; k++) b[k] += a[k] * reach;
      setPosition(s, i, b);
      addVelocity(s, i, a, STEP * speed(s, i));
    };
  },
  CreateSpiralSphere(o, z) {
    const point = (o.nControlPointNumber ?? 0) as number, salt = z.salt++, radius = z.num(o.flInitialRadius), slow = z.num(o.flInitialSpeedMin), fast = z.num(o.flInitialSpeedMax);
    return (s, i) => {
      const id = s.now[i + ID];
      const n = Math.max(2, o.bUseParticleCount ? s.batch : o.nDensity ?? 128);
      const up = 1 - 2 * (id % n) / (n - 1), flat = Math.sqrt(Math.max(0, 1 - up * up)), angle = Math.sqrt(n * Math.PI) * Math.acos(up);
      a[0] = flat * Math.cos(angle);
      a[1] = flat * Math.sin(angle);
      a[2] = up;
      placeAt(s, point, i, b);
      const r = radius(s, i);
      for (let k = 0; k < 3; k++) b[k] += a[k] * r;
      setPosition(s, i, b);
      addVelocity(s, i, a, STEP * (slow(s, i) + (fast(s, i) - slow(s, i)) * random(s.seed, id, salt)));
    };
  },
  CreateSequentialPathV2: path2,
  CreateAlongPath(o, z) {
    const wander = z.num(o.fMaxDistance), along = path(o.PathParams), salt = z.salt += 4;
    return (s, i) => {
      const id = s.now[i + ID], t = random(s.seed, id, salt), reach = wander(s, i);
      s.now[i + PATH] = t;
      along(s, t, a);
      if (reach) for (let k = 0; k < 3; k++) a[k] += (random(s.seed, id, salt + 1 + k) * 2 - 1) * reach;
      setPosition(s, i, a);
    };
  },
  CreateOnModel(o, z) {
    const place = o.class === 'CreateOnModel';
    const point = modelPoint(o), salt = z.salt += 8, scale = z.vec(o.vecHitBoxScale, [1, 1, 1]), up = z.vec(o.vecDirectionBias);
    return (s, i) => {
      const body = s.root.bodies[point];
      if (!body?.hitboxes.length) {
        s.now[i + HITBOX] = -1;
        if (!place) return;
        placeAt(s, point, i, a);
        return setPosition(s, i, a);
      }
      scale(s, i, c);
      up(s, i, d);
      const target = onBody(s, i, body, salt, c, d);
      if (place) setPosition(s, i, target);
    };
  },
  SetHitboxToModel: (o, z) => INIT.CreateOnModel(o, z),
  PositionPlaceOnGround(o, z) {
    const offset = z.num(o.flOffset), reach = z.num(o.flMaxTraceLength, 128);
    return (s, i) => {
      const { now } = s;
      const at = s.root.world.ground(now[i], now[i + 1], now[i + 2] + 2, reach(s, i) + 2);
      if (at === undefined) {
        if (String(o.nTraceMissBehavior).endsWith('KILL')) s.kill(i);
        return;
      }
      const drop = at + offset(s, i) - now[i + 2];
      now[i + 2] += drop;
      now[i + PREV + 2] += drop;
      if (o.bSetNormal) now.set([0, 0, 1], i + NORMAL);
    };
  },
  NormalOffset(o, z) {
    const salt = z.salt += 3, { OffsetMin: low = [0, 0, 0], OffsetMax: high = [0, 0, 0] } = o;
    return (s, i) => {
      for (let k = 0; k < 3; k++) a[k] = low[k] + (high[k] - low[k]) * random(s.seed, s.now[i + ID], salt + k);
      if (o.bLocalCoords) rotate(s.points, (o.nControlPointNumber ?? 0) * POINT_SIZE + 3, a);
      for (let k = 0; k < 3; k++) a[k] += s.now[i + NORMAL + k];
      if (o.bNormalize) normalize(a);
      for (let k = 0; k < 3; k++) s.now[i + NORMAL + k] = a[k];
    };
  },
  RemapParticleCountToScalar(o) {
    const { nInputMin: low = 0, nInputMax: high = 10, flOutputMin: from = 0, flOutputMax: to = 1 } = o;
    const write = writer(o.nFieldOutput ?? 3, o.nSetMethod);
    return (s, i) => {
      const id = o.bInvert ? s.batch - 1 - s.now[i + ID] : s.now[i + ID];
      if (o.bActiveRange && (id < low || id > high)) return;
      write(s, i, 0, from + (to - from) * (high === low ? 1 : clamp((id - low) / (high - low))), s.now);
    };
  },
  DistanceToCPInit(o, z) {
    const at = (o.nStartCP ?? 0) * POINT_SIZE, by = remap(z, o, 128), write = writer(o.nFieldOutput ?? 3, o.nSetMethod);
    return (s, i) => write(s, i, 0, by(s, i, distance(s, i, at)), s.now);
  },
  SetAttributeToScalarExpression: (o, z) => {
    const run = scalarAttribute(o, z);
    return (s, i) => run(s, i, s.now);
  },
  SetVectorAttributeToVectorExpression: (o, z) => {
    const run = vectorAttribute(o, z);
    return (s, i) => run(s, i, s.now);
  },
  CreationNoise(o) {
    const { flOutputMin: low = 0, flOutputMax: high = 1, flNoiseScaleLoc: place = 0.001, flNoiseScale: pace = 0.1, flOffset: offset = 0 } = o;
    const write = writer(o.nFieldOutput ?? 3, o.nSetMethod);
    return (s, i) => {
      const t = (s.now[i + BIRTH] + offset) * pace + s.seed % 997;
      const n = noise(s.now[i] * place + t, s.now[i + 1] * place + t, s.now[i + 2] * place + t);
      write(s, i, 0, low + (high - low) * clamp(n * 0.5 + 0.5), s.now);
    };
  },
  AgeNoise(o) {
    const { flAgeMin: low = 0, flAgeMax: high = 1, flNoiseScale: pace = 1, flNoiseScaleLoc: place = 1, flOffset: offset = 0 } = o;
    return (s, i) => {
      const t = (s.now[i + BIRTH] + offset) * pace + s.now[i + ID] * 0.37 + s.seed % 997;
      s.now[i + BIRTH] -= low + (high - low) * clamp(noise(s.now[i] * place + t, s.now[i + 1] * place, s.now[i + 2] * place) * 0.5 + 0.5);
    };
  },
};

const d = [0, 0, 0];

function randomSequence(o: Fields, z: Compiler, at: number): PerParticle {
  const { nSequenceMin: low = 0, nSequenceMax: high = 0 } = o, salt = z.salt++, n = Math.abs(high - low) + 1;
  return (s, i) => {
    const id = s.now[i + ID];
    // A shuffle deals every sequence once before any comes back.
    const pick = o.bLinear ? id % n : o.bShuffle ? (Math.floor(random(s.seed, Math.floor(id / n), salt) * n) + id) % n : Math.floor(random(s.seed, id, salt) * n);
    s.now[i + at] = Math.min(low, high) + pick;
  };
}

function directionFrom(o: Fields, point: number): PerParticle {
  const { flOffsetRot: turn = 0, vecOffsetAxis: about = [0, 0, 0], flScale: scale = 1 } = o, at = AT[o.nFieldOutput ?? 0];
  const axis = [...about];
  normalize(axis);
  return ({ now, points }, i) => {
    for (let k = 0; k < 3; k++) a[k] = now[i + k] - (point < 0 ? 0 : points[point * POINT_SIZE + k]);
    if (turn) spinAbout(a, axis, turn * RADIANS);
    if (o.bNormalize) normalize(a);
    for (let k = 0; k < 3; k++) now[i + at + k] = a[k] * scale;
  };
}

function orientation(o: Fields, point: number): PerParticle {
  const [pitch, yaw, roll] = o.vecRotation ?? [0, 0, 0], turn: number[] = [], axes: number[] = [];
  axesOf(pitch, yaw, roll, turn);
  return ({ now, points }, i) => {
    const at = point * POINT_SIZE + 3;
    for (let axis = 0; axis < 3; axis++) {
      for (let k = 0; k < 3; k++) a[k] = turn[axis * 3 + k];
      if (point >= 0) rotate(points, at, a);
      for (let k = 0; k < 3; k++) axes[axis * 3 + k] = a[k];
    }
    if (o.bWriteNormal) {
      for (let k = 0; k < 3; k++) now[i + NORMAL + k] = axes[k];
      return;
    }
    now[i + AT[20]] = Math.atan2(-axes[2], Math.hypot(axes[0], axes[1]));
    now[i + YAW] = Math.atan2(axes[1], axes[0]);
    now[i + ROLL] = Math.atan2(axes[5], axes[8]);
  };
}

function orient2D(o: Fields, point: number): PerParticle {
  const at = AT[o.nFieldOutput ?? 4], turn = (o.flRotOffset ?? 0) * RADIANS;
  return ({ now, points }, i) => {
    now[i + at] = Math.atan2(now[i + 1] - points[point * POINT_SIZE + 1], now[i] - points[point * POINT_SIZE]) + turn;
  };
}

function warp({ now, points }: System, i: number, at: number, scale: (k: number) => number) {
  for (let k = 0; k < 3; k++) b[k] = scale(k);
  for (let row = POS; row <= PREV; row += PREV) {
    for (let k = 0; k < 3; k++) c[k] = now[i + row + k] - points[at + k];
    unrotate(points, at + 3, c);
    for (let k = 0; k < 3; k++) c[k] *= b[k];
    rotate(points, at + 3, c);
    for (let k = 0; k < 3; k++) now[i + row + k] = points[at + k] + c[k];
  }
}

function parentRow(s: System, i: number, salt = -1) {
  if (s.killedRow !== undefined) return s.killedRow;
  const parent = s.parent;
  if (!parent?.count) return -1;
  const id = s.now[i + ID];
  const row = salt >= 0 ? Math.floor(random(s.seed, id, salt) * parent.count) : s.now[i + PARENT] >= 0 ? s.now[i + PARENT] : id;
  return row % parent.count * ROW;
}

const distance = ({ now, points }: System, i: number, at: number) =>
  size3(now[i] - points[at], now[i + 1] - points[at + 1], now[i + 2] - points[at + 2]);

function scalarAttribute(o: Fields, z: Compiler) {
  const x = z.num(o.flInput1), y = z.num(o.flInput2), combine = scalarExpression(o.nExpression);
  const map = typeof o.flOutputRemap === 'object' && o.flOutputRemap.curve ? o.flOutputRemap : undefined;
  if (map) z.unsupported.add('expression remap');
  const write = writer(o.nOutputField ?? 3, o.nSetMethod);
  return (s: System, i: number, base: Float32Array, weight = 1) => write(s, i, 0, combine(x(s, i), y(s, i)), base, weight);
}

function vectorAttribute(o: Fields, z: Compiler) {
  const x = z.vec(o.vInput1), y = z.vec(o.vInput2), lerp = z.num(o.flLerp);
  const field = o.nOutputField ?? 21, write = writer(field, o.nSetMethod), both = field === 0 ? writer(2, o.nSetMethod) : undefined;
  const p = [0, 0, 0], q = [0, 0, 0];
  return (s: System, i: number, base: Float32Array, weight = 1) => {
    x(s, i, p);
    y(s, i, q);
    vectorExpression(o.nExpression, p, q, lerp(s, i), a);
    if (o.bNormalizedOutput) normalize(a);
    for (let k = 0; k < 3; k++) {
      write(s, i, k, a[k], base, weight);
      both?.(s, i, k, a[k], base, weight);
    }
  };
}

/** Wraps work done to one particle into a step over all of them. */
const each = (run: PerParticle): PerStep => (s) => {
  for (let i = 0, end = s.count * ROW; i < end; i += ROW) run(s, i);
};

const age = (s: System, i: number) => s.time - s.now[i + BIRTH];
const lived = (s: System, i: number) => (s.time - s.now[i + BIRTH]) / Math.max(1e-6, s.now[i + LIFE]);

/** Sets an attribute of every particle. An input that is the same for all of them is worked out once. */
const setFloat = (together: boolean): Maker<PerStep> => (o, z) => {
  const value = z.num(o.InputValue), lerp = z.num(o.Lerp, 1), field = o.nOutputField ?? 3;
  const at = slotOf(field), method = methodOf(o.nSetMethod), unit = unitOf(field, method);
  const oneValue = together || value.shared, oneLerp = together || lerp.shared;
  return (s) => {
    const { now, born, weight, dt } = s;
    let x = oneValue ? value(s, -1) * unit : 0, t = oneLerp ? clamp(lerp(s, -1) * weight) : 0;
    for (let i = 0, j = at, end = s.count * ROW; i < end; i += ROW, j += ROW) {
      if (!oneValue) x = value(s, i) * unit;
      if (!oneLerp) t = clamp(lerp(s, i) * weight);
      const old = now[j];
      now[j] = old + (combined(method, x, born[j], old, dt) - old) * t;
    }
  };
};

/** Moves a value steadily during part of a particle's life. */
function ramp(o: Fields, z: Compiler, shapeOf: (t: number) => number = () => 1): PerStep {
  const at = AT[o.nField ?? 3], unit = ANGLES.has(o.nField ?? 3) ? RADIANS : 1, salt = z.salt += 3;
  const low = o.Rate ?? o.RateMin ?? 0, high = o.Rate ?? o.RateMax ?? 0;
  const from = o.flStartTime ?? o.flStartTime_min ?? 0, to = o.flEndTime ?? o.flEndTime_min ?? 1;
  return each((s, i) => {
    const t = o.bProportionalOp === false ? age(s, i) : lived(s, i);
    if (t < from || t >= to) return;
    s.now[i + at] += (low + (high - low) * random(s.seed, s.now[i + ID], salt)) * unit * s.dt * s.weight * shapeOf(clamp((t - from) / (to - from)));
  });
}

function fadeAndKill(o: Operator) {
  const { flStartAlpha: first = 1, flEndAlpha: last = 0, flStartFadeInTime: in0 = 0, flEndFadeInTime: in1 = 0.5, flStartFadeOutTime: out0 = 0.5, flEndFadeOutTime: out1 = 1 } = o;
  return each((s, i) => {
    const t = lived(s, i);
    if (t >= out1) return s.kill(i);
    const level = t < in1 ? first + (1 - first) * ease(clamp((t - in0) / Math.max(1e-6, in1 - in0)))
      : t < out0 ? 1 : 1 + (last - 1) * ease(clamp((t - out0) / Math.max(1e-6, out1 - out0)));
    s.now[i + ALPHA] = s.born[i + ALPHA] * level;
  });
}

const spin = (at: number): Maker<PerStep> => (o) => {
  const { nSpinRateDegrees: rate = 0, nSpinRateMinDegrees: least = 0, fSpinRateStopTime: stop = 0 } = o;
  return each((s, i) => {
    if (stop && lived(s, i) > stop) return;
    const slowed = stop ? least + (rate - least) * (1 - clamp(lived(s, i) / stop)) : rate;
    s.now[i + at] += slowed * RADIANS * s.dt * s.weight * (s.now[i + ID] % 2 ? -1 : 1);
  });
};

export const OP: Record<string, Maker<PerStep>> = {
  SetFloat: setFloat(false),
  SetFloatCollection: setFloat(true),
  SetVec(o, z) {
    const value = z.vec(o.InputValue), lerp = z.num(o.Lerp, 1), field = o.nOutputField ?? 6;
    const at = slotOf(field), method = methodOf(o.nSetMethod), unit = unitOf(field, method);
    return (s) => {
      const { now, born, weight, dt } = s;
      let t = lerp.shared ? clamp(lerp(s, -1) * weight) : 0;
      for (let i = 0, end = s.count * ROW; i < end; i += ROW) {
        if (!i || !value.shared) {
          value(s, i, a);
          if (o.bNormalizedOutput) normalize(a);
        }
        if (!lerp.shared) t = clamp(lerp(s, i) * weight);
        for (let k = 0, j = i + at; k < 3; k++, j++) {
          const old = now[j];
          now[j] = old + (combined(method, a[k] * unit, born[j], old, dt) - old) * t;
        }
      }
    };
  },
  Decay: () => (s) => {
    const { now, time } = s;
    for (let i = 0, end = s.count * ROW; i < end; i += ROW) if (time - now[i + BIRTH] >= now[i + LIFE]) s.kill(i);
  },
  EndCapTimedDecay(o, z) {
    const after = z.num(o.flDecayTime);
    return (s) => {
      if (s.ended >= 0 && s.time - s.ended >= after(s, -1)) for (let i = 0; i < s.count * ROW; i += ROW) s.kill(i);
    };
  },
  EndCapDecay: () => each((s, i) => {
    if (s.ended >= 0 && age(s, i) >= s.now[i + LIFE]) s.kill(i);
  }),
  AlphaDecay: (o) => each((s, i) => {
    if (s.now[i + ALPHA] <= (o.flMinAlpha ?? 0)) s.kill(i);
  }),
  RadiusDecay: (o) => each((s, i) => {
    if (s.now[i + RADIUS] <= (o.flMinRadius ?? 1)) s.kill(i);
  }),
  BasicMovement(o, z) {
    const gravity = z.vec(o.Gravity), drag = z.num(o.fDrag);
    return (s) => {
      const { now, force, dt, late, system, first } = s;
      const end = s.count * ROW;
      if (system.force.length) force.fill(0, 0, s.count * 3);
      for (const { run, weigh } of system.force) {
        s.weight = weigh ? weigh(s) : 1;
        if (s.weight) run(s, dt);
      }
      let kept = -1, keep = 0;
      for (let i = 0, j = 0, n = 0; i < end; i += ROW, j += 3, n++) {
        if (first) for (let k = 0; k < 3; k++) now[i + PREV + k] = now[i + k] + (now[i + PREV + k] - now[i + k]) / FIRST;
        const h = late[n] < 0 ? dt : late[n];
        if (h <= 0) continue;
        const back = h / STEP;
        if (h !== kept || !drag.shared) {
          kept = h;
          keep = Math.max(0, 1 - Math.max(0, drag(s, i))) ** (30 * h) * back;
        }
        if (!i || !gravity.shared) gravity(s, i, a);
        const x = now[i], y = now[i + 1], z = now[i + 2];
        const mx = (x - now[i + 3]) * keep + (a[0] + force[j]) * h * h, my = (y - now[i + 4]) * keep + (a[1] + force[j + 1]) * h * h, mz = (z - now[i + 5]) * keep + (a[2] + force[j + 2]) * h * h;
        now[i] = x + mx;
        now[i + 1] = y + my;
        now[i + 2] = z + mz;
        now[i + 3] = now[i] - mx / back;
        now[i + 4] = now[i + 1] - my / back;
        now[i + 5] = now[i + 2] - mz / back;
      }
      for (const { run, weigh } of system.constrain) {
        s.weight = weigh ? weigh(s) : 1;
        if (s.weight) run(s, dt);
      }
    };
  },
  PositionLock(o, z) {
    const point = z.point(o.TransformInput) * POINT_SIZE, salt = z.salt += 2, jump = o.flJumpThreshold ?? 512;
    const { flStartTime_min: s0 = 1, flStartTime_max: s1 = 1, flStartTime_exp: se = 1, flEndTime_min: e0 = 1, flEndTime_max: e1 = 1, flEndTime_exp: ee = 1 } = o;
    const fades = s0 < 1 || s1 < 1;
    const movement = (points: Float32Array) => {
      let moved = size3(points[point] - points[point + 12], points[point + 1] - points[point + 13], points[point + 2] - points[point + 14]);
      if (o.bLockRot) for (let k = 3; k < 12; k++) moved += Math.abs(points[point + k] - points[point + 12 + k]);
      return moved;
    };
    if (point >= 0) z.jumps.push(points => movement(points) > jump);
    return (s) => {
      const { now, points, late, dt } = s;
      if (point < 0) return;
      const moved = movement(points);
      if (moved < 1e-5 || moved > jump) return;
      for (let i = 0, end = s.count * ROW; i < end; i += ROW) {
        let hold = s.weight * (late[i / ROW] < 0 ? 1 : dt > 0 ? late[i / ROW] / dt : 0);
        if (fades) {
          const id = now[i + ID];
          const from = s0 + (s1 - s0) * random(s.seed, id, salt) ** se, to = e0 + (e1 - e0) * random(s.seed, id, salt + 1) ** ee;
          hold *= 1 - ease(clamp((lived(s, i) - from) / Math.max(1e-6, to - from)));
        }
        if (!hold) continue;
        for (let row = POS; row <= PREV; row += PREV) {
          for (let k = 0; k < 3; k++) a[k] = now[i + row + k] - points[point + 12 + k];
          if (o.bLockRot) {
            unrotate(points, point + 15, a);
            rotate(points, point + 3, a);
          }
          for (let k = 0; k < 3; k++) now[i + row + k] += (points[point + k] + a[k] - now[i + row + k]) * hold;
        }
      }
    };
  },
  InterpolateRadius(o) {
    const { flStartTime: from = 0, flEndTime: to = 1, flStartScale: first = 1, flEndScale: last = 1, flBias: by = 0.5 } = o;
    const span = Math.max(1e-6, to - from);
    return (s) => {
      const { now, born, time } = s;
      for (let i = 0, end = s.count * ROW; i < end; i += ROW) {
        let t = (time - now[i + BIRTH]) / Math.max(1e-6, now[i + LIFE]);
        if (t < from) continue;
        t = clamp((t - from) / span);
        t = o.bEaseInAndOut ? ease(t) : by === 0.5 ? t : bias(t, by);
        now[i + RADIUS] = born[i + RADIUS] * (first + (last - first) * t);
      }
    };
  },
  FadeOutSimple(o) {
    const at = AT[o.nFieldOutput ?? 7], time = o.flFadeOutTime ?? 0.25;
    return (s) => {
      const { now, born } = s;
      for (let i = 0, end = s.count * ROW; i < end; i += ROW) {
        const t = (s.time - now[i + BIRTH]) / Math.max(1e-6, now[i + LIFE]);
        if (t > 1 - time) now[i + at] = born[i + at] * (1 - ease(clamp((t - 1 + time) / time)));
      }
    };
  },
  FadeInSimple(o) {
    const at = AT[o.nFieldOutput ?? 7], time = o.flFadeInTime ?? 0.25;
    return (s) => {
      const { now, born } = s;
      for (let i = 0, end = s.count * ROW; i < end; i += ROW) {
        const t = (s.time - now[i + BIRTH]) / Math.max(1e-6, now[i + LIFE]);
        if (t < time) now[i + at] = born[i + at] * ease(clamp(t / time));
      }
    };
  },
  FadeOut: (o, z) => fade(o, z, o.flFadeOutTimeMin ?? 0.25, o.flFadeOutTimeMax ?? 0.25, true),
  FadeIn: (o, z) => fade(o, z, o.flFadeInTimeMin ?? 0.25, o.flFadeInTimeMax ?? 0.25, false),
  FadeAndKill: fadeAndKill,
  FadeAndKillForTracers: fadeAndKill,
  ColorInterpolate(o) {
    const { ColorFade: to = [1, 1, 1], flFadeStartTime: from = 0, flFadeEndTime: end = 1 } = o;
    const eased = o.bEaseInOut !== false, span = Math.max(1e-6, end - from);
    return (s) => {
      const { now, born } = s;
      for (let i = 0, last = s.count * ROW; i < last; i += ROW) {
        let t = (s.time - now[i + BIRTH]) / Math.max(1e-6, now[i + LIFE]);
        if (t < from) continue;
        t = clamp((t - from) / span);
        if (eased) t = ease(t);
        for (let j = i + COLOR, k = 0; k < 3; k++, j++) now[j] = born[j] + (to[k] - born[j]) * t;
      }
    };
  },
  SpinUpdate: () => ({ now, count, dt }) => {
    for (let i = 0, end = count * ROW; i < end; i += ROW) now[i + ROLL] += now[i + ROLL_SPEED] * dt;
  },
  Spin: spin(ROLL),
  SpinYaw: spin(YAW),
  RampScalarLinearSimple: (o, z) => ramp(o, z),
  RampScalarLinear: (o, z) => ramp(o, z),
  RampScalarSpline: (o, z) => ramp(o, z, (t) => o.bEaseOut ? 1 - ease(t) : ease(t)),
  LerpEndCapScalar(o, z) {
    const at = AT[o.nFieldOutput ?? 3], { flOutput: to = 1, flLerpTime: time = 1 } = o, begun = z.slot();
    return (s) => {
      if (s.ended < 0) return;
      const end = s.count * ROW;
      if (!s.vars[begun]) {
        s.vars[begun] = 1 + s.time;
        for (let i = 0; i < end; i += ROW) s.born[i + at] = s.now[i + at];
      }
      const t = clamp((s.time - s.vars[begun] + 1) / (time + 1e-7)) * s.weight;
      for (let i = 0; i < end; i += ROW) s.now[i + at] = s.born[i + at] + (to - s.born[i + at]) * t;
    };
  },
  LerpScalar(o, z) {
    const at = AT[o.nFieldOutput ?? 3], to = z.num(o.flOutput, 1), { flStartTime: from = 0, flEndTime: end = 1 } = o;
    return each((s, i) => {
      const t = clamp((lived(s, i) - from) / Math.max(1e-6, end - from));
      s.now[i + at] = s.born[i + at] + (to(s, i) - s.born[i + at]) * t;
    });
  },
  ClampScalar(o, z) {
    const at = AT[o.nFieldOutput ?? 3], low = z.num(o.flOutputMin), high = z.num(o.flOutputMax, 1);
    return each((s, i) => {
      s.now[i + at] = Math.min(high(s, i), Math.max(low(s, i), s.now[i + at]));
    });
  },
  ClampVector(o, z) {
    const at = AT[o.nFieldOutput ?? 0], low = z.vec(o.vecOutputMin), high = z.vec(o.vecOutputMax, [1, 1, 1]);
    return each((s, i) => {
      low(s, i, a);
      high(s, i, b);
      for (let k = 0; k < 3; k++) s.now[i + at + k] = Math.min(b[k], Math.max(a[k], s.now[i + at + k]));
    });
  },
  CycleScalar(o) {
    const { flStartValue: from = 0, flEndValue: to = 1, flCycleTime: time = 1 } = o, write = writer(o.nDestField ?? 7, o.nSetMethod);
    return each((s, i) => write(s, i, 0, from + (to - from) * ((o.bSynchronizeParticles ? s.time : age(s, i)) / time % 1), s.born));
  },
  OscillateScalar: (o, z) => oscillate(o, z, 1),
  OscillateVector: (o, z) => oscillate(o, z, 3),
  OscillateVectorSimple(o) {
    const field = o.nField ?? 0, at = AT[field], rate = o.Rate ?? [0, 0, 0];
    const speed = (o.Frequency ?? [1, 1, 1]).map((value: number) => Math.PI * (o.flOscMult ?? 2) * value);
    const phase = Math.PI * (o.flOscAdd ?? 0.5);
    return each((s, i) => {
      const end = age(s, i), start = Math.max(0, end - s.dt);
      for (let k = 0; k < 3; k++) {
        if (!rate[k]) continue;
        // Integrate the rate over the step so a long seek cannot magnify the bob.
        const w = speed[k];
        const delta = rate[k] * s.weight * (w ? (Math.cos(w * start + phase) - Math.cos(w * end + phase)) / w : (end - start) * Math.sin(phase));
        s.now[i + at + k] += delta;
        if (field === 0 && o.bOffset) s.now[i + PREV + k] += delta;
      }
    });
  },
  OscillateScalarSimple(o) {
    const at = AT[o.nField ?? 7], { Rate: rate = 0, Frequency: speed = 1, flOscMult: times = 2, flOscAdd: shift = 0.5 } = o;
    return each((s, i) => {
      s.now[i + at] += rate * s.dt * Math.sin(Math.PI * (times * speed * age(s, i) + shift));
    });
  },
  VectorNoise(o) {
    const { vecOutputMin: low = [0, 0, 0], vecOutputMax: high = [1, 1, 1], fl4NoiseScale: scale = 0.1, flNoiseAnimationTimeScale: pace = 0 } = o;
    const field = o.nFieldOutput ?? 6, at = AT[field];
    return each((s, i) => {
      const { now } = s;
      const x = now[i] * scale + pace * s.time, y = now[i + 1] * scale, h = now[i + 2] * scale;
      for (let k = 0; k < 3; k++) {
        if (low[k] === high[k] && !low[k] && o.bAdditive) continue;
        const n = noise(x + (k ? 100000 + (k - 1) * 110000 : 0) % 65536, y + (k ? 300000 + (k - 1) * 310001 : 0) % 65536, h + (k ? 9e6 + (k - 1) * 9.1e6 : 0) % 65536);
        const value = (low[k] + high[k]) / 2 + (high[k] - low[k]) / 2 * Math.max(-1, Math.min(1, n * 1.4));
        if (!o.bAdditive) now[i + at + k] = value;
        else {
          now[i + at + k] += value * s.dt * s.weight;
          if (field === 0) now[i + PREV + k] += value * s.dt * s.weight;
        }
      }
    });
  },
  MovementRotateParticleAroundAxis(o, z) {
    const point = z.point(o.TransformInput) * POINT_SIZE, axis = z.vec(o.vecRotAxis, [0, 0, 1]), rate = z.num(o.flRotRate, 180);
    return each((s, i) => {
      axis(s, i, b);
      if (o.bLocalSpace && point >= 0) rotate(s.points, point + 3, b);
      normalize(b);
      const angle = rate(s, i) * RADIANS * s.dt * s.weight;
      for (let row = POS; row <= PREV; row += PREV) {
        for (let k = 0; k < 3; k++) a[k] = s.now[i + row + k] - (point < 0 ? 0 : s.points[point + k]);
        spinAbout(a, b, angle);
        for (let k = 0; k < 3; k++) s.now[i + row + k] = a[k] + (point < 0 ? 0 : s.points[point + k]);
      }
    });
  },
  RotateVector(o, z) {
    const at = AT[o.nFieldOutput ?? 21], salt = z.salt += 4, scale = z.num(o.flScale, 1);
    const { vecRotAxisMin: low = [0, 0, 1], vecRotAxisMax: high = [0, 0, 1], flRotRateMin: slow = 180, flRotRateMax: fast = 180 } = o;
    return each((s, i) => {
      const id = s.now[i + ID];
      for (let k = 0; k < 3; k++) {
        b[k] = low[k] + (high[k] - low[k]) * random(s.seed, id, salt + k);
        a[k] = s.now[i + at + k];
      }
      normalize(b);
      spinAbout(a, b, (slow + (fast - slow) * random(s.seed, id, salt + 3)) * RADIANS * s.dt);
      if (o.bNormalize) normalize(a);
      const size = scale(s, i);
      for (let k = 0; k < 3; k++) s.now[i + at + k] = a[k] * size;
    });
  },
  RemapVelocityToVector(o) {
    const at = AT[o.nFieldOutput ?? 0], scale = o.flScale ?? 1;
    return each((s, i) => {
      for (let k = 0; k < 3; k++) a[k] = (s.now[i + k] - s.now[i + PREV + k]) / STEP * scale;
      if (o.bNormalize) normalize(a);
      for (let k = 0; k < 3; k++) s.now[i + at + k] = a[k];
    });
  },
  RemapScalar(o) {
    const { flInputMin: p = 0, flInputMax: q = 1, flOutputMin: from = 0, flOutputMax: to = 1 } = o, read = AT[o.nFieldInput ?? 7], write = writer(o.nFieldOutput ?? 3, o.nSetMethod);
    return each((s, i) => write(s, i, 0, from + (to - from) * clamp((s.now[i + read] - p) / ((q - p) || 1)), s.born));
  },
  RemapSpeed(o) {
    const { flInputMin: p = 0, flInputMax: q = 1, flOutputMin: from = 0, flOutputMax: to = 1 } = o, write = writer(o.nFieldOutput ?? 3, o.nSetMethod);
    return each((s, i) => {
      const speed = size3(s.now[i] - s.now[i + PREV], s.now[i + 1] - s.now[i + PREV + 1], s.now[i + 2] - s.now[i + PREV + 2]) / STEP;
      write(s, i, 0, from + (to - from) * clamp((speed - p) / ((q - p) || 1)), s.born);
    });
  },
  MaxVelocity: (o) => each((s, i) => {
    const most = (o.flMaxVelocity ?? 0) * STEP;
    for (let k = 0; k < 3; k++) a[k] = s.now[i + k] - s.now[i + PREV + k];
    const speed = size3(a[0], a[1], a[2]);
    if (speed > most) for (let k = 0; k < 3; k++) s.now[i + PREV + k] = s.now[i + k] - a[k] * most / speed;
  }),
  DampenToCP(o) {
    const at = (o.nControlPointNumber ?? 0) * POINT_SIZE, { flRange: range = 100, flScale: power = 1 } = o;
    return each((s, i) => {
      const near = distance(s, i, at) / range;
      if (near >= 1) return;
      const keep = near ** power;
      for (let k = 0; k < 3; k++) s.now[i + PREV + k] = s.now[i + k] - (s.now[i + k] - s.now[i + PREV + k]) * keep;
    });
  },
  NormalLock(o) {
    const at = (o.nControlPointNumber ?? 0) * POINT_SIZE + 3;
    return each(({ now, points, late }, i) => {
      if (late[i / ROW] >= 0) return;
      for (let k = 0; k < 3; k++) a[k] = now[i + NORMAL + k];
      unrotate(points, at + 12, a);
      rotate(points, at, a);
      for (let k = 0; k < 3; k++) now[i + NORMAL + k] = a[k];
    });
  },
  MoveToHitbox(o) {
    const point = modelPoint(o), start = o.flLifeTimeLerpStart ?? 0, span = Math.max(1e-6, (o.flLifeTimeLerpEnd ?? 1) - start);
    const previous = o.flPrevPosScale ?? 1;
    return each((s, i) => {
      const body = s.root.bodies[point], box = s.now[i + HITBOX];
      if (!body || box < 0 || box >= body.hitboxes.length) return;
      const t = s.weight * clamp((lived(s, i) - start) / span);
      if (!t) return;
      bodyPosition(s, i, body, b);
      for (let k = 0; k < 3; k++) {
        const shift = (b[k] - s.now[i + k]) * t;
        s.now[i + k] += shift;
        s.now[i + PREV + k] += shift * previous;
      }
    });
  },
  LockToBone(o, z) {
    const point = modelPoint(o), life0 = z.num(o.flLifeTimeFadeStart), life1 = z.num(o.flLifeTimeFadeEnd);
    const fades = o.flLifeTimeFadeEnd !== undefined;
    return (s) => {
      const body = s.root.bodies[point];
      if (!body?.hitboxes.length) return;
      for (let i = 0, end = s.count * ROW; i < end; i += ROW) {
        if (s.now[i + HITBOX] < 0 || s.now[i + HITBOX] >= body.hitboxes.length) continue;
        // Anything else that moved the particle since it was last placed is kept.
        for (let k = 0; k < 3; k++) d[k] = s.now[i + k];
        bodyPosition(s, i, body, b);
        const from = life0(s, i), to = life1(s, i);
        const hold = fades ? 1 - clamp((lived(s, i) - from) / Math.max(1e-6, to - from)) : 1;
        for (let k = 0; k < 3; k++) {
          const shift = (b[k] - s.held[i / ROW * 3 + k]) * hold;
          if (s.late[i / ROW] < 0) {
            s.now[i + k] += shift;
            s.now[i + PREV + k] += shift;
          }
          s.held[i / ROW * 3 + k] = b[k];
        }
      }
    };
  },
  CalculateVectorAttribute(o) {
    const at = AT[o.nFieldOutput ?? 0], { vStartValue: start = [0, 0, 0], flInputScale1: s1 = 1, flInputScale2: s2 = 1, flControlPointScale1: c1 = 1, flControlPointScale2: c2 = 1, vFinalOutputScale: last = [1, 1, 1] } = o;
    const f1 = o.nFieldInput1 === undefined ? -1 : AT[o.nFieldInput1], f2 = o.nFieldInput2 === undefined ? -1 : AT[o.nFieldInput2];
    const spots = [[o.nControlPointInput1, c1], [o.nControlPointInput2, c2]].filter(([input]) => input)
      .map(([input, scale]) => [(input.controlPointNameString ?? 0) * POINT_SIZE, scale, input.vOffset ?? [0, 0, 0], !!input.bOffsetInLocalSpace] as [number, number, number[], boolean]);
    return each((s, i) => {
      for (let k = 0; k < 3; k++) a[k] = start[k] + (f1 < 0 ? 0 : s.now[i + f1 + k] * s1) + (f2 < 0 ? 0 : s.now[i + f2 + k] * s2);
      for (const [point, scale, offset, local] of spots) {
        for (let k = 0; k < 3; k++) b[k] = offset[k];
        if (local) rotate(s.points, point + 3, b);
        for (let k = 0; k < 3; k++) a[k] += (s.points[point + k] + b[k]) * scale;
      }
      for (let k = 0; k < 3; k++) s.now[i + at + k] = a[k] * last[k];
    });
  },
  SetAttributeToScalarExpression(o, z) {
    const run = scalarAttribute(o, z);
    return each((s, i) => run(s, i, s.born, s.weight));
  },
  SetVectorAttributeToVectorExpression(o, z) {
    const run = vectorAttribute(o, z);
    return each((s, i) => run(s, i, s.born, s.weight));
  },
  SetFloatAttributeToVectorExpression(o, z) {
    const x = z.vec(o.vInput1), y = z.vec(o.vInput2), write = writer(o.nOutputField ?? 3, o.nSetMethod);
    return each((s, i) => {
      x(s, i, a);
      y(s, i, b);
      write(s, i, 0, o.nExpression === 'DOTPRODUCT' ? a[0] * b[0] + a[1] * b[1] + a[2] * b[2] : size3(a[0] - b[0], a[1] - b[1], a[2] - b[2]), s.born);
    });
  },
  RemapTransformOrientationToRotations: (o, z) => each(orientation(o, z.point(o.TransformInput))),
  RemapControlPointOrientationToRotation: (o) => orientationYaw(o, o.nCP ?? 0, 4),
  RemapTransformOrientationToYaw: (o, z) => orientationYaw(o, z.point(o.TransformInput), 12),
  RemapDirectionToCPToVector: (o) => each(directionFrom(o, o.nCP ?? 0)),
  Orient2DRelToCP: (o) => each(orient2D(o, o.nCP ?? 0)),
  OrientTo2dDirection(o) {
    const at = AT[o.nFieldOutput ?? 4], turn = (o.flRotOffset ?? 0) * RADIANS;
    return each(({ now }, i) => {
      now[i + at] = Math.atan2(now[i + 1] - now[i + PREV + 1], now[i] - now[i + PREV]) + turn;
    });
  },
  DistanceToTransform(o, z) {
    const at = Math.max(0, z.point(o.TransformStart)) * POINT_SIZE, by = remap(z, o, 128), write = writer(o.nFieldOutput ?? 3, o.nSetMethod);
    return each((s, i) => write(s, i, 0, by(s, i, distance(s, i, at)), s.born, s.weight));
  },
  RemapCPtoScalar(o) {
    const at = (o.nCPInput ?? 0) * POINT_SIZE + (o.nField ?? 0), { flInputMin: p = 0, flInputMax: q = 1, flOutputMin: from = 0, flOutputMax: to = 1 } = o;
    const write = writer(o.nFieldOutput ?? 3, o.nSetMethod);
    return each((s, i) => write(s, i, 0, from + (to - from) * clamp((s.points[at] - p) / ((q - p) || 1)), s.born));
  },
  InheritFromParentParticlesV2(o) {
    const at = AT[o.nFieldOutput ?? 3], size = VECTORS.has(o.nFieldOutput ?? 3) ? 3 : 1, scale = o.flScale ?? 1;
    return each((s, i) => {
      const from = parentRow(s, i);
      if (from >= 0) for (let k = 0; k < size; k++) s.now[i + at + k] = s.parent!.now[from + at + k] * scale;
    });
  },
  MaintainSequentialPath(o, z) {
    const count = z.num(o.flNumToAssign, 100), pull = z.num(o.flCohesionStrength, 1), along = path(o.PathParams);
    return each((s, i) => {
      const n = Math.max(2, o.bUseParticleCount ? s.count : Math.round(count(s, i)));
      along(s, o.bUseParticleCount ? i / ROW / (n - 1) : s.now[i + ID] % n / (n - 1), a);
      const t = clamp(pull(s, i));
      for (let k = 0; k < 3; k++) {
        const shift = (a[k] - s.now[i + k]) * t;
        s.now[i + k] += shift;
        s.now[i + PREV + k] += shift;
      }
    });
  },
  LockToSavedSequentialPathV2(o) {
    const along = path(o.PathParams);
    return each((s, i) => {
      along(s, s.now[i + PATH], a);
      const j = i / ROW * 3;
      for (let k = 0; k < 3; k++) {
        const shift = a[k] - (s.late[i / ROW] < 0 ? s.held[j + k] : a[k]);
        s.now[i + k] += shift;
        s.now[i + PREV + k] += shift;
        s.held[j + k] = a[k];
      }
    });
  },
  PinParticleToCP(o, z) {
    const at = (o.nControlPointNumber ?? 0) * POINT_SIZE, offset = z.vec(o.vecOffset), number = z.num(o.nParticleNumber);
    const pick = String(o.nParticleSelection ?? 'FIRST');
    return (s) => {
      if (!s.count) return;
      const i = (pick.endsWith('LAST') ? s.count - 1 : pick.endsWith('NUMBER') ? Math.min(s.count - 1, Math.max(0, number(s, -1))) : 0) * ROW;
      offset(s, i, a);
      if (o.bOffsetLocal) rotate(s.points, at + 3, a);
      for (let k = 0; k < 3; k++) s.now[i + k] = s.now[i + PREV + k] = s.points[at + k] + a[k];
    };
  },
  SetToCP(o) {
    const at = (o.nControlPointNumber ?? 0) * POINT_SIZE, offset = o.vecOffset ?? [0, 0, 0];
    return each((s, i) => {
      for (let k = 0; k < 3; k++) a[k] = offset[k];
      if (o.bOffsetLocal) rotate(s.points, at + 3, a);
      for (let k = 0; k < 3; k++) s.now[i + k] = s.now[i + PREV + k] = s.points[at + k] + a[k];
    });
  },
  LerpToInitialPosition(o, z) {
    const at = (o.nControlPointNumber ?? 0) * POINT_SIZE, by = z.num(o.flInterpolation, 1), scale = z.num(o.flScale, 1);
    return each((s, i) => {
      const t = clamp(by(s, i)), size = scale(s, i);
      for (let k = 0; k < 3; k++) s.now[i + k] += (s.points[at + k] + (s.born[i + k] - s.points[at + k]) * size - s.now[i + k]) * t;
    });
  },
  MovementPlaceOnGround(o, z) {
    const offset = z.num(o.flOffset), reach = o.flMaxTraceLength ?? 128, above = o.flTraceOffset ?? 64;
    return each((s, i) => {
      const { now } = s;
      const at = s.root.world.ground(now[i], now[i + 1], now[i + 2] + above, reach + above);
      if (at === undefined) return;
      const drop = at + offset(s, i) - now[i + 2];
      now[i + 2] += drop;
      now[i + PREV + 2] += drop;
      if (o.bSetNormal) now.set([0, 0, 1], i + NORMAL);
    });
  },
  SetChildControlPoints(o, z) {
    const { nFirstControlPoint: first = 0, nNumControlPoints: n = 1, nChildGroupID: group = 0 } = o, from = z.num(o.nFirstSourcePoint);
    return (s) => {
      const start = Math.max(0, Math.round(from(s, -1)));
      for (const child of s.children) if (child.system.group === group) pointsFrom(s, child, start, first, n, o.bSetOrientation, 21);
    };
  },
  SetPerChildControlPoint(o, z) {
    const { nFirstControlPoint: first = 0, nNumControlPoints: n = 1, nChildGroupID: group = 0, nOrientationField: field = 21 } = o;
    const from = z.num(o.nFirstSourcePoint), stride = z.num(o.nParticleIncrement, 1);
    return (s) => {
      let row = Math.max(0, Math.round(from(s, -1)));
      for (const child of s.children) {
        if (child.system.group !== group) continue;
        pointsFrom(s, child, row, first, n, o.bSetOrientation, field);
        row += Math.max(1, stride(s, -1));
      }
    };
  },
  SetControlPointsToModelParticles(o, z) {
    const { nFirstControlPoint: first = 0, nNumControlPoints: n = 1, nFirstSourcePoint: from = 0 } = o, renderer = z.model;
    const at = o.bAttachment && renderer ? (ATTACHMENTS as Record<string, Record<string, number[]>>)[modelName(renderer.ModelList?.[0]?.model ?? '')]?.[o.AttachmentName] : undefined;
    const place = at && placeOf(renderer!, z), held = [0, 0, 0];
    return (s) => {
      for (let k = 0; k < n && from + k < s.count; k++) {
        const i = (from + k) * ROW;
        for (let j = 0; j < 3; j++) held[j] = s.now[i + j];
        if (place) {
          place(s, i, modelAxes);
          for (let j = 0; j < 3; j++) held[j] += modelAxes[j] * at![0] + modelAxes[3 + j] * at![1] + modelAxes[6 + j] * at![2];
        }
        s.setPoint(first + k, held[0], held[1], held[2]);
      }
    };
  },
  SetControlPointsToParticle(o) {
    const { nFirstControlPoint: first = 0, nNumControlPoints: n = 1, nFirstSourcePoint: from = 0 } = o;
    return (s) => pointsFrom(s, s, from, first, n, o.bSetOrientation, 21);
  },
  DistanceCull(o) {
    const at = (o.nControlPoint ?? 0) * POINT_SIZE, most = o.flDistance ?? 0;
    return each((s, i) => {
      const far = distance(s, i, at) > most;
      if (far !== !!o.bCullInside) s.kill(i);
    });
  },
  PlaneCull(o, z) {
    const at = (o.nPlaneControlPoint ?? 0) * POINT_SIZE, facing = z.vec(o.vecPlaneDirection, [0, 0, 1]);
    return each((s, i) => {
      facing(s, i, a);
      if (o.bLocalSpace) rotate(s.points, at + 3, a);
      const side = (s.now[i] - s.points[at]) * a[0] + (s.now[i + 1] - s.points[at + 1]) * a[1] + (s.now[i + 2] - s.points[at + 2]) * a[2];
      if (side < (o.flPlaneOffset ?? 0)) s.kill(i);
    });
  },
  RemapCrossProductOfTwoVectorsToVector(o, z) {
    const x = z.vec(o.InputVec1), y = z.vec(o.InputVec2), at = AT[o.nFieldOutput ?? 0], p = [0, 0, 0], q = [0, 0, 0];
    return each((s, i) => {
      x(s, i, p);
      y(s, i, q);
      vectorExpression('CROSS', p, q, 0, a);
      if (o.bNormalize) normalize(a);
      for (let k = 0; k < 3; k++) s.now[i + at + k] = a[k];
    });
  },
};

function fade(o: Fields, z: Compiler, low: number, high: number, out: boolean): PerStep {
  const salt = z.salt++;
  return each((s, i) => {
    const time = low + (high - low) * random(s.seed, s.now[i + ID], salt);
    const span = o.bProportional === false ? time : time * s.now[i + LIFE];
    const t = out ? clamp((s.now[i + LIFE] - age(s, i)) / Math.max(1e-6, span)) : clamp(age(s, i) / Math.max(1e-6, span));
    if (t < 1) s.now[i + ALPHA] = s.born[i + ALPHA] * (o.bEaseInAndOut === false ? t : ease(t));
  });
}

function oscillate(o: Fields, z: Compiler, size: number): PerStep {
  const field = o.nField ?? (size === 3 ? 0 : 7), at = AT[field], unit = ANGLES.has(field) ? RADIANS : 1, salt = z.salt += 12;
  const wide = (value: number | number[] | undefined, fallback: number) => Array.isArray(value) ? value : Array(3).fill(value ?? fallback) as number[];
  const r0 = wide(o.RateMin, 0), r1 = wide(o.RateMax, 0), f0 = wide(o.FrequencyMin, 1), f1 = wide(o.FrequencyMax, 1);
  const { flStartTime_min: from = 0, flEndTime_min: to = 1, flOscMult: times = 2, flOscAdd: shift = 0.5 } = o;
  return each((s, i) => {
    const t = lived(s, i);
    if ((o.bProportionalOp === false ? age(s, i) : t) < from || (o.bProportionalOp === false ? age(s, i) : t) >= to) return;
    const id = s.now[i + ID], clock = o.bProportional === false ? s.time : t;
    for (let k = 0; k < size; k++) {
      const rate = r0[k] + (r1[k] - r0[k]) * random(s.seed, id, salt + k), speed = f0[k] + (f1[k] - f0[k]) * random(s.seed, id, salt + 3 + k);
      const change = rate * unit * s.dt * s.weight * Math.sin(Math.PI * (times * speed * clock + shift));
      s.now[i + at + k] += change;
      if (field === 0 && o.bOffset) s.now[i + PREV + k] += change;
    }
  });
}

function orientationYaw(o: Fields, point: number, field: number): PerStep {
  const at = AT[o.nFieldOutput ?? field], turn = (o.flRotOffset ?? 0) * RADIANS;
  return each((s, i) => {
    s.now[i + at] = Math.atan2(s.points[point * POINT_SIZE + 4], s.points[point * POINT_SIZE + 3]) + turn;
  });
}

const axes = new Float32Array(9);

/** Puts particles of one system where another's control points are. */
/** `path` as the files of particle models are named. */
export const modelName = (path: string) => path.replace(/^models\/|\.vmdl$/g, '').replaceAll('/', '-');

/** out = a, then b in its frame; each three axes in a row. */
function chain(a: Float32Array, b: Float32Array, out: Float32Array) {
  for (let k = 0; k < 9; k += 3) for (let j = 0; j < 3; j++) out[k + j] = a[j] * b[k] + a[3 + j] * b[k + 1] + a[6 + j] * b[k + 2];
}

const modelAxes = new Float32Array(9), base = new Float32Array(9), local = new Float32Array(9), both = new Float32Array(9);
const turn = [0, 0, 0], size = [1, 1, 1];

/** Compiles how a renderer turns and sizes its models: writes the axes that a particle's model is drawn along. */
export function placeOf(o: Operator, z: Compiler) {
  const radii = z.num(o.flRadiusScale, 1), rolls = z.num(o.flRollScale, 1), turns = z.vec(o.vecLocalRotation, [0, 0, 0]), sizes = z.vec(o.vecComponentScale, [1, 1, 1]);
  return (s: System, i: number, turned: Float32Array) => {
    const { now } = s;
    const radius = o.bIgnoreRadius ? 1 : now[i + RADIUS] * radii(s, i);
    // The game's axes for a model along a normal.
    base.set([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    if (!o.bIgnoreNormal) {
      const n = AT[21], length = Math.hypot(now[i + n], now[i + n + 1], now[i + n + 2]);
      if (length > 0) {
        const x = now[i + n] / length, y = now[i + n + 1] / length, z = now[i + n + 2] / length;
        let px = (1 - z) * y * y + z, py = 0, pz = -x;
        let size = Math.hypot(px, pz) || 1;
        px /= size;
        pz /= size;
        const along = px * x + pz * z;
        px -= along * x;
        py -= along * y;
        pz -= along * z;
        size = Math.hypot(px, py, pz) || 1;
        px /= size;
        py /= size;
        pz /= size;
        const cx = y * pz - z * py, cy = z * px - x * pz, cz = x * py - y * px;
        base.set(o.bOrientZ ? [cx, cy, cz, -px, -py, -pz, x, y, z] : [x, y, z, px, py, pz, cx, cy, cz]);
      }
    }
    axesOf(now[i + AT[20]] * 180 / Math.PI, now[i + AT[12]] * 180 / Math.PI, now[i + AT[4]] * rolls(s, i) * 180 / Math.PI, turned);
    turns(s, i, turn);
    axesOf(turn[0], turn[1], turn[2], local);
    chain(turned, local, both);
    sizes(s, i, size);
    for (let k = 0; k < 3; k++) size[k] = Math.max(1e-6, size[k] * radius);
    if (!o.bLocalScale) for (let k = 0; k < 9; k++) base[k] *= size[k / 3 | 0];
    chain(base, both, turned);
    if (o.bLocalScale) for (let k = 0; k < 9; k++) turned[k] *= size[k / 3 | 0];
  };
}

function pointsFrom(s: System, target: System, from: number, first: number, n: number, turned: boolean, field: number) {
  for (let k = 0; k < n && from + k < s.count; k++) {
    const i = (from + k) * ROW;
    let facing: Float32Array | undefined;
    if (turned) {
      const at = AT[VECTORS.has(field) ? field : 21];
      if (s.now[i + at] || s.now[i + at + 1] || s.now[i + at + 2]) axesToward(s.now[i + at], s.now[i + at + 1], s.now[i + at + 2], facing = axes);
    }
    target.setPoint(first + k, s.now[i], s.now[i + 1], s.now[i + 2], facing);
  }
}

export const FORCE: Record<string, Maker<PerStep>> = {
  CurlNoiseForce(o, z) {
    const often = z.vec(o.vecNoiseFreq, [0.02, 0.02, 0.02]), scale = z.vec(o.vecNoiseScale, [1000, 1000, 1000]), offset = z.vec(o.vecOffset), rate = z.vec(o.vecOffsetRate);
    return each((s, i) => {
      often(s, i, a);
      offset(s, i, b);
      rate(s, i, c);
      for (let k = 0; k < 3; k++) a[k] = a[k] * s.now[i + k] + b[k] + c[k] * s.time;
      curl(a[0], a[1], a[2], b);
      scale(s, i, a);
      const j = i / ROW * 3;
      for (let k = 0; k < 3; k++) s.force[j + k] += b[k] * a[k] * s.weight;
    });
  },
  IntraParticleForce(o, z) {
    if (o.flAttractionMaxStrength) z.unsupported.add('IntraParticleForce attraction');
    const { flRepulsionMinDistance: near = 2, flRepulsionMaxDistance: far = 4, flRepulsionMaxStrength: push = 0 } = o;
    return each((s, i) => {
      for (let j = i + ROW; j < s.count * ROW; j += ROW) {
        for (let k = 0; k < 3; k++) a[k] = s.now[i + k] - s.now[j + k];
        const d = normalize(a);
        if (d >= far || d <= 1e-6) continue;
        const away = push * s.weight * clamp((far - d) / Math.max(1e-6, far - near));
        for (let k = 0; k < 3; k++) {
          const change = a[k] * away;
          s.force[i / ROW * 3 + k] += change;
          s.force[j / ROW * 3 + k] -= change;
        }
      }
    });
  },
  AttractToControlPoint(o, z) {
    const at = Math.max(0, z.point(o.TransformInput)) * POINT_SIZE, amount = z.num(o.fForceAmount, 100), power = o.fFalloffPower ?? 2, [x, y, h] = o.vecComponentScale ?? [1, 1, 1];
    return each((s, i) => {
      for (let k = 0; k < 3; k++) a[k] = s.points[at + k] - s.now[i + k];
      const reach = normalize(a), pull = amount(s, i) * s.weight / Math.max(1e-3, reach) ** power, j = i / ROW * 3;
      s.force[j] += a[0] * pull * x;
      s.force[j + 1] += a[1] * pull * y;
      s.force[j + 2] += a[2] * pull * h;
    });
  },
  TwistAroundAxis(o) {
    const at = (o.nControlPointNumber ?? 0) * POINT_SIZE, amount = o.fForceAmount ?? 0, axis = o.TwistAxis ?? [0, 0, 1];
    return each((s, i) => {
      for (let k = 0; k < 3; k++) {
        a[k] = s.now[i + k] - s.points[at + k];
        b[k] = axis[k];
      }
      if (o.bLocalSpace) rotate(s.points, at + 3, b);
      vectorExpression('CROSS', b, a, 0, c);
      normalize(c);
      for (let k = 0; k < 3; k++) s.force[i / ROW * 3 + k] += c[k] * amount * s.weight;
    });
  },
  LocalAccelerationForce(o, z) {
    const at = (o.nCP ?? 0) * POINT_SIZE + 3, push = z.vec(o.vecAccel);
    return each((s, i) => {
      push(s, i, a);
      rotate(s.points, at, a);
      for (let k = 0; k < 3; k++) s.force[i / ROW * 3 + k] += a[k] * s.weight;
    });
  },
  PerParticleForce(o, z) {
    const scale = z.num(o.flForceScale, 1), push = z.vec(o.vForce);
    return each((s, i) => {
      push(s, i, a);
      const size = scale(s, i) * s.weight;
      for (let k = 0; k < 3; k++) s.force[i / ROW * 3 + k] += a[k] * size;
    });
  },
  RandomForce(o, z) {
    const { MinForce: low = [0, 0, 0], MaxForce: high = [0, 0, 0] } = o, salt = z.salt += 3;
    return each((s, i) => {
      for (let k = 0; k < 3; k++) {
        s.force[i / ROW * 3 + k] += (low[k] + (high[k] - low[k]) * random(s.seed, s.now[i + ID] + Math.round(s.time / STEP) * 7919, salt + k)) * s.weight;
      }
    });
  },
};

export const CONSTRAIN: Record<string, Maker<PerStep>> = {
  ConstrainDistance(o, z) {
    const at = (o.nControlPointNumber?.nControlPoint ?? o.nControlPointNumber ?? 0) * POINT_SIZE, low = z.num(o.fMinDistance), high = z.num(o.fMaxDistance, 100), offset = o.CenterOffset ?? [0, 0, 0];
    return each((s, i) => {
      for (let k = 0; k < 3; k++) b[k] = offset[k];
      if (!o.bGlobalCenter) rotate(s.points, at + 3, b);
      for (let k = 0; k < 3; k++) {
        b[k] += s.points[at + k];
        a[k] = s.now[i + k] - b[k];
      }
      const far = size3(a[0], a[1], a[2]), keep = Math.min(high(s, i), Math.max(low(s, i), far));
      if (keep !== far && far > 1e-6) for (let k = 0; k < 3; k++) s.now[i + k] = b[k] + a[k] * keep / far;
    });
  },
  /** Keeps neighbors on a rope from drifting apart. One held at both ends spans them, with some slack. */
  RopeSpringConstraint(o, z) {
    const slack = z.num(o.flRestLength);
    let pins: string[] | undefined;
    return (s) => {
      pins ??= (s.system.data.op ?? []).filter((op) => op.class === 'PinParticleToCP').map((op) => String(op.nParticleSelection ?? 'FIRST'));
      const { now, born } = s, end = (s.count - 1) * ROW;
      if (end <= 0) return;
      const tail = pins.some((pin) => pin.endsWith('LAST')), head = pins.some((pin) => pin.endsWith('FIRST'));
      const loose = 1 + Math.max(-1, slack(s, -1));
      const span = head && tail ? Math.hypot(now[end] - now[0], now[end + 1] - now[1], now[end + 2] - now[2]) * ROW / end : -1;
      for (let turn = 0; turn < 8; turn++) for (let i = 0; i < end; i += ROW) {
        const j = i + ROW;
        for (let k = 0; k < 3; k++) a[k] = now[j + k] - now[i + k];
        const far = Math.hypot(a[0], a[1], a[2]);
        const most = loose * (span >= 0 ? span : Math.hypot(born[j] - born[i], born[j + 1] - born[i + 1], born[j + 2] - born[i + 2]));
        if (far <= most || far < 1e-6) continue;
        const fixed = head && !i, last = tail && j === end;
        if (fixed && last) continue;
        const pull = (far - most) / far, first = fixed ? 0 : last ? 1 : 0.5;
        for (let k = 0; k < 3; k++) {
          now[i + k] += a[k] * pull * first;
          now[j + k] -= a[k] * pull * (1 - first);
        }
      }
    };
  },
  ConstrainDistanceToPath(o) {
    const along = path(o.PathParameters), { flMaxDistance0: near = 100, flTravelTime: time = 10 } = o;
    const { flMaxDistanceMid: mid = near, flMaxDistance1: far = near, flMinDistance: least = 0 } = o;
    const scale = o.nFieldScale === undefined ? -1 : AT[o.nFieldScale], manual = o.nManualTField === undefined ? -1 : AT[o.nManualTField];
    return each((s, i) => {
      const t = clamp(manual >= 0 ? s.now[i + manual] : age(s, i) / time * (scale >= 0 ? s.now[i + scale] : 1));
      along(s, t, b);
      const most = Math.max(0, mid < 0 ? near : t < 0.5 ? near + (Math.max(0, mid) - near) * t * 2 : mid + ((far < 0 ? mid : far) - mid) * (t * 2 - 1));
      for (let k = 0; k < 3; k++) a[k] = s.now[i + k] - b[k];
      const reach = size3(a[0], a[1], a[2]), keep = Math.min(most, Math.max(least, reach));
      for (let k = 0; k < 3; k++) s.now[i + k] = b[k] + (reach > 1e-6 ? a[k] * keep / reach : 0);
    });
  },
  WorldTraceConstraint(o, z) {
    const bounce = z.num(o.flBounceAmount), slide = z.num(o.flSlideAmount), radius = o.flRadiusScale ?? 1;
    return each((s, i) => {
      const { now } = s;
      const size = Math.max(0, s.now[i + RADIUS] * radius * 0.5);
      if (now[i + 2] >= now[i + PREV + 2]) return;
      const at = s.root.world.ground(now[i], now[i + 1], now[i + PREV + 2] + 24, now[i + PREV + 2] + 24 - now[i + 2] + size);
      if (at === undefined || now[i + 2] - size > at) return;
      const fall = now[i + 2] - now[i + PREV + 2], keep = slide(s, i);
      now[i + 2] = at + size;
      now[i + PREV + 2] = now[i + 2] + fall * bounce(s, i);
      for (let k = 0; k < 2; k++) now[i + PREV + k] = now[i + k] - (now[i + k] - now[i + PREV + k]) * keep;
    });
  },
  PlanarConstraint(o) {
    const at = (o.nControlPointNumber ?? 0) * POINT_SIZE, spot = o.PointOnPlane ?? [0, 0, 0], facing = o.PlaneNormal ?? [0, 0, 1];
    return each((s, i) => {
      for (let k = 0; k < 3; k++) {
        a[k] = facing[k];
        b[k] = spot[k];
      }
      if (!o.bGlobalNormal) rotate(s.points, at + 3, a);
      if (!o.bGlobalOrigin) {
        rotate(s.points, at + 3, b);
        for (let k = 0; k < 3; k++) b[k] += s.points[at + k];
      }
      const below = (s.now[i] - b[0]) * a[0] + (s.now[i + 1] - b[1]) * a[1] + (s.now[i + 2] - b[2]) * a[2];
      if (below < 0) for (let k = 0; k < 3; k++) s.now[i + k] -= a[k] * below;
    });
  },
};

/** How many particles to make this step. */
type Emitter = (s: System, emit: (count: number, rate: number) => void) => void;

export const EMIT: Record<string, Maker<Emitter>> = {
  InstantaneousEmitter(o, z) {
    const bolt = o.nSnapshotControlPoint !== undefined && o.nSnapshotControlPoint === z.boltPoint;
    const count: Num = bolt ? (s) => s.bolt?.nodes.length ?? 0 : z.num(o.nParticlesToEmit, 100);
    const start = z.num(o.flStartTime), done = z.slot(), most = z.num(o.nMaxEmittedPerFrame, -1);
    if (o.nSnapshotControlPoint !== undefined && !bolt) z.unsupported.add('snapshot');
    if (o.flInitFromKilledParentParticles) return (s, emit) => {
      const parent = s.parent;
      if (!parent || s.time < start(s, -1)) return;
      const n = Math.round(count(s, -1) * o.flInitFromKilledParentParticles), per = most(s, -1);
      const limit = Math.min(s.system.max, per > 0 ? s.count + per : Infinity);
      for (let k = 0; k < parent.count && s.count < limit; k++) if (parent.dead[k]) {
        s.killedRow = k * ROW;
        emit(Math.min(n, limit - s.count), 0);
      }
      s.killedRow = undefined;
    };
    const scaled = o.flParentParticleScale !== undefined ? z.num(o.flParentParticleScale) : undefined;
    const fixed = scaled ? undefined : count.fixed;
    return (s, emit) => {
      if (s.vars[done] >= Math.round(fixed ?? Infinity) || s.time < start(s, -1)) return;
      const total = Math.round(count(s, -1) * (scaled && scaled(s, -1) >= 0 ? scaled(s, -1) * (s.parent?.count ?? 0) : 1));
      const per = most(s, -1), n = Math.min(total - s.vars[done], per > 0 ? per : Infinity);
      if (n <= 0) return;
      s.vars[done] += n;
      emit(n, 0);
    };
  },
  ContinuousEmitter(o, z) {
    const rate = z.num(o.flEmitRate, 100), start = z.num(o.flStartTime), lasts = z.num(o.flEmissionDuration), owed = z.slot(), begun = z.slot();
    if (o.nEventType || o.bInitFromKilledParentParticles) z.unsupported.add('event emitter');
    return (s, emit) => {
      const t = s.time, from = start(s, -1), span = lasts(s, -1);
      if (t < from || (span > 0 && t - s.dt >= from + span)) return;
      let r = Math.max(0, rate(s, -1));
      if (o.flScalePerParentParticle) r *= s.parent?.count ?? 0;
      s.vars[owed] += r * s.dt;
      if (o.bForceEmitOnFirstUpdate && !s.vars[begun]) s.vars[owed] = Math.max(1, s.vars[owed]);
      s.vars[begun] = 1;
      const n = Math.min(Math.floor(s.vars[owed] + 1e-6), o.nLimitPerUpdate || Infinity);
      if (n <= 0) return;
      s.vars[owed] -= n;
      emit(n, r);
    };
  },
  NoiseEmitter(o, z) {
    const { flOutputMin: low = 0, flOutputMax: high = 100, flNoiseScale: pace = 0.1, flOffset: offset = 0, flEmissionDuration: span = 0, flStartTime: from = 0, flWorldNoiseScale: place = 0.001 } = o;
    const owed = z.slot(), at = (o.nWorldNoisePoint ?? 0) * POINT_SIZE;
    return (s, emit) => {
      const t = s.time;
      if (t < from || (span > 0 && t >= from + span)) return;
      const x = (t + offset) * pace + s.seed % 997;
      const r = Math.max(0, low + (high - low) * clamp(noise(x + s.points[at] * place, x, s.points[at + 1] * place) * 0.7 + 0.5));
      s.vars[owed] += r * s.dt;
      const n = Math.floor(s.vars[owed]);
      if (n > 0) {
        s.vars[owed] -= n;
        emit(n, r);
      }
    };
  },
  MaintainEmitter(o, z) {
    const wanted = z.num(o.nParticlesToMaintain, 100);
    return (s, emit) => {
      const n = Math.round(wanted(s, -1)) - s.count;
      if (n > 0) emit(n, 0);
    };
  },
};

/** Hue from 0 to 1, saturation and brightness of a color. */
function toHsv([r, g, b]: number[], to: number[]) {
  const high = Math.max(r, g, b), wide = high - Math.min(r, g, b);
  const hue = !wide ? 0 : high === r ? (g - b) / wide : high === g ? 2 + (b - r) / wide : 4 + (r - g) / wide;
  to[0] = (hue + 6) % 6 / 6;
  to[1] = high ? wide / high : 0;
  to[2] = high;
  return to;
}

function onceEach(o: Fields, z: Compiler, run: PerStep): PerStep {
  if (!o.bSetOnce && !o.bRunOnce) return run;
  const done = z.slot();
  return (s, dt) => {
    if (s.vars[done]) return;
    s.vars[done] = 1;
    run(s, dt);
  };
}

/** The replay supplies endpoints and a recipe, but no baked lightning vertices. */
function lightning(s: System, o: Fields) {
  const { points, seed, system: { max } } = s;
  const end = (point: number, radius: number, uv: number) => {
    const i = point * POINT_SIZE;
    return [points[i], points[i + 1], points[i + 2], radius, uv];
  };
  const from = end(o.nCPStartPnt ?? 0, o.flRadiusStart ?? 10, o.flUVOffset ?? 0);
  const to = end(o.nCPEndPnt ?? 1, o.flRadiusEnd ?? 0, from[4] + (o.flUVScale ?? 100));
  const nodes: number[][] = [], ends: number[] = [];
  const depth = Math.max(0, Math.min(Math.round(o.flSegments ?? 4), Math.floor(Math.log2(max - 1))));
  const paths = [{ from, to, depth, offset: o.flOffset ?? 32 }];
  let reserved = 2 ** depth + 1, id = 0;
  const axes: number[] = [];
  function divide(a: number[], b: number[], depth: number, offset: number) {
    if (!depth) {
      nodes.push(b);
      return;
    }
    const angle = random(seed, id, 0) * Math.PI * 2;
    const amount = Math.sqrt(random(seed, id, 1)) * offset;
    axesToward(b[0] - a[0], b[1] - a[1], b[2] - a[2], axes);
    const mid = [0, amount * Math.cos(angle), amount * Math.sin(angle), 0, 0];
    rotate(axes, 0, mid);
    for (let k = 0; k < 5; k++) mid[k] += (a[k] + b[k]) / 2;
    const spread = offset * (o.flOffsetDecay ?? 0.5);
    const count = 2 ** (depth - 1) + 1;
    if (random(seed, id++, 2) < (o.flSplitRate ?? 0.25) && reserved + count <= max) {
      // Continue the incoming direction while the main arc bends toward its target.
      const tip = [2 * mid[0] - a[0], 2 * mid[1] - a[1], 2 * mid[2] - a[2], 0, b[4]];
      paths.push({ from: mid, to: tip, depth: depth - 1, offset: spread });
      reserved += count;
    }
    divide(a, mid, depth - 1, spread);
    divide(mid, b, depth - 1, spread);
  }
  for (const path of paths) {
    nodes.push(path.from);
    divide(path.from, path.to, path.depth, path.offset);
    ends.push(nodes.length);
  }
  return { nodes, ends };
}

export const PRE: Record<string, Maker<PerStep>> = {
  LightningSnapshotGenerator(o, z) {
    z.boltPoint = o.nCPSnapshot ?? 0;
    return (s) => {
      if (s.first) s.bolt = lightning(s, o);
    };
  },
  StopAfterCPDuration(o, z) {
    const time = z.num(o.flDuration, 1);
    return (s) => {
      if (s.ended >= 0 || s.time < time(s, -1)) return;
      s.end(o.bDestroyImmediately, o.bPlayEndCap !== false);
    };
  },
  SetSingleControlPointPosition(o, z) {
    const point = z.point(o.transformInput), spot = z.vec(o.vecCP1Pos, [128, 0, 0]), out = o.nCP1 ?? 1;
    return onceEach(o, z, (s) => {
      spot(s, -1, a);
      const at = point * POINT_SIZE;
      if (point >= 0) {
        if (o.transformInput?.bUseOrientation !== false) rotate(s.points, at + 3, a);
        for (let k = 0; k < 3; k++) a[k] += s.points[at + k];
      }
      s.setPoint(out, a[0], a[1], a[2]);
    });
  },
  SetControlPointPositions(o, z) {
    const head = (o.nHeadLocation ?? 0) * POINT_SIZE;
    const list = [[o.nCP1 ?? 1, o.vecCP1Pos ?? [128, 0, 0]], [o.nCP2 ?? 2, o.vecCP2Pos ?? [0, 128, 0]], [o.nCP3 ?? 3, o.vecCP3Pos ?? [-128, 0, 0]], [o.nCP4 ?? 4, o.vecCP4Pos ?? [0, -128, 0]]] as [number, number[]][];
    return onceEach(o, z, (s) => {
      for (const [point, spot] of list) {
        for (let k = 0; k < 3; k++) a[k] = spot[k];
        if (!o.bUseWorldLocation) {
          rotate(s.points, head + 3, a);
          for (let k = 0; k < 3; k++) a[k] += s.points[head + k];
        }
        s.setPoint(point, a[0], a[1], a[2], o.bOrient ? s.points.slice(head + 3, head + 12) : undefined);
      }
    });
  },
  SetControlPointOrientation(o, z) {
    const point = o.nCP ?? 1, head = (o.nHeadLocation ?? 0) * POINT_SIZE, salt = z.salt += 3;
    const { vecRotation: low = [0, 0, 0], vecRotationB: high = low } = o;
    const by = z.num(o.flInterpolation);
    return onceEach(o, z, (s) => {
      const at = (k: number) => low[k] + (high[k] - low[k]) * (o.bRandomize ? random(s.seed, -1, salt + k) : by(s, -1));
      axesOf(at(0), at(1), at(2), axes);
      if (!o.bUseWorldLocation) {
        for (let axis = 0; axis < 9; axis += 3) {
          for (let k = 0; k < 3; k++) a[k] = axes[axis + k];
          rotate(s.points, head + 3, a);
          axes.set(a, axis);
        }
      }
      const spot = point * POINT_SIZE;
      s.setPoint(point, s.points[spot], s.points[spot + 1], s.points[spot + 2], axes);
    });
  },
  SetCPOrientationToPointAtCP(o, z) {
    const from = (o.nOutputCP ?? 0) as number, to = (o.nInputCP ?? 1) * POINT_SIZE, sign = o.bPointAway ? -1 : 1;
    return onceEach(o, z, (s) => {
      const at = from * POINT_SIZE;
      for (let k = 0; k < 3; k++) a[k] = (s.points[to + k] - s.points[at + k]) * sign;
      if (o.b2DOrientation) a[2] = 0;
      if (!normalize(a)) return;
      axesToward(a[0], a[1], a[2], axes);
      s.setPoint(from, s.points[at], s.points[at + 1], s.points[at + 2], axes);
    });
  },
  SetControlPointOrientationToCPVelocity(o) {
    const from = (o.nCPInput ?? 0) * POINT_SIZE, out = o.nCPOutput ?? 0;
    return (s) => {
      for (let k = 0; k < 3; k++) a[k] = s.points[from + k] - s.points[from + 12 + k];
      if (!normalize(a)) return;
      axesToward(a[0], a[1], a[2], axes);
      s.setPoint(out, s.points[out * POINT_SIZE], s.points[out * POINT_SIZE + 1], s.points[out * POINT_SIZE + 2], axes);
    };
  },
  SetControlPointRotation(o, z) {
    const point = (o.nCP ?? 0) as number, local = o.nLocalCP ?? -1, axis = z.vec(o.vecRotAxis, [0, 0, 1]), rate = z.num(o.flRotRate, 180), turned = z.slot();
    return (s, dt) => {
      // The point is placed afresh every step, so the whole turn so far is applied to it.
      s.vars[turned] += rate(s, -1) * RADIANS * dt;
      axis(s, -1, b);
      if (local >= 0) rotate(s.points, local * POINT_SIZE + 3, b);
      normalize(b);
      const at = point * POINT_SIZE;
      for (let row = 3; row < 12; row += 3) {
        for (let k = 0; k < 3; k++) a[k] = s.points[at + row + k];
        spinAbout(a, b, s.vars[turned]);
        axes.set(a, row - 3);
      }
      s.setPoint(point, s.points[at], s.points[at + 1], s.points[at + 2], axes);
    };
  },
  SetControlPointToVectorExpression(o, z) {
    const x = z.vec(o.vInput1), y = z.vec(o.vInput2), lerp = z.num(o.flLerp), out = o.nOutputCP ?? 2, p = [0, 0, 0], q = [0, 0, 0];
    return onceEach(o, z, (s) => {
      x(s, -1, p);
      y(s, -1, q);
      vectorExpression(o.nExpression, p, q, lerp(s, -1), a);
      if (o.bNormalizedOutput) normalize(a);
      s.setPoint(out, a[0], a[1], a[2]);
    });
  },
  SetControlPointFieldToScalarExpression(o, z) {
    const x = z.num(o.flInput1), y = z.num(o.flInput2), combine = scalarExpression(o.nExpression), out = o.nOutputCP ?? 2, field = o.nOutVectorField ?? 0;
    return (s) => s.setComponent(out, field, combine(x(s, -1), y(s, -1)));
  },
  SetControlPointToPlayer(o) {
    const out = o.nCP1 ?? 1;
    return (s) => s.setPoint(out, s.root.world.eye[0], s.root.world.eye[1], s.root.world.eye[2]);
  },
  RemapCPtoCP(o, z) {
    const at = (o.nInputControlPoint ?? 0) * POINT_SIZE + (o.nInputField ?? 0), by = remap(z, o, 1);
    return (s) => s.setComponent(o.nOutputControlPoint ?? 0, o.nOutputField ?? 0, by(s, -1, s.points[at]));
  },
  RemapSpeedtoCP(o) {
    const from = (o.nInControlPointNumber ?? 0) * POINT_SIZE, out = o.nOutControlPointNumber ?? -1, field = o.nField ?? 0;
    const { flInputMin: p = 0, flInputMax: q = 1, flOutputMin: low = 0, flOutputMax: high = 1 } = o;
    return (s, dt) => {
      if (out < 0 || dt <= 0) return;
      const speed = size3(s.points[from] - s.points[from + 12], s.points[from + 1] - s.points[from + 13], s.points[from + 2] - s.points[from + 14]) / dt;
      s.setComponent(out, field, low + (high - low) * clamp((speed - p) / ((q - p) || 1)));
    };
  },
  DistanceBetweenCPsToCP(o) {
    const from = (o.nStartCP ?? 0) * POINT_SIZE, to = (o.nEndCP ?? 1) * POINT_SIZE, out = o.nOutputCP ?? 2, field = o.nOutputCPField ?? 0;
    const { flInputMin: p = 0, flInputMax: q = 128, flOutputMin: low = 0, flOutputMax: high = 1 } = o;
    return (s) => {
      const reach = size3(s.points[from] - s.points[to], s.points[from + 1] - s.points[to + 1], s.points[from + 2] - s.points[to + 2]);
      s.setComponent(out, field, low + (high - low) * clamp((reach - p) / ((q - p) || 1)));
    };
  },
  SetParentControlPointsToChildCP(o) {
    const { nChildGroupID: group = 0, nChildControlPoint: out = 0, nNumControlPoints: n = 1, nFirstSourcePoint: from = 0 } = o;
    return (s) => {
      let k = 0;
      for (const child of s.children) {
        if (child.system.group !== group || k >= n) continue;
        const at = (from + k++) * POINT_SIZE;
        child.setPoint(out, s.points[at], s.points[at + 1], s.points[at + 2], o.bSetOrientation ? s.points.slice(at + 3, at + 12) : undefined);
      }
    };
  },
  SelectivelyEnableChildren(o, z) {
    const group = z.num(o.nChildGroupID), first = z.num(o.nFirstChild), n = z.num(o.nNumChildrenToEnable, 1);
    return (s) => {
      const wanted = Math.round(group(s, -1)), from = Math.round(first(s, -1)), to = from + Math.round(n(s, -1));
      let k = 0;
      for (const child of s.children) if (child.system.group === wanted) {
        child.off = k < from || k >= to;
        k++;
      }
    };
  },
  ChooseRandomChildrenInGroup(o, z) {
    const { nChildGroupID: group = 1 } = o, n = z.num(o.flNumberOfChildren, 1), salt = z.salt++;
    return (s) => {
      const all = s.children.filter((child) => child.system.group === group);
      const start = Math.floor(random(s.seed, -1, salt) * all.length);
      all.forEach((child, k) => {
        child.off = (k - start + all.length) % all.length >= n(s, -1);
      });
    };
  },
  HSVShiftToCP(o) {
    const color = (o.nColorCP ?? 60) * POINT_SIZE, on = (o.nColorGemEnableCP ?? 61) * POINT_SIZE, out = o.nOutputCP ?? 62;
    const from = toHsv((o.DefaultHSVColor ?? [1, 1, 1]).slice(0, 3), []), to = [0, 0, 0];
    return (s) => {
      if (s.points[on] <= 0) return s.setPoint(out, 0, 0, 0);
      for (let k = 0; k < 3; k++) a[k] = s.points[color + k] / 255;
      toHsv(a, to);
      const turn = from[1] > 0 && from[2] > 0 ? to[0] - from[0] : 0;
      s.setPoint(out, turn < 0 ? turn + 1 : turn, from[1] > 0 ? to[1] / from[1] - 1 : 0, from[2] > 0 ? to[2] / from[2] - 1 : 0);
    };
  },
};

/** Work that shows nothing on screen, so leaving it out changes no picture. */
const UNSEEN = new Set(['RenderScreenShake', 'SetUserEvent']);

type Weigh = (s: System) => number;
interface Weighed {
  run: PerStep;
  /** How much it counts at the moment. Most always count in full, and have none. */
  weigh?: Weigh;
  /** Whether it does something even without a particle: it sets control points or remembers when the end came. */
  alone?: boolean;
}

export interface CompiledSystem {
  data: SystemData;
  path: string;
  group: number;
  pre: Weighed[];
  emit: { run: Emitter; weigh?: Weigh; cap: boolean }[];
  onDeath: boolean;
  init: PerParticle[];
  op: Weighed[];
  /** Those of `op` that run without a particle too. */
  lone: Weighed[];
  force: Weighed[];
  constrain: Weighed[];
  children: { system: CompiledSystem; delay: number; endCap: boolean }[];
  slots: number;
  max: number;
  /** From how far away it is not drawn, nor what hangs from it. */
  far: number;
  blank: Float32Array;
  /** Longest a particle can last, in seconds, or infinity if only the end of the effect removes it. */
  life: number;
  /** When it has made its last particle, or infinity. */
  emits: number;
  compiler: Compiler;
  unsupported: Set<string>;
  /** What its renderers make of it, kept by whoever draws it. */
  looks?: unknown[];
}

/** Stands for a time that only shows while an effect plays, such as one read from a control point. */
const UNKNOWN = 30;

/** The most an input can give. */
function most(input: unknown, fallback: number): number {
  if (input === undefined) return fallback;
  if (typeof input === 'number') return input;
  const field = input as Fields;
  if (/^RANDOM/.test(field.type)) return Math.max(field.flRandomMin ?? 0, field.flRandomMax ?? 1);
  if (field.map === 'CURVE') return Math.max(0, ...(field.curve as number[][]).map((point) => point[1])) * 1.2;
  if (field.map === 'REMAP') return Math.max(field.flOutput0 ?? 0, field.flOutput1 ?? 1);
  return UNKNOWN;
}

function longest(data: SystemData, sheet?: Sheet) {
  const decays = (kind: RegExp) => data.op?.some((o) => kind.test(o.class) && o.nOpEndCapState !== 'ENDCAP_ON');
  if (!decays(/^(Decay|FadeAndKill|FadeAndKillForTracers)$/)) return decays(/^(AlphaDecay|RadiusDecay|DistanceCull|VelocityDecay)$/) ? UNKNOWN : Infinity;
  let life = data.flConstantLifespan ?? 1;
  for (const o of [...data.init ?? [], ...data.op ?? []]) {
    if (o.class === 'SequenceLifeTime' && sheet?.sequences.length) {
      const fps = o.flFramerate ?? 30;
      if (fps > 0) life = Math.max(...sheet.sequences.map(([, count]) => count)) / fps;
    }
    if ((o.nOutputField ?? 3) !== 1 && o.nFieldOutput !== 1) continue;
    if (!/^(InitFloat|SetFloat)$/.test(o.class)) return UNKNOWN;
    const top = most(o.InputValue, 0);
    if (o.nSetMethod === 'SCALE_INITIAL_VALUE' || o.nSetMethod === 'SCALE_CURRENT_VALUE') life *= top;
    else if (o.nSetMethod) life += top;
    else life = top;
  }
  return life;
}

function lastEmission(data: SystemData) {
  let last = 0;
  for (const o of data.emit ?? []) {
    if (o.nOpEndCapState === 'ENDCAP_ON') continue;
    const start = most(o.flStartTime, 0);
    const { nMaxEmittedPerFrame: per, nParticlesToEmit: total = 100 } = o;
    if (o.class === 'InstantaneousEmitter') last = Math.max(last, start + (!per || (typeof total === 'number' && total <= per) ? 0 : 2));
    else last = Math.max(last, most(o.flEmissionDuration, 0) > 0 ? start + most(o.flEmissionDuration, 0) : Infinity);
  }
  return last;
}

export type Library = (path: string) => SystemData | undefined;

export function compileEffect(library: Library, path: string, known = new Map<string, CompiledSystem>(), sheets?: Record<string, Sheet>): CompiledSystem | undefined {
  const existing = known.get(path);
  if (existing) return existing;
  const data = library(path);
  if (!data) return;
  const z = new Compiler();
  z.model = data.render?.find((o) => o.class === 'RenderModels');
  // Endpoint setters may follow the generator in the file.
  let pre = data.pre;
  const bolt = pre?.find(o => o.class === 'LightningSnapshotGenerator');
  if (pre && bolt) pre = pre.filter(o => o !== bolt).concat(bolt);
  let init = data.init;
  const timer = init?.find(o => o.class === 'SequenceLifeTime');
  if (init && timer && sheets) {
    const textures: Fields[] = data.render?.flatMap(o => o.vecTexturesInput ?? []) ?? [];
    z.sheet = textures.map(t => t.hTexture && sheets[textureName(t.hTexture)]).find(Boolean);
    // Some files list the timer before RandomSequence chooses the frames.
    init = init.filter(o => o !== timer).concat(timer);
  }
  const fading = new Set<number>();
  const weigh = (o: Operator): Weigh | undefined => {
    const strength = z.num(o.flOpStrength, 1);
    let phase = o.nOpEndCapState === 'ENDCAP_ON' ? 1 : o.nOpEndCapState === 'ENDCAP_OFF' ? 0 : -1;
    // A later growth curve must not overwrite the fade from the size at collection.
    if (o.class === 'LerpEndCapScalar' && phase !== 0 && strength.fixed === 1) fading.add(o.nFieldOutput ?? 3);
    if (o.class === 'SetFloat' && phase < 0 && fading.has(o.nOutputField ?? 3) &&
        (!o.nSetMethod || o.nSetMethod === 'SCALE_INITIAL_VALUE')) phase = 0;
    const { flOpStartFadeInTime: i0 = 0, flOpEndFadeInTime: i1 = 0, flOpStartFadeOutTime: o0 = 0, flOpEndFadeOutTime: o1 = 0 } = o;
    if (phase < 0 && strength.fixed === 1 && i1 <= 0 && o1 <= 0) return;
    return (s) => {
      if (phase >= 0 && (s.ended >= 0 ? 1 : 0) !== phase) return 0;
      let weight = strength(s, -1);
      if (i1 > 0) weight *= clamp((s.time - i0) / Math.max(1e-6, i1 - i0));
      if (o1 > 0) weight *= 1 - clamp((s.time - o0) / Math.max(1e-6, o1 - o0));
      return weight;
    };
  };
  const list = <T>(operators: Operator[] | undefined, makers: Record<string, Maker<T>>, spare: Record<string, Maker<T>> = {}) =>
    (operators ?? []).flatMap((o) => {
      const make = makers[o.class] ?? spare[o.class];
      if (!make) {
        if (!UNSEEN.has(o.class)) z.unsupported.add(o.class);
        return [];
      }
      return [{ run: make(o, z), weigh: weigh(o), cap: o.nOpEndCapState === 'ENDCAP_ON' || !!o.flInitFromKilledParentParticles, alone: make !== OP[o.class] || /ControlPoint|EndCapScalar/.test(o.class) }];
    });
  const blank = new Float32Array(ROW);
  const [red, green, blue, alpha = 255] = data.ConstantColor ?? [255, 255, 255, 255];
  blank.set([red / 255, green / 255, blue / 255, alpha / 255], COLOR);
  blank[LIFE] = data.flConstantLifespan ?? 1;
  blank[RADIUS] = data.flConstantRadius ?? 5;
  blank[ROLL] = (data.flConstantRotation ?? 0) * RADIANS;
  blank[ROLL_SPEED] = (data.flConstantRotationSpeed ?? 0) * RADIANS;
  blank[SEQUENCE] = data.nConstantSequenceNumber ?? 0;
  blank[AT[10]] = 0.1;
  blank[AT[16]] = blank[AT[34]] = blank[AT[39]] = blank[AT[40]] = 1;
  blank.fill(1, AT[22], AT[23] + 1);
  blank.set(data.ConstantNormal ?? [0, 0, 1], NORMAL);
  blank[PARENT] = blank[HITBOX] = -1;
  const compiled: CompiledSystem = {
    data, path, group: data.nGroupID ?? 0,
    onDeath: !!data.emit?.some(o => o.class === 'InstantaneousEmitter' && o.flInitFromKilledParentParticles),
    // Files list a few operators under either heading.
    pre: list(pre, PRE, OP), emit: list(data.emit, EMIT), init: list(init, INIT).map(({ run }) => run), op: list(data.op, OP, PRE), lone: [],
    force: list(data.force, FORCE), constrain: list(data.constrain, CONSTRAIN), children: [],
    slots: 0, max: data.nMaxParticles || 1000, far: data.flMaxDrawDistance ?? Infinity, blank, life: longest(data, z.sheet), emits: lastEmission(data), compiler: z, unsupported: z.unsupported,
  };
  compiled.lone = compiled.op.filter(({ alone }) => alone);
  known.set(path, compiled);
  for (const { ref, delay = 0, endCap = false } of data.child ?? []) {
    const system = compileEffect(library, ref, known, sheets);
    if (system) compiled.children.push({ system, delay, endCap });
  }
  compiled.slots = z.slots;
  return compiled;
}

/** Every system of an effect once, itself included. */
export function systemsOf(system: CompiledSystem, seen = new Set<CompiledSystem>()) {
  if (!seen.has(system)) {
    seen.add(system);
    for (const child of system.children) systemsOf(child.system, seen);
  }
  return seen;
}

/** Seconds after its start by which an effect is over by itself, or infinity. */
export function duration(system: CompiledSystem, seen: CompiledSystem[] = []): number {
  if (seen.includes(system)) return 0;
  const own = system.emit.length || system.data.nInitialParticles ? system.emits + system.life : 0;
  const all = Math.max(own, ...system.children.filter((child) => !child.endCap)
    .map((child) => (child.system.onDeath ? own : child.delay) + duration(child.system, [...seen, system])));
  const stop = system.data.pre?.find((o) => o.class === 'StopAfterCPDuration');
  return stop ? Math.min(all, most(stop.flDuration, 1) + tail(system)) : all;
}

/** Distance beyond which nothing of an effect is drawn. What draws nothing itself is as far off as the last of those below it. */
export function drawDistance({ data, far, children }: CompiledSystem, depth = 0): number {
  const below = data.render?.length || depth > 8 ? Infinity : Math.max(0, ...children.map(({ system }) => drawDistance(system, depth + 1)));
  return Math.min(far, below);
}

/** Seconds an effect can go on after it was told to stop. */
export function tail(system: CompiledSystem, seen: CompiledSystem[] = []): number {
  if (seen.includes(system)) return 0;
  const decay = (system.data.op ?? []).filter((o) => o.class === 'EndCapTimedDecay').map((o) => most(o.flDecayTime, 0));
  const life = Math.min(system.life, ...decay), own = Number.isFinite(life) ? life : 0;
  return Math.max(own, ...system.children.map((child) => (child.system.onDeath ? own : 0) + tail(child.system, [...seen, system])));
}

interface Root {
  world: EffectWorld;
  /** By control point. */
  bodies: (Body | undefined)[];
  models?: (string | undefined)[];
  /** Systems of the effect that have control points of their own. */
  owners?: System[];
}

/** Control points at the origin, facing along the axes. */
const BLANK_POINTS = new Float32Array(POINTS * POINT_SIZE).map((_, i) => i % 12 % 4 === 3 ? 1 : 0);
const NO_FLOATS = new Float32Array(0), NO_BYTES = new Uint8Array(0);

/** One particle system of a playing effect. */
export class System {
  children: System[] = [];
  bolt?: ReturnType<typeof lightning>;
  now = NO_FLOATS;
  /** Values each particle started with. */
  born = NO_FLOATS;
  force = NO_FLOATS;
  /** Seconds since birth of particles made this step, or -1 for the others. */
  late = NO_FLOATS;
  held = NO_FLOATS;
  /** Where each particle was at the end of the step before. */
  before = NO_FLOATS;
  dead = NO_BYTES;
  killedRow?: number;
  /** The control points, which are the parent's own until something sets one for this system alone. */
  points: Float32Array;
  /** Points that were ever set. */
  private known: number[];
  vars: Float64Array;
  count = 0;
  batch = 0;
  made = 0;
  time = 0;
  dt = 0;
  weight = 1;
  ended = -1;
  begun = false;
  /** Whether this is the system's first step. */
  first = false;
  off = false;
  /** Set for good once this system and all below it have nothing left to do. */
  idle = false;
  /** How far between its last two steps an effect is drawn, on its root. */
  part = 1;
  private dying = false;

  readonly system: CompiledSystem;
  readonly seed: number;
  readonly root: Root;
  readonly parent: System | null;
  readonly delay: number;
  readonly endCap: boolean;

  constructor(system: CompiledSystem, seed: number, root: Root, parent: System | null = null, delay = 0, endCap = false) {
    this.system = system;
    this.seed = seed;
    this.root = root;
    this.parent = parent;
    this.delay = delay;
    this.endCap = endCap;
    this.points = parent?.points ?? BLANK_POINTS.slice();
    this.known = parent?.known ?? [];
    if (!parent) (root.owners ??= []).push(this);
    this.vars = new Float64Array(system.slots);
    if (depth(parent) < 8) {
      this.children = system.children.map((child, i) =>
        new System(child.system, Math.imul(seed ^ i + 1, 0x9e3779b1) >>> 0, root, this, child.delay, child.endCap));
    }
  }

  setComponent(point: number, field: number, value: number) {
    for (let k = 0; k < 3; k++) a[k] = this.points[point * POINT_SIZE + k];
    a[field] = value;
    this.setPoint(point, a[0], a[1], a[2]);
  }

  setPoint(point: number, x: number, y: number, z: number, facing?: ArrayLike<number>) {
    if (this.idle || point < 0 || point >= POINTS) return;
    if (this.points === this.parent?.points) {
      this.adopt(this.points, this.points.slice(), this.known.slice());
      this.root.owners!.push(this);
    }
    this.place(point, x, y, z, facing);
  }

  private place(point: number, x: number, y: number, z: number, facing?: ArrayLike<number>) {
    const { points, known } = this;
    if (!known.includes(point)) known.push(point);
    const at = point * POINT_SIZE;
    points[at] = x;
    points[at + 1] = y;
    points[at + 2] = z;
    if (facing) for (let k = 0; k < 9; k++) points[at + 3 + k] = facing[k];
    this.spread(points, point, x, y, z, facing);
  }

  /** Those below follow along, whether they have points of their own or not. */
  private spread(points: Float32Array, point: number, x: number, y: number, z: number, facing?: ArrayLike<number>) {
    for (const child of this.children) {
      if (child.points === points) child.spread(points, point, x, y, z, facing);
      else if (!child.idle) child.place(point, x, y, z, facing);
    }
  }

  private adopt(old: Float32Array, points: Float32Array, known: number[]) {
    this.points = points;
    this.known = known;
    for (const child of this.children) if (child.points === old) child.adopt(old, points, known);
  }

  /** Makes the present place of the control points the previous one. */
  settle() {
    // A dozen numbers are sooner copied one by one than by a call.
    for (const { idle, points, known } of this.root.owners!) {
      if (!idle) for (const point of known) for (let from = point * POINT_SIZE, end = from + 12; from < end; from++) points[from + 12] = points[from];
    }
  }

  kill(i: number) {
    this.dead[i / ROW] = 1;
    this.dying = true;
  }

  end(cut = false, cap = true) {
    if (cut) this.count = 0;
    if (this.ended < 0) this.ended = this.time;
    for (const child of this.children) {
      if (!child.endCap) child.end(cut, cap);
      else if (!cap) child.off = true;
    }
  }

  private grow(count: number) {
    if (count * ROW <= this.now.length) return;
    const size = Math.max(count, 4, this.now.length / ROW * 2);
    // One block for all of them, as each block is a costly request of its own.
    const block = new ArrayBuffer(size * (ROW * 8 + 41));
    let at = 0;
    const copy = (from: Float32Array, each: number) => {
      const to = new Float32Array(block, at, size * each);
      at += to.byteLength;
      to.set(from);
      return to;
    };
    this.now = copy(this.now, ROW);
    this.born = copy(this.born, ROW);
    this.force = copy(this.force, 3);
    this.held = copy(this.held, 3);
    this.before = copy(this.before, 3);
    this.late = copy(this.late, 1);
    const dead = new Uint8Array(block, at);
    dead.set(this.dead);
    this.dead = dead;
  }

  private emit = (count: number, rate: number) => {
    const { system, dt, time } = this;
    count = Math.min(count, system.max - this.count);
    if (count <= 0) return;
    const first = this.count;
    this.grow(first + count);
    this.batch = rate ? Math.max(1, system.max) : count;
    this.count += count;
    const { now } = this, { blank } = system;
    for (let k = first; k < this.count; k++) {
      const i = k * ROW;
      for (let j = 0; j < ROW; j++) now[i + j] = blank[j];
      now[i + ID] = this.made++;
      // A steady stream is spread over the step, so its trail is not bunched up once a step.
      this.late[k] = rate ? Math.min(dt, (this.count - 1 - k) / rate) : 0;
      now[i + BIRTH] = time - this.late[k];
      this.dead[k] = 0;
      placeAt(this, 0, i, a);
      setPosition(this, i, a);
    }
    // While a particle is being made, what it started with is what it has so far.
    const { born } = this;
    this.born = this.now;
    for (const run of system.init) for (let k = first; k < this.count; k++) if (!this.dead[k]) run(this, k * ROW);
    this.born = born;
    if (this.first) {
      for (let i = first * ROW; i < this.count * ROW; i += ROW) for (let j = 0; j < 3; j++) now[i + PREV + j] = now[i + j] + (now[i + PREV + j] - now[i + j]) * FIRST;
    }
    for (let i = first * ROW; i < this.count * ROW; i++) born[i] = now[i];
    for (let k = first; k < this.count; k++) {
      if (now[k * ROW + HITBOX] >= 0) continue;
      for (let j = 0; j < 3; j++) this.held[k * 3 + j] = now[k * ROW + j];
    }
  };

  /** Control points must have been set for the end of the step. */
  step(dt: number) {
    if (this.off || this.idle) return;
    const { system, parent } = this;
    this.first = !this.begun;
    if (!this.begun) {
      if (parent && (this.endCap ? parent.ended < 0 : parent.time < this.delay)) return;
      if (parent && !this.endCap && parent.ended >= 0) {
        this.idle = true;
        return;
      }
      this.begun = true;
      const start = parent ? this.endCap ? parent.time - parent.ended : parent.time - this.delay : dt;
      this.dt = Math.min(dt, start);
      this.time = this.dt;
      if (system.data.nInitialParticles) this.emit(system.data.nInitialParticles, 0);
    } else {
      this.time += dt;
      this.dt = dt;
    }
    const { late, before, now } = this;
    for (let k = 0, i = 0, j = 0; k < this.count; k++, i += ROW, j += 3) {
      late[k] = -1;
      before[j] = now[i];
      before[j + 1] = now[i + 1];
      before[j + 2] = now[i + 2];
    }
    for (const { run, weigh } of system.pre) {
      this.weight = weigh ? weigh(this) : 1;
      if (this.weight) run(this, this.dt);
    }
    for (const { run, weigh, cap } of system.emit) {
      // An ended effect makes nothing more, except what its end is made of.
      if ((this.ended < 0 || cap) && (!weigh || weigh(this))) run(this, this.emit);
    }
    for (const { run, weigh } of this.count ? system.op : system.lone) {
      this.weight = weigh ? weigh(this) : 1;
      if (this.weight) run(this, this.dt);
    }
    // Death bursts need the original rows before surviving particles are packed together.
    const dying = this.dying;
    if (dying) {
      for (const child of this.children) if (child.system.onDeath) child.step(dt);
      this.sweep();
    }
    let idle = !this.count && (!system.emit.length || ((this.ended >= 0 || this.time > system.emits) && !system.emit.some(({ cap }) => cap)));
    for (const child of this.children) {
      if (!dying || !child.system.onDeath) child.step(dt);
      idle &&= child.off || child.idle;
    }
    this.idle = idle;
  }

  private sweep() {
    this.dying = false;
    const { now, born, held, before, late, dead, count } = this;
    let to = 0;
    for (let from = 0; from < count; from++) {
      if (dead[from]) {
        dead[from] = 0;
        continue;
      }
      let end = from + 1;
      while (end < count && !dead[end]) end++;
      if (to !== from) {
        now.copyWithin(to * ROW, from * ROW, end * ROW);
        born.copyWithin(to * ROW, from * ROW, end * ROW);
        held.copyWithin(to * 3, from * 3, end * 3);
        before.copyWithin(to * 3, from * 3, end * 3);
        late.copyWithin(to, from, end);
      }
      to += end - from;
      from = end - 1;
    }
    this.count = to;
  }

  /** Whether nothing is left and nothing more will come. */
  over(): boolean {
    if (this.off || this.idle) return true;
    const { system } = this;
    const waiting = !this.begun && (this.endCap ? !this.parent || this.parent.ended < 0 : this.parent ? this.parent.ended < 0 : true);
    if (waiting && !this.endCap) return false;
    if (this.count || (this.begun && this.ended < 0 && system.emit.length && this.time <= system.emits)) return false;
    return this.children.every((child) => child.over());
  }
}

function depth(system: System | null): number {
  return system ? 1 + depth(system.parent) : 0;
}
