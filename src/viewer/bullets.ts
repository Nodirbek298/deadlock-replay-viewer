import * as THREE from 'three';

import { isPulseLaunch } from '../replay/pulseGrenade.ts';
import { firstAtOrAfter } from '../replay/timeline.ts';
import type { Absorption, Hit, OrbHit, Replay, Shot, UnitHit } from '../replay/types.ts';
import { axesOf, drawDistance, STEP, System, systemsOf } from './effectSim.ts';
import type { CompiledSystem } from './effectSim.ts';

/** How the bullets of a weapon fly and look. Written by scripts/export-assets.mjs. */
export interface Weapon {
  /** Units per second. */
  speed: number;
  gravity?: number;
  /** Seconds. */
  life?: number;
  range?: number;
  radius?: number;
  /** Degrees that each bullet of a shotgun turns left and down, and the share of the shot's spread by which it strays from there. */
  bullets?: [number, number][];
  stray?: number;
  /** Effects: in flight, and where it lands on anything, on the map and on a hero. */
  tracer?: string;
  impact?: string;
  wall?: string;
  flesh?: string;
  /** What troopers throw at objectives instead. */
  lob?: Weapon;
}
/** By the subclass id that shots carry. */
export type Weapons = Record<string, Weapon>;

type Contact = Hit | UnitHit | OrbHit | Absorption;
/** Distance along a ray in the replay's space to the first wall, at most `far`. */
export type Trace = (from: THREE.Vector3, way: THREE.Vector3, far: number) => number;

const GRAVITY = 800;
const MAX_RANGE = 10000;
/** Seconds that a bullet and what it leaves behind can last. */
const LONGEST = 7;
const LINGER = 2.5;
/** Half the width of a hero. Damage is recorded once for all bullets of a shot that reach the same target. */
const WIDTH = 20;
/** How far the debris and embers of a bullet get from its way or from where it lands. */
const SCATTER = 1200;
/** The share of its way from the barrel to its path that a bullet still has to go falls off with this power. */
const JOIN = Math.log(0.2) / Math.log(0.5);

export function shotDirection(pitch: number, yaw: number, out: THREE.Vector3) {
  pitch = THREE.MathUtils.degToRad(pitch);
  yaw = THREE.MathUtils.degToRad(yaw);
  return out.set(Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch));
}

export function weaponOf(weapons: Weapons, shot: Shot): Weapon | undefined {
  // The demo records the grenade itself.
  if (isPulseLaunch(shot)) return;
  const weapon = weapons[shot.weapon ?? ''];
  if (!weapon) return shot.speed ? { speed: shot.speed } : undefined;
  return weapon.lob && shot.speed ? weapon.lob : weapon;
}

/** The damage that each shot did. Damage names the weapon but not the shot, so it goes to the one that would arrive then. */
export function matchHits(replay: Replay, weapons: Weapons) {
  const matches: (Contact[] | undefined)[] = new Array(replay.shots.length);
  const aim = new THREE.Vector3();
  const path = new THREE.Vector3();
  const guns = new Map<string, { tick: number; index: number; weapon: Weapon }[]>();
  for (const [index, shot] of replay.shots.entries()) {
    const weapon = shot.hero >= 0 && shot.weapon && weaponOf(weapons, shot);
    if (!weapon) continue;
    const key = shot.hero + ':' + shot.weapon;
    const list = guns.get(key);
    if (list) list.push({ tick: shot.tick, index, weapon });
    else guns.set(key, [{ tick: shot.tick, index, weapon }]);
  }
  const blocked = replay.absorptions?.filter((event) => event.damage === 0 && event.impact && event.attacker >= 0) ?? [];
  for (const hit of [...replay.hits, ...(replay.unitHits ?? []), ...(replay.orbHits ?? []), ...blocked]) {
    const p = hit.impact;
    const fired = p && guns.get(hit.attacker + ':' + p.weapon);
    if (!fired) continue;
    let found = -1, closest = Infinity;
    for (let i = firstAtOrAfter(fired, hit.tick, false) - 1; i >= 0; i--) {
      const { index, weapon } = fired[i];
      const shot = replay.shots[index];
      const delay = hit.tick - shot.tick;
      if (delay > replay.tickRate * LONGEST) break;
      path.set(p.x - shot.x, p.y - shot.y, p.z - shot.z);
      const distance = path.length();
      if (!distance || distance > Math.min(shot.maxRange ?? MAX_RANGE, MAX_RANGE)) continue;
      const expected = distance / (shot.speed ?? weapon.speed) * replay.tickRate;
      // Items make bullets faster, never slower.
      if (delay > expected + 2 || delay < expected * 0.4 - 1) continue;
      const alignment = shotDirection(shot.pitch, shot.yaw, aim).dot(path) / distance;
      if (alignment < (delay < 2 ? 0.96 : 0.999)) continue;
      if (Math.abs(delay - expected) >= closest) continue;
      closest = Math.abs(delay - expected);
      found = index;
    }
    if (found >= 0) (matches[found] ??= []).push(hit);
  }
  return matches;
}

