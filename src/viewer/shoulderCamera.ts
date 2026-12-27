import * as THREE from 'three';

import { sampleHero, TELEPORT_SPEED } from '../replay/sample.ts';
import type { HeroState } from '../replay/sample.ts';
import { bodyAt } from '../replay/timeline.ts';
import { DUCKED, MANTLE, ON_GROUND, SLIDE } from '../replay/types.ts';
import type { HeroTrack, Replay } from '../replay/types.ts';
import { aimAt, applyCameraLag, approach, cameraAt, verticalFov } from '../replay/zoom.ts';
import cameras from './cameras.json' with { type: 'json' };
import { createSolid } from './walls.ts';

type Solid = ReturnType<typeof createSolid>;

/** Where a hero's model puts the camera, in Source units. A view is how far right, then how far back looking up, level and down. */
interface HeroCamera {
  /** Height of the point the camera turns around, standing and crouching. */
  pivot: number[];
  far: number[];
  /** The view that walls all around push the camera to. */
  near: number[];
  aim: number[];
  /** The bone, and the point on it, that the camera watches a body by. */
  body?: (string | number)[];
}

// The game's stand-in for a hero without camera positions.
const PLAIN: HeroCamera = { pivot: [86, 55], far: [34, 135, 135, 135], near: [10, 10, 10, 10], aim: [34, 110, 110, 110] };
export const heroCamera = (body: number | string) => (cameras as Record<string, HeroCamera>)[body] ?? PLAIN;

/** How far back a view is at the recorded pitch, where 90 looks straight down. */
export function distanceAt([, up, level, down]: number[], pitch: number) {
  const tilt = Math.min(1, Math.abs(pitch) / 90);
  return THREE.MathUtils.lerp(level, pitch > 0 ? down : up, 0.5 - 0.5 * Math.cos(Math.PI * tilt));
}

const CROUCH_RATE = 80;
const isLow = (flags: number) => !!(flags & SLIDE) || (flags & (DUCKED | ON_GROUND)) === (DUCKED | ON_GROUND);
// A tuck in the air and a climb shorten the player's collision capsule without lowering the camera.
const headHeight = (flags: number) => flags & (DUCKED | SLIDE | MANTLE) ? 44 : 92;

/** 1 while standing, 0 while crouched or sliding, and in between on the way. */
export function standing(moves: Uint16Array, sample: number, sampleSeconds: number) {
  const now = Math.floor(sample);
  // The whole way takes 0.112 seconds.
  const from = Math.max(0, now - Math.ceil(0.25 / sampleSeconds));
  let weight = isLow(moves[from]) ? 0 : 1;
  for (let i = from; i <= now; i++) {
    weight = approach(weight, isLow(moves[i]) ? 0 : 1, CROUCH_RATE, Math.min(1, sample - i) * sampleSeconds);
  }
  return weight;
}

/** Seconds since a living hero came back, at most 1. */
function sinceRespawn(health: Uint16Array, sample: number, sampleSeconds: number) {
  const now = Math.floor(sample);
  const first = Math.max(0, now - Math.ceil(1 / sampleSeconds));
  for (let i = now; i >= first; i--) if (!health[i]) return (sample - i - 1) * sampleSeconds;
  return 1;
}

export const DOLLY_LEVELS = 16;

/** How far the watcher has zoomed out: `out` leaves the shoulder and `along` goes on to the farthest view, both 0 to 1. */
export interface Dolly {
  out: number;
  along: number;
}

/** The recorded player goes back to the base this long after a death. */
export const BODY_SECONDS = 4;
const BODY_DISTANCE = 300;

export interface ShoulderView {
  /** The recorded player, who leaves the body a few seconds after a death. */
  state: HeroState;
  /** The point the camera turns around. */
  pivot: THREE.Vector3;
  /** Top of the player's collision capsule, from where the walls around are felt. */
  top: THREE.Vector3;
  back: number;
  right: number;
  up: number;
  /** The view that walls all around push the camera to. */
  closeBack: number;
  closeRight: number;
  fov: number;
}

export const createShoulderView = (): ShoulderView => ({
  state: {} as HeroState, pivot: new THREE.Vector3(), top: new THREE.Vector3(),
  back: 0, right: 0, up: 0, closeBack: 0, closeRight: 0, fov: 0,
});

