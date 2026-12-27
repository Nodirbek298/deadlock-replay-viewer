import type { Entity } from '@deademx/deadlock';

import { field, untilUpdate } from './fastFields.ts';
import type { Change, HeroTrack } from './types.ts';

/** Item names are resolved once the string tables are complete. */
export type PlayerState = Required<Pick<HeroTrack,
  'respawns' | 'streaks' | 'rejuvenated' | 'connection' | 'unsecured' | 'district'>> & { quickbuy: Change<number[]>[] };

export const playerState = (): PlayerState => ({
  respawns: [], streaks: [], rejuvenated: [], connection: [], unsecured: [], district: [], quickbuy: [],
});

export function recordChange<T>(list: Change<T>[], tick: number, value: T, before?: T) {
  const last = list.at(-1);
  if ((last ? last.value : before) !== value) list.push({ tick, value });
}

const DATA = 'm_PlayerDataGlobal.';
const connectedOf = field<number>('m_iConnected');
const respawnOf = field<number>(DATA + 'm_flRespawnTime');
const streakOf = field<number>(DATA + 'm_iKillStreak');
const rejuvenatedOf = field(DATA + 'm_bHasRejuvenator');
const unsecuredOf = field<number>('m_nCurrencies.0003');
const districtOf = field<number>('m_nMapDistrictLocation');
const quickbuyOf = field<number[]>('m_vecQuickbuyQueue');
const scoreboard = untilUpdate((controller) => {
  const connected = connectedOf(controller) ?? 0;
  return {
    respawn: respawnOf(controller) ?? 0,
    streak: streakOf(controller) ?? 0,
    rejuvenated: !!rejuvenatedOf(controller),
    connection: connected === 0 || connected === 3 || controller.getField('m_bBotDisconnectTakeover') ? 'connected' as const
      : controller.getField(DATA + 'm_bAbandon') ? 'abandoned' as const : 'lost' as const,
  };
});
const carried = untilUpdate((pawn) => ({
  unsecured: Math.max(0, unsecuredOf(pawn) ?? 0),
  district: districtOf(pawn) ?? 0,
  quickbuy: quickbuyOf(pawn) ?? [],
}));

/** `now` and `interval` are the server time of this tick and the length of one tick, in seconds. */
export function recordPlayer(state: PlayerState, controller: Entity, pawn: Entity | null, tick: number, now: number, interval: number, playing: boolean) {
  const { respawn, streak, rejuvenated, connection } = scoreboard(controller);
  if (respawn > 0 && interval > 0) recordChange(state.respawns, tick, Math.round(tick + (respawn - now) / interval));
  recordChange(state.streaks, tick, streak, 0);
  recordChange(state.rejuvenated, tick, rejuvenated, false);
  // Everyone leaves once the match is over.
  if (playing) recordChange(state.connection, tick, connection, 'connected');
  if (!pawn) return;
  const { unsecured, district, quickbuy } = carried(pawn);
  recordChange(state.unsecured, tick, unsecured, 0);
  recordChange(state.district, tick, district, 0);
  const { value: queue = [] } = state.quickbuy.at(-1) ?? {};
  if (queue.length !== quickbuy.length || queue.some((item, i) => item !== quickbuy[i])) state.quickbuy.push({ tick, value: quickbuy });
}
