import * as THREE from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const loaded = new Map<string, Promise<GLTF | null>>();

// Units per second, from the spread of hero speeds in a match.
const IDLE_BELOW = 60;
const SPRINT_ABOVE = 480;
const RUN_SPEED = 300;
const SPRINT_SPEED = 600;
const FADE = 0.15;
const DIRECTIONS = ['n', 'nw', 'w', 'sw', 's', 'se', 'e', 'ne'];

// Heroes draw after the map and after their x-ray, in the transparent pass at full opacity, so the
// x-ray is depth-tested against the map alone and never against the hero's own body.
export const XRAY_ORDER = 1;
export const HERO_ORDER = 2;

/** Written by scripts/export-assets.mjs: meters, Y up, facing +Z. */
function load(url: string) {
  if (!loaded.has(url)) loaded.set(url, loader.loadAsync(url).catch(() => null));
  return loaded.get(url)!;
}

/** Wraps a glTF model, which is in meters with Y up, so it stands in Source units facing +X. */
function toSource(model: THREE.Object3D, scale: number) {
  // glTF (x, y, z) is Source (y, z, x) in meters.
  const units = scale / 0.0254;
  const object = new THREE.Group().add(model);
  object.matrixAutoUpdate = false;
  object.matrix.set(0, 0, units, 0, units, 0, 0, 0, 0, units, 0, 0, 0, 0, 0, 1);
  return object;
}

export interface ObjectiveModel {
  object: THREE.Object3D;
  animate(dt: number): void;
}

/** An objective's model, written by scripts/export-assets.mjs to game/objectives/, playing its idle clip if it has one. */
export async function createObjectiveModel(name: string): Promise<ObjectiveModel | null> {
  const gltf = await load(`game/objectives/${name}.glb`);
  if (!gltf) return null;
  const model = clone(gltf.scene);
  model.traverse((object) => {
    // Bounds do not follow the animation.
    if (object instanceof THREE.SkinnedMesh) object.frustumCulled = false;
  });
  const mixer = new THREE.AnimationMixer(model);
  const idle = gltf.animations.find((clip) => clip.name === 'idle');
  if (idle) mixer.clipAction(idle).play();
  return { object: toSource(model, 1), animate: (dt) => mixer.update(dt) };
}

export interface HeroModel {
  object: THREE.Object3D;
  /** Plays the clip for this velocity, in Source units per second, relative to the hero's facing. */
  animate(forward: number, left: number, dt: number): void;
}

/**
 * A hero's model in Source units, facing +X, with an x-ray copy in `xray` drawn over the map.
 * Null when there is no model for the hero.
 */
export async function createHeroModel(heroId: number, scale: number, xray: THREE.Material): Promise<HeroModel | null> {
  const gltf = await load(`game/heroes/${heroId}.glb`);
  if (!gltf) return null;

  const model = clone(gltf.scene);
  const meshes: THREE.SkinnedMesh[] = [];
  model.traverse((object) => {
    if (object instanceof THREE.SkinnedMesh) meshes.push(object);
  });
  if (!meshes.length) return null;
  for (const object of meshes) {
    // Bounds do not follow the animation.
    object.frustumCulled = false;
    (object.material as THREE.Material).transparent = true;
    object.renderOrder = HERO_ORDER;
    const ghost = new THREE.SkinnedMesh(object.geometry, xray);
    ghost.bind(object.skeleton, object.bindMatrix);
    ghost.frustumCulled = false;
    ghost.renderOrder = XRAY_ORDER;
    object.parent!.add(ghost);
  }

  const object = toSource(model, scale);

  const mixer = new THREE.AnimationMixer(model);
  const actions = new Map(gltf.animations.map((clip) => [clip.name, mixer.clipAction(clip)]));
  let current: THREE.AnimationAction | undefined;

  return {
    object,
    animate(forward, left, dt) {
      const speed = Math.hypot(forward, left);
      let name = 'idle';
      let rate = 1;
      if (speed >= IDLE_BELOW) {
        const sprint = speed > SPRINT_ABOVE && actions.has('sprint') && forward > speed * 0.7;
        const sector = Math.round(Math.atan2(left, forward) / (Math.PI / 4));
        name = sprint ? 'sprint' : `run_${DIRECTIONS[(sector + 8) % 8]}`;
        rate = THREE.MathUtils.clamp(speed / (sprint ? SPRINT_SPEED : RUN_SPEED), 0.5, 1.6);
      }
      const next = actions.get(name) ?? actions.get('idle');
      if (next && next !== current) {
        next.reset().fadeIn(FADE).play();
        current?.fadeOut(FADE);
        current = next;
      }
      if (current) current.timeScale = rate;
      mixer.update(dt);
    },
  };
}
