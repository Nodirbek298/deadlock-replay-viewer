import type { Entity } from '@deademx/deadlock';

const controller = 'CBodyComponent.m_animationController.';
const slots = Array.from({ length: 32 }, (_, i) =>
  `${controller}m_SerializePoseRecipeAG2Slots.${String(i).padStart(4, '0')}.m_topology`);
const VERSION = `${controller}m_nSerializePoseRecipeVersionAG2`;
const ACTIVE_SLOT = `${controller}m_nSerializePoseRecipeAG2ActiveSlot`;
const DYNAMIC = `${controller}m_SerializePoseRecipeAG2Dynamic`;

// Only accept v3 paired clip samples with the same 16-bit phase and a current server tick.
export function recordedStride(pawn: Entity, tick: number | null): number {
  if (tick === null || pawn.getField(VERSION) !== 3) return 0;
  const slot = pawn.getField<number>(ACTIVE_SLOT);
  if (slot === undefined || !slots[slot]) return 0;
  const topology = pawn.getField<Uint8Array>(slots[slot]);
  if (!topology || topology.length < 3) return 0;
  const width = topology[0] & 15;
  const header = topology[0] | (topology[1] << 8) | (topology[2] << 16);
  if (width < 2 || width > 5 || ((header >>> (4 + width)) & 255) !== 0x11) return 0;
  const data = pawn.getField<number[]>(DYNAMIC);
  if (!data || data.length < 10) return 0;
  const stamp = data[0] | (data[1] << 8) | (data[2] << 16) | (data[3] << 24);
  if (stamp !== tick) return 0;

  // In the observed graphs a clip index occupies either 8 or 9 bits, packed low bits first.
  const first = data[5] | (data[6] << 8) | (data[7] << 16);
  const second = data[8] | (data[9] << 8);
  if (data[4] !== data[7] && (first & 65535) === second) return second;
  if (data.length < 11) return 0;
  const phase = (first >>> 1) & 65535;
  const sameClip = (data[4] | ((data[5] & 1) << 8)) === ((data[7] >>> 1) | ((data[8] & 3) << 7));
  return !sameClip && phase === (((second | (data[10] << 16)) >>> 2) & 65535) ? phase : 0;
}
