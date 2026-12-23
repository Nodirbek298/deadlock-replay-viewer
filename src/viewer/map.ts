import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import { assetNames, loadAsset } from './assets.ts';
import { applyLamps, lampField } from './lighting.ts';
import { applySnow, snowExposure } from './snow.ts';

// Written by scripts/export-assets.mjs. Builds cut it in two with scripts/split-map.ts, streets and buildings first.
const MAP_URL = 'game/map.glb';
// Side of the square tiles the map is cut into, in Source units; meshes smaller than TILED_ABOVE
// triangles stay whole, so the overview, which sees every tile, does not drown in draw calls.
const TILE = 4000;
const TILED_ABOVE = 20000;
// Lamps, neon, lit windows and the like, by material name: the export keeps no self-illumination.
const GLOWS = /illum|neon|glow|emissive|bulb|lightbox|stringlights|search_light|lamp_02_light|lamp_glass|light_(glass|ball|caged|mounted|01)/;

const FLAT_TINTS: [RegExp, string][] = [
  [/dark_brown|painted_brown|theatre_wood/, '#594034'],
  [/varnished_wood/, '#885e43'],
  [/brass|gold/, '#bf9051'],
  [/cast_iron|sign_dark/, '#383737'],
  [/silver/, '#a6a9a8'],
  [/glass|window/, '#526373'],
  [/brick|dark_red/, '#884736'],
  [/blue/, '#385875'],
  [/concrete|stone|cloth/, '#b3a899'],
];

let paving: THREE.DataTexture | undefined;

// The bundled cobblestone materials have only a flat color layer.
function pavingRelief() {
  const size = 512;
  const data = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    const row = y >> 5;
    for (let x = 0; x < size; x++) {
      const u = (x + (row % 2) * 32 + Math.round(Math.sin(row * 19.7) * 10)) % size;
      const stone = row * 8 + (u >> 6);
      const grain = Math.sin(x * 123.4 + y * 457.8) * 0.5;
      const dx = Math.abs((u % 64) - 31.5) - 27;
      const dy = Math.abs((y % 32) - 15.5) - 11;
      const edge = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + grain;
      const height = 1 - THREE.MathUtils.smoothstep(edge, 1, 4.5);
      data[y * size + x] = 118 + height * (101 + 23 * Math.cos(stone * 43)) + grain * 18;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RedFormat);
  texture.channel = 1;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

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

const grid = (x: number) => Math.abs(x - Math.round(x));
const cutouts: Record<string, (u: number, v: number) => boolean> = {
  fence_chainlink_01a: (u, v) => Math.min(grid(u + v), grid(u - v)) < 0.075,
  industrial_fence_chainlinks_01: (u, v) => Math.min(grid(14 * u + 12 * v), grid(14 * u - 12 * v)) < 0.075,
  window_bars_a: (u, v) => grid(6 * u) < 0.09 || grid(3 * v) < 0.04,
  grate01: (u, v) => grid(12 * u) < 0.095 || grid(12 * v) < 0.095,
  grate01_thin: (u, v) => grid(16 * u) < 0.065 || grid(16 * v) < 0.065,
  grass_atlas_01: (u, v) => {
    const height = (1 - v) * 4;
    const blade = 44 * u + height * (0.55 * Math.sin(38 * u) + 0.28 * Math.cos(152 * u));
    const tip = 0.47 + 0.23 * Math.sin(Math.round(blade) * 37);
    return grid(blade) < (tip - height) * 0.75;
  },
};

let leafMask: THREE.DataTexture | undefined;

// The export drops UVs from untextured cards. Adjacent faces share a diagonal or a fan center.
function leafUVs(geometry: THREE.BufferGeometry) {
  const uv = new THREE.BufferAttribute(new Float32Array(geometry.attributes.position.count * 2), 2);
  const indices = geometry.index!.array;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    uv.setXY(a, 0, 0);
    uv.setXY(b, 1, 0);
    uv.setXY(c, 0, 1);
    const forward = indices[i + 3] === b && indices[i + 5] === c;
    const reverse = indices[i + 3] === c && indices[i + 4] === b;
    if (!forward && !reverse) continue;
    const d = indices[i + (forward ? 4 : 5)];
    uv.setXY(d, 1, 1);
    i += 3;
    const x = indices[i + 3], y = indices[i + 4], z = indices[i + 5];
    if (x === d && z === c) {
      uv.setXY(c, 0.5, 0.5);
      uv.setXY(y, 0, 1);
      i += 3;
    } else if ((x === b && z === d) || (x === d && y === b)) {
      uv.setXY(b, 0.5, 0.5);
      uv.setXY(x === d ? z : y, 1, 0);
      i += indices[i + 7] === a ? 6 : 3;
    }
  }
  return uv;
}

