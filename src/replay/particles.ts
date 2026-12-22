import { PARTICLE_MESSAGE } from '@deademx/deadlock/proto';
import type { CUserMsg_ParticleManager } from '@deademx/deadlock/proto';

import { abilityId } from './ability.ts';
import type { HeroTrack, ParticleLink } from './types.ts';

interface Effect {
  ability: string;
  heroId: number;
  source: 0 | 1;
  status?: boolean;
}

// Particle resource IDs are 64-bit. The caster can occupy either control point.
const EFFECTS = new Map<bigint, Effect>([
  [6631019247657997089n, { ability: 'ability_artist_tether', heroId: 86, source: 1 }],
  [1968598437525916744n, { ability: 'ability_life_drain', heroId: 4, source: 0 }],
  [16790351623611248268n, { ability: 'citadel_ability_hook', heroId: 15, source: 0 }],
  [12979175335149305040n, { ability: 'citadel_ability_tangotether', heroId: 20, source: 1 }],
  [4223724829637320332n, { ability: 'citadel_ability_bull_heal', heroId: 6, source: 0 }],
  [12893110995108970065n, { ability: 'citadel_ability_tengu_airlift', heroId: 20, source: 1 }],
  [7863580454293817403n, { ability: 'citadel_ability_shiv_dagger', heroId: 19, source: 0, status: true }],
  [8151873523685803669n, { ability: 'synth_affliction', heroId: 50, source: 0, status: true }],
]);
const STATUS_ABILITIES = new Map([...EFFECTS.values()].filter((effect) => effect.status)
  .map(({ ability }) => [abilityId(ability), ability]));

interface Active {
  effect: Effect;
  tick: number;
  owner: number;
  points: { handle: number; hero: number }[];
}

export function particleLinks(heroes: Pick<HeroTrack, 'heroId'>[], heroOfHandle: (handle: number) => number) {
  const active = new Map<number, Active>();
  const links: ParticleLink[] = [];
  const statuses: ParticleLink[] = [];
  const statusHits: Omit<ParticleLink, 'end'>[] = [];

  function damage(tick: number, from: number, to: number, id: number) {
    const ability = STATUS_ABILITIES.get(id);
    if (ability) statusHits.push({ tick, from, to, ability });
  }

  function close(index: number, link: Active, end: number) {
    active.delete(index);
    const { effect, points, tick, owner } = link;
    const from = points[effect.source];
    const to = points[1 - effect.source];
    if (!from || !to || end <= tick || from.hero === to.hero) return;
    if (heroes[from.hero]?.heroId !== effect.heroId || !heroes[to.hero]) return;
    if (effect.status ? owner !== to.handle : owner !== 0xffffff && owner !== from.handle) return;
    const events = effect.status ? statuses : links;
    events.push({ tick, end, from: from.hero, to: to.hero, ability: effect.ability });
  }

  function record(packet: CUserMsg_ParticleManager, tick: number) {
    const { index, createParticle, destroyParticleInvolving } = packet;
    if (createParticle) {
      const effect = EFFECTS.get(createParticle.particleNameIndex);
      if (effect) active.set(index, { effect, tick, owner: createParticle.entityHandle, points: [] });
      else active.delete(index);
      return;
    }
    if (destroyParticleInvolving) {
      const handle = destroyParticleInvolving.entityHandle;
      for (const [id, link] of active) {
        if (link.points.some((point) => point.handle === handle)) close(id, link, tick);
      }
      return;
    }
    const link = active.get(index);
    if (!link) return;
    if (packet.destroyParticle) close(index, link, tick);
    else if (packet.type === PARTICLE_MESSAGE.GAME_PARTICLE_MANAGER_EVENT_RELEASE || packet.updateParticleShouldDraw?.shouldDraw === false) {
      // A released index does not establish how long a one-shot effect remained visible.
      active.delete(index);
    } else if (packet.updateParticleEnt) {
      const { controlPoint, entityHandle } = packet.updateParticleEnt;
      if (controlPoint !== 0 && controlPoint !== 1) return;
      const previous = link.points[controlPoint];
      const hero = heroOfHandle(entityHandle);
      if (hero < 0 || (previous && previous.handle !== entityHandle)) {
        active.delete(index);
        return;
      }
      if (!previous) {
        link.tick = tick;
        link.points[controlPoint] = { handle: entityHandle, hero };
      }
    }
  }

  function finish(end: number) {
    for (const [index, link] of active) close(index, link, end);
    const confirmed = statuses.filter((status) => statusHits.some((hit) =>
      hit.from === status.from && hit.to === status.to && hit.ability === status.ability &&
      hit.tick >= status.tick && hit.tick < status.end));
    const byTick = (a: ParticleLink, b: ParticleLink) => a.tick - b.tick;
    return { links: links.sort(byTick), statuses: confirmed.sort(byTick) };
  }

  return { record, damage, finish };
}
