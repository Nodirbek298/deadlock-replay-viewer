import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import { assetNames, loadAsset, RANK } from './assets.ts';
import { breathe } from './frames.ts';
import { applyLight, coverage, loadLight } from './lighting.ts';
import { createMapCells } from './mapCells.ts';
import { createMapDraw } from './mapDraw.ts';
import { applyMapMaterial, prepareMapMaterial } from './mapMaterials.ts';
import { loadSight } from './sight.ts';
import { applySnow, snowExposure } from './snow.ts';
import { pictures } from './textures.ts';
import { indexTile } from './walls.ts';

// Written by scripts/export-assets.mjs, streets and buildings first.
const MAP_PARTS = 'game/map-';
// Whole steps of the 14 bits that the file has of texture coordinates.
const UV_STEPS = 4 * (2 ** 14 - 1);

/**
 * Writes an attribute into `to`, `stride` apart, as numbers of steps from the lowest value of each component. That is how
 * the file has them, with `steps` or a part of them over the widest range of any component.
 */
function toGrid({ array, itemSize }: THREE.BufferAttribute, to: Uint8Array | Uint16Array, stride: number, steps: number) {
  const low: number[] = [];
  let range = 0;
  for (let k = 0; k < itemSize; k++) {
    let least = Infinity, most = -Infinity;
    for (let i = k; i < array.length; i += itemSize) {
      const value = array[i];
      if (value < least) least = value;
      if (value > most) most = value;
    }
    low.push(least);
    range = Math.max(range, most - least);
  }
  range ||= 1;
  for (let k = 0; k < itemSize; k++) {
    const least = low[k], scale = steps / range;
    for (let i = k, at = k; i < array.length; i += itemSize, at += stride) to[at] = (array[i] - least) * scale + 0.5;
  }
  return { low, range };
}

/** The way a surface faces as two bytes, the corners of an octahedron laid flat, which is how the file has it. */
function fold(x: number, y: number, z: number) {
  const size = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1, s = y / size, t = z / size;
  const u = x < 0 ? (1 - Math.abs(t)) * (s < 0 ? -1 : 1) : s, v = x < 0 ? (1 - Math.abs(s)) * (t < 0 ? -1 : 1) : t;
  return Math.floor((u + 1) * 127 + 0.5) + 256 * Math.floor((v + 1) * 127 + 0.5);
}

/** Keeps of each vertex just the bits that the file has, at most 20 bytes instead of 52. The shader reads them with UNPACK. */
export function packMapMesh(mesh: THREE.Mesh) {
  const { geometry } = mesh;
  const material = mesh.material as THREE.MeshStandardMaterial;
  const { position, normal, uv, color, _light: light } = geometry.attributes as Record<string, THREE.BufferAttribute>;
  const spots = new Uint16Array(position.count * 4);
  const { low, range } = toGrid(position, spots, 4, 65535);
  const normals = normal.array;
  for (let from = 0, to = 3; to < spots.length; from += 3, to += 4) spots[to] = fold(normals[from], normals[from + 1], normals[from + 2]);
  const spot = new THREE.BufferAttribute(spots, 4, true);
  // One buffer. three.js declares the first two with three components, and draws facets where there is no normal.
  for (const name of ['position', 'normal', 'spot']) geometry.setAttribute(name, spot);
  if (light) {
    const spread = new Uint16Array(light.array.length);
    for (let i = 0; i < spread.length; i++) spread[i] = light.array[i] * 65535 + 0.5;
    geometry.setAttribute('_light', new THREE.BufferAttribute(spread, 2, true));
  }
  const { uniforms } = material.userData;
  uniforms.spotGrid = { value: new THREE.Vector4(...low, range) };
  if (uv) {
    const uvs = new Uint16Array(uv.count * 2);
    const { low, range } = toGrid(uv, uvs, 2, UV_STEPS);
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2, true));
    uniforms.uvGrid = { value: new THREE.Vector3(...low, range * 65535 / UV_STEPS) };
  }
  if (color) {
    // The fourth is how much glows, which most leave out.
    const colors = new Uint8Array(color.count * 4);
    const { low: [r, g, b, glow = 0], range } = toGrid(color, colors, 4, 255);
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 4, true));
    uniforms.paintLow = { value: new THREE.Vector4(r, g, b, glow) };
    uniforms.paintRange = { value: range };
  }
  material.defines = { ...material.defines, PACKED: '' };
  for (const attribute of Object.values(geometry.attributes)) releaseAfterUpload(attribute as THREE.BufferAttribute);
}

