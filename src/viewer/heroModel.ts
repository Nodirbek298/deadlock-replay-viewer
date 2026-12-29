import * as THREE from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { deinterleaveAttribute, mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

import { bindCloth, createClothCollision, isGarment } from '../animation/cloth.ts';
import { createFall } from '../animation/fall.ts';
import type { RagdollData } from '../animation/ragdoll.ts';
import { isComing, loadAsset, moveUp, RANK } from './assets.ts';
import { floatNumbers, gatherBones } from './bones.ts';
import { breathe } from './frames.ts';
import { asShown } from './grade.ts';
import { createEquipment } from './equipment.ts';
import { heroLayers, heroUniforms, loadReflection, setHeroSeconds, SOLID_LAYER } from './heroShading.ts';
import type { ShadedHero } from './heroShading.ts';
import { thin } from './lighting.ts';
import { heroCamera } from './shoulderCamera.ts';
import { pictures } from './textures.ts';
import { heroAnimator } from '../animation/animator.ts';
import { mergeMoves } from '../animation/clips.ts';
import { readLibrary } from '../animation/library.ts';
import type { ClipLibrary } from '../animation/library.ts';
import type { HeroPose } from '../replay/timeline.ts';
import { grounded } from '../animation/locomotion.ts';
import type { FootHeight } from '../animation/tasks.ts';
import { footGround } from './walls.ts';
import type { createWalls } from './walls.ts';
import type { HeroTrack, Replay } from '../replay/types.ts';

const TRANSMISSION = 'KHR_materials_diffuse_transmission';
const textures = pictures(({ pbrMetallicRoughness, extensions, extras }) => {
  const { diffuseTransmissionColorTexture: through, diffuseTransmissionTexture: layers } = extensions?.[TRANSMISSION] ?? {};
  // The second layers of units are not blended in but hold masks.
  return [pbrMetallicRoughness?.baseColorTexture, through, extras?.detail?.blend ? layers : undefined];
});
export const releaseTextures = textures.release;
export const renewTextures = textures.renew;
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(textures.plugin).register((parser) => ({
  name: TRANSMISSION,
  // three.js has no slots for these textures: what light through a hero's cloth takes on, and the second layers of heroes and units.
  async afterRoot() {
    await Promise.all([...parser.associations].map(async ([material, { materials: index }]) => {
      const extension = parser.json.materials?.[index ?? -1]?.extensions?.[TRANSMISSION];
      if (!extension || !(material instanceof THREE.Material)) return;
      const { diffuseTransmissionColorTexture: through, diffuseTransmissionTexture: layers } = extension;
      if (through) await parser.assignTexture(material.userData, 'through', through, THREE.SRGBColorSpace);
      if (layers) await parser.assignTexture(material.userData, 'layers', layers);
    }));
  },
}));
const loaded = new Map<string, Promise<GLTF | null>>();
const libraries = new Map<number | string, Promise<ClipLibrary | null>>();

/**
 * Skinned meshes are culled by fixed bounds, since three.js does not follow the animation. All parts
 * of a model share one: the skinned rest pose's, widened to hold the poses the clips reach. Parts
 * such as hair or props wander far from their own rest bounds, and the raw geometry's are no use at
 * all, as its vertices are not in the space the skeleton puts them in.
 */
export function fitBounds(model: THREE.Object3D, slack: number) {
  model.updateMatrixWorld(true);
  const meshes = skinnedMeshes(model);
  const box = new THREE.Box3();
  for (const mesh of meshes) {
    mesh.computeBoundingBox();
    box.union(mesh.boundingBox!);
  }
  const bounds = box.getBoundingSphere(new THREE.Sphere());
  bounds.radius *= slack;
  for (const mesh of meshes) mesh.boundingSphere = bounds;
  return box;
}
function skinnedMeshes(model: THREE.Object3D) {
  const meshes: THREE.SkinnedMesh[] = [];
  model.traverse((object) => {
    if (object instanceof THREE.SkinnedMesh) meshes.push(object);
  });
  return meshes;
}

const isNear = (a: THREE.Matrix4, b: THREE.Matrix4) => {
  const size = Math.max(...b.elements.map(Math.abs));
  return a.elements.every((value, i) => Math.abs(value - b.elements[i]) < 1e-4 * size);
};

/**
 * Each part of a loaded model has a skeleton of its own over the same bones, and three.js works out
 * and uploads every skeleton's bone matrices each frame. The parts bind the bones alike but for the box
 * that each has its vertices packed into, so they can share one skeleton if they unpack them first.
 */
export function shareSkeletons(model: THREE.Object3D) {
  const shared: THREE.Skeleton[] = [];
  const unpack = new THREE.Matrix4(), bound = new THREE.Matrix4();
  for (const mesh of skinnedMeshes(model)) {
    const { bones, boneInverses } = mesh.skeleton;
    const same = shared.find((skeleton) => {
      if (skeleton === mesh.skeleton || skeleton.bones.length !== bones.length || skeleton.bones.some((bone, i) => bone !== bones[i])) return false;
      unpack.copy(skeleton.boneInverses[0]).invert().multiply(boneInverses[0]);
      return skeleton.boneInverses.every((inverse, i) => isNear(bound.multiplyMatrices(inverse, unpack), boneInverses[i]));
    });
    if (same) mesh.bind(same, unpack.multiply(mesh.bindMatrix));
    else if (!shared.includes(mesh.skeleton)) shared.push(mesh.skeleton);
  }
}

// Its types have it take a geometry and return nothing.
const deinterleave = deinterleaveAttribute as unknown as (attribute: THREE.InterleavedBufferAttribute) => THREE.BufferAttribute;

// Below this, one part instead of several is not worth the copy.
const MANY = 3;

/** Makes one part of those that look and show alike, such as the pieces of a chess set. */
export function mergeParts(model: THREE.Object3D) {
  shareSkeletons(model);
  const alike = new Map<string, THREE.SkinnedMesh[]>();
  for (const mesh of skinnedMeshes(model)) {
    if (isGarment(mesh.geometry)) continue;
    const { geometry: { attributes }, material, skeleton, userData: { groups } } = mesh;
    const layout = Object.keys(attributes).sort().map((name) => `${name}${attributes[name].array.constructor.name}${attributes[name].normalized}`);
    const key = [(material as THREE.Material).uuid, skeleton.uuid, groups, ...layout].join();
    alike.set(key, [...alike.get(key) ?? [], mesh]);
  }
  for (const [first, ...others] of alike.values()) {
    if (others.length + 1 < MANY) continue;
    const parts = [first, ...others].map(({ geometry, bindMatrix }) => {
      const part = new THREE.BufferGeometry().setIndex(geometry.index);
      for (const [name, attribute] of Object.entries(geometry.attributes)) {
        part.setAttribute(name, attribute instanceof THREE.InterleavedBufferAttribute ? deinterleave(attribute) : attribute);
      }
      const { position } = geometry.attributes, point = new THREE.Vector3();
      const unpacked = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
      for (let i = 0; i < position.count; i++) unpacked.setXYZ(i, ...point.fromBufferAttribute(position, i).applyMatrix4(bindMatrix).toArray());
      return part.setAttribute('position', unpacked);
    });
    const geometry = mergeGeometries(parts);
    if (!geometry) continue;
    first.geometry = geometry;
    first.bind(first.skeleton, new THREE.Matrix4());
    for (const mesh of others) mesh.removeFromParent();
  }
}

// Some hero clips carry the whole body well away from the rest pose.
const HERO_SLACK = 4;

// Heroes draw after the map and after their x-ray, in the transparent pass at full opacity, so the
// x-ray is depth-tested against the map alone and never against the hero's own body.
export const XRAY_ORDER = 1;
export const HERO_ORDER = 2;

async function loadGzip(url: string, rank: number) {
  const { body } = new Response(await loadAsset(url, undefined, rank));
  return new Response(body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

/** Movement clips, a gzipped GLB without meshes. Heroes that have none keep the clips of their model. */
async function loadMoves(url: string, rank: number) {
  try {
    return (await loader.parseAsync(await loadGzip(url, rank), '')).animations;
  } catch {
    return [];
  }
}

/** Every clip the game animates a hero with. Without them a hero only moves around. */
function loadLibrary(id: number | string, rank: number) {
  const url = `game/clips/${id}.bin`;
  if (libraries.has(id)) moveUp(url, rank);
  else libraries.set(id, loadGzip(url, rank).then(readLibrary).catch(() => null));
  return libraries.get(id)!;
}

const loadRagdoll = (heroId: number): Promise<RagdollData | null> =>
  loadAsset(`game/ragdolls/${heroId}.json`).then((bytes) => JSON.parse(new TextDecoder().decode(bytes))).catch(() => null);

async function loadModel(url: string) {
  const gltf = await loader.parseAsync(await loadAsset(url), THREE.LoaderUtils.extractUrlBase(url));
  const { json, cache, extensions } = gltf.parser as unknown as {
    json: { extensions?: object }; cache: { removeAll(): void }; extensions: Record<string, { body?: ArrayBuffer | null }>;
  };
  // Only the other skins of a model are read from its file later on.
  cache.removeAll();
  if (!json.extensions || !('KHR_materials_variants' in json.extensions)) extensions.KHR_binary_glTF.body = null;
  return gltf;
}

/** Leaves out the face shapes that no clip sets. The graphics card would go over each of them, up to 245, for every vertex. */
function dropStillShapes({ scene, animations }: GLTF) {
  if (animations.some(({ tracks }) => tracks.some(({ name }) => name.endsWith('.morphTargetInfluences')))) return;
  scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || object.morphTargetInfluences?.some(Boolean)) return;
    object.geometry.morphAttributes = {};
    object.morphTargetInfluences = object.morphTargetDictionary = undefined;
  });
}

