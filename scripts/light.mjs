import sharp from 'sharp';

import { decodeSlice } from './bc6h.mjs';

// The grid of light the game bakes into the map's air for the fog, and the part of it around the streets.
const [WIDTH, HEIGHT, DEPTH] = [428, 512, 144];
const FROM = [0, 79, 21];
const CELLS = [367, 407, 70];
const [COLUMNS, ROWS] = [11, 7];

/** The light in the cells of a map's fog_irradiance_volume. */
function airLight(vtex) {
  const [w, h, d] = CELLS;
  // The full-size level is stored last, at one byte per cell.
  const start = vtex.length - WIDTH * HEIGHT * DEPTH;
  const light = new Float32Array(w * h * d * 3);
  const lit = new Uint8Array(w * h * d);
  for (let z = 0; z < d; z++) {
    const slice = decodeSlice(vtex, start + (z + FROM[2]) * WIDTH * HEIGHT, WIDTH, HEIGHT);
    for (let y = 0; y < h; y++) {
      const row = ((y + FROM[1]) * WIDTH + FROM[0]) * 3;
      light.set(slice.subarray(row, row + w * 3), (z * h + y) * w * 3);
    }
  }
  for (let k = 0; k < lit.length; k++) lit[k] = light[k * 3] + light[k * 3 + 1] + light[k * 3 + 2] > 1e-4 ? 1 : 0;

  // Cells inside walls are black. Spread the light next to them, or surfaces darken towards their edges.
  for (let pass = 0; pass < 3; pass++) {
    const known = lit.slice();
    for (let k = 0; k < lit.length; k++) {
      if (known[k]) continue;
      const x = k % w, y = Math.floor(k / w) % h, z = Math.floor(k / (w * h));
      const sum = [0, 0, 0];
      let total = 0;
      for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (x + dx < 0 || y + dy < 0 || z + dz < 0 || x + dx >= w || y + dy >= h || z + dz >= d) continue;
        const from = k + (dz * h + dy) * w + dx;
        if (!known[from]) continue;
        const weight = 1 / (dx * dx + dy * dy + dz * dz);
        for (let c = 0; c < 3; c++) sum[c] += light[from * 3 + c] * weight;
        total += weight;
      }
      if (!total) continue;
      for (let c = 0; c < 3; c++) light[k * 3 + c] = sum[c] / total;
      lit[k] = 1;
    }
  }

  return light;
}

/** Packs grids with a value per cell and channel below each other in one image, as src/viewer/lighting.ts reads them. */
function packCells(grids, encode, options) {
  const [w, h] = CELLS;
  const width = w * COLUMNS, height = h * ROWS * grids.length;
  const image = Buffer.alloc(width * height * 3);
  grids.forEach((values, grid) => {
    for (let k = 0; k * 3 < values.length; k++) {
      const x = k % w, y = Math.floor(k / w) % h, z = Math.floor(k / (w * h));
      const pixel = (((grid * ROWS + Math.floor(z / COLUMNS)) * h + y) * width + (z % COLUMNS) * w + x) * 3;
      for (let c = 0; c < 3; c++) image[pixel + c] = Math.min(255, Math.round(255 * encode(values[k * 3 + c])));
    }
  });
  return sharp(image, { raw: { width, height, channels: 3 } }).webp(options).toBuffer();
}

const luminance = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
// The fourth root keeps the darks apart, up to a peak above the brightest light there is.
const PEAK = 16;
const fourthRoot = (value) => (Math.max(0, value) / PEAK) ** 0.25;

// Where the cells of the fog grid are, in Source units.
const GRID = { low: [-9120, -10416.7, -1097.7], cell: [51.299, 51.231, 51.347] };
// All light probes of the map, six blocks of this depth from +x +y +z to -x -y -z.
const ATLAS = { width: 244, height: 236, depth: 236 };

/**
 * Packs the light in the map's air, for everything without a lightmap: what the light probe volumes have from six sides, as
 * the color of all six together and the brightness from the front and the back of each axis.
 * `volumes` are those entities, the ones to prefer first. Where there is none, the light of the fog comes from all sides.
 */
