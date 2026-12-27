import type { Entity } from '@deademx/deadlock';

import { recordedRecipe } from './recipe.ts';

// Only accept v3 paired clip samples with the same 16-bit phase and a current server tick.
export function recordedStride(pawn: Entity, tick: number | null): number {
  const recipe = recordedRecipe(pawn, tick);
  if (!recipe || recipe.topology.length < 3 || recipe.data.length < 10) return 0;
  const { topology, data } = recipe;
  const width = topology[0] & 15;
  const header = topology[0] | (topology[1] << 8) | (topology[2] << 16);
  if (width < 2 || width > 5 || ((header >>> (4 + width)) & 255) !== 0x11) return 0;

  // In the observed graphs a clip index occupies either 8 or 9 bits, packed low bits first.
  const first = data[5] | (data[6] << 8) | (data[7] << 16);
  const second = data[8] | (data[9] << 8);
  if (data[4] !== data[7] && (first & 65535) === second) return second;
  if (data.length < 11) return 0;
  const phase = (first >>> 1) & 65535;
  const sameClip = (data[4] | ((data[5] & 1) << 8)) === ((data[7] >>> 1) | ((data[8] & 3) << 7));
  return !sameClip && phase === (((second | (data[10] << 16)) >>> 2) & 65535) ? phase : 0;
}