async function loadHero(url: string, rank: number) {
  const [gltf, moves] = await Promise.all([loadModel(url), loadMoves(url.replace('/heroes/', '/moves/').replace('.glb', '.bin'), rank), loadReflection()]);
  mergeMoves(gltf, moves);
  dropStillShapes(gltf);
  bindCloth(gltf);
  mergeParts(gltf.scene);
  return gltf;
}

/** Passes on a model once the numbers of its bones are floats. */
function floatBones(gltf: GLTF) {
  const floats = new Map<object, THREE.BufferAttribute>();
  gltf.scene.traverse((mesh) => {
    if (!(mesh instanceof THREE.SkinnedMesh)) return;
    const { attributes } = mesh.geometry, { skinIndex } = attributes;
    // Parts share some, and may share all of their geometry.
    if (skinIndex instanceof THREE.Float16BufferAttribute) return;
    if (!floats.has(skinIndex)) floats.set(skinIndex, floatNumbers(skinIndex.array));
    attributes.skinIndex = floats.get(skinIndex)!;
  });
  return gltf;
}

/** Written by scripts/export-assets.mjs: meters, Y up, facing +Z. */
export function load(url: string, rank = RANK.rest) {
  if (loaded.has(url)) moveUp(url, rank);
  else {
    // What reads the model joins this download.
    loadAsset(url, undefined, rank).catch(() => {});
    loaded.set(url, (url.startsWith('game/heroes/') ? loadHero(url, rank) : loadModel(url)).then(floatBones).catch(() => {
      loaded.delete(url);
      return null;
    }));
  }
  return loaded.get(url)!;
}