/** Whether a dead player is still where the hero died. */
function waits({ pos }: HeroTrack, sample: number, samples: number) {
  const a = Math.floor(sample) * 3, b = Math.floor(sample - samples) * 3;
  return Math.hypot(pos[a] - pos[b], pos[a + 1] - pos[b + 1], pos[a + 2] - pos[b + 2]) < 500;
}

/** Where the game puts the camera behind a followed hero with no walls around, in replay coordinates. */
export function shoulderView(replay: Replay, hero: HeroTrack, tick: number, dolly: Dolly, view: ShoulderView,
  death?: { seconds: number; body: THREE.Vector3 }) {
  const { lerp } = THREE.MathUtils;
  const { tickRate, ticksPerSample } = replay;
  const { state, pivot, top } = view;
  sampleHero(replay, hero, tick, state);
  const pitch = state.cameraPitch;
  const sampleSeconds = ticksPerSample / tickRate;
  const sample = Math.min(tick / ticksPerSample, replay.sampleCount - 1);
  const pose = heroCamera(bodyAt(hero, tick) ?? hero.heroId);
  const upright = standing(hero.moves, sample, sampleSeconds);
  const aim = aimAt(hero, tick, tickRate);
  const recorded = cameraAt(hero, tick, tickRate,
    lerp(distanceAt(pose.far, pitch), distanceAt(pose.aim, pitch), aim), lerp(pose.far[0], pose.aim[0], aim));

  view.back = lerp(recorded.back, lerp(80, 330, dolly.along), dolly.out);
  view.right = recorded.right * (1 - dolly.out);
  view.up = recorded.up * (1 - dolly.out);
  view.closeBack = lerp(distanceAt(pose.near, pitch), 10, dolly.out);
  view.closeRight = pose.near[0] * (1 - dolly.out);
  view.fov = lerp(recorded.fov, 90, dolly.out);
  const height = lerp(pose.pivot[1], pose.pivot[0], upright) * lerp(1, lerp(0.75, 1, dolly.along), dolly.out);

  pivot.set(state.x, state.y, state.z);
  top.copy(pivot).z += headHeight(hero.moves[Math.floor(sample)]);
  if (state.health) {
    pivot.z += height;
    const returning = approach(1, 0, 1, sinceRespawn(hero.health, sample, sampleSeconds));
    view.back = lerp(view.back, 150, returning);
    view.fov *= lerp(1, 0.8, returning);
  } else if (death && death.seconds < BODY_SECONDS && waits(hero, sample, death.seconds / sampleSeconds)) {
    const leaving = approach(0, 1, 1, death.seconds);
    pivot.z += height;
    pivot.lerp(death.body, leaving).z += 0.85 * height * leaving;
    view.back = lerp(view.back, BODY_DISTANCE, leaving);
    view.right *= 1 - leaving;
  } else {
    pivot.z += 0.55 * height;
    view.back *= 1.21;
    view.right = 0;
  }
  return view;
}

/** What stops the camera of one hero: the map's collision without the props that this player walks through. */
export function heroSolid(tiles: THREE.BufferGeometry[], replay: Replay, hero: HeroTrack, world: THREE.Object3D) {
  const solid = createSolid(tiles);
  const { tickRate, ticksPerSample, sampleCount } = replay;
  const { health, moves, pos } = hero;
  const stride = Math.max(1, Math.round(tickRate / 16 / ticksPerSample));
  const reach = TELEPORT_SPEED * stride * ticksPerSample / tickRate;
  const from = new THREE.Vector3();
  const to = new THREE.Vector3();
  let walking = false;
  for (let i = 0; i < sampleCount; i += stride) {
    // Just below the top of the head, which may touch a ceiling.
    to.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2] + headHeight(moves[i]) - 8);
    world.localToWorld(to);
    const step = from.distanceTo(to);
    if (walking && health[i] && step > 0 && step < reach) solid.walk(from, to);
    walking = !!health[i];
    from.copy(to);
  }
  return solid;
}

const CAPSULE_RADIUS = 20;
const SENSOR_RANGE = 110;
const SENSOR_BOX = new THREE.Vector3(2, 1, 2).multiplyScalar(SENSOR_RANGE);
const SENSOR_CONE = Math.cos(75 * Math.PI / 180);
const HARD_RADIUS = 16;
const PIVOT_RADIUS = (8.25 + CAPSULE_RADIUS) / 2;

