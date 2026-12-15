import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Written by scripts/export-assets.mjs.
const MAP_URL = 'game/map.glb';

const loader = new GLTFLoader().setDRACOLoader(new DRACOLoader());
const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });

/** The exported map in replay coordinates, or null if it cannot be loaded. */
export async function loadMap(): Promise<THREE.Object3D | null> {
  try {
    const response = await fetch(MAP_URL);
    if (!response.ok) throw new Error(`${MAP_URL}: HTTP ${response.status}`);
    const { scene } = await loader.parseAsync(await response.arrayBuffer(), '');
    scene.traverse((object) => {
      if (object instanceof THREE.Mesh) object.material = material;
    });
    return scene;
  } catch (error) {
    console.warn('Showing the placeholder map instead:', error);
    return null;
  }
}