const UNPACK = `
  #ifdef PACKED
    attribute vec4 spot;
    uniform vec4 spotGrid, paintLow;
    uniform vec3 uvGrid;
    uniform float paintRange;
    vec3 unfold(float code) {
      int both = int(code * 65535.0 + 0.5);
      vec2 at = vec2(both & 255, both >> 8) / 127.0 - 1.0;
      vec3 way = vec3(1.0 - abs(at.x) - abs(at.y), at);
      float past = max(0.0, -way.x);
      return normalize(way - vec3(0.0, at.x < 0.0 ? -past : past, at.y < 0.0 ? -past : past));
    }
  #endif
  void main() {
    // A macro does not expand itself again: these read the attributes of the same names.
    #ifdef PACKED
      #define position (spot.xyz * spotGrid.w + spotGrid.xyz)
      #define normal unfold(spot.w)
      #define uv (uv * uvGrid.z + uvGrid.xy)
      #define color (color * paintRange + paintLow)
    #endif
`;

/** Frees what only the graphics card needs once it has its copy. The map cannot be uploaded again after that. */
const releaseAfterUpload = (attribute?: THREE.BufferAttribute | null) => attribute?.onUpload(() => { attribute.array = attribute.array.slice(0, 0); });

export function prepareMapMesh(mesh: THREE.Mesh) {
  const material = mesh.material as THREE.MeshStandardMaterial;
  prepareMapMaterial(mesh as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>);
  const { map, normalMap, transparent } = material;
  if (map) map.anisotropy = 8;
  if (normalMap) normalMap.anisotropy = 4;
  material.vertexColors = !!mesh.geometry.attributes.color;
  if (mesh.geometry.attributes._light) material.defines = { ...material.defines, LIGHTMAP: '' };
  if (transparent) {
    // Decals lie in the plane of their wall.
    material.polygonOffset = true;
    material.polygonOffsetFactor = material.polygonOffsetUnits = -4;
  }
}

export function orbitCutaway(focus: THREE.Vector2, snow?: THREE.DataTexture,
  drop = { value: 0 }, hole = { value: 0 }) {
  function compile(this: THREE.Material | void, shader: Pick<THREE.WebGLProgramParametersWithUniforms, 'uniforms' | 'fragmentShader' | 'vertexShader'>) {
    applyMapMaterial(shader, this?.userData.uniforms);
    if (snow) applySnow(shader, snow);
    applyLight(shader);
    shader.uniforms.orbitFocus = { value: focus };
    shader.uniforms.orbitDrop = drop;
    shader.uniforms.holeDepth = hole;
    shader.vertexShader = shader.vertexShader.replace('void main() {', UNPACK);
    shader.fragmentShader = 'uniform vec2 orbitFocus; uniform float orbitDrop, holeDepth;\n' + shader.fragmentShader.replace('#include <clipping_planes_fragment>', `
      #include <clipping_planes_fragment>
      float noise = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      // The game thins the map out between a ball of 7 at 9.8 units ahead and one 40 degrees wide at holeDepth.
      float kept = 1.0;
      if (holeDepth > 0.0) {
        float along = clamp((vViewPosition.z - 9.8) / (holeDepth - 9.8), 0.0, 1.0);
        float edge = distance(vViewPosition, vec3(0.0, 0.0, mix(9.8, holeDepth, along))) / mix(7.0, 0.8391 * holeDepth, along);
        float inside = clamp((1.0 - edge) / 0.6, 0.0, 1.0);
        kept = mix(0.4, 1.0, (1.0 - inside) * (1.0 - inside));
        #ifndef OPAQUE
          if (kept < noise) discard;
        #endif
      }
      if (orbitFocus.y > 0.0 && vViewPosition.z < orbitFocus.x - 16.0) {
        vec3 relative = vec3(0.0, 0.0, orbitFocus.x) - vViewPosition;
        float height = dot(viewMatrix[1].xyz, relative);
        float foreground = smoothstep(0.0, 0.4 * orbitFocus.x, relative.z);
        float opening = orbitFocus.y + foreground * (2.0 * orbitFocus.y + 1.6 * orbitDrop);
        float radius = length(relative.xy * vec2(0.68, 1.0));
        float base = 0.64 * orbitFocus.y + foreground * orbitDrop;
        // A ramp can rise into the opening while its plane still passes below the hero.
        float up = dot(vNormal, viewMatrix[1].xyz);
        bool slope = up > 0.55 && dot(vNormal, relative) < -base * up;
        if (height > -base && !slope && radius < opening * (0.97 + 0.06 * noise)) discard;
      }
    `).replace('#include <opaque_fragment>', `
      #include <opaque_fragment>
      #ifdef OPAQUE
        ${coverage('kept')}
      #endif
    `);
  }
  // The default program key only sees the function source, even when the samplers differ.
  compile.cacheKey = () => 'map-' + Number(!!snow);
  return compile;
}

