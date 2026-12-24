import { InterceptorStage, Logger, MessagePacketType, Parser, ParserConfiguration, StringTableType } from '@deademx/deadlock';
import type { CModifierTableEntry } from '@deademx/deadlock/proto';
import type { Entity } from '@deademx/deadlock';

import { untilUpdate } from './fastFields.ts';
import { abilityId, abilityIndex, isGun } from './ability.ts';
import { HERO_NAMES } from './heroNames.ts';
import { heroStats, inventorySlots, shopInvestments } from './heroStats.ts';
import { itemTransactions } from './transactions.ts';
import { modifierEffects } from './modifierEffects.ts';
import { recordNpcImpact } from './npcShots.ts';
import { particleLinks } from './particles.ts';
import { pulseGrenades } from './pulseGrenade.ts';
import { pickupModifiers } from './pickupModifiers.ts';
import unitIcons from './unitIcons.json' with { type: 'json' };
import { clearCamera, recordCamera } from './zoom.ts';
import { movementSound, recordShieldContact, SHIELD_CONTACT, trooperMeleeSound } from './soundEvents.ts';
import { recordedStride } from './stride.ts';
import { staminaTrack } from './stamina.ts';
import { CHANNEL, DASH, DUCKED, LIGHT_MELEE, MANTLE, MELEE, MELEE_LUNGE, MELEE_WINDUP, ON_GROUND, PARRY, RELOAD, RELOAD_STEP, SLIDE, SPRINT, WINDUP, ZIPLINE } from './types.ts';
import type { Absorption, CameraTrack, Camp, Cast, ChargeState, Cooldown, Heal, Hit, IncomingDamage, Kill, MovementSound, Objective, ObjectiveKind, OrbHit, Pickup, Projectile, ReloadState, Replay, ReplayParser, ShieldContact, Shop, Shot, Signature, SoulAward, SoulOrb, Team, TimeWall, TrooperMeleeSound, UltimateState, Unit, UnitHit, UnitTarget, Zipline } from './types.ts';

// A trooper moving further than this between its samples was reused for a new trooper.
const UNIT_JUMP = 1500;

const GAME_STATE_IN_PROGRESS = 7;
const HEAL_FLASH = 2;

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

const STATUS_TICKS = abilityIndex([
  'ability_afterburn', 'citadel_ability_shiv_dagger', 'ability_ratking_ratnibble', 'upgrade_weapon_backstabber',
  'upgrade_toxic_bullets', 'synth_affliction', 'mirage_fire_beetles', 'upgrade_spirit_burn', 'ability_werewolf_maulingleap',
]);
const AREA_TICKS = abilityIndex(['ability_flame_dash', 'ability_blood_bomb', 'citadel_ability_tengu_urn', 'upgrade_thermal_detonator']);
const DEFERRED_TICKS = abilityIndex(['citadel_ability_shiv_defer_damage', 'ability_priest_flashbang']);
const PULSE_GRENADE = abilityId('citadel_ability_chrono_pulse_grenade');
const PROJECTILE_IMPACTS = abilityIndex(['ability_blood_bomb', 'citadel_ability_rocket_barrage', 'citadel_ability_shieldedsentry']);

export function periodicAbility(id: number, type: number, citadelType: number) {
  if (citadelType === 2 && id === PULSE_GRENADE) return 'citadel_ability_chrono_pulse_grenade';
  // These type bits also occur on direct attacks. Require a known periodic source as well.
  if (type & (1 << 22)) {
    if (citadelType === 7) return DEFERRED_TICKS.get(id);
    if (citadelType === 2) return STATUS_TICKS.get(id);
  }
  if (citadelType === 2 && (type & (1 << 23))) return AREA_TICKS.get(id);
}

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
const position = untilUpdate((entity): [number, number, number] => [coord(entity, 0), coord(entity, 1), coord(entity, 2)]);

function incomingYaw(source: Entity | null, target: Entity | null, { x, y, z }: { x: number; y: number; z: number }) {
  if (!source?.active || !target?.active) return;
  const horizontal = Math.hypot(x, y);
  if (!(horizontal > 0.05 && Math.abs(Math.hypot(horizontal, z) - 1) < 0.001)) return;
  // A melee sweep or knockback can point away from the inflictor. Only show a corroborated incoming bearing.
  const dx = coord(target, 0) - coord(source, 0);
  const dy = coord(target, 1) - coord(source, 1);
  const distance = Math.hypot(dx, dy);
  if (!(distance >= 1 && x * dx + y * dy >= Math.cos(Math.PI / 12) * horizontal * distance)) return;
  return Math.atan2(-y, -x) * 180 / Math.PI;
}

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
const LIGHTNING_BALL = abilityId('citadel_ability_lightning_ball');
const SENTRY_ABILITY = abilityId('citadel_ability_shieldedsentry');
const MEDIC_SUBCLASS = abilityId('trooper_medic');
const SINNERS_SUBCLASS = abilityId('neutral_sinners_sacrifice');
const PICKUP_SPAWNERS = [['CCitadel_PickupSpawner', 'snack'], ['CCitadel_PickupItemSpawner', 'bridge']] as const;
const PICKUP_DROPS = [['CCitadel_Pickup_Health', 'snack'], ['CCitadel_Pickup_Modifier', 'bridge']] as const;
const CRATE_TYPES = new Set([202631964, 3719077267, 3986897915]);
const SOUL_CLASSES = ['CItemXP', 'CCitadel_Pickup_AssignedCurrencies', 'CCitadel_Pickup_Gold', 'CCitadel_Pickup_SoulBag'];
const NEUTRAL_ORB_SUBCLASS = 7345281;
const SOUL_DENY_SOURCE = 23;
const MELEE_ABILITY = /^(citadel_)?ability_melee_/;
const EF_NODRAW = 32;

const toTeam = (teamNum: number | undefined): Team => (teamNum === 2 ? 0 : teamNum === 3 ? 1 : -1);

function activeItemSlot(slot: number | undefined) {
  return slot === 8 || slot === 10 || slot === 12 || slot === 14;
}

const vitals = untilUpdate((unit) => ({
  life: unit.getField<number>('m_lifeState'),
  health: unit.getField<number>('m_iHealth'),
  maxHealth: unit.getField<number>('m_iMaxHealth'),
  yaw: unit.getField<ArrayLike<number>>(ROTATION)?.[1],
}));

const dropState = untilUpdate((drop) => ({
  shown: !!drop.getField('m_bActive') && !((drop.getField<number>('m_fEffects') ?? 0) & EF_NODRAW),
  frame: drop.getField<number>('m_ubInterpolationFrame'),
}));

const abilityState = untilUpdate((ability) => ({
  id: ability.getField<number>('m_nSubclassID'),
  slot: ability.getField<number>('m_eAbilitySlot'),
  rank: ability.getField<number>('m_nUpgradeInfo'),
  charges: ability.getField<number>('m_iRemainingCharges'),
  rechargeStart: ability.getField<number>('m_flChargeRechargeStart'),
  rechargeEnd: ability.getField<number>('m_flChargeRechargeEnd') ?? 0,
}));

const abilityCooldown = untilUpdate((ability) => {
  let end = ability.getField<number>('m_flCooldownEnd');
  let start = ability.getField<number>('m_flCooldownStart');
  if (end === undefined || start === undefined) return;
  const { charges, rechargeStart, rechargeEnd } = abilityState(ability);
  if (rechargeEnd > end && charges === 0) {
    start = rechargeStart ?? start;
    end = rechargeEnd;
  }
  if (!Number.isFinite(end) || !Number.isFinite(start)) return;
  return { start, end };
});