const heroUrl = (id: number | string) => `game/heroes/${id}.glb`;

/** The hero's own model, then those of the other bodies that the replay has the hero in. */
const bodiesOf = (hero: HeroTrack) => [...new Set([undefined, ...hero.bodies?.map(({ body }) => body) ?? []])];

const filesOf = (id: number | string) => [heroUrl(id), `game/moves/${id}.bin`, `game/clips/${id}.bin`];

/** Has what a hero is drawn with come before all that can wait. */
export function hurryHero(hero: HeroTrack) {
  for (const name of bodiesOf(hero)) for (const url of filesOf(name ?? hero.heroId)) moveUp(url);
}

/** Whether a hero's model has come down, along with its clips. */
export const isHere = (heroId: number) => !filesOf(heroId).some(isComing);

/** Lets go of all models. Only the graphics card has their textures, and it loses them along with the stage. */
export function forgetModels() {
  loaded.clear();
  textures.forget();
}

/** Wraps a glTF model, which is in meters with Y up, so it stands in Source units facing +X. */
export function toSource(model: THREE.Object3D, scale: number) {
  // glTF (x, y, z) is Source (y, z, x) in meters.
  const object = new THREE.Group().add(model);
  // Attachments need the current parent transform before the renderer traverses the scene.
  object.quaternion.set(0.5, 0.5, 0.5, 0.5);
  object.scale.setScalar(scale / 0.0254);
  // Hundreds of bones each, which three.js would walk every frame for hidden models too.
  object.updateMatrixWorld = (force) => {
    if (object.visible && object.matrixWorldAutoUpdate) THREE.Object3D.prototype.updateMatrixWorld.call(object, force);
  };
  return object;
}

