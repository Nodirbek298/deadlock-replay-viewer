import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

import { isStanding } from '../replay/sample.ts';
import { firstAtOrAfter, lastAtOrBefore } from '../replay/timeline.ts';
import type { HeroTrack, Replay, UnitTarget } from '../replay/types.ts';
import unitStatus from '../replay/unitStatus.json' with { type: 'json' };
import { heroImage } from './icons.ts';
import { createVitals, hurtFor, recentLoss } from './vitals.ts';
import type { createWalls } from './walls.ts';

interface Status {
  name?: string;
  /** Height over the unit's feet that its overhead panel is centered at. */
  bar?: number;
  /** The same for damage numbers. */
  numbers?: number;
  souls?: number;
  growth?: number;
}

const METERS_PER_UNIT = 0.0254;
const RANGE = 4000;
const NEUTRAL_RANGE = 800;
const FADE = 200;
// Chosen by eye. The game's own delay is not known.
const SIGHT_FADE = 0.15;
// Heroes this far away get a portrait whether or not they are in sight.
export const ALWAYS_MARKED = 10000;
// From the center of the panel to the far end of the widest name, in its pixels.
const PANEL_REACH = 105;
const unitStatuses: Record<string, Status> = unitStatus.units;
const heroStatuses: Record<string, Status> = unitStatus.heroes;
// Game names of the subclasses for each kind, for demos that do not tell which one a unit is.
const KIND_UNITS: Partial<Record<UnitTarget['kind'], string>> = {
  Guardian: 'npc_boss_tier1', Walker: 'npc_boss_tier2', 'Base Guardian': 'npc_barrack_boss',
  'Sinner’s Sacrifice': 'neutral_sinners_sacrifice', Sentry: 'npc_shielded_sentry', Trooper: 'trooper_normal',
};
const WITHOUT_PLATE = new Set<UnitTarget['kind']>(['Patron', 'Mid Boss', 'Trooper', 'Chess Piece', 'Slide Trap']);

// Their plates do not shake.
const STEADY = new Set<UnitTarget['kind']>(['Guardian', 'Walker', 'Base Guardian', 'Shrine']);
/** citadel_unit_status_recent_damage_time. */
export const HURT_SECONDS = 0.25;

export const statusOf = ({ kind, npc, team }: Pick<UnitTarget, 'kind' | 'npc' | 'team'>): Status =>
  unitStatuses[kind === 'Shrine' ? (team ? 'shrine_sapphire' : 'shrine_amber') : npc ?? KIND_UNITS[kind] ?? ''] ?? {};

/** World units per pixel of the overhead panel, which keeps its size on screen up close and in the world farther away. */
export const plateScale = (distance: number) => 0.2 + 0.8 * Math.min(1, distance / 800);

/** How high over a hero's feet the panel is centered, given the height of the head. */
export const heroAnchor = (id: number, head: number) => heroStatuses[id]?.bar ?? Math.max(75, head + 16);

/** Moves a panel's height toward the head's, slowly for a nod and fast for a crouch. */
export function easeAnchor(from: number, to: number, seconds: number) {
  if (seconds <= 0 || seconds >= 0.5) return to;
  const rate = 2 + 28 * THREE.MathUtils.clamp((Math.abs(to - from) - 2) / 8, 0, 1);
  return to + (from - to) * Math.exp(-rate * seconds);
}

/** The game's HUD spreads its marks for places in the world this much farther from the middle row than the view does,
    as measured on its 16:9 frames. */
export const hudRow = (y: number, height: number) => height / 2 + 1.19 * (y - height / 2);

// Room on each side of an on-screen cast, in screen pixels before the plate scales its text.
export function castRoom(x: number, width: number) {
  const offset = Math.abs(x) <= 1 ? x * width / 2 : 0;
  return [width / 2 + offset - 4, width / 2 - offset - 4];
}

/** The shoulder plate grows upward on narrow screens. Its name and cast stop shrinking at 9px. */
export function heroPlateBox(x: number, y: number, scale: number, width: number, compact: boolean, name: number, fit: number, cast: number) {
  const font = compact ? Math.max(scale, 9 / 13) : scale;
  const half = name / 2 * (compact ? Math.max(scale, 9 / (13 * fit)) : scale);
  let left = x - Math.max(50 * scale, half), right = x + Math.max(46 * scale, half);
  let rise = 40 * scale + (name ? 20 * font : 0);
  if (cast) {
    const size = compact ? Math.max(scale, 9 / 11) : scale;
    const length = cast * size;
    const start = x < 0 || x > width ? x - length / 2 : THREE.MathUtils.clamp(x - length / 2, 4, width - 4 - length);
    left = Math.min(left, start);
    right = Math.max(right, start + length);
    rise = 46 * scale + 18 * font + 16 * size;
  }
  // A hurt plate tilts by up to three degrees around its origin.
  const pad = Math.max(rise, x - left, right - x) * 0.053 + 1;
  return { left: left - pad, right: right + pad, top: y - rise - pad, bottom: y - 17 * scale + pad };
}

