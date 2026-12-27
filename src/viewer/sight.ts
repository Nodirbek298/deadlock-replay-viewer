import * as THREE from 'three';

import { loadAsset, RANK } from './assets.ts';

const SPLIT = 255;

/** What the game works out ahead for its map: which regions of the air can be seen from which. */
export type Sight = ReturnType<typeof readSight>;

/**
 * Reads what scripts/export-assets.mjs keeps of world_visibility.vvis_c, in Source coordinates: a tree of cubes, each
 * split into eight or a leaf with its regions, and which 4 x 4 x 4th of the leaf belongs to each region.
 */
export function readSight(file: ArrayBuffer) {
  const [nodeCount, regionCount, maskCount, clusterCount, x, y, z, size, oddCount] = new Int32Array(file, 0, 9);
  let at = 36;
  const part = <T>(Type: new (file: ArrayBuffer, at: number, length: number) => T, length: number, bytes: number) => {
    const from = at;
    at += length * bytes;
    return new Type(file, from, length);
  };
  const masks = part(Uint32Array, maskCount * 2, 4);
  const clusterOf = part(Uint16Array, regionCount, 2), maskOf = part(Uint16Array, regionCount, 2);
  const odd = part(Uint16Array, oddCount, 2);
  const rowBytes = clusterCount / 8;
  const rows = new Uint8Array(clusterCount * rowBytes), back = part(Uint8Array, clusterCount, 1);
  // Each row up to its own cluster is as an earlier one but for some bits. The rows before it take their bit for that cluster from it.
  for (let i = 0; i < clusterCount; i++) {
    const changes = part(Uint8Array, (i >> 3) + 1, 1), row = i * rowBytes, like = row - back[i] * rowBytes;
    for (let k = 0; k < changes.length; k++) rows[row + k] = rows[like + k] ^ changes[k];
    for (let k = 0; k < changes.length; k++) {
      for (let left = rows[row + k]; left; left &= left - 1) rows[(k * 8 + 31 - Math.clz32(left & -left)) * rowBytes + (i >> 3)] |= 1 << (i & 7);
    }
  }
  // Which of two sees the other, where only one does.
  for (let i = 0; i < oddCount; i += 2) rows[odd[i] * rowBytes + (odd[i + 1] >> 3)] ^= 1 << (odd[i + 1] & 7);
  const kinds = part(Uint8Array, nodeCount, 1);
  // Just after a deploy the file can still be the one before it.
  if (at !== file.byteLength) throw new Error('sight.bin is laid out differently.');
  // The first of the eight cubes in each cube that is split, or the first region of each leaf.
  const first = new Uint32Array(nodeCount);
  for (let i = 0, cube = 1, region = 0; i < nodeCount; i++) {
    first[i] = kinds[i] === SPLIT ? cube : region;
    if (kinds[i] === SPLIT) cube += 8;
    else region += kinds[i];
  }

  const low = new THREE.Vector3(), high = new THREE.Vector3();
  /** Whether `test` holds for a cluster that reaches into the box from `low` to `high`. */
  function some(test: (cluster: number) => boolean, node = 0, x0 = x, y0 = y, z0 = z, side = size): boolean {
    if (x0 > high.x || y0 > high.y || z0 > high.z || x0 + side < low.x || y0 + side < low.y || z0 + side < low.z) return false;
    const from = first[node];
    if (kinds[node] !== SPLIT) {
      const cell = side / 4;
      // A bit for each 4th that the box reaches into, along x, then y, then z.
      let along = 0, plane = 0, lower = 0, upper = 0;
      for (let k = 0; k < 4; k++) if (x0 + k * cell <= high.x && x0 + k * cell + cell >= low.x) along |= 1 << k;
      for (let k = 0; k < 4; k++) if (y0 + k * cell <= high.y && y0 + k * cell + cell >= low.y) plane |= along << 4 * k;
      for (let k = 0; k < 4; k++) {
        if (!(z0 + k * cell <= high.z && z0 + k * cell + cell >= low.z)) continue;
        if (k < 2) lower |= plane << 16 * k;
        else upper |= plane << 16 * (k - 2);
      }
      for (let i = from; i < from + kinds[node]; i++) {
        const mask = maskOf[i] * 2;
        if ((masks[mask] & lower | masks[mask + 1] & upper) && test(clusterOf[i])) return true;
      }
      return false;
    }
    const half = side / 2;
    for (let i = 0; i < 8; i++) {
      if (some(test, from + i, x0 + (i & 1 ? half : 0), y0 + (i & 2 ? half : 0), z0 + (i & 4 ? half : 0), half)) return true;
    }
    return false;
  }

  const row = new Uint8Array(rowBytes).fill(255);
  const inRow = (cluster: number) => (row[cluster >> 3] >> (cluster & 7) & 1) === 1;
  const stood = new Set<number>();
  let stands = 'open', met = false;
  const stand = (cluster: number) => { stood.add(cluster); met = true; return false; };
  const isSeen = (cluster: number) => { met = true; return inRow(cluster); };
  const around = (point: THREE.Vector3, reach: number) => {
    low.copy(point).subScalar(reach);
    high.copy(point).addScalar(reach);
  };

  return {
    /** The clusters that reach into a box, in rising order. */
    clustersIn(box: THREE.Box3) {
      low.copy(box.min);
      high.copy(box.max);
      const found = new Set<number>();
      some((cluster) => { found.add(cluster); return false; });
      return Uint16Array.from(found).sort();
    },

    /** Looks out from all of these points at once. Returns whether that shows something else than before. */
    lookFrom(points: THREE.Vector3[], reach: number) {
      stood.clear();
      let open = !points.length;
      for (const point of points) {
        around(point, reach);
        met = false;
        some(stand);
        // Inside something solid it knows of nothing.
        open ||= !met;
      }
      const key = open ? 'open' : [...stood].sort((a, b) => a - b).join();
      if (key === stands) return false;
      stands = key;
      row.fill(open ? 255 : 0);
      if (!open) for (const cluster of stood) for (let i = 0; i < rowBytes; i++) row[i] |= rows[cluster * rowBytes + i];
      return true;
    },

    /** Whether any of these clusters is seen. */
    shows(clusters: Uint16Array) {
      for (let i = 0; i < clusters.length; i++) if (inRow(clusters[i])) return true;
      // What touches no air the game knows of.
      return !clusters.length;
    },

    /** Whether something this far around a point can be seen. */
    reaches(point: THREE.Vector3, radius: number) {
      if (stands === 'open') return true;
      around(point, radius);
      met = false;
      return some(isSeen) || !met;
    },
  };
}

/** Null where the file cannot be read, and then nothing is taken to be hidden. */
export async function loadSight() {
  try {
    const { body } = new Response(await loadAsset('game/sight.bin', undefined, RANK.opening));
    return readSight(await new Response(body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  } catch {
    return null;
  }
}
