import type { MovementSound } from './types.ts';

export function movementSound(tick: number, hero: number, hash: number): MovementSound | undefined {
  if (hero < 0) return;
  // Pawn sound hashes matched to action timestamps in two replays.
  switch (hash) {
    case 2755294615: return { tick, hero, kind: 'roll' };
    case 2825882521: return { tick, hero, kind: 'airDash' };
    case 3470516830: return { tick, hero, kind: 'parry' };
  }
}
