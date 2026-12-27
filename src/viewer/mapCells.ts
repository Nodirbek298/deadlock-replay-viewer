import * as THREE from 'three';

import type { Sight } from './sight.ts';

/** Side of the cubes the map is sorted into, in Source units. Triangles too long for one go into cubes 2, 4 or more times as wide. */
const CELL = 1000;
const WIDEST = 5;
/** Up to this many indices are sooner drawn unseen than skipped with one more draw. */
const GAP = 3000;
/** How far from the camera and the point it looks past the game's table of what is in sight is read. */
const REACH = 8;
/** How far a surface may lie from the air it is seen through. */
const SKIN = 8;

interface Cell { index: number; box: THREE.Box3; clusters?: Uint16Array; seen: boolean }
export interface Sorted {
  mesh: THREE.Mesh;
  /** The numbers of the cells it has triangles in, and where in its index those of each begin. */
  cells: Uint32Array;
  starts: Uint32Array;
  /** Whether three.js draws it only once. */
  once: boolean;
  /** What is drawn of it: the count of indices of each stretch and its offset in bytes. */
  counts: Int32Array;
  offsets: Int32Array;
  stretches: number;
  type: number;
  /** Whether it is drawn without three.js. */
  taken: boolean;
}

/** Where something was when it was last looked for, and whether it was seen. */
export interface Glimpse { look: number; at: THREE.Sphere; seen: boolean }

/**
 * The map has one mesh per material, most spanning the whole map. Its triangles are sorted by place, so that a single
 * call draws just those in view.
 */
