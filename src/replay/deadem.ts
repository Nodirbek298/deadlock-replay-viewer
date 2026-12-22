import { InterceptorStage, Logger, MessagePacketType, Parser, ParserConfiguration } from '@deademx/deadlock';
import type { Entity } from '@deademx/deadlock';

import { abilityId, abilityIndex } from './ability.ts';
import { HERO_NAMES } from './heroNames.ts';
import { heroStats } from './heroStats.ts';
import { particleLinks } from './particles.ts';
import unitIcons from './unitIcons.json' with { type: 'json' };
import { clearCamera, recordCamera } from './zoom.ts';
import { movementSound, trooperMeleeSound } from './soundEvents.ts';
import { recordedStride } from './stride.ts';
import { CHANNEL, DASH, DUCKED, LIGHT_MELEE, MANTLE, MELEE, MELEE_LUNGE, MELEE_WINDUP, ON_GROUND, PARRY, RELOAD, RELOAD_STEP, SLIDE, SPRINT, WINDUP, ZIPLINE } from './types.ts';
import type { CameraTrack, Cast, ChargeState, Cooldown, Hit, IncomingDamage, Kill, MovementSound, Objective, ObjectiveKind, OrbHit, Projectile, Replay, ReplayParser, Shot, Signature, SoulAward, SoulOrb, Team, TrooperMeleeSound, UltimateState, Unit, UnitHit, UnitTarget, Zipline } from './types.ts';

// 32 samples per second at the 64-tick server rate; the viewer interpolates between them.
const TICKS_PER_SAMPLE = 2;
// Troopers are sampled at 16 per second, which keeps a match's waves to a few megabytes.
const UNIT_STRIDE = 2;
// A trooper moving further than this between its samples was reused for a new trooper.
const UNIT_JUMP = 1500;

const GAME_STATE_IN_PROGRESS = 7;

// Parser-only phase, discarded when movement flags are packed into 16 bits.
const ZIPLINE_APPROACH = 1 << 16;

const MOVEMENT: Record<string, (entity: Entity, now: number) => number> = {
  CCitadel_Ability_ZipLine: (a) => {
    // The start timestamp also covers the approach and latch before the rider reaches the cable.
    const state = a.getField<number>('m_eAttachState');
    if (state === 1 || state === 2) return ZIPLINE_APPROACH;
    if (state !== undefined) return state === 3 ? ZIPLINE : 0;
    return a.getField<number>('m_flTimeStartZipping')! > a.getField<number>('m_flTimeStopZipping')! ? ZIPLINE : 0;
  },
  CCitadel_Ability_Tengu_AirLift: (a) => a.getField('m_eFlightState') ? CHANNEL : 0,
  CCitadel_Ability_Mirage_Teleport: (a, now) => (a.getField<number>('m_tTeleportCompletedTime') ?? 0) > now ? CHANNEL : 0,
  CCitadel_Ability_Sprint: (a) => a.getField('m_bSprinting') ? SPRINT : 0,
  CCitadel_Ability_Slide: (a) => a.getField('m_bIsSliding') ? SLIDE : 0,
  CCitadel_Ability_HoldMelee: (a) => {
    const state = a.getField<number>('m_eCurrentAttackState');
    if (state === 1) return MELEE_WINDUP;
    if (state === 2 || state === 3) return MELEE_LUNGE;
    if (state === 4 || a.getField('m_bUsingThisMelee')) return a.getField('m_eCurrentAttackType') === 1 ? MELEE | LIGHT_MELEE : MELEE;
    return 0;
  },
  CCitadel_Ability_MeleeParry: (a, now) => recent(a, 'm_flParryStartTime', now, 0.4) ? PARRY : 0,
  CCitadel_Ability_Mantle: (a, now) => recent(a, 'm_flStartTime', now, 0.45) ? MANTLE : 0,
  CCitadel_Ability_Dash: dashMovement,
};

export function dashMovement(a: Entity, now: number) {
  const ground = a.getField<number>('m_GroundDashExecuteTime') ?? 0;
  const cancel = a.getField<number>('m_GroundDashCancelExecuteTime') ?? 0;
  const last = a.getField<number>('m_nLastGroundDashTick');
  // The tick is negative while rolling. Bound stale state and keep the fallback for missing ticks.
  const rolling = last === undefined ? now - ground < 0.5 : last < 0 && now - ground < 0.85;
  if (ground > cancel && now >= ground && rolling) return DASH;
  const air = a.getField<number>('m_flAirDashCastTime') ?? 0;
  const drag = a.getField<number>('m_flAirDashDragStartTime') ?? 0;
  // Drag belongs to the preceding dash until the current burst ends.
  return air > 0 && air > drag && now >= air && now - air < 0.6 ? DASH : 0;
}

export function airJumpDetector() {
  let last = -2;
  let handle: number;
  let executed: number | undefined;
  let air: number | undefined;
  let walls: number | undefined;
  return (ability: Entity, sample: number) => {
    const count = ability.getField<number>('m_nExecutedAirJumpCount');
    const jumps = ability.getField<number>('m_nConsecutiveAirJumps');
    const wallJumps = ability.getField<number>('m_nConsecutiveWallJumps');
    // Executed jumps include wall kicks. Only consecutive airborne samples establish a launch.
    const launched = sample === last + 1 && ability.handle === handle &&
      count !== undefined && executed !== undefined && count > executed &&
      jumps !== undefined && air !== undefined && jumps > air &&
      wallJumps !== undefined && wallJumps === walls;
    last = sample;
    handle = ability.handle;
    executed = count;
    air = jumps;
    walls = wallJumps;
    return launched;
  };
}

// These actions record a server start time without a reliable end marker.
function recent(entity: Entity, field: string, now: number, duration: number) {
  const start = entity.getField<number>(field) ?? 0;
  return start > 0 && now >= start && now - start < duration;
}

const BEAMS = new Map<number, Hit['beam']>([
  [abilityId('ability_artist_tether'), 'tether'],
  [abilityId('ability_punkgoat_tether'), 'tether'],
  [abilityId('ability_life_drain'), 'drain'],
  [abilityId('citadel_ability_storm_cloud'), 'lightning'],
  [abilityId('citadel_ability_bebop_laser_beam'), 'laser'],
]);

const OBJECTIVE_KINDS: Record<string, ObjectiveKind> = {
  CNPC_TrooperBoss: 'Guardian',
  CNPC_Boss_Tier2: 'Walker',
  CNPC_BarrackBoss: 'Base Guardian',
  CCitadel_Destroyable_Building: 'Shrine',
  CNPC_Boss_Tier3: 'Patron',
  CNPC_MidBoss: 'Mid Boss',
};

const NEUTRAL_KINDS: Record<string, UnitTarget['kind']> = {
  CNPC_TrooperNeutral: 'Neutral',
  CNPC_Neutral_SinnersSacrifice: 'Sinner’s Sacrifice',
  CNPC_ShieldedSentry: 'Sentry',
};
const NEUTRAL_CLASSES = Object.keys(NEUTRAL_KINDS);