/** Seconds a bullet flies if nothing is in its way. */
const longest = (shot: Shot, { speed, range, life }: Weapon) => Math.min((shot.maxRange ?? range ?? MAX_RANGE) / (shot.speed ?? speed), life ?? LONGEST - LINGER);

interface Landing {
  /** Seconds after the shot. */
  time: number;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  on: 'wall' | 'hero' | 'unit';
}

export interface Flight {
  from: THREE.Vector3;
  way: THREE.Vector3;
  speed: number;
  /** Units per second squared. */
  fall: number;
  /** Seconds until it is gone. */
  time: number;
  /** From its path to the barrel, and the seconds it takes to join the path. */
  offset: THREE.Vector3;
  join: number;
  landings: Landing[];
}

export function flightAt({ from, way, speed, fall, offset, join }: Flight, seconds: number, out: THREE.Vector3) {
  out.copy(from).addScaledVector(way, speed * seconds);
  out.z -= fall * seconds * seconds / 2;
  if (seconds < join) out.addScaledVector(offset, (1 - seconds / join) ** JOIN);
  return out;
}

const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), side = new THREE.Vector3();

function surface(at: THREE.Vector3, way: THREE.Vector3, trace: Trace, out: THREE.Vector3) {
  // Three rays next to each other tell how the wall lies.
  side.set(-way.y, way.x, 0);
  if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
  side.normalize();
  const reach = 40;
  const spot = (x: number, y: number, to: THREE.Vector3) => {
    to.copy(at).addScaledVector(way, -8).addScaledVector(side, x).addScaledVector(out.crossVectors(side, way), y);
    return to.addScaledVector(way, trace(to, way, reach));
  };
  spot(0, 0, a);
  spot(1, 0, b);
  spot(0, 1, c);
  out.crossVectors(b.sub(a), c.sub(a)).normalize();
  if (!out.lengthSq()) return out.copy(way).negate();
  return out.dot(way) > 0 ? out.negate() : out;
}

