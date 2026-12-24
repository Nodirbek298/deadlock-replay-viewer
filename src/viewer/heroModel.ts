import * as THREE from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

import { bindCloth, createClothCollision } from '../animation/cloth.ts';
import { loadAsset } from './assets.ts';
import { applyLight } from './lighting.ts';
import { createEquipment } from './equipment.ts';
import { heroAnimator, OVERLAY_WEIGHT } from '../animation/animator.ts';
import { mergeMoves, needsFall, prepareClip, REFERENCE_RIG, sharedClips } from '../animation/clips.ts';
import { createTrooperMotion } from '../animation/trooper.ts';
import type { HeroPose, TrooperAttack } from '../replay/timeline.ts';
import { MANTLE, ON_GROUND, ZIPLINE } from '../replay/types.ts';
import type { HeroTrack, Team } from '../replay/types.ts';

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const loaded = new Map<string, Promise<GLTF | null>>();

/**
 * Skinned meshes are culled by fixed bounds, since three.js does not follow the animation. All parts
 * of a model share one: the skinned rest pose's, widened to hold the poses the clips reach. Parts
 * such as hair or props wander far from their own rest bounds, and the raw geometry's are no use at
 * all, as its vertices are not in the space the skeleton puts them in.
 */
function fitBounds(model: THREE.Object3D, slack: number) {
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

/**
 * Each part of a loaded model has a skeleton of its own over the same bones, and three.js works out
 * and uploads every skeleton's bone matrices each frame; parts that bind the bones alike share one.
 */
function shareSkeletons(model: THREE.Object3D) {
  const shared: THREE.Skeleton[] = [];
  for (const mesh of skinnedMeshes(model)) {
    const { bones, boneInverses } = mesh.skeleton;
    const same = shared.find((skeleton) => skeleton.bones.length === bones.length
      && skeleton.bones.every((bone, i) => bone === bones[i] && skeleton.boneInverses[i].equals(boneInverses[i])));
    if (same) mesh.skeleton = same;
    else shared.push(mesh.skeleton);
  }
}

// Some hero clips carry the whole body well away from the rest pose; troopers and objectives stay close to it.
const HERO_SLACK = 4;
const TROOPER_SLACK = 1.5;
const OBJECTIVE_SLACK = 1.5;

// Heroes draw after the map and after their x-ray, in the transparent pass at full opacity, so the
// x-ray is depth-tested against the map alone and never against the hero's own body.
export const XRAY_ORDER = 1;
export const HERO_ORDER = 2;

/** Movement clips, a gzipped GLB without meshes. Heroes that have none keep the clips of their model. */
async function loadMoves(url: string) {
  try {
    const { body } = new Response(await loadAsset(url));
    const bytes = await new Response(body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    return (await loader.parseAsync(bytes, '')).animations;
  } catch {
    return [];
  }
}

const loadModel = async (url: string) => loader.parseAsync(await loadAsset(url), '');

async function loadHero(url: string) {
  const [gltf, moves] = await Promise.all([loadModel(url), loadMoves(url.replace('/heroes/', '/moves/').replace('.glb', '.bin'))]);
  mergeMoves(gltf, moves);
  bindCloth(gltf);
  return gltf;
}

/** Written by scripts/export-assets.mjs: meters, Y up, facing +Z. */
export function load(url: string) {
  if (!loaded.has(url)) loaded.set(url, (url.startsWith('game/heroes/') ? loadHero(url) : loadModel(url)).catch(() => null));
  return loaded.get(url)!;
}

/** Wraps a glTF model, which is in meters with Y up, so it stands in Source units facing +X. */
function toSource(model: THREE.Object3D, scale: number) {
  // glTF (x, y, z) is Source (y, z, x) in meters.
  const object = new THREE.Group().add(model);
  // Attachments need the current parent transform before the renderer traverses the scene.
  object.quaternion.set(0.5, 0.5, 0.5, 0.5);
  object.scale.setScalar(scale / 0.0254);
  return object;
}

export const objectiveUrl = (name: string) => `game/objectives/${name}.glb`;
export const trooperUrl = (team: Team) => `game/troopers/${team === 1 ? 'sapphire' : 'amber'}.glb`;

export interface ObjectiveModel {
  object: THREE.Object3D;
  animate(seconds: number, mask?: number): void;
}

export function patronMeshes(model: THREE.Object3D) {
  const beams: { mesh: THREE.Mesh; bit: number }[] = [];
  const standard: THREE.Mesh[] = [], alternate: THREE.Mesh[] = [];
  model.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    const beam = /^patron_amberpatron_amber_beam([1-4])_model/.exec(object.name);
    if (beam) beams.push({ mesh: object, bit: 1 << Number(beam[1]) });
    if (object.name.startsWith('patron_sapphirebase_model')) standard.push(object);
    if (object.name.startsWith('patron_sapphirephase3_model')) alternate.push(object);
  });
  return (mask = 1) => {
    for (const { mesh, bit } of beams) mesh.visible = !!(mask & bit);
    const switched = alternate.length > 0 && mask === 2;
    for (const mesh of standard) mesh.visible = !switched;
    for (const mesh of alternate) mesh.visible = switched;
  };
}

