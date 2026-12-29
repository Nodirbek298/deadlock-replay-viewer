import { PARTICLE_MESSAGE } from '@deademx/deadlock/proto';
import type { CUserMsg_ParticleManager } from '@deademx/deadlock/proto';

import { abilityId } from './ability.ts';
import bullets from './abilityBullets.json' with { type: 'json' };
import unitModels from './unitModels.json' with { type: 'json' };
import type { EffectStream, Flight, Shot } from './types.ts';

/** Rows of `point` that carry something other than a control point. */
export const SHOWN = 255;
/** A row that puts the control points where the effect's own file sets them up on its anchor. `attachment` is a place in `setups`. */
export const SETUP = 254;
/** A row with the side that sees the effect, and 1 if only the other side does. */
export const SIDE = 253;
/** A row that turns control point 2 the way its anchor moves and keeps the anchor's speed in control point 3, as the game's code does for slides. */
export const SLIDING = 249;
/** MODEL + control point selects an exported tome by its one-based attachment index. Zero clears it. */
export const MODEL = 128;
/** The setup the game's code falls back on. */
const PREVIEW = 'preview';
/** `attachment` of a place in the world that an effect only reaches where no wall stands before it. */
export const WALLED = 1;
/** Set for a beam that ends without meeting a wall. */
export const UNMET = 30;
/** Value of `cut` for effects that end with the entity they belonged to, unless they were to end by themselves. */
export const ORPHANED = 2;
/** Entities keep moving the effects they were given for about as long as those effects last. */
const FOLLOW_TICKS = 5 * 64;
/** An effect can be sent some ticks before the entity it belongs to. */
const APPEAR_TICKS = 8;
const NO_ENTITY = 0xffffff;
/** The game's sv_gravity. */
const GRAVITY = 800;
/** How near to a bullet's way an effect of its ability tells that it struck there: at a place, or at the middle of a hero. */
const STRUCK = [60, 110];
const HERO_MIDDLE = 45;

/** Where a bullet is, and optionally which way it goes, `ticks` after it was fired. */
export function flightAt({ from, way, fall }: Flight, ticks: number, tickRate: number, out: number[], toward?: number[]) {
  const t = ticks / tickRate;
  for (let k = 0; k < 3; k++) {
    out[k] = from[k] + way[k] * t;
    if (toward) toward[k] = way[k];
  }
  out[2] -= fall * t * t / 2;
  if (toward) toward[2] -= fall * t;
}

/** Beams the game draws from networked state rather than a particle message, by unit, with the unit's "laser" attachment. */
export const UNIT_BEAMS = new Map([
  ['npc_boss_tier1', { id: 17406551315355205975n, attachment: 5 }],
  ['npc_barrack_boss', { id: 17406551315355205975n, attachment: 5 }],
  ['npc_barrack_boss_amber', { id: 17406551315355205975n, attachment: 5 }],
  ['npc_barrack_boss_sapphire', { id: 6290181663634041116n, attachment: 5 }],
  ['npc_super_neutral', { id: 743757581674077885n, attachment: 6 }],
].map(([unit, beam]) => [abilityId(unit as string), beam as { id: bigint; attachment: number }]));
/** A Walker's beam is a modifier, aiming first and then firing. */
export const WALKER_BEAM = { modifier: abilityId('citadel_ability_tier2boss_laser_beam/m_lasermid'), aim: 6786189163151731004n, fire: 6092968845982474153n, attachment: 5 };
/** Bebop's Hyper Beam goes from his arm the way his ability aims. Its width and the radii around him and around its end are in units. */
export const HYPER_BEAM = { id: 7029504413591768978n, attachment: 46, length: 70 * 39.37, sizes: [2.9 * 39.37, 5 * 39.37, 4 * 39.37] };
const ZAP = 18215990143870461889n;
const FLOATING_HEALTH = 8918775066994872992n;

/** Control point 1 of effects that the game's code sizes itself. Dust Devil: its radius, its height above the ground and its own height. */
const SIZES = new Map([[17465975208551155299n, [4 * 39.37, 0.5 * 39.37, 8 * 39.37]]]);

interface Live {
  id: number;
  owner: number;
  rows: number[];
  last: Map<number, number[]>;
}