const UNIT_KINDS: Record<string, UnitTarget['kind']> = {
  ...OBJECTIVE_KINDS,
  ...NEUTRAL_KINDS,
  CNPC_Trooper: 'Trooper',
  CNPC_ChessPiece: 'Chess Piece',
  CCitadel_Priest_SlideTrap: 'Slide Trap',
};

const ORIGIN = 'CBodyComponent.m_skeletonInstance.m_vecOrigin';
const AXES = ['X', 'Y', 'Z'].map((axis) => [`${ORIGIN}.m_cell${axis}`, `${ORIGIN}.m_vec${axis}`]);

// The origin is networked as a 512-unit cell index (64 is world zero) plus an offset.
const coord = (entity: Entity, axis: number) =>
  (entity.getField<number>(AXES[axis][0])! - 64) * 512 + entity.getField<number>(AXES[axis][1])!;

const ROTATION = 'CBodyComponent.m_skeletonInstance.m_angRotation';
// m_vecConnectionDir of a link to the node after this one; 2 links back.
const ZIPLINE_NEXT = 3;

// m_fFlags
const FL_ONGROUND = 1;
const FL_DUCKING = 2;

const NPC_KINDS: Partial<Record<number, IncomingDamage['kind']>> = {
  4: 'Trooper',
  5: 'Guardian',
  6: 'Neutral',
  8: 'Mid Boss',
  22: 'Base Defense',
  29: 'Walker',
  30: 'Base Guardian',
  31: 'Patron',
};
const NPC_ICONS = abilityIndex(Object.keys(unitIcons));
const npcIcon = (unit: Entity) => NPC_ICONS.get(unit.getField<number>('m_nSubclassID') ?? 0);
const MEDIC_SUBCLASS = abilityId('trooper_medic');
const SINNERS_SUBCLASS = abilityId('neutral_sinners_sacrifice');
const SOUL_CLASSES = ['CItemXP', 'CCitadel_Pickup_AssignedCurrencies', 'CCitadel_Pickup_Gold', 'CCitadel_Pickup_SoulBag'];
const NEUTRAL_ORB_SUBCLASS = 7345281;
const SOUL_DENY_SOURCE = 23;
const EF_NODRAW = 32;

const toTeam = (teamNum: number | undefined): Team => (teamNum === 2 ? 0 : teamNum === 3 ? 1 : -1);

function activeItemSlot(slot: number | undefined) {
  return slot === 8 || slot === 10 || slot === 12 || slot === 14;
}

function abilityCooldown(ability: Entity) {
  let end = ability.getField<number>('m_flCooldownEnd');
  let start = ability.getField<number>('m_flCooldownStart');
  if (end === undefined || start === undefined) return;
  const recharge = ability.getField<number>('m_flChargeRechargeEnd') ?? 0;
  if (recharge > end && ability.getField('m_iRemainingCharges') === 0) {
    start = ability.getField<number>('m_flChargeRechargeStart') ?? start;
    end = recharge;
  }
  if (!Number.isFinite(end) || !Number.isFinite(start)) return;
  return { start, end };
}

export function recordCooldown(timers: Record<number, Cooldown[]>, ability: Entity, tick: number, now: number, interval: number) {
  const id = ability.getField<number>('m_nSubclassID');
  if (!id || !(interval > 0)) return;
  const window = abilityCooldown(ability);
  if (!window) return;
  const { start, end } = window;
  const previous = timers[id]?.at(-1);
  if (end <= now || end <= start) {
    if (previous && previous.ready > tick) timers[id].push({ tick, ready: tick, duration: 0 });
    return;
  }
  const ready = tick + (end - now) / interval;
  const duration = (end - start) / interval;
  if (previous?.ready === ready && previous.duration === duration) return;
  (timers[id] ??= []).push({ tick, ready, duration });
}

export function recordUltimate(history: UltimateState[], controller: Entity, ability: Entity | undefined,
  tick: number, now: number, interval: number) {
  if (!(interval > 0) || !Number.isFinite(now)) return;
  // Controller updates lag the live slot by several ticks, but survive a missing pawn.
  const rank = ability?.getField<number>('m_nUpgradeInfo');
  const trained = rank === undefined ? controller.getField<boolean>('m_PlayerDataGlobal.m_bUltimateTrained') : !!(rank & 0x10000);
  if (trained === undefined) return;
  const previous = history.at(-1);
  if (!trained) {
    if (!previous || previous.trained) history.push({ tick, trained, ready: tick, duration: 0 });
    return;
  }
  const window = ability && abilityCooldown(ability);
  const start = window?.start ?? controller.getField<number>('m_PlayerDataGlobal.m_flUltimateCooldownStart');
  const end = window?.end ?? controller.getField<number>('m_PlayerDataGlobal.m_flUltimateCooldownEnd');
  if (start === undefined || end === undefined || !Number.isFinite(start) || !Number.isFinite(end)) return;
  const pause = ability?.getField<number>('m_flStoppedCooldownRemaining')
    ?? controller.getField<number>('m_PlayerDataGlobal.m_flUltimateStoppedCooldownRemaining') ?? 0;
  const stopped = pause > 0 && Number.isFinite(pause) ? pause / interval : undefined;
  const trigger = ability?.class.name === 'CCitadelBaseTriggerAbility';
  const active = end > now && end > start;
  const ready = active ? tick + (end - now) / interval : tick;
  const duration = active || stopped ? Math.max(stopped ?? 0, (end - start) / interval) : 0;
  if (previous?.trained && !!previous.trigger === trigger && previous.stopped === stopped) {
    if (!active && !stopped && previous.ready <= tick) return;
    if (previous.duration === duration && (stopped || previous.ready === ready)) return;
  }
  history.push({ tick, trained, ready, duration, stopped, trigger });
}

interface TrackBuilder {
  player: string;
  heroId: number;
  hero: string;
  team: Team;
  lane: number;
  slot?: number;
  pos: number[];
  ang: number[];
  view: number[];
  camera: CameraTrack;
  stats: ReturnType<typeof heroStats>;
  motion: number[];
  stridePhase: number[];
  health: number[];
  maxHealth: number[];
  souls: number[];
  balance?: number[];
  unlocked: number[];
  knownSlots: number;
  signatures: Signature[];
  ammo: number[];
  moves: number[];
  airJump: ReturnType<typeof airJumpDetector>;
  airJumps: number[];
  ziplineOffset?: [number, number, number];
  ziplineApproaches?: { start: number; end: number }[];
  meshGroups: { tick: number; mask: bigint }[];
  alternateForm: { tick: number; active: boolean }[];
  cooldowns: Record<number, Cooldown[]>;
  charges: Record<number, ChargeState[]>;
  ultimate: UltimateState[];
}