const contact = new THREE.PlaneGeometry(2, 2, 12, 12);
const points = contact.attributes.position;
const opacity = new THREE.BufferAttribute(new Float32Array(points.count * 4), 4);
for (let i = 0; i < points.count; i++) {
  const radius = Math.hypot(points.getX(i), points.getY(i));
  opacity.setXYZW(i, 0, 0, 0, Math.max(0, 1 - radius * radius) ** 3);
}
contact.setAttribute('color', opacity);
contact.rotateX(-Math.PI / 2);

export { grounded };

const SETTLED = 5;

/** Whether a hero stays on the ground, leaving aside steps and hops of a few samples. */
export function staysGrounded(moves: ArrayLike<number>, sample: number) {
  let on = grounded(moves[sample]);
  let run = 0;
  if (!on) {
    const end = Math.min(moves.length, sample + SETTLED);
    for (let i = sample + 1; i < end && !grounded(moves[i]); i++) run++;
  }
  for (let i = sample; i >= 0 && run < SETTLED; i--) {
    const now = grounded(moves[i]);
    run = now === on ? run + 1 : 1;
    on = now;
  }
  return on;
}

export function footContacts(model: THREE.Object3D, hero: HeroTrack) {
  const feet = ['L', 'R'].flatMap((side) => {
    const ankle = model.getObjectByName(`ankle_${side}`);
    const toe = model.getObjectByName(`ball_${side}`);
    if (!ankle || !toe) return [];
    const shadow = new THREE.Mesh(contact, new THREE.MeshBasicMaterial({
      transparent: true, vertexColors: true, depthWrite: false,
    }));
    model.add(shadow);
    return [{ ankle, toe, shadow }];
  });
  const heel = new THREE.Vector3();
  const tip = new THREE.Vector3();
  return ({ sample, sinceDeath }: Pick<HeroPose, 'sample' | 'sinceDeath'>, ground?: FootHeight) => {
    const i = Math.floor(sample);
    const flags = hero.moves[i];
    for (const { ankle, toe, shadow } of feet) {
      shadow.visible = false;
      if (Number.isFinite(sinceDeath) || !hero.health[i] || !grounded(flags)) continue;
      model.worldToLocal(ankle.getWorldPosition(heel));
      model.worldToLocal(toe.getWorldPosition(tip));
      const rear = ground?.(heel.x, heel.z) ?? 0, front = ground?.(tip.x, tip.z) ?? 0;
      const height = Math.min(heel.y - rear, tip.y - front) + model.position.y;
      if (height > 0.35) continue;
      shadow.material.opacity = 0.62 * (1 - THREE.MathUtils.smoothstep(height, 0.04, 0.35));
      shadow.position.lerpVectors(heel.setY(rear), tip.setY(front), 0.55);
      shadow.position.y += 0.025 - model.position.y;
      const length = Math.hypot(tip.x - heel.x, tip.z - heel.z);
      shadow.rotation.set(Math.atan2(rear - front, length), Math.atan2(tip.x - heel.x, tip.z - heel.z), 0, 'YXZ');
      shadow.scale.set(0.22, 1, 0.2 + length);
      shadow.visible = true;
    }
  };
}

/** Drawn only where the map is in front, so heroes behind buildings and under bridges stay visible. */
export const xrayMaterial = (color: string) => new THREE.MeshBasicMaterial({
  color: asShown(color), transparent: true, opacity: 0.45, depthWrite: false, depthFunc: THREE.GreaterDepth,
});

// These rigs have a zero-length weaponTip at the grip. Offsets are in local meters.
const emitters: Record<number, [string, number, number, number]> = {
  11: ['gun_main_end', 0.182, 0.164, 0],
  14: ['weapon_bone_R', 0, 0.06, 0.468],
  67: ['weapon', 0, 0.25, 0.18],
  77: ['blade_3', 0, 0, 0],
  79: ['weapon', 0, 0.217, 0.2],
  81: ['attachHand_L', 0, 0, 0],
  85: ['weapon', 0, 0.24, 0.12],
  86: ['brush_chain_4', 0.1, 0, 0],
  87: ['weaponTip', 0, 0, 0],
  88: ['weapon', 0, 0, 0],
};