interface Tracked {
  handle: number;
  anchor: number;
  until: number;
  rows: number[];
  at?: number[];
}

const ROW = 8;

/**
 * Records every particle effect the game played, with each change of its control points.
 * `place` returns an entity's position, yaw and pitch while it exists, or `lately` where it was last; `known` tells whether the replay already carries its movement;
 * `exists` tells whether the entity is there.
 */
export function effectRecorder(
  place: (handle: number, lately?: boolean) => number[] | undefined,
  known: (handle: number) => boolean,
  heroOf: (handle: number) => number,
  exists: (handle: number) => boolean,
) {
  const ids: string[] = [];
  const idOf = new Map<bigint, number>();
  const live = new Map<number, Live>();
  const instances: { effect: number; tick: number; stop: number; cut: number; rows: number[] }[] = [];
  const turns: number[] = [];
  const anchors: number[] = [];
  const heroes: number[] = [];
  const anchorOf = new Map<number, number>();
  const tracked = new Map<number, Tracked>();
  const trackOf = (handle: number) => tracked.get(anchorOf.get(handle) ?? -1);
  const moving = new Set<Tracked>();
  /** Effects whose owner is still to come. */
  const early = new Set<{ index: number; entry: Live; tick: number }>();
  const met = new Map<number, number[]>();
  const setups: string[] = [];
  const models = Object.values(unitModels.models).map(({ name }) => name).filter(name => name.startsWith('tome_'));
  const followed = new Map<number, Set<number>>();
  /** What each effect follows. */
  const follows = new Map<number, number[]>();
  const owned = new Map<number, { instances: number[]; tick: number; seen: boolean }>();

  function begin(index: number, id: bigint, tick: number, owner = NO_ENTITY) {
    let effect = idOf.get(id);
    if (effect === undefined) {
      idOf.set(id, effect = ids.length);
      ids.push(id.toString(36));
    }
    const rows: number[] = [];
    const entry: Live = { id: instances.length, owner, rows, last: new Map() };
    live.set(index, entry);
    instances.push({ effect, tick, stop: -1, cut: 0, rows });
    if (owner !== NO_ENTITY && heroOf(owner) < 0) {
      const held = owned.get(owner);
      if (held) held.instances.push(entry.id);
      else owned.set(owner, { instances: [entry.id], tick, seen: false });
    }
    // Its owner stands in until a message moves control point 0.
    if (owner !== NO_ENTITY) {
      if (place(owner)) row(entry, tick, 0, attach(index, owner), 0, 0, 0, 0);
      else if (!leave(entry, tick, 0, owner)) early.add({ index, entry, tick });
    }
    return entry;
  }

  /** Notes where an entity is as a message names it, since it can be gone by the end of the tick. */
  function meet(handle: number) {
    const at = handle === NO_ENTITY ? undefined : place(handle);
    if (at) met.set(handle, at);
  }

  /** Puts a control point where an entity was that went on this tick, as things do that burst. */
  function leave(entry: Live, tick: number, point: number, handle: number) {
    const last = place(handle, true) ?? met.get(handle);
    if (!last) return false;
    const half = last[3] * Math.PI / 360;
    row(entry, tick, point, -1, 0, last[0], last[1], last[2], turns.push(0, 0, Math.sin(half), Math.cos(half)) / 4 - 1);
    return true;
  }

  function arrange(index: number, entry: Live, setup: string, tick: number) {
    let at = setups.indexOf(setup);
    if (at < 0) at = setups.push(setup) - 1;
    row(entry, tick, SETUP, attach(index, entry.owner), at, 0, 0, 0);
  }

  function sameTurn(a: number, b: number) {
    if (a < 0 || b < 0) return a === b;
    for (let i = 0; i < 4; i++) if (turns[a * 4 + i] !== turns[b * 4 + i]) return false;
    return true;
  }

  function row(entry: Live, tick: number, point: number, anchor: number, attachment: number, x: number, y: number, z: number, turn = -1) {
    const last = entry.last.get(point);
    if (last && last[0] === anchor && last[1] === attachment && last[2] === x && last[3] === y && last[4] === z && sameTurn(last[5], turn)) return;
    entry.last.set(point, [anchor, attachment, x, y, z, turn]);
    const { rows } = entry;
    // Several changes on one tick leave only the last.
    for (let i = rows.length - ROW; i >= 0 && rows[i] === tick; i -= ROW) {
      if (rows[i + 1] === point) {
        rows.splice(i, ROW);
        break;
      }
    }
    rows.push(tick, point, anchor, attachment, x, y, z, turn);
  }

  function attach(index: number, handle: number) {
    let anchor = anchorOf.get(handle);
    if (anchor === undefined) {
      anchorOf.set(handle, anchor = anchors.length);
      anchors.push(handle);
      heroes.push(-1);
    }
    // A pawn is there for a while before the hero it belongs to is known.
    if (heroes[anchor] < 0) heroes[anchor] = heroOf(handle);
    let track = tracked.get(anchor);
    if (!known(handle)) {
      if (!track) tracked.set(anchor, track = { handle, anchor, until: 0, rows: [] });
      track.until = Infinity;
      moving.add(track);
    } else if (track && heroes[anchor] >= 0) moving.delete(track);
    let users = followed.get(handle);
    if (!users) followed.set(handle, users = new Set());
    if (!users.has(index)) {
      users.add(index);
      const handles = follows.get(index);
      if (handles) handles.push(handle);
      else follows.set(index, [handle]);
    }
    return anchor;
  }

  function release(index: number, tick: number) {
    live.delete(index);
    for (const handle of follows.get(index) ?? []) {
      const users = followed.get(handle);
      if (!users?.delete(index) || users.size) continue;
      followed.delete(handle);
      const track = trackOf(handle);
      if (track) track.until = tick + FOLLOW_TICKS;
    }
    follows.delete(index);
  }

  function end(index: number, tick: number, cut: boolean) {
    const entry = live.get(index);
    if (!entry) return;
    instances[entry.id].stop = tick;
    instances[entry.id].cut = cut ? 1 : 0;
    release(index, tick);
  }

  function record(packet: CUserMsg_ParticleManager, tick: number) {
    const { index, createParticle, destroyParticleInvolving } = packet;
    if (createParticle) {
      release(index, tick);
      const entry = begin(index, createParticle.particleNameIndex, tick, createParticle.entityHandle);
      if (createParticle.controlPointConfiguration && entry.owner !== NO_ENTITY) arrange(index, entry, createParticle.controlPointConfiguration, tick);
      return;
    }
    if (destroyParticleInvolving) {
      const { entityHandle, destroyImmediately } = destroyParticleInvolving;
      for (const [id, entry] of live) {
        if (entry.owner === entityHandle || followed.get(entityHandle)?.has(id)) end(id, tick, destroyImmediately);
      }
      return;
    }
    const entry = live.get(index);
    if (!entry) return;
    if (packet.destroyParticle) end(index, tick, packet.destroyParticle.destroyImmediately);
    else if (packet.type === PARTICLE_MESSAGE.GAME_PARTICLE_MANAGER_EVENT_RELEASE) release(index, tick);
    else if (packet.updateParticleShouldDraw) row(entry, tick, SHOWN, -1, 0, packet.updateParticleShouldDraw.shouldDraw ? 1 : 0, 0, 0);
    else if (packet.setControlPointModel) {
      const { controlPoint, modelName } = packet.setControlPointModel;
      if (controlPoint < 0 || controlPoint >= 64) return;
      const kind = /^models\/props_gameplay\/powerup_tomes\/powerup_([a-z]+)_tome\.vmdl$/.exec(modelName)?.[1];
      const model = kind ? models.indexOf('tome_' + kind) + 1 : 0;
      const point = MODEL + controlPoint;
      if (model || entry.last.has(point)) row(entry, tick, point, -1, model, 0, 0, 0);
    } else if (packet.updateParticleTransform) {
      const { controlPoint, position, orientation } = packet.updateParticleTransform;
      let turn = -1;
      if (orientation) {
        turn = turns.length / 4;
        turns.push(orientation.x ?? 0, orientation.y ?? 0, orientation.z ?? 0, orientation.w ?? 1);
      }
      row(entry, tick, controlPoint, -1, 0, position?.x ?? 0, position?.y ?? 0, position?.z ?? 0, turn);
    } else if (packet.updateParticleEnt) {
      const { controlPoint, entityHandle, attachment, fallbackPosition, offsetPosition } = packet.updateParticleEnt;
      const at = place(entityHandle);
      if (!at) {
        if (fallbackPosition) row(entry, tick, controlPoint, -1, 0, fallbackPosition.x ?? 0, fallbackPosition.y ?? 0, fallbackPosition.z ?? 0);
        else leave(entry, tick, controlPoint, entityHandle);
        return;
      }
      // Where the server had the attachment, for viewers that do not pose this entity's model.
      const offset = fallbackPosition
        ? [(fallbackPosition.x ?? 0) - at[0], (fallbackPosition.y ?? 0) - at[1], (fallbackPosition.z ?? 0) - at[2]] : [0, 0, 0];
      if (!attachment && offsetPosition) {
        const { x = 0, y = 0, z = 0 } = offsetPosition, yaw = at[3] * Math.PI / 180;
        offset[0] += x * Math.cos(yaw) - y * Math.sin(yaw);
        offset[1] += x * Math.sin(yaw) + y * Math.cos(yaw);
        offset[2] += z;
      }
      const near = Math.hypot(offset[0], offset[1], offset[2]) < 1000;
      row(entry, tick, controlPoint, attach(index, entityHandle), attachment, near ? offset[0] : 0, near ? offset[1] : 0, near ? offset[2] : 0);
    }
  }

  /** Follows the entities whose movement the replay does not carry otherwise, and ends what belonged to entities that are gone. */
  function sample(tick: number) {
    met.clear();
    for (const [handle, held] of owned) {
      if (exists(handle)) held.seen = true;
      else if (held.seen || tick > held.tick + APPEAR_TICKS) {
        owned.delete(handle);
        if (held.seen) for (const id of held.instances) if (instances[id].stop < 0) Object.assign(instances[id], { stop: tick, cut: ORPHANED });
      }
    }
    for (const waiting of early) {
      const { index, entry: { owner, rows }, tick: start } = waiting;
      const placed = rows.some((point, i) => i % ROW === 1 && point === 0);
      if (!placed && place(owner)) rows.unshift(start, 0, attach(index, owner), 0, 0, 0, 0, -1);
      else if (!placed && tick <= start + APPEAR_TICKS) continue;
      early.delete(waiting);
    }
    for (const track of moving) {
      if (tick > track.until) {
        moving.delete(track);
        continue;
      }
      const at = place(track.handle);
      const { rows } = track;
      if (!at || at === track.at) continue;
      track.at = at;
      if (at.every((value, i) => value === rows[rows.length - at.length + i])) continue;
      rows.push(tick, ...at);
    }
  }

  /** Effects the game's code draws without a particle message, from the networked state behind them. */
  const beams = new Map<string | number, number>();
  let virtual = -1;
  function beam(key: string | number, id: bigint, handle: number, attachment: number, target: ArrayLike<number> | undefined, tick: number, sizes?: number[]) {
    let index = beams.get(key);
    if (!target) {
      if (index !== undefined) end(index, tick, false);
      beams.delete(key);
      return;
    }
    if (index === undefined) {
      beams.set(key, index = virtual--);
      begin(index, id, tick, handle);
      const entry = live.get(index)!;
      row(entry, tick, 0, attach(index, handle), attachment, 0, 0, 0);
      if (sizes) {
        row(entry, tick, 2, -1, 0, sizes[0], sizes[1], sizes[2]);
        row(entry, tick, 3, attach(index, handle), 0, 0, 0, 0);
      }
    }
    row(live.get(index)!, tick, 1, -1, sizes ? WALLED : 0, target[0], target[1], target[2]);
  }

  /** The bolt from Seven's ball to something it strikes. */
  function zap(ball: number, to: number[], tick: number) {
    const index = virtual--;
    const entry = begin(index, ZAP, tick, ball);
    row(entry, tick, 1, -1, 0, to[0], to[1], to[2]);
    release(index, tick);
  }

  const flights: Flight[] = [];
  const flying = new Set<{ index: number; flight: Flight; shooter: number; pierces: boolean; ends: Set<string>; last: number }>();
  let looked = 0;
  /** Flies the effect of an ability that the game fires as a bullet, of which the demo has only the shot. Returns whether it has one. */
  function launch(shot: Shot, shooter: number, tickRate: number, pierces: boolean) {
    const bullet = (bullets as Record<string, { effect: string; speed: number; gravity: number; life?: number; ends: string[] }>)[shot.weapon!];
    if (!bullet) return false;
    const { speed, gravity, life = 5, effect, ends } = bullet;
    const pitch = shot.pitch * Math.PI / 180, yaw = shot.yaw * Math.PI / 180, level = Math.cos(pitch) * speed;
    const index = virtual--;
    const entry = begin(index, BigInt(effect), shot.tick);
    const anchor = anchors.push(NO_ENTITY) - 1;
    heroes.push(-1);
    const flight: Flight = {
      anchor, tick: shot.tick, from: [shot.x, shot.y, shot.z],
      way: [Math.cos(yaw) * level, Math.sin(yaw) * level, -Math.sin(pitch) * speed], fall: gravity * GRAVITY,
    };
    flights.push(flight);
    row(entry, shot.tick, 0, anchor, 0, 0, 0, 0);
    flying.add({ index, flight, shooter, pierces, ends: new Set(ends.map((id) => BigInt(id).toString(36))), last: shot.tick + Math.min(life, (shot.maxRange ?? Infinity) / speed) * tickRate });
    return true;
  }

  const spot = [0, 0, 0];
  /** Ends the bullets that struck something on this tick. */
  function land(tick: number, tickRate: number) {
    const fresh = flying.size ? instances.slice(looked) : [];
    looked = instances.length;
    for (const bullet of flying) {
      const { index, flight, shooter, pierces, ends, last } = bullet;
      const struck = fresh.some(({ effect, rows }) => {
        if (!ends.has(ids[effect])) return false;
        for (let i = 0; i < rows.length; i += ROW) {
          const anchor = rows[i + 2];
          if (rows[i + 1] > 1 || (anchor >= 0 && (pierces || tick === flight.tick || anchors[anchor] === shooter))) continue;
          const at = anchor < 0 ? rows.slice(i + 4, i + 7) : place(anchors[anchor]);
          if (!at) continue;
          const z = at[2] + (anchor < 0 ? 0 : HERO_MIDDLE);
          for (let age = tick - flight.tick + 1, back = 0; back < 4 && age >= back; back++) {
            flightAt(flight, age - back, tickRate, spot);
            if (Math.hypot(spot[0] - at[0], spot[1] - at[1], spot[2] - z) < STRUCK[anchor < 0 ? 0 : 1]) return true;
          }
        }
        return false;
      });
      if (!struck && tick < last) continue;
      if (struck) flight.struck = true;
      end(index, tick, false);
      flying.delete(bullet);
    }
  }

  const held = new Map<string, { what: string; index: number }>();
  /**
   * Plays the effect that an entity's networked state names, for as long as `slot` holds the same thing.
   * The game attaches it as its file sets it up. `flight` is the radius of a projectile, `points` are rows of what the game's code sets besides.
   */
  function hold(slot: string, what: string, id: bigint, handle: number, tick: number, flight = -1, points: number[][] = []) {
    if (held.get(slot)?.what === what) return;
    drop(slot, tick);
    const index = virtual--;
    held.set(slot, { what, index });
    const entry = begin(index, id, tick, handle);
    const anchor = attach(index, handle);
    row(entry, tick, 0, anchor, 0, 0, 0, 0);
    // The apple spawns at point 10, then follows point 0 with its glow.
    if (id === FLOATING_HEALTH) row(entry, tick, 10, anchor, 0, 0, 0, 0);
    // Projectiles emit while this is set, which their files expect of the game's code.
    if (flight >= 0) row(entry, tick, 5, -1, 0, 1, 0, 0);
    arrange(index, entry, PREVIEW, tick);
    const size = SIZES.get(id);
    if (size) row(entry, tick, 1, -1, 0, size[0], size[1], size[2]);
    if (flight > 0) row(entry, tick, 2, -1, 0, flight, flight, flight);
    for (const [point, x, y, z] of points) row(entry, tick, point, -1, 0, x, y, z);
  }

  /** Has the effects of an entity that is gone go another way on its last ticks, given as rows of a tick and where it was. */
  function reroute(handle: number, way: number[][]) {
    const track = trackOf(handle);
    if (!track) return;
    const { rows } = track;
    while (rows.at(-6)! >= way[0][0]) rows.length -= 6;
    for (const at of way) rows.push(...at);
    moving.delete(track);
    // The pickup can be reused before the old effect has faded.
    anchorOf.delete(handle);
  }

  /** Gives a control point of what `slot` holds a number. */
  function set(slot: string, point: number, value: number, tick: number) {
    const entry = live.get(held.get(slot)?.index ?? NaN);
    if (entry) row(entry, tick, point, -1, 0, value, 0, 0);
  }

  /** Plays an effect under a hero for as long as the slide lasts, the one that it starts with. */
  function slide(slot: string, id: bigint, handle: number, tick: number) {
    if (held.has(slot)) return;
    const index = virtual--;
    held.set(slot, { what: 'slide', index });
    row(begin(index, id, tick, handle), tick, SLIDING, attach(index, handle), 0, 0, 0, 0);
  }

  /**
   * Strings an effect from the caster to whoever has its modifier. Files do not say between which attachments,
   * so it takes those of the effect that the demo has the game play between the same two.
   */
  function link(slot: string, what: string, id: bigint, from: number, to: number, tick: number) {
    if (held.get(slot)?.what === what) return;
    drop(slot, tick);
    const ends = [anchorOf.get(from), anchorOf.get(to)];
    const attachments = [0, 0];
    for (const { rows } of live.values()) {
      const [a, b] = ends.map((anchor, point) => rows.findIndex((value, i) => i % ROW === 2 && value === anchor && rows[i - 1] === point));
      if (a < 0 || b < 0) continue;
      attachments[0] = rows[a + 1];
      attachments[1] = rows[b + 1];
    }
    const index = virtual--;
    held.set(slot, { what, index });
    const entry = begin(index, id, tick);
    row(entry, tick, 0, attach(index, from), attachments[0], 0, 0, 0);
    row(entry, tick, 1, attach(index, to), attachments[1], 0, 0, 0);
  }

  /** Plays an effect where an entity was that went on this tick. */
  function burst(id: bigint, handle: number, tick: number) {
    begin(virtual, id, tick, handle);
    live.delete(virtual--);
  }

  function drop(slot: string, tick: number) {
    const holding = held.get(slot);
    if (!holding) return;
    end(holding.index, tick, false);
    held.delete(slot);
  }

  function finish(): EffectStream {
    const total = instances.reduce((sum, { rows }) => sum + rows.length / ROW, 0);
    const stream: EffectStream = {
      ids,
      effect: Uint16Array.from(instances, ({ effect }) => effect),
      tick: Uint32Array.from(instances, ({ tick }) => tick),
      stop: Int32Array.from(instances, ({ stop }) => stop),
      cut: Uint8Array.from(instances, ({ cut }) => cut),
      first: new Uint32Array(instances.length + 1),
      at: new Uint32Array(total),
      point: new Uint8Array(total),
      anchor: new Int32Array(total),
      attachment: new Uint8Array(total),
      place: new Float32Array(total * 3),
      turn: new Int32Array(total),
      turns: Float32Array.from(turns),
      anchors: Uint32Array.from(anchors),
      heroes: Int8Array.from(heroes),
      setups, models,
      flights,
      tracks: [...tracked.values()].filter(({ anchor, rows }) => heroes[anchor] < 0 && rows.length).map(({ anchor, rows }) => ({ anchor, rows: Float32Array.from(rows) })),
    };
    let n = 0;
    instances.forEach(({ rows }, i) => {
      stream.first[i] = n;
      for (let j = 0; j < rows.length; j += ROW, n++) {
        stream.at[n] = rows[j];
        stream.point[n] = rows[j + 1];
        stream.anchor[n] = rows[j + 2];
        stream.attachment[n] = rows[j + 3];
        stream.place.set([rows[j + 4], rows[j + 5], rows[j + 6]], n * 3);
        stream.turn[n] = rows[j + 7];
      }
    });
    stream.first[instances.length] = n;
    return stream;
  }

  return { meet, record, sample, beam, zap, launch, land, hold, set, burst, reroute, slide, link, drop, finish };
}