export async function packAir(fog, atlas, volumes) {
  const [w, h, d] = CELLS;
  const { width, height, depth } = ATLAS;
  const air = airLight(fog);
  const start = atlas.length - width * height * depth * 6;
  const slices = Array.from({ length: depth * 6 }, (_, z) => decodeSlice(atlas, start + z * width * height, width, height));
  const color = new Float32Array(air.length), front = new Float32Array(air.length), back = new Float32Array(air.length);
  const sides = new Float64Array(18);
  for (let k = 0; k * 3 < air.length; k++) {
    const p = [k % w, Math.floor(k / w) % h, Math.floor(k / (w * h))].map((c, axis) => GRID.low[axis] + (c + 0.5) * GRID.cell[axis]);
    let share, volume;
    for (volume of volumes) {
      const { origin, axes, mins, maxs } = volume;
      share = axes.map((axis, i) => {
        const at = (p[0] - origin[0]) * axis[0] + (p[1] - origin[1]) * axis[1] + (p[2] - origin[2]) * axis[2];
        return (at - mins[i]) / (maxs[i] - mins[i]);
      });
      if (share.every((s) => s >= 0 && s <= 1)) break;
      share = undefined;
    }
    if (!share) {
      for (let i = 0; i < 18; i++) sides[i] = air[k * 3 + (i % 3)];
    } else {
      const { size, corner, scale } = volume;
      const at = share.map((s, i) => Math.min(size[i] - 0.5, Math.max(0.5, s * size[i])) - 0.5);
      const from = at.map((v) => Math.floor(v));
      sides.fill(0);
      for (let i = 0; i < 8; i++) {
        const step = [i & 1, (i >> 1) & 1, i >> 2];
        const weight = step.reduce((product, s, axis) => product * (s ? at[axis] - from[axis] : 1 - at[axis] + from[axis]), scale);
        if (weight < 1e-6) continue;
        const [x, y, z] = step.map((s, axis) => corner[axis] + from[axis] + s);
        for (let side = 0; side < 6; side++) {
          const texels = slices[z + side * depth];
          for (let c = 0; c < 3; c++) sides[side * 3 + c] += texels[(y * width + x) * 3 + c] * weight;
        }
      }
    }
    const sum = [0, 1, 2].map((c) => sides[c] + sides[c + 3] + sides[c + 6] + sides[c + 9] + sides[c + 12] + sides[c + 15]);
    const most = Math.max(...sum);
    if (!most) continue;
    const level = luminance(...sum) / most;
    for (let c = 0; c < 3; c++) {
      color[k * 3 + c] = sum[c] / most;
      front[k * 3 + c] = luminance(...sides.subarray(c * 3, c * 3 + 3)) / level;
      back[k * 3 + c] = luminance(...sides.subarray(c * 3 + 9, c * 3 + 12)) / level;
    }
  }
  return {
    'light-probes.webp': await packCells([color], Math.sqrt, { quality: 85, smartSubsample: true }),
    'light-sides.webp': await packCells([front, back], fourthRoot, { quality: 92, smartSubsample: true }),
  };
}

const LIGHTMAP = 8192;

/** The colors of four by four texels of BC1. */
function decodeBc1(bytes, offset, texels) {
  const ends = [bytes.readUInt16LE(offset), bytes.readUInt16LE(offset + 2)];
  const [a, b] = ends.map((c) => [(c >> 11) / 31, ((c >> 5) & 63) / 63, (c & 31) / 31]);
  const between = (share) => a.map((v, c) => v * (1 - share) + b[c] * share);
  const palette = ends[0] > ends[1] ? [a, b, between(1 / 3), between(2 / 3)] : [a, b, between(1 / 2), [0, 0, 0]];
  const picks = bytes.readUInt32LE(offset + 4);
  for (let i = 0; i < 16; i++) texels.set(palette[(picks >>> (i * 2)) & 3], i * 3);
}

/** The share of a lightmap's light on a surface, by how far its direction points along it and how long that is, as in src/viewer/lighting.ts. */
function shine(along, length) {
  const part = length * Math.sqrt(3), straight = length ? along / length : 0;
  return (0.8862275 + 1.0233277 * Math.sqrt(3) * along) / Math.PI + part * (0.08 + 0.6 * part) * 0.0788479 * (3 * straight * straight - 1);
}

/**
 * Packs a lightmap: how bright each texel is, and at half the size its color and how much of the light comes from which way.
 * Many pieces of the map are one texel wide, next to pieces from elsewhere that they share the half-size texels with. So the
 * brightness makes up for a direction that is not theirs, as on a surface that faces their light, and a shared color fades to white.
 */