export function weaponMuzzle(model: THREE.Object3D, id: number | string) {
  const socket = model.getObjectByName('muzzle_flash') ?? model.getObjectByName('muzzle_fx') ?? model.getObjectByName('muzzle_fx_attach');
  const emitter = emitters[Number(id)];
  if (socket || !emitter) return socket;
  const [name, x, y, z] = emitter;
  const bone = model.getObjectByName(name);
  if (!bone || !(x || y || z)) return bone;
  const point = new THREE.Object3D();
  point.position.set(x, y, z);
  bone.add(point);
  return point;
}

/** The point on a hero's body that the camera watches after a death. */
function bodyPoint(model: THREE.Object3D, id: number | string) {
  const { body } = heroCamera(id);
  const bone = body && model.getObjectByName(String(body[0]));
  if (!bone) return undefined;
  const point = new THREE.Object3D();
  point.position.set(Number(body[1]), Number(body[2]), Number(body[3])).multiplyScalar(0.0254);
  bone.add(point);
  return point;
}

/** What is on screen of a hero, who can change bodies. */
interface Body {
  /** The hero, or the name of the model in the hero's place. */
  id: number | string;
  shaded: ShadedHero;
  library?: ClipLibrary | null;
  head?: THREE.Object3D;
  hand?: THREE.Object3D;
  muzzle?: THREE.Object3D;
  body?: THREE.Object3D;
  /** Drops the hero dead, after which `animate` leaves its bones alone. */
  fall?: ReturnType<typeof createFall>;
}

export interface HeroModel extends Body {
  /** 1 to draw the hero solid, less to see through it. */
  solid?: { value: number };
  /** What makes its body flash. */
  flash(): ShadedHero['uniforms'];
  status(): ShadedHero['uniforms'];
  object: THREE.Object3D;
  animate(pose: HeroPose, distant?: boolean, walls?: ReturnType<typeof createWalls> | null): void;
}

/** Gives a hero's parts their materials, and draws them over again for outlines and the x-ray. Returns what the hero's passes need. */
function dressHero(meshes: THREE.SkinnedMesh[], uniforms: ShadedHero['uniforms'], xray: THREE.Material) {
  const solids: THREE.Object3D[] = [], outlines: THREE.Object3D[] = [];
  /** Draws a mesh over again with another material. It is shown along with the part of the hero it repeats. */
  const over = (object: THREE.SkinnedMesh, material: THREE.Material, order: number) => {
    const mesh = new THREE.SkinnedMesh(object.geometry, material);
    mesh.bind(object.skeleton, object.bindMatrix);
    mesh.boundingSphere = object.boundingSphere;
    mesh.renderOrder = order;
    object.add(mesh);
    return mesh;
  };
  const isThinned = () => uniforms.solid.value < 1;
  for (const object of meshes) {
    const source = object.material as THREE.MeshStandardMaterial;
    const solid = !source.transparent && !source.userData.glass;
    const [material, ...layers] = heroLayers(source, object.geometry, uniforms,
      new THREE.Matrix4().multiplyMatrices(object.skeleton.bones[0].matrixWorld, object.skeleton.boneInverses[0]));
    object.material = material;
    if (solid && !source.alphaTest) {
      object.layers.enable(SOLID_LAYER);
      solids.push(object);
    }
    // Glass and glows go over all that is solid.
    object.renderOrder = HERO_ORDER + (solid ? 0 : 0.5);
    const drawn = [object, ...layers.map((layer, i) => over(object, layer, object.renderOrder + (i + 1) / 10))];
    if (solid) {
      outlines.push(...drawn.slice(1));
      for (const mesh of drawn) if ((mesh.material as THREE.Material).blending === THREE.NoBlending) thin(mesh, isThinned);
    }
    if (solid) over(object, xray, XRAY_ORDER);
  }
  return { solids, outlines };
}

/** Whether a hero's model can be read, once its clips are there too, which it is not drawn without. */
export const hasModel = async (heroId: number) => !!(await Promise.all([load(heroUrl(heroId)), loadLibrary(heroId, RANK.rest)]))[0];

