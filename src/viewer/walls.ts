import * as THREE from 'three';

import { nearestOnSegments } from '../animation/ragdoll.ts';

// About the camera's distance from the hero, in Source units.
const CELL = 192;

export const isFoliage = (name: string) => /^(park_tree_leaves|shrub_medium|ivy_wall_leaves|hideout_winter_fir_leaves|winter_christmas_tree_leaves|ivy_leaf|leaves_garden)(_|$)/.test(name);

/** The triangles in each cell that a surface reaches: those of `keys[i]` start at `starts[i]` in `triangles`. */
interface Cells {
  /** In ascending order. */
  keys: Int32Array;
  starts: Uint32Array;
  triangles: Uint32Array;
}

interface Wall {
  index: ArrayLike<number>;
  position: ArrayLike<number>;
  cells: Cells;
}

/** Walls placed alike. `last` has an entry for each cell, which leads on to those of other walls in it. */
interface Grid {
  matrixWorld: THREE.Matrix4;
  toLocal: THREE.Matrix4;
  walls: Wall[];
  last: Map<number, number>;
  /** For each entry the wall, the cell among those of the wall, and the entry before it, or -1. */
  entries: Int32Array;
}

// Each axis of the bundled map fits in fewer than 1024 cells.
const cellKey = (x: number, y: number, z: number) => (x * 1024 + y) * 1024 + z;

const binned = new WeakMap<THREE.BufferGeometry, Cells>();

function buildCells(geometry: THREE.BufferGeometry) {
  const existing = binned.get(geometry);
  if (existing) return existing;
  const found = new Map<number, number>();
  const counts: number[] = [];
  const pairs: number[] = [];
  const index = geometry.index!.array;
  const position = geometry.attributes.position.array;
  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  for (let i = 0; i < index.length; i += 3) {
    box.makeEmpty();
    for (let k = 0; k < 3; k++) box.expandByPoint(point.fromArray(position, index[i + k] * 3));
    const { x: x0, y: y0, z: z0 } = box.min.divideScalar(CELL).floor();
    const { x: x1, y: y1, z: z1 } = box.max.divideScalar(CELL).floor();
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        for (let z = z0; z <= z1; z++) {
          const key = cellKey(x, y, z);
          let cell = found.get(key);
          if (cell === undefined) found.set(key, cell = counts.push(0) - 1);
          counts[cell]++;
          pairs.push(cell, i);
        }
      }
    }
  }
  const keys = Int32Array.from(found.keys()).sort();
  const starts = new Uint32Array(keys.length + 1);
  const free = new Uint32Array(keys.length);
  keys.forEach((key, i) => {
    const cell = found.get(key)!;
    free[cell] = starts[i];
    starts[i + 1] = starts[i] + counts[cell];
  });
  const triangles = new Uint32Array(pairs.length / 2);
  for (let i = 0; i < pairs.length; i += 2) triangles[free[pairs[i]]++] = pairs[i + 1];
  const cells = { keys, starts, triangles };
  binned.set(geometry, cells);
  return cells;
}

/** The number of a cell, or -1 where the surface does not reach it. */
function cellAt(keys: Int32Array, key: number) {
  let low = 0;
  let high = keys.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (keys[middle] === key) return middle;
    if (keys[middle] < key) low = middle + 1;
    else high = middle - 1;
  }
  return -1;
}

// Ornaments, planters and the like. Larger bodies are buildings, which some abilities do go through.
const PROP_SIZE = 400;
const bodies = new WeakMap<THREE.BufferGeometry, Int32Array>();

/** For each vertex the number of the prop it is part of, less than 0 where that is wide but no taller than a prop, or 0. */
function buildBodies(geometry: THREE.BufferGeometry) {
  const existing = bodies.get(geometry);
  if (existing) return existing;
  const index = geometry.index!.array;
  const position = geometry.attributes.position.array;
  const body = new Int32Array(position.length / 3).map((_, i) => i);
  const root = (i: number) => {
    while (body[i] !== i) i = body[i] = body[body[i]];
    return i;
  };
  for (let i = 0; i < index.length; i += 3) {
    const first = root(index[i]);
    body[root(index[i + 1])] = first;
    body[root(index[i + 2])] = first;
  }
  const low = new Float32Array(position.length).fill(Infinity);
  const high = new Float32Array(position.length).fill(-Infinity);
  for (let i = 0; i < position.length; i++) {
    const k = root(Math.floor(i / 3)) * 3 + i % 3;
    low[k] = Math.min(low[k], position[i]);
    high[k] = Math.max(high[k], position[i]);
  }
  const sized = body.map((_, i) => {
    const k = root(i) * 3;
    if (high[k + 1] - low[k + 1] >= PROP_SIZE) return 0;
    return Math.max(high[k] - low[k], high[k + 2] - low[k + 2]) < PROP_SIZE ? k / 3 + 1 : -k / 3 - 1;
  });
  bodies.set(geometry, sized);
  return sized;
}

