import { DemoPacketType, InterceptorStage, Logger, MessagePacketType, Parser, ParserConfiguration, StringTableType } from '@deademx/deadlock';
import type { CModifierTableEntry, CUserMsg_ParticleManager } from '@deademx/deadlock/proto';
import type { Entity } from '@deademx/deadlock';

import bodies from './bodies.json' with { type: 'json' };
import { field, revision, side, untilUpdate } from './fastFields.ts';
import { appearance, drawable, followFigure, puffOf } from './figures.ts';
import { FIGURE_PACE } from './layers.ts';
import { abilityId, abilityIndex, isAltGun, isGun } from './ability.ts';
import { crouchEase } from './crouch.ts';
import { HERO_NAMES } from './heroNames.ts';
import { heroStats, inventorySlots, shopInvestments } from './heroStats.ts';
import { itemTransactions } from './transactions.ts';
import { effectRecorder, HYPER_BEAM, SIDE, UNIT_BEAMS, WALKER_BEAM } from './effects.ts';
import { modifierEffects } from './modifierEffects.ts';
import { recordNpcImpact } from './npcShots.ts';
import { particleLinks } from './particles.ts';
import { pullWay, type Pull } from './pull.ts';
import { pulseGrenades } from './pulseGrenade.ts';
import { pickupModifiers } from './pickupModifiers.ts';
import modifierParticles from './modifierParticles.json' with { type: 'json' };
import pickupParticles from './pickupParticles.json' with { type: 'json' };
import { playerState, recordPlayer } from './playerState.ts';
import unitIcons from './unitIcons.json' with { type: 'json' };
import unitStatus from './unitStatus.json' with { type: 'json' };
import { TELEPORT_SPEED } from './sample.ts';
import { clearCamera, recordCamera } from './zoom.ts';
import { movementSound, recordShieldContact, SHIELD_CONTACT, trooperMeleeSound } from './soundEvents.ts';
import { recordedStride } from './stride.ts';
import { recipeRecorder, topologyList } from './recipe.ts';
import { staminaEffects, staminaTrack } from './stamina.ts';
import { bodyStances } from './stances.ts';
import { alignTurns } from './turns.ts';
import { CHANNEL, DASH, DUCKED, LIGHT_MELEE, MANTLE, MELEE, MELEE_LUNGE, MELEE_WINDUP, ON_GROUND, PARRY, RELOAD, RELOAD_STEP, SLIDE, SPRINT, WINDUP, ZIPLINE } from './types.ts';
import type { Absorption, BossKill, CameraTrack, Camp, Cast, ChargeState, Cooldown, DamageType, Figure, Heal, Hit, IncomingDamage, Kill, MovementSound, Objective, ObjectiveKind, OrbHit, Pickup, Projectile, Prop, ReloadState, Replay, ReplayParser, ShieldContact, Shop, Shot, Signature, SoulAward, SoulBag, SoulOrb, Team, TimeWall, TrooperMeleeSound, UltimateState, Unit, UnitHit, UnitTarget, Zipline } from './types.ts';

// A trooper moving further than this between its samples was reused for a new trooper.
const UNIT_JUMP = 1500;

const bySubclass = (particles: Record<string, string>) => new Map(Object.entries(particles).map(([subclass, particle]) => [Number(subclass), BigInt(particle)]));
/** What slides raise, by the ability, or by a modifier that has a say in it. */
const SLIDE_PARTICLES = bySubclass(modifierParticles.slides);
/** Effects that the game attaches to whatever has a modifier, and those it strings from the caster to it. */
const MODIFIER_PARTICLES = bySubclass(modifierParticles.attached);
const MODIFIER_LINKS = bySubclass(modifierParticles.links);
const MEDIC_DROPS = new Set(['amber', 'sapphire'].map(team => abilityId('medic_trooper_aoe_health_pickup_' + team)));
/** The effects of pickups for the side they belong to and, if it sees another, the other side, with the control points that the game's code sets. */
const PICKUP_PARTICLES = new Map(Object.entries<{ ours: string; theirs?: string; color?: number[]; size?: number; icon?: number; claim?: string; pull?: Pull }>(pickupParticles)
  .map(([subclass, { ours, theirs, color, size, icon, claim, pull }]) => {
    const id = Number(subclass);
    // Medic drops use their own colors and multiply size and visibility by control point 2.
    const points = MEDIC_DROPS.has(id) ? [[2, 1, 1, 0]] : color ? [[1, size!, icon!, 0], [60, ...color]] : [];
    return [id, { claim, pull, sides: theirs ? [BigInt(ours), BigInt(theirs)] : [BigInt(ours)], points }];
  }));
/** Those that change how all of it looks, and which goes before which. */
const MODIFIER_STATUSES = new Map(Object.entries(modifierParticles.statuses).map(([subclass, [particle, priority]]) => [Number(subclass), { particle: BigInt(particle), priority: Number(priority) }]));

const GAME_STATE_IN_PROGRESS = 7;
const HEAL_FLASH = 2;
/** Bit of flashFlags that keeps the body from flashing. */
const HIDDEN_FLASH = 1;
const FLASH_KINDS = 7;
const DEFERRED_DAMAGE = 1n << 25n;
// The context of Ivy's camera commands for Stone Form.
const STONE_FORM_CAMERA = 2603156478;

// Parser-only phase, discarded when movement flags are packed into 16 bits.
// The modifier that tells clients the size of a hero's shields and what is left of them.
const SHIELD_MODIFIER = 4267845006;
const ZIPLINE_APPROACH = 1 << 16;
const ZIPLINE_LATCHED = 1 << 17;

const MOVEMENT: Record<string, (entity: Entity, now: number) => number> = {
  CCitadel_Ability_ZipLine: untilUpdate((a) => {
    // The start timestamp also covers the approach and latch before the rider reaches the cable.
    const state = a.getField<number>('m_eAttachState');
    if (state === 1) return ZIPLINE_APPROACH;
    if (state === 2) return ZIPLINE_APPROACH | ZIPLINE_LATCHED;
    if (state !== undefined) return state === 3 ? ZIPLINE : 0;
    return a.getField<number>('m_flTimeStartZipping')! > a.getField<number>('m_flTimeStopZipping')! ? ZIPLINE : 0;
  }),
  CCitadel_Ability_Tengu_AirLift: (a) => a.getField('m_eFlightState') ? CHANNEL : 0,
  CCitadel_Ability_Mirage_Teleport: (a, now) => (a.getField<number>('m_tTeleportCompletedTime') ?? 0) > now ? CHANNEL : 0,
  CCitadel_Ability_Sprint: untilUpdate((a) => a.getField('m_bSprinting') ? SPRINT : 0),
  CCitadel_Ability_Slide: (a) => isSliding(a) ? SLIDE : 0,
  CCitadel_Ability_HoldMelee: untilUpdate((a) => {
    const state = a.getField<number>('m_eCurrentAttackState');
    if (state === 1) return MELEE_WINDUP;
    if (state === 2 || state === 3) return MELEE_LUNGE;
    if (state === 4 || a.getField('m_bUsingThisMelee')) return a.getField('m_eCurrentAttackType') === 1 ? MELEE | LIGHT_MELEE : MELEE;
    return 0;
  }),
  CCitadel_Ability_MeleeParry: (a, now) => recent(parriedAt(a), now, 0.4) ? PARRY : 0,
  CCitadel_Ability_Mantle: (a, now) => recent(mantledAt(a), now, 0.45) ? MANTLE : 0,
  CCitadel_Ability_Dash: dashMovement,
};

const dashTimes = untilUpdate((a) => ({
  ground: a.getField<number>('m_GroundDashExecuteTime') ?? 0,
  cancel: a.getField<number>('m_GroundDashCancelExecuteTime') ?? 0,
  last: a.getField<number>('m_nLastGroundDashTick'),
  air: a.getField<number>('m_flAirDashCastTime') ?? 0,
  drag: a.getField<number>('m_flAirDashDragStartTime') ?? 0,
}));

export function dashMovement(a: Entity, now: number) {
  const { ground, cancel, last, air, drag } = dashTimes(a);
  // The tick is negative while rolling. Bound stale state and keep the fallback for missing ticks.
  const rolling = last === undefined ? now - ground < 0.5 : last < 0 && now - ground < 0.85;
  if (ground > cancel && now >= ground && rolling) return DASH;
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
    const following = sample === last + 1 && ability.handle === handle && wallJumps !== undefined && walls !== undefined;
    const kicked = following && wallJumps > walls!;
    const launched = following && wallJumps === walls &&
      count !== undefined && executed !== undefined && count > executed &&
      jumps !== undefined && air !== undefined && jumps > air;
    last = sample;
    handle = ability.handle;
    executed = count;
    air = jumps;
    walls = wallJumps;
    return kicked ? 'wall' : launched ? 'air' : undefined;
  };
}

// These actions record a server start time without a reliable end marker.
const parriedAt = untilUpdate((ability) => ability.getField<number>('m_flParryStartTime'));
const mantledAt = untilUpdate((ability) => ability.getField<number>('m_flStartTime'));

