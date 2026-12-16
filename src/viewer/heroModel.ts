import * as THREE from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

import { DUCKED, ON_GROUND, ZIPLINE } from '../replay/types.ts';
import type { Team } from '../replay/types.ts';

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const loaded = new Map<string, Promise<GLTF | null>>();

// Units per second, from the spread of hero speeds in a match.
const IDLE_BELOW = 60;
const SPRINT_ABOVE = 480;
const RUN_SPEED = 300;
const SPRINT_SPEED = 600;
const FADE = 0.15;
// Upper-body clips weigh this much against the run or idle under them, which still moves the hips.
const OVERLAY_WEIGHT = 4;
// How long the shoot clip holds after the last shot, in seconds.
const SHOOT_HOLD = 0.3;
const TROOPER_RUN_SPEED = 400;
const DIRECTIONS = ['n', 'nw', 'w', 'sw', 's', 'se', 'e', 'ne'];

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
  shareSkeletons(model);
  fitBounds(model, OBJECTIVE_SLACK);
  model.traverse((object) => {
    object.castShadow = object.receiveShadow = object instanceof THREE.Mesh;
  });
  const mixer = new THREE.AnimationMixer(model);
  const idle = gltf.animations.find((clip) => clip.name === 'idle');
  if (idle) mixer.clipAction(idle).play();
  return { object: toSource(model, 1), animate: (dt) => mixer.update(dt) };
}

/** What a hero is doing besides moving. */
export interface HeroPose {
  /** ON_GROUND, DUCKED and ZIPLINE bits. */
  moves: number;
  /** Seconds since the hero last fired, its last signature cast, and its death; Infinity for never. */
  sinceShot: number;
  sinceCast: number;
  sinceDeath: number;
}

export interface HeroModel {
  object: THREE.Object3D;
  /** Whether the model has a death clip to play where the hero fell. */
  canDie: boolean;
  /** Plays the clips for this pose and velocity, in Source units per second, relative to the hero's facing. */
  animate(forward: number, left: number, pose: HeroPose, dt: number): void;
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
  shareSkeletons(model);
  fitBounds(model, HERO_SLACK);
  for (const object of meshes) {
    object.castShadow = object.receiveShadow = true;
    (object.material as THREE.Material).transparent = true;
    object.renderOrder = HERO_ORDER;
    const ghost = new THREE.SkinnedMesh(object.geometry, xray);
    ghost.bind(object.skeleton, object.bindMatrix);
    ghost.boundingSphere = object.boundingSphere;
    ghost.renderOrder = XRAY_ORDER;
    object.parent!.add(ghost);
  }

  const object = toSource(model, scale);

  const mixer = new THREE.AnimationMixer(model);
  const actions = new Map(gltf.animations.map((clip) => [clip.name, mixer.clipAction(clip)]));
  let current: THREE.AnimationAction | undefined;
  const shoot = actions.get('shoot')?.setEffectiveWeight(OVERLAY_WEIGHT).play();
  if (shoot) shoot.enabled = false;
  const cast = actions.get('cast')?.setLoop(THREE.LoopOnce, 1);
  const death = actions.get('death')?.setLoop(THREE.LoopOnce, 1);
  if (death) death.clampWhenFinished = true;

  return {
    object,
    canDie: !!death,
    animate(forward, left, { moves, sinceShot, sinceCast, sinceDeath }, dt) {
      if (sinceDeath < Infinity && death) {
        if (current !== death) {
          death.reset().play();
          current?.stop();
          current = death;
        }
        if (shoot) shoot.enabled = false;
        cast?.stop();
        death.time = Math.min(sinceDeath, death.getClip().duration);
        mixer.update(0);
        return;
      }

      const speed = Math.hypot(forward, left);
      let name = 'idle';
      let rate = 1;
      if (moves & ZIPLINE && actions.has('zipline')) {
        name = 'zipline';
      } else if (!(moves & ON_GROUND) && actions.has('air')) {
        name = 'air';
      } else if (moves & DUCKED && speed >= IDLE_BELOW && actions.has('slide')) {
        name = 'slide';
      } else if (speed >= IDLE_BELOW) {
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

      if (shoot) shoot.enabled = sinceShot < SHOOT_HOLD;
      if (cast) {
        const playing = sinceCast < cast.getClip().duration;
        if (playing && !cast.isRunning()) cast.reset().setEffectiveWeight(OVERLAY_WEIGHT).play();
        if (playing) cast.time = sinceCast;
        else cast.stop();
      }
      mixer.update(dt);
    },
  };
}

export interface TrooperModel {
  object: THREE.Object3D;
  /** Runs at this speed in Source units per second, or idles, shooting if `shooting`. */
  animate(speed: number, shooting: boolean, dt: number): void;
}

/** Makes lane troopers of this team, written by scripts/export-assets.mjs to game/troopers/. */
export async function trooperFactory(team: Team): Promise<(() => TrooperModel) | null> {
  const gltf = await load(`game/troopers/${team === 1 ? 'sapphire' : 'amber'}.glb`);
  return gltf && (() => createTrooperModel(gltf));
}

function createTrooperModel(gltf: GLTF): TrooperModel {
  const model = clone(gltf.scene);
  shareSkeletons(model);
  fitBounds(model, TROOPER_SLACK);
  // Dozens of troopers would each be drawn again into the shadow map, for shadows too small to matter.
  model.traverse((object) => {
    object.receiveShadow = object instanceof THREE.SkinnedMesh;
  });
  const mixer = new THREE.AnimationMixer(model);
  const action = (name: string) => {
    const clip = gltf.animations.find((c) => c.name === name);
    return clip ? mixer.clipAction(clip) : undefined;
  };
  const idle = action('idle')?.play();
  const run = action('run')?.play();
  const shoot = action('shoot')?.setEffectiveWeight(OVERLAY_WEIGHT).play();
  // Troopers start their clips at different points, or a wave moves in step.
  mixer.setTime(Math.random() * 2);
  return {
    object: toSource(model, 1.1),
    animate(speed, shooting, dt) {
      const running = speed >= IDLE_BELOW;
      // Disabled actions cost nothing, where a weight of 0 is still sampled.
      if (idle) idle.enabled = !running;
      if (run) {
        run.enabled = running;
        run.timeScale = THREE.MathUtils.clamp(speed / TROOPER_RUN_SPEED, 0.5, 1.6);
      }
      if (shoot) shoot.enabled = shooting;
      mixer.update(dt);
    },
  };
}