/** An objective's model, written by scripts/export-assets.mjs to game/objectives/, playing its idle clip if it has one. */
export async function createObjectiveModel(name: string): Promise<ObjectiveModel | null> {
  const gltf = await load(objectiveUrl(name));
  if (!gltf) return null;
  const model = clone(gltf.scene);
  shareSkeletons(model);
  fitBounds(model, OBJECTIVE_SLACK);
  const parts = name.startsWith('patron_') ? patronMeshes(model) : undefined;
  parts?.();
  model.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const cloak = object.material.name === 'patron_amber_coat';
    if (cloak) {
      const material = object.material = (object.material as THREE.MeshStandardMaterial).clone();
      material.alphaTest = 0;
      material.transparent = true;
      material.depthWrite = false;
      // The coat uses grain as an opacity mask. Average it before it shimmers into isolated pixels.
      material.onBeforeCompile = (shader) => {
        applyLight(shader);
        shader.vertexShader = 'varying float cloakFade;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
          #include <begin_vertex>
          cloakFade = smoothstep(-1.0, 0.6, position.y);
        `);
        shader.fragmentShader = 'varying float cloakFade;\n' + shader.fragmentShader.replace('#include <map_fragment>', `
          #ifdef USE_MAP
            diffuseColor *= texture2D(map, vMapUv, 2.25);
          #endif
          diffuseColor.a *= cloakFade;
        `);
      };
    }
    if (!cloak) object.material.onBeforeCompile = applyLight;
    object.castShadow = object.receiveShadow = !cloak;
  });
  const mixer = new THREE.AnimationMixer(model);
  const idle = gltf.animations.find((clip) => clip.name === 'idle');
  if (idle) mixer.clipAction(idle).play();
  return {
    object: toSource(model, 1),
    animate(seconds, mask) {
      parts?.(mask);
      mixer.setTime(seconds);
    },
  };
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

export function grounded(flags: number) {
  return !!(flags & ON_GROUND) && !(flags & (ZIPLINE | MANTLE));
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
  return ({ sample, sinceDeath }: Pick<HeroPose, 'sample' | 'sinceDeath'>) => {
    const i = Math.floor(sample);
    const flags = hero.moves[i];
    for (const { ankle, toe, shadow } of feet) {
      shadow.visible = false;
      if (Number.isFinite(sinceDeath) || !hero.health[i] || !grounded(flags) || model.rotation.x) continue;
      model.worldToLocal(ankle.getWorldPosition(heel));
      model.worldToLocal(toe.getWorldPosition(tip));
      const height = Math.min(heel.y, tip.y) + model.position.y;
      if (height > 0.35) continue;
      shadow.material.opacity = 0.62 * (1 - THREE.MathUtils.smoothstep(height, 0.04, 0.35));
      shadow.position.lerpVectors(heel, tip, 0.55).setY(0.025 - model.position.y);
      shadow.rotation.y = Math.atan2(tip.x - heel.x, tip.z - heel.z);
      shadow.scale.set(0.22, 1, 0.2 + Math.hypot(tip.x - heel.x, tip.z - heel.z));
      shadow.visible = true;
    }
  };
}

// Approximate missing vertex paint from the bundled portraits.
const TINTS: Record<string, string> = {
  mcginnisbody_3: '#9c3926',
  miragehand: '#80b69f',
  pocket_hair: '#2a2326',
  doorman_hair: '#a5442e',
  doorman_door: '#883c2d',
  geist_hair: '#ebe3cf',
  ratking_vc: '#5a4842',
  ratking_vc_fur: '#82705e',
  ratking_ult_diorama: '#7c5b36',
  chessmaster_vc_hair: '#e5dace',
  unicorn_vc: '#aca1e3',
  vindicta_head: '#93aff5',
  wraith_head: '#895d53',
};

export function prepareHeroMaterial(material: THREE.MeshStandardMaterial, part: string) {
  // Render after the silhouette without interpreting unused glTF alpha as translucency.
  if (!material.transparent) {
    if (!material.alphaTest) material.opacity = 1;
    material.blending = THREE.NoBlending;
    material.transparent = true;
    material.forceSinglePass = true;
  }
  if (!material.map && !material.vertexColors && material.color.getHex() === 0xffffff) {
    const tint = TINTS[part] ?? TINTS[material.name];
    if (tint) material.color.set(tint);
  }
  if (material.map) material.map.anisotropy = 8;
  if (material.normalMap) material.normalMap.anisotropy = 4;
}

// These rigs have a zero-length weaponTip at the grip. Offsets are in local meters.
const emitters: Record<number, [string, number, number, number]> = {
  67: ['weapon', 0, 0.25, 0.18],
  79: ['weapon', 0, 0.217, 0.2],
  81: ['attachHand_L', 0, 0, 0],
  85: ['weapon', 0, 0.24, 0.12],
  86: ['brush_chain_4', 0.1, 0, 0],
};

export function weaponMuzzle(model: THREE.Object3D, id: number) {
  const socket = model.getObjectByName('muzzle_flash') ?? model.getObjectByName('muzzle_fx') ?? model.getObjectByName('muzzle_fx_attach');
  if (socket || !emitters[id]) return socket;
  const [name, x, y, z] = emitters[id];
  const bone = model.getObjectByName(name);
  if (!bone || !(x || y || z)) return bone;
  const point = new THREE.Object3D();
  point.position.set(x, y, z);
  bone.add(point);
  return point;
}

// The spectator renders the followed hero with a narrower lens than the street.
export function heroLens() {
  const lens = new THREE.Vector3(1, 0, 0);
  let camera: THREE.PerspectiveCamera | undefined;
  return {
    update(view?: THREE.PerspectiveCamera, anchor?: THREE.Vector3, weight = 0) {
      camera = view;
      const scale = view ? 1 + 0.44 * THREE.MathUtils.smoothstep(view.fov, 55, 84) : 1;
      lens.set(scale, 0, 0);
      if (view && anchor && weight) {
        anchor.project(view);
        const shift = (1 - scale) * weight;
        lens.set(scale, anchor.x * shift, anchor.y * shift);
      }
    },
    project(point: THREE.Vector3) {
      if (!camera) return point;
      point.applyMatrix4(camera.matrixWorldInverse);
      point.z /= lens.x;
      point.applyMatrix4(camera.projectionMatrix);
      point.x += lens.y;
      point.y += lens.z;
      return point.unproject(camera);
    },
    compile(shader: THREE.WebGLProgramParametersWithUniforms) {
      applyLight(shader);
      shader.uniforms.heroLens = { value: lens };
      shader.vertexShader = 'uniform vec3 heroLens;\n' + shader.vertexShader.replace('#include <project_vertex>', `
        #include <project_vertex>
        gl_Position = projectionMatrix * vec4(mvPosition.xy, mvPosition.z / heroLens.x, 1.0);
        gl_Position.xy += gl_Position.w * heroLens.yz;
      `);
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
        float rim = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 3.0);
        outgoingLight += diffuseColor.rgb * 0.25 + rim * vec3(0.22, 0.17, 0.12);
        #include <opaque_fragment>
      `);
    },
  };
}

