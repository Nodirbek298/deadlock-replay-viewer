import * as THREE from 'three';

import { placeFigure, sampleUnit } from '../replay/sample.ts';
import type { UnitState } from '../replay/sample.ts';
import { firstAtOrAfter, lastAtOrBefore } from '../replay/timeline.ts';
import type { Figure, Look, Replay, Team, UnitTarget } from '../replay/types.ts';
import { createFigureModel, figureUrl, loadFigure, loadSkins, sizeOf, updateFigureClock } from './figureModel.ts';
import type { Burst, FigureKit, FigureModel } from './figureModel.ts';
import { load, toSource } from './heroModel.ts';
import type { Glimpse } from './mapCells.ts';
import type { Stage } from './stage.ts';
import { createTrooperBars } from './trooperBars.ts';
import type { createWalls } from './walls.ts';

type Rehearse = Stage['rehearse'];

/** Draws one unseen, so that the first to be seen does not stop playback. */
async function rehearsed(kit: FigureKit, rehearse: Rehearse) {
  const model = createFigureModel(kit);
  model.castShadow = true;
  await rehearse(new THREE.Group().add(model.object));
  return model;
}

/** Fetches the models that every match shows from its first minutes on, and readies the stage to draw them. */
export async function preloadFigures({ rehearse }: Stage) {
  const names = ['guardian', 'walker', ...['trooper', 'medic', 'melee', 'container', 'base_guardian', 'shrine', 'patron']
    .flatMap((kind) => ['amber', 'sapphire'].map((team) => `${kind}_${team}`))];
  for (const name of names) load(figureUrl(name));
  for (const name of names) for (const kit of await loadSkins(name)) if (kit) await rehearsed(kit, rehearse);
}

interface Actor {
  figure: Figure;
  handle?: number;
  /** The side of a lane trooper, which has a health bar. */
  side?: Team;
  from: number;
  until: number;
  /** Lane troopers come by the dozen, with shadows too small to matter. */
  shadow: boolean;
  place(tick: number): void;
  health(tick: number): number;
  /** Whether it goes to pieces at `until`, as whatever dies without a clip for it does. */
  breaks: boolean;
  burst?: Burst;
  glimpse?: Glimpse;
}

type Trace = ReturnType<typeof createWalls> | null;

/** How far above its feet the search for the floor under a unit starts, and how far down it goes. */
const STEP = 32, DROP = 2000;
/** Models that load side by side. Each spends most of its time waiting for the graphics card. */
const LOADED_AT_ONCE = 3;
/** Milliseconds between two of them while the match plays, which loading slows down, unless they are missed in the view. */
const REST = 3000;
/** How far from where it stands a unit is looked for as long as its model, which tells its size, is not there. */
const REACH = 500;
/** Seconds the longest pieces of any model lie around. */
const REMAINS = 20;
/** The game's attachment point for effects over the head of each kind of trooper, in the space of its head bone. */
const HEAD_FX: Record<string, THREE.Vector3> = {
  trooper: new THREE.Vector3(10.4063, -0.5056, 0.1439), medic: new THREE.Vector3(10.9656, -1.1381, -0.1142), melee: new THREE.Vector3(12.1407, -0.5898, 0.1679),
};
const FAR: [distance: number, ticks: number][] = [[6000, 3.5], [2500, 1.9]];
/** Whether one that last moved some ticks ago can wait: far off, 20 to 35 times a second are enough. */
export const canWait = (distance: number, passed: number) => passed >= 0 && passed < (FAR.find(([least]) => distance > least)?.[1] ?? 0);
/** Ticks for which the units there are at any time in them are listed together. */
const SPAN = 1024;
const UP = new THREE.Vector3(0, 0, 1);
const UPRIGHT = toSource(new THREE.Object3D(), 1).quaternion;

/** A model in one of its skins, and the copies of it that are not in view. */
interface Kind { name: string; skin: number; from: number; missed?: boolean; kit?: FigureKit; spare: FigureModel[] }

