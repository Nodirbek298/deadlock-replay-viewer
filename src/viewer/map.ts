import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import { assetNames, loadAsset } from './assets.ts';
import { applyLight, loadLight } from './lighting.ts';
import { applySnow, snowExposure } from './snow.ts';

// Written by scripts/export-assets.mjs. Builds cut it in two with scripts/split-map.ts, streets and buildings first.
const MAP_URL = 'game/map.glb';
// Side of the square tiles the map is cut into, in Source units; meshes smaller than TILED_ABOVE
// triangles stay whole, so the overview, which sees every tile, does not drown in draw calls.
const TILE = 4000;
const TILED_ABOVE = 20000;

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

/** Frees what only the graphics card needs once it has its copy, over 2 GB. The map cannot be uploaded again after that. */
function releaseAfterUpload({ geometry: { attributes } }: THREE.Mesh, textures: (THREE.Texture | null)[]) {
  for (const attribute of [attributes.normal, attributes.uv, attributes.color] as (THREE.BufferAttribute | undefined)[]) {
    attribute?.onUpload(() => { attribute.array = new Float32Array(); });
  }
  for (const texture of textures) if (texture) texture.onUpdate = () => { (texture.image as ImageBitmap).close?.(); };
}

export function prepareMapMesh(mesh: THREE.Mesh) {
  const material = mesh.material as THREE.MeshStandardMaterial;
  const { map, normalMap, emissiveMap, transparent, userData } = material;
  releaseAfterUpload(mesh, [map, normalMap, emissiveMap]);
  if (map) map.anisotropy = 8;
  if (normalMap) normalMap.anisotropy = 4;
  material.vertexColors = !!mesh.geometry.attributes.color;
  if (transparent) {
    // Decals lie in the plane of their wall.
    material.polygonOffset = true;
    material.polygonOffsetFactor = material.polygonOffsetUnits = -4;
  }
  if (userData.additive) material.blending = THREE.AdditiveBlending;
  if (userData.tintedGlow) material.defines = { ...material.defines, TINTED_GLOW: 1 };
}

export function orbitCutaway(focus: THREE.Vector2, shoulder = new THREE.Vector2(), snow?: THREE.DataTexture,
  drop = { value: 0 }) {
  const compile = (shader: Pick<THREE.WebGLProgramParametersWithUniforms, 'uniforms' | 'fragmentShader' | 'vertexShader'>) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `
      #include <emissivemap_fragment>
      #ifdef TINTED_GLOW
        totalEmissiveRadiance *= diffuseColor.rgb;
      #endif
    `);
    if (snow) applySnow(shader, snow);
    applyLight(shader);
    shader.uniforms.orbitFocus = { value: focus };
    shader.uniforms.orbitDrop = drop;
    shader.uniforms.shoulderCut = { value: shoulder };
    shader.fragmentShader = 'uniform vec2 orbitFocus, shoulderCut; uniform float orbitDrop;\n' + shader.fragmentShader.replace('#include <clipping_planes_fragment>', `
      #include <clipping_planes_fragment>
      if (vViewPosition.z < shoulderCut.x && dot(viewMatrix[1].xyz, vViewPosition) < shoulderCut.y) discard;
      if (orbitFocus.y > 0.0 && vViewPosition.z < orbitFocus.x - 16.0) {
        vec3 relative = vec3(0.0, 0.0, orbitFocus.x) - vViewPosition;
        float height = dot(viewMatrix[1].xyz, relative);
        float foreground = smoothstep(0.0, 0.4 * orbitFocus.x, relative.z);
        float opening = orbitFocus.y + foreground * (2.0 * orbitFocus.y + 1.6 * orbitDrop);
        float radius = length(relative.xy * vec2(0.68, 1.0));
        float noise = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        if (height > -0.80 * orbitFocus.y - foreground * orbitDrop && radius < opening * (0.97 + 0.06 * noise)) discard;
      }
    `);
  };
  // The default program key only sees the function source, even when the samplers differ.
  compile.cacheKey = () => 'map-' + Number(!!snow);
  return compile;
}

export function mapMeshes(scene: THREE.Object3D) {
  // The export also contains unplaced copies of both teams' shrines under the central bridge.
  const origin = new THREE.Box3(new THREE.Vector3(-272, -160, -1), new THREE.Vector3(272, 160, 600));
  const meshes: THREE.Mesh[] = [];
  const unplaced: THREE.Mesh[] = [];
  scene.updateMatrixWorld(true);
  scene.traverse((mesh) => {
    if (!(mesh instanceof THREE.Mesh)) return;
    if (/^shrine_(amber|sapphire)_/.test(mesh.material.name) && origin.containsBox(new THREE.Box3().setFromObject(mesh))) {
      unplaced.push(mesh);
    } else meshes.push(mesh);
  });
  for (const mesh of unplaced) mesh.removeFromParent();
  return meshes;
}

/** Passes on the exported map in replay coordinates, and the same object again each time it has gained a part. One stage can show it. */
export async function loadMap(show: (map: THREE.Object3D) => void) {
  const parts = assetNames('game/map');
  if (!parts.length) parts.push(MAP_URL);
  const map = new THREE.Group();
  const { userData } = map;
  const light = loadLight().catch((error) => console.warn('Without the baked light:', error));
  try {
    let next: Promise<ArrayBuffer> | undefined = loadAsset(parts[0]);
    for (let i = 0; next; i++) {
      const bytes: ArrayBuffer = await next;
      next = parts[i + 1] ? loadAsset(parts[i + 1]) : undefined;
      // Awaited after this part is on screen.
      next?.catch(() => {});
      const [{ scene }] = await Promise.all([loader.parseAsync(bytes, ''), light]);
      const meshes = mapMeshes(scene);
      if (userData.snow || meshes.some((mesh) => /winter_christmas_tree/.test((mesh.material as THREE.Material).name))) {
        userData.snow = snowExposure(meshes, userData.snow);
      }
      for (const mesh of meshes) {
        prepareMapMesh(mesh);
        const pieces = tile(mesh);
        if (pieces[0] === mesh) continue;
        mesh.parent!.add(...pieces);
        mesh.removeFromParent();
      }
      map.add(scene);
      show(map);
    }
  } catch (error) {
    console.warn(map.children.length ? 'Part of the map is missing:' : 'Showing the placeholder map instead:', error);
  }
}
