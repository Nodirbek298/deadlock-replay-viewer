import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Written by scripts/export-assets.mjs.
const MAP_URL = 'game/map.glb';

const loader = new GLTFLoader().setDRACOLoader(new DRACOLoader());
const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });

// Shading by height separates streets from rooftops when seen from above.
const LOW = { z: -1000, color: new THREE.Color('#262c37') };
const HIGH = { z: 3000, color: new THREE.Color('#a3abb8') };

function tintByHeight(geometry: THREE.BufferGeometry) {
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  const color = new THREE.Color();
  for (let i = 0; i < position.count; i++) {
    const t = THREE.MathUtils.clamp((position.getZ(i) - LOW.z) / (HIGH.z - LOW.z), 0, 1);
    color.lerpColors(LOW.color, HIGH.color, t).toArray(colors, i * 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

/** The exported map in replay coordinates, or null if it cannot be loaded. */
export async function loadMap(): Promise<THREE.Object3D | null> {
  try {
    const response = await fetch(MAP_URL);
    if (!response.ok) throw new Error(`${MAP_URL}: HTTP ${response.status}`);
    const { scene } = await loader.parseAsync(await response.arrayBuffer(), '');
    scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      tintByHeight(object.geometry);
      object.material = material;
    });
    return scene;
  } catch (error) {
    console.warn('Showing the placeholder map instead:', error);
    return null;
  }
}