function recordSignature(track: TrackBuilder, index: number, ability: Entity, tick: number, now: number, interval: number) {
  const id = ability.getField<number>('m_nSubclassID');
  if (!id) return;
  const primary = track.signatures[index];
  if (!primary) track.signatures[index] = { id };
  else if ((primary.changes?.at(-1)?.id ?? primary.id) !== id) {
    (primary.changes ??= []).push({ tick, id });
  }

  const count = ability.getField<number>('m_iRemainingCharges');
  if (count === undefined || !Number.isInteger(count) || count < 0 || !(interval > 0)) return;
  const end = ability.getField<number>('m_flChargeRechargeEnd') ?? 0;
  const previous = track.charges[id]?.at(-1);
  if (!previous && !count && end <= now) return;
  const start = ability.getField<number>('m_flChargeRechargeStart') ?? NaN;
  const active = end > now && end > start && Number.isFinite(end - start);
  const ready = active ? tick + (end - now) / interval : tick;
  const duration = active ? (end - start) / interval : 0;
  if (previous?.count === count && previous.duration === duration && (!active || previous.ready === ready)) return;
  if (previous?.tick === tick) track.charges[id].pop();
  (track.charges[id] ??= []).push({ tick, count, ready, duration });
}

interface UnitBuilder {
  unit: Unit;
  health: number[];
  pos: number[];
}

interface ProjectileBuilder {
  projectile: Projectile;
  pos: number[];
}