export function recordCooldown(timers: Record<number, Cooldown[]>, ability: Entity, tick: number, now: number, interval: number) {
  const { id } = abilityState(ability);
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
  const rank = ability && abilityState(ability).rank;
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
  stamina: ReturnType<typeof staminaTrack>;
  motion: number[];
  stridePhase: number[];
  health: number[];
  maxHealth: number[];
  deferredDamage?: { tick: number; amount: number }[];
  souls: number[];
  balance?: number[];
  unlocked: number[];
  knownSlots: number;
  signatures: Signature[];
  primaryHandles: number[];
  ammo: number[];
  reloads?: ReloadState[];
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

const TRAINED_RANKS = [0x10000, 0x30000, 0x70000, 0xf0000];

function recordUpgrade(slot: Signature, controller: Entity, tick: number, info?: number) {
  if (info === undefined) {
    // Controller updates can trail the ability by six ticks and include extra forms between slots.
    const states = controller.getField<{ m_ItemID: number; m_nUpgradeInfo: number }[]>('m_PlayerDataGlobal.m_vecAbilityUpgradeState');
    info = states?.find(state => state?.m_ItemID === slot.id)?.m_nUpgradeInfo;
  }
  if (!info) return;
  const rank = TRAINED_RANKS.indexOf(info);
  if (rank < 0 || slot.upgrades?.at(-1)?.rank === rank) return;
  (slot.upgrades ??= []).push({ tick, rank });
}

function recordSignature(track: TrackBuilder, index: number, ability: Entity, tick: number, now: number, interval: number) {
  const { id, charges: count, rechargeStart: start = NaN, rechargeEnd: end } = abilityState(ability);
  if (!id) return;
  const primary = track.signatures[index] ??= { id };
  if (id === primary.id) track.primaryHandles[index] = ability.handle;
  if ((primary.changes?.at(-1)?.id ?? primary.id) !== id) {
    (primary.changes ??= []).push({ tick, id });
  }

  if (count === undefined || !Number.isInteger(count) || count < 0 || !(interval > 0)) return;
  const previous = track.charges[id]?.at(-1);
  if (!previous && !count && end <= now) return;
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
  async parse(file, onProgress, onHero) {
    const configuration = new ParserConfiguration({
      messagePacketTypes: [
        MessagePacketType.SVC_PACKET_ENTITIES,
        MessagePacketType.CITADEL_USER_MESSAGE_HERO_KILLED,
        MessagePacketType.CITADEL_USER_MESSAGE_BOSS_KILLED,
        MessagePacketType.CITADEL_USER_MESSAGE_DAMAGE,
        MessagePacketType.CITADEL_USER_MESSAGE_TRIGGER_DAMAGE_FLASH,
        MessagePacketType.CITADEL_USER_MESSAGE_ITEM_PURCHASE_NOTIFICATION,
        MessagePacketType.CITADEL_USER_MESSAGE_ABILITY_CHANGED,
        MessagePacketType.CITADEL_USER_MESSAGE_CURRENCY_CHANGED,
        MessagePacketType.CITADEL_USER_MESSAGE_IMPORTANT_ABILITY_USED,
        MessagePacketType.CITADEL_USER_MESSAGE_CAMERA_CONTROLLER,
        MessagePacketType.USER_MESSAGE_PARTICLE_MANAGER,
        MessagePacketType.GE_FIRE_BULLETS,
        MessagePacketType.GE_SOS_START_SOUND_EVENT,
        MessagePacketType.CITADEL_USER_MESSAGE_PARTICIPANT_START_SOUND_EVENT,
      ],
      entityClasses: [
        'CBaseEntity',
        'CCitadelGameRulesProxy',
        'CCitadelTeam',
        'CCitadelPlayerController',
        'CCitadelPlayerPawn',
        'CCitadelZipLineNode',
        'CCitadel_ShopProp',
        'CCitadel_BreakableProp',
        ...PICKUP_SPAWNERS.map(([name]) => name),
        ...PICKUP_DROPS.map(([name]) => name),
        'CCitadelBaseTriggerAbility',
        'CNPC_BaseDefenseSentry',
        'CNPC_Boss_Tier3Core',
        'CCitadelBulletTimeWarp',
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
    const absorptions: Absorption[] = [];
    const heals: Heal[] = [];
    const incoming: IncomingDamage[] = [];
    const incomingIds: number[] = [];
    const unitHits: UnitHit[] = [];
    const neutrals: UnitTarget[] = [];
    const camps: Camp[] = [];
    const shops: Shop[] = [];
    const liveShops = new Map<number, Shop>();
    let minimapBounds: Replay['minimapBounds'];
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
    const shieldContacts: ShieldContact[] = [];
    const units: Unit[] = [];
    const liveUnits = new Map<number, UnitBuilder>();
    const projectiles: Projectile[] = [];
    const sourceIds = new Map<Projectile | UnitTarget | Kill, number>();
    const liveProjectiles = new Map<string, ProjectileBuilder>();
    const timeWalls: TimeWall[] = [];
    const liveWalls = new Map<number, TimeWall>();
    let tick = 0;

    let projectileClasses: string[] = [];

    const trackTarget = (unit: Entity, bounds = unit.getField<ArrayLike<number>>('m_Collision.m_vecMaxs')) => {
      const existing = liveTargets.get(unit.handle);
      if (existing) return existing;
      const kind = UNIT_KINDS[unit.class.name];
      const team = toTeam(unit.getField('m_iTeamNum'));
      const npc = npcIcon(unit);
      const height = bounds && Number.isFinite(bounds[2]) && bounds[2] > 0 ? bounds[2] : 80;
      const target: UnitTarget = { kind, team, npc, height, states: [] };
      if (Object.hasOwn(NEUTRAL_KINDS, unit.class.name)) target.handle = unit.handle;
      if (kind === 'Chess Piece') {
        const handle = unit.getField<number>('m_hAbility');
        const id = handle === undefined ? undefined : demo.getEntityByHandle(handle)?.getField<number>('m_nSubclassID');
        if (id !== undefined) sourceIds.set(target, id);
      }
      const active = { target, lastHit: -1 };
      liveTargets.set(unit.handle, active);
      return active;
    };

    const updateObjective = (objective: Objective, entity: Entity) => {
      const { yaw } = vitals(entity);
      if (yaw !== undefined && Number.isFinite(yaw) && yaw !== (objective.turns?.at(-1)?.yaw ?? objective.yaw)) {
        (objective.turns ??= []).push({ tick, yaw });
      }
      if (objective.kind !== 'Patron') return;
      const mask = Number(entity.getField<bigint>('CBodyComponent.m_skeletonInstance.m_modelState.m_MeshGroupMask'));
      if (Number.isSafeInteger(mask) && objective.meshMasks?.at(-1)?.mask !== mask) {
        (objective.meshMasks ??= []).push({ tick, mask });
      }
      const phase = entity.getField<number>('m_ePhase');
      const aliveState = entity.getField<number>('m_eAliveState');
      const previous = objective.phases?.at(-1);
      if (phase !== undefined && aliveState !== undefined && (phase !== previous?.phase || aliveState !== previous?.aliveState)) {
        (objective.phases ??= []).push({ tick, phase, aliveState });
      }
      const scale = entity.getField<number>('CBodyComponent.m_skeletonInstance.m_flScale');
      if (scale !== undefined && Number.isFinite(scale) && scale > 0 && scale !== (objective.scales?.at(-1)?.scale ?? 1)) {
        (objective.scales ??= []).push({ tick, scale });
      }
    };

    const sampleUnits = (n: number) => {
      for (const entity of demo.getEntitiesByClassNameIterator('CNPC_Trooper')) {
        let live = liveUnits.get(entity.index);
        if (!entity.active && !live) continue;
        const { life, health, maxHealth, yaw = 0 } = vitals(entity);
        if (life === undefined || health === undefined) continue;
        if (!entity.active || life !== 0 || health <= 0) {
          if (live?.unit.handle === entity.handle) {
            if (life !== 0 || health <= 0) live.unit.deathTick = n;
            else live.unit.dormantTick = n;
          }
          continue;
        }
        const [x, y, z] = position(entity);
        if (live) {
          const last = live.pos.length - 4;
          const dx = x - live.pos[last], dy = y - live.pos[last + 1];
          if (entity.handle !== live.unit.handle || dx * dx + dy * dy > UNIT_JUMP * UNIT_JUMP) {
            endUnit(entity.index, live);
            live = undefined;
          }
        }
        if (!live) {
          const team = toTeam(entity.getField('m_iTeamNum'));
          live = { unit: { handle: entity.handle, team, maxHealth, start: n, pos: new Int16Array() }, pos: [], health: [] };
          liveUnits.set(entity.index, live);
          units.push(live.unit);
        }
        live.health.push(health);
        live.pos.push(x, y, z, yaw);
      }
      // Every live unit adds one health sample per tick, including when standing still.
      for (const [index, live] of liveUnits) if (live.unit.start + live.health.length <= n) endUnit(index, live);
    };
    const endUnit = (index: number, live: UnitBuilder) => {
      live.unit.health = Uint16Array.from(live.health);
      live.unit.pos = Int16Array.from(live.pos);
      liveUnits.delete(index);
    };

    const sampleTimeWalls = () => {
      for (const [handle, wall] of liveWalls) {
        const entity = demo.getEntityByHandle(handle);
        if (!entity?.active || ((entity.getField<number>('m_fEffects') ?? 0) & EF_NODRAW)) wall.end = Math.min(wall.end, tick);
        if (tick >= wall.end) liveWalls.delete(handle);
      }
      if (!demo.server || casts.at(-1)?.tick !== tick || timeWalls.at(-1)?.tick === tick) return;
      // The wall has no owner handle and can report the opposing team. Require a unique same-tick cast.
      let hero: number | undefined;
      for (let i = casts.length - 1; i >= 0 && casts[i].tick === tick; i--) {
        if (casts[i].ability !== 'citadel_ability_chrono_time_wall') continue;
        if (hero !== undefined) return;
        hero = casts[i].hero;
      }
      if (hero === undefined) return;
      const interval = demo.server.tickInterval;
      const walls = demo.getEntitiesByClassName('CCitadelBulletTimeWarp').filter((entity) =>
        entity.active && !((entity.getField<number>('m_fEffects') ?? 0) & EF_NODRAW) &&
        Math.round((entity.getField<number>('m_flCreateTime') ?? NaN) / interval) === demo.serverTick);
      if (walls.length !== 1) return;
      const entity = walls[0];
      const expires = entity.getField<number>('m_flExpireTime');
      const created = entity.getField<number>('m_flCreateTime')!;
      const rotation = entity.getField<ArrayLike<number>>(ROTATION);
      const mins = entity.getField<ArrayLike<number>>('m_Collision.m_vecMins');
      const maxs = entity.getField<ArrayLike<number>>('m_Collision.m_vecMaxs');
      const scale = entity.getField<number>('CBodyComponent.m_skeletonInstance.m_flScale') ?? 1;
      if (!rotation || !mins || !maxs || expires === undefined || !(expires > created) || !(scale > 0)) return;
      if (![0, 1, 2].every((i) => maxs[i] > 0 && mins[i] === -maxs[i])) return;
      const [x, y, z] = position(entity);
      const [pitch, yaw, roll] = Array.from(rotation);
      const end = tick + (expires - created) / interval;
      const depth = 2 * maxs[0] * scale, width = 2 * maxs[1] * scale, height = 2 * maxs[2] * scale;
      if (![x, y, z, pitch, yaw, roll, end, depth, width, height].every(Number.isFinite)) return;
      const wall = { tick, end, hero, x, y, z, pitch, yaw, roll, depth, width, height };
      timeWalls.push(wall);
      liveWalls.set(entity.handle, wall);
    };

    const projectileKey = (entity: Entity) => `${entity.handle}:${entity.getField('m_flCreateTime')}`;
    const sampleProjectiles = (n: number) => {
      const seen = new Set<string>();
      if (!projectileClasses.length) {
        projectileClasses = demo.getClasses().map((c) => c.name).filter((name) => name.includes('Projectile'));
      }
      for (const entity of projectileClasses.flatMap((name) => demo.getEntitiesByClassName(name))) {
        // Some ability and item class names contain "Projectile" but have no flight path.
        const point = position(entity);
        if (!point.every(Number.isFinite)) continue;
        const key = projectileKey(entity);
        let live = liveProjectiles.get(key);
        if (!live) {
          const team = toTeam(entity.getField('m_iTeamNum'));
          const radius = entity.getField<number>('m_flParticleRadius') ?? 0;
          live = { projectile: { team, radius: Number.isFinite(radius) ? radius : 0, start: n, pos: new Float32Array() }, pos: [] };
          liveProjectiles.set(key, live);
          projectiles.push(live.projectile);
          const id = entity.getField<number>('m_abilityID');
          if (id !== undefined) sourceIds.set(live.projectile, id);
          const owner = entity.getField<number>('m_hOwnerEntity');
          const hero = owner === undefined ? -1 : heroOfPawn(demo.getEntityByHandle(owner)?.index);
          if (hero >= 0 && tracks[hero].team === team) live.projectile.hero = hero;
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

    type ZiplineNode = { entity: Entity; team: Team };
    const captureNodes: ZiplineNode[] = [];
    const links: { span: Zipline; start: ZiplineNode; end: ZiplineNode }[] = [];
    let ziplineTeamId: number | undefined;
    const ziplineTeam = (start: ZiplineNode, end: ZiplineNode): Team => start.team === end.team ? start.team : -1;
    const sampleZiplines = () => {
      if (ziplines.length) {
        if (ziplineTeamId === undefined) return;
        let changed = false;
        for (const point of captureNodes) {
          const team = toTeam(point.entity.getFieldById(ziplineTeamId));
          if (team === point.team) continue;
          point.team = team;
          changed = true;
        }
        if (!changed) return;
        for (const { span, start, end } of links) {
          const team = ziplineTeam(start, end);
          if (team !== (span.states?.at(-1)?.team ?? span.team)) (span.states ??= []).push({ tick, team });
        }
        return;
      }
      captureNodes.length = 0;
      const nodes = new Map<number, ZiplineNode>();
      for (const entity of demo.getEntitiesByClassNameIterator('CCitadelZipLineNode')) {
        ziplineTeamId ??= entity.class.getFieldAccessor('m_iTeamNum')?.fieldPath.id;
        nodes.set(entity.handle, { entity, team: toTeam(entity.getField('m_iTeamNum')) });
      }
      for (const start of nodes.values()) {
        const node = start.entity;
        if (node.getField('m_bCapturable') !== false) captureNodes.push(start);
        const from = [0, 1, 2].map((axis) => coord(node, axis));
        const out = node.getField<number[]>('m_vTangentOut')!;
        for (let i = 0; ; i++) {
          const slot = String(i).padStart(4, '0');
          const handle = node.getField<number>(`m_vecConnections.${slot}`);
          if (handle === undefined) break;
          if (node.getField<number>(`m_vecConnectionDir.${slot}`) !== ZIPLINE_NEXT) continue;
          const end = nodes.get(handle);
          if (!end) continue;
          const next = end.entity;
          const to = [0, 1, 2].map((axis) => coord(next, axis));
          const into = next.getField<number[]>('m_vTangentIn')!;
          const span: Zipline = {
            team: ziplineTeam(start, end),
            curve: [...from, ...from.map((c, k) => c + out[k]), ...to.map((c, k) => c + into[k]), ...to],
          };
          ziplines.push(span);
          links.push({ span, start, end });
        }
      }
    };

    const sampleShops = () => {
      for (const entity of demo.getEntitiesByClassNameIterator('CCitadel_ShopProp')) {
        if (!entity.active || liveShops.has(entity.handle)) continue;
        const [x, y, z] = position(entity);
        if (![x, y, z].every(Number.isFinite)) continue;
        const shop: Shop = { team: toTeam(entity.getField('m_iTeamNum')), x, y, z, states: [] };
        shops.push(shop);
        liveShops.set(entity.handle, shop);
      }
      for (const [handle, shop] of liveShops) {
        const entity = demo.getEntityByHandle(handle);
        const open = !!entity?.active && entity.getField('m_bIsShopOpen') === true;
        if (shop.states.at(-1)?.open !== open) shop.states.push({ tick, open });
        if (!entity) liveShops.delete(handle);
      }
    };

    const pickups: Pickup[] = [];
    const mapSpawns: NonNullable<Replay['mapSpawns']> = {};
    const spawners = new Map<Pickup, Entity>();
    const drops = new Map<number, { frame?: number; point?: Pickup }>();
    const activeDrops = new Map<Pickup, Entity>();
    const breakables = new Set<number>();
    const wave = new Set<number>();
    let waveTime = -1;

    const samplePickups = (playing: boolean, now: number, serverTime: number) => {
      if (!playing) {
        for (const pickup of pickups) {
          const last = pickup.states.at(-1);
          if (last?.active || last?.next) pickup.states.push({ tick, active: false });
        }
        return;
      }
      if (!pickups.length) {
        for (const [name, kind] of PICKUP_SPAWNERS) {
          for (const entity of demo.getEntitiesByClassNameIterator(name)) {
            const [x, y, z] = position(entity);
            if (!entity.active || ![x, y, z].every(Number.isFinite)) continue;
            const pickup = { kind, x, y, z, states: [] };
            pickups.push(pickup);
            spawners.set(pickup, entity);
          }
        }
      }
      activeDrops.clear();
      for (const [name, kind] of PICKUP_DROPS) {
        for (const entity of demo.getEntitiesByClassNameIterator(name)) {
          const { shown, frame } = dropState(entity);
          if (!entity.active || !shown) continue;
          let drop = drops.get(entity.handle);
          if (!drop || frame !== drop.frame) {
            // Trooper heals and statue rewards share these classes, but spawn away from the fixed pads.
            const [x, y, z] = position(entity);
            const point = pickups.find(p => p.kind === kind && p.x === x && p.y === y && p.z === z);
            drops.set(entity.handle, drop = { frame, point });
          }
          if (drop.point) activeDrops.set(drop.point, entity);
        }
      }
      let newSnacks = 0, newBridges = 0;
      for (const pickup of pickups) {
        const entity = activeDrops.get(pickup);
        const active = !!entity;
        const last = pickup.states.at(-1);
        if (!last && !active) continue;
        let next: number | undefined;
        if (pickup.kind === 'bridge') {
          if (!last) newBridges++;
          // The pre-round deadline is stale. Use the updated server deadline only after the first real drop.
          const at = spawners.get(pickup)!.getField<number>('m_tNextDropTime');
          if (at && Number.isFinite(at) && at > serverTime) next = Math.round(now + at - serverTime);
        } else if (!last) newSnacks++;
        if (last?.active !== active || last?.next !== next || last?.handle !== entity?.handle) {
          const state: Pickup['states'][number] = { tick, active, next };
          if (entity) {
            state.handle = entity.handle;
            state.subclass = entity.getField<number>('m_nSubclassID');
          }
          pickup.states.push(state);
        }
      }

      if (newSnacks > 1) mapSpawns.snacks ??= Math.round(now);
      if (newBridges > 1) mapSpawns.bridge ??= Math.round(now);
      if (mapSpawns.tunnelCrates !== undefined) return;
      for (const entity of demo.getEntitiesByClassNameIterator('CCitadel_BreakableProp')) {
        if (breakables.has(entity.handle)) continue;
        breakables.add(entity.handle);
        const id = entity.getField<number>('m_nSubclassID');
        if (!id || !CRATE_TYPES.has(id)) continue;
        const second = Math.floor(now);
        if (second !== waveTime) {
          waveTime = second;
          wave.clear();
        }
        wave.add(id);
        if (wave.size !== CRATE_TYPES.size) continue;
        if (mapSpawns.bridge === second) mapSpawns.tunnelCrates = second;
        else mapSpawns.crates ??= second;
      }
    };

    const matchClock = () => {
      const rules = demo.getEntitiesByClassName('CCitadelGameRulesProxy')[0];
      if (!rules || !demo.server || demo.serverTick === null) return 0;
      if (!minimapBounds) {
        const min = rules.getField<ArrayLike<number>>('m_pGameRules.m_vMinimapMins');
        const max = rules.getField<ArrayLike<number>>('m_pGameRules.m_vMinimapMaxs');
        if (min && max && min[0] < max[0] && min[1] < max[1] && [min[0], min[1], max[0], max[1]].every(Number.isFinite)) {
          minimapBounds = { minX: min[0], maxX: max[0], minY: min[1], maxY: max[1] };
        }
      }
      const times = rules.getField<number[]>('m_pGameRules.m_vecNeutralCampNextSpawnTimes');
      if (times?.length) {
        if (!camps.length) {
          const points = rules.getField<number[][]>('m_pGameRules.m_vecNeutralCampTimerOrigins');
          const bosses = rules.getField<boolean[]>('m_pGameRules.m_vecNeutralCampTimerIsMidBoss');
          if (points?.length === times.length && points.every(p => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1]))) {
            points.forEach(([x, y], i) => camps.push({ x, y, boss: !!bosses?.[i], timers: [] }));
          }
        }
        for (let i = 0; i < camps.length; i++) {
          const at = times[i] > 0 && Number.isFinite(times[i]) ? times[i] : 0;
          const timers = camps[i].timers;
          if ((timers.at(-1)?.at ?? 0) !== at) timers.push({ tick: clock.length, at });
        }
      }
      const atUpdate = rules.getField<number>('m_pGameRules.m_flMatchClockAtLastUpdate') ?? 0;
      const playing = rules.getField('m_pGameRules.m_eGameState') === GAME_STATE_IN_PROGRESS;
      const running = playing && !rules.getField('m_pGameRules.m_bGamePaused');
      const updateTick = rules.getField<number>('m_pGameRules.m_nMatchClockUpdateTick') ?? demo.serverTick;
      const now = running ? atUpdate + (demo.serverTick - updateTick) * demo.server.tickInterval : atUpdate;
      if (running || !playing) samplePickups(playing, now, demo.serverTick * demo.server.tickInterval);
      return now;
    };

    /** Index into tracks of the hero whose pawn has this entity index, or -1 for anything else. */
    const heroOfPawn = (pawnIndex: number | undefined) => {
      const pawn = pawnIndex === undefined ? null : demo.getEntity(pawnIndex);
      if (pawn?.class.name !== 'CCitadelPlayerPawn') return -1;
      // m_hController is cleared while the hero is dead; the owner handle is not.
      const controller = demo.getEntityByHandle(pawn.getField<number>('m_hOwnerEntity')!);
      return controller ? tracks.indexOf(trackByController.get(controller.index)!) : -1;
    };

    const grenades = pulseGrenades(handle => {
      const source = demo.getEntityByHandle(handle);
      const owner = source?.getField<number>('m_hOwnerEntity');
      return owner === undefined ? -1 : heroOfPawn(demo.getEntityByHandle(owner)?.index);
    });
    const particles = particleLinks(tracks, (handle) => {
      const pawn = demo.getEntityByHandle(handle);
      return pawn?.active ? heroOfPawn(pawn.index) : -1;
    });

    const vacuumHero = (entity: Entity) => {
      const target = entity.getField<number>('m_hVacuumTarget');
      return target === undefined ? -1 : heroOfPawn(demo.getEntityByHandle(target)?.index);
    };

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
            const hero = vacuumHero(entity);
            if (hero >= 0) live.orb.vacuum = { tick: n, hero };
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
    const availableSlots: (number | undefined)[] = [];
    const loading = new Map<TrackBuilder, { handle: number; clip: number; start: number; end: number; pause: number }>();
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

      for (const team of demo.getEntitiesByClassNameIterator('CCitadelTeam')) {
        const side = toTeam(team.getField('m_iTeamNum'));
        if (side >= 0) availableSlots[side] = inventorySlots(team.getField('m_nFlexSlotsUnlocked'));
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
            stamina: staminaTrack(),
            motion: new Array(n * 4).fill(0),
            stridePhase: new Array(n).fill(0),
            health: new Array(n).fill(0),
            maxHealth: new Array(n).fill(0),
            souls: new Array(n).fill(0),
            unlocked: new Array(n).fill(0),
            knownSlots: 0,
            signatures: [],
            primaryHandles: [],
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
          onHero?.(heroId);
        }
        const pawn = demo.getEntityByHandle(controller.getField<number>('m_hHeroPawn')!);
        if (!pawn) {
          for (const slot of track.signatures) if (slot) recordUpgrade(slot, controller, tick);
          recordUltimate(track.ultimate, controller, undefined, tick, now, interval);
          continue;
        }
        const mask = pawn.getField<bigint>('CBodyComponent.m_skeletonInstance.m_modelState.m_MeshGroupMask');
        if (typeof mask === 'bigint' && mask !== track.meshGroups.at(-1)?.mask) {
          track.meshGroups.push({ tick: n, mask });
        }
        const eye = pawn.getField<ArrayLike<number>>('m_angEyeAngles');
        const alive = controller.getField('m_PlayerDataGlobal.m_bAlive');
        if (!alive && track.health[n - 1] && demo.server) clearCamera(track.camera, n, demo.server.tickRate);
        track.pos.push(coord(pawn, 0), coord(pawn, 1), coord(pawn, 2));
        track.ang.push(eye?.[0] ?? 0, eye?.[1] ?? 0);
        const camera = pawn.getField<ArrayLike<number>>('m_angClientCamera');
        const height = pawn.getField<number>('m_vecViewOffset.m_vecZ') ?? 0;
        track.view.push(camera?.[0] ?? eye?.[0] ?? 0, camera?.[1] ?? eye?.[1] ?? 0,
          height > 0 && height < 256 ? height : track.view.at(-1) || 64);
        const yaw = pawn.getField<number[]>(ROTATION)?.[1] ?? eye?.[1] ?? 0;
        const radians = yaw * Math.PI / 180;
        const dt = demo.server?.tickInterval ?? 1 / 64;
        const vx = pawn.getField<number>('m_vecVelocity.m_vecX') ?? (n ? (track.pos[n * 3] - track.pos[n * 3 - 3]) / dt : 0);
        const vy = pawn.getField<number>('m_vecVelocity.m_vecY') ?? (n ? (track.pos[n * 3 + 1] - track.pos[n * 3 - 2]) / dt : 0);
        const speed = Math.hypot(vx, vy);
        const stride = alive && track.health[n - 1] ? track.motion[n * 4 - 1] + dt * Math.min(speed / 300, 2.3) : 0;
        track.motion.push(yaw, vx * Math.cos(radians) + vy * Math.sin(radians), vy * Math.cos(radians) - vx * Math.sin(radians), stride);
        track.health.push(alive ? (controller.getField<number>('m_PlayerDataGlobal.m_iHealth') ?? 0) : 0);
        track.stamina.record(pawn, n, now, interval);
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
        let deferred = 0;
        for (const handle of pawn.getField<number[]>('m_CCitadelAbilityComponent.m_vecAbilities') ?? []) {
          const ability = demo.getEntityByHandle(handle);
          if (!ability) continue;
          if (ability.class.name === 'CCitadel_Ability_Jump' && track.health[n] && !(moves & (ON_GROUND | ZIPLINE | MANTLE))
            && track.airJump(ability, n)) track.airJumps.push(n);
          const { slot, rank } = abilityState(ability);
          if (slot === 42 && findWeapon) weapon = ability;
          if (slot === 6) ultimate = ability;
          const signature = slot !== undefined && slot >= 0 && slot <= 7;
          if (signature || activeItemSlot(slot) || (slot === 30 && ability.class.name === 'CCitadel_Ability_ZipLine_Boost')) {
            recordCooldown(track.cooldowns, ability, n, now, dt);
          }
          if (signature) {
            if (alive && ability.class.name === 'CCitadel_Ability_Shiv_Defer_Damage') {
              const amount = ability.getField<number>('m_flTotalPendingDamage');
              if (amount && Number.isFinite(amount) && amount > 0) deferred = amount;
            }
            if (slot % 2 === 0) {
              const index = slot / 2;
              recordSignature(track, index, ability, tick, now, interval);
              if (rank !== undefined) {
                const bit = 1 << index;
                track.knownSlots |= bit;
                if (rank & 0x10000) unlocked |= bit;
              }
              const primary = track.signatures[index];
              if (primary) {
                let info = rank;
                if (track.primaryHandles[index] !== handle) {
                  const base = demo.getEntityByHandle(track.primaryHandles[index]);
                  info = base?.active && base.getField('m_nSubclassID') === primary.id
                    ? base.getField<number>('m_nUpgradeInfo') : undefined;
                }
                recordUpgrade(primary, controller, tick, info);
              }
            }
            const field = ability.class.name === 'CCitadel_Werewolf_Transformation' ? 'm_bIsTransformed'
              : ability.class.name === 'CCitadel_Ability_Priest_WeaponSwap' ? 'm_bToggleState' : undefined;
            if (field) {
              const active = !!ability.getField(field);
              if (active !== (track.alternateForm.at(-1)?.active ?? false)) {
                track.alternateForm.push({ tick: n, active });
              }
            }
          }
        }
        if (deferred !== (track.deferredDamage?.at(-1)?.amount ?? 0)) {
          (track.deferredDamage ??= []).push({ tick: n, amount: deferred });
        }
        recordUltimate(track.ultimate, controller, ultimate, tick, now, interval);
        track.unlocked.push(unlocked);
        if (windup?.getField('m_bInCastDelay')) moves |= WINDUP;
        if (channel?.getField('m_bChanneling')) moves |= CHANNEL;
        const clip = weapon?.getField<number>('m_iClip') ?? NaN;
        track.stats.record(controller, n, clip, weapon?.getField<number>('m_flAmmoFrac'),
          pawn.getField('m_nSpentCurrencies.0001'), availableSlots[track.team]);
        track.ammo.push(alive && Number.isInteger(clip) && clip >= 0 && clip <= 32767 ? clip : -1);
        if (alive && weapon?.getField('m_bInReload')) {
          moves |= RELOAD;
          const start = weapon.getField<number>('m_flLastReloadStartTime') ?? NaN;
          const end = weapon.getField<number>('m_flNextAttackDelayEndTime') ?? 0;
          const pause = weapon.getField<number>('m_flAttackDelayPauseEndTime') ?? 0;
          const previous = loading.get(track);
          const continuing = previous?.handle === weapon.handle;
          if (continuing && clip > previous.clip && start > previous.start) moves |= RELOAD_STEP;
          // Loading a shell restarts the step clock, but the attack deadline covers the entire magazine.
          if (!continuing || end !== previous.end || pause !== previous.pause) {
            const last = continuing ? track.reloads?.at(-1) : undefined;
            const duration = last ? last.duration : (end - start) / dt;
            const ready = n + (end - now) / dt;
            // A stun can extend the attack lockout without undoing rounds already loaded.
            const remaining = last ? Math.max(0, last.ready - Math.max(n, last.resume)) : duration;
            const paused = last && pause > now ? n + (pause - now) / dt : n;
            const resume = Math.max(paused, ready - remaining);
            const valid = duration > 0 && Number.isFinite(duration + ready + resume);
            (track.reloads ??= []).push({ tick: n, ready: valid ? ready : n, duration: valid ? duration : 0, resume: valid ? resume : n });
          }
          loading.set(track, { handle: weapon.handle, clip, start, end, pause });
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
        if (track.deferredDamage?.at(-1)?.amount) track.deferredDamage.push({ tick: n, amount: 0 });
        track.souls.push(n ? track.souls[n - 1] : 0);
        track.balance?.push(track.balance.at(-1) ?? 0);
        track.unlocked.push(track.unlocked.at(-1) ?? 0);
        track.ammo.push(-1);
        track.moves.push(ON_GROUND);
        loading.delete(track);
      }

      sampleUnits(n);
      sampleProjectiles(n);
      grenades.sample(n, demo.server?.tickRate ?? 64);
      sampleSoulOrbs(n);
      sampleZiplines();

      for (const className in OBJECTIVE_KINDS) {
        for (const entity of demo.getEntitiesByClassNameIterator(className)) {
          if (!entity.active || liveObjectives.has(entity.handle) || !(entity.getField<number>('m_iHealth')! > 0) ||
            !(entity.getField<number>('m_iMaxHealth')! > 1) || entity.getField('m_lifeState') || entity.getField('m_bDestroyed')) continue;
          const [x, y, z] = position(entity);
          if (![x, y, z].every(Number.isFinite)) continue;
          const { target } = trackTarget(entity);
          target.handle = entity.handle;
          const objective: Objective = {
            kind: OBJECTIVE_KINDS[className],
            target, npc: target.npc, team: target.team, x, y, z,
            yaw: entity.getField<number[]>(ROTATION)?.[1] ?? 0,
            spawnTick: tick,
            destroyedTick: null,
          };
          liveObjectives.set(entity.handle, objective);
          objectives.push(objective);
        }
      }
      for (const core of demo.getEntitiesByClassNameIterator('CNPC_Boss_Tier3Core')) {
        const owner = core.getField<number>('m_hOwnerEntity');
        const patron = owner === undefined ? undefined : liveObjectives.get(owner);
        if (!core.active || patron?.kind !== 'Patron' || patron.core) continue;
        const [x, y, z] = position(core);
        const height = core.getField<ArrayLike<number>>('m_Collision.m_vecMaxs')?.[2];
        if (height && height > 0 && [x, y, z, height].every(Number.isFinite)) patron.core = { tick, x, y, z, height };
      }
    };

    // Player slots start at zero, controller indices at one.
    const heroOfSlot = (slot: number) => tracks.indexOf(trackByController.get(slot + 1)!);
    const transactions = itemTransactions();
    const pickupEffects = pickupModifiers();
    const recordInvestment = shopInvestments();
    const modifiers = modifierEffects();
    parser.registerPostInterceptor(InterceptorStage.STRING_TABLE, (_packet, _message, events) => {
      for (const event of events) {
        if (event.table.type !== StringTableType.ACTIVE_MODIFIERS) continue;
        for (const entry of event.entries) {
          const modifier = entry.value as CModifierTableEntry | null;
          if (!modifier) continue;
          const hero = heroOfPawn(demo.getEntityByHandle(modifier.parent)?.index);
          recordInvestment(tick, modifier, tracks[hero]?.stats);
          pickupEffects.record(tick, hero, modifier, entry.id);
          const caster = modifier.caster === modifier.parent ? hero : heroOfPawn(demo.getEntityByHandle(modifier.caster)?.index);
          modifiers.record(tick, hero, modifier, entry.id, caster);
        }
      }
    });

    parser.registerPostInterceptor(InterceptorStage.MESSAGE_PACKET, (_demoPacket, messagePacket) => {
      if (messagePacket.is(MessagePacketType.USER_MESSAGE_PARTICLE_MANAGER)) {
        particles.record(messagePacket.data, tick);
        grenades.record(messagePacket.data);
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_CAMERA_CONTROLLER)) {
        const op = messagePacket.data;
        const pawn = demo.getEntityByHandle(op.targetPawn);
        const track = tracks[heroOfPawn(pawn?.index)];
        if (track && demo.server) recordCamera(track.camera, op, tick, demo.server.tickRate);
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_HERO_KILLED)) {
        const { entindexVictim, entindexScorer, entindexAttacker, entindexAssisters,
          killerAbilityId, killfeedGold, firstBlood } = messagePacket.data;
        const victim = heroOfPawn(entindexVictim);
        if (victim < 0) return;
        const killer = heroOfPawn(entindexScorer >= 0 ? entindexScorer : entindexAttacker);
        const assisters = [...new Set(entindexAssisters.map(heroOfPawn))]
          .filter(hero => hero >= 0 && hero !== killer && hero !== victim);
        const kill: Kill = { tick, victim, killer, assisters };
        if (firstBlood) kill.firstBlood = true;
        if (killfeedGold > 0) kill.gold = killfeedGold;
        if (killerAbilityId) sourceIds.set(kill, killerAbilityId);
        kills.push(kill);
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_ITEM_PURCHASE_NOTIFICATION)) {
        transactions.notice(tick, messagePacket.data);
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_ABILITY_CHANGED)) {
        transactions.change(tick, messagePacket.data);
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_CURRENCY_CHANGED)) {
        transactions.currency(tick, messagePacket.data);
        const { userid, currencyType, currencySource, delta, victim, victimPos } = messagePacket.data;
        if (currencyType !== 0 || !(delta > 0) || !victim || !victimPos) return;
        const { x, y, z } = victimPos;
        if (![x, y, z].every(Number.isFinite)) return;
        const hero = heroOfSlot(userid);
        if (hero < 0) return;
        const award: SoulAward = { tick, hero, handle: victim, amount: delta, x, y, z };
        const source = demo.getEntityByHandle(victim);
        if (source && SOUL_CLASSES.includes(source.class.name)) {
          award.pickup = source.class.name === 'CItemXP' ? 'orb' : 'ground';
          // A pooled handle can already belong to a new drop by the end of this tick.
          const collector = award.pickup === 'ground' ? vacuumHero(source) : -1;
          if (collector >= 0) award.collector = collector;
        }
        if (currencySource === SOUL_DENY_SOURCE) award.denied = true;
        soulAwards.push(award);
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_TRIGGER_DAMAGE_FLASH)) {
        const { flashType, flashValue, entindexFlashAttacker, entindexFlashVictim } = messagePacket.data;
        if (flashType !== HEAL_FLASH || !(flashValue > 0)) return;
        const from = heroOfPawn(entindexFlashAttacker);
        const to = heroOfPawn(entindexFlashVictim);
        if (from >= 0 && to >= 0) heals.push({ tick, from, to, amount: flashValue });
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_DAMAGE)) {
        const { entindexAttacker, entindexVictim, damage, abilityId, citadelType, origin } = messagePacket.data;
        const { entindexInflictor, damageDirection, damageAbsorbed, victimShieldNew, victimShieldMax } = messagePacket.data;
        const attacker = heroOfPawn(entindexAttacker);
        const victim = heroOfPawn(entindexVictim);
        const periodic = periodicAbility(abilityId, messagePacket.data.type, citadelType);
        const sourceYaw = victim >= 0 && victim !== attacker && damageDirection && (damage > 0 || damageAbsorbed > 0)
          ? incomingYaw(demo.getEntity(entindexInflictor), demo.getEntity(entindexVictim), damageDirection) : undefined;
        // Even a fully absorbed damage tick can confirm a status on this recipient.
        if (attacker >= 0 && victim >= 0) particles.damage(tick, attacker, victim, abilityId);
        if (victim >= 0 && damage > 0) {
          const { attackerClass, attackerSubclass, preDamage } = messagePacket.data;
          const kind = NPC_KINDS[attackerClass] ?? 'Other';
          const event: IncomingDamage = { tick, victim, attacker, damage, kind };
          if (periodic) event.periodicAbility = periodic;
          if (sourceYaw !== undefined) event.sourceYaw = sourceYaw;
          if (!damageAbsorbed && preDamage > 0 && Number.isFinite(preDamage)) event.preDamage = preDamage;
          if (kind === 'Trooper' && attackerSubclass === MEDIC_SUBCLASS) event.kind = 'Medic trooper';
          if (kind === 'Neutral' && attackerSubclass === SINNERS_SUBCLASS) event.kind = 'Sinner’s Sacrifice';
          const npc = NPC_ICONS.get(attackerSubclass);
          if (npc) event.npc = npc;
          incoming.push(event);
          incomingIds.push(abilityId ?? 0);
        }
        let localOrigin = origin && [origin.x, origin.y, origin.z].every(Number.isFinite) ? origin : undefined;
        const impact = citadelType === 1 && abilityId && localOrigin
          ? { weapon: abilityId, x: localOrigin.x, y: localOrigin.y, z: localOrigin.z } : undefined;
        let projectilePulse = false;
        if (localOrigin && abilityId === LIGHTNING_BALL) {
          const ball = demo.getEntity(entindexInflictor);
          const owner = demo.getEntity(entindexAttacker);
          if (owner && ball?.active && ball.class.name === 'CCitadelProjectile' && ball.getField('m_abilityID') === abilityId &&
            ball.getField('m_hOwnerEntity') === owner.handle) {
            // The final pulse can precede entity deletion within this same tick.
            const projectile = liveProjectiles.get(projectileKey(ball))?.projectile;
            const from = position(ball);
            if (projectile && from.every(Number.isFinite)) {
              projectilePulse = true;
              (projectile.pulses ??= []).push({
                tick, from, to: [localOrigin.x, localOrigin.y, localOrigin.z],
                damage: damage > 0 ? damage : 0,
                absorbed: damageAbsorbed > 0 && Number.isFinite(damageAbsorbed) ? damageAbsorbed : 0,
              });
            }
          }
        }
        if (victim >= 0 && damageAbsorbed > 0 && Number.isFinite(damageAbsorbed)) {
          const event: Absorption = { tick, victim, attacker, amount: damageAbsorbed, damage: damage > 0 ? damage : 0 };
          if (sourceYaw !== undefined) event.sourceYaw = sourceYaw;
          if (periodic) event.periodicAbility = periodic;
          if (victimShieldMax > 0 && victimShieldNew >= 0 && victimShieldNew <= victimShieldMax) {
            event.shield = victimShieldNew;
            event.shieldMax = victimShieldMax;
          }
          if (impact) event.impact = impact;
          absorptions.push(event);
        }
        const sentry = citadelType === 2 && abilityId === SENTRY_ABILITY;
        if (localOrigin && (sentry || (attacker < 0 && citadelType === 1 && !abilityId))) {
          const source = demo.getEntity(sentry ? entindexInflictor : entindexAttacker);
          const target = demo.getEntity(entindexVictim);
          if (source && target && (!sentry || source.class.name === 'CNPC_ShieldedSentry')) {
            recordNpcImpact(shots, source.handle, tick, demo.server?.tickRate ?? 64, localOrigin, position(target));
          }
        }
        if (attacker < 0 || attacker === victim) return;
        const unit = victim < 0 ? demo.getEntity(entindexVictim) : undefined;
        if (unit?.class.name === 'CItemXP') {
          const handle = unit.handle;
          if (impact) orbHits.push({ tick, attacker, handle, impact });
          else if (unit.active && citadelType === 3 && abilityId) {
            const [x, y, z] = position(unit);
            if ([x, y, z].every(Number.isFinite)) orbHits.push({ tick, attacker, handle, melee: true, abilityId, x, y, z });
          }
          return;
        }
        if (!(damage > 0) || (victim < 0 && (!unit || !Object.hasOwn(UNIT_KINDS, unit.class.name)))) return;
        // Owners remove their own summons with a damage packet, including overkill on expired turrets.
        if (unit && (unit.class.name === 'CNPC_ChessPiece' || unit.class.name === 'CNPC_ShieldedSentry')) {
          const team = toTeam(unit.getField('m_iTeamNum'));
          if (team >= 0 && team === tracks[attacker].team) return;
        }
        // An ability can deal damage on the same tick as a bullet.
        const target = unit ? `u${unit.handle}` : victim;
        const key = `${attacker}:${target}:${citadelType}:${abilityId}`;
        const previous = lastHit.get(key);
        const crit = messagePacket.data.critDamage > 0;
        if (previous?.tick === tick) {
          previous.damage += damage;
          if (!periodic && previous.periodicAbility) delete previous.periodicAbility;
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
          const projectile = !periodic && citadelType === 2 && PROJECTILE_IMPACTS.get(abilityId);
          if (projectile) {
            const source = demo.getEntity(entindexInflictor)?.class.name;
            if (sentry ? source === 'CNPC_ShieldedSentry' : source?.includes('Projectile')) hit.projectileAbility = projectile;
          }
          hits.push(hit);
        }
        if (crit) hit.crit = true;
        if (projectilePulse) hit.projectilePulse = true;
        if (periodic) hit.periodicAbility = periodic;
        if (impact && localOrigin) hit.impact = impact;
        if (citadelType === 3) meleeDamage.set(hit, abilityId);
        lastHit.set(key, hit);
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_IMPORTANT_ABILITY_USED)) {
        const { caster, abilityName } = messagePacket.data;
        const pawn = demo.getEntityByHandle(caster);
        const hero = pawn ? heroOfPawn(pawn.index) : -1;
        if (hero >= 0 && abilityName) casts.push({ tick, hero, ability: abilityName });
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_PARTICIPANT_START_SOUND_EVENT)) {
        const { event, playerSlots } = messagePacket.data;
        if (event?.soundeventHash !== SHIELD_CONTACT) return;
        const victim = heroOfPawn(event.sourceEntityIndex);
        for (const slot of playerSlots) {
          const controller = demo.getEntity(slot + 1);
          if (controller?.class.name !== 'CCitadelPlayerController') continue;
          const pawn = controller.getField<number>('m_hHeroPawn');
          if (pawn === undefined) continue;
          const hero = heroOfPawn(demo.getEntityByHandle(pawn)?.index);
          recordShieldContact(tick, victim, hero, absorptions, shieldContacts);
        }
      } else if (messagePacket.is(MessagePacketType.GE_SOS_START_SOUND_EVENT)) {
        const { sourceEntityIndex, soundeventHash } = messagePacket.data;
        const cue = movementSound(tick, heroOfPawn(sourceEntityIndex), soundeventHash);
        if (cue) movementSounds.push(cue);
        else if (sourceEntityIndex !== undefined) {
          trooperMeleeSound(tick, soundeventHash, demo.getEntity(sourceEntityIndex), trooperMeleeSounds, coord);
        }
      } else if (messagePacket.is(MessagePacketType.GE_FIRE_BULLETS)) {
        const { shooterEntity, origin, angles, weaponSubclassId, maxRange } = messagePacket.data;
        if (shooterEntity === undefined || !origin || !angles ||
          ![origin.x, origin.y, origin.z, angles.x, angles.y].every(Number.isFinite)) return;
        const hero = heroOfPawn(shooterEntity);
        const shooter = hero < 0 ? demo.getEntity(shooterEntity) : null;
        const kind = shooter?.class.name;
        if (hero < 0 && (!shooter?.active || (kind !== 'CNPC_Trooper' && kind !== 'CNPC_TrooperNeutral' &&
          kind !== 'CNPC_ShieldedSentry' && kind !== 'CNPC_BaseDefenseSentry'))) return;
        const team = hero >= 0 ? tracks[hero].team : toTeam(shooter!.getField('m_iTeamNum'));
        const shot: Shot = { tick, hero, team, weapon: weaponSubclassId,
          x: origin.x, y: origin.y, z: origin.z, pitch: angles.x, yaw: angles.y };
        if (Number.isFinite(maxRange) && maxRange > 0) shot.maxRange = maxRange;
        if (shooter) {
          if (kind === 'CNPC_Trooper') shot.trooper = shooter.handle;
          else shot.npcHandle = shooter.handle;
        }
        shots.push(shot);
        grenades.fire(shot);
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_BOSS_KILLED)) {
        const objective = liveObjectives.get(messagePacket.data.entityKilled);
        // The Patron also sends this at 1 HP while changing phases. Its death comes with game over.
        if (objective && objective.kind !== 'Patron') objective.destroyedTick = tick;
      }
    });

    parser.registerPreInterceptor(InterceptorStage.DEMO_PACKET, (demoPacket) => {
      // Signon packets carry tick -1.
      if (demoPacket.tick >= 0) tick = demoPacket.tick;
    });

    parser.registerPostInterceptor(InterceptorStage.DEMO_PACKET, () => {
      while (clock.length <= tick) sample();
      sampleTimeWalls();
      sampleShops();
      for (const name of NEUTRAL_CLASSES) {
        for (const unit of demo.getEntitiesByClassNameIterator(name)) {
          if (unit.active && !liveTargets.has(unit.handle)) trackTarget(unit);
        }
      }
      // Damage messages precede the target's health correction in the same tick.
      for (const [handle, { target, lastHit }] of liveTargets) {
        const persistent = target.handle !== undefined;
        if (!persistent && tick - lastHit >= (demo.server?.tickRate ?? 64)) {
          liveTargets.delete(handle);
          continue;
        }
        const unit = demo.getEntityByHandle(handle);
        const prev = target.states.at(-1);
        const { life, health = 0, maxHealth = 0 } = unit ? vitals(unit) : {};
        const objective = liveObjectives.get(handle);
        const dead = health <= 0 || life || (objective?.kind === 'Shrine' && unit?.getField('m_bDestroyed'));
        if (!unit?.active || dead || maxHealth <= 1 || objective?.destroyedTick != null) {
          if (objective) {
            if (unit?.active && dead) objective.destroyedTick ??= tick;
            liveObjectives.delete(handle);
          }
          if (prev) target.states.push({ ...prev, tick, health: 0 });
          if (persistent) target.until = tick;
          liveTargets.delete(handle);
          continue;
        }
        if (objective) updateObjective(objective, unit);
        const changed = !prev || prev.health !== health || prev.maxHealth !== maxHealth || (persistent && tick === lastHit);
        if (!changed && (!persistent || objective)) continue;
        const [x, y, z] = position(unit);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        if (!prev && persistent && !objective) neutrals.push(target);
        if (changed || x !== prev.x || y !== prev.y || z !== prev.z) {
          if (prev?.tick === tick) target.states.pop();
          target.states.push({ tick, health, maxHealth, x, y, z });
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
        if (isGun(name)) event.kind = 'Gun damage';
        else if (MELEE_ABILITY.test(name)) event.kind = 'Melee';
        else if (/^(citadel_)?(ability|upgrade)_/.test(name) || signatureIds[event.attacker]?.has(id)) {
          event.kind = 'Ability';
          event.ability = name;
        }
      }
      // The melee damage category also contains ability and item damage.
      for (const [hit, id] of meleeDamage) {
        if (MELEE_ABILITY.test(abilityNames.get(id) ?? '')) hit.melee = true;
      }
      for (const [source, id] of sourceIds) source.ability = abilityNames.get(id) || undefined;

      const portraits = [...trackByController].sort(([i, a], [j, b]) => a.lane - b.lane || i - j);
      const nextSlot = [0, 0];
      for (const [, hero] of portraits) hero.slot = nextSlot[hero.team]++;

      const match = demo.getEntitiesByClassName('CCitadelGameRulesProxy')[0]?.getField<bigint>('m_pGameRules.m_unMatchID');
      return {
        matchId: match && match > 0n ? match.toString() : undefined,
        tickRate: demo.server.tickRate,
        ticksPerSample: 1,
        sampleCount: clock.length,
        clock: new Float32Array(clock),
        heroes: tracks.map(({ lane, knownSlots, primaryHandles, airJump, ...track }) => ({
          ...track,
          stats: track.stats.finish(abilityNames),
          stamina: track.stamina.finish(track),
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
        absorptions,
        heals,
        unitHits,
        neutrals,
        camps,
        shops,
        transactions: transactions.finish(abilityNames, heroOfSlot),
        pickups,
        pulseFields: grenades.fields,
        modifiers: modifiers.finish(clock.length),
        statGains: pickupEffects.finish(pickups, clock.length, demo.server.tickRate, tracks),
        mapSpawns,
        minimapBounds,
        orbHits: orbHits.filter(hit => !hit.melee || MELEE_ABILITY.test(abilityNames.get(hit.abilityId) ?? '')),
        soulAwards,
        soulOrbs,
        incoming,
        casts,
        objectives,
        ziplines,
        shots,
        movementSounds,
        trooperMeleeSounds,
        shieldContacts,
        unitStride: 1,
        units,
        projectiles: projectiles.filter((projectile) => projectile.pos.length),
        timeWalls,
        ...particles.finish(tick + 1),
      };
    } finally {
      await parser.dispose();
    }
  },
};
