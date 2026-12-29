import * as THREE from 'three';

import type { ClipLibrary } from '../animation/library.ts';
import { recordedPose } from '../animation/recorded.ts';
import { flightAt, MODEL, ORPHANED, SETUP, SHOWN, SIDE, SLIDING, UNMET, WALLED } from '../replay/effects.ts';
import { placeFigure, sampleHero, sampleUnit } from '../replay/sample.ts';
import type { HeroState, UnitState } from '../replay/sample.ts';
import { bodyAt, firstAtOrAfter, lastAtOrBefore } from '../replay/timeline.ts';
import type { EffectStream, Objective, Replay, Shot, Team, Unit } from '../replay/types.ts';
import { loadAsset, moveUp, RANK } from './assets.ts';
import { createStatuses, statusLook } from './bodyStatus.ts';
import type { StatusUniforms } from './bodyStatus.ts';
import { bulletEffects, createBullets } from './bullets.ts';
import type { Trace, Weapons } from './bullets.ts';
import { createEffectDraw } from './effectDraw.ts';
import type { Material } from './effectDraw.ts';
import { axesOf, compileEffect, drawDistance, duration, POINTS, rotate, STEP, System, systemsOf, tail } from './effectSim.ts';
import type { Body, CompiledSystem, Sheet, SystemData } from './effectSim.ts';
import type { Stage } from './stage.ts';
import { bytesOf, loadTexture } from './textures.ts';
import type { createWalls } from './walls.ts';

/** Written by scripts/export-assets.mjs. */
interface Index {
  effects: Record<string, string>;
  sheets: Record<string, Sheet>;
  materials: Record<string, Material>;
  /** Name, then bone, offset and turn of each attachment; bone, bounds and radius of each hitbox. */
  models: Record<string, { names: string[]; attachments: [string, ...number[]][]; hitboxes: [string, ...number[]][] }>;
}

/** Something an effect hangs from, as it is drawn in this frame. */
export interface EffectModel {
  /** Placed in Source coordinates. */
  group: THREE.Object3D;
  timeline?: { turnAt(sample: number): number };
  model: { object: THREE.Object3D; library?: ClipLibrary | null; muzzle?: THREE.Object3D; id?: number | string; status?(): StatusUniforms } | null;
}

/** An effect that nothing ends is left alone after this many seconds. */
const ENDLESS = 30;
/** Effects that last longer than this many seconds are looked for one by one. */
const LONG = 5;
/** Seconds of an effect that are stepped at full rate when it has to be caught up with. */
const EXACT = 2;
const COARSE_STEPS = 48;
/** Long-lived effects revisit sparse samples from across the match. Bound their history per hero. */
const BONE_FRAMES = 4096;
/** Milliseconds a frame may spend catching up. */
const BUDGET = 14;
/** How far around its control points an effect can reach. */
const REACH = 700;
const RADIANS = Math.PI / 180;
const FAR = 20000;
/** Seconds ahead of playback for which textures are fetched. */
const AHEAD = 4;
const TEXTURE_BYTES = 160e6;
/** Ticks of a bullet's way that are looked at for walls at once. */
const CLIP_TICKS = 4;

const group = (path: string) => path.split('/').slice(1, path.split('/').length > 3 ? 3 : 2).join('-');

const asText = async (bytes: ArrayBuffer) => new Response(new Response(bytes).body!.pipeThrough(new DecompressionStream('gzip'))).text();

export function createTextures(loaded: () => void) {
  interface Entry { texture?: THREE.Texture; bytes: number; used: number; waits?: boolean }
  const entries = new Map<string, Entry>();
  const restore: string[] = [];
  let frame = 0;
  let total = 0;
  let closed = false;

  const urlOf = (name: string) => `game/fx/textures/${name}.webp`;

  async function fetchTexture(name: string, entry: Entry) {
    const bytes = await loadAsset(urlOf(name), undefined, entry.waits ? RANK.rest : RANK.now);
    const texture = await loadTexture(new Blob([bytes]), !name.startsWith('status-'));
    if (closed || entries.get(name) !== entry) return texture.dispose();
    texture.anisotropy = 4;
    entry.texture = texture;
    entry.bytes = bytesOf(texture);
    total += entry.bytes;
    loaded();
  }

  const add = (name: string, waits: boolean) => {
    const entry: Entry = { bytes: 0, used: 0, waits };
    entries.set(name, entry);
    fetchTexture(name, entry).catch(() => {});
    return entry;
  };

  return {
    /** Fetches one that can wait until it is first drawn. */
    foresee(name: string) {
      const entry = entries.get(name) ?? add(name, true);
      entry.used = frame;
    },
    get(name: string) {
      const entry = entries.get(name) ?? add(name, false);
      if (entry.waits) {
        entry.waits = false;
        moveUp(urlOf(name));
      }
      entry.used = frame;
      return entry.texture;
    },
    /** Lets go of what has not been drawn for longest. */
    trim() {
      frame++;
      if (total < TEXTURE_BYTES) return;
      // Mostly all of them are in use, and there is nothing to put in order.
      const spare = [...entries].filter(([, { texture, used }]) => texture && used < frame - 120);
      for (const [name, { texture, bytes }] of spare.sort((a, b) => a[1].used - b[1].used)) {
        if (total < TEXTURE_BYTES * 0.8) break;
        texture!.dispose();
        entries.delete(name);
        total -= bytes;
      }
    },
    release() {
      for (const [name, entry] of entries) {
        // Dash trails draw before trim advances the frame counter.
        if (!entry.waits && entry.used >= frame - 1) restore.push(name);
        entry.texture?.dispose();
      }
      entries.clear();
      total = 0;
    },
    renew() {
      for (const name of restore) if (!entries.has(name)) add(name, false);
      restore.length = 0;
    },
    dispose() {
      closed = true;
      for (const { texture } of entries.values()) texture?.dispose();
    },
  };
}

interface Pose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
}

