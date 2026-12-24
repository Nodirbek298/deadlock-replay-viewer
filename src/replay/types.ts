/** 0 = Amber (Hidden King), 1 = Sapphire (Archmother), -1 = neutral. */
export type Team = number;

export interface Cooldown {
  tick: number;
  ready: number;
  duration: number;
}

export interface ReloadState extends Cooldown {
  /** Reload progress is held until this tick. */
  resume: number;
}

export interface ChargeState extends Cooldown {
  count: number;
}

export interface UltimateState extends Cooldown {
  trained: boolean;
  /** Remaining ticks while the game has suspended the cooldown. */
  stopped?: number;
  /** A temporary follow-up action occupies the ultimate slot. */
  trigger?: boolean;
}

export type CameraTrack = Partial<Record<'back' | 'right' | 'up' | 'fov', [Zoom[], Zoom[]]>> & {
  lag?: { tick: number; context: number; until: number; speed: number; spring: number }[];
};

export interface Zoom {
  issued?: number;
  hold?: boolean;
  tick: number;
  context: number;
  from: number;
  to: number;
  duration: number;
  spring: number;
  bias: number;
}

export interface StaminaState {
  tick: number;
  value: number;
  max: number;
  /** Ticks per pip, only for a verified refill interval. */
  period?: number;
  delayed?: boolean;
  until?: number;
}

export interface ItemTransaction {
  tick: number;
  hero: number;
  item: string;
  sell: boolean;
  quickbuy: boolean;
  /** Signed soul change when a single payment matches the transaction. */
  delta?: number;
}

export interface HeroStats {
  tick: number;
  /** Boons shown on the HUD, starting at zero. */
  level: number;
  regen?: number;
  capacity?: number;
  abilityPoints?: number;
  inventorySlots?: number;
  /** Shop category bonuses, excluding hero levels, individual item effects and temporary buffs. */
  investment?: { weapon: number; vitality: number; spirit: number };
  /** Carried items in inventory order, keyed by internal name. */
  items: string[];
}

export interface Signature {
  id: number;
  name?: string;
  /** Slot changes in replay ticks, including returns to the primary ID. */
  changes?: { tick: number; id: number; name?: string }[];
  /** Primary ability rank, from 0 when learned through 3 upgrades, including refunds. */
  upgrades?: { tick: number; rank: number }[];
}

export interface HeroTrack {
  player: string;
  /** m_nHeroID; names the model file in public/game/heroes/. */
  heroId: number;
  hero: string;
  team: Team;
  /** Zero-based portrait order within this team, independent of the replay hero index. */
  slot?: number;
  /** x, y, z per sample, in Source units with Z up. */
  pos: Float32Array;
  /** Eye pitch, yaw per sample, in degrees. */
  ang: Float32Array;
  /** Client camera pitch, yaw and view height per sample, independent of weapon aim. */
  view?: Float32Array;
  zoom?: Zoom[];
  camera?: CameraTrack;
  stats?: HeroStats[];
  stamina?: StaminaState[];
  /** Body yaw, forward speed, leftward speed and accumulated stride time per sample. */
  motion: Float32Array;
  /** Agreement between two native animation tracks, in 1/65536 cycles. Zero means unavailable. */
  stridePhase?: Uint16Array;
  /** 0 while dead or not yet spawned. */
  health: Uint16Array;
  maxHealth: Uint16Array;
  /** Pending Bloodletting damage, separate from health already lost. */
  deferredDamage?: { tick: number; amount: number }[];
  /** Souls earned so far (net worth), per sample. */
  souls: Uint32Array;
  /** Spendable souls per sample, excluding purchases. */
  balance?: Uint32Array;
  /** Learned signature abilities per sample, one bit per HUD slot. */
  unlocked?: Uint8Array;
  /** Rounds in the current magazine, or -1 when unavailable. */
  ammo?: Int16Array;
  reloads?: ReloadState[];
  /** Cable contact relative to the pawn, in forward, left and up Source units. */
  ziplineOffset?: [number, number, number];
  /** Approach samples ending at a confirmed cable attachment. */
  ziplineApproaches?: { start: number; end: number }[];
  /** Changes to the visible equipment and body parts. */
  meshGroups?: { tick: number; mask: bigint }[];
  alternateForm?: { tick: number; active: boolean }[];
  signatures?: Signature[];
  /** Changes to signature cooldowns in replay ticks, keyed by ability subclass ID. */
  cooldowns?: Record<number, Cooldown[]>;
  /** Observed charge counts and the independent next refill timer, by subclass ID. */
  charges?: Record<number, ChargeState[]>;
  ultimate?: UltimateState[];
  /** Sample indices of confirmed midair launches, excluding wall jumps. */
  airJumps?: number[];
  /** Movement and combat flags per sample. */
  moves: Uint16Array;
}

