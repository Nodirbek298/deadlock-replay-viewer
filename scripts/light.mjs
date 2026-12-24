import sharp from 'sharp';

import { decodeSlice } from './bc6h.mjs';

// The grid of light the game bakes into the map's air, and the part of it around the streets.
const [WIDTH, HEIGHT, DEPTH] = [428, 512, 144];
const FROM = [0, 79, 21];
const CELLS = [367, 407, 70];
const [COLUMNS, ROWS] = [11, 7];

/** Packs the slices of a map's fog_irradiance_volume in one image, as src/viewer/lighting.ts reads them. */
export async function packLight(vtex) {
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

  const width = w * COLUMNS, height = h * ROWS;
  const image = Buffer.alloc(width * height * 3);
  for (let k = 0; k < lit.length; k++) {
    const x = k % w, y = Math.floor(k / w) % h, z = Math.floor(k / (w * h));
    const pixel = ((Math.floor(z / COLUMNS) * h + y) * width + (z % COLUMNS) * w + x) * 3;
    for (let c = 0; c < 3; c++) image[pixel + c] = Math.min(255, Math.round(255 * Math.sqrt(light[k * 3 + c])));
  }
  return sharp(image, { raw: { width, height, channels: 3 } }).webp({ quality: 90, smartSubsample: true }).toBuffer();
}
