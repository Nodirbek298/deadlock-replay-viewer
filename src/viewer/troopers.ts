import * as THREE from 'three';

import { sampleUnit } from '../replay/sample.ts';
import type { UnitState } from '../replay/sample.ts';
import { trooperFire } from '../replay/timeline.ts';
import type { Replay } from '../replay/types.ts';
import { trooperFactory } from './heroModel.ts';
import type { TrooperModel } from './heroModel.ts';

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
  const sinceShot = trooperFire(replay);
  const step = replay.ticksPerSample * replay.unitStride;
  const strides = replay.units.map(({ pos }) => {
    const times = new Float32Array(pos.length / 4);
    for (let i = 1; i < times.length; i++) {
      const k = i * 4;
      const distance = Math.hypot(pos[k] - pos[k - 4], pos[k + 1] - pos[k - 3]);
      times[i] = times[i - 1] + distance / 400;
    }
    return times;
  });
  const state = {} as UnitState;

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
    update(tick: number, inView: (position: THREE.Vector3) => boolean) {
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
        const at = Math.min(tick, unit.deathTick ?? tick);
        const sample = Math.min(at / step - unit.start, unit.pos.length / 4 - 1);
        const i = Math.floor(sample);
        const times = strides[index];
        const stride = THREE.MathUtils.lerp(times[i], times[i + 1] ?? times[i], sample - i);
        trooper.model.animate(state.speed, sinceShot(unit, at), at / replay.tickRate + index % 7 / 7, stride, state.death);
      });
    },
  };
}