export const ON_GROUND = 1;
/** Crouched or sliding. */
export const DUCKED = 2;
export const ZIPLINE = 4;
export const SPRINT = 8;
export const SLIDE = 16;
export const DASH = 32;
export const MELEE = 64;
export const PARRY = 128;
export const MANTLE = 256;
export const WINDUP = 512;
export const CHANNEL = 1024;
export const RELOAD = 2048;
export const MELEE_WINDUP = 4096;
export const MELEE_LUNGE = 8192;
export const LIGHT_MELEE = 16384;
/** A new loading cycle while the same weapon continues reloading. */
export const RELOAD_STEP = 32768;

export interface Kill {
  tick: number;
  /** Index into Replay.heroes. */
  victim: number;
  /** Index into Replay.heroes, or -1 when the killer was not a hero. */
  killer: number;
  /** Hero indices in the order recorded in the kill feed. */
  assisters?: number[];
  ability?: string;
  gold?: number;
  firstBlood?: boolean;
}

/** Damage one hero dealt another on one tick. */
export interface Hit {
  tick: number;
  /** Indices into Replay.heroes. */
  attacker: number;
  victim: number;
  damage: number;
  crit?: boolean;
  melee?: boolean;
  projectilePulse?: boolean;
  /** A damage tick attributed to an earlier attack. */
  periodicAbility?: string;
  /** An independent projectile or sentry inflicted this hit. */
  projectileAbility?: string;
  beam?: 'tether' | 'drain' | 'lightning' | 'laser';
  impact?: { weapon: number; x: number; y: number; z: number };
}

export interface Absorption {
  tick: number;
  victim: number;
  /** Hero index, or -1 for a nonhero source. */
  attacker: number;
  amount: number;
  /** Unabsorbed damage from the same packet, already counted in incoming damage. */
  damage: number;
  /** World yaw in degrees from the victim back toward the damage source. */
  sourceYaw?: number;
  periodicAbility?: string;
  /** A shield snapshot after the hit, only when the packet identifies a shield. */
  shield?: number;
  shieldMax?: number;
  impact?: Hit['impact'];
}

/** Recorded healing popup, which can exceed the recipient's actual HP gain. */
export interface Heal {
  tick: number;
  from: number;
  to: number;
  amount: number;
}

export type ObjectiveKind = 'Guardian' | 'Walker' | 'Base Guardian' | 'Shrine' | 'Patron' | 'Mid Boss';

export interface Camp {
  x: number;
  y: number;
  boss: boolean;
  /** Next spawn on the match clock, or zero when the countdown clears. */
  timers: { tick: number; at: number }[];
}

export interface UnitTarget {
  handle?: number;
  /** Exclusive end of this lifetime, including dormancy and despawn. */
  until?: number;
  kind: ObjectiveKind | 'Trooper' | 'Neutral' | 'Sinner’s Sacrifice' | 'Sentry' | 'Chess Piece' | 'Slide Trap';
  team: Team;
  npc?: string;
  ability?: string;
  height: number;
  states: { tick: number; health: number; maxHealth: number; x: number; y: number; z: number }[];
}

/** Damage from a hero to a non-hero unit, grouped by attack on one tick. */
export interface UnitHit {
  target?: UnitTarget;
  tick: number;
  /** Index into Replay.heroes. */
  attacker: number;
  handle: number;
  damage: number;
  x: number;
  y: number;
  z: number;
  crit?: boolean;
  melee?: boolean;
  projectilePulse?: boolean;
  periodicAbility?: string;
  impact?: Hit['impact'];
}

/** Contact on an airborne soul, independent of who earns the reward. */
export type OrbHit = {
  tick: number;
  attacker: number;
  handle: number;
} & (
  | { impact: NonNullable<Hit['impact']>; melee?: false }
  | { impact?: never; melee: true; abilityId: number; x: number; y: number; z: number }
);

