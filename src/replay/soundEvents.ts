import type { Entity } from '@deademx/deadlock';
import type { Absorption, MovementSound, ShieldContact, TrooperMeleeSound } from './types.ts';

export const SHIELD_CONTACT = 2653697070;

export function recordShieldContact(tick: number, victim: number, hero: number,
  absorptions: Absorption[], sounds: ShieldContact[]) {
  if (victim < 0 || hero < 0) return;
  // Recipient lists can include spectators. The matching damage packet precedes this sound by one tick.
  let eligible = false;
  let sourceYaw: number | undefined;
  for (let i = absorptions.length - 1; i >= 0 && absorptions[i].tick >= tick - 1; i--) {
    const hit = absorptions[i];
    if (hit.tick !== tick - 1 || hit.victim !== victim || !hit.shieldMax) continue;
    if (hit.damage > 0) return;
    if (hero === victim) {
      if (!eligible) sourceYaw = hit.sourceYaw;
      else if (sourceYaw !== hit.sourceYaw) sourceYaw = undefined;
    }
    if (hero === victim || hero === hit.attacker) eligible = true;
  }
  if (!eligible) return;
  for (let i = sounds.length - 1; i >= 0 && sounds[i].tick === tick; i--) {
    if (sounds[i].hero === hero && sounds[i].victim === victim) return;
  }
  sounds.push({ tick, hero, victim, sourceYaw });
}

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
