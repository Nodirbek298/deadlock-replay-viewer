import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Written by scripts/export-assets.mjs, so it exists in local dev only: Valve assets are never deployed.
// Also the cache key for a map the user dropped.
const EXPORTED_MAP = 'game/map.glb';
const CACHE = 'deadlock-map';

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

async function parse(data: ArrayBuffer) {
  const { scene } = await loader.parseAsync(data, '');
  scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    tintByHeight(object.geometry);
    object.material = material;
  });
  return scene;
}

/** In dev the exported map, else the last map the user dropped, else null. */
export async function loadSavedMap(): Promise<THREE.Object3D | null> {
  const sources = [
    ...(import.meta.env.DEV ? [() => fetch(EXPORTED_MAP)] : []),
    async () => ('caches' in window ? (await caches.open(CACHE)).match(EXPORTED_MAP) : undefined),
  ];
  for (const source of sources) {
    try {
      const response = await source();
      // Vite's dev server answers a missing file with index.html.
      if (response?.ok && !response.headers.get('content-type')?.includes('text/html')) {
        return await parse(await response.arrayBuffer());
      }
    } catch (error) {
      console.warn('Could not load the saved map', error);
    }
  }
  return null;
}

/** Parses a dropped map file and keeps it for later visits. Throws if it is not a valid map. */
export async function loadMapFile(file: Blob) {
  const map = await parse(await file.arrayBuffer());
  if ('caches' in window) await (await caches.open(CACHE)).put(EXPORTED_MAP, new Response(file));
  return map;
}