function recent(start = 0, now: number, duration: number) {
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
/** Entities that are only drawn. Their models have to be among those of scripts/units.mjs. */
const FIGURE_CLASSES = [
  'CNPC_BaseDefenseSentry',
  'CNPC_ChessPiece',
  'CNPC_Ratking_Rat',
  'CCitadel_Ratking_Standard',
  'CCitadel_DoorwayPortal',
  'CCitadel_MobileResupply',
  'CCitadel_FissureWall',
  'CNPC_FamiliarHelper',
  'CCitadel_Pickup_Gold',
  'CCitadel_Pickup_Modifier',
  'CCitadel_Pickup_SoulBag',
];
/** What has no model, and the effect the game shows where it is without a message: Venator's trap. */
const BARE_EFFECTS: Record<string, bigint> = {
  CCitadel_Priest_SlideTrap: 15072215709287272857n,
};
/** What stands still until it is broken. */
const PROP_CLASSES = ['CBaseAnimGraph', 'CCitadel_BreakableProp', 'CCitadel_BreakableProp_PunchableTroll'];
const PICKUP_CLASSES = ['CCitadel_Pickup_Gold', 'CCitadel_Pickup_Modifier', 'CCitadel_Pickup_SoulBag', 'CCitadel_Pickup_Health', 'CCitadel_Pickup_AssignedCurrencies', 'CCitadel_Pickup_ArtistDrawing'];

const UNIT_KINDS: Record<string, UnitTarget['kind']> = {
  ...OBJECTIVE_KINDS,
  ...NEUTRAL_KINDS,
  CNPC_Trooper: 'Trooper',
  CNPC_ChessPiece: 'Chess Piece',
  CCitadel_Priest_SlideTrap: 'Slide Trap',
};

const axes = (node: string) => ['X', 'Y', 'Z'].map((axis) => ['cell', 'vec'].map((part) => field<number>(`CBodyComponent.${node}.m_vecOrigin.m_${part}${axis}`)));
const AXES = axes('m_skeletonInstance');
/** Entities without a model keep their place here. */
const BARE_AXES = axes('m_sceneNode');

// The origin is networked as a 512-unit cell index (64 is world zero) plus an offset.
const coord = (entity: Entity, axis: number, [cell, offset] = AXES[axis]) =>
  (cell(entity)! - 64) * 512 + offset(entity)!;
const position = untilUpdate((entity): [number, number, number] => {
  const from = AXES[0][0](entity) === undefined ? BARE_AXES : AXES;
  return [coord(entity, 0, from[0]), coord(entity, 1, from[1]), coord(entity, 2, from[2])];
});

const place = (entity: Entity) => {
  const [x, y, z] = position(entity);
  return [x, y, z, vitals(entity).yaw ?? 0];
};

/** Position, yaw and pitch. */
const stand = untilUpdate((entity) => {
  const [x, y, z] = position(entity);
  if (!Number.isFinite(x + y + z)) return;
  const turn = entity.getField<ArrayLike<number>>(ROTATION) ?? entity.getField<ArrayLike<number>>(BARE_ROTATION);
  return [x, y, z, turn?.[1] ?? 0, turn?.[0] ?? 0];
});

/** Place and quaternion of something in flight. */
function tumble(entity: Entity) {
  const [pitch, yaw, roll] = [0, 1, 2].map((axis) => (entity.getField<ArrayLike<number>>(ROTATION)?.[axis] ?? 0) * Math.PI / 360);
  const [sp, cp, sy, cy, sr, cr] = [pitch, yaw, roll].flatMap((angle) => [Math.sin(angle), Math.cos(angle)]);
  return [...position(entity), sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy, cr * cp * cy + sr * sp * sy];
}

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
const PARENT = 'CBodyComponent.m_skeletonInstance.m_hParent';
const BARE_ROTATION = 'CBodyComponent.m_sceneNode.m_angRotation';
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
  71: 'Zap',
};
/** Kinds by damage type, for hits from no known unit or ability. */
const TYPE_KINDS: Partial<Record<number, IncomingDamage['kind']>> = {
  1: 'Gun damage',
  2: 'Ability',
  3: 'Melee damage',
  4: 'Environmental damage',
  5: 'Poison damage',
};
const NPC_ICONS = abilityIndex(Object.keys(unitIcons));
const NPC_NAMES = abilityIndex(Object.keys(unitStatus.units));
const npcName = (unit: Entity) => NPC_NAMES.get(unit.getField<number>('m_nSubclassID') ?? 0);
const LIGHTNING_BALL = abilityId('citadel_ability_lightning_ball');
const SENTRY_ABILITY = abilityId('citadel_ability_shieldedsentry');
/** Units the damage report tells apart from the rest of their class. */
const NPC_VARIANTS = new Map<number, IncomingDamage['kind']>([
  [abilityId('trooper_medic'), 'Medic trooper'],
  [abilityId('trooper_melee'), 'Melee trooper'],
  [abilityId('neutral_sinners_sacrifice'), 'Sinner’s Sacrifice'],
]);
/** Guns the damage report calls by their own name instead of "Gun Damage" (m_bUseWeaponAbilityName). */
const NAMED_GUNS = new Set(['citadel_weapon_priest_crossbow', 'citadel_weapon_werewolf_claws']);
const PICKUP_SPAWNERS = [['CCitadel_PickupSpawner', 'snack'], ['CCitadel_PickupItemSpawner', 'bridge']] as const;
const PICKUP_DROPS = [['CCitadel_Pickup_Health', 'snack'], ['CCitadel_Pickup_Modifier', 'bridge']] as const;
const CRATE_TYPES = new Set([202631964, 3719077267, 3986897915]);
const SOUL_CLASSES = ['CItemXP', 'CCitadel_Pickup_AssignedCurrencies', 'CCitadel_Pickup_Gold', 'CCitadel_Pickup_SoulBag'];
const NEUTRAL_ORB_SUBCLASS = 7345281;
const SOUL_DENY_SOURCE = 23;
/** How far above its feet a hero takes in what lies around. */
const SOUL_HEIGHT = 50;
// By the game's own damage type, where 1 is a bullet.
const DAMAGE_TYPES: Record<number, DamageType | undefined> = { 2: 'spirit', 3: 'melee', 7: 'pure' };
const DAMAGE_FLAG_EMPHASIS = 1n << 56n;
const MELEE_ABILITY = /^(citadel_)?ability_melee_/;
const EF_NODRAW = 32;
const EF_NODRAW_BUT_TRANSMIT = 1024;
const MODEL = 'CBodyComponent.m_skeletonInstance.m_modelState.m_hModel';

const toTeam = (teamNum: number | undefined): Team => (teamNum === 2 ? 0 : teamNum === 3 ? 1 : -1);

function activeItemSlot(slot: number | undefined) {
  return slot === 8 || slot === 10 || slot === 12 || slot === 14;
}

const lifeOf = field<number>('m_lifeState');
const healthOf = field<number>('m_iHealth');
const maxHealthOf = field<number>('m_iMaxHealth');
const yawOf = side(ROTATION, 1);
const vitals = untilUpdate((unit) => ({ life: lifeOf(unit), health: healthOf(unit), maxHealth: maxHealthOf(unit), yaw: yawOf(unit) }));

const effectFlagsOf = field<number>('m_fEffects');
const eyeAnglesOf = field<ArrayLike<number>>('m_angEyeAngles');
const cameraAnglesOf = field<ArrayLike<number>>('m_angClientCamera');
const eyeHeightOf = field<number>('m_vecViewOffset.m_vecZ');
const flagsOf = field<number>('m_fFlags');
const velocityOf = [field<number>('m_vecVelocity.m_vecX'), field<number>('m_vecVelocity.m_vecY')];
const meshGroupsOf = field<bigint>('CBodyComponent.m_skeletonInstance.m_modelState.m_MeshGroupMask');
const modelOf = field<bigint>(MODEL);
const combatEndOf = field<number>('m_sInCombat.m_flEndTime');
const goldOf = field<number>('m_nCurrencies.0000');
const spentPointsOf = field<number>('m_nSpentCurrencies.0001');
const windupOf = field<number>('m_CCitadelAbilityComponent.m_hCastDelayingAbility');
const channelOf = field<number>('m_CCitadelAbilityComponent.m_hChannellingAbility');
const selectedOf = field<number>('m_CCitadelAbilityComponent.m_hSelectedAbility');
const abilitiesOf = field<number[]>('m_CCitadelAbilityComponent.m_vecAbilities');
const weaponState = untilUpdate((weapon) => ({
  clip: weapon.getField<number>('m_iClip'),
  fraction: weapon.getField<number>('m_flAmmoFrac'),
  reloading: !!weapon.getField('m_bInReload'),
  zoomed: !!weapon.getField('m_bIsZoomed'),
}));
const pawnOf = field<number>('m_hHeroPawn');
const heroMaxHealthOf = field<number>('m_PlayerDataGlobal.m_iHealthMax');
const netWorthOf = field<number>('m_PlayerDataGlobal.m_iGoldNetWorth');
const undrawnStateOf = field<number>('m_pModifierProp.m_bvEnabledStateMask.0005');

const matchRules = untilUpdate((rules) => ({
  times: rules.getField<number[]>('m_pGameRules.m_vecNeutralCampNextSpawnTimes'),
  atUpdate: rules.getField<number>('m_pGameRules.m_flMatchClockAtLastUpdate') ?? 0,
  state: rules.getField('m_pGameRules.m_eGameState'),
  paused: rules.getField('m_pGameRules.m_bGamePaused'),
  updatedAt: rules.getField<number>('m_pGameRules.m_nMatchClockUpdateTick'),
  revivals: ['Amber', 'Sapphire'].map((name) => ({
    count: rules.getField<number>(`m_pGameRules.m_i${name}RejuvCount`) ?? 0,
    expires: rules.getField<number>(`m_pGameRules.m_t${name}RejuvExpireTime`) ?? 0,
  })),
}));