interface Kind {
  system: CompiledSystem;
  /** Ticks. */
  life: number;
  tail: number;
  far: number;
  bodies: boolean;
  modeled: boolean;
  jumps: CompiledSystem['compiler']['jumps'];
  status: ReturnType<typeof statusLook>;
  textures?: string[];
}

interface Binding {
  point: number;
  /** Index into the stream's anchors, or -1 for a place in the world. */
  anchor: number;
  attachment: number;
  model?: THREE.Object3D;
  /** A place in the world, or where the server had the attachment as seen from the anchor, turned with it. */
  offset: number[];
  turn: number[];
  /** Offset from the attachment, in its own frame. */
  beside?: number[];
  walled?: boolean;
}

interface Playing {
  id: number;
  kind: Kind;
  root: System;
  bodies: (Body | undefined)[];
  /** Next tick to simulate. */
  next: number;
  target: number;
  stride: number;
  /** Next change of a control point. */
  row: number;
  bindings: Binding[];
  /** Anchor whose movement sets control points 2 and 3, or -1. */
  slides: number;
  shown: boolean;
  /** The side it belongs to, and whether only the other one sees it. */
  side?: Team;
  theirs?: boolean;
  /** Whether it has been run up to the present since it was started. */
  current: boolean;
  used: number;
}

// The opening and full views overlap on one canvas. Only their textures can outlive the handoff.
interface TextureStore {
  views: number;
  textures: ReturnType<typeof createTextures>;
}

const stores = new WeakMap<HTMLCanvasElement, TextureStore>();