/** Looks up a tile's triangles, by place and by prop, ahead of their first use. */
export function indexTile(geometry: THREE.BufferGeometry) {
  buildCells(geometry);
  buildBodies(geometry);
}

/** The solid surfaces among some meshes, for finding where a segment first meets one. */
export function createWalls(map: THREE.Object3D) {
  const grids: Grid[] = [];
  map.updateMatrixWorld(true);
  map.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const { matrixWorld, geometry, material } = object;
    const { index, attributes } = geometry as THREE.BufferGeometry;
    // Leaves and other cut-out cards are not walls.
    if (!index || material.alphaTest || material.transparent) return;
    let grid = grids.find((other) => other.matrixWorld.equals(matrixWorld));
    if (!grid) grids.push(grid = { matrixWorld, toLocal: matrixWorld.clone().invert(), walls: [], last: new Map(), entries: new Int32Array() });
    grid.walls.push({ index: index.array, position: attributes.position.array, cells: buildCells(geometry) });
  });
  for (const grid of grids) {
    const { walls, last } = grid;
    grid.entries = new Int32Array(3 * walls.reduce((sum, { cells }) => sum + cells.keys.length, 0));
    let entry = 0;
    walls.forEach(({ cells: { keys } }, wall) => keys.forEach((key, cell) => {
      grid.entries.set([wall, cell, last.get(key) ?? -1], entry);
      last.set(key, entry);
      entry += 3;
    }));
  }

  const ray = new THREE.Ray();
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const hit = new THREE.Vector3();
  // For each axis: the cell the ray is in, the way it goes, and the distances to its next cell and between cells.
  const cell = [0, 0, 0];
  const step = [0, 0, 0];
  const next = [0, 0, 0];
  const width = [0, 0, 0];

  /** Distance along `direction` (normalized, in the scene) from `from` to the first wall, at most `far`. */
  return (from: THREE.Vector3, direction: THREE.Vector3, far: number) => {
    let nearest = far;
    for (const { toLocal, walls, last, entries } of grids) {
      // Map meshes are not scaled, so distances are the same in their own space.
      ray.origin.copy(from).applyMatrix4(toLocal);
      ray.direction.copy(direction).transformDirection(toLocal);
      for (let k = 0; k < 3; k++) {
        const start = ray.origin.getComponent(k) / CELL;
        const slope = ray.direction.getComponent(k);
        cell[k] = Math.floor(start);
        step[k] = Math.sign(slope);
        width[k] = CELL / Math.abs(slope);
        next[k] = slope ? (slope > 0 ? cell[k] + 1 - start : start - cell[k]) * width[k] : Infinity;
      }
      for (let entered = 0; entered <= nearest;) {
        for (let entry = last.get(cellKey(cell[0], cell[1], cell[2])) ?? -1; entry >= 0; entry = entries[entry + 2]) {
          const { index, position, cells: { starts, triangles } } = walls[entries[entry]];
          const place = entries[entry + 1];
          for (let k = starts[place]; k < starts[place + 1]; k++) {
            const i = triangles[k];
            a.fromArray(position, index[i] * 3);
            b.fromArray(position, index[i + 1] * 3);
            c.fromArray(position, index[i + 2] * 3);
            if (!ray.intersectTriangle(a, b, c, false, hit)) continue;
            nearest = Math.min(nearest, hit.distanceTo(ray.origin));
          }
        }
        const k = next[0] <= next[1] ? (next[0] <= next[2] ? 0 : 2) : next[1] <= next[2] ? 1 : 2;
        entered = next[k];
        next[k] += width[k];
        cell[k] += step[k];
      }
    }
    return nearest;
  };
}

/** How far inside of a wall the end of a limb is still moved out of it. */
const SUNK = 8;

/**
 * Collision of the map, in tiles in the scene. `around` looks up what is in a small box, for the other functions to
 * work on until it is called again.
 */