/** The bullets of a shot, from where it left the barrel to where each lands. */
export function flightsOf(replay: Replay, index: number, weapon: Weapon, hits: Contact[], barrel: THREE.Vector3 | undefined, trace: Trace | null) {
  const shot = replay.shots[index];
  const { tickRate } = replay;
  const speed = shot.speed ?? weapon.speed;
  const fall = GRAVITY * (shot.gravity ?? weapon.gravity ?? 0);
  const limit = longest(shot, weapon);
  const spread = (weapon.stray ?? 0) * (shot.spread ?? 0);
  const count = shot.count ?? weapon.bullets?.length ?? 1;
  THREE.MathUtils.seededRandom(index + 1);
  const flights: Flight[] = [];
  for (let i = 0; i < count; i++) {
    let [yaw, pitch] = weapon.bullets?.[i] ?? [0, 0];
    if (i && spread) {
      const angle = THREE.MathUtils.seededRandom() * 2 * Math.PI, radius = spread * Math.sqrt(THREE.MathUtils.seededRandom());
      yaw += radius * Math.cos(angle);
      pitch += radius * Math.sin(angle);
    }
    flights.push({
      from: new THREE.Vector3(shot.x, shot.y, shot.z), way: shotDirection(shot.pitch + pitch, shot.yaw + yaw, new THREE.Vector3()),
      speed, fall, time: limit, offset: new THREE.Vector3(), join: 0, landings: [],
    });
  }

  const land = (flight: Flight, time: number, point: THREE.Vector3, on: Landing['on']) => {
    flight.landings.push({ time, point: point.clone(), normal: flight.way.clone().negate(), on });
    if (!shot.pierces) flight.time = time;
  };
  const struck = shot.npcImpact ? [{ tick: shot.npcImpact.tick, impact: shot.npcImpact }] : hits;
  const taken = new Set<Flight>();
  for (const hit of struck) {
    const point = a.set(hit.impact!.x, hit.impact!.y, hit.impact!.z);
    const path = b.subVectors(point, flights[0].from);
    const distance = path.length();
    if (!distance) continue;
    path.divideScalar(distance);
    let nearest = flights[0];
    for (const flight of flights) if (flight.way.dot(path) > nearest.way.dot(path)) nearest = flight;
    const delay = (hit.tick - shot.tick) / tickRate;
    const time = Math.min(limit, distance / speed, delay || Infinity);
    const on = 'victim' in hit && !('amount' in hit) || shot.npcImpact ? 'hero' : 'unit';
    for (const flight of flights) {
      const own = flight === nearest;
      if (taken.has(flight) || (!own && c.copy(flight.from).addScaledVector(flight.way, distance).distanceTo(point) > WIDTH)) continue;
      if (own && !shot.pierces) {
        flight.way.copy(path);
        flight.speed = distance / time;
        flight.fall = 0;
      }
      if (!shot.pierces) taken.add(flight);
      land(flight, time, own ? point : c, on);
    }
  }

  for (const flight of flights) {
    if (taken.has(flight)) continue;
    // Troopers throw at the middle of an objective, which is not a wall.
    if (weapon.speed < 2000 && fall && shot.trooper !== undefined) {
      const flat = Math.hypot(flight.way.x, flight.way.y);
      for (const { x, y, z, team, destroyedTick } of replay.objectives) {
        if (team === shot.team || (destroyedTick != null && destroyedTick < shot.tick)) continue;
        const dx = x - shot.x, dy = y - shot.y;
        const ahead = (dx * flight.way.x + dy * flight.way.y) / flat;
        if (ahead <= 0 || Math.abs(dx * flight.way.y - dy * flight.way.x) / flat > 40) continue;
        const time = ahead / flat / speed;
        const height = flightAt(flight, time, c).z - z;
        if (time < flight.time && height > 0 && height < 400) flight.time = time;
      }
      if (flight.time < limit) land(flight, flight.time, flightAt(flight, flight.time, c), 'wall');
    }
    if (!trace) continue;
    // A falling bullet is followed in straight pieces.
    const piece = fall ? 0.2 / Math.sqrt(fall / GRAVITY) : Infinity;
    const end = flight.time;
    const from = new THREE.Vector3(), to = new THREE.Vector3();
    for (let start = 0; start < end; start += piece) {
      const stop = Math.min(end, start + piece);
      flightAt(flight, start, from);
      flightAt(flight, stop, to).sub(from);
      const far = to.length();
      const way = to.divideScalar(far);
      const reached = trace(from, way, far);
      if (reached >= far - 0.01) continue;
      flight.time = start + (stop - start) * reached / far;
      flight.landings.length = shot.pierces ? flight.landings.filter(({ time }) => time <= flight.time).length : 0;
      const point = from.addScaledVector(way, reached);
      flight.landings.push({ time: flight.time, point: point.clone(), normal: surface(point, way, trace, new THREE.Vector3()), on: 'wall' });
      break;
    }
  }

  if (!barrel || barrel.distanceTo(flights[0].from) > 200) return flights;
  for (const flight of flights) {
    flight.offset.subVectors(barrel, flight.from);
    if (flight.offset.dot(flight.way) >= flight.time * flight.speed) {
      flight.offset.setScalar(0);
      continue;
    }
    // As the game does: the slower, the longer it takes, and never beyond where the bullet lands.
    flight.join = Math.min(weapon.life ?? Infinity, THREE.MathUtils.clamp(THREE.MathUtils.mapLinear(speed, 1000, 8000, 1, 0.08), 0.08, 1));
    if (flight.time >= flight.join) continue;
    flight.offset.multiplyScalar(THREE.MathUtils.clamp(THREE.MathUtils.mapLinear(flight.time / flight.join * speed, 150, 1000, 0, 1), 0, 1));
    flight.join = flight.time;
  }
  return flights;
}