export const deademParser: ReplayParser = {
  async parse(file, onProgress) {
    const configuration = new ParserConfiguration({
      messagePacketTypes: [
        MessagePacketType.SVC_PACKET_ENTITIES,
        MessagePacketType.CITADEL_USER_MESSAGE_HERO_KILLED,
        MessagePacketType.CITADEL_USER_MESSAGE_BOSS_KILLED,
        MessagePacketType.CITADEL_USER_MESSAGE_DAMAGE,
        MessagePacketType.CITADEL_USER_MESSAGE_CURRENCY_CHANGED,
        MessagePacketType.CITADEL_USER_MESSAGE_IMPORTANT_ABILITY_USED,
        MessagePacketType.CITADEL_USER_MESSAGE_CAMERA_CONTROLLER,
        MessagePacketType.USER_MESSAGE_PARTICLE_MANAGER,
        MessagePacketType.GE_FIRE_BULLETS,
        MessagePacketType.GE_SOS_START_SOUND_EVENT,
      ],
      entityClasses: [
        'CCitadelGameRulesProxy',
        'CCitadelPlayerController',
        'CCitadelPlayerPawn',
        'CCitadelZipLineNode',
        'CCitadelBaseTriggerAbility',
        ...Object.keys(MOVEMENT),
        ...SOUL_CLASSES,
        ...Object.keys(UNIT_KINDS),
      ],
    });
    // Each hero has different weapon, ability and projectile classes.
    const filter = configuration as unknown as { _entityClassFilter: (name: string) => boolean };
    const listed = filter._entityClassFilter;
    filter._entityClassFilter = (name) => listed(name) || name.includes('Projectile') ||
      name.startsWith('CCitadel_Ability_') || name.startsWith('CAbility_') || name.startsWith('CCitadel_Werewolf_') ||
      name.startsWith('CItem') || /^CCitadel_(?:Item|\w+Upgrade)_/.test(name);
    const parser = new Parser(configuration, Logger.CONSOLE_WARN);
    const demo = parser.getDemo();

    const tracks: TrackBuilder[] = [];
    const trackByController = new Map<number, TrackBuilder>();
    const liveObjectives = new Map<number, Objective>();
    const clock: number[] = [];
    const kills: Kill[] = [];
    const hits: Hit[] = [];
    const incoming: IncomingDamage[] = [];
    const incomingIds: number[] = [];
    const unitHits: UnitHit[] = [];
    const neutrals: UnitTarget[] = [];
    const liveTargets = new Map<number, { target: UnitTarget; lastHit: number }>();
    const orbHits: OrbHit[] = [];
    const soulAwards: SoulAward[] = [];
    const soulOrbs: SoulOrb[] = [];
    const liveOrbs = new Map<number, { orb: SoulOrb; launch?: number; pos: number[] }>();
    const meleeDamage = new Map<Hit | UnitHit, number>();
    const lastHit = new Map<string, Hit | UnitHit>();
    const casts: Cast[] = [];
    const objectives: Objective[] = [];
    const ziplines: Zipline[] = [];
    const shots: Shot[] = [];
    const movementSounds: MovementSound[] = [];
    const trooperMeleeSounds: TrooperMeleeSound[] = [];
    const units: Unit[] = [];
    const liveUnits = new Map<number, UnitBuilder>();
    const projectiles: Projectile[] = [];
    const projectileIds = new Map<Projectile, number>();
    const liveProjectiles = new Map<string, ProjectileBuilder>();
    let tick = 0;

    let projectileClasses: string[] = [];
    const position = (entity: Entity) => [coord(entity, 0), coord(entity, 1), coord(entity, 2)];

    const trackTarget = (unit: Entity, bounds = unit.getField<ArrayLike<number>>('m_Collision.m_vecMaxs')) => {
      const existing = liveTargets.get(unit.handle);
      if (existing) return existing;
      const kind = UNIT_KINDS[unit.class.name];
      const team = toTeam(unit.getField('m_iTeamNum'));
      const npc = npcIcon(unit);
      const height = bounds && Number.isFinite(bounds[2]) && bounds[2] > 0 ? bounds[2] : 80;
      const target: UnitTarget = { kind, team, npc, height, states: [] };
      if (Object.hasOwn(NEUTRAL_KINDS, unit.class.name)) target.handle = unit.handle;
      const active = { target, lastHit: -1 };
      liveTargets.set(unit.handle, active);
      return active;
    };

    const sampleUnits = (n: number) => {
      const seen = new Set<number>();
      for (const entity of demo.getEntitiesByClassName('CNPC_Trooper')) {
        const life = entity.getField<number>('m_lifeState');
        const health = entity.getField<number>('m_iHealth');
        let live = liveUnits.get(entity.index);
        if (life === undefined || health === undefined) continue;
        if (!entity.active || life !== 0 || health <= 0) {
          if (live?.unit.handle === entity.handle) {
            const at = n * UNIT_STRIDE * TICKS_PER_SAMPLE;
            if (life !== 0 || health <= 0) live.unit.deathTick = at;
            else live.unit.dormantTick = at;
          }
          continue;
        }
        const [x, y, z] = position(entity);
        if (live && (entity.handle !== live.unit.handle || Math.hypot(x - live.pos.at(-4)!, y - live.pos.at(-3)!) > UNIT_JUMP)) {
          endUnit(entity.index, live);
          live = undefined;
        }
        if (!live) {
          const maxHealth = entity.getField<number>('m_iMaxHealth');
          const team = toTeam(entity.getField('m_iTeamNum'));
          live = { unit: { handle: entity.handle, team, maxHealth, start: n, pos: new Int16Array() }, pos: [], health: [] };
          liveUnits.set(entity.index, live);
          units.push(live.unit);
        }
        live.health.push(health);
        live.pos.push(x, y, z, entity.getField<number[]>(ROTATION)?.[1] ?? 0);
        seen.add(entity.index);
      }
      for (const [index, live] of liveUnits) if (!seen.has(index)) endUnit(index, live);
    };
    const endUnit = (index: number, live: UnitBuilder) => {
      live.unit.health = Uint16Array.from(live.health);
      live.unit.pos = Int16Array.from(live.pos);
      liveUnits.delete(index);
    };

    const sampleProjectiles = (n: number) => {
      const seen = new Set<string>();
      if (!projectileClasses.length) {
        projectileClasses = demo.getClasses().map((c) => c.name).filter((name) => name.includes('Projectile'));
      }
      for (const entity of projectileClasses.flatMap((name) => demo.getEntitiesByClassName(name))) {
        // Some ability and item class names contain "Projectile" but have no flight path.
        const point = position(entity);
        if (!point.every(Number.isFinite)) continue;
        const key = `${entity.handle}:${entity.getField('m_flCreateTime')}`;
        let live = liveProjectiles.get(key);
        if (!live) {
          const team = toTeam(entity.getField('m_iTeamNum'));
          const radius = entity.getField<number>('m_flParticleRadius') ?? 0;
          live = { projectile: { team, radius: Number.isFinite(radius) ? radius : 0, start: n, pos: new Float32Array() }, pos: [] };
          liveProjectiles.set(key, live);
          projectiles.push(live.projectile);
          const id = entity.getField<number>('m_abilityID');
          if (id !== undefined) projectileIds.set(live.projectile, id);
        }
        live.pos.push(...point);
        seen.add(key);
      }
      for (const [key, live] of liveProjectiles) {
        if (seen.has(key)) continue;
        live.projectile.pos = Float32Array.from(live.pos);
        liveProjectiles.delete(key);
      }
    };

    // Ziplines do not move, so the first nodes seen are all of them.
    const readZiplines = () => {
      for (const node of demo.getEntitiesByClassName('CCitadelZipLineNode')) {
        const from = [0, 1, 2].map((axis) => coord(node, axis));
        const out = node.getField<number[]>('m_vTangentOut')!;
        for (let i = 0; ; i++) {
          const slot = String(i).padStart(4, '0');
          const handle = node.getField<number>(`m_vecConnections.${slot}`);
          if (handle === undefined) break;
          if (node.getField<number>(`m_vecConnectionDir.${slot}`) !== ZIPLINE_NEXT) continue;
          const next = demo.getEntityByHandle(handle);
          if (!next) continue;
          const to = [0, 1, 2].map((axis) => coord(next, axis));
          const into = next.getField<number[]>('m_vTangentIn')!;
          ziplines.push({
            team: toTeam(node.getField('m_iTeamNum')),
            curve: [...from, ...from.map((c, k) => c + out[k]), ...to.map((c, k) => c + into[k]), ...to],
          });
        }
      }
    };

    const matchClock = () => {
      const rules = demo.getEntitiesByClassName('CCitadelGameRulesProxy')[0];
      if (!rules || !demo.server || demo.serverTick === null) return 0;
      const atUpdate = rules.getField<number>('m_pGameRules.m_flMatchClockAtLastUpdate') ?? 0;
      const running =
        !rules.getField('m_pGameRules.m_bGamePaused') &&
        rules.getField('m_pGameRules.m_eGameState') === GAME_STATE_IN_PROGRESS;
      if (!running) return atUpdate;
      const updateTick = rules.getField<number>('m_pGameRules.m_nMatchClockUpdateTick') ?? demo.serverTick;
      return atUpdate + (demo.serverTick - updateTick) * demo.server.tickInterval;
    };

    /** Index into tracks of the hero whose pawn has this entity index, or -1 for anything else. */
    const heroOfPawn = (pawnIndex: number | undefined) => {
      const pawn = pawnIndex === undefined ? null : demo.getEntity(pawnIndex);
      if (pawn?.class.name !== 'CCitadelPlayerPawn') return -1;
      // m_hController is cleared while the hero is dead; the owner handle is not.
      const controller = demo.getEntityByHandle(pawn.getField<number>('m_hOwnerEntity')!);
      return controller ? tracks.indexOf(trackByController.get(controller.index)!) : -1;
    };

    const particles = particleLinks(tracks, (handle) => {
      const pawn = demo.getEntityByHandle(handle);
      return pawn?.active ? heroOfPawn(pawn.index) : -1;
    });

    const sampleSoulOrbs = (n: number) => {
      const seen = new Set<number>();
      for (const name of SOUL_CLASSES) {
        const ground = name !== 'CItemXP';
        for (const entity of demo.getEntitiesByClassName(name)) {
          if (!entity.active || entity.getField('m_bActive') === false || ((entity.getField<number>('m_fEffects') ?? 0) & EF_NODRAW)) continue;
          const point = position(entity);
          if (!point.every(Number.isFinite)) continue;
          const handle = entity.handle;
          const launch = entity.getField<number>(ground ? 'm_ubInterpolationFrame' : 'm_nLaunchNum');
          let live = liveOrbs.get(handle);
          if (!live || live.launch !== launch) {
            if (live) live.orb.pos = Float32Array.from(live.pos);
            // Airborne orbs belong to the fallen unit. Ground drops belong to the collecting team.
            let team = toTeam(entity.getField('m_iTeamNum'));
            if (entity.getField('m_nSubclassID') === NEUTRAL_ORB_SUBCLASS) team = -1;
            else if (!ground && team >= 0) team = 1 - team;
            const orb: SoulOrb = { handle, team, ground, start: n, pos: new Float32Array() };
            live = { orb, launch, pos: [] };
            liveOrbs.set(handle, live);
            soulOrbs.push(orb);
          }
          if (ground && !live.orb.vacuum) {
            const target = entity.getField<number>('m_hVacuumTarget');
            const hero = target === undefined ? -1 : heroOfPawn(demo.getEntityByHandle(target)?.index);
            if (hero >= 0) live.orb.vacuum = { tick: n * TICKS_PER_SAMPLE, hero };
          }
          live.pos.push(...point);
          seen.add(handle);
        }
      }
      for (const [handle, live] of liveOrbs) {
        if (seen.has(handle)) continue;
        live.orb.pos = Float32Array.from(live.pos);
        liveOrbs.delete(handle);
      }
    };

    const movements = new Map<number, number>();
    const riders = new Map<number, Entity>();
    const loading = new Map<TrackBuilder, { handle: number; clip: number; start: number }>();
    const sample = () => {
      const n = clock.length;
      clock.push(matchClock());

      movements.clear();
      riders.clear();
      const interval = demo.server?.tickInterval ?? 0;
      const now = (demo.serverTick ?? 0) * interval;
      let hasSlide = false;
      let hasSprint = false;
      for (const name in MOVEMENT) {
        const abilities = demo.getEntitiesByClassName(name);
        if (name === 'CCitadel_Ability_Slide') hasSlide = abilities.length > 0;
        if (name === 'CCitadel_Ability_Sprint') hasSprint = abilities.length > 0;
        for (const ability of abilities) {
          const bit = MOVEMENT[name](ability, now);
          if (!bit) continue;
          const owner = ability.getField<number>('m_hOwnerEntity');
          if (owner === undefined) continue;
          movements.set(owner, (movements.get(owner) ?? 0) | bit);
          if (bit === ZIPLINE) riders.set(owner, ability);
        }
      }

      for (const controller of demo.getEntitiesByClassName('CCitadelPlayerController')) {
        let track = trackByController.get(controller.index);
        if (!track) {
          const team = toTeam(controller.getField('m_iTeamNum'));
          const heroId = controller.getField<number>('m_PlayerDataGlobal.m_nHeroID');
          if (team < 0 || !heroId) continue;
          track = {
            player: controller.getField<string>('m_iszPlayerName') ?? '',
            heroId,
            hero: HERO_NAMES[heroId] ?? `Hero ${heroId}`,
            team,
            lane: controller.getField<number>('m_nOriginalLaneAssignment') ?? 0,
            pos: new Array(n * 3).fill(0),
            ang: new Array(n * 2).fill(0),
            view: new Array(n * 3).fill(0),
            camera: {},
            stats: heroStats(),
            motion: new Array(n * 4).fill(0),
            stridePhase: new Array(n).fill(0),
            health: new Array(n).fill(0),
            maxHealth: new Array(n).fill(0),
            souls: new Array(n).fill(0),
            unlocked: new Array(n).fill(0),
            knownSlots: 0,
            signatures: [],
            ammo: new Array(n).fill(-1),
            moves: new Array(n).fill(0),
            airJump: airJumpDetector(),
            airJumps: [],
            meshGroups: [],
            alternateForm: [],
            cooldowns: {},
            charges: {},
            ultimate: [],
          };
          trackByController.set(controller.index, track);
          tracks.push(track);
        }
        const pawn = demo.getEntityByHandle(controller.getField<number>('m_hHeroPawn')!);
        if (!pawn) {
          recordUltimate(track.ultimate, controller, undefined, tick, now, interval);
          continue;
        }
        const mask = pawn.getField<bigint>('CBodyComponent.m_skeletonInstance.m_modelState.m_MeshGroupMask');
        if (typeof mask === 'bigint' && mask !== track.meshGroups.at(-1)?.mask) {
          track.meshGroups.push({ tick: n * TICKS_PER_SAMPLE, mask });
        }
        const eye = pawn.getField<ArrayLike<number>>('m_angEyeAngles');
        const alive = controller.getField('m_PlayerDataGlobal.m_bAlive');
        if (!alive && track.health[n - 1] && demo.server) clearCamera(track.camera, n * TICKS_PER_SAMPLE, demo.server.tickRate);
        track.pos.push(coord(pawn, 0), coord(pawn, 1), coord(pawn, 2));
        track.ang.push(eye?.[0] ?? 0, eye?.[1] ?? 0);
        const camera = pawn.getField<ArrayLike<number>>('m_angClientCamera');
        const height = pawn.getField<number>('m_vecViewOffset.m_vecZ') ?? 0;
        track.view.push(camera?.[0] ?? eye?.[0] ?? 0, camera?.[1] ?? eye?.[1] ?? 0,
          height > 0 && height < 256 ? height : track.view.at(-1) || 64);
        const yaw = pawn.getField<number[]>(ROTATION)?.[1] ?? eye?.[1] ?? 0;
        const radians = yaw * Math.PI / 180;
        const dt = TICKS_PER_SAMPLE * (demo.server?.tickInterval ?? 1 / 64);
        const vx = pawn.getField<number>('m_vecVelocity.m_vecX') ?? (n ? (track.pos[n * 3] - track.pos[n * 3 - 3]) / dt : 0);
        const vy = pawn.getField<number>('m_vecVelocity.m_vecY') ?? (n ? (track.pos[n * 3 + 1] - track.pos[n * 3 - 2]) / dt : 0);
        const speed = Math.hypot(vx, vy);
        const stride = alive && track.health[n - 1] ? track.motion[n * 4 - 1] + dt * Math.min(speed / 300, 2.3) : 0;
        track.motion.push(yaw, vx * Math.cos(radians) + vy * Math.sin(radians), vy * Math.cos(radians) - vx * Math.sin(radians), stride);
        track.health.push(alive ? (controller.getField<number>('m_PlayerDataGlobal.m_iHealth') ?? 0) : 0);
        track.maxHealth.push(controller.getField<number>('m_PlayerDataGlobal.m_iHealthMax') ?? 0);
        track.souls.push(controller.getField<number>('m_PlayerDataGlobal.m_iGoldNetWorth') ?? 0);
        const gold = controller.getField<number>('m_PlayerDataGlobal.m_iGold');
        if (gold !== undefined && !track.balance) track.balance = new Array(n).fill(0);
        track.balance?.push(Math.max(0, gold ?? track.balance.at(-1) ?? 0));
        const flags = pawn.getField<number>('m_fFlags') ?? 0;
        let moves = movements.get(pawn.handle) ?? 0;
        if (alive && (moves & ZIPLINE) && (track.moves[n - 1] & ZIPLINE_APPROACH)) {
          let start = n;
          while (track.health[start - 1] && (track.moves[start - 1] & ZIPLINE_APPROACH)) start--;
          if (start < n) (track.ziplineApproaches ??= []).push({ start, end: n });
        }
        if ((moves & ZIPLINE) && !track.ziplineOffset) {
          const offset = riders.get(pawn.handle)?.getField<ArrayLike<number>>('m_vAttachZipLineOffset');
          if (offset?.length === 3 && offset[2] > 0 && Array.from(offset).every(Number.isFinite)) track.ziplineOffset = [offset[0], offset[1], offset[2]];
        }
        if (flags & FL_ONGROUND) moves |= ON_GROUND;
        if (flags & FL_DUCKING) moves |= DUCKED;
        if (!hasSlide && (moves & DUCKED) && speed >= 60) moves |= SLIDE;
        if (!hasSprint && speed > 480) moves |= SPRINT;
        const windup = demo.getEntityByHandle(pawn.getField<number>('m_CCitadelAbilityComponent.m_hCastDelayingAbility')!);
        const channel = demo.getEntityByHandle(pawn.getField<number>('m_CCitadelAbilityComponent.m_hChannellingAbility')!);
        let weapon = demo.getEntityByHandle(pawn.getField<number>('m_CCitadelAbilityComponent.m_hSelectedAbility')!);
        // A selected spell can mask the primary weapon while its reload continues.
        const findWeapon = weapon?.getField('m_iClip') === undefined && !weapon?.getField('m_bInReload');
        // A trigger or transformation can temporarily replace a learned ability.
        let unlocked = track.unlocked.at(-1) ?? 0;
        let ultimate: Entity | undefined;
        for (const handle of pawn.getField<number[]>('m_CCitadelAbilityComponent.m_vecAbilities') ?? []) {
          const ability = demo.getEntityByHandle(handle);
          if (!ability) continue;
          if (ability.class.name === 'CCitadel_Ability_Jump' && track.health[n] && !(moves & (ON_GROUND | ZIPLINE | MANTLE))
            && track.airJump(ability, n)) track.airJumps.push(n);
          const slot = ability.getField<number>('m_eAbilitySlot');
          if (slot === 42 && findWeapon) weapon = ability;
          if (slot === 6) ultimate = ability;
          const signature = slot !== undefined && slot >= 0 && slot <= 7;
          if (signature || activeItemSlot(slot) || (slot === 30 && ability.class.name === 'CCitadel_Ability_ZipLine_Boost')) {
            recordCooldown(track.cooldowns, ability, n * TICKS_PER_SAMPLE, now, dt / TICKS_PER_SAMPLE);
          }
          if (signature) {
            if (slot % 2 === 0) {
              recordSignature(track, slot / 2, ability, tick, now, interval);
              const rank = ability.getField<number>('m_nUpgradeInfo');
              if (rank !== undefined) {
                const bit = 1 << (slot / 2);
                track.knownSlots |= bit;
                if (rank & 0x10000) unlocked |= bit;
              }
            }
            const field = ability.class.name === 'CCitadel_Werewolf_Transformation' ? 'm_bIsTransformed'
              : ability.class.name === 'CCitadel_Ability_Priest_WeaponSwap' ? 'm_bToggleState' : undefined;
            if (field) {
              const active = !!ability.getField(field);
              if (active !== (track.alternateForm.at(-1)?.active ?? false)) {
                track.alternateForm.push({ tick: n * TICKS_PER_SAMPLE, active });
              }
            }
          }
        }
        recordUltimate(track.ultimate, controller, ultimate, tick, now, interval);
        track.unlocked.push(unlocked);
        if (windup?.getField('m_bInCastDelay')) moves |= WINDUP;
        if (channel?.getField('m_bChanneling')) moves |= CHANNEL;
        const clip = weapon?.getField<number>('m_iClip') ?? NaN;
        track.stats.record(controller, n * TICKS_PER_SAMPLE, clip, weapon?.getField<number>('m_flAmmoFrac'));
        track.ammo.push(alive && Number.isInteger(clip) && clip >= 0 && clip <= 32767 ? clip : -1);
        if (alive && weapon?.getField('m_bInReload')) {
          moves |= RELOAD;
          const start = weapon.getField<number>('m_flLastReloadStartTime') ?? NaN;
          const previous = loading.get(track);
          if (previous?.handle === weapon.handle && clip > previous.clip && start > previous.start) moves |= RELOAD_STEP;
          loading.set(track, { handle: weapon.handle, clip, start });
        } else {
          loading.delete(track);
        }
        track.moves.push(moves);
        const running = alive && (moves & ON_GROUND) && !(moves & (SLIDE | DASH | MANTLE | ZIPLINE)) && speed >= 60;
        track.stridePhase.push(running ? recordedStride(pawn, demo.serverTick) : 0);
      }

      // A hero without a pawn (disconnected, mid hero swap) holds its last position, dead.
      for (const track of tracks) {
        if (track.health.length > n) continue;
        track.pos.push(...(n ? track.pos.slice(-3) : [0, 0, 0]));
        track.ang.push(...(n ? track.ang.slice(-2) : [0, 0]));
        track.view.push(...(n ? track.view.slice(-3) : [0, 0, 64]));
        track.motion.push(0, 0, 0, 0);
        track.stridePhase.push(0);
        track.health.push(0);
        track.maxHealth.push(0);
        track.souls.push(n ? track.souls[n - 1] : 0);
        track.balance?.push(track.balance.at(-1) ?? 0);
        track.unlocked.push(track.unlocked.at(-1) ?? 0);
        track.ammo.push(-1);
        track.moves.push(ON_GROUND);
        loading.delete(track);
      }

      if (n % UNIT_STRIDE === 0) sampleUnits(n / UNIT_STRIDE);
      sampleProjectiles(n);
      sampleSoulOrbs(n);

      if (!ziplines.length) readZiplines();

      for (const className in OBJECTIVE_KINDS) {
        for (const entity of demo.getEntitiesByClassName(className)) {
          // Health guards against re-adding a corpse that lingers after its kill message.
          if (liveObjectives.has(entity.index) || !(entity.getField<number>('m_iHealth')! > 0)) continue;
          const objective: Objective = {
            kind: OBJECTIVE_KINDS[className],
            npc: npcIcon(entity),
            team: toTeam(entity.getField('m_iTeamNum')),
            x: coord(entity, 0),
            y: coord(entity, 1),
            z: coord(entity, 2),
            yaw: entity.getField<number[]>(ROTATION)?.[1] ?? 0,
            spawnTick: tick,
            destroyedTick: null,
          };
          liveObjectives.set(entity.index, objective);
          objectives.push(objective);
        }
      }
    };

    parser.registerPostInterceptor(InterceptorStage.MESSAGE_PACKET, (_demoPacket, messagePacket) => {
      if (messagePacket.is(MessagePacketType.USER_MESSAGE_PARTICLE_MANAGER)) {
        particles.record(messagePacket.data, tick);
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_CAMERA_CONTROLLER)) {
        const op = messagePacket.data;
        const pawn = demo.getEntityByHandle(op.targetPawn);
        const track = tracks[heroOfPawn(pawn?.index)];
        if (track && demo.server) recordCamera(track.camera, op, tick, demo.server.tickRate);
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_HERO_KILLED)) {
        const { entindexVictim, entindexScorer, entindexAttacker } = messagePacket.data;
        const victim = heroOfPawn(entindexVictim);
        if (victim >= 0) kills.push({ tick, victim, killer: heroOfPawn(entindexScorer ?? entindexAttacker) });
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_CURRENCY_CHANGED)) {
        const { userid, currencyType, currencySource, delta, victim, victimPos } = messagePacket.data;
        if (currencyType !== 0 || !(delta > 0) || !victim || !victimPos) return;
        const { x, y, z } = victimPos;
        if (![x, y, z].every(Number.isFinite)) return;
        // The message uses a zero-based player slot. Controller entities start at 1.
        const hero = tracks.indexOf(trackByController.get(userid + 1)!);
        if (hero < 0) return;
        const award: SoulAward = { tick, hero, handle: victim, amount: delta, x, y, z };
        const source = demo.getEntityByHandle(victim)?.class.name;
        if (source && SOUL_CLASSES.includes(source)) award.pickup = source === 'CItemXP' ? 'orb' : 'ground';
        if (currencySource === SOUL_DENY_SOURCE) award.denied = true;
        soulAwards.push(award);
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_DAMAGE)) {
        const { entindexAttacker, entindexVictim, damage, abilityId, citadelType, origin } = messagePacket.data;
        const attacker = heroOfPawn(entindexAttacker);
        const victim = heroOfPawn(entindexVictim);
        // Even a fully absorbed damage tick can confirm a status on this recipient.
        if (attacker >= 0 && victim >= 0) particles.damage(tick, attacker, victim, abilityId);
        if (victim >= 0 && damage > 0) {
          const { attackerClass, attackerSubclass } = messagePacket.data;
          const kind = NPC_KINDS[attackerClass] ?? 'Other';
          const event: IncomingDamage = { tick, victim, attacker, damage, kind };
          if (kind === 'Trooper' && attackerSubclass === MEDIC_SUBCLASS) event.kind = 'Medic trooper';
          if (kind === 'Neutral' && attackerSubclass === SINNERS_SUBCLASS) event.kind = 'Sinner’s Sacrifice';
          const npc = NPC_ICONS.get(attackerSubclass);
          if (npc) event.npc = npc;
          incoming.push(event);
          incomingIds.push(abilityId ?? 0);
        }
        if (attacker < 0 || attacker === victim) return;
        const unit = victim < 0 ? demo.getEntity(entindexVictim) : undefined;
        let localOrigin = origin && [origin.x, origin.y, origin.z].every(Number.isFinite) ? origin : undefined;
        const impact = citadelType === 1 && abilityId && localOrigin
          ? { weapon: abilityId, x: localOrigin.x, y: localOrigin.y, z: localOrigin.z } : undefined;
        if (unit?.class.name === 'CItemXP' && impact) {
          orbHits.push({ tick, attacker, handle: unit.handle, impact });
          return;
        }
        if (!(damage > 0) || (victim < 0 && (!unit || !Object.hasOwn(UNIT_KINDS, unit.class.name)))) return;
        // An ability can deal damage on the same tick as a bullet.
        const target = unit ? `u${unit.handle}` : victim;
        const key = `${attacker}:${target}:${citadelType}:${abilityId}`;
        const previous = lastHit.get(key);
        const crit = messagePacket.data.critDamage > 0;
        if (previous?.tick === tick) {
          previous.damage += damage;
          if (crit) previous.crit = true;
          return;
        }
        let hit: Hit | UnitHit;
        if (unit) {
          const [x, y, z] = position(unit);
          const kind = UNIT_KINDS[unit.class.name];
          const bounds = unit.getField<ArrayLike<number>>('m_Collision.m_vecMaxs');
          const located = [x, y, z].every(Number.isFinite);
          if (!located && !(kind === 'Slide Trap' && localOrigin)) return;
          const active = trackTarget(unit, bounds);
          active.lastHit = tick;
          const { height } = active.target;
          // Area effects can report the caster or explosion instead of a contact on the target.
          if (located && localOrigin) {
            const reach = bounds ? Math.max(128, Math.hypot(bounds[0], bounds[1]) + 32) : 128;
            const bottom = unit.getField<ArrayLike<number>>('m_Collision.m_vecMins')?.[2] ?? 0;
            if (Math.hypot(localOrigin.x - x, localOrigin.y - y) > reach ||
                localOrigin.z - z < bottom - 64 || localOrigin.z - z > height + 64) localOrigin = undefined;
          }
          hit = { tick, attacker, handle: unit.handle, target: active.target, damage,
            x: localOrigin?.x ?? x, y: localOrigin?.y ?? y, z: localOrigin?.z ?? z + height / 2 };
          unitHits.push(hit);
        } else {
          hit = { tick, attacker, victim, damage };
          const beam = BEAMS.get(abilityId);
          if (beam) hit.beam = beam;
          hits.push(hit);
        }
        if (crit) hit.crit = true;
        if (impact && localOrigin) hit.impact = impact;
        if (citadelType === 3) meleeDamage.set(hit, abilityId);
        lastHit.set(key, hit);
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_IMPORTANT_ABILITY_USED)) {
        const { caster, abilityName } = messagePacket.data;
        const pawn = demo.getEntityByHandle(caster);
        const hero = pawn ? heroOfPawn(pawn.index) : -1;
        if (hero >= 0 && abilityName) casts.push({ tick, hero, ability: abilityName });
      } else if (messagePacket.is(MessagePacketType.GE_SOS_START_SOUND_EVENT)) {
        const { sourceEntityIndex, soundeventHash } = messagePacket.data;
        const cue = movementSound(tick, heroOfPawn(sourceEntityIndex), soundeventHash);
        if (cue) movementSounds.push(cue);
        else if (sourceEntityIndex !== undefined) {
          trooperMeleeSound(tick, soundeventHash, demo.getEntity(sourceEntityIndex), trooperMeleeSounds, coord);
        }
      } else if (messagePacket.is(MessagePacketType.GE_FIRE_BULLETS)) {
        const { shooterEntity, origin, angles, weaponSubclassId } = messagePacket.data;
        if (shooterEntity === undefined || !origin || !angles) return;
        const hero = heroOfPawn(shooterEntity);
        const shooter = hero < 0 ? demo.getEntity(shooterEntity) : null;
        if (hero < 0 && shooter?.class.name !== 'CNPC_Trooper') return;
        const team = hero >= 0 ? tracks[hero].team : toTeam(shooter!.getField('m_iTeamNum'));
        shots.push({ tick, hero, team, trooper: shooter?.handle, weapon: weaponSubclassId, x: origin.x, y: origin.y, z: origin.z, pitch: angles.x, yaw: angles.y });
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_BOSS_KILLED)) {
        const entity = demo.getEntityByHandle(messagePacket.data.entityKilled);
        const objective = entity && liveObjectives.get(entity.index);
        if (entity && objective) {
          objective.destroyedTick = tick;
          liveObjectives.delete(entity.index);
        }
      }
    });

    parser.registerPreInterceptor(InterceptorStage.DEMO_PACKET, (demoPacket) => {
      // Signon packets carry tick -1.
      if (demoPacket.tick >= 0) tick = demoPacket.tick;
    });

    parser.registerPostInterceptor(InterceptorStage.DEMO_PACKET, () => {
      while (clock.length * TICKS_PER_SAMPLE <= tick) sample();
      for (const name of NEUTRAL_CLASSES) {
        for (const unit of demo.getEntitiesByClassNameIterator(name)) {
          if (unit.active && !liveTargets.has(unit.handle)) trackTarget(unit);
        }
      }
      // Damage messages precede the health correction, including on odd ticks.
      for (const [handle, { target, lastHit }] of liveTargets) {
        const persistent = target.handle !== undefined;
        if (!persistent && tick - lastHit >= (demo.server?.tickRate ?? 64)) {
          liveTargets.delete(handle);
          continue;
        }
        const unit = demo.getEntityByHandle(handle);
        const prev = target.states.at(-1);
        const health = unit?.getField<number>('m_iHealth') ?? 0;
        const maxHealth = unit?.getField<number>('m_iMaxHealth') ?? 0;
        if (!unit?.active || unit.getField('m_lifeState') || health <= 0 || maxHealth <= 1) {
          if (prev) target.states.push({ ...prev, tick, health: 0 });
          if (persistent) target.until = tick;
          liveTargets.delete(handle);
          continue;
        }
        const changed = !prev || prev.health !== health || prev.maxHealth !== maxHealth || (persistent && tick === lastHit);
        if (!changed && (!persistent || tick % (UNIT_STRIDE * TICKS_PER_SAMPLE))) continue;
        const x = coord(unit, 0), y = coord(unit, 1), z = coord(unit, 2);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        if (!prev && persistent) neutrals.push(target);
        if (changed || x !== prev.x || y !== prev.y || z !== prev.z) {
          if (prev?.tick === tick) target.states.pop();
          target.states.push({ tick, health, maxHealth, x, y, z });
        }
      }
      // Purchases, slot changes and cooldown resets can arrive between movement samples.
      if (tick % TICKS_PER_SAMPLE) {
        const interval = demo.server?.tickInterval ?? 0;
        const now = (demo.serverTick ?? 0) * interval;
        for (const controller of demo.getEntitiesByClassName('CCitadelPlayerController')) {
          const track = trackByController.get(controller.index);
          if (!track) continue;
          track.stats.record(controller, tick);
          const pawn = demo.getEntityByHandle(controller.getField<number>('m_hHeroPawn')!);
          let ultimate: Entity | undefined;
          for (const handle of pawn?.getField<number[]>('m_CCitadelAbilityComponent.m_vecAbilities') ?? []) {
            const ability = demo.getEntityByHandle(handle);
            const slot = ability?.getField<number>('m_eAbilitySlot');
            if (!ability || slot === undefined) continue;
            if (activeItemSlot(slot)) {
              recordCooldown(track.cooldowns, ability, tick, now, interval);
            } else if (slot >= 0 && slot <= 7 && slot % 2 === 0) {
              recordSignature(track, slot / 2, ability, tick, now, interval);
              recordCooldown(track.cooldowns, ability, tick, now, interval);
              if (slot === 6) ultimate = ability;
            }
          }
          recordUltimate(track.ultimate, controller, ultimate, tick, now, interval);
        }
      }
    });

    let bytesRead = 0;
    const counted = file.stream().pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          bytesRead += chunk.byteLength;
          onProgress(bytesRead / file.size);
          controller.enqueue(chunk);
        },
      }),
    );

    try {
      await parser.parse(counted);
      if (!demo.server || !tracks.length) throw new Error('No heroes found. Is this a Deadlock replay?');
      for (const [index, live] of liveUnits) endUnit(index, live);
      for (const live of liveOrbs.values()) live.orb.pos = Float32Array.from(live.pos);
      for (const live of liveProjectiles.values()) live.projectile.pos = Float32Array.from(live.pos);

      const names = ['EntityNames', 'CombatLogNames'].flatMap((table) =>
        demo.stringTableContainer.getByName(table)?.getEntries().map((entry) => entry.key) ?? []);
      const abilityNames = abilityIndex([...names, ...casts.map((cast) => cast.ability)]);
      const signatureIds = tracks.map((track) => {
        // A temporary rank change alone can set a single charge on an ordinary spell.
        for (const [id, history] of Object.entries(track.charges)) {
          if (!history.some(state => state.duration > 0 || state.count > 1)) delete track.charges[Number(id)];
        }
        const ids = new Set<number>();
        for (const slot of track.signatures) {
          if (!slot) continue;
          for (const skill of [slot, ...slot.changes ?? []]) {
            skill.name = abilityNames.get(skill.id);
            ids.add(skill.id);
          }
        }
        return ids;
      });
      for (const [i, event] of incoming.entries()) {
        const id = incomingIds[i];
        const name = abilityNames.get(id);
        if (!name || event.kind !== 'Other') continue;
        if (/^(citadel_)?weapon_/.test(name) || name === 'ability_familiar_primary_weapon_bubblegun') event.kind = 'Gun damage';
        else if (/^(citadel_)?ability_melee_/.test(name)) event.kind = 'Melee';
        else if (/^(citadel_)?(ability|upgrade)_/.test(name) || signatureIds[event.attacker]?.has(id)) {
          event.kind = 'Ability';
          event.ability = name;
        }
      }
      // The melee damage category also contains ability and item damage.
      for (const [hit, id] of meleeDamage) {
        if (/^(citadel_)?ability_melee_/.test(abilityNames.get(id) ?? '')) hit.melee = true;
      }
      for (const [projectile, id] of projectileIds) projectile.ability = abilityNames.get(id) || undefined;

      const portraits = [...trackByController].sort(([i, a], [j, b]) => a.lane - b.lane || i - j);
      const nextSlot = [0, 0];
      for (const [, hero] of portraits) hero.slot = nextSlot[hero.team]++;

      const match = demo.getEntitiesByClassName('CCitadelGameRulesProxy')[0]?.getField<bigint>('m_pGameRules.m_unMatchID');
      return {
        matchId: match && match > 0n ? match.toString() : undefined,
        tickRate: demo.server.tickRate,
        ticksPerSample: TICKS_PER_SAMPLE,
        sampleCount: clock.length,
        clock: new Float32Array(clock),
        heroes: tracks.map(({ lane, knownSlots, airJump, ...track }) => ({
          ...track,
          stats: track.stats.finish(abilityNames),
          pos: new Float32Array(track.pos),
          ang: new Float32Array(track.ang),
          view: new Float32Array(track.view),
          zoom: track.camera.fov?.[1] ?? [],
          motion: new Float32Array(track.motion),
          stridePhase: new Uint16Array(track.stridePhase),
          health: new Uint16Array(track.health),
          maxHealth: new Uint16Array(track.maxHealth),
          souls: new Uint32Array(track.souls),
          balance: track.balance && new Uint32Array(track.balance),
          unlocked: knownSlots === 15 ? new Uint8Array(track.unlocked) : undefined,
          ammo: new Int16Array(track.ammo),
          moves: new Uint16Array(track.moves),
        })),
        kills,
        hits,
        unitHits,
        neutrals,
        orbHits,
        soulAwards,
        soulOrbs,
        incoming,
        casts,
        objectives,
        ziplines,
        shots,
        movementSounds,
        trooperMeleeSounds,
        unitStride: UNIT_STRIDE,
        units,
        projectiles: projectiles.filter((projectile) => projectile.pos.length),
        ...particles.finish(tick + 1),
      };
    } finally {
      await parser.dispose();
    }
  },
};