// Spread evenly over a sphere. They reach half as far up and down, so level ground does not count as a wall.
const sensors = Array.from({ length: 128 }, (_, i) => {
  const y = 1 - (2 * i + 1) / 128;
  const turn = i * Math.PI * (3 - Math.sqrt(5));
  const direction = new THREE.Vector3(Math.cos(turn) * Math.sqrt(1 - y * y), y, Math.sin(turn) * Math.sqrt(1 - y * y));
  const ray = direction.clone().setY(y / 2);
  const reach = SENSOR_RANGE * ray.length();
  return { direction, ray: ray.normalize(), reach };
});

const boom = new THREE.Vector3();
const across = new THREE.Vector3();
const over = new THREE.Vector3();
const ray = new THREE.Vector3();
const region = new THREE.Box3();

/** How far a sensor gets, from 0 to 1. */
function free(solid: Solid, from: THREE.Vector3, { ray, reach }: typeof sensors[number], normal?: THREE.Vector3) {
  const range = SENSOR_RANGE * solid.trace(from, ray, reach, normal) / reach;
  return Math.max(0, (range - CAPSULE_RADIUS) / (SENSOR_RANGE - CAPSULE_RADIUS));
}

/** How open it is around `from` on the side of `direction`, from 0 to 1, so that the camera comes in smoothly as walls get near. */
export function openness(solid: Solid, from: THREE.Vector3, direction: THREE.Vector3) {
  solid.around(region.setFromCenterAndSize(from, SENSOR_BOX));
  let sum = 0;
  let total = 0;
  for (const sensor of sensors) {
    const x = (sensor.direction.dot(direction) - SENSOR_CONE) / (1 - SENSOR_CONE);
    if (x <= 0) continue;
    const weight = Math.min(1, x * x / (0.75 + 0.25 * x));
    sum += weight * free(solid, from, sensor);
    total += weight;
  }
  return (sum / total) ** 5.75;
}

/** How far a camera can go from `pivot` along `direction`, normalized, and keep its distance from walls. */
export function clearDistance(solid: Solid, pivot: THREE.Vector3, direction: THREE.Vector3, distance: number) {
  ray.copy(pivot).addScaledVector(direction, distance);
  solid.around(region.makeEmpty().expandByPoint(pivot).expandByPoint(ray).expandByScalar(HARD_RADIUS));
  let clear = Math.max(0, solid.trace(pivot, direction, distance + HARD_RADIUS) - HARD_RADIUS);
  across.set(-direction.z, 0, direction.x);
  if (across.lengthSq() < 1e-6) across.set(1, 0, 0);
  across.normalize();
  over.crossVectors(across, direction);
  const length = Math.hypot(distance, HARD_RADIUS);
  for (let i = 0; i < 8 && clear > 0; i++) {
    const turn = i * Math.PI / 4;
    ray.copy(direction).multiplyScalar(distance).addScaledVector(across, HARD_RADIUS * Math.cos(turn))
      .addScaledVector(over, HARD_RADIUS * Math.sin(turn)).divideScalar(length);
    clear = Math.min(clear, solid.trace(pivot, ray, clear * length / distance) * distance / length);
  }
  return clear;
}

/** Brings a camera at `pivot` + `offset` clear of walls. All around it, they push it to `close`. */
export function avoidWalls(solid: Solid, top: THREE.Vector3, pivot: THREE.Vector3, offset: THREE.Vector3,
  close: THREE.Vector3, look: THREE.Vector3) {
  boom.subVectors(pivot, top);
  const rise = boom.length();
  if (rise > 0) {
    boom.divideScalar(rise);
    solid.around(region.makeEmpty().expandByPoint(top).expandByPoint(pivot).expandByScalar(PIVOT_RADIUS));
    const clear = solid.trace(top, boom, rise + PIVOT_RADIUS) - PIVOT_RADIUS;
    if (clear < rise) pivot.copy(top).addScaledVector(boom, Math.max(0, clear));
  }
  const open = openness(solid, top, boom.subVectors(offset, close).normalize());
  offset.lerpVectors(close, offset, open);
  const distance = offset.length();
  if (distance > 0) offset.setLength(clearDistance(solid, pivot, boom.copy(offset).divideScalar(distance), distance));
  offset.addScaledVector(look, -7 * (SENSOR_RANGE - offset.length()) / (SENSOR_RANGE - CAPSULE_RADIUS));
}