function restoreCutout(geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial) {
  if (!material.map && !material.alphaMap && !geometry.attributes.uv && geometry.index &&
      (material.name === 'shrub_medium' || material.name === 'park_tree_leaves_01')) {
    geometry.setAttribute('uv', leafUVs(geometry));
    material.alphaTest = 0.45;
    leafMask ??= cutoutTexture((u, v) => {
      const x = 2 * u - 1, y = 2 * v - 1;
      const a = Math.atan2(y, x);
      return x * x + y * y < 0.54 + 0.38 * Math.cos(5 * a + 0.7 * Math.sin(3 * a)) + 0.035 * Math.sin(33 * a);
    });
    material.alphaMap = leafMask;
    return;
  }
  // Some WebP exports keep the color of each card but lose its entire cutout mask.
  const mask = cutouts[material.name];
  const image = material.map?.image as CanvasImageSource | undefined;
  if (!mask || !image || material.alphaMap || !material.alphaTest) return;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const context = canvas.getContext('2d')!;
  context.drawImage(image, 0, 0, 64, 64);
  const pixels = context.getImageData(0, 0, 64, 64).data;
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] < 255) return;
  material.alphaMap = cutoutTexture(mask);
  if (material.name === 'grass_atlas_01') {
    material.color.setScalar(2);
    material.emissive.set('#253511');
  }
}

function cutoutTexture(mask: (u: number, v: number) => boolean) {
  const size = 512;
  const data = new Uint8Array(size * size * 2);
  for (let i = 0; i < size * size; i++) {
    if (mask((i % size + 0.5) / size, (Math.floor(i / size) + 0.5) / size)) data[i * 2 + 1] = 255;
  }
  const alpha = new THREE.DataTexture(data, size, size, THREE.RGFormat);
  alpha.wrapS = alpha.wrapT = THREE.RepeatWrapping;
  alpha.generateMipmaps = true;
  alpha.minFilter = THREE.LinearMipmapLinearFilter;
  alpha.magFilter = THREE.LinearFilter;
  alpha.anisotropy = 4;
  alpha.needsUpdate = true;
  return alpha;
}

// Split normals share the same recesses. Accumulate short edges at quarter-unit positions before tiling.
function shadeCreases({ attributes: { position, normal, color }, index }: THREE.BufferGeometry) {
  if (!color || !index) return;
  const seams = new Map<number, THREE.Vector3>();
  const edges: THREE.Vector3[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    a.fromBufferAttribute(position, i).multiplyScalar(4).round();
    const key = (a.x * 131072 + a.y) * 131072 + a.z;
    let sum = seams.get(key);
    if (!sum) {
      sum = new THREE.Vector3();
      seams.set(key, sum);
    }
    edges.push(sum);
  }
  for (let i = 0; i < index.count; i++) {
    const from = index.getX(i), to = index.getX(i % 3 === 2 ? i - 2 : i + 1);
    a.fromBufferAttribute(position, to).sub(b.fromBufferAttribute(position, from));
    if (a.lengthSq() > 16 * 16) continue;
    edges[from].add(a.normalize());
    edges[to].sub(a);
  }
  for (let i = 0; i < color.count; i++) {
    const crease = edges[i].dot(a.fromBufferAttribute(normal, i));
    const intensity = 1 - 0.8 * THREE.MathUtils.smoothstep(crease, 0.08, 1.15);
    color.setXYZ(i, color.getX(i) * intensity, color.getY(i) * intensity, color.getZ(i) * intensity);
  }
}