export async function packLightmap(dc, directions) {
  const half = LIGHTMAP / 2, rows = 256;
  const level = Buffer.alloc(LIGHTMAP * LIGHTMAP), color = Buffer.alloc(half * half * 3, 255), side = Buffer.alloc(half * half * 3);
  const texels = new Float32Array(48);
  const slice = (top) => {
    const light = decodeSlice(dc, dc.length - LIGHTMAP * (LIGHTMAP - top), LIGHTMAP, rows);
    const directed = new Float32Array(LIGHTMAP * rows * 3);
    let block = directions.length - (LIGHTMAP * (LIGHTMAP - top)) / 2;
    for (let y = 0; y < rows; y += 4) for (let x = 0; x < LIGHTMAP; x += 4, block += 8) {
      decodeBc1(directions, block, texels);
      for (let i = 0; i < 16; i++) directed.set(texels.subarray(i * 3, i * 3 + 3), ((y + (i >> 2)) * LIGHTMAP + x + (i & 3)) * 3);
    }
    return { light, directed };
  };
  for (let top = 0; top < LIGHTMAP; top += rows) {
    const { light, directed } = slice(top);
    for (let y = 0; y < rows; y += 2) for (let x = 0; x < LIGHTMAP; x += 2) {
      const from = [0, 3, LIGHTMAP * 3, LIGHTMAP * 3 + 3].map((step) => (y * LIGHTMAP + x) * 3 + step);
      const weights = from.map((k) => luminance(light[k], light[k + 1], light[k + 2]) + 1e-6);
      const total = weights.reduce((sum, weight) => sum + weight);
      const hues = from.map((k, i) => [0, 1, 2].map((c) => light[k + c] / weights[i])).filter((_, i) => weights[i] > 1e-3);
      const hue = [0, 1, 2].map((c) => (hues.length ? hues.reduce((sum, one) => sum + one[c], 0) / hues.length : 1));
      const apart = Math.max(0, ...hues.flatMap((one) => one.map((value, c) => Math.abs(value - hue[c]))));
      const faded = hue.map((value) => value + (1 - value) * Math.min(1, apart * 2));
      const most = Math.max(...faded);
      const to = (((top + y) / 2) * half + x / 2) * 3;
      for (let c = 0; c < 3; c++) {
        color[to + c] = Math.round(255 * Math.sqrt(faded[c] / most));
        side[to + c] = Math.round((255 * from.reduce((sum, k, i) => sum + directed[k + c] * weights[i], 0)) / total);
      }
    }
  }
  for (let top = 0; top < LIGHTMAP; top += rows) {
    const { light, directed } = slice(top);
    for (let y = 0; y < rows; y++) {
      // The two rows and columns of the half size that a texel is drawn from, three quarters from the nearer one.
      const nearY = (top + y) >> 1, farY = Math.min(half - 1, Math.max(0, nearY + ((y & 1) * 2 - 1)));
      for (let x = 0; x < LIGHTMAP; x++) {
        const k = (y * LIGHTMAP + x) * 3;
        const nearX = x >> 1, farX = Math.min(half - 1, Math.max(0, nearX + ((x & 1) * 2 - 1)));
        let square = 0, drawn = 0, other = 0;
        for (let c = 0; c < 3; c++) {
          const own = directed[k + c] * 2 - 1;
          const shared = -1 + (side[(nearY * half + nearX) * 3 + c] * 9 + (side[(nearY * half + farX) * 3 + c] + side[(farY * half + nearX) * 3 + c]) * 3 + side[(farY * half + farX) * 3 + c]) / (16 * 127.5);
          square += own * own;
          drawn += own * shared;
          other += shared * shared;
        }
        const length = Math.sqrt(square);
        const facing = shine(length, length) / Math.max(0.15, shine(length ? drawn / length : 0, Math.sqrt(other)));
        level[(top + y) * LIGHTMAP + x] = Math.min(255, Math.round(255 * fourthRoot(luminance(light[k], light[k + 1], light[k + 2]) * facing)));
      }
    }
  }
  const image = (data, size, channels) => sharp(data, { raw: { width: size, height: size, channels } });
  return {
    'lightmap.webp': await image(level, LIGHTMAP, 1).webp({ quality: 97 }).toBuffer(),
    'lightmap-color.webp': await image(color, half, 3).webp({ quality: 75, smartSubsample: true }).toBuffer(),
    'lightmap-side.webp': await image(side, half, 3).webp({ nearLossless: true, quality: 60 }).toBuffer(),
  };
}