const LENS_RADIUS = 7;
const HOLE_START = 1.4 * LENS_RADIUS;
const HOLE_RANGE = 75;
const HOLE_SLOPE = Math.tan(40 * Math.PI / 180);
const HOLE_BOX = new THREE.Vector3().setScalar(2 * HOLE_RANGE * (1 + HOLE_SLOPE));
const normal = new THREE.Vector3();
const facing = new THREE.Vector3();

const inHole = (passed: Solid, camera: THREE.Vector3, look: THREE.Vector3, depth: number) =>
  passed.touches(ray.copy(camera).addScaledVector(look, HOLE_START), LENS_RADIUS)
  || passed.touches(ray.copy(camera).addScaledVector(look, depth), HOLE_SLOPE * depth);

/**
 * How far ahead of the camera the game thins out what it draws, or 0. It does so where the camera is in or near
 * something it can pass through, here also a prop that this player walked through, and less the more closed in the
 * player is on the camera's right.
 */
export function holeDepth(solid: Solid, open: Solid, top: THREE.Vector3, camera: THREE.Vector3, look: THREE.Vector3, near: THREE.Vector3) {
  const reach = ray.subVectors(near, camera).dot(look);
  region.setFromCenterAndSize(camera, HOLE_BOX);
  if (reach <= 0 || !open.around(region) && !solid.around(region, true)) return 0;
  // An eighth of a turn to the right.
  across.set(look.x - look.z, Math.SQRT2 * look.y, look.z + look.x).multiplyScalar(Math.SQRT1_2);
  solid.around(region.setFromCenterAndSize(top, SENSOR_BOX));
  facing.set(0, 0, 0);
  let sum = 0;
  let total = 0;
  for (const sensor of sensors) {
    const x = sensor.direction.dot(across);
    if (x <= 0) continue;
    const weight = x / (0.75 + 0.25 * x);
    sum += weight * free(solid, top, sensor, normal);
    facing.addScaledVector(normal, weight);
    total += weight;
  }
  const depth = Math.min(HOLE_RANGE, reach * sum / total * (1 - Math.max(0, -facing.dot(look) / total)));
  solid.around(region.setFromCenterAndSize(camera, HOLE_BOX), true);
  return inHole(open, camera, look, depth) || inHole(solid, camera, look, depth) ? depth : 0;
}

const forward = new THREE.Vector3();
const right = new THREE.Vector3();
const up = new THREE.Vector3();
const offset = new THREE.Vector3();
const close = new THREE.Vector3();
const look = new THREE.Vector3();

/** Puts `camera` where `view` wants it, short of any wall, and returns how far ahead to thin out the map. Moves the view's pivot into the scene. */
export function placeCamera(replay: Replay, hero: HeroTrack, tick: number, view: ShoulderView,
  world: THREE.Object3D, solid: Solid | null, camera: THREE.PerspectiveCamera, framing = 1, open?: Solid | null) {
  const { state, pivot, top } = view;
  const pitch = THREE.MathUtils.degToRad(state.cameraPitch);
  const yaw = THREE.MathUtils.degToRad(state.cameraYaw);
  forward.set(Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch));
  right.set(Math.sin(yaw), -Math.cos(yaw), 0);
  up.crossVectors(right, forward);
  offset.copy(forward).multiplyScalar(-view.back).addScaledVector(right, view.right).addScaledVector(up, view.up);
  close.copy(forward).multiplyScalar(-view.closeBack).addScaledVector(right, view.closeRight);
  if (state.health) applyCameraLag(replay, hero, tick, offset, framing);
  look.copy(forward);
  for (const point of [pivot, top]) world.localToWorld(point);
  for (const vector of [offset, close, look]) vector.applyQuaternion(world.quaternion);
  if (solid) avoidWalls(solid, top, pivot, offset, close, look);
  camera.position.copy(pivot).add(offset);
  const hole = solid && open ? holeDepth(solid, open, top, camera.position, look, close.add(pivot)) : 0;
  camera.lookAt(look.add(camera.position));
  const fov = verticalFov(view.fov);
  if (camera.fov !== fov || camera.zoom !== framing) {
    camera.zoom = framing;
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
  return hole;
}

/** How solid a hero is drawn at `depth` in front of the camera, so that it does not hide the view: fully from `far` on. */
export const solidity = (depth: number, far: number) => 0.4 + 0.6 * THREE.MathUtils.clamp((depth - 20) / (far - 20), 0, 1);