const isSliding = untilUpdate((ability) => !!ability.getField('m_bIsSliding'));

const unitBeam = untilUpdate((unit) => ({
  beam: UNIT_BEAMS.get(unit.getField<number>('m_nSubclassID')!),
  target: unit.getField('m_bBeamActive') ? unit.getField<ArrayLike<number>>('m_vEyeBeamTarget') : undefined,
}));

const MODIFIER_STATE_INVULNERABLE = 21;
const isInvulnerable = untilUpdate((unit) =>
  !!((unit.getField<number>('m_pModifierProp.m_bvEnabledStateMask.0000') ?? 0) & (1 << MODIFIER_STATE_INVULNERABLE)));

const MODIFIER_STATE_DO_NOT_DRAW_MODEL = 191;
const isUndrawn = (unit: Entity) =>
  !!((undrawnStateOf(unit) ?? 0) & (1 << (MODIFIER_STATE_DO_NOT_DRAW_MODEL % 32)));

const dropState = untilUpdate((drop) => ({
  shown: !!drop.getField('m_bActive') && !((effectFlagsOf(drop) ?? 0) & EF_NODRAW),
  frame: drop.getField<number>('m_ubInterpolationFrame'),
}));

const abilityState = untilUpdate((ability) => {
  const { name } = ability.class, slot = ability.getField<number>('m_eAbilitySlot');
  const signature = slot !== undefined && slot >= 0 && slot <= 7;
  const cools = signature || activeItemSlot(slot) || (slot === 30 && name === 'CCitadel_Ability_ZipLine_Boost');
  return {
    id: ability.getField<number>('m_nSubclassID'),
    name, slot, signature, cools,
    /** Whether it has anything to record. */
    counts: cools || slot === 42 || name === 'CCitadel_Ability_Jump' || name === 'CCitadel_Ability_Tengu_StoneForm',
    rank: ability.getField<number>('m_nUpgradeInfo'),
    charges: ability.getField<number>('m_iRemainingCharges'),
    rechargeStart: ability.getField<number>('m_flChargeRechargeStart'),
    rechargeEnd: ability.getField<number>('m_flChargeRechargeEnd') ?? 0,
  };
});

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
  return { start, end, over: false };
});

