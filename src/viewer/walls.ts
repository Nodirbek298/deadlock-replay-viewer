import * as THREE from 'three';

// Grid cell side, in Source units: about the camera's distance from the hero, so its ray crosses few cells.
const CELL = 192;

interface Wall {
  mesh: THREE.Mesh;
  /** The mesh's bounds in the scene. */
  bounds: THREE.Sphere;
  toLocal: THREE.Matrix4;
  /** Triangle starts in the index, by grid cell; built the first time the camera comes near. */
  cells: Map<string, number[]> | null;
}

const cellKey = (x: number, y: number, z: number) => `${x},${y},${z}`;

function buildCells({ geometry }: THREE.Mesh) {
  const cells = new Map<string, number[]>();
  const index = geometry.index!.array;
  const position = geometry.attributes.position.array;
  for (let i = 0; i < index.length; i += 3) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < 3; k++) {
      const v = index[i + k] * 3;
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis], position[v + axis]);
        max[axis] = Math.max(max[axis], position[v + axis]);
      }
    }
    const [x0, y0, z0] = min.map((c) => Math.floor(c / CELL));
    const [x1, y1, z1] = max.map((c) => Math.floor(c / CELL));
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
      mesh: object,
      bounds: object.geometry.boundingSphere!.clone().applyMatrix4(object.matrixWorld),
      toLocal: object.matrixWorld.clone().invert(),
      cells: null,
    });
  });

  const ray = new THREE.Ray();
  const end = new THREE.Vector3();
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const hit = new THREE.Vector3();

  /** Distance along `direction` (normalized, in the scene) from `from` to the first wall, at most `far`. */
  return (from: THREE.Vector3, direction: THREE.Vector3, far: number) => {
    let nearest = far;
    for (const wall of walls) {
      if (wall.bounds.distanceToPoint(from) > far) continue;
      wall.cells ??= buildCells(wall.mesh);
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
              nearest = Math.min(nearest, hit.distanceTo(ray.origin));
            }
          }
        }
      }
    }
    return nearest;
  };
}