export interface HeroModel {
  lens?: ReturnType<typeof heroLens>;
  head?: THREE.Object3D;
  hand?: THREE.Object3D;
  muzzle?: THREE.Object3D;
  rearExtent: number;
  object: THREE.Object3D;
  animate(pose: HeroPose, view?: THREE.PerspectiveCamera): void;
}

const lacksClips = (gltf: GLTF) => needsFall(gltf.animations) || !gltf.animations.some((clip) => clip.name === 'shoot');

/** Fetches a hero's model, and the one it borrows clips from, ahead of createHeroModel. */
export async function preloadHero(heroId: number) {
  const gltf = await load(`game/heroes/${heroId}.glb`);
  if (gltf && lacksClips(gltf)) load(`game/heroes/${REFERENCE_RIG}.glb`);
}

/**
 * A hero's model in Source units, facing +X, with an x-ray copy in `xray` drawn over the map.
 * Null when there is no model for the hero.
 */
export async function createHeroModel(hero: HeroTrack, sampleSeconds: number, scale: number, xray: THREE.Material): Promise<HeroModel | null> {
  const gltf = await load(`game/heroes/${hero.heroId}.glb`);
  if (!gltf) return null;

  const model = clone(gltf.scene);
  const meshes = skinnedMeshes(model);
  if (!meshes.length) return null;
  shareSkeletons(model);
  const bounds = fitBounds(model, HERO_SLACK);
  const equipment = createEquipment(model);
  const collide = createClothCollision(model);
  const lens = heroLens();
  const grip = hero.ziplineOffset && new THREE.Vector3(...hero.ziplineOffset);
  const support = new THREE.Vector3();
  for (const object of meshes) {
    if (!object.visible) continue;
    object.castShadow = object.receiveShadow = true;
    const material = (object.material as THREE.MeshStandardMaterial).clone();
    prepareHeroMaterial(material, object.name);
    material.onBeforeCompile = lens.compile;
    object.material = material;
    object.renderOrder = HERO_ORDER;
    const ghost = new THREE.SkinnedMesh(object.geometry, xray);
    ghost.bind(object.skeleton, object.bindMatrix);
    ghost.boundingSphere = object.boundingSphere;
    ghost.renderOrder = XRAY_ORDER;
    // The silhouette inherits the same visibility as the equipped part.
    object.add(ghost);
  }

  const reference = lacksClips(gltf) ? await load(`game/heroes/${REFERENCE_RIG}.glb`) : null;
  const clips = reference ? sharedClips(model, gltf.animations, reference) : gltf.animations;
  const animate = heroAnimator(model, clips, hero, sampleSeconds);
  const object = toSource(model, scale);
  const contacts = footContacts(model, hero);
  const muzzle = weaponMuzzle(model, hero.heroId);
  const bow = model.getObjectByName('crossbow_muzzle_fx');
  const heroModel: HeroModel = {
    object, lens, head: model.getObjectByName('head'), hand: model.getObjectByName('hand_R'), rearExtent: -bounds.min.z / 0.0254,
    muzzle,
    animate(pose, view) {
      heroModel.muzzle = pose.alternateForm ? bow : muzzle;
      equipment(pose);
      const group = object.parent;
      const { slide, riding } = animate(pose, scale * (group?.scale.x ?? 1));
      if (view && group) {
        if (grip && riding) group.localToWorld(support.copy(grip).divideScalar(group.scale.x));
        else if (slide) group.getWorldPosition(support);
      }
      lens.update(view, group ? support : undefined, grip && riding ? riding : slide);
      collide?.(slide);
      contacts(pose);
    },
  };
  return heroModel;
}