export function mapMeshes(scene: THREE.Object3D) {
  const meshes: THREE.Mesh[] = [];
  scene.updateMatrixWorld(true);
  scene.traverse((object) => { if (object instanceof THREE.Mesh) meshes.push(object); });
  // Machines to vote for a new hero with, which matches do without.
  const absent = meshes.filter(({ material }) => /^voting_machine_|^hideout_vertex_color_npr$/.test((material as THREE.Material).name));
  for (const mesh of absent) mesh.removeFromParent();
  return meshes.filter((mesh) => !absent.includes(mesh));
}

/** What stops the camera and what it passes through, which the game keeps apart from what it draws. */
async function loadSolid(loader: GLTFLoader, signal: AbortSignal) {
  const { scene } = await loader.parseAsync(await loadAsset('game/solid.glb'), '');
  const solid: THREE.BufferGeometry[] = [];
  const open: THREE.BufferGeometry[] = [];
  scene.traverse((mesh) => {
    if (mesh instanceof THREE.Mesh) (mesh.name.startsWith('open') ? open : solid).push(mesh.geometry.rotateX(-Math.PI / 2));
  });
  void (async () => {
    for (const tile of [...solid, ...open]) {
      await breathe();
      if (signal.aborted) return;
      indexTile(tile);
    }
  })();
  return { solid, open };
}

/**
 * Passes on the exported map in replay coordinates, and the same object again each time it has gained a part. One stage can show it.
 * Resolves to whether all of it could be read.
 */
export async function loadMap(show: (map: THREE.Object3D) => void, signal: AbortSignal) {
  const parts = assetNames(MAP_PARTS);
  const map = new THREE.Group();
  const { userData } = map;
  const cells = userData.cells = createMapCells();
  const drawn = createMapDraw();
  loadSight().then((sight) => signal.aborted || cells.setSight(sight));
  const light = loadLight(signal).catch((error) => console.warn('Without the baked light:', error));
  const draco = new DRACOLoader();
  const { plugin, filled } = pictures(({ pbrMetallicRoughness: surface, emissiveTexture, extras }) => [
    // The smoke of a veil is no color, and windows keep a layer of theirs in the place of the metalness.
    extras?.veil ? undefined : surface?.baseColorTexture, emissiveTexture, extras?.window ? surface?.metallicRoughnessTexture : undefined,
  ], true);
  const loader = new GLTFLoader().setDRACOLoader(draco).register(plugin);
  signal.addEventListener('abort', () => draco.dispose());
  const collision = loadSolid(loader, signal).catch((error) => {
    if (!signal.aborted) console.warn('Without collision for the camera:', error);
  });
  try {
    let next: Promise<ArrayBuffer> | undefined = loadAsset(parts[0] ?? `${MAP_PARTS}1.glb`);
    for (let i = 0; next; i++) {
      const bytes: ArrayBuffer = await next;
      signal.throwIfAborted();
      next = parts[i + 1] ? loadAsset(parts[i + 1], undefined, RANK.rest) : undefined;
      // Awaited after this part is on screen.
      next?.catch(() => {});
      const [{ scene }] = await Promise.all([loader.parseAsync(bytes, ''), light]);
      userData.collision = await collision;
      signal.throwIfAborted();
      const meshes = mapMeshes(scene);
      map.add(drawn.object);
      const winter = userData.snow || meshes.some((mesh) => /winter_christmas_tree/.test((mesh.material as THREE.Material).name));
      for (const mesh of meshes) {
        await breathe();
        signal.throwIfAborted();
        if (winter) userData.snow = snowExposure([mesh], userData.snow);
        prepareMapMesh(mesh);
        const part = cells.add(mesh);
        if (part) drawn.add(part);
        const { index, attributes: { position } } = mesh.geometry;
        if (userData.collision) releaseAfterUpload(index);
        else {
          // Without collision, what is drawn has to do for finding walls, which are looked for in the scene.
          const wall = new THREE.Mesh(new THREE.BufferGeometry().setIndex(index).setAttribute('position', position), mesh.material);
          wall.applyMatrix4(mesh.matrixWorld);
          (userData.solid ??= new THREE.Group().rotateX(-Math.PI / 2)).add(wall);
        }
        packMapMesh(mesh);
      }
      await filled();
      signal.throwIfAborted();
      map.add(scene);
      show(map);
    }
    return true;
  } catch (error) {
    if (!signal.aborted) console.warn(map.children.length ? 'Part of the map is missing:' : 'Showing the placeholder map instead:', error);
    return false;
  } finally {
    // Its workers keep over 1 GB for as long as they run.
    draco.dispose();
  }
}