export function createMapCells() {
  const cells = new Map<number, Cell>();
  const sorted: Sorted[] = [];
  let sight: Sight | null = null;
  let fresh = false;
  /** Goes up whenever other parts of the map are in sight. */
  let look = 0;
  /** Which cells are in view, by their numbers. 2 is for not known yet. */
  let shown = new Uint8Array(0);
  const point = new THREE.Vector3();
  const frustum = new THREE.Frustum(), projection = new THREE.Matrix4(), toSource = new THREE.Matrix4();
  const from = new THREE.Vector3(), past = new THREE.Vector3(), sphere = new THREE.Vector3();

  /** Leaves everything but the cells that are shown out of the meshes. */
  function trim() {
    for (const part of sorted) {
      const { mesh: { geometry }, cells, starts, counts, offsets } = part;
      const { BYTES_PER_ELEMENT: bytes } = geometry.index!.array;
      let stretches = 0, end = -1;
      for (let i = 0; i < cells.length; i++) {
        if (!shown[cells[i]]) continue;
        if (stretches && starts[i] - end <= GAP) counts[stretches - 1] += starts[i + 1] - end;
        else {
          offsets[stretches] = starts[i] * bytes;
          counts[stretches++] = starts[i + 1] - starts[i];
        }
        end = starts[i + 1];
      }
      part.stretches = stretches;
      if (!stretches) continue;
      const start = offsets[0] / bytes;
      geometry.setDrawRange(start, part.once ? counts[0] : end - start);
    }
  }

  return {
    /** Sorts a mesh's triangles by cell. It is to be placed already. */
    add(mesh: THREE.Mesh) {
      const { geometry, matrixWorld } = mesh;
      const { index, attributes: { position } } = geometry;
      const material = mesh.material as THREE.Material;
      geometry.computeBoundingSphere();
      if (!index) return;
      const { array } = index, moved = !matrixWorld.equals(new THREE.Matrix4());
      const points = position.array;
      const local = new Map<number, number>();
      const boxes: THREE.Box3[] = [], keys: number[] = [], totals: number[] = [];
      const cellOf = new Uint32Array(array.length / 3);
      const p = [0, 0, 0, 0, 0, 0, 0, 0, 0], low = [0, 0, 0], high = [0, 0, 0];
      for (let i = 0, last = -1, at = 0; i < cellOf.length; i++) {
        for (let k = 0; k < 3; k++) {
          const v = array[i * 3 + k] * 3;
          if (moved) point.fromArray(points, v).applyMatrix4(matrixWorld).toArray(p, k * 3);
          else for (let q = 0; q < 3; q++) p[k * 3 + q] = points[v + q];
        }
        let extent = 0;
        for (let q = 0; q < 3; q++) {
          low[q] = Math.min(p[q], p[q + 3], p[q + 6]);
          high[q] = Math.max(p[q], p[q + 3], p[q + 6]);
          extent = Math.max(extent, high[q] - low[q]);
        }
        let level = 0;
        while (level < WIDEST && extent > CELL * 2 ** level) level++;
        let key = level;
        for (let q = 0; q < 3; q++) key = key * 256 + Math.floor((low[q] + high[q]) / 2 / (CELL * 2 ** level)) + 128;
        if (key !== last) {
          last = key;
          at = local.get(key) ?? -1;
          if (at < 0) {
            local.set(key, at = keys.length);
            keys.push(key);
            totals.push(0);
            boxes.push(new THREE.Box3());
          }
        }
        cellOf[i] = at;
        totals[at] += 3;
        const { min, max } = boxes[at];
        min.set(Math.min(min.x, low[0]), Math.min(min.y, low[1]), Math.min(min.z, low[2]));
        max.set(Math.max(max.x, high[0]), Math.max(max.y, high[1]), Math.max(max.z, high[2]));
      }
      // By their keys, so that neighbors are next to each other and often go in one stretch.
      const order = keys.map((_, i) => i).sort((a, b) => keys[a] - keys[b]);
      const starts = new Uint32Array(keys.length + 1), next = new Uint32Array(keys.length);
      order.forEach((from, to) => { starts[to + 1] = starts[to] + totals[from]; });
      order.forEach((from, to) => { next[from] = starts[to]; });
      const triangles = array.slice();
      for (let i = 0; i < cellOf.length; i++) {
        const to = next[cellOf[i]];
        for (let k = 0; k < 3; k++) triangles[to + k] = array[i * 3 + k];
        next[cellOf[i]] += 3;
      }
      array.set(triangles);
      const own = order.map((i) => {
        let cell = cells.get(keys[i]);
        if (!cell) cells.set(keys[i], cell = { index: cells.size, box: new THREE.Box3(), seen: true });
        cell.box.union(boxes[i]);
        cell.clusters = undefined;
        return cell.index;
      });
      fresh = true;
      shown = new Uint8Array(cells.size).fill(2);
      const type = array.BYTES_PER_ELEMENT === 4 ? 5125 : 5123;
      const part: Sorted = {
        mesh, cells: Uint32Array.from(own), starts, type, taken: false,
        once: !material.transparent || material.side !== THREE.DoubleSide || material.forceSinglePass,
        counts: new Int32Array(own.length), offsets: new Int32Array(own.length), stretches: 0,
      };
      sorted.push(part);
      mesh.frustumCulled = false;
      // All that three.js set up for the first stretch still is.
      mesh.onAfterRender = (renderer) => {
        const { stretches, counts, offsets } = part, more = stretches - 1;
        if (!part.once || more < 1) return;
        const gl = renderer.getContext();
        const multi = renderer.extensions.get('WEBGL_multi_draw') as WEBGL_multi_draw | null;
        if (multi) multi.multiDrawElementsWEBGL(gl.TRIANGLES, counts, 1, type, offsets, 1, more);
        else for (let i = 1; i <= more; i++) gl.drawElements(gl.TRIANGLES, counts[i], type, offsets[i]);
      };
      return part;
    },

    setSight(table: Sight | null) {
      sight = table;
      fresh = true;
    },

    /** Leaves out what the camera does not see. With `eye`, a point it looks past, also what the game takes to be hidden from both. */
    cull(camera: THREE.Camera, world: THREE.Matrix4, eye?: THREE.Vector3) {
      projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(world);
      frustum.setFromProjectionMatrix(projection);
      toSource.copy(world).invert();
      from.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(toSource);
      if (sight) {
        const changed = sight.lookFrom(eye ? [from, past.copy(eye).applyMatrix4(toSource)] : [], REACH);
        if (changed || fresh) {
          for (const cell of cells.values()) cell.seen = sight.shows(cell.clusters ??= sight.clustersIn(cell.box.clone().expandByScalar(SKIN)));
          fresh = false;
          look++;
        }
      }
      let changed = false;
      for (const { index, seen, box } of cells.values()) {
        const now = Number(seen && frustum.intersectsBox(box));
        if (shown[index] === now) continue;
        shown[index] = now;
        changed = true;
      }
      if (changed) trim();
      for (const { mesh, stretches, taken } of sorted) mesh.visible = stretches > 0 && !taken;
    },

    /** Whether something in the scene can be seen from where `cull` last looked. With `last`, only looks for what has moved since. */
    sees(thing: THREE.Sphere, last?: Glimpse) {
      if (!sight) return true;
      if (last?.look === look && last.at.equals(thing)) return last.seen;
      const seen = sight.reaches(sphere.copy(thing.center).applyMatrix4(toSource), thing.radius);
      if (last) {
        last.look = look;
        last.at.copy(thing);
        last.seen = seen;
      }
      return seen;
    },
  };
}

export type MapCells = ReturnType<typeof createMapCells>;