export function prepareMapMesh(mesh: THREE.Mesh) {
  const material = mesh.material as THREE.MeshStandardMaterial;
  const { map, name } = material;
  if (!map && (/^sigil_markings_/.test(name) || name === 'campus_smoke_animated_01')) return false;
  if (!map && name === 'temple_portal') {
    material.transparent = true;
    material.depthWrite = false;
    material.opacity = 0.08;
    material.color.set('#96d7e5');
  }
  if (!map && name === 'shrine_sapphire_light_beams') {
    material.transparent = true;
    material.depthWrite = false;
    material.blending = THREE.AdditiveBlending;
    material.opacity = 0.085;
    material.color.set('#213e69');
    material.emissive.set('#6db4fc');
  }
  restoreCutout(mesh.geometry, material);
  if (map) map.anisotropy = 8;
  // Older exports have no normals, and are lit from their faces; shadows still need normals
  // for their offset, without which they speckle.
  const flatShading = !mesh.geometry.attributes.normal;
  if (flatShading) mesh.geometry.computeVertexNormals();
  material.flatShading = flatShading;
  material.vertexColors = !!mesh.geometry.attributes.color;
  if (material.normalMap) material.normalMap.anisotropy = 4;
  if (name === 'metal_painted_02_layer' && !flatShading && !material.normalMap && !material.aoMap) {
    shadeCreases(mesh.geometry);
  }
  if (!material.metalnessMap && /metal|steel|brass|copper|iron/.test(name)) {
    material.metalness = 0.42;
    material.roughness = 0.55;
  }
  if (GLOWS.test(name) && !material.emissiveMap) {
    material.emissive.set('#ffe6bf');
    material.emissiveMap = map;
    material.emissiveIntensity = 2.5;
    if (name === 'stone_museum_artifact_01_glow') {
      material.emissive.set('#598bd8');
      material.emissiveIntensity = 0.65;
    }
  }
  if (name.startsWith('glass_') || name.startsWith('window_')) {
    if (!material.roughnessMap) material.roughness = 0.28;
  }

  const { color, position } = mesh.geometry.attributes;
  if (!map && color && /^shrub_medium(_solid)?$/.test(name) && material.color.getHex() === 0xffffff) {
    // Older exports retained the leaf shading but lost the green tint.
    for (let i = 0; i < color.count; i++) {
      const shade = color.getX(i);
      if (shade === color.getY(i) && shade === color.getZ(i)) color.setXYZ(i, 0.16 * shade, 0.36 * shade, 0.1 * shade);
    }
  }
  if (name === 'asphalt_broadway_01') {
    material.color.multiplyScalar(0.6);
    material.defines = { ...material.defines, BROADWAY_ROAD: 1 };
  }
  const flat = !map && name.startsWith('flat_generic_');
  const tint = flat ? FLAT_TINTS.find(([pattern]) => pattern.test(name))?.[1]
    : name === 'simple_generic_a' ? '#c8baa3' : undefined;
  if (tint && color) {
    const fallback = new THREE.Color(tint);
    const value = new THREE.Color();
    for (let i = 0; i < color.count; i++) {
      value.fromBufferAttribute(color, i);
      if (Math.min(value.r, value.g, value.b) > 0.98 || (name === 'flat_generic_gold_01_layer' && value.getHex() === 0)) {
        color.setXYZ(i, fallback.r, fallback.g, fallback.b);
      }
    }
  }
  if (color && (name === 'asphalt_road_01c_layer' || name === 'concrete_indus_01_blend')) {
    // The exported blend weights otherwise multiply the asphalt down to black.
    for (let i = 0; i < color.count; i++) {
      color.setXYZ(i, 0.7 + 0.3 * color.getX(i), 0.7 + 0.3 * color.getY(i), 0.7 + 0.3 * color.getZ(i));
    }
  }
  if (/^cobblestone_/.test(name) && !material.normalMap && !material.bumpMap && !material.aoMap && !mesh.geometry.attributes.uv1) {
    const uv = new THREE.BufferAttribute(new Float32Array(position.count * 2), 2);
    for (let i = 0; i < position.count; i++) uv.setXY(i, position.getX(i) / 128, position.getY(i) / 128);
    mesh.geometry.setAttribute('uv1', uv);
    paving ??= pavingRelief();
    material.bumpMap = material.aoMap = paving;
    material.bumpScale = 0.65;
    material.aoMapIntensity = 0.67;
  }
  return true;
}

export function orbitCutaway(focus: THREE.Vector2, shoulder = new THREE.Vector2(), snow?: THREE.DataTexture,
  lamps?: THREE.Data3DTexture, drop = { value: 0 }) {
  const compile = (shader: Pick<THREE.WebGLProgramParametersWithUniforms, 'uniforms' | 'fragmentShader' | 'vertexShader'>) => {
    // The Broadway underpass lost its paint overlay during export.
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      #ifdef BROADWAY_ROAD
        vec3 road = cameraPosition - vViewPosition * mat3(viewMatrix);
        float edge = abs(mod(road.x + 8.0, 32.0) - 16.0);
        float aa = clamp(fwidth(road.x), 0.65, 8.0);
        float paint = 1.0 - smoothstep(7.5 - aa, 7.5 + aa, edge);
        if (abs(road.y - 248.0) < 2.0 && abs(road.x) < 384.0 && abs(road.z) < 88.0) {
          diffuseColor.rgb *= 1.0 + 0.9 * paint;
        }
      #endif
    `);
    if (snow) applySnow(shader, snow);
    if (lamps) applyLamps(shader, { value: lamps });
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
  compile.cacheKey = () => 'map-' + Number(!!snow) + Number(!!lamps);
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

/** Passes on the exported map in replay coordinates, and the same object again each time it has gained a part. */
export async function loadMap(show: (map: THREE.Object3D) => void) {
  const parts = assetNames('game/map');
  if (!parts.length) parts.push(MAP_URL);
  const map = new THREE.Group();
  const { userData } = map;
  try {
    let next: Promise<ArrayBuffer> | undefined = loadAsset(parts[0]);
    for (let i = 0; next; i++) {
      const bytes: ArrayBuffer = await next;
      next = parts[i + 1] ? loadAsset(parts[i + 1]) : undefined;
      // Awaited after this part is on screen.
      next?.catch(() => {});
      const { scene } = await loader.parseAsync(bytes, '');
      const meshes = mapMeshes(scene);
      userData.lamps ??= lampField(meshes);
      if (userData.snow || meshes.some((mesh) => /winter_christmas_tree/.test((mesh.material as THREE.Material).name))) {
        userData.snow = snowExposure(meshes, userData.snow);
      }
      for (const mesh of meshes) {
        if (!prepareMapMesh(mesh)) {
          mesh.removeFromParent();
          continue;
        }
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