export function recordCooldown(timers: Record<number, Cooldown[]>, ability: Entity, tick: number, now: number, interval: number) {
  const window = abilityCooldown(ability);
  if (!window || window.over) return;
  const { id } = abilityState(ability);
  if (!id || !(interval > 0)) return;
  const { start, end } = window;
  const previous = timers[id]?.at(-1);
  if (end <= now || end <= start) {
    if (previous && previous.ready > tick) timers[id].push({ tick, ready: tick, duration: 0 });
    window.over = true;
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
  eyeHeight: ReturnType<typeof crouchEase>;
  camera: CameraTrack;
  stats: ReturnType<typeof heroStats>;
  stamina: ReturnType<typeof staminaTrack>;
  motion: number[];
  stridePhase: number[];
  recipes: ReturnType<typeof recipeRecorder>;
  model?: bigint;
  bodies: { tick: number; body?: string }[];
  bodyRecipes: Record<string, ReturnType<typeof recipeRecorder>>;
  hidden: { tick: number; active: boolean }[];
  health: number[];
  maxHealth: number[];
  state: ReturnType<typeof playerState>;
  deferredDamage?: { tick: number; amount: number }[];
  shield?: { tick: number; amount: number }[];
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
  wallJumps: number[];
  ziplineOffset?: [number, number, number];
  ziplineApproaches?: { start: number; latch?: number; end: number }[];
  meshGroups: { tick: number; mask: bigint }[];
  deaths: { sample: number; force: number[] }[];
  alternateForm: { tick: number; active: boolean }[];
  aiming: { tick: number; active: boolean }[];
  stoneForm: boolean;
  combat: { tick: number; active: boolean }[];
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

function chargeCapacities(history: ChargeState[], upgrades: Signature['upgrades'], orders: { tick: number; sell: boolean }[]) {
  for (const [i, state] of history.entries()) {
    if (!state.duration) {
      if (state.count) state.capacity = state.count;
      continue;
    }
    const prev = history[i - 1];
    if (!prev?.capacity || orders.some(o => o.sell && o.tick > prev.tick && o.tick <= state.tick)) continue;
    let capacity = prev.capacity;
    // Billy can refund a use without restarting the timer. Only a rank or item grant adds slots.
    if (state.count > prev.count && state.ready === prev.ready &&
      (upgrades?.some((u, j) => u.tick === state.tick && j > 0 && u.rank > upgrades[j - 1].rank) ||
        orders.some(o => o.tick === state.tick && !o.sell))) {
      capacity += state.count - prev.count;
    }
    if (state.count <= capacity) state.capacity = capacity;
  }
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
        MessagePacketType.CITADEL_USER_MESSAGE_SOUL_BAG_PICKUP,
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
        'CTriggerItemShop',
        ...PROP_CLASSES,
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
    // Each hero has different weapon, ability and projectile classes, and effects hang from anything the game's own code places.
    const filter = configuration as unknown as { _entityClassFilter: (name: string) => boolean };
    const listed = filter._entityClassFilter;
    const wanted = new Map<string, boolean>();
    filter._entityClassFilter = (name) => {
      let answer = wanted.get(name);
      if (answer === undefined) {
        answer = listed(name) || name.includes('Projectile') || /^C(?:Citadel(?!ObserverPawn|TrooperMinimap)|NPC_|Ability_|Item)/.test(name);
        wanted.set(name, answer);
      }
      return answer;
    };
    const parser = new Parser(configuration, Logger.CONSOLE_WARN);
    const demo = parser.getDemo();

    const tracks: TrackBuilder[] = [];
    const topologies = topologyList();
    const trackByController = new Map<number, TrackBuilder>();
    const liveObjectives = new Map<number, Objective>();
    const clock: number[] = [];
    const kills: Kill[] = [];
    const bossKills: BossKill[] = [];
    const soulBags: SoulBag[] = [];
    const rejuvenators: NonNullable<Replay['rejuvenators']> = [[], []];
    let playing = false;
    let firstTick: number | undefined;
    let heroTick: number | undefined;
    let startTick: number | undefined;
    const hits: Hit[] = [];
    const absorptions: Absorption[] = [];
    const heals: Heal[] = [];
    /** Rows of a FlashStream. */
    const flashes: number[][] = [];
    const incoming: IncomingDamage[] = [];
    const incomingIds: number[] = [];
    const incomingTypes: number[] = [];
    const unitHits: UnitHit[] = [];
    const neutrals: UnitTarget[] = [];
    const camps: Camp[] = [];
    const shops: Shop[] = [];
    const liveShops = new Map<number, { shop: Shop; prop?: number }>();
    let minimapBounds: Replay['minimapBounds'];
    /** `seen` is the revision its last look was at. */
    const liveTargets = new Map<number, { target: UnitTarget; lastHit: number; seen: number }>();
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
    const sourceIds = new Map<Projectile | UnitTarget | Kill | BossKill, number>();
    const liveProjectiles = new Map<string, ProjectileBuilder>();
    const timeWalls: TimeWall[] = [];
    const liveWalls = new Map<number, TimeWall>();
    let tick = 0;

    let projectileClasses: string[] = [];

    /** The corners of the box around a unit, which the game records before its scale. */
    const boundsOf = (unit: Entity) => {
      const scale = unit.getField<number>('CBodyComponent.m_skeletonInstance.m_flScale') ?? 1;
      return ['m_vecMins', 'm_vecMaxs'].map((corner) => Array.from(unit.getField<ArrayLike<number>>(`m_Collision.${corner}`) ?? [], (side) => side * scale));
    };

    const trackTarget = (unit: Entity, [mins, maxs] = boundsOf(unit)) => {
      const existing = liveTargets.get(unit.handle);
      if (existing) return existing;
      const kind = UNIT_KINDS[unit.class.name];
      const team = toTeam(unit.getField('m_iTeamNum'));
      const npc = npcName(unit);
      const height = maxs[2] > 0 && Number.isFinite(maxs[2]) ? maxs[2] : 80;
      const target: UnitTarget = { kind, team, npc, height, states: [] };
      if (Object.hasOwn(NEUTRAL_KINDS, unit.class.name)) target.handle = unit.handle;
      if (Object.hasOwn(OBJECTIVE_KINDS, unit.class.name) && mins.length && maxs.length) {
        target.box = { min: [mins[0], mins[1], mins[2]], max: [maxs[0], maxs[1], maxs[2]] };
      }
      if (kind === 'Chess Piece') {
        const handle = unit.getField<number>('m_hAbility');
        const id = handle === undefined ? undefined : demo.getEntityByHandle(handle)?.getField<number>('m_nSubclassID');
        if (id !== undefined) sourceIds.set(target, id);
      }
      const active = { target, lastHit: -1, seen: NaN };
      liveTargets.set(unit.handle, active);
      return active;
    };

    const updateObjective = (objective: Objective, entity: Entity) => {
      const invulnerable = isInvulnerable(entity);
      if (invulnerable !== (objective.invulnerable?.at(-1)?.on ?? false)) {
        (objective.invulnerable ??= []).push({ tick, on: invulnerable });
      }
      if (objective.kind !== 'Patron') return;
      const phase = entity.getField<number>('m_ePhase');
      const aliveState = entity.getField<number>('m_eAliveState');
      const previous = objective.phases?.at(-1);
      if (phase !== undefined && aliveState !== undefined && (phase !== previous?.phase || aliveState !== previous?.aliveState)) {
        (objective.phases ??= []).push({ tick, phase, aliveState });
      }
    };

    // Also after its death, for as long as the game keeps drawing it.
    const followed = new Map<number, ReturnType<typeof followFigure>>();
    const figures: Figure[] = [];
    const follow = (entity: Entity, placeOf?: (entity: Entity) => number[], tumbles?: boolean) => {
      followed.get(entity.handle)?.end(tick);
      const recorder = followFigure(demo.server?.tickRate ?? 64, placeOf, tumbles);
      followed.set(entity.handle, recorder);
      recorder.sample(entity, tick, demo.serverTick ?? 0);
      return recorder.figure;
    };
    const sampleFigures = () => {
      const due = tick % FIGURE_PACE === 0;
      for (const name of due ? FIGURE_CLASSES : []) {
        for (const entity of demo.getEntitiesByClassNameIterator(name)) {
          if (entity.active && !followed.has(entity.handle) && appearance(entity).model) figures.push(follow(entity, place));
        }
      }
      // Paige's Bookwyrm is carried by a projectile without a model.
      for (const entity of demo.getEntitiesByClassNameIterator('CBaseAnimGraph')) {
        if (!entity.active || followed.has(entity.handle) || !drawable(entity)) continue;
        const carrier = demo.getEntityByHandle(entity.getField<number>(PARENT) ?? 0);
        if (carrier?.class.name.includes('Projectile')) figures.push(follow(entity, () => tumble(carrier), true));
      }
      for (const [handle, recorder] of followed) {
        if (!due && !recorder.travels) continue;
        const entity = demo.getEntityByHandle(handle);
        if (entity?.active) recorder.sample(entity, tick, demo.serverTick ?? 0);
        else {
          recorder.end(tick);
          followed.delete(handle);
        }
      }
    };

    const props: Prop[] = [];
    const intact = new Map<number, { entity: Entity; prop: Prop }>();
    const sampleProps = () => {
      if (tick % FIGURE_PACE) return;
      for (const [handle, { entity, prop }] of intact) {
        if (entity.active) continue;
        prop.until = tick;
        const puff = puffOf(entity);
        if (puff) effects.burst(BigInt(puff), handle, tick);
        intact.delete(handle);
      }
      if (tick % (8 * FIGURE_PACE)) return;
      for (const name of PROP_CLASSES) {
        for (const entity of demo.getEntitiesByClassNameIterator(name)) {
          if (!entity.active || intact.has(entity.handle) || followed.has(entity.handle)) continue;
          const [x, y, z] = position(entity), [pitch, yaw, roll] = entity.getField<number[]>(ROTATION) ?? [0, 0, 0];
          const prop: Prop = { tick, ...appearance(entity), x, y, z, angles: [pitch, yaw, roll] };
          intact.set(entity.handle, { entity, prop });
          if (prop.model && Number.isFinite(x + y + z)) props.push(prop);
        }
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
          live = { unit: { handle: entity.handle, team, maxHealth, figure: follow(entity), start: n, pos: new Int16Array() }, pos: [], health: [] };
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
        if (!entity?.active || ((effectFlagsOf(entity) ?? 0) & EF_NODRAW)) wall.end = Math.min(wall.end, tick);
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
        entity.active && !((effectFlagsOf(entity) ?? 0) & EF_NODRAW) &&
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
      for (const name of projectileClasses) for (const entity of demo.getEntitiesByClassNameIterator(name)) {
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
          const particle = entity.getField<bigint>('m_hParticleDef');
          if (particle !== undefined) live.projectile.effect = true;
          if (particle) effects.hold(key, key, BigInt(particle), entity.handle, tick, radius);
          if (drawable(entity)) figures.push(follow(entity, tumble, true));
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
        effects.drop(key, tick);
      }
    };

    type ZiplineNode = { entity: Entity; team: Team; seen?: number };
    const captureNodes: ZiplineNode[] = [];
    const links: { span: Zipline; start: ZiplineNode; end: ZiplineNode }[] = [];
    let ziplineTeamId: number | undefined;
    const ziplineTeam = (start: ZiplineNode, end: ZiplineNode): Team => start.team === end.team ? start.team : -1;
    const sampleZiplines = () => {
      if (ziplines.length) {
        if (ziplineTeamId === undefined) return;
        let changed = false;
        for (const point of captureNodes) {
          const now = revision(point.entity);
          if (point.seen === now) continue;
          point.seen = now;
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

    // The game's map marks the area where a hero can buy. Lane shops close with their stand; the one in the base has none.
    const sampleShops = () => {
      for (const area of demo.getEntitiesByClassNameIterator('CTriggerItemShop')) {
        if (!area.active || liveShops.has(area.handle)) continue;
        const [x, y, z] = position(area);
        if (![x, y, z].every(Number.isFinite)) continue;
        const lane = area.getField<number>('m_iLane');
        let prop: number | undefined;
        for (const stand of demo.getEntitiesByClassNameIterator('CCitadel_ShopProp')) {
          if (!stand.active) continue;
          const [px, py] = position(stand);
          if (Math.hypot(px - x, py - y) < 200) prop = stand.handle;
        }
        if (prop === undefined && lane !== 0) continue;
        const shop: Shop = { team: toTeam(area.getField('m_iTeamNum')), lane, x, y, z, states: [] };
        shops.push(shop);
        liveShops.set(area.handle, { shop, prop });
      }
      for (const [handle, { shop, prop }] of liveShops) {
        const entity = demo.getEntityByHandle(prop ?? handle);
        const open = !!entity?.active && (prop === undefined || entity.getField('m_bIsShopOpen') === true);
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
      const rules: Entity | undefined = demo.getEntitiesByClassNameIterator('CCitadelGameRulesProxy').next().value;
      if (!rules || !demo.server || demo.serverTick === null) return 0;
      if (!minimapBounds) {
        const min = rules.getField<ArrayLike<number>>('m_pGameRules.m_vMinimapMins');
        const max = rules.getField<ArrayLike<number>>('m_pGameRules.m_vMinimapMaxs');
        if (min && max && min[0] < max[0] && min[1] < max[1] && [min[0], min[1], max[0], max[1]].every(Number.isFinite)) {
          minimapBounds = { minX: min[0], maxX: max[0], minY: min[1], maxY: max[1] };
        }
      }
      const { times, atUpdate, state, paused, updatedAt = demo.serverTick, revivals } = matchRules(rules);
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
      playing = state === GAME_STATE_IN_PROGRESS;
      const running = playing && !paused;
      const now = running ? atUpdate + (demo.serverTick - updatedAt) * demo.server.tickInterval : atUpdate;
      for (const [team, { count, expires }] of revivals.entries()) {
        const until = Math.round(tick + expires * demo.server.tickRate - demo.serverTick);
        const last = rejuvenators[team].at(-1)?.value;
        if ((last?.count ?? 0) !== count || (count && last?.until !== until)) rejuvenators[team].push({ tick: clock.length, value: { count, until } });
      }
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

    /** The same for the hero that something belongs to. */
    const heroBehind = (entity: Entity | null) => {
      for (let i = 0; entity && i < 4; i++) {
        const hero = heroOfPawn(entity.index);
        if (hero >= 0) return hero;
        const owner = entity.getField<number>('m_hOwnerEntity');
        entity = owner === undefined ? null : demo.getEntityByHandle(owner);
      }
      return -1;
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

    const effects = effectRecorder((handle, lately) => {
      const entity = demo.getEntityByHandle(handle);
      return entity && (lately || entity.active) ? stand(entity) : undefined;
    }, (handle) => {
      const entity = demo.getEntityByHandle(handle);
      return !!entity && (heroOfPawn(entity.index) >= 0 || liveUnits.get(entity.index)?.unit.handle === handle || liveObjectives.has(handle));
    }, (handle) => heroOfPawn(demo.getEntityByHandle(handle)?.index), (handle) => !!demo.getEntityByHandle(handle)?.active);
    const particleMessages: CUserMsg_ParticleManager[] = [];
    const walkerBeams = new Map<number, { walker: number; id: bigint }>();
    const bare = new Map<number, bigint>();
    const slideModifiers = new Map<number, { parent: number; id: bigint }>();
    // These look for a message that can still be on its way when the modifier arrives.
    const strings: (() => void)[] = [];

    const sliding = new Set<number>();

    const recordEffects = () => {
      for (const message of particleMessages) effects.record(message, tick);
      particleMessages.length = 0;
      for (const string of strings) string();
      strings.length = 0;
      for (const ability of demo.getEntitiesByClassNameIterator('CCitadel_Ability_Slide')) {
        const { handle } = ability, on = ability.active && isSliding(ability);
        if (!on && !sliding.delete(handle)) continue;
        const slot = `slide ${handle}`, owner = ability.getField<number>('m_hOwnerEntity');
        let id = SLIDE_PARTICLES.get(ability.getField<number>('m_nSubclassID')!);
        if (!id || owner === undefined || !on) {
          effects.drop(slot, tick);
          continue;
        }
        sliding.add(handle);
        for (const modifier of slideModifiers.values()) if (modifier.parent === owner) id = modifier.id;
        effects.slide(slot, id, owner, tick);
      }
      for (const className of ['CNPC_TrooperBoss', 'CNPC_BarrackBoss', 'CNPC_MidBoss']) {
        for (const unit of demo.getEntitiesByClassNameIterator(className)) {
          const { beam, target } = unitBeam(unit);
          if (beam) effects.beam(unit.handle, beam.id, unit.handle, beam.attachment, unit.active ? target : undefined, tick);
        }
      }
      for (const className in BARE_EFFECTS) {
        for (const entity of demo.getEntitiesByClassNameIterator(className)) if (entity.active) bare.set(entity.handle, BARE_EFFECTS[className]);
      }
      for (const [handle, id] of bare) {
        const entity = demo.getEntityByHandle(handle), slot = `bare ${handle}`;
        if (!entity?.active || entity.getField('m_bActive') === false || (effectFlagsOf(entity) ?? 0) & EF_NODRAW) {
          effects.drop(slot, tick);
          bare.delete(handle);
          continue;
        }
        effects.hold(slot, '', id, handle, tick);
        const radius = entity.getField<number>('m_flRangeAtCast');
        if (radius === undefined) continue;
        effects.set(slot, 5, radius, tick);
        // Opens the trap's jaws.
        effects.set(slot, 9, entity.getField('m_bArmed') ? 1 : 0, tick);
      }
      for (const [slot, { walker, id }] of walkerBeams) {
        const unit = demo.getEntityByHandle(walker);
        const target = unit?.active ? unit.getField<ArrayLike<number>>('m_vecElectricBeamLookTarget') : undefined;
        effects.beam(`${slot} ${id}`, id, walker, WALKER_BEAM.attachment, target, tick);
      }
      for (const ability of demo.getEntitiesByClassNameIterator('CCitadel_Ability_Bebop_LaserBeam')) {
        const from = ability.getField<ArrayLike<number>>('m_beam.m_vBeamAimPos'), turn = ability.getField<ArrayLike<number>>('m_beam.m_angBeamAngles');
        const owner = ability.getField<number>('m_hOwnerEntity');
        if (!from || !turn || owner === undefined) continue;
        const pitch = turn[0] * Math.PI / 180, yaw = turn[1] * Math.PI / 180, { id, attachment, length, sizes } = HYPER_BEAM;
        const way = [Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch)];
        const target = ability.active && ability.getField('m_bChanneling') ? way.map((side, i) => from[i] + side * length) : undefined;
        effects.beam(ability.handle, id, owner, attachment, target, tick, sizes);
      }
      effects.land(tick, demo.server?.tickRate ?? 64);
      effects.sample(tick);
    };

    const vacuumTarget = untilUpdate((entity) => entity.getField<number>('m_hVacuumTarget'));
    const vacuumHero = (entity: Entity) => {
      const target = vacuumTarget(entity);
      return target === undefined ? -1 : heroOfPawn(demo.getEntityByHandle(target)?.index);
    };

    /** Pickups whose effects play, and when a hero began to draw them in. */
    const lying = new Map<number, { entity: Entity; what: string; pull?: { tick: number; hero: number; from: number[]; flight?: Pull } }>();
    /** What an effect is held for: a pooled pickup counts its uses. */
    const lies = untilUpdate((entity) => (entity.getField('m_bActive') === false || (effectFlagsOf(entity) ?? 0) & EF_NODRAW
      ? '' : `${entity.getField<number>('m_nSubclassID')} ${entity.getField<number>('m_ubInterpolationFrame')}`));
    const lie = (entity: Entity, what: string, team: Team) => {
      const { sides, points } = PICKUP_PARTICLES.get(entity.getField<number>('m_nSubclassID') ?? 0) ?? { sides: [], points: [] };
      for (const [side, id] of (team < 0 ? sides.slice(0, 1) : sides).entries()) {
        effects.hold(`pickup ${entity.handle} ${side}`, what, id, entity.handle, tick, -1, sides[1] && team >= 0 ? [...points, [SIDE, team, side, 0]] : points);
      }
    };
    const stopLying = (handle: number) => { for (const side of [0, 1]) effects.drop(`pickup ${handle} ${side}`, tick); };
    const samplePickupEffects = () => {
      for (const [handle, held] of lying) {
        const { entity, what, pull } = held;
        if (entity.active && lies(entity) === what) {
          const hero = pull ? -1 : vacuumHero(entity);
          if (hero < 0) continue;
          // By the time the pickup disappears, its handle may already belong to the next drop.
          const { claim, pull: flight } = PICKUP_PARTICLES.get(entity.getField<number>('m_nSubclassID') ?? 0) ?? {};
          held.pull = { tick, hero, from: position(entity), flight };
          if (claim) effects.burst(BigInt(claim), handle, tick);
          continue;
        }
        lying.delete(handle);
        stopLying(handle);
        if (!pull?.flight) continue;
        const { pos } = tracks[pull.hero];
        effects.reroute(handle, pullWay(pull.flight, pull.from, (at) => {
          const k = Math.min(at * 3, pos.length - 3);
          return [pos[k], pos[k + 1], pos[k + 2] + SOUL_HEIGHT];
        }, pull.tick, tick, demo.server?.tickRate ?? 64));
      }
      if (tick % FIGURE_PACE) return;
      for (const name of PICKUP_CLASSES) {
        for (const entity of demo.getEntitiesByClassNameIterator(name)) {
          const { handle } = entity, what = entity.active && lies(entity);
          if (!what) continue;
          if (lying.has(handle)) continue;
          lying.set(handle, { entity, what });
          lie(entity, what, toTeam(entity.getField('m_iTeamNum')));
        }
      }
    };

    const sampleSoulOrbs = (n: number) => {
      const seen = new Set<number>();
      for (const name of SOUL_CLASSES) {
        const ground = name !== 'CItemXP';
        for (const entity of demo.getEntitiesByClassName(name)) {
          if (!entity.active || entity.getField('m_bActive') === false || ((effectFlagsOf(entity) ?? 0) & EF_NODRAW)) continue;
          const point = position(entity);
          if (!point.every(Number.isFinite)) continue;
          const handle = entity.handle;
          const launch = entity.getField<number>(ground ? 'm_ubInterpolationFrame' : 'm_nLaunchNum');
          let live = liveOrbs.get(handle);
          if (!live || live.launch !== launch) {
            if (live) live.orb.pos = Float32Array.from(live.pos);
            if (!ground) stopLying(handle);
            // Airborne orbs belong to the fallen unit. Ground drops belong to the collecting team.
            let team = toTeam(entity.getField('m_iTeamNum'));
            if (entity.getField('m_nSubclassID') === NEUTRAL_ORB_SUBCLASS) team = -1;
            else if (!ground && team >= 0) team = 1 - team;
            const orb: SoulOrb = { handle, team, ground, start: n, pos: new Float32Array() };
            live = { orb, launch, pos: [] };
            liveOrbs.set(handle, live);
            soulOrbs.push(orb);
            if (!ground) lie(entity, `${launch}`, team);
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
        if (!live.orb.ground) stopLying(handle);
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
      // A cut demo starts with samples for the ticks it lacks, all taken from its first state.
      const now = ((demo.serverTick ?? 0) - tick + n) * interval;
      let hasSlide = false;
      let hasSprint = false;
      for (const name in MOVEMENT) {
        for (const ability of demo.getEntitiesByClassNameIterator(name)) {
          if (name === 'CCitadel_Ability_Slide') hasSlide = true;
          if (name === 'CCitadel_Ability_Sprint') hasSprint = true;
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
            eyeHeight: crouchEase(),
            camera: {},
            stats: heroStats(),
            stamina: staminaTrack(),
            motion: new Array(n * 4).fill(0),
            stridePhase: new Array(n).fill(0),
            recipes: recipeRecorder(heroId, topologies),
            bodies: [],
            bodyRecipes: {},
            hidden: [],
            health: new Array(n).fill(0),
            maxHealth: new Array(n).fill(0),
            state: playerState(),
            souls: new Array(n).fill(0),
            unlocked: new Array(n).fill(0),
            knownSlots: 0,
            signatures: [],
            primaryHandles: [],
            ammo: new Array(n).fill(-1),
            moves: new Array(n).fill(0),
            airJump: airJumpDetector(),
            airJumps: [],
            wallJumps: [],
            meshGroups: [],
            deaths: [],
            alternateForm: [],
            aiming: [],
            stoneForm: false,
            combat: [],
            cooldowns: {},
            charges: {},
            ultimate: [],
            // Tracks of one shape are quicker for the engine.
            slot: undefined,
            model: undefined,
            deferredDamage: undefined,
            shield: undefined,
            balance: undefined,
            reloads: undefined,
            ziplineOffset: undefined,
            ziplineApproaches: undefined,
          };
          trackByController.set(controller.index, track);
          tracks.push(track);
          onHero?.(heroId, team);
        }
        const pawn = demo.getEntityByHandle(pawnOf(controller)!);
        recordPlayer(track.state, controller, pawn, n, now, interval, playing);
        if (!pawn) {
          for (const slot of track.signatures) if (slot) recordUpgrade(slot, controller, tick);
          recordUltimate(track.ultimate, controller, undefined, n, now, interval);
          continue;
        }
        // The controller's copy trails the pawn, and stops when the player leaves.
        const { life, health: pawnHealth = 0 } = vitals(pawn);
        const alive = life === 0 && pawnHealth > 0;
        const mask = meshGroupsOf(pawn);
        if (typeof mask === 'bigint' && mask !== track.meshGroups.at(-1)?.mask) {
          track.meshGroups.push({ tick: n, mask });
        }
        const model = modelOf(pawn);
        track.model ??= model;
        const body = model === track.model ? undefined : (bodies as Record<string, string>)[String(model)];
        if (body !== track.bodies.at(-1)?.body) track.bodies.push({ tick: n, body });
        const hidden = alive && (!!((effectFlagsOf(pawn) ?? 0) & (EF_NODRAW | EF_NODRAW_BUT_TRANSMIT)) || isUndrawn(pawn));
        if (hidden !== (track.hidden.at(-1)?.active ?? false)) track.hidden.push({ tick: n, active: hidden });
        const eye = eyeAnglesOf(pawn);
        if (!alive && track.health[n - 1]) {
          track.deaths.push({ sample: n, force: Array.from(pawn.getField<ArrayLike<number>>('m_vecForce') ?? [0, 0, 0]) });
          if (demo.server) clearCamera(track.camera, n, demo.server.tickRate);
        }
        track.pos.push(coord(pawn, 0), coord(pawn, 1), coord(pawn, 2));
        track.ang.push(eye?.[0] ?? 0, eye?.[1] ?? 0);
        const camera = cameraAnglesOf(pawn);
        const height = eyeHeightOf(pawn) ?? 0;
        const flags = flagsOf(pawn) ?? 0;
        const crouching = !!((flags & FL_DUCKING) || (track.moves[n - 1] & DUCKED));
        track.view.push(camera?.[0] ?? eye?.[0] ?? 0, camera?.[1] ?? eye?.[1] ?? 0,
          height > 0 && height < 256 ? track.eyeHeight(height, crouching, n, interval) : track.view.at(-1) || 64);
        const yaw = yawOf(pawn) ?? eye?.[1] ?? 0;
        const radians = yaw * Math.PI / 180;
        const dt = demo.server?.tickInterval ?? 1 / 64;
        const vx = velocityOf[0](pawn) ?? (n ? (track.pos[n * 3] - track.pos[n * 3 - 3]) / dt : 0);
        const vy = velocityOf[1](pawn) ?? (n ? (track.pos[n * 3 + 1] - track.pos[n * 3 - 2]) / dt : 0);
        const speed = Math.hypot(vx, vy);
        const stride = alive && track.health[n - 1] ? track.motion[n * 4 - 1] + dt * Math.min(speed / 300, 2.3) : 0;
        track.motion.push(yaw, vx * Math.cos(radians) + vy * Math.sin(radians), vy * Math.cos(radians) - vx * Math.sin(radians), stride);
        track.health.push(alive ? pawnHealth : 0);
        track.stamina.record(pawn, n, now, interval);
        const fighting = !!alive && (combatEndOf(pawn) ?? 0) > now;
        if (fighting !== (track.combat.at(-1)?.active ?? false)) track.combat.push({ tick: n, active: fighting });
        track.maxHealth.push(heroMaxHealthOf(controller) ?? 0);
        track.souls.push(netWorthOf(controller) ?? 0);
        const gold = goldOf(pawn) ?? controller.getField<number>('m_PlayerDataGlobal.m_iGold');
        if (gold !== undefined && !track.balance) track.balance = new Array(n).fill(0);
        track.balance?.push(Math.max(0, gold ?? track.balance.at(-1) ?? 0));
        let moves = movements.get(pawn.handle) ?? 0;
        if (alive && (moves & ZIPLINE_APPROACH)) {
          let reach = track.ziplineApproaches?.at(-1);
          if (!reach || reach.end !== n || !track.health[n - 1]) (track.ziplineApproaches ??= []).push(reach = { start: n, end: n });
          if (moves & ZIPLINE_LATCHED) reach.latch ??= n;
          reach.end = n + 1;
        }
        if ((moves & ZIPLINE) && !track.ziplineOffset) {
          const offset = riders.get(pawn.handle)?.getField<ArrayLike<number>>('m_vAttachZipLineOffset');
          if (offset?.length === 3 && offset[2] > 0 && Array.from(offset).every(Number.isFinite)) track.ziplineOffset = [offset[0], offset[1], offset[2]];
        }
        if (flags & FL_ONGROUND) moves |= ON_GROUND;
        if (flags & FL_DUCKING) moves |= DUCKED;
        if (!hasSlide && (moves & DUCKED) && speed >= 60) moves |= SLIDE;
        if (!hasSprint && speed > 480) moves |= SPRINT;
        const windup = demo.getEntityByHandle(windupOf(pawn)!);
        const channel = demo.getEntityByHandle(channelOf(pawn)!);
        let weapon = demo.getEntityByHandle(selectedOf(pawn)!);
        // A selected spell can mask the primary weapon while its reload continues.
        const selected = weapon ? weaponState(weapon) : undefined;
        const findWeapon = selected?.clip === undefined && !selected?.reloading;
        // A trigger or transformation can temporarily replace a learned ability.
        let unlocked = track.unlocked.at(-1) ?? 0;
        let ultimate: Entity | undefined;
        let deferred = 0;
        for (const handle of abilitiesOf(pawn) ?? []) {
          const ability = demo.getEntityByHandle(handle);
          if (!ability) continue;
          const { slot, rank, name, signature, cools, counts } = abilityState(ability);
          if (!counts) continue;
          if (name === 'CCitadel_Ability_Jump' && track.health[n] && !(moves & (ON_GROUND | ZIPLINE | MANTLE))) {
            const jump = track.airJump(ability, n);
            if (jump) (jump === 'wall' ? track.wallJumps : track.airJumps).push(n);
          }
          if (name === 'CCitadel_Ability_Tengu_StoneForm') {
            const active = !!ability.getField('m_bInStoneForm');
            // Demos hold the command that moves the camera back, but not the one that returns it.
            if (track.stoneForm && !active && demo.server) clearCamera(track.camera, n, demo.server.tickRate, STONE_FORM_CAMERA);
            track.stoneForm = active;
          }
          if (slot === 42 && findWeapon) weapon = ability;
          if (slot === 6) ultimate = ability;
          if (cools) recordCooldown(track.cooldowns, ability, n, now, dt);
          if (signature && slot !== undefined) {
            if (alive && name === 'CCitadel_Ability_Shiv_Defer_Damage') {
              const amount = ability.getField<number>('m_flTotalPendingDamage');
              if (amount && Number.isFinite(amount) && amount > 0) deferred = amount;
            }
            if (slot % 2 === 0) {
              const index = slot / 2;
              recordSignature(track, index, ability, n, now, interval);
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
            const field = name === 'CCitadel_Werewolf_Transformation' ? 'm_bIsTransformed'
              : name === 'CCitadel_Ability_Priest_WeaponSwap' ? 'm_bToggleState' : undefined;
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
        recordUltimate(track.ultimate, controller, ultimate, n, now, interval);
        track.unlocked.push(unlocked);
        if (windup?.getField('m_bInCastDelay')) moves |= WINDUP;
        if (channel?.getField('m_bChanneling')) moves |= CHANNEL;
        const gun = weapon ? weaponState(weapon) : undefined;
        const aiming = !!(alive && gun?.zoomed);
        if (aiming !== (track.aiming.at(-1)?.active ?? false)) track.aiming.push({ tick: n, active: aiming });
        const clip = gun?.clip ?? NaN;
        track.stats.record(controller, n, clip, gun?.fraction,
          spentPointsOf(pawn), availableSlots[track.team]);
        track.ammo.push(alive && Number.isInteger(clip) && clip >= 0 && clip <= 32767 ? clip : -1);
        if (alive && weapon && gun?.reloading) {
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
        track.recipes.record(model === track.model ? pawn : undefined, n, demo.serverTick);
        if (body) (track.bodyRecipes[body] ??= recipeRecorder(body, topologies)).record(pawn, n, demo.serverTick);
      }

      // A hero without a pawn (disconnected, mid hero swap) holds its last position, dead.
      for (const track of tracks) {
        if (track.health.length > n) continue;
        track.pos.push(...(n ? track.pos.slice(-3) : [0, 0, 0]));
        track.ang.push(...(n ? track.ang.slice(-2) : [0, 0]));
        track.view.push(...(n ? track.view.slice(-3) : [0, 0, 64]));
        track.motion.push(0, 0, 0, 0);
        track.stridePhase.push(0);
        track.recipes.record(undefined, n, null);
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
          const active = trackTarget(entity), { target } = active;
          active.seen = NaN;
          target.handle = entity.handle;
          const objective: Objective = {
            kind: OBJECTIVE_KINDS[className],
            target, npc: target.npc, team: target.team, lane: entity.getField<number>('m_iLane'), x, y, z,
            yaw: entity.getField<number[]>(ROTATION)?.[1] ?? 0,
            figure: follow(entity, place),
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
        if (height && height > 0 && [x, y, z, height].every(Number.isFinite)) patron.core = { tick, x, y, z, height, figure: follow(core, place) };
      }
    };

    // Player slots start at zero, controller indices at one.
    const heroOfSlot = (slot: number) => tracks.indexOf(trackByController.get(slot + 1)!);
    const transactions = itemTransactions();
    const pickupEffects = pickupModifiers();
    const recordInvestment = shopInvestments();
    const modifiers = modifierEffects();
    const refills = staminaEffects();
    const stances = bodyStances();
    /** By modifier, the statuses that now apply, and whose. The last to come is the last in here. */
    const statuses = new Map<number, { parent: number; serial: number; particle: bigint; priority: number }>();
    const showStatus = (parent: number) => {
      let shown: { particle: bigint; priority: number } | undefined;
      for (const status of statuses.values()) if (status.parent === parent && status.priority >= (shown?.priority ?? -Infinity)) shown = status;
      if (shown) effects.hold(`status ${parent}`, String(shown.particle), shown.particle, parent, tick);
      else effects.drop(`status ${parent}`, tick);
    };
    parser.registerPostInterceptor(InterceptorStage.STRING_TABLE, (_packet, _message, events) => {
      for (const event of events) {
        if (event.table.type !== StringTableType.ACTIVE_MODIFIERS) continue;
        for (const entry of event.entries) {
          const modifier = entry.value as CModifierTableEntry | null;
          const beam = walkerBeams.get(entry.id);
          const next = modifier?.modifierSubclass === WALKER_BEAM.modifier ? modifier.bool1 ? WALKER_BEAM.aim : WALKER_BEAM.fire : undefined;
          if (beam && beam.id !== next) {
            effects.beam(`${entry.id} ${beam.id}`, beam.id, beam.walker, 0, undefined, tick);
            walkerBeams.delete(entry.id);
          }
          if (next) walkerBeams.set(entry.id, { walker: modifier!.parent, id: next });
          const active = modifier?.entryType === 1 ? modifier : undefined;
          const particle = active && MODIFIER_PARTICLES.get(active.modifierSubclass), link = active && MODIFIER_LINKS.get(active.modifierSubclass);
          if (particle) effects.hold(`modifier ${entry.id}`, `${active.parent} ${active.serialNumber}`, particle, active.parent, tick);
          else effects.drop(`modifier ${entry.id}`, tick);
          if (link) strings.push(() => effects.link(`link ${entry.id}`, `${active.parent} ${active.serialNumber}`, link, active.caster, active.parent, tick));
          else effects.drop(`link ${entry.id}`, tick);
          const status = active && MODIFIER_STATUSES.get(active.modifierSubclass), before = statuses.get(entry.id);
          if (status ? before?.parent !== active.parent || before.serial !== active.serialNumber : before) {
            statuses.delete(entry.id);
            if (status) statuses.set(entry.id, { ...status, parent: active.parent, serial: active.serialNumber });
            if (before && before.parent !== active?.parent) showStatus(before.parent);
            showStatus(status ? active.parent : before!.parent);
          }
          const slide = active && SLIDE_PARTICLES.get(active.modifierSubclass);
          if (slide) slideModifiers.set(entry.id, { parent: active.parent, id: slide });
          else slideModifiers.delete(entry.id);
          if (!modifier) continue;
          const hero = heroOfPawn(demo.getEntityByHandle(modifier.parent)?.index);
          recordInvestment(tick, modifier, tracks[hero]?.stats);
          if (hero >= 0 && modifier.modifierSubclass === SHIELD_MODIFIER) {
            const amount = modifier.entryType === 1 ? Math.max(0, Math.round(modifier.float2)) : 0;
            const shield = tracks[hero].shield ??= [];
            const last = shield.at(-1);
            if (last?.tick === tick) last.amount = amount;
            else if (amount !== (last?.amount ?? 0)) shield.push({ tick, amount });
          }
          pickupEffects.record(tick, hero, modifier, entry.id);
          // The next sample to be taken, which is the first of all in a cut demo.
          refills.record(clock.length, modifier, entry.id, demo.server?.tickRate ?? 64, () => {
            const ability = demo.getEntityByHandle(modifier.ability);
            return ability ? TRAINED_RANKS.indexOf(abilityState(ability).rank ?? 0) : 0;
          });
          const caster = modifier.caster === modifier.parent ? hero : heroOfPawn(demo.getEntityByHandle(modifier.caster)?.index);
          modifiers.record(tick, hero, modifier, entry.id, caster, demo.serverTick ?? undefined, demo.server?.tickRate);
          stances.record(tick, hero, modifier, entry.id);
        }
      }
    });

    parser.registerPostInterceptor(InterceptorStage.MESSAGE_PACKET, (_demoPacket, messagePacket) => {
      if (messagePacket.is(MessagePacketType.USER_MESSAGE_PARTICLE_MANAGER)) {
        particles.record(messagePacket.data, tick);
        particleMessages.push(messagePacket.data);
        if (messagePacket.data.createParticle) effects.meet(messagePacket.data.createParticle.entityHandle);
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
        if (source && heroOfPawn(source.index) >= 0) award.heroKill = true;
        soulAwards.push(award);
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_TRIGGER_DAMAGE_FLASH)) {
        const { flashType, flashValue, entindexFlashAttacker, entindexFlashVictim, flashFlags, flashPosition } = messagePacket.data;
        const body = demo.getEntity(entindexFlashVictim);
        if (body && flashType < FLASH_KINDS && !(flashFlags & HIDDEN_FLASH)) {
          const dealer = heroBehind(demo.getEntity(entindexFlashAttacker)), taker = heroBehind(body);
          if (dealer >= 0 || taker >= 0) {
            const [x, y, z] = position(body);
            flashes.push([tick, flashType, dealer, taker, heroOfPawn(body.index), body.handle,
              flashPosition ? flashPosition.x - x : NaN, flashPosition ? flashPosition.y - y : NaN, flashPosition ? flashPosition.z - z : NaN]);
          }
        }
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
        const crit = messagePacket.data.critDamage > 0;
        const sourceYaw = victim >= 0 && victim !== attacker && damageDirection && (damage > 0 || damageAbsorbed > 0)
          ? incomingYaw(demo.getEntity(entindexInflictor), demo.getEntity(entindexVictim), damageDirection) : undefined;
        // Even a fully absorbed damage tick can confirm a status on this recipient.
        if (attacker >= 0 && victim >= 0) particles.damage(tick, attacker, victim, abilityId);
        if (victim >= 0 && (damage > 0 || damageAbsorbed > 0)) {
          const { attackerClass, attackerSubclass, preDamage, flags } = messagePacket.data;
          const kind = NPC_VARIANTS.get(attackerSubclass) ?? NPC_KINDS[attackerClass] ?? 'Damage';
          const event: IncomingDamage = { tick, victim, attacker, damage: Math.max(0, damage), kind };
          if (crit) event.crit = true;
          if (periodic) event.periodicAbility = periodic;
          if (sourceYaw !== undefined) event.sourceYaw = sourceYaw;
          if (preDamage > 0 && Number.isFinite(preDamage)) event.preDamage = preDamage;
          if (citadelType === 2) event.type = 'spirit';
          else if (citadelType === 7) event.type = 'pure';
          if (flags && flags & DEFERRED_DAMAGE) event.deferred = true;
          const npc = NPC_ICONS.get(attackerSubclass);
          if (npc) event.npc = npc;
          incoming.push(event);
          incomingIds.push(abilityId ?? 0);
          incomingTypes.push(citadelType);
        }
        let localOrigin = origin && [origin.x, origin.y, origin.z].every(Number.isFinite) ? origin : undefined;
        const impact = citadelType === 1 && abilityId && localOrigin
          ? { weapon: abilityId, x: localOrigin.x, y: localOrigin.y, z: localOrigin.z } : undefined;
        const type = DAMAGE_TYPES[citadelType];
        const emphasized = !!(messagePacket.data.flags & DAMAGE_FLAG_EMPHASIS);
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
              const { x, y, z } = localOrigin, { handle } = ball;
              strings.push(() => effects.zap(handle, [x, y, z], tick));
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
          if (crit) event.crit = true;
          if (type) event.type = type;
          if (emphasized) event.emphasized = true;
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
        if (previous?.tick === tick) {
          previous.damage += damage;
          if (!periodic && previous.periodicAbility) delete previous.periodicAbility;
          if (crit) previous.crit = true;
          if (emphasized) previous.emphasized = true;
          return;
        }
        let hit: Hit | UnitHit;
        if (unit) {
          const [x, y, z] = position(unit);
          const kind = UNIT_KINDS[unit.class.name];
          const bounds = boundsOf(unit);
          const located = [x, y, z].every(Number.isFinite);
          if (!located && !(kind === 'Slide Trap' && localOrigin)) return;
          const active = trackTarget(unit, bounds);
          active.lastHit = tick;
          const { height } = active.target;
          // Area effects can report the caster or explosion instead of a contact on the target.
          if (located && localOrigin) {
            const [[, , bottom = 0], [width = 0, depth = 0]] = bounds;
            const reach = Math.max(128, Math.hypot(width, depth) + 32);
            // Bullets also hit what stands out above the box, such as the tops of lanterns.
            if (Math.hypot(localOrigin.x - x, localOrigin.y - y) > reach ||
                !impact && (localOrigin.z - z < bottom - 64 || localOrigin.z - z > height + 64)) localOrigin = undefined;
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
        if (emphasized) hit.emphasized = true;
        if (type) hit.type = type;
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
          const pawn = pawnOf(controller);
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
        const { shooterEntity, origin, angles, weaponSubclassId, maxRange, spread, bulletSpeedOverride, bulletGravityOverride,
          bulletsOverride, abilityAsBullet, penetrationPercent, tracerReplacement, tracerAdditional } = messagePacket.data;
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
        if (spread > 0) shot.spread = spread;
        if (bulletSpeedOverride > 0) shot.speed = bulletSpeedOverride;
        if (bulletGravityOverride > 0) shot.gravity = bulletGravityOverride;
        if (bulletsOverride > 0) shot.count = bulletsOverride;
        if (penetrationPercent > 0) shot.pierces = true;
        if (tracerReplacement?.tracerResourceId) shot.tracer = tracerReplacement.tracerResourceId.toString(36);
        const extra = tracerAdditional?.filter((tracer) => tracer.tracerResourceId)
          .map((tracer) => ({ id: tracer.tracerResourceId.toString(36), ...(tracer.bulletIndicies ? { bullets: tracer.bulletIndicies } : {}) }));
        if (extra?.length) shot.extra = extra;
        if (shooter) {
          if (kind === 'CNPC_Trooper') shot.trooper = shooter.handle;
          else shot.npcHandle = shooter.handle;
        }
        if (abilityAsBullet && hero >= 0 && effects.launch(shot, demo.getEntity(shooterEntity)!.handle, demo.server?.tickRate ?? 64, !!penetrationPercent)) shot.effect = true;
        shots.push(shot);
        grenades.fire(shot);
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_BOSS_KILLED)) {
        const { entityKilled, entityKiller, objectiveTeam, killfeedGold, killerAbilityId } = messagePacket.data;
        const objective = liveObjectives.get(entityKilled);
        // The Patron also sends this at 1 HP while changing phases. Its death comes with game over.
        if (objective?.kind === 'Patron') return;
        if (objective) {
          objective.destroyedTick = tick;
          const active = liveTargets.get(entityKilled);
          if (active) active.seen = NaN;
        }
        const boss = demo.getEntityByHandle(entityKilled);
        const kind = objective?.kind ?? OBJECTIVE_KINDS[boss?.class.name ?? ''];
        const source = demo.getEntityByHandle(entityKiller);
        const killer = heroOfPawn(source?.index);
        if (!kind || !source) return;
        const kill: BossKill = { tick, killer, kind, team: toTeam(objectiveTeam),
          killerTeam: killer >= 0 ? tracks[killer].team : toTeam(source.getField('m_iTeamNum')) };
        if (source.class.name === 'CNPC_Trooper') kill.trooper = source.index;
        const lane = boss?.getField<number>('m_iLane');
        if (lane) kill.lane = lane;
        if (killfeedGold > 0) kill.gold = killfeedGold;
        if (killerAbilityId) sourceIds.set(kill, killerAbilityId);
        bossKills.push(kill);
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_SOUL_BAG_PICKUP)) {
        const { pickupPlayer, victimPlayer, killfeedGold } = messagePacket.data;
        const hero = heroOfPawn(demo.getEntityByHandle(pickupPlayer)?.index);
        const victim = heroOfPawn(demo.getEntityByHandle(victimPlayer)?.index);
        if (hero >= 0 && victim >= 0) soulBags.push({ tick, hero, victim, gold: killfeedGold });
      }
    });

    parser.registerPreInterceptor(InterceptorStage.DEMO_PACKET, (demoPacket) => {
      // Signon packets carry tick -1.
      if (demoPacket.tick >= 0) tick = demoPacket.tick;
      // A cut can only begin at a full packet, so the clip names the tick it was meant to begin at.
      if (demoPacket.is(DemoPacketType.DEM_CONSOLE_CMD)) {
        const at = /^demo_gototick (\d+)/.exec(demoPacket.data.cmdstring)?.[1];
        if (at) startTick = Number(at);
      }
    });

    parser.registerPostInterceptor(InterceptorStage.DEMO_PACKET, () => {
      while (clock.length <= tick) sample();
      if (tracks.length) heroTick ??= tick;
      if (tracks.length && playing) firstTick ??= tick;
      sampleFigures();
      sampleProps();
      samplePickupEffects();
      recordEffects();
      sampleTimeWalls();
      sampleShops();
      for (const name of NEUTRAL_CLASSES) {
        for (const unit of demo.getEntitiesByClassNameIterator(name)) {
          if (unit.active && !liveTargets.has(unit.handle)) trackTarget(unit);
        }
      }
      // Damage messages precede the target's health correction in the same tick.
      for (const [handle, active] of liveTargets) {
        const { target, lastHit } = active;
        const persistent = target.handle !== undefined;
        if (!persistent && tick - lastHit >= (demo.server?.tickRate ?? 64)) {
          liveTargets.delete(handle);
          continue;
        }
        const unit = demo.getEntityByHandle(handle);
        const now = unit ? revision(unit) : NaN;
        if (unit?.active && now === active.seen && tick !== lastHit) continue;
        active.seen = now;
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
        if (!prev && persistent && !objective) {
          target.figure = follow(unit, place);
          neutrals.push(target);
        }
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
      for (const handle of lying.keys()) stopLying(handle);
      for (const recorder of followed.values()) recorder.end(tick + 1);
      for (const live of liveOrbs.values()) live.orb.pos = Float32Array.from(live.pos);
      for (const live of liveProjectiles.values()) live.projectile.pos = Float32Array.from(live.pos);

      const names = ['EntityNames', 'CombatLogNames'].flatMap((table) =>
        demo.stringTableContainer.getByName(table)?.getEntries().map((entry) => entry.key) ?? []);
      const abilityNames = abilityIndex([...names, ...casts.map((cast) => cast.ability)]);
      const purchases = transactions.finish(abilityNames, heroOfSlot);
      const signatureIds = tracks.map((track, index) => {
        const extra = purchases.filter(order => order.hero === index && order.item === 'upgrade_extra_charge');
        // A temporary rank change alone can set a single charge on an ordinary spell.
        for (const [id, history] of Object.entries(track.charges)) {
          if (!history.some(state => state.duration > 0 || state.count > 1)) delete track.charges[Number(id)];
          else chargeCapacities(history, track.signatures.find(slot => slot?.id === Number(id))?.upgrades, extra);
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
        if (event.kind !== 'Damage') continue;
        const id = incomingIds[i];
        const name = abilityNames.get(id);
        if (!name) {
          event.kind = TYPE_KINDS[incomingTypes[i]] ?? 'Damage';
        } else if (isGun(name)) {
          event.kind = isAltGun(name) ? 'Alt gun damage' : 'Gun damage';
          if (NAMED_GUNS.has(name)) event.ability = name;
        } else if (MELEE_ABILITY.test(name)) {
          event.kind = 'Melee';
        } else if (/^(citadel_)?(ability|upgrade)_/.test(name) || signatureIds[event.attacker]?.has(id)) {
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

      const { tickRate } = demo.server;
      const statGains = pickupEffects.finish(pickups, clock.length, tickRate, tracks);
      const stats = tracks.map(track => track.stats.finish(abilityNames));
      const match = demo.getEntitiesByClassName('CCitadelGameRulesProxy')[0]?.getField<bigint>('m_pGameRules.m_unMatchID');
      const heroStances = stances.finish(clock.length, demo.server.tickRate, tracks.map(({ health }) => health));
      for (const { ang, view, motion, pos, health } of tracks) {
        const reach = TELEPORT_SPEED / tickRate;
        alignTurns(ang, 2, 2, 1, pos, health, reach);
        alignTurns(view, 3, 2, 1, pos, health, reach);
        alignTurns(motion, 4, 1, 0, pos, health, reach);
      }
      return {
        matchId: match && match > 0n ? match.toString() : undefined,
        tickRate,
        ticksPerSample: 1,
        sampleCount: clock.length,
        firstTick: firstTick ?? heroTick,
        startTick,
        clock: new Float32Array(clock),
        heroes: tracks.map(({ lane, knownSlots, primaryHandles, airJump, eyeHeight, state, model, ...track }, index) => ({
          ...track,
          ...state,
          quickbuy: state.quickbuy.map(({ tick, value }) => ({ tick, value: value.flatMap(id => abilityNames.get(id) ?? []) })),
          stances: heroStances[index],
          stats: stats[index],
          stamina: track.stamina.finish(track.heroId, refills, clock, tickRate),
          pos: new Float32Array(track.pos),
          ang: new Float32Array(track.ang),
          view: new Float32Array(track.view),
          zoom: track.camera.fov?.[1] ?? [],
          motion: new Float32Array(track.motion),
          stridePhase: new Uint16Array(track.stridePhase),
          recipes: track.recipes.finish(),
          bodyRecipes: Object.fromEntries(Object.entries(track.bodyRecipes).map(([body, recorder]) => [body, recorder.finish()])),
          health: new Uint16Array(track.health),
          maxHealth: new Uint16Array(track.maxHealth),
          souls: new Uint32Array(track.souls),
          balance: track.balance && new Uint32Array(track.balance),
          unlocked: knownSlots === 15 ? new Uint8Array(track.unlocked) : undefined,
          ammo: new Int16Array(track.ammo),
          moves: new Uint16Array(track.moves),
        })),
        topologies: topologies.tasks,
        kills,
        bossKills,
        soulBags,
        rejuvenators,
        hits,
        absorptions,
        heals,
        unitHits,
        neutrals,
        camps,
        shops,
        transactions: purchases,
        pickups,
        pulseFields: grenades.fields,
        ...modifiers.finish(clock.length),
        statGains,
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
        figures,
        props,
        shieldContacts,
        unitStride: 1,
        units,
        projectiles: projectiles.filter((projectile) => projectile.pos.length),
        timeWalls,
        ...particles.finish(tick + 1),
        effects: effects.finish(),
        flashes: {
          tick: Uint32Array.from(flashes, (flash) => flash[0]), kind: Uint8Array.from(flashes, (flash) => flash[1]),
          from: Int8Array.from(flashes, (flash) => flash[2]), to: Int8Array.from(flashes, (flash) => flash[3]), hero: Int8Array.from(flashes, (flash) => flash[4]),
          handle: Uint32Array.from(flashes, (flash) => flash[5]), at: Float32Array.from(flashes.flatMap((flash) => flash.slice(6))),
        },
      };
    } finally {
      await parser.dispose();
    }
  },
};