export function createSolid(tiles: THREE.BufferGeometry[]) {
  for (const geometry of tiles) if (!geometry.boundingBox) geometry.computeBoundingBox();
  // A corner and the two edges from it for every triangle in the box, and the prop it is part of.
  const found: number[] = [];
  const owners: number[] = [];
  const normals: number[] = [];
  const gone = new Set<number>();
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const way = new THREE.Box3();
  const triangle = new THREE.Triangle();
  const nearest = new THREE.Vector3();

  /** Returns whether anything is in the box. With `left`, looks up only the props that `walk` left out. */
  function around(box: THREE.Box3, left = false) {
    found.length = owners.length = normals.length = 0;
    if (left && !gone.size) return false;
    for (let tile = 0; tile < tiles.length; tile++) {
      const geometry = tiles[tile];
      if (!geometry.boundingBox!.intersectsBox(box)) continue;
      const { keys, starts, triangles } = buildCells(geometry);
      const body = buildBodies(geometry);
      const index = geometry.index!.array;
      const position = geometry.attributes.position.array;
      const { x: x0, y: y0, z: z0 } = a.copy(box.min).divideScalar(CELL).floor();
      const { x: x1, y: y1, z: z1 } = b.copy(box.max).divideScalar(CELL).floor();
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          for (let z = z0; z <= z1; z++) {
            const cell = cellAt(keys, cellKey(x, y, z));
            if (cell < 0) continue;
            for (let k = starts[cell]; k < starts[cell + 1]; k++) {
              const i = triangles[k];
              const prop = body[index[i]];
              const owner = prop * tiles.length + Math.sign(prop) * tile;
              if (gone.has(owner) !== left) continue;
              a.fromArray(position, index[i] * 3);
              b.fromArray(position, index[i + 1] * 3);
              c.fromArray(position, index[i + 2] * 3);
              if (Math.max(a.x, b.x, c.x) < box.min.x || Math.min(a.x, b.x, c.x) > box.max.x
                || Math.max(a.y, b.y, c.y) < box.min.y || Math.min(a.y, b.y, c.y) > box.max.y
                || Math.max(a.z, b.z, c.z) < box.min.z || Math.min(a.z, b.z, c.z) > box.max.z) continue;
              found.push(a.x, a.y, a.z, b.x - a.x, b.y - a.y, b.z - a.z, c.x - a.x, c.y - a.y, c.z - a.z);
              owners.push(owner);
            }
          }
        }
      }
    }
    return found.length > 0;
  }

  /** How far a ray gets before it meets the triangle at `i` in `found`. */
  function meets(i: number, from: THREE.Vector3, { x, y, z }: THREE.Vector3) {
    const e1x = found[i + 3], e1y = found[i + 4], e1z = found[i + 5];
    const e2x = found[i + 6], e2y = found[i + 7], e2z = found[i + 8];
    const px = y * e2z - z * e2y, py = z * e2x - x * e2z, pz = x * e2y - y * e2x;
    const scale = 1 / (e1x * px + e1y * py + e1z * pz);
    const tx = from.x - found[i], ty = from.y - found[i + 1], tz = from.z - found[i + 2];
    const u = (tx * px + ty * py + tz * pz) * scale;
    // Also leaves out triangles that the ray runs along, where `scale` is infinite.
    if (!(u >= 0 && u <= 1)) return Infinity;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (x * qx + y * qy + z * qz) * scale;
    if (!(v >= 0 && u + v <= 1)) return Infinity;
    const distance = (e2x * qx + e2y * qy + e2z * qz) * scale;
    return distance >= 0 ? distance : Infinity;
  }

  function findNormals() {
    for (let i = 0; i < found.length; i += 9) {
      a.fromArray(found, i + 3).cross(b.fromArray(found, i + 6)).normalize();
      normals.push(a.x, a.y, a.z);
    }
  }

  /** Whether a point over the triangle at `i` in `found` is within its sides. */
  function over(i: number, x: number, y: number, z: number, n: number) {
    const nx = normals[n], ny = normals[n + 1], nz = normals[n + 2];
    // Triangles without a surface have no normal either.
    if (!nx && !ny && !nz) return false;
    const e1x = found[i + 3], e1y = found[i + 4], e1z = found[i + 5];
    const e2x = found[i + 6], e2y = found[i + 7], e2z = found[i + 8];
    x -= found[i];
    y -= found[i + 1];
    z -= found[i + 2];
    const side = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) =>
      nx * (ay * bz - az * by) + ny * (az * bx - ax * bz) + nz * (ax * by - ay * bx);
    return side(e1x, e1y, e1z, x, y, z) >= 0 && side(x, y, z, e2x, e2y, e2z) >= 0
      && side(e2x - e1x, e2y - e1y, e2z - e1z, x - e1x, y - e1y, z - e1z) >= 0;
  }

  return {
    around,

    /** See `Ground`. A capsule rests on its ends, and where it lies across an edge. */
    rests(from: THREE.Vector3, to: THREE.Vector3, radius: number, reach: number, out: number[]) {
      if (normals.length * 3 !== found.length) findNormals();
      const first = out.length;
      const far = radius + reach;
      const x0 = Math.min(from.x, to.x) - far, y0 = Math.min(from.y, to.y) - far, z0 = Math.min(from.z, to.z) - far;
      const x1 = Math.max(from.x, to.x) + far, y1 = Math.max(from.y, to.y) + far, z1 = Math.max(from.z, to.z) + far;
      const near = (i: number) => {
        const x = found[i], y = found[i + 1], z = found[i + 2];
        const ax = found[i + 3], ay = found[i + 4], az = found[i + 5], bx = found[i + 6], by = found[i + 7], bz = found[i + 8];
        return x + Math.max(0, ax, bx) >= x0 && x + Math.min(0, ax, bx) <= x1 && y + Math.max(0, ay, by) >= y0 && y + Math.min(0, ay, by) <= y1
          && z + Math.max(0, az, bz) >= z0 && z + Math.min(0, az, bz) <= z1;
      };
      const add = (x: number, y: number, z: number, nx: number, ny: number, nz: number, gap: number) => {
        for (let k = first; k < out.length; k += 7) {
          if (out[k + 3] * nx + out[k + 4] * ny + out[k + 5] * nz > 0.99 && (out[k] - x) ** 2 + (out[k + 1] - y) ** 2 + (out[k + 2] - z) ** 2 < 1) return;
        }
        out.push(x, y, z, nx, ny, nz, gap);
      };
      const ends = from.equals(to) ? 1 : 2;
      let middle = first;
      for (let e = 0; e < ends; e++) {
        const { x, y, z } = e ? to : from;
        if (e) middle = out.length;
        for (let i = 0; i < found.length; i += 9) {
          if (!near(i)) continue;
          const n = i / 3;
          const nx = normals[n], ny = normals[n + 1], nz = normals[n + 2];
          const height = (x - found[i]) * nx + (y - found[i + 1]) * ny + (z - found[i + 2]) * nz;
          if (height > far || height < -radius - SUNK || !over(i, x, y, z, n)) continue;
          add(x - nx * height, y - ny * height, z - nz * height, nx, ny, nz, height - radius);
        }
        // Limbs inside of a wall come out of its nearest side, and those on a thin one stay on theirs.
        for (let k = e ? middle : first; k < out.length; k += 7) {
          const depth = -out[k + 6] - radius;
          if (depth <= 0) continue;
          for (let j = e ? middle : first; j < out.length; j += 7) {
            if (Math.abs(out[j + 6] + radius) >= depth || out[j + 3] * out[k + 3] + out[j + 4] * out[k + 4] + out[j + 5] * out[k + 5] > -0.5) continue;
            out.splice(k, 7);
            k -= 7;
            break;
          }
        }
      }
      if (!radius) return;
      const last = out.length;
      const ux = to.x - from.x, uy = to.y - from.y, uz = to.z - from.z;
      for (let i = 0; i < found.length; i += 9) {
        if (!near(i)) continue;
        const n = i / 3;
        for (let e = 0; e < 3; e++) {
          const p = e === 2 ? 3 : 0, q = e === 0 ? 3 : 6;
          const px = found[i] + (p ? found[i + 3] : 0), py = found[i + 1] + (p ? found[i + 4] : 0), pz = found[i + 2] + (p ? found[i + 5] : 0);
          const vx = found[i + q] - (p ? found[i + 3] : 0), vy = found[i + q + 1] - (p ? found[i + 4] : 0), vz = found[i + q + 2] - (p ? found[i + 5] : 0);
          const { s, t, x, y, z } = nearestOnSegments(from.x, from.y, from.z, ux, uy, uz, px, py, pz, vx, vy, vz);
          const distance = Math.hypot(x, y, z);
          if (distance > far || distance < 0.01 || x * normals[n] + y * normals[n + 1] + z * normals[n + 2] < -0.01) continue;
          const ex = px + vx * t, ey = py + vy * t, ez = pz + vz * t;
          // An end that is over a surface meets no edges within that surface or below it.
          let covered = false;
          if (s < 0.02 || s > 0.98) {
            for (let k = s < 0.5 || ends === 1 ? first : middle; k < (s < 0.5 && ends === 2 ? middle : last); k += 7) {
              if ((ex - out[k]) * out[k + 3] + (ey - out[k + 1]) * out[k + 4] + (ez - out[k + 2]) * out[k + 5] < 0.5) covered = true;
            }
          }
          if (!covered) add(ex, ey, ez, x / distance, y / distance, z / distance, distance - radius);
        }
      }
    },

    /** The distance a ray gets along `direction` (normalized), at most `far`. Sets `normal` to that of the surface, or to 0. */
    trace(from: THREE.Vector3, direction: THREE.Vector3, far: number, normal?: THREE.Vector3) {
      let hit = -1;
      for (let i = 0; i < found.length; i += 9) {
        const distance = meets(i, from, direction);
        if (distance < far) {
          far = distance;
          hit = i;
        }
      }
      if (normal && hit < 0) normal.set(0, 0, 0);
      else normal?.fromArray(found, hit + 3).cross(c.fromArray(found, hit + 6)).normalize();
      return far;
    },

    /** Whether a ball reaches into anything. */
    touches(center: THREE.Vector3, radius: number) {
      for (let i = 0; i < found.length; i += 9) {
        triangle.a.fromArray(found, i);
        triangle.b.fromArray(found, i + 3).add(triangle.a);
        triangle.c.fromArray(found, i + 6).add(triangle.a);
        if (triangle.closestPointToPoint(center, nearest).distanceToSquared(center) < radius * radius) return true;
      }
      return false;
    },

    /**
     * Leaves out the props that a player walked through on the way between two points, and floors that they fell through:
     * the recorded map did not have them.
     */
    walk(from: THREE.Vector3, to: THREE.Vector3) {
      if (!around(way.makeEmpty().expandByPoint(from).expandByPoint(to))) return;
      const step = to.clone().sub(from);
      const falls = Math.abs(step.y) > Math.hypot(step.x, step.z);
      for (let i = 0; i < found.length; i += 9) {
        const owner = owners[i / 9];
        // Distances are in steps.
        if ((falls ? owner : owner > 0) && meets(i, from, step) <= 1) gone.add(owner);
      }
    },
  };
}