export interface TrooperModel {
  object: THREE.Object3D;
  muzzle?: THREE.Object3D;
  animate(speed: number, attack: TrooperAttack, seconds: number, stride: number, death: number): void;
}

/** Makes lane troopers of this team, written by scripts/export-assets.mjs to game/troopers/. */
export async function trooperFactory(team: Team): Promise<(() => TrooperModel) | null> {
  const gltf = await load(trooperUrl(team));
  return gltf && (() => createTrooperModel(gltf));
}

export function createTrooperModel(gltf: GLTF): TrooperModel {
  const model = clone(gltf.scene);
  shareSkeletons(model);
  fitBounds(model, TROOPER_SLACK);
  // Dozens of troopers would each be drawn again into the shadow map, for shadows too small to matter.
  const materials = skinnedMeshes(model).map((mesh) => {
    mesh.receiveShadow = true;
    const material = (mesh.material as THREE.Material).clone();
    material.opacity = 1;
    material.alphaHash = true;
    material.onBeforeCompile = applyLight;
    mesh.material = material;
    return material;
  });
  const spine = model.getObjectByName('spine_0');
  const upright = new THREE.Quaternion();
  let bent = false;
  const mixer = new THREE.AnimationMixer(model);
  const action = (name: string) => {
    const clip = gltf.animations.find((c) => c.name === name);
    return clip ? mixer.clipAction(name === 'shoot' ? prepareClip(clip) : clip) : undefined;
  };
  const idle = action('idle')?.play();
  const run = action('run')?.play();
  const shoot = action('shoot')?.play();
  const recoil = shoot?.blendMode === THREE.AdditiveAnimationBlendMode ? 1 : OVERLAY_WEIGHT;
  const motion = createTrooperMotion(model);
  return {
    object: toSource(model, 1.1),
    muzzle: motion?.muzzle,
    animate(speed, attack, seconds, stride, death) {
      motion?.restore();
      const { sinceShot } = attack;
      if (bent) {
        spine?.quaternion.copy(upright);
        model.rotation.x = model.position.y = 0;
      }
      const alive = 1 - THREE.MathUtils.smoothstep(death, 0, 0.2);
      const running = THREE.MathUtils.smoothstep(speed, 30, 100) * alive;
      if (idle) {
        idle.weight = 1 - running;
        idle.time = seconds % (idle.getClip().duration || 1);
      }
      if (run) {
        run.weight = running;
        run.time = stride % (run.getClip().duration || 1);
      }
      if (shoot) {
        shoot.enabled = alive > 0 && sinceShot < shoot.getClip().duration;
        shoot.weight = alive * recoil * 0.3 * attack.aim;
        shoot.time = Math.min(sinceShot, shoot.getClip().duration);
      }
      mixer.update(0);
      if (!death) motion?.apply(attack);
      if (!death && !bent) return;
      bent = death > 0;
      const fall = THREE.MathUtils.smoothstep(death, 0, 0.66);
      model.rotation.x = -1.6 * fall;
      // Both bundled rigs pivot around the rear heel, 30 cm behind the root.
      model.position.y = -0.3 * Math.sin(model.rotation.x);
      if (spine && bent) {
        upright.copy(spine.quaternion);
        spine.rotateZ(0.24 * Math.sin(fall * Math.PI));
      }
      const opacity = 1 - THREE.MathUtils.smoothstep(death, 0.65, 1);
      for (const material of materials) material.opacity = opacity;
    },
  };
}