/** A recorded soul gain at its source, one event per recipient. */
export interface SoulAward {
  tick: number;
  hero: number;
  handle: number;
  amount: number;
  x: number;
  y: number;
  z: number;
  pickup?: 'orb' | 'ground';
  /** Hero who drew in the drop, including when several heroes share the reward. */
  collector?: number;
  denied?: boolean;
}

export interface SoulOrb {
  handle: number;
  /** Team eligible to secure the orb, or -1 for neutral drops. */
  team: Team;
  ground: boolean;
  /** First sample index, followed by one x, y, z per replay sample. */
  start: number;
  pos: Float32Array;
  vacuum?: { tick: number; hero: number };
}

export interface IncomingDamage {
  tick: number;
  victim: number;
  /** Index into Replay.heroes, or -1 for a nonhero source. */
  attacker: number;
  damage: number;
  preDamage?: number;
  /** World yaw in degrees from the victim back toward the damage source. */
  sourceYaw?: number;
  periodicAbility?: string;
  kind: 'Gun damage' | 'Melee' | 'Trooper' | 'Medic trooper' | 'Ability' | 'Other' |
    'Sinner’s Sacrifice' | 'Neutral' | 'Guardian' | 'Mid Boss' | 'Base Defense' | 'Walker' | 'Base Guardian' | 'Patron';
  ability?: string;
  npc?: string;
}

export interface ShieldContact {
  tick: number;
  /** The recipient of the sound and the hero whose shield was struck. */
  hero: number;
  victim: number;
  sourceYaw?: number;
}

export interface TrooperMeleeSound {
  tick: number;
  handle: number;
  x: number;
  y: number;
  z: number;
}

export interface MovementSound {
  tick: number;
  hero: number;
  kind: 'roll' | 'airDash' | 'parry';
}

export interface Cast {
  tick: number;
  /** Index into Replay.heroes. */
  hero: number;
  /** The game's internal name, e.g. citadel_ability_chrono_pulse_grenade. */
  ability: string;
}

/** A stationary wall in Source coordinates. Dimensions run along local X (depth), Y (width) and Z (height). */
export interface TimeWall {
  tick: number;
  /** Exclusive expiration, possibly between ticks. */
  end: number;
  /** Index of the caster in Replay.heroes. */
  hero: number;
  x: number;
  y: number;
  z: number;
  pitch: number;
  yaw: number;
  roll: number;
  width: number;
  height: number;
  depth: number;
}

export interface Pickup {
  kind: 'snack' | 'bridge';
  x: number;
  y: number;
  z: number;
  /** Next scheduled drop, when known, uses match-clock seconds. */
  states: {
    tick: number;
    active: boolean;
    next?: number;
    handle?: number;
    subclass?: number;
    /** Hero index receiving a confirmed effect from the preceding drop. */
    collector?: number;
    buff?: 'vitality' | 'movement' | 'weapon' | 'bridge';
    /** Exclusive tick at which that effect ends. */
    until?: number;
  }[];
}

export interface StatGain {
  tick: number;
  hero: number;
  /** Confirmed increase in maximum health, excluding ordinary level and item changes. */
  maxHealth: number;
}

export interface Shop {
  team: Team;
  x: number;
  y: number;
  z: number;
  states: { tick: number; open: boolean }[];
}

export interface Objective {
  target?: UnitTarget;
  turns?: { tick: number; yaw: number }[];
  phases?: { tick: number; phase: number; aliveState: number }[];
  meshMasks?: { tick: number; mask: number }[];
  scales?: { tick: number; scale: number }[];
  core?: { tick: number; x: number; y: number; z: number; height: number };
  npc?: string;
  kind: ObjectiveKind;
  team: Team;
  x: number;
  y: number;
  z: number;
  /** Facing, in degrees about Z. */
  yaw: number;
  spawnTick: number;
  destroyedTick: number | null;
}