const aboveFeet = new THREE.Vector3();
const down = new THREE.Vector3(0, -1, 0);

/** Height in model meters. Interpolate on a fixed grid so a curb doesn't lift a foot in one tick. */
export function footGround(model: THREE.Object3D, trace: ReturnType<typeof createWalls>) {
  model.updateWorldMatrix(true, false);
  const matrix = model.matrixWorld;
  const scale = aboveFeet.setFromMatrixColumn(matrix, 1).length();
  const step = 14, rise = 22, reach = 31;
  const at = (x: number, z: number) => {
    const height = reach - trace(aboveFeet.set(x, matrix.elements[13] + reach, z), down, reach);
    // Fade out high props instead of snapping to their tops when the hero steps past.
    return Math.min(height, rise) * (1 - THREE.MathUtils.smoothstep(height, 26, reach));
  };
  const sample = (u: number, v: number, width: number) => {
    const left = Math.floor(u / width) * width, back = Math.floor(v / width) * width;
    const across = (u - left) / width;
    const a = THREE.MathUtils.lerp(at(left, back), at(left + width, back), across);
    const b = THREE.MathUtils.lerp(at(left, back + width), at(left + width, back + width), across);
    return THREE.MathUtils.lerp(a, b, (v - back) / width);
  };
  return (x: number, z: number) => {
    const { x: u, z: v } = aboveFeet.set(x, 0, z).applyMatrix4(matrix);
    const height = sample(u, v, step);
    // Confirm large rises closer to the boot so a neighboring ledge cannot lift it.
    return (height > 1 ? Math.min(height, sample(u, v, step / 2) + 1) : height) / scale;
  };
}

const orbitRay = new THREE.Vector3();

export function orbitBlocked(walls: ReturnType<typeof createWalls> | null, props: ReturnType<typeof createWalls> | null,
  eye: THREE.Vector3, target: THREE.Vector3, radius: number) {
  if (!walls) return true;
  for (const lift of [0, -0.3, 0.17]) {
    orbitRay.subVectors(target, eye).y += lift * radius;
    const length = orbitRay.length();
    // Match the near side of the hero kept by orbitCutaway.
    const far = length - 16;
    if (far <= 0) continue;
    orbitRay.divideScalar(length);
    if (walls(eye, orbitRay, far) < far || (props && props(eye, orbitRay, far) < far)) return true;
  }
  return false;
}

export function orbitClearance(trace: ReturnType<typeof createWalls> | null, feet: THREE.Vector3, radius: number) {
  if (!trace || radius <= 0) return 0;
  // Start above the feet so a slightly sunken landing sample still hits the floor.
  aboveFeet.copy(feet).y += 8;
  return Math.max(0, trace(aboveFeet, down, radius * 1.2 + 8) - 8);
}