/** Draws every unit but the heroes, in the models, clips and sizes the replay records for them. */
export function createFigures(replay: Replay, parent: THREE.Object3D, rehearse: Rehearse, requestDraw: () => void) {
  const { tickRate } = replay;
  const step = replay.unitStride * replay.ticksPerSample;
  const at = {} as UnitState;
  // The dead keep the look of their last moment: the glow of some goes up without end as health goes to nothing.
  const healthOf = (target?: UnitTarget) => {
    const living = target?.states.filter(({ health }) => health > 0) ?? [];
    return (tick: number) => {
      const state = lastAtOrBefore(living, tick);
      return state ? state.health / state.maxHealth : 1;
    };
  };
  const standing = (figure: Figure, until = figure.until, target?: UnitTarget): Actor => ({
    figure, from: figure.looks[0].tick, until, shadow: true, handle: target?.handle,
    place: (tick) => placeFigure(figure, tick, at), health: healthOf(target), breaks: target ? target.states.at(-1)?.health === 0 : !!figure.breaks,
  });
  const actors: Actor[] = [];
  for (const unit of replay.units) {
    if (!unit.figure) continue;
    const from = unit.start * step;
    actors.push({
      figure: unit.figure, handle: unit.handle, from, shadow: false, side: unit.maxHealth ? unit.team : undefined,
      until: unit.deathTick ?? unit.dormantTick ?? from + (unit.pos.length / 4 - 1) * step,
      place: (tick) => sampleUnit(replay, unit, tick, at),
      breaks: (unit.deathTick ?? unit.dormantTick) !== undefined,
      health: (tick) => (unit.health?.[Math.floor(tick / step) - unit.start] ?? 1) / (unit.maxHealth ?? 1),
    });
  }
  for (const target of replay.neutrals ?? []) if (target.figure) actors.push(standing(target.figure, target.until, target));
  for (const { figure, core, target } of replay.objectives) {
    // The Patron shrinks away into its core. The demo keeps it on, at full size again a while later.
    if (figure) actors.push(standing(figure, core?.tick, target));
    if (core?.figure) actors.push(standing(core.figure, undefined, target));
  }
  for (const figure of replay.figures ?? []) actors.push(standing(figure));
  // Until then they are drawn with the others of their kind.
  for (const prop of replay.props ?? []) {
    const { until, x, y, z, angles: [, yaw] } = prop;
    if (until === undefined) continue;
    actors.push({
      figure: { looks: [{ ...prop, tick: until - 1 }], until, poses: new Uint32Array(), width: 1 },
      from: until, until, shadow: true, breaks: true, health: () => 1, place: () => Object.assign(at, { x, y, z, yaw }),
    });
  }

  const isThere = ({ from, until, breaks }: Actor, tick: number) => tick >= from && tick < until + (breaks ? REMAINS * tickRate : 0);
  // A match has thousands of units, but only so many at a time.
  const spans: Actor[][] = Array.from({ length: Math.ceil((replay.sampleCount * replay.ticksPerSample + 1) / SPAN) }, () => []);
  for (const actor of actors) {
    for (let i = Math.max(0, Math.floor(actor.from / SPAN)); i < spans.length && actor.until + REMAINS * tickRate >= i * SPAN; i++) spans[i].push(actor);
  }

  const kinds = new Map<string, Kind>();
  const kindOf = new Map<Look, Kind>();
  for (const { figure: { looks } } of actors) {
    for (const look of looks) {
      if (!look.model || !look.mask) continue;
      const { model: name, skin, tick } = look, key = `${name} ${skin}`;
      if (!kinds.has(key)) kinds.set(key, { name, skin, from: tick, spare: [] });
      const kind = kinds.get(key)!;
      kind.from = Math.min(kind.from, tick);
      kindOf.set(look, kind);
    }
  }
  /** By their first appearance, except that those missed in the view come first. */
  const waiting = [...kinds.values()].sort((a, b) => a.from - b.from);
  const hurry = (kind: Kind) => {
    kind.missed = true;
    const i = waiting.indexOf(kind);
    if (i > 0) waiting.unshift(...waiting.splice(i, 1));
  };
  let settle = () => {};
  /** Once all that is there from the start can be drawn. */
  const ready = new Promise<void>((resolve) => { settle = resolve; });
  const opening = waiting[0]?.from;
  let missing = waiting.filter(({ from }) => from === opening).length;
  let drawnTick = NaN, moved = -Infinity;
  const mayRest = () => !missing && waiting.length > 0 && !waiting[0].missed && performance.now() - moved < 250;
  const fetchKinds = async () => {
    for (let kind = waiting.shift(); kind; kind = waiting.shift()) {
      const kit = await loadFigure(kind.name, kind.skin);
      if (waiting.length) load(figureUrl(waiting[0].name));
      if (kit) {
        kind.spare.push(await rehearsed(kit, rehearse));
        kind.kit = kit;
        requestDraw();
      }
      if (kind.from === opening && !--missing) settle();
      for (const since = performance.now(); mayRest() && performance.now() - since < REST;) await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  Promise.all(Array.from({ length: LOADED_AT_ONCE }, fetchKinds)).then(settle);

  const shown = new Map<Actor, { kind: Kind; model: FigureModel; held: { group: THREE.Object3D; model: FigureModel }; moved: number }>();
  const release = (actor: Actor) => {
    const { kind, model } = shown.get(actor)!;
    // Out of the scene, which would still walk the bones of a hidden object.
    model.object.removeFromParent();
    kind.spare.push(model);
    shown.delete(actor);
  };
  const inView = new Map<number, Actor>();
  const bars = createTrooperBars();
  parent.add(bars.mesh);
  const seen = new THREE.Sphere();
  const position = new THREE.Vector3(), turn = new THREE.Quaternion(), scale = new THREE.Vector3();
  const placed = new THREE.Matrix4();
  const point = new THREE.Vector3();
  const down = new THREE.Vector3(0, -1, 0);

  /** How the unit goes to pieces where `placed` has it. */
  const burstOf = ({ handle, from, until }: Actor, { burst }: FigureKit, trace: Trace): Burst => {
    const toModel = placed.clone().invert();
    const hits = replay.unitHits ?? [];
    let i = firstAtOrAfter(hits, until, false) - 1;
    while (hits[i]?.tick >= until - 1 && hits[i].handle !== handle) i--;
    const blow = hits[i]?.tick >= until - 1 && burst[2] ? hits[i] : undefined;
    const center = new THREE.Vector3();
    if (blow) parent.localToWorld(center.copy(blow)).applyMatrix4(toModel);
    point.setFromMatrixPosition(placed).y += STEP;
    const floor = point.addScaledVector(down, trace?.(point, down, DROP) ?? STEP).applyMatrix4(toModel).y;
    return { center, floor, seed: from + (handle ?? 0) };
  };

  return {
    ready,

    /** What effects of this unit hang from while it is drawn. */
    find(handle: number) {
      const actor = inView.get(handle);
      return actor && shown.get(actor)!.held;
    },

    dispose() {
      waiting.length = 0;
    },

    update(tick: number, frustum: THREE.Frustum, eye: THREE.Vector3, trace: Trace, sees: Stage['sees'], withBars = false) {
      updateFigureClock(tick / tickRate);
      if (tick !== drawnTick) moved = performance.now();
      drawnTick = tick;
      const mark = ({ side, health }: Actor, { kind, model: { head } }: { kind: Kind; model: FigureModel }) => {
        const over = withBars && side !== undefined && head && HEAD_FX[kind.name.split('_', 1)[0]], left = over ? health(tick) : 0;
        if (over && left > 0) bars.add(parent.worldToLocal(head.localToWorld(point.copy(over).multiplyScalar(0.0254))), Math.min(1, left), side);
      };
      inView.clear();
      bars.clear();
      for (const actor of shown.keys()) if (!isThere(actor, tick)) release(actor);
      for (const actor of spans[Math.floor(tick / SPAN)] ?? []) {
        if (!isThere(actor, tick)) continue;
        const { figure, handle } = actor;
        const since = (tick - actor.until) / tickRate, broken = since >= 0;
        const last = Math.min(tick, actor.until - 1);
        const number = Math.max(0, firstAtOrAfter(figure.looks, last, false) - 1);
        const look = figure.looks[number], kind = kindOf.get(look), kit = kind?.kit;
        let visible = !!kit && !(broken && since >= kit.remains);
        if (visible) {
          actor.place(last);
          scale.setScalar(sizeOf(figure, number, last) / 0.0254);
          if (figure.tumbles) turn.fromArray(at.turn!).normalize();
          else turn.setFromAxisAngle(UP, THREE.MathUtils.degToRad(at.yaw));
          turn.multiply(UPRIGHT);
          placed.compose(position.set(at.x, at.y, at.z), turn, scale).premultiply(parent.matrixWorld);
          seen.copy(kit!.bounds).applyMatrix4(placed);
          if (broken) {
            const { burst: [speed, randomize] } = kit!, { floor } = actor.burst ??= burstOf(actor, kit!, trace);
            seen.radius += (speed + randomize) * since + Math.max(0, -floor * scale.y);
          }
          visible = frustum.intersectsSphere(seen) && sees(seen, actor.glimpse ??= { look: -1, at: new THREE.Sphere(), seen: true });
        } else if (kind && !kit && !kind.missed) {
          actor.place(last);
          seen.set(position.set(at.x, at.y, at.z), REACH).applyMatrix4(parent.matrixWorld);
          if (frustum.intersectsSphere(seen) && sees(seen)) hurry(kind);
        }
        let copy = shown.get(actor);
        if (copy && (!visible || copy.kind !== kind)) {
          release(actor);
          copy = undefined;
        }
        if (!visible) continue;
        if (!copy) {
          const model = kind!.spare.pop() ?? createFigureModel(kit!);
          shown.set(actor, copy = { kind: kind!, model, held: { group: new THREE.Object3D(), model }, moved: NaN });
          copy.model.castShadow = actor.shadow;
          parent.add(copy.model.object);
        }
        const { model } = copy;
        const still = !broken && canWait(seen.center.distanceTo(eye), tick - copy.moved);
        model.object.matrixWorldAutoUpdate = !still;
        if (still) {
          if (handle !== undefined) inView.set(handle, actor);
          mark(actor, copy);
          continue;
        }
        copy.moved = tick;
        model.object.position.copy(position);
        copy.held.group.position.copy(position);
        copy.held.group.rotation.z = THREE.MathUtils.degToRad(at.yaw);
        model.object.quaternion.copy(turn);
        model.object.scale.copy(scale);
        model.wear(look, broken);
        if (broken) {
          model.shatter(actor.burst!, since);
          continue;
        }
        const health = actor.health(tick);
        model.pose(figure, tick, tickRate, health);
        if (handle !== undefined) inView.set(handle, actor);
        mark(actor, copy);
      }
      bars.flush();
    },
  };
}