export function plateOpacity(distance: number, range = RANGE) {
  return THREE.MathUtils.clamp((range + FADE - distance) / FADE, 0, 1);
}

/** How much of a plate is left this many seconds after its owner went behind cover, so that a pole or rail in the way does not blink it. */
export const sightHeld = (seconds: number) => (seconds < 0 ? 0 : Math.max(0, 1 - seconds / SIGHT_FADE));

/** Overhead names dim 25 m from the camera and are gone at 35 m. */
export function nameFade(distance: number) {
  const meters = distance * METERS_PER_UNIT;
  return meters > 35 ? 'faded' : meters > 25 ? 'fading' : 'near';
}

/** The size step of the portrait that marks a distant hero, if the hero gets one. */
export function indicatorStep(distance: number, inSight: boolean) {
  if (distance < (inSight ? ALWAYS_MARKED : 2000)) return;
  return distance >= ALWAYS_MARKED ? 'extreme' : distance >= 5000 ? 'very-far' : distance >= 3000 ? 'far' : 'near';
}

/** Souls for killing a neutral, which grow by a share of the first reward each full minute. */
export const neutralBounty = ({ souls = 0, growth = 0 }: Status, clock: number) =>
  Math.floor(souls * (1 + growth / 100 * Math.max(0, Math.floor(clock / 60))));

/** The name and vitals over a hero or unit, laid out in the pixels of the game's panel around its center. */
export function createPlate(title: string) {
  const element = document.createElement('span');
  element.className = 'plate';
  const name = document.createElement('b');
  name.textContent = title;
  const vitals = createVitals();
  element.append(name, vitals.element);
  let fade = '';
  let shaking = false;
  return {
    element,
    name,
    vitals,
    /** `hurt` is how long its owner has been taking damage, in seconds. */
    place(distance: number, scale: number, opacity: number, hurt?: number) {
      element.style.setProperty('--scale', scale.toFixed(3));
      element.style.setProperty('--seen', opacity.toFixed(2));
      const next = nameFade(distance);
      if (next !== fade) element.dataset.name = fade = next;
      if ((hurt !== undefined) !== shaking) element.classList.toggle('hurt', shaking = !shaking);
      if (shaking) element.style.setProperty('--age', String(hurt));
    },
  };
}

/** The portrait, name and distance that mark a hero who is far away or behind walls. */
export function createIndicator(hero: HeroTrack) {
  const element = document.createElement('span');
  element.className = 'indicator';
  const name = document.createElement('b');
  name.textContent = hero.player || hero.hero;
  const critical = document.createElement('em');
  critical.textContent = 'Critical';
  const range = document.createElement('small');
  element.append(name, heroImage(hero.heroId, '', true), critical, range);
  let shown = -1;
  return {
    element,
    name,
    update(distance: number, step: string, dim: boolean, low: boolean, shift: number) {
      element.style.setProperty('--shift', `${shift.toFixed(1)}px`);
      const meters = Math.round(distance * METERS_PER_UNIT);
      if (meters !== shown) range.textContent = `${shown = meters}m`;
      if (element.dataset.step !== step) element.dataset.step = step;
      element.classList.toggle('dim', dim);
      element.classList.toggle('low', low);
    },
  };
}

let ruler: CanvasRenderingContext2D | null = null;

/** Shrinks a name that is wider than the game allows, once its font has loaded. Sizes are the game's pixels. */
export function fitName(name: HTMLElement, size = 13, width = 166) {
  const font = `700 ${size}px "Valve Oracle"`;
  document.fonts.load(font).then(() => {
    ruler ??= document.createElement('canvas').getContext('2d')!;
    ruler.font = font;
    name.style.setProperty('--fit', String(Math.min(1, width / (ruler.measureText(name.textContent!).width || 1))));
  });
}

/** Puts where a unit stands at `tick` in `out` and returns its last recorded state, or nothing once it is gone. */
export function unitAt(replay: Replay, target: UnitTarget, tick: number, out: THREE.Vector3) {
  if (tick >= (target.until ?? Infinity)) return;
  const next = firstAtOrAfter(target.states, tick, false);
  const current = target.states[next - 1];
  if (!current?.health) return;
  out.set(current.x, current.y, current.z);
  const later = target.states[next];
  if (later?.health) {
    // Stationary samples are omitted. Only interpolate into the next recorded movement step.
    const span = Math.min(later.tick - current.tick, replay.unitStride * replay.ticksPerSample);
    if (later.tick - tick < span) {
      const t = 1 - (later.tick - tick) / span;
      out.set(out.x + (later.x - out.x) * t, out.y + (later.y - out.y) * t, out.z + (later.z - out.z) * t);
    }
  }
  return current;
}