/** Plays every particle effect the demo names, from the game's own particle systems, at any tick. */
export function createEffects(replay: Replay & { effects: EffectStream }, stage: Stage, heroes: EffectModel[],
  unit: (handle: number) => EffectModel | undefined, requestDraw: () => void) {
  const { effects: stream, tickRate } = replay;
  const { world } = stage, canvas = stage.renderer.domElement;
  const store = stores.get(canvas) ?? { views: 0, textures: createTextures(requestDraw) };
  const { textures } = store;
  if (!store.views) {
    stores.set(canvas, store);
    canvas.addEventListener('webglcontextlost', textures.release);
    canvas.addEventListener('webglcontextrestored', textures.renew);
  }
  store.views++;
  const count = stream.effect.length;
  const kinds: (Kind | undefined)[] = [];
  const attached = heroes.map(() => [] as { tick: number; kind: Kind }[]);
  const ends = new Float64Array(count);
  const stops = new Int32Array(count);
  const long: number[] = [];
  let index: Index | undefined;
  let statuses: ReturnType<typeof createStatuses> | undefined;
  let draw: ReturnType<typeof createEffectDraw> | undefined;
  let bullets: ReturnType<typeof createBullets> | undefined;
  let walls: ReturnType<typeof createWalls> | null = null;
  let ready = false;
  let closed = false;

  async function prepare() {
    const read = async <T>(name: string): Promise<T> => JSON.parse(new TextDecoder().decode(await loadAsset(`game/fx/${name}.json`)));
    const [known, weapons] = await Promise.all([read<Index>('index'), read<Weapons>('weapons').catch((error) => {
      console.warn('Skipping weapon particles:', error);
      return {};
    })]);
    const library = new Map<string, SystemData>();
    const paths = stream.ids.map((id) => known.effects[id] && `particles/${known.effects[id]}.vpcf`);
    const flown = [...bulletEffects(replay, weapons, known.effects)].map((name) => `particles/${name}.vpcf`);
    const asked = new Set<string>();
    let wanted = [...paths, ...flown].filter(Boolean);
    while (wanted.length) {
      const groups = [...new Set(wanted.map(group))].filter((name) => !asked.has(name));
      const next: string[] = [];
      await Promise.all(groups.map(async (name) => {
        asked.add(name);
        try {
          const systems: Record<string, SystemData> = JSON.parse(await asText(await loadAsset(`game/fx/systems/${name}.bin`)));
          for (const path in systems) library.set(path, systems[path]);
        } catch (error) {
          console.warn(`Skipping particle group ${name}:`, error);
        }
      }));
      if (closed) return;
      const reached = new Set([...paths, ...flown].filter(Boolean));
      for (const path of reached) {
        for (const { ref } of library.get(path)?.child ?? []) {
          if (reached.has(ref)) continue;
          reached.add(ref);
          if (!library.has(ref) && !asked.has(group(ref))) next.push(ref);
        }
      }
      wanted = next;
    }
    const compiled = new Map<string, CompiledSystem>();
    const compile = (path: string) => compileEffect((name) => library.get(name), path, compiled, known.sheets);
    let since = performance.now();
    for (const [i, path] of paths.entries()) {
      const system = path ? compile(path) : undefined;
      if (system) {
        const parts = [...systemsOf(system)];
        kinds[i] = {
          system, life: duration(system) * tickRate, tail: tail(system) * tickRate, far: Math.min(FAR, drawDistance(system)), status: statusLook(system),
          modeled: path.startsWith('particles/abilities/') && parts.some(part => part.data.render?.some(o => o.class === 'RenderModels' && o.ModelList?.length)),
          jumps: parts.flatMap(part => part.compiler.jumps),
          bodies: parts.some(({ data }) => [...data.init ?? [], ...data.op ?? []].some((o) => /Model|Bone|Hitbox/.test(o.class))),
        };
      }
      if (performance.now() - since < 8) continue;
      await new Promise((done) => setTimeout(done));
      since = performance.now();
    }
    if (closed) return;
    for (let i = 0; i < count; i++) {
      const kind = kinds[stream.effect[i]];
      if (!kind) continue;
      const start = stream.tick[i], stop = stream.cut[i] === ORPHANED && Number.isFinite(kind.life) ? -1 : stream.stop[i];
      const row = stream.first[i];
      if (kind.modeled && !Number.isFinite(kind.life) && row < stream.first[i + 1] && stream.point[row] === 0) {
        const hero = stream.heroes[stream.anchor[row]];
        attached[hero]?.push({ tick: start, kind });
      }
      stops[i] = stop;
      ends[i] = stop < 0 ? start + (Number.isFinite(kind.life) ? kind.life : known.effects[stream.ids[stream.effect[i]]].startsWith('environment/') ? replay.sampleCount * replay.ticksPerSample : ENDLESS * tickRate) : Math.min(stop + (stream.cut[i] === 1 ? 0 : kind.tail), start + kind.life);
      const last = stream.first[i + 1] - 1;
      if (last >= stream.first[i] && stream.point[last] === SHOWN && !stream.place[last * 3]) ends[i] = Math.min(ends[i], stream.at[last]);
      if (ends[i] - start > LONG * tickRate) long.push(i);
    }
    const systems = new Map(flown.map((path) => [path.slice(10, -5), compile(path)]));
    index = known;
    statuses = createStatuses(textures.get, requestDraw);
    draw = createEffectDraw(world, { get: textures.get, sheets: known.sheets, materials: known.materials }, stage.fog, requestDraw);
    for (const system of systems.values()) if (system) for (const each of systemsOf(system)) for (const name of draw.texturesOf(each)) textures.foresee(name);
    flashes = stream.ids.map((id) => /muzzle|weapon_firing/.test(known.effects[id] ?? ''));
    bullets = createBullets(replay, weapons, known.effects, (name) => systems.get(name), surroundings, barrelOf);
    bullets.setTrace(ray);
    await stage.addEffects(draw.pass);
    if (closed) return stage.removeEffects(draw.pass);
    ready = true;
    requestDraw();
  }
  const prepared = prepare().catch((error) => console.warn('Playing without particle effects:', error));

  const flights = new Map(stream.flights.map((flight) => [flight.anchor, flight]));
  /** Anchors of the bullets that fly on to the first wall. */
  const loose = new Set(stream.flights.filter(({ struck }) => !struck).map(({ anchor }) => anchor));
  const here = [0, 0, 0], toward = [0, 0, 0];

  /** Ends a bullet's effect at the first wall in its way. */
  function stopAtWall(id: number) {
    const flight = flights.get(stream.anchor[stream.first[id]])!, last = stops[id] - flight.tick + 1;
    flightAt(flight, 0, tickRate, here);
    for (let age = 0; age < last; age += CLIP_TICKS) {
      spot.set(here[0], here[2], -here[1]);
      flightAt(flight, age + CLIP_TICKS, tickRate, here);
      const far = direction.set(here[0], here[2], -here[1]).sub(spot).length();
      const near = walls!(spot, direction.divideScalar(far), far);
      if (near >= far) continue;
      stops[id] = flight.tick + Math.ceil(age + CLIP_TICKS * near / far) - 1;
      break;
    }
    const kind = kinds[stream.effect[id]]!;
    ends[id] = Math.min(stops[id] + kind.tail, flight.tick + kind.life);
  }
  const direction = new THREE.Vector3();

  // Where anchors are at any tick.
  const tracks = new Map(stream.tracks.map(({ anchor, rows }) => [anchor, rows]));
  const units = new Map<number, Unit[]>();
  for (const item of replay.units) {
    const list = units.get(item.handle);
    if (list) list.push(item);
    else units.set(item.handle, [item]);
  }
  const standing = new Map<number, Objective>();
  for (const objective of replay.objectives) if (objective.target?.handle !== undefined) standing.set(objective.target.handle, objective);
  const neutral = new Map(replay.neutrals?.map((target) => [target.handle, target.figure]));
  /** Troopers are used again and again. */
  function unitAt(handle: number, tick: number) {
    const list = units.get(handle);
    let item = list?.[0];
    if (list) for (const other of list) if (other.start * unitStep <= tick) item = other;
    return item;
  }
  /** Name of the model that a unit wears, or wears first. */
  function modelOf(handle: number, tick: number) {
    const { looks } = unitAt(handle, tick)?.figure ?? standing.get(handle)?.figure ?? neutral.get(handle) ?? { looks: [] };
    return lastAtOrBefore(looks, tick)?.model || looks.find(({ model }) => model)?.model;
  }
  const heroState = {} as HeroState;
  const unitState = {} as UnitState;
  const unitStep = replay.ticksPerSample * replay.unitStride;

  function poseOf(anchor: number, tick: number, out: Pose) {
    out.pitch = 0;
    const hero = stream.heroes[anchor];
    if (hero >= 0) {
      const { x, y, z, bodyYaw } = sampleHero(replay, replay.heroes[hero], tick, heroState);
      out.x = x;
      out.y = y;
      out.z = z;
      out.yaw = bodyYaw + (heroes[hero]?.timeline?.turnAt(tick / replay.ticksPerSample) ?? 0);
      return true;
    }
    const flight = flights.get(anchor);
    if (flight) {
      // The game moves a bullet on the tick it is fired.
      flightAt(flight, Math.max(0, tick - flight.tick + 1), tickRate, here, toward);
      [out.x, out.y, out.z] = here;
      out.yaw = Math.atan2(toward[1], toward[0]) * 180 / Math.PI;
      out.pitch = -Math.atan2(toward[2], Math.hypot(toward[0], toward[1])) * 180 / Math.PI;
      return true;
    }
    const handle = stream.anchors[anchor];
    // Those are only followed by a track once they are dead.
    const item = unitAt(handle, tick);
    const last = item ? (item.start + item.pos.length / 4 - 1) * unitStep : -Infinity;
    const rows = tracks.get(anchor);
    if (rows?.length && tick > last) {
      let low = 0, high = rows.length / 6;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (rows[mid * 6] <= tick) low = mid + 1;
        else high = mid;
      }
      const a = Math.max(0, low - 1) * 6, b = Math.min(rows.length / 6 - 1, low) * 6;
      if (rows[a] >= last) {
        // Rows are only written when something moves, so a long gap means it stood still.
        const t = b > a && rows[b] - rows[a] < 4 ? THREE.MathUtils.clamp((tick - rows[a]) / (rows[b] - rows[a]), 0, 1) : 0;
        out.x = rows[a + 1] + (rows[b + 1] - rows[a + 1]) * t;
        out.y = rows[a + 2] + (rows[b + 2] - rows[a + 2]) * t;
        out.z = rows[a + 3] + (rows[b + 3] - rows[a + 3]) * t;
        out.yaw = rows[a + 4] + ((rows[b + 4] - rows[a + 4] + 540) % 360 - 180) * t;
        out.pitch = rows[a + 5] + (rows[b + 5] - rows[a + 5]) * t;
        return true;
      }
    }
    if (item) {
      if (!sampleUnit(replay, item, THREE.MathUtils.clamp(tick, item.start * unitStep, last), unitState)) return false;
      out.x = unitState.x;
      out.y = unitState.y;
      out.z = unitState.z;
      out.yaw = unitState.yaw;
      return true;
    }
    const objective = standing.get(handle);
    if (!objective) return false;
    unitState.yaw = 0;
    if (objective.figure) placeFigure(objective.figure, tick, unitState);
    else Object.assign(unitState, { x: objective.x, y: objective.y, z: objective.z });
    out.x = unitState.x;
    out.y = unitState.y;
    out.z = unitState.z;
    out.yaw = unitState.yaw;
    return true;
  }

  /** Where an anchor was on the ticks last asked for, with the axes it faces along. Many effects hang from the same few, and each runs all ticks of a frame at once. */
  interface Standing extends Pose {
    tick: number;
    known: boolean;
    axes: Float32Array;
  }
  const STANDS = 4;
  const stands: Standing[] = [];
  function standOf(anchor: number, tick: number) {
    const stand = stands[anchor * STANDS + Math.floor(tick) % STANDS] ??= { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, tick: NaN, known: false, axes: new Float32Array(9) };
    if (stand.tick !== tick) {
      stand.tick = tick;
      stand.known = poseOf(anchor, tick, stand);
      if (stand.known) axesOf(stand.pitch, stand.yaw, 0, stand.axes);
    }
    return stand.known ? stand : undefined;
  }

  // Attachments and hitboxes of the models as posed in this frame, as seen from their anchors.
  interface Posed {
    frame: number;
    key: string;
    source?: EffectModel;
    model?: EffectModel['model'];
    bones: Map<string, THREE.Object3D | undefined>;
    /** By attachment: place, then forward, left and up, and whether that is known in this frame. */
    points: Map<number, { frame: number; tick: number; frame12: Float32Array; found: boolean }>;
    history?: ReturnType<typeof boneHistory> | null;
    hitboxes: (Body & { frame: number; tick: number; stand: Standing; placed: Float64Array }) | null;
  }
  const posed = new Map<number, Posed>();
  const toWorld = new THREE.Matrix4(), matrix = new THREE.Matrix4(), spot = new THREE.Vector3(), quaternion = new THREE.Quaternion();
  let frame = 0, now = 0;
  const scales = heroes.map(({ group }) => Math.fround(group.scale.x));

  function posedOf(anchor: number) {
    let entry = posed.get(anchor);
    if (!entry) posed.set(anchor, entry = { frame: -1, key: '', bones: new Map(), points: new Map(), hitboxes: null });
    if (entry.frame === frame) return entry;
    entry.frame = frame;
    const hero = stream.heroes[anchor], handle = stream.anchors[anchor];
    const source = hero >= 0 ? heroes[hero] : unit(handle);
    const key = hero >= 0 ? `heroes/${source?.model?.id ?? replay.heroes[hero].heroId}` : `units/${modelOf(handle, now)}`;
    if (source?.model !== entry.model || key !== entry.key) {
      entry.history = undefined;
      entry.bones.clear();
      entry.hitboxes = null;
    }
    entry.model = source?.model;
    entry.key = key;
    entry.source = source?.model?.object.visible ? source : undefined;
    return entry;
  }

  /** What has been put in its place for this frame. The hitboxes of a hero have most of the bones above them in common. */
  const placed = new Set<THREE.Object3D>();
  function putInPlace(object: THREE.Object3D) {
    if (placed.has(object)) return;
    placed.add(object);
    if (object.parent) putInPlace(object.parent);
    object.updateWorldMatrix(false, false);
  }

  const joint = new THREE.Matrix4(), rotationOfBone = new THREE.Quaternion(), boneScale = new THREE.Vector3();

  function boneHistory(anchor: number, library: ClipLibrary, id?: number | string) {
    const hero = replay.heroes[stream.heroes[anchor]];
    const track = typeof id === 'string' ? { ...hero, recipes: hero.bodyRecipes?.[id] } : hero;
    const read = recordedPose(library, track, replay.topologies);
    if (!read) return;
    const bones = new Map(library.bones.map((name, i) => [name, i]));
    const frames = new Map<string, THREE.Matrix4>();
    let sampled = NaN, pose: ReturnType<typeof read>;
    return (bone: THREE.Object3D, root: THREE.Object3D, tick: number) => {
      if ((bodyAt(hero, tick) ?? hero.heroId) !== (id ?? hero.heroId)) return;
      const key = tick + '/' + bone.id;
      const saved = frames.get(key);
      if (saved) return saved;
      if (sampled !== tick) {
        sampled = tick;
        pose = read(tick / replay.ticksPerSample);
      }
      if (!pose) return;
      const local = new THREE.Matrix4();
      for (let node: THREE.Object3D | null = bone; node && node !== root; node = node.parent) {
        const i = bones.get(node.name);
        if (i === undefined || !library.moved[i]) local.premultiply(node.matrix);
        else {
          joint.compose(spot.fromArray(pose.position, i * 3), rotationOfBone.fromArray(pose.rotation, i * 4), boneScale.fromArray(pose.scale, i * 3));
          local.premultiply(joint);
        }
      }
      if (frames.size >= BONE_FRAMES) frames.delete(frames.keys().next().value!);
      frames.set(key, local);
      return local;
    };
  }

  /** Writes a bone's place and axes as seen from its anchor, scaled as the model is drawn. */
  function boneFrame(anchor: number, tick: number, name: string | THREE.Object3D, offset: number[], turn: THREE.Quaternion | undefined, out: Float32Array, order: number) {
    const entry = posedOf(anchor);
    const { source } = entry;
    if (!source?.model) return false;
    const { object, library, id } = source.model;
    if (tick < now && stream.heroes[anchor] >= 0 && library && entry.history === undefined) {
      entry.history = boneHistory(anchor, library, id) ?? null;
    }
    let bone = typeof name === 'string' ? entry.bones.get(name) : name;
    if (typeof name === 'string' && !entry.bones.has(name)) entry.bones.set(name, bone = object.getObjectByName(name));
    if (!bone) return false;
    putInPlace(bone);
    const past = tick < now ? entry.history?.(bone, object, tick) : undefined;
    if (past) matrix.multiplyMatrices(object.matrixWorld, past);
    else matrix.copy(bone.matrixWorld);
    const { position, rotation, scale: { x: grown } } = source.group;
    const scale = source.model.object.scale.x * 0.0254 * grown;
    const e = matrix.premultiply(toWorld).elements;
    for (let k = 0; k < 3; k++) {
      const length = Math.hypot(e[k * 4], e[k * 4 + 1], e[k * 4 + 2]) || 1;
      for (let j = 0; j < 3; j++) e[k * 4 + j] /= length;
    }
    spot.set(offset[0], offset[1], offset[2]).multiplyScalar(scale).applyMatrix4(matrix);
    if (turn) matrix.multiply(turnMatrix.makeRotationFromQuaternion(turn));
    const c = Math.cos(rotation.z), s = Math.sin(rotation.z);
    const x = spot.x - position.x, y = spot.y - position.y;
    const place = order, axes = order ? 0 : 3, size = order ? scale : 1;
    out[place] = c * x + s * y;
    out[place + 1] = c * y - s * x;
    out[place + 2] = spot.z - position.z;
    for (let k = 0; k < 3; k++) {
      out[axes + k * 3] = (c * e[k * 4] + s * e[k * 4 + 1]) * size;
      out[axes + k * 3 + 1] = (c * e[k * 4 + 1] - s * e[k * 4]) * size;
      out[axes + k * 3 + 2] = e[k * 4 + 2] * size;
    }
    return true;
  }
  const turnMatrix = new THREE.Matrix4();

  function attachmentOf(anchor: number, attachment: number, tick: number) {
    const entry = posedOf(anchor);
    let point = entry.points.get(attachment);
    if (!point) entry.points.set(attachment, point = { frame: -1, tick: -1, frame12: new Float32Array(12), found: false });
    if (point.frame === frame && point.tick === tick) return point;
    point.frame = frame;
    point.tick = tick;
    point.found = false;
    const spec = index!.models[entry.key]?.attachments[attachment - 1];
    if (!spec) return point;
    const [name, x, y, z, qx, qy, qz, qw] = spec;
    if (!name || name === 'root_motion') {
      // The rigs leave this bone in place, without its turn from the game's axes.
      matrix.makeRotationFromQuaternion(quaternion.set(qx, qy, qz, qw));
      const e = matrix.elements;
      point.frame12.set([x, y, z, e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]]);
      point.found = true;
    } else point.found = boneFrame(anchor, tick, name, [x, y, z], quaternion.set(qx, qy, qz, qw), point.frame12, 0);
    return point;
  }

  const local = new Float32Array(12), origin = [0, 0, 0];

  function bodyOf(anchor: number, tick: number, stand: Standing) {
    const entry = posedOf(anchor);
    const specs = index!.models[entry.key]?.hitboxes;
    if (!specs?.length) return;
    const body = entry.hitboxes ??= {
      frame: -1, tick, stand, placed: new Float64Array(specs.length),
      hitboxes: specs.map(([, ...numbers]) => numbers), bones: new Float32Array(specs.length * 12),
      pose(box: number) {
        if (this.placed[box] === this.tick) return;
        this.placed[box] = this.tick;
        if (!boneFrame(anchor, this.tick, specs[box][0], origin, undefined, local, 9)) local.fill(0);
        const { axes, x, y, z } = this.stand;
        for (let i = 0; i < 12; i += 3) {
          for (let j = 0; j < 3; j++) place[j] = local[i + j];
          rotate(axes, 0, place);
          const at = box * 12 + i;
          this.bones[at] = place[0] + (i === 9 ? x : 0);
          this.bones[at + 1] = place[1] + (i === 9 ? y : 0);
          this.bones[at + 2] = place[2] + (i === 9 ? z : 0);
        }
      },
    };
    if (body.frame !== frame) {
      body.frame = frame;
      body.placed.fill(NaN);
    }
    body.tick = tick;
    body.stand = stand;
    return body;
  }

  /** By effect, whether it is the flash of a gun. */
  let flashes: boolean[] = [];
  const barrel = new THREE.Vector3(), muzzle = new Float32Array(12);
  function barrelAt(stand: Standing, frame12: Float32Array) {
    for (let j = 0; j < 3; j++) place[j] = frame12[j];
    rotate(stand.axes, 0, place);
    return barrel.set(stand.x + place[0], stand.y + place[1], stand.z + place[2]);
  }

  /** Where a shot leaves its gun: the flash recorded with it names the attachment. */
  function barrelOf({ tick, hero, trooper, npcHandle }: Shot) {
    const handle = trooper ?? npcHandle;
    for (let id = after(tick - 1); id < count && stream.tick[id] <= tick; id++) {
      const anchor = stream.anchor[stream.first[id]], attachment = stream.attachment[stream.first[id]];
      if (!flashes[stream.effect[id]] || !(anchor >= 0) || !attachment) continue;
      if (hero >= 0 ? stream.heroes[anchor] !== hero : stream.anchors[anchor] !== handle) continue;
      const point = attachmentOf(anchor, attachment, tick);
      const stand = standOf(anchor, tick);
      if (!point.found || !stand) break;
      return barrelAt(stand, point.frame12);
    }
    const model = heroes[hero]?.model;
    if (!model?.object.visible || !model.muzzle) return;
    if (tick < now) {
      const anchor = stream.heroes.indexOf(hero);
      const stand = anchor >= 0 && standOf(anchor, tick);
      if (stand && boneFrame(anchor, tick, model.muzzle, origin, undefined, muzzle, 0)) return barrelAt(stand, muzzle);
    }
    return world.worldToLocal(model.muzzle.getWorldPosition(barrel));
  }

  const way = new THREE.Vector3();
  const ray: Trace = (from, direction, far) => walls ? walls(spot.set(from.x, from.z, -from.y), way.set(direction.x, direction.z, -direction.y), far) : far;

  const pose: Pose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  const place = [0, 0, 0], shifted = [0, 0, 0], turned = new Float32Array(9), level = [1, 0, 0, 0, 1, 0, 0, 0, 1], around = new Float32Array(9);

  function rebind(playing: Playing, point: number, anchor: number) {
    const binding: Binding = { point, anchor, attachment: 0, offset: [0, 0, 0], turn: level };
    const { bindings } = playing;
    const at = bindings.findIndex((other) => other.point === point);
    bindings[at < 0 ? bindings.length : at] = binding;
    return binding;
  }

  function bind(playing: Playing, row: number) {
    const point = stream.point[row];
    if (point >= MODEL && point < MODEL + POINTS) {
      (playing.root.root.models ??= [])[point - MODEL] = stream.models[stream.attachment[row] - 1];
      return;
    }
    if (point === SLIDING) {
      playing.slides = stream.anchor[row];
      return;
    }
    if (point === SHOWN) {
      playing.shown = stream.place[row * 3] !== 0;
      return;
    }
    if (point === SIDE) {
      playing.side = stream.place[row * 3] as Team;
      playing.theirs = stream.place[row * 3 + 1] !== 0;
      return;
    }
    if (point === SETUP) {
      for (const [at, name, offset, angles] of playing.kind.system.data.setups?.[stream.setups[stream.attachment[row]]] ?? []) {
        const binding = rebind(playing, at, name === null ? -1 : stream.anchor[row]);
        if (name) binding.attachment = index!.models[posedOf(binding.anchor).key]?.names.indexOf(name) + 1 || 0;
        if (offset && name === null) binding.offset = offset;
        else if (offset) binding.beside = offset;
        if (angles) axesOf(angles[0], angles[1], angles[2], binding.turn = [0, 0, 0, 0, 0, 0, 0, 0, 0]);
      }
      return;
    }
    const binding = rebind(playing, point, stream.anchor[row]);
    binding.attachment = stream.attachment[row];
    binding.walled = binding.anchor < 0 && binding.attachment === WALLED;
    for (let k = 0; k < 3; k++) binding.offset[k] = stream.place[row * 3 + k];
    const turn = stream.turn[row] * 4;
    if (turn >= 0) {
      const e = matrix.makeRotationFromQuaternion(quaternion.fromArray(stream.turns, turn)).elements;
      binding.turn = [e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]];
    } else if (binding.anchor >= 0 && poseOf(binding.anchor, stream.at[row], pose)) {
      const c = Math.cos(pose.yaw * Math.PI / 180), s = Math.sin(pose.yaw * Math.PI / 180);
      const [x, y] = binding.offset;
      binding.offset[0] = c * x + s * y;
      binding.offset[1] = c * y - s * x;
    }
  }

  const before: Pose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 }, heading = new Float32Array(9);

  /** Sets the control points that the game's code derives from how a hero slides. */
  function course(root: System, anchor: number, tick: number) {
    if (!poseOf(anchor, tick - 1, before) || !poseOf(anchor, tick, pose)) return;
    const x = pose.x - before.x, y = pose.y - before.y, z = pose.z - before.z, flat = Math.hypot(x, y), speed = Math.hypot(flat, z) * tickRate;
    if (speed) axesOf(-Math.atan2(z, flat) / RADIANS, Math.atan2(y, x) / RADIANS, 0, heading);
    else axesOf(0, pose.yaw, 0, heading);
    root.setPoint(2, pose.x, pose.y, pose.z, heading);
    // m_SlideEffectRemap of the game's slide abilities, which all have the same.
    root.setPoint(3, 1, THREE.MathUtils.mapLinear(THREE.MathUtils.clamp(speed, 250, 700), 250, 700, 0.1, 1), 0, level);
  }

  function attachedModel({ anchor, attachment }: Binding, kind: Kind) {
    return anchor >= 0 && (attachment || kind.bodies) ? posedOf(anchor).source?.model?.object : undefined;
  }

  /** Puts the control points where they were at a tick. */
  function aim(playing: Playing, tick: number) {
    if (playing.slides >= 0) course(playing.root, playing.slides, tick);
    const { root, bindings, kind, bodies } = playing;
    for (const binding of bindings) {
      const { point, anchor, attachment, offset, turn, beside, walled } = binding;
      binding.model = attachedModel(binding, kind);
      if (walled) {
        // Control point 0 comes first.
        const [x, y, z] = root.points;
        way.set(offset[0] - x, offset[2] - z, y - offset[1]);
        const reach = way.length();
        const far = walls?.(spot.set(x, z, -y), way.divideScalar(reach), reach) ?? reach;
        root.setPoint(point, x + way.x * far, y - way.z * far, z + way.y * far, turn);
        root.setPoint(UNMET, far < reach ? 0 : 1, 0, 0, level);
        continue;
      }
      const stand = anchor < 0 ? undefined : standOf(anchor, tick);
      if (!stand) {
        root.setPoint(point, offset[0], offset[1], offset[2], turn);
        continue;
      }
      const { axes } = stand;
      const held = attachment ? attachmentOf(anchor, attachment, tick) : undefined;
      if (held?.found) {
        const { frame12 } = held;
        for (let k = 0; k < 3; k++) {
          for (let j = 0; j < 3; j++) place[j] = frame12[3 + k * 3 + j];
          rotate(axes, 0, place);
          for (let j = 0; j < 3; j++) around[k * 3 + j] = place[j];
        }
        for (let j = 0; j < 3; j++) place[j] = frame12[j];
      } else {
        for (let j = 0; j < 9; j++) around[j] = axes[j];
        for (let j = 0; j < 3; j++) place[j] = offset[j];
      }
      rotate(axes, 0, place);
      if (beside) {
        for (let j = 0; j < 3; j++) shifted[j] = beside[j];
        rotate(around, 0, shifted);
        for (let j = 0; j < 3; j++) place[j] += shifted[j];
      }
      if (turn !== level) {
        for (let k = 0; k < 9; k += 3) {
          for (let j = 0; j < 3; j++) shifted[j] = turn[k + j];
          rotate(around, 0, shifted);
          for (let j = 0; j < 3; j++) turned[k + j] = shifted[j];
        }
        for (let j = 0; j < 9; j++) around[j] = turned[j];
      }
      root.setPoint(point, stand.x + place[0], stand.y + place[1], stand.z + place[2], around);
      if (kind.bodies) bodies[point] = bodyOf(anchor, tick, stand);
    }
  }

  const down = new THREE.Vector3(0, -1, 0);
  const grounds = new Map<string, number>();
  const surroundings = {
    eye: new THREE.Vector3().toArray(),
    ground(x: number, y: number, z: number, reach: number) {
      if (!walls) return;
      const key = `${Math.round(x / 6)},${Math.round(y / 6)},${Math.round(z / 24)},${Math.round(reach)}`;
      let distance = grounds.get(key);
      if (distance === undefined) {
        if (grounds.size > 20000) grounds.clear();
        distance = walls(spot.set(x, z, -y), down, reach);
        grounds.set(key, distance = distance < reach ? z - distance : NaN);
      }
      return Number.isNaN(distance) ? undefined : distance;
    },
  };

  const playing = new Map<number, Playing>();

  function start(id: number, kind: Kind): Playing {
    const bodies: (Body | undefined)[] = [];
    const root = new System(kind.system, Math.imul(id + 1, 0x9e3779b1) >>> 0, { world: surroundings, bodies });
    return { id, kind, root, bodies, next: stream.tick[id], target: -1, stride: 1, row: stream.first[id], bindings: [], slides: -1, shown: true, current: false, used: frame };
  }

  /** Runs an effect up to the start of a tick. Returns false if it ran out of time first. */
  function advance(item: Playing, tick: number, deadline: number) {
    const { root, id } = item;
    const first = stream.tick[id], stop = stops[id];
    const exact = Math.floor(tick - EXACT * tickRate);
    // A paused seek must take the same steps even if it spans several frames.
    if (item.target !== tick) {
      item.target = tick;
      item.stride = Math.max(1, Math.ceil((exact - item.next) / COARSE_STEPS));
    }
    const { stride } = item;
    for (let n = 1; item.next <= tick; n++) {
      if (n % 8 === 0 && performance.now() > deadline) return false;
      const at = item.next;
      // Long steps would skip the beginning, where most effects do the most.
      let ticks = at > first + 16 && at < exact ? Math.min(stride, exact - at) : 1;
      while (item.row < stream.first[id + 1] && stream.at[item.row] <= at) bind(item, item.row++);
      if (item.row < stream.first[id + 1]) ticks = Math.min(ticks, stream.at[item.row] - at);
      if (stop >= at) ticks = Math.min(ticks, stop - at + 1);
      let to = at + ticks - 1;
      aim(item, to);
      // Split fast travel until only a jump in a single recorded tick can break a position lock.
      while (ticks > 1 && item.kind.jumps.some(jump => jump(root.points))) {
        ticks = Math.ceil(ticks / 2);
        to = at + ticks - 1;
        aim(item, to);
      }
      if (at === first) root.settle();
      root.step(ticks * STEP);
      root.settle();
      if (stop >= 0 && to >= stop && root.ended < 0) root.end(stream.cut[id] === 1);
      item.next = to + 1;
      if (root.over() && to > first) {
        ends[id] = Math.min(ends[id], to + 1);
        return true;
      }
    }
    return true;
  }

  const center = new THREE.Vector3();
  const sphere = new THREE.Sphere();
  const box = new THREE.Box3();

  /** Whether an effect can be in the picture, by where its control points are. */
  function inView(id: number, tick: number, frustum: THREE.Frustum) {
    box.makeEmpty();
    for (let row = stream.first[id]; row < stream.first[id + 1]; row++) {
      if (stream.at[row] > tick && row > stream.first[id]) break;
      const point = stream.point[row], anchor = stream.anchor[row];
      if (point === SHOWN || point === SIDE) continue;
      const k = row * 3;
      if (anchor >= 0) {
        const stand = standOf(anchor, tick);
        if (stand) box.expandByPoint(center.set(stand.x, stand.y, stand.z));
      } else if (point === 0 || Math.abs(stream.place[k]) + Math.abs(stream.place[k + 1]) > 1500) {
        // The other points often carry sizes and colors.
        box.expandByPoint(center.set(stream.place[k], stream.place[k + 1], stream.place[k + 2]));
      }
    }
    if (box.isEmpty()) return false;
    box.getBoundingSphere(sphere);
    sphere.radius += REACH;
    return inPicture(sphere, frustum, kinds[stream.effect[id]]!.far);
  }

  function inPicture(sphere: THREE.Sphere, frustum: THREE.Frustum, far = FAR) {
    world.localToWorld(sphere.center);
    return sphere.center.distanceTo(stage.camera.position) - sphere.radius < Math.min(far, stage.camera.far) && frustum.intersectsSphere(sphere);
  }

  /** Whether only the other side sees an effect, which it tells as soon as it has run at all. */
  const isHidden = ({ side, theirs }: Playing, team?: Team) => side !== undefined && theirs !== (team !== undefined && team !== side);

  const active: number[] = [];
  const visible: System[] = [];
  let sought = -Infinity, watched = -1;

  /** First effect that started after a tick. */
  function after(tick: number) {
    let low = 0, high = count;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (stream.tick[mid] <= tick) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  /** Fetches the textures of what is about to play nearby. */
  function foresee(tick: number, frustum: THREE.Frustum) {
    if (Math.abs(tick - sought) < tickRate / 2) return;
    sought = tick;
    prepareAttached();
    for (let id = after(tick); id < count && stream.tick[id] < tick + AHEAD * tickRate; id++) {
      const kind = kinds[stream.effect[id]];
      if (!kind || !inView(id, stream.tick[id], frustum)) continue;
      prepareTextures(kind);
    }
  }

  // A model has to load before its materials can even be requested.
  function prepareAttached() {
    const events = attached[watched];
    const next = events?.[firstAtOrAfter(events, now)];
    if (next) prepareTextures(next.kind);
  }

  function prepareTextures(kind: Kind) {
    const names = kind.textures ??= [...new Set([...systemsOf(kind.system)].flatMap((system) => draw!.texturesOf(system)).concat(kind.status?.images.map(([, name]) => name) ?? []))];
    for (const name of names) textures.foresee(name);
    if (kind.status) statuses!.foresee(kind.status);
  }

  return {
    prepared, texture: textures.get,

    follow(index: number) {
      if (watched === index) return;
      watched = index;
      if (ready && frame) prepareAttached();
      sought = -Infinity;
    },

    setWalls(trace: typeof walls) {
      walls = trace;
      grounds.clear();
      bullets?.setTrace(ray);
    },

    /** Call once models and camera are where they are drawn. */
    update(tick: number, frustum: THREE.Frustum, team?: Team, advancing = false) {
      if (!ready || !draw || !statuses) return;
      // Orbit zoom can resize the heroes without advancing the clock.
      let resized = false;
      for (let i = 0; i < heroes.length; i++) {
        const scale = Math.fround(heroes[i].group.scale.x);
        if (scales[i] !== scale) resized = true;
        scales[i] = scale;
      }
      if (!advancing && (now !== tick || resized)) {
        if (now !== tick) playing.clear();
        else for (const [id, item] of playing) {
          if (item.bindings.some(binding => binding.model && stream.heroes[binding.anchor] >= 0)) playing.delete(id);
        }
        bullets!.reset();
      }
      frame++;
      now = tick;
      textures.trim();
      statuses.clear();
      draw.aim(stage.camera);
      draw.eye.toArray(surroundings.eye);
      toWorld.copy(world.matrixWorld).invert();

      placed.clear();
      active.length = visible.length = 0;
      const recent = after(tick - LONG * tickRate - 1), last = after(tick);
      // End times can shrink during playback. Split by start so rewind never visits the same effect twice.
      for (let id = recent; id < last; id++) if (tick < ends[id] && inView(id, tick, frustum)) active.push(id);
      for (const id of long) {
        if (id >= recent) break;
        if (tick < ends[id] && inView(id, tick, frustum)) active.push(id);
      }

      // Between two steps, effects are run to the second and drawn on their way there.
      const step = Math.ceil(tick - 0.01), part = Math.min(1, 1 - step + tick);
      const deadline = performance.now() + BUDGET;
      let behind = false;
      for (const id of active) {
        if (walls && loose.delete(stream.anchor[stream.first[id]])) stopAtWall(id);
        if (tick >= ends[id]) continue;
        const kind = kinds[stream.effect[id]]!;
        let item = playing.get(id);
        const changed = !advancing && item?.bindings.some(binding => binding.model !== attachedModel(binding, kind));
        if (!item || item.next > step + 1 || changed) playing.set(id, item = start(id, kind));
        item.used = frame;
        if (isHidden(item, team)) {
          item.current = false;
          continue;
        }
        const done = advance(item, step, deadline);
        if (done) item.current = true;
        else {
          behind = true;
          // One that only just began to catch up would show another moment.
          if (!item.current) continue;
        }
        if (!item.shown || tick >= ends[id]) continue;
        if (isHidden(item, team)) continue;
        if (kind.status) {
          const anchor = item.bindings.find(({ point }) => point === 0)?.anchor ?? -1;
          const wear = anchor < 0 ? undefined : posedOf(anchor).source?.model?.status;
          if (wear) statuses.show(wear, kind.status, item.root, id, tick / tickRate);
          if (!item.root.children.length) continue;
        }
        item.root.part = done ? part : 1;
        visible.push(item.root);
      }
      if (!bullets!.update(tick, step, part, deadline, (sphere, far) => inPicture(sphere, frustum, far), visible, advancing)) behind = true;
      draw.fill(visible, tick / tickRate);
      for (const [id, item] of playing) if (item.used < frame - 120 || tick >= ends[id] || tick < stream.tick[id]) playing.delete(id);
      foresee(tick, frustum);
      if (behind) requestDraw();
    },

    dispose() {
      if (closed) return;
      closed = true;
      if (ready && draw) stage.removeEffects(draw.pass);
      ready = false;
      draw?.dispose();
      statuses?.dispose();
      if (--store.views === 0) {
        stores.delete(canvas);
        canvas.removeEventListener('webglcontextlost', textures.release);
        canvas.removeEventListener('webglcontextrestored', textures.renew);
        textures.dispose();
      }
    },
  };
}
