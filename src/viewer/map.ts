import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Written by scripts/export-assets.mjs.
const MAP_URL = 'game/map.glb';
// Side of the square tiles the map is cut into, in Source units; meshes smaller than TILED_ABOVE
// triangles stay whole, so the overview, which sees every tile, does not drown in draw calls.
const TILE = 4000;
const TILED_ABOVE = 20000;
// Lamps, neon, lit windows and the like, by material name: the export keeps no self-illumination.
const GLOWS = /illum|neon|glow|emissive|bulb|lightbox|stringlights|search_light|lamp_02_light|light_(glass|ball|caged|mounted|01)/;

const loader = new GLTFLoader().setDRACOLoader(new DRACOLoader());

/**
 * The map has one mesh per material, most spanning the whole map, so nothing is ever culled.
 * Cut into tiles, the camera and the sun's shadow draw only the tiles they see.
 */
function tile(mesh: THREE.Mesh): THREE.Mesh[] {
  const { geometry } = mesh;
  const index = geometry.index?.array;
  const position = geometry.attributes.position.array;
  if (!index || index.length / 3 < TILED_ABOVE) return [mesh];
  const tiles = new Map<number, number[]>();
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3];
    const x = Math.floor((position[a] + position[b] + position[c]) / 3 / TILE);
    const y = Math.floor((position[a + 1] + position[b + 1] + position[c + 1]) / 3 / TILE);
    const key = (x + 1000) * 10000 + (y + 1000);
    let triangles = tiles.get(key);
    if (!triangles) tiles.set(key, (triangles = []));
    triangles.push(index[i], index[i + 1], index[i + 2]);
  }
  if (tiles.size === 1) return [mesh];

  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  return [...tiles.values()].map((triangles) => {
    // The tiles share the vertex buffers, and with them their copy on the GPU.
    const part = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(geometry.attributes)) part.setAttribute(name, attribute);
    part.setIndex(triangles);
    box.makeEmpty();
    for (const v of triangles) box.expandByPoint(point.fromArray(position, v * 3));
    part.boundingBox = box.clone();
    part.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    const piece = new THREE.Mesh(part, mesh.material);
    piece.position.copy(mesh.position);
    piece.quaternion.copy(mesh.quaternion);
    piece.scale.copy(mesh.scale);
    return piece;
  });
}

/** The exported map in replay coordinates, or null if it cannot be loaded. */
export async function loadMap(): Promise<THREE.Object3D | null> {
  try {
    const response = await fetch(MAP_URL);
    if (!response.ok) throw new Error(`${MAP_URL}: HTTP ${response.status}`);
    const { scene } = await loader.parseAsync(await response.arrayBuffer(), '');
    const meshes: THREE.Mesh[] = [];
    scene.traverse((object) => {
      if (object instanceof THREE.Mesh) meshes.push(object);
    });
    for (const mesh of meshes) {
      const { map, alphaTest, side, name, color } = mesh.material as THREE.MeshStandardMaterial;
      if (map) map.anisotropy = 8;
      // Older exports have no normals, and are lit from their faces; shadows still need normals
      // for their offset, without which they speckle.
      const flatShading = !mesh.geometry.attributes.normal;
      if (flatShading) mesh.geometry.computeVertexNormals();
      mesh.material = new THREE.MeshLambertMaterial({ map, alphaTest, side, vertexColors: true, flatShading });
      if (GLOWS.test(name)) Object.assign(mesh.material, { emissive: color, emissiveMap: map });
      const pieces = tile(mesh);
      if (pieces[0] === mesh) continue;
      mesh.parent!.add(...pieces);
      mesh.removeFromParent();
    }
    return scene;
  } catch (error) {
    console.warn('Showing the placeholder map instead:', error);
    return null;
  }
}