/** Names of the effects that the bullets of a replay use, apart from those it recorded itself. */
export function bulletEffects(replay: Replay, weapons: Weapons, effects: Record<string, string>) {
  const names = new Set<string>();
  for (const shot of replay.shots) {
    const { tracer, impact, wall, flesh } = weaponOf(weapons, shot) ?? {};
    for (const name of [tracer, impact, wall, flesh, effects[shot.tracer ?? ''], ...shot.extra?.map(({ id }) => effects[id]) ?? []]) if (name) names.add(name);
  }
  return names;
}

interface Part {
  flight: Flight;
  root: System;
  /** Set for what plays where the bullet lands. */
  landing?: Landing;
  /** All that it can fill, and from how far away it is drawn. */
  bounds: THREE.Sphere;
  far: number;
  /** Tick to simulate next, which it only is while it can be in the picture. */
  next: number;
  current: boolean;
}

interface Live {
  parts: Part[];
  hasBarrel: boolean;
  /** Bullets of the shot. */
  count: number;
  /** Tick after the last one it was asked for. */
  next: number;
  used: number;
}

/** Flies the bullets of every shot with the tracers and impacts of the game. */
export function createBullets(replay: Replay, weapons: Weapons, effects: Record<string, string>, systemOf: (name: string) => CompiledSystem | undefined,
  world: System['root']['world'], barrelOf: (shot: Shot) => THREE.Vector3 | undefined) {
  const { shots, tickRate } = replay;
  const hits = matchHits(replay, weapons);
  const live = new Map<number, Live>();
  const kinds = shots.map((shot) => shot.effect ? undefined : weaponOf(weapons, shot));
  /** Ticks at which nothing is left of a shot, as far as known. */
  const ends = new Float64Array(shots.length);
  const forget = () => shots.forEach((shot, i) => { ends[i] = kinds[i] ? shot.tick + (longest(shot, kinds[i]) + LINGER) * tickRate : -1; });
  forget();
  const drawn = new Map<CompiledSystem, { far: number; reach: number }>();
  const axes = new Float32Array(9);
  const position = new THREE.Vector3(), way = new THREE.Vector3();
  const sphere = new THREE.Sphere();
  let trace: Trace | null = null;
  let frame = 0;

  function face(direction: THREE.Vector3) {
    axesOf(-Math.asin(THREE.MathUtils.clamp(direction.z, -1, 1)) * THREE.MathUtils.RAD2DEG, Math.atan2(direction.y, direction.x) * THREE.MathUtils.RAD2DEG, 0, axes);
    return axes;
  }

  function begin(index: number, weapon: Weapon): Live {
    const shot = shots[index];
    const parts: Part[] = [];
    const add = (flight: Flight, name: string | undefined, landing?: Landing) => {
      const system = name && systemOf(name);
      if (!system) return;
      let kind = drawn.get(system), wait = 0;
      if (!kind) {
        // Points past these hold numbers such as the speed. What starts at one can be anywhere.
        const places = landing ? 2 : 0;
        const astray = [...systemsOf(system)].some(({ data }) => data.init?.some(({ TransformInput: at }) => at?.nControlPoint > places));
        drawn.set(system, kind = { far: drawDistance(system), reach: astray ? Infinity : SCATTER });
      }
      const bounds = new THREE.Sphere(undefined, kind.reach);
      if (landing) {
        bounds.center.copy(landing.point);
        wait = Math.max(0, Math.ceil(landing.time * tickRate) - 1);
        while (wait / tickRate < landing.time) wait++;
      } else {
        const half = flight.speed * flight.time / 2;
        bounds.center.copy(flight.from).addScaledVector(flight.way, half);
        bounds.radius += half + flight.offset.length() + flight.fall * flight.time ** 2 / 2;
      }
      const root = new System(system, Math.imul(index * 64 + parts.length + 1, 0x9e3779b1) >>> 0, { world, bodies: [] });
      parts.push({ flight, landing, root, bounds, far: kind.far, next: shot.tick + wait, current: false });
    };
    let last = 0;
    const barrel = barrelOf(shot);
    const flights = flightsOf(replay, index, weapon, hits[index] ?? [], barrel, trace);
    for (const [i, flight] of flights.entries()) {
      add(flight, shot.tracer ? effects[shot.tracer] : weapon.tracer);
      for (const { id, bullets } of shot.extra ?? []) if (!bullets || bullets >> i & 1) add(flight, effects[id]);
      for (const landing of flight.landings) {
        add(flight, weapon.impact, landing);
        if (landing.on !== 'unit') add(flight, landing.on === 'wall' ? weapon.wall : weapon.flesh, landing);
      }
      last = Math.max(last, flight.time);
    }
    ends[index] = shot.tick + (last + LINGER) * tickRate;
    return { parts, hasBarrel: !!barrel, count: flights.length, next: shot.tick, used: frame };
  }

  function step(part: Part, seconds: number, first: boolean, count: number) {
    const { flight, root, landing } = part;
    if (landing) {
      if (!root.time) {
        const { point: { x, y, z }, normal } = landing;
        way.copy(flight.way);
        root.setPoint(0, x, y, z, face(normal));
        root.setPoint(1, x, y, z, face(way.addScaledVector(normal, -2 * way.dot(normal))));
        root.setPoint(2, x, y, z, face(way.copy(flight.way).negate()));
        root.setPoint(3, count, count, count);
        root.setPoint(4, normal.x, normal.y, normal.z);
        root.settle();
      }
      root.step(STEP);
      return;
    }
    if (root.ended < 0) {
      const at = Math.min(seconds, flight.time);
      flightAt(flight, at, position);
      way.copy(flight.way).multiplyScalar(flight.speed);
      way.z -= flight.fall * at;
      way.normalize();
      root.setPoint(0, position.x, position.y, position.z, face(way));
      root.setPoint(2, way.x, way.y, way.z);
      if (first) {
        root.setPoint(3, flight.speed, 1, 0);
        root.settle();
      }
    }
    root.step(STEP);
    root.settle();
    if (seconds >= flight.time && root.ended < 0) root.end();
  }

  return {
    reset() {
      live.clear();
    },

    setTrace(next: Trace | null) {
      trace = next;
      live.clear();
      forget();
    },

    /** Runs the bullets in the picture up to `to` and adds them to what is drawn. Returns false if it ran out of time. */
    update(tick: number, to: number, part: number, deadline: number, inPicture: (sphere: THREE.Sphere, far?: number) => boolean, out: System[], advancing = false) {
      frame++;
      let done = true;
      const last = firstAtOrAfter(shots, tick, false);
      for (let index = firstAtOrAfter(shots, tick - LONGEST * tickRate); index < last; index++) {
        if (tick >= ends[index]) continue;
        const shot = shots[index];
        let item = live.get(index);
        if (!item || item.next > to + 1 || (!advancing && item.hasBarrel !== !!barrelOf(shot))) {
          const reach = Math.min(shot.maxRange ?? MAX_RANGE, MAX_RANGE) / 2;
          sphere.center.set(shot.x, shot.y, shot.z).addScaledVector(shotDirection(shot.pitch, shot.yaw, way), reach);
          sphere.radius = reach + 200;
          if (!inPicture(sphere)) continue;
          if (performance.now() >= deadline) {
            done = false;
            continue;
          }
          live.set(index, item = begin(index, kinds[index]!));
        }
        item.used = frame;
        item.next = to + 1;
        let left = false;
        for (const each of item.parts) {
          const { root } = each;
          if (root.time && root.over()) continue;
          left = true;
          if (each.next > to && !root.time) continue;
          if (!inPicture(sphere.copy(each.bounds), each.far)) {
            // Back in the picture it has to catch up before it shows.
            each.current = false;
            continue;
          }
          while (each.next <= to && performance.now() < deadline) {
            step(each, (each.next - shot.tick) / tickRate, each.next === shot.tick, item.count);
            each.next++;
          }
          if (each.next > to) each.current = true;
          else {
            done = false;
            if (!each.current) continue;
          }
          if (root.over()) continue;
          root.part = each.next > to ? part : 1;
          out.push(root);
        }
        if (!left) ends[index] = Math.min(ends[index], to + 1);
      }
      for (const [index, item] of live) if (item.used < frame) live.delete(index);
      return done;
    },
  };
}