// How far an overlay may be from the surface it lies on, in Source units, and the side of the cells to look for it in.
const REACH = 8;
const NEARBY = 64;

/**
 * Finds the lightmap coordinates that overlays lack: those of the surface under the middle of each of their triangles,
 * which the game cut along that surface. Takes the corners of the triangles in turn, and returns the coordinates in
 * the same order, zero where there is none, and functions to offer it the surfaces with and to tell where it needs none.
 */
export function overlayLight(corners) {
  const count = corners.length / 9;
  const lights = new Float32Array(count * 6), gaps = new Float32Array(count).fill(REACH);
  const centers = new Float32Array(count * 3), facing = new Float32Array(count * 3);
  const cells = new Map();
  const keyOf = (x, y, z) => (x + 2048) * 4096 * 4096 + (y + 2048) * 4096 + z + 2048;
  for (let i = 0; i < count; i++) {
    const p = corners.subarray(i * 9, i * 9 + 9);
    const e = [0, 1, 2].map((k) => p[k + 3] - p[k]), f = [0, 1, 2].map((k) => p[k + 6] - p[k]);
    const n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
    const length = Math.hypot(...n) || 1;
    for (let k = 0; k < 3; k++) {
      centers[i * 3 + k] = (p[k] + p[k + 3] + p[k + 6]) / 3;
      facing[i * 3 + k] = n[k] / length;
    }
    const at = [0, 1, 2].map((k) => Math.floor(centers[i * 3 + k] / NEARBY));
    const key = keyOf(...at);
    if (!cells.has(key)) cells.set(key, { at, inside: [] });
    cells.get(key).inside.push(i);
  }
  const all = [...cells.values()];

  const from = [0, 0, 0], to = [0, 0, 0];
  const holds = ({ at }) => at[0] >= from[0] && at[0] <= to[0] && at[1] >= from[1] && at[1] <= to[1] && at[2] >= from[2] && at[2] <= to[2];
  /** Aims at the cells that something between two points of an axis can lie in. */
  const reach = (k, low, high) => {
    from[k] = Math.floor((low - REACH) / NEARBY);
    to[k] = Math.floor((high + REACH) / NEARBY);
  };

  /** Whether there is an overlay in a box. */
  function near(low, high) {
    for (let k = 0; k < 3; k++) reach(k, low[k], high[k]);
    return all.some(holds);
  }

  function offer(points, uvs, indices) {
    const found = [];
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t], b = indices[t + 1], c = indices[t + 2];
      for (let k = 0; k < 3; k++) {
        const p = points[a * 3 + k], q = points[b * 3 + k], r = points[c * 3 + k];
        reach(k, Math.min(p, q, r), Math.max(p, q, r));
      }
      found.length = 0;
      if ((to[0] - from[0] + 1) * (to[1] - from[1] + 1) * (to[2] - from[2] + 1) > all.length) {
        for (const cell of all) if (holds(cell)) found.push(cell);
      } else {
        for (let x = from[0]; x <= to[0]; x++) for (let y = from[1]; y <= to[1]; y++) for (let z = from[2]; z <= to[2]; z++) {
          const cell = cells.get(keyOf(x, y, z));
          if (cell) found.push(cell);
        }
      }
      if (!found.length) continue;
      const ax = points[a * 3], ay = points[a * 3 + 1], az = points[a * 3 + 2];
      const ex = points[b * 3] - ax, ey = points[b * 3 + 1] - ay, ez = points[b * 3 + 2] - az;
      const fx = points[c * 3] - ax, fy = points[c * 3 + 1] - ay, fz = points[c * 3 + 2] - az;
      const nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
      const square = nx * nx + ny * ny + nz * nz;
      if (square < 1e-6) continue;
      const length = Math.sqrt(square);
      // How far along the first two edges a point is.
      const along = (x, y, z) => ((y * fz - z * fy) * nx + (z * fx - x * fz) * ny + (x * fy - y * fx) * nz) / square;
      const across = (x, y, z) => ((ey * z - ez * y) * nx + (ez * x - ex * z) * ny + (ex * y - ey * x) * nz) / square;
      for (const { inside } of found) for (const i of inside) {
        const px = centers[i * 3] - ax, py = centers[i * 3 + 1] - ay, pz = centers[i * 3 + 2] - az;
        const gap = Math.abs(px * nx + py * ny + pz * nz) / length;
        if (gap >= gaps[i] || facing[i * 3] * nx + facing[i * 3 + 1] * ny + facing[i * 3 + 2] * nz < 0.5 * length) continue;
        const u = along(px, py, pz), v = across(px, py, pz);
        if (u < -0.001 || v < -0.001 || u + v > 1.001) continue;
        gaps[i] = gap;
        for (let k = 0; k < 3; k++) {
          const corner = [0, 1, 2].map((axis) => corners[i * 9 + k * 3 + axis] - points[a * 3 + axis]);
          const s = along(...corner), r = across(...corner);
          for (let axis = 0; axis < 2; axis++) {
            const start = uvs[a * 2 + axis];
            lights[i * 6 + k * 2 + axis] = Math.min(1, Math.max(1e-4, start + (uvs[b * 2 + axis] - start) * s + (uvs[c * 2 + axis] - start) * r));
          }
        }
      }
    }
  }
  return { lights, near, offer };
}