/** Names and health bars over objectives, neutrals and sentries, as the game draws them behind a hero. */
export function createUnitPlates(replay: Replay, labels: THREE.Object3D, teamColor: (team: number) => string) {
  const shown = new Map<UnitTarget, ReturnType<typeof make>>();
  const spare: ReturnType<typeof make>[] = [];
  const spot = new THREE.Vector3();
  const sight = new THREE.Vector3();
  const ahead = new THREE.Vector3();
  const panel = new THREE.Sphere();
  let watched = -1;

  function make() {
    const plate = createPlate('');
    const element = document.createElement('div');
    element.className = 'unit';
    const bounty = plate.element.appendChild(document.createElement('small'));
    element.append(plate.element);
    const label = new CSS2DObject(element);
    label.center.set(0, 0);
    labels.add(label);
    return { ...plate, label, bounty, seenAt: 0, hits: [] as { tick: number; damage: number }[] };
  }

  function take(target: UnitTarget, name: string) {
    const plate = spare.pop() ?? make();
    const { element } = plate.label;
    element.dataset.kind = target.kind;
    element.dataset.npc = target.npc ?? '';
    if (target.team < 0) delete element.dataset.team;
    else element.dataset.team = String(target.team);
    element.style.setProperty('--team', target.team < 0 ? '' : teamColor(target.team));
    plate.name.textContent = name;
    fitName(plate.name);
    plate.bounty.hidden = target.team >= 0;
    plate.hits = target.states.flatMap(({ tick, health }, i) => {
      const damage = (target.states[i - 1]?.health ?? 0) - health;
      return damage > 0 ? { tick, damage } : [];
    });
    shown.set(target, plate);
    return plate;
  }

  /** `spot` holds where the unit stands. */
  function show(target: UnitTarget, tick: number, health: number, maxHealth: number, camera: THREE.PerspectiveCamera,
    frustum: THREE.Frustum, pixels: number, walls: ReturnType<typeof createWalls> | null, invulnerable = false) {
    const status = statusOf(target);
    spot.z += status.bar ?? target.height;
    labels.localToWorld(sight.copy(spot));
    panel.center.copy(sight);
    sight.sub(camera.position);
    const distance = sight.length();
    const range = target.team < 0 ? NEUTRAL_RANGE : RANGE;
    const depth = sight.dot(camera.getWorldDirection(ahead));
    if (distance >= range + FADE || depth < camera.near) return;
    panel.radius = PANEL_REACH * plateScale(distance);
    if (!frustum.intersectsSphere(panel)) return;
    const covered = walls && walls(camera.position, sight.divideScalar(distance), distance) < distance - 8;
    const held = covered ? sightHeld((tick - (shown.get(target)?.seenAt ?? Infinity)) / replay.tickRate) : 1;
    if (!held) return;
    const plate = shown.get(target) ?? take(target, status.name ?? '');
    if (!covered) plate.seenAt = tick;
    plate.label.visible = true;
    plate.label.position.copy(spot);
    const near = 0.3 + 0.7 * Math.min(1, distance ** 2 / 50000);
    plate.place(distance, plateScale(distance) * pixels / depth, Math.min(plateOpacity(distance, range), near) * held * (invulnerable ? 0.37 : 1),
      STEADY.has(target.kind) ? undefined : hurtFor(plate.hits, tick, replay.tickRate, HURT_SECONDS));
    plate.vitals.update({ health, maxHealth }, false, recentLoss(plate.hits, tick, replay.tickRate, maxHealth));
    if (target.team >= 0) return;
    const sample = Math.min(replay.clock.length - 1, Math.floor(tick / replay.ticksPerSample));
    const souls = String(neutralBounty(status, replay.clock[sample]));
    if (plate.bounty.textContent !== souls) plate.bounty.textContent = souls;
  }

  return (tick: number, camera: THREE.PerspectiveCamera | null, frustum: THREE.Frustum, pixels: number,
    walls: ReturnType<typeof createWalls> | null, followed: number, advancing: boolean) => {
    for (const plate of shown.values()) {
      plate.label.visible = false;
      if (!advancing || followed !== watched) plate.seenAt = Infinity;
    }
    watched = followed;
    if (camera) {
      for (const objective of replay.objectives) {
        const { target } = objective;
        if (!target || WITHOUT_PLATE.has(target.kind) || !isStanding(objective, tick)) continue;
        const state = lastAtOrBefore(target.states, tick);
        if (!state?.health || state.maxHealth <= 1) continue;
        spot.set(state.x, state.y, state.z);
        show(target, tick, state.health, state.maxHealth, camera, frustum, pixels, walls, lastAtOrBefore(objective.invulnerable ?? [], tick)?.on);
      }
      for (const target of replay.neutrals ?? []) {
        const state = unitAt(replay, target, tick, spot);
        if (state) show(target, tick, state.health, state.maxHealth, camera, frustum, pixels, walls);
      }
    }
    for (const [target, plate] of shown) {
      if (plate.label.visible) continue;
      shown.delete(target);
      spare.push(plate);
    }
  };
}
