import * as THREE from 'three';

import { sampleUnit } from '../replay/sample.ts';
import type { UnitState } from '../replay/sample.ts';
import type { Replay } from '../replay/types.ts';
import { trooperFactory } from './heroModel.ts';
import type { TrooperModel } from './heroModel.ts';

// A trooper shot from within this many units of a trooper is taken as its own.
const SHOOTER_RADIUS = 120;
const SHOOT_HOLD_SECONDS = 0.4;

interface Trooper {
  group: THREE.Group;
  model: TrooperModel;
}

/** Lane troopers, each drawn while it lives and reused for later ones once it dies. */
export function createTroopers(replay: Replay, parent: THREE.Object3D) {
  const factories: ((() => TrooperModel) | null)[] = [null, null];
  Promise.all([trooperFactory(0), trooperFactory(1)]).then((loaded) => factories.splice(0, 2, ...loaded));

  const free: Trooper[][] = [[], []];
  const active = new Map<number, Trooper>();
  const shots = replay.shots.filter((shot) => shot.hero < 0);
  const state = {} as UnitState;
  let firstShot = 0;

  const take = (team: number): Trooper | null => {
    const reused = free[team].pop();
    if (reused) return reused;
    const factory = factories[team];
    if (!factory) return null;
    const model = factory();
    const group = new THREE.Group().add(model.object);
    parent.add(group);
    return { group, model };
  };

  return {
    /** Places and animates the troopers alive at `tick`; those `inView` rejects are placed but not animated. */
    update(tick: number, dt: number, inView: (position: THREE.Vector3) => boolean) {
      const hold = SHOOT_HOLD_SECONDS * replay.tickRate;
      while (firstShot > 0 && shots[firstShot - 1].tick >= tick - hold) firstShot--;
      while (firstShot < shots.length && shots[firstShot].tick < tick - hold) firstShot++;

      replay.units.forEach((unit, index) => {
        const team = unit.team === 1 ? 1 : 0;
        let trooper = active.get(index);
        if (!sampleUnit(replay, unit, tick, state)) {
          if (trooper) {
            trooper.group.visible = trooper.group.matrixWorldAutoUpdate = false;
            free[team].push(trooper);
            active.delete(index);
          }
          return;
        }
        if (!trooper) {
          trooper = take(team) ?? undefined;
          if (!trooper) return;
          active.set(index, trooper);
        }
        trooper.group.position.set(state.x, state.y, state.z);
        trooper.group.rotation.z = THREE.MathUtils.degToRad(state.yaw);
        // Off-screen troopers are neither drawn nor posed: walking their bones every frame is most of their cost.
        const seen = inView(trooper.group.position);
        trooper.group.visible = trooper.group.matrixWorldAutoUpdate = seen;
        if (!seen) return;
        let shooting = false;
        for (let s = firstShot; s < shots.length && shots[s].tick <= tick && !shooting; s++) {
          const shot = shots[s];
          shooting = shot.team === unit.team && Math.hypot(shot.x - state.x, shot.y - state.y) < SHOOTER_RADIUS;
        }
        trooper.model.animate(state.speed, shooting, dt);
      });
    },
  };
}