const REFLECTION = { side: 256, levels: 7, peak: 24 };

/** Packs the levels of the cubemap heroes reflect in one gray image, a row per level and a column per face, as src/viewer/heroShading.ts reads them. */
export function packReflection(vtex) {
  const { side, levels, peak } = REFLECTION;
  const width = side * 6, height = side * 2;
  const image = Buffer.alloc(width * height);
  let start = vtex.length;
  for (let level = 0; level < levels; level++) {
    const size = side >> level;
    start -= size * size * 6;
    for (let face = 0; face < 6; face++) {
      const texels = decodeSlice(vtex, start + face * size * size, size, size);
      for (let i = 0; i < size * size; i++) {
        const pixel = (height - (height >> level) + Math.floor(i / size)) * width + face * size + (i % size);
        // The fourth root keeps the darks apart from each other and from the highlights.
        image[pixel] = Math.round(255 * Math.min(1, texels[i * 3 + 1] / peak) ** 0.25);
      }
    }
  }
  return sharp(image, { raw: { width, height, channels: 1 } }).webp({ quality: 90 }).toBuffer();
}

const SKY = 1024;

/** Lays the cubemap of a sky out flat, as three.js looks a direction up in it, and averages its faces (+x, -x, +y, -y, +z, -z). */
export async function packSky(vtex) {
  const start = vtex.length - SKY * SKY * 6;
  const faces = Array.from({ length: 6 }, (_, face) => decodeSlice(vtex, start + face * SKY * SKY, SKY, SKY));
  const width = SKY, height = SKY / 2;
  const image = Buffer.alloc(width * height * 3);
  const toSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
  const texel = (v) => Math.min(SKY - 1, Math.floor((v + 1) * SKY / 2));
  for (let py = 0; py < height; py++) {
    const up = Math.PI * (0.5 - (py + 0.5) / height);
    for (let px = 0; px < width; px++) {
      const around = 2 * Math.PI * ((px + 0.5) / width - 0.5);
      const x = Math.cos(up) * Math.cos(around), y = -Math.cos(up) * Math.sin(around), z = Math.sin(up);
      const [ax, ay, az] = [x, y, z].map(Math.abs);
      const [face, across, down] = ax >= ay && ax >= az ? (x > 0 ? [0, -z / ax, -y / ax] : [1, z / ax, -y / ax])
        : ay >= az ? (y > 0 ? [2, x / ay, z / ay] : [3, x / ay, -z / ay]) : (z > 0 ? [4, x / az, -y / az] : [5, -x / az, -y / az]);
      const from = (texel(down) * SKY + texel(across)) * 3;
      for (let c = 0; c < 3; c++) image[(py * width + px) * 3 + c] = Math.round(255 * toSrgb(Math.min(1, faces[face][from + c])));
    }
  }
  return {
    image: await sharp(image, { raw: { width, height, channels: 3 } }).webp({ quality: 95 }).toBuffer(),
    sides: faces.map((face) => [0, 1, 2].map((c) => face.reduce((sum, v, i) => (i % 3 === c ? sum + v : sum), 0) / (SKY * SKY))),
  };
}
