import type { Entity } from '@deademx/deadlock';
import type { MovementSound, TrooperMeleeSound } from './types.ts';

export function movementSound(tick: number, hero: number, hash: number): MovementSound | undefined {
  if (hero < 0) return;
  // Pawn sound hashes matched to action timestamps in two replays.
  switch (hash) {
    case 2755294615: return { tick, hero, kind: 'roll' };
    case 2825882521: return { tick, hero, kind: 'airDash' };
    case 3470516830: return { tick, hero, kind: 'parry' };
  }
}

export function trooperMeleeSound(tick: number, hash: number, source: Entity | null | undefined,
  sounds: TrooperMeleeSound[], coord: (entity: Entity, axis: number) => number) {
  if (hash !== 2559318663 || !source?.active || source.class.name !== 'CNPC_Trooper') return;
  // A single swing can emit a packet for each target.
  const handle = source.handle;
  for (let i = sounds.length - 1; i >= 0 && sounds[i].tick === tick; i--) {
    if (sounds[i].handle === handle) return;
  }
  const x = coord(source, 0), y = coord(source, 1), z = coord(source, 2);
  if ([x, y, z].every(Number.isFinite)) sounds.push({ tick, handle, x, y, z });
}