/** Fetches a hero's model ahead of createHeroModel. Returns what the hero looks like. */
export async function preloadHero(heroId: number, isFirst: boolean) {
  loadLibrary(heroId, isFirst ? RANK.opening : RANK.rest);
  const gltf = await load(heroUrl(heroId), isFirst ? RANK.now : RANK.rest);
  if (!gltf) return null;
  const model = clone(gltf.scene);
  dressHero(skinnedMeshes(model), heroUniforms(), xrayMaterial('#fff'));
  return model;
}

async function createBody(
  id: number | string, rank: number, hero: HeroTrack, topologies: Replay['topologies'], sampleSeconds: number, uniforms: ShadedHero['uniforms'], xray: THREE.Material,
) {
  const [gltf, library, ragdoll] = await Promise.all([load(heroUrl(id), rank), loadLibrary(id, rank), typeof id === 'number' ? loadRagdoll(id) : null]);
  if (!gltf) return;
  await breathe();

  const model = clone(gltf.scene);
  const meshes = skinnedMeshes(model);
  if (!meshes.length) return;
  shareSkeletons(model);
  const bounds = fitBounds(model, HERO_SLACK);
  const equipment = createEquipment(model);
  const collide = createClothCollision(model);
  const { solids, outlines } = dressHero(meshes, uniforms, xray);
  gatherBones(model);

  const animate = heroAnimator(model, gltf.animations, hero, sampleSeconds, library, topologies);
  const contacts = footContacts(model, hero);
  const muzzle = weaponMuzzle(model, id);
  const bow = model.getObjectByName('crossbow_muzzle_fx');
  const fall = ragdoll ? createFall(model, ragdoll) : undefined;
  const parts: Body = {
    id, fall, library,
    shaded: { object: model, uniforms, solids, outlines, bounds: bounds.getBoundingSphere(new THREE.Sphere()) },
    head: model.getObjectByName('head'), hand: model.getObjectByName('hand_R'), muzzle, body: bodyPoint(model, id),
  };
  return {
    model, parts,
    animate(pose: HeroPose, scale: number, distant?: boolean, ground?: FootHeight) {
      parts.muzzle = pose.alternateForm ? bow : muzzle;
      model.visible = !pose.hidden;
      equipment(pose);
      const dead = Number.isFinite(pose.sinceDeath);
      if (!dead) fall?.rise();
      const floor = dead ? 0 : animate(pose, scale, ground).floor;
      collide?.(floor, distant);
      contacts(pose, ground);
    },
  };
}

/**
 * A hero's model in Source units, facing +X, with an x-ray copy in `xray` drawn over the map.
 * Null when there is no model for the hero.
 */
export async function createHeroModel(
  hero: HeroTrack, topologies: Replay['topologies'], sampleSeconds: number, scale: number, xray: THREE.Material, rank: number,
): Promise<HeroModel | null> {
  const uniforms = heroUniforms();
  const bodies = new Map(await Promise.all(bodiesOf(hero).map(async (name) => {
    const track = name ? { ...hero, recipes: hero.bodyRecipes?.[name] } : hero;
    return [name, await createBody(name ?? hero.heroId, rank, track, topologies, sampleSeconds, uniforms, xray)] as const;
  })));
  const own = bodies.get(undefined);
  if (!own) return null;
  // All of them at first, for the shaders to be readied.
  const models = [...bodies.values()].flatMap((body) => body?.model ?? []);
  const object = toSource(new THREE.Group().add(...models), scale);
  let shown: typeof own | undefined;
  const heroModel: HeroModel = {
    ...own.parts, object, solid: uniforms.solid, flash: () => uniforms, status: () => uniforms,
    animate(pose, distant, walls) {
      const body = bodies.get(pose.body) ?? own;
      if (body !== shown) {
        // A model out of the scene costs nothing.
        shown = body;
        object.children[0].clear().add(body.model);
      }
      setHeroSeconds(pose.sample * sampleSeconds);
      const ground = walls && !distant && !Number.isFinite(pose.sinceDeath) && grounded(hero.moves[Math.floor(pose.sample)])
        ? footGround(object, walls) : undefined;
      body.animate(pose, scale * (object.parent?.scale.x ?? 1), distant, ground);
      Object.assign(heroModel, body.parts);
    },
  };
  return heroModel;
}