/** Sample i describes the game at tick i * ticksPerSample. */
export interface Replay {
  matchId?: string;
  tickRate: number;
  ticksPerSample: number;
  sampleCount: number;
  /** Match clock per sample, in seconds. Negative before the match starts. */
  clock: Float32Array;
  heroes: HeroTrack[];
  kills: Kill[];
  /** In order of tick. */
  hits: Hit[];
  absorptions?: Absorption[];
  heals?: Heal[];
  unitHits?: UnitHit[];
  /** Neutral camps, sentries and vaults, in spawn order. */
  neutrals?: UnitTarget[];
  camps?: Camp[];
  shops?: Shop[];
  transactions?: ItemTransaction[];
  pickups?: Pickup[];
  statGains?: StatGain[];
  /** First synchronized spawns, in match-clock seconds. */
  mapSpawns?: { snacks?: number; bridge?: number; crates?: number; tunnelCrates?: number };
  minimapBounds?: { minX: number; maxX: number; minY: number; maxY: number };
  orbHits?: OrbHit[];
  soulAwards?: SoulAward[];
  soulOrbs?: SoulOrb[];
  /** Individual damage packets to heroes, including NPCs and self damage, in tick order. */
  incoming?: IncomingDamage[];
  /** Ability and item uses, in order of tick. */
  casts: Cast[];
  objectives: Objective[];
  ziplines: Zipline[];
  /** In order of tick. */
  shots: Shot[];
  movementSounds?: MovementSound[];
  trooperMeleeSounds?: TrooperMeleeSound[];
  shieldContacts?: ShieldContact[];
  unitStride: number;
  units: Unit[];
  projectiles: Projectile[];
  timeWalls?: TimeWall[];
  pulseFields?: PulseField[];
  links?: ParticleLink[];
  /** Independently timed debuffs, including overlapping applications to the same hero. */
  statuses?: ParticleLink[];
  modifiers?: ModifierEffect[];
}

/** One shot of a hero's or NPC's weapon. */
export interface Shot {
  weapon?: number;
  /** Entity handle, including the serial to distinguish reused indices. */
  trooper?: number;
  /** Non-lane shooter, such as a neutral or sentry. */
  npcHandle?: number;
  maxRange?: number;
  npcImpact?: { tick: number; x: number; y: number; z: number } | null;
  tick: number;
  /** Index into Replay.heroes, or -1 for an NPC. */
  hero: number;
  team: Team;
  /** Muzzle position and aim, pitch and yaw in degrees. */
  x: number;
  y: number;
  z: number;
  pitch: number;
  yaw: number;
}

/** A lane trooper's life, from spawn to death. */
export interface Unit {
  handle: number;
  /** First confirmed dead sample in replay ticks. Absent on despawn or replay cutoff. */
  deathTick?: number;
  dormantTick?: number;
  team: Team;
  /** Index of its first sample; units are sampled every Replay.unitStride samples. */
  start: number;
  /** One health value per unit sample, ending before death. */
  health?: Uint16Array;
  maxHealth?: number;
  /** x, y, z, yaw in degrees, per sample. */
  pos: Int16Array;
}

/** A recorded interval on [tick, end). World effects have no target hero. */
export interface ActiveEffect {
  tick: number;
  end: number;
  from: number;
  to?: number;
  ability: string;
  phase?: 'warning' | 'immobilized';
  stacks?: { tick: number; count: number }[];
  armor?: { tick: number; remaining: number; max: number }[];
}

export interface PulseField extends ActiveEffect {
  x: number;
  y: number;
  z: number;
  launch?: Shot;
  pulses: { tick: number; radius: number }[];
}

export interface ParticleLink extends ActiveEffect {
  to: number;
}

export interface ModifierEffect extends ActiveEffect {
  to: number;
}

/** An ability's projectile, from launch to impact. */
export interface Projectile {
  team: Team;
  hero?: number;
  /** Internal name when the replay identifies the ability unambiguously. */
  ability?: string;
  /** Particle radius in Source units, not a limit on contact distance. */
  radius: number;
  /** Positions at the damage packet, before this tick's entity updates. */
  pulses?: { tick: number; from: [number, number, number]; to: [number, number, number]; damage: number; absorbed: number }[];
  /** Index of its first sample. */
  start: number;
  /** x, y, z per sample. */
  pos: Float32Array;
}

/** A span of zipline cable between two nodes. */
export interface Zipline {
  /** Initial owner. A span is unclaimed unless both endpoints belong to the same team. */
  team: Team;
  states?: { tick: number; team: Team }[];
  /** A cubic Bézier: start, two control points and end, x, y, z each. */
  curve: number[];
}

export interface ReplayParser {
  /** onProgress receives the fraction of the file consumed, 0..1, and onHero each hero as it first appears. */
  parse(file: Blob, onProgress: (fraction: number) => void, onHero?: (heroId: number) => void): Promise<Replay>;
}

export type WorkerMessage =
  | { type: 'progress'; percent: number }
  | { type: 'hero'; heroId: number }
  | { type: 'done'; replay: Replay }
  | { type: 'error'; message: string };
