import * as THREE from 'three';

// About the camera's distance from the hero, in Source units.
const CELL = 192;

const isFoliage = (name: string) => /^(park_tree_leaves|shrub_medium|ivy_wall_leaves|hideout_winter_fir_leaves|winter_christmas_tree_leaves|ivy_leaf|leaves_garden)(_|$)/.test(name);

const isProp = (name: string) => name === 'simple_prop_painted_01a' || name === 'simple_metal_a';
export const fadesNearCamera = (name: string) => isFoliage(name) || isProp(name);

interface Wall {
  prop: boolean;
  foliage: boolean;
  mesh: THREE.Mesh;
  /** The mesh's bounds in the scene. */
  bounds: THREE.Sphere;
  toLocal: THREE.Matrix4;
  cells: Map<number, number[]>;
}

// Each axis of the bundled map fits in fewer than 1024 cells.
const cellKey = (x: number, y: number, z: number) => (x * 1024 + y) * 1024 + z;

const grids = new WeakMap<THREE.BufferGeometry, Map<number, number[]>>();

function buildCells({ geometry }: THREE.Mesh) {
  const existing = grids.get(geometry);
  if (existing) return existing;
  const cells = new Map<number, number[]>();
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
          let list = cells.get(key);
          if (!list) cells.set(key, (list = []));
          list.push(i);
        }
      }
    }
  }
  grids.set(geometry, cells);
  return cells;
}

/** The map's solid surfaces, for finding where a short segment first meets one. */
export function createWalls(map: THREE.Object3D) {
  const walls: Wall[] = [];
  map.updateMatrixWorld(true);
  map.traverse((object) => {
    // Leaves and other cut-out cards are not walls.
    if (!(object instanceof THREE.Mesh) || !object.geometry.index) return;
    const material = object.material as THREE.Material;
    if (material.alphaTest || !material.depthWrite) return;
    if (!object.geometry.boundingSphere) object.geometry.computeBoundingSphere();
    walls.push({
      prop: isProp(material.name),
      foliage: isFoliage(material.name),
      mesh: object,
      bounds: object.geometry.boundingSphere!.clone().applyMatrix4(object.matrixWorld),
      toLocal: object.matrixWorld.clone().invert(),
      cells: buildCells(object),
    });
  });

  const sceneRay = new THREE.Ray();
  const ray = new THREE.Ray();
  const end = new THREE.Vector3();
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const hit = new THREE.Vector3();

  /** Distance along `direction` (normalized, in the scene) from `from` to the first wall, at most `far`. */
  return (from: THREE.Vector3, direction: THREE.Vector3, far: number, propClearance = 0) => {
    sceneRay.set(from, direction);
    let nearest = far;
    for (const wall of walls) {
      if (propClearance && wall.foliage) continue;
      if (wall.bounds.distanceToPoint(from) > nearest || !sceneRay.intersectsSphere(wall.bounds)) continue;
      // Map meshes are not scaled, so distances are the same in their own space.
      ray.origin.copy(from).applyMatrix4(wall.toLocal);
      ray.direction.copy(direction).transformDirection(wall.toLocal);
      end.copy(ray.direction).multiplyScalar(nearest).add(ray.origin);
      const index = wall.mesh.geometry.index!.array;
      const position = wall.mesh.geometry.attributes.position.array;
      const [x0, x1] = [Math.floor(Math.min(ray.origin.x, end.x) / CELL), Math.floor(Math.max(ray.origin.x, end.x) / CELL)];
      const [y0, y1] = [Math.floor(Math.min(ray.origin.y, end.y) / CELL), Math.floor(Math.max(ray.origin.y, end.y) / CELL)];
      const [z0, z1] = [Math.floor(Math.min(ray.origin.z, end.z) / CELL), Math.floor(Math.max(ray.origin.z, end.z) / CELL)];
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          for (let z = z0; z <= z1; z++) {
            for (const i of wall.cells.get(cellKey(x, y, z)) ?? []) {
              a.fromArray(position, index[i] * 3);
              b.fromArray(position, index[i + 1] * 3);
              c.fromArray(position, index[i + 2] * 3);
              if (!ray.intersectTriangle(a, b, c, false, hit)) continue;
              const distance = hit.distanceTo(ray.origin);
              nearest = Math.min(nearest, wall.prop ? Math.max(distance, propClearance) : distance);
            }
          }
        }
      }
    }
    return nearest;
  };
}

const aboveFeet = new THREE.Vector3();
const down = new THREE.Vector3(0, -1, 0);

export function orbitClearance(trace: ReturnType<typeof createWalls> | null, feet: THREE.Vector3, radius: number) {
  if (!trace || radius <= 0) return 0;
  // Start above the feet so a slightly sunken landing sample still hits the floor.
  aboveFeet.copy(feet).y += 8;
  return Math.max(0, trace(aboveFeet, down, radius * 1.2 + 8) - 8);
}

const WALL_MARGIN = 16;
const halfView = new THREE.Vector2();
const right = new THREE.Vector3();
const up = new THREE.Vector3();
const corner = new THREE.Vector3();

export function shoulderDistance(trace: ReturnType<typeof createWalls> | null, eye: THREE.Vector3,
  direction: THREE.Vector3, distance: number, camera: THREE.PerspectiveCamera) {
  if (!trace) return distance;
  // Trace past the desired position so entering the margin doesn't jump a full 16 units.
  // The recorded path can pass through decorative props. Keep the lens outside the hero.
  const clearance = distance * 0.9 + WALL_MARGIN;
  let limit = trace(eye, direction, distance + WALL_MARGIN, clearance);
  if (limit <= WALL_MARGIN) return 0;
  camera.getViewSize(camera.near, halfView).multiplyScalar(0.5);
  right.crossVectors(direction, camera.up).normalize();
  up.crossVectors(right, direction);
  for (const x of [-halfView.x, halfView.x]) {
    for (const y of [-halfView.y, halfView.y]) {
      corner.copy(direction).multiplyScalar(distance).addScaledVector(right, x).addScaledVector(up, y);
      const length = corner.length();
      const cosine = distance / length;
      const reach = limit / cosine;
      const hit = trace(eye, corner.divideScalar(length), reach, clearance / cosine);
      if (hit < reach) limit = hit * cosine;
    }
  }
  return Math.max(0, limit - WALL_MARGIN);
}
