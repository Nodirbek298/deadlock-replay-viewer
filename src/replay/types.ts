/** 0 = Amber (Hidden King), 1 = Sapphire (Archmother), -1 = neutral. */
export type Team = number;

/** A value that holds from this tick until the next change. */
export interface Change<T> {
  tick: number;
  value: T;
}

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
  /** Known from a full count and any subsequent confirmed grants. */
  capacity?: number;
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
  /** How much of the hero's own value `from` and `to` stand in for, rather than add to: 1 for an absolute one. */
  fromBase?: number;
  toBase?: number;
  duration: number;
  spring: number;
  bias: number;
}

export interface StaminaState {
  tick: number;
  /** Pips at tick `since`, which can precede the update that brought them. */
  value: number;
  since: number;
  max: number;
  /** Pips per tick, below zero while something drains them. */
  rate: number;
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
  /** Shop category bonuses, before what levels and items add. */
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

/** The animation tasks of a hero as the game ran them, once every RECIPE_STEP samples. */
export interface RecipeTrack {
  /** How many clips, bones and bone masks the numbers choose from. */
  sizes: number[];
  /** Index into Replay.topologies, or 0 when nothing was recorded. */
  topology: Uint16Array;
  /** Where the numbers of each recording end in `data`. They start where the ones before end. */
  ends: Uint32Array;
  data: Uint8Array;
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
  /** When the weapon's sights go up and down. */
  aiming?: { tick: number; active: boolean }[];
  stats?: HeroStats[];
  stamina?: StaminaState[];
  /** Body yaw, forward speed, leftward speed and accumulated stride time per sample. */
  motion: Float32Array;
  /** Agreement between two native animation tracks, in 1/65536 cycles. Zero means unavailable. */
  stridePhase?: Uint16Array;
  recipes?: RecipeTrack;
  /** When an ability put the hero in another body, by the name of its model, and back in the hero's own. */
  bodies?: { tick: number; body?: string }[];
  bodyRecipes?: Record<string, RecipeTrack | undefined>;
  /** When the game stopped and started drawing the hero, as while an effect stands in for the body. */
  hidden?: { tick: number; active: boolean }[];
  /** Of the pawn. 0 while dead or not yet spawned. */
  health: Uint16Array;
  /** The sample of each death, and the push it gave the body, which is 0 when nothing did. */
  deaths?: { sample: number; force: number[] }[];
  maxHealth: Uint16Array;
  /** Replay tick of the next respawn, set on each death. */
  respawns?: Change<number>[];
  /** Hero kills since the last death. */
  streaks?: Change<number>[];
  /** Whether the hero holds one of the team's rejuvenators. */
  rejuvenated?: Change<boolean>[];
  /** While away, the scoreboard keeps the values from the moment of the disconnect. */
  connection?: Change<'connected' | 'lost' | 'abandoned'>[];
  /** Spendable souls that are lost on death. */
  unsecured?: Change<number>[];
  /** Items queued for purchase, next first. */
  quickbuy?: Change<string[]>[];
  /** One-based index into the districts of gameRules.json, 0 outside of them. */
  district?: Change<number>[];
  /** Pending Bloodletting damage, separate from health already lost. */
  deferredDamage?: { tick: number; amount: number }[];
  /** What is left of the hero's shields, whenever that changes. */
  shield?: { tick: number; amount: number }[];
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
  /** Samples reaching for a cable, and the one where the tether caught it. Some let go without riding. */
  ziplineApproaches?: { start: number; latch?: number; end: number }[];
  /** Changes to the visible equipment and body parts. */
  meshGroups?: { tick: number; mask: bigint }[];
  alternateForm?: { tick: number; active: boolean }[];
  /** Each start and end of the game's combat state, which lasts until 3 seconds after the last damage. */
  combat?: { tick: number; active: boolean }[];
  signatures?: Signature[];
  /** Changes to signature cooldowns in replay ticks, keyed by ability subclass ID. */
  cooldowns?: Record<number, Cooldown[]>;
  /** Observed charge counts and the independent next refill timer, by subclass ID. */
  charges?: Record<number, ChargeState[]>;
  ultimate?: UltimateState[];
  /** Sample indices of confirmed midair launches, excluding wall jumps. */
  airJumps?: number[];
  /** Sample indices of kicks off a wall. */
  wallJumps?: number[];
  stances?: Stance[];
  /** Movement and combat flags per sample. */
  moves: Uint16Array;
}

/** Samples in which something else than the hero's own movement sets the pose. */
export interface Stance {
  /** Knocked down for a short, medium or long time, held still in place, or on a boosted zipline. */
  kind: 'small' | 'medium' | 'large' | 'frozen' | 'boosted';
  start: number;
  end: number;
  /** When it was to end, if something cut it short. */
  due?: number;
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

export type DamageType = 'spirit' | 'melee' | 'pure';

export interface BossKill {
  tick: number;
  /** Index into Replay.heroes, or -1 when the killer was not a hero. */
  killer: number;
  killerTeam: Team;
  kind: ObjectiveKind | 'Mid Boss';
  /** Entity index of a trooper that dealt the last hit. */
  trooper?: number;
  /** Side that lost it. */
  team: Team;
  lane?: number;
  ability?: string;
  gold?: number;
}

export interface SoulBag {
  tick: number;
  /** Indices into Replay.heroes. */
  hero: number;
  victim: number;
  gold: number;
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
  /** The kind of damage, unless it is a bullet's. */
  type?: DamageType;
  /** The game marks this hit to be shown with a big number, whatever its damage. */
  emphasized?: boolean;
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
  crit?: boolean;
  type?: DamageType;
  emphasized?: boolean;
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

/** What an entity is drawn as from `tick` on. */
export interface Look {
  tick: number;
  /** Name of a file in public/game/units, or empty for one that is not exported. */
  model: string;
  /** Material group, by the abilityId of its name, or 0 for the first. */
  skin: number;
  scale: number;
  /** Bits of the mesh groups shown. */
  mask: number;
  /** Some materials show that nothing can hurt it. */
  invulnerable: boolean;
}

/** What the game draws an entity with, from its first look until `until`, which can come long after its death. */
export interface Figure {
  looks: Look[];
  until: number;
  /** Rows of a tick and the x, y, z and yaw at it, unless what it belongs to has them. */
  path?: Float32Array;
  /** Whether it turns every way, with a quaternion in place of the yaw. */
  tumbles?: boolean;
  /** Rows of `width` words: a tick and the clips played at it, packed as in layers.ts. */
  poses: Uint32Array;
  width: number;
  /** Whether it died in the end, rather than being taken away. */
  breaks?: boolean;
}

/** Something that stands where it is until somebody breaks it. */
export interface Prop extends Look {
  x: number;
  y: number;
  z: number;
  /** Pitch, yaw and roll. */
  angles: [number, number, number];
  /** The tick it breaks at, if it does. */
  until?: number;
}

export interface UnitTarget {
  figure?: Figure;
  handle?: number;
  /** Exclusive end of this lifetime, including dormancy and despawn. */
  until?: number;
  kind: ObjectiveKind | 'Trooper' | 'Neutral' | 'Sinner’s Sacrifice' | 'Sentry' | 'Chess Piece' | 'Slide Trap';
  team: Team;
  npc?: string;
  ability?: string;
  height: number;
  /** Corners of an objective's collision box, relative to where it stands and never turned. */
  box?: { min: [number, number, number]; max: [number, number, number] };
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
  /** The kind of damage, unless it is a bullet's. */
  type?: DamageType;
  /** The game marks this hit to be shown with a big number, whatever its damage. */
  emphasized?: boolean;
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
  /** Paid for killing a hero. */
  heroKill?: boolean;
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
  /** Zero when shields took the whole hit. */
  damage: number;
  crit?: boolean;
  /** The hit before resistances and shields. */
  preDamage?: number;
  /** Anything else counts as weapon damage. */
  type?: 'spirit' | 'pure';
  /** Bloodletting's delayed damage, which the game leaves out of the damage report. */
  deferred?: true;
  /** World yaw in degrees from the victim back toward the damage source. */
  sourceYaw?: number;
  periodicAbility?: string;
  kind: 'Gun damage' | 'Alt gun damage' | 'Melee' | 'Trooper' | 'Medic trooper' | 'Melee trooper' | 'Ability' | 'Zap' |
    'Damage' | 'Melee damage' | 'Environmental damage' | 'Poison damage' |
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
  /** The game's lane number, which its map uses to place the icon. */
  lane?: number;
  x: number;
  y: number;
  z: number;
  states: { tick: number; open: boolean }[];
}

export interface Objective {
  target?: UnitTarget;
  phases?: { tick: number; phase: number; aliveState: number }[];
  /** Each change of whether damage is ignored, as while no troopers are near. */
  invulnerable?: { tick: number; on: boolean }[];
  figure?: Figure;
  core?: { tick: number; x: number; y: number; z: number; height: number; figure?: Figure };
  npc?: string;
  kind: ObjectiveKind;
  team: Team;
  lane?: number;
  x: number;
  y: number;
  z: number;
  /** Facing, in degrees about Z. */
  yaw: number;
  spawnTick: number;
  destroyedTick: number | null;
}

/** A bullet's way through the air, as an anchor of effects. */
export interface Flight {
  anchor: number;
  tick: number;
  from: number[];
  /** Units per second at the start, and by how much gravity adds to them downwards each second. */
  way: number[];
  fall: number;
  /** Whether the demo tells where it ended. Otherwise it ends at the first wall. */
  struck?: boolean;
}

/** Every particle effect the game played. Instance i owns the control point changes from first[i] up to first[i + 1]. */
export interface EffectStream {
  /** Base 36 resource IDs, as in public/game/fx/index.json. */
  ids: string[];
  effect: Uint16Array;
  tick: Uint32Array;
  /** When the game told the effect to end or removed its owner, or -1. */
  stop: Int32Array;
  /** 1 if it was removed on the spot instead of being left to finish, ORPHANED if its owner was removed. */
  cut: Uint8Array;
  first: Uint32Array;
  at: Uint32Array;
  /** Control point, MODEL + point, SETUP, SIDE, SLIDING, or SHOWN with place x telling whether the effect is drawn. */
  point: Uint8Array;
  /** Index into anchors, or -1 for a place in the world. */
  anchor: Int32Array;
  /** Attachment point of the anchor's model counted from 1, or 0 for its origin. */
  attachment: Uint8Array;
  /** Position, or offset from the anchor's origin where the server had the attachment. */
  place: Float32Array;
  /** Index into turns, or -1. */
  turn: Int32Array;
  turns: Float32Array;
  /** Entity handles. */
  anchors: Uint32Array;
  /** Index into Replay.heroes of each anchor, or -1. */
  heroes: Int8Array;
  /** Names of the setups in the effects' files that SETUP rows refer to. */
  setups: string[];
  /** Unit names that MODEL rows select by one-based attachment index. */
  models: string[];
  /** Rows of tick, x, y, z, yaw and pitch for anchors that are no hero, trooper or objective. */
  tracks: { anchor: number; rows: Float32Array }[];
  flights: Flight[];
}

/** Flashes of damage and healing on bodies, by tick. */
export interface FlashStream {
  tick: Uint32Array;
  /** Index into src/viewer/damageFlashes.json. */
  kind: Uint8Array;
  /** Indices into Replay.heroes, or -1: whose doing it was, whose body or unit it was done to, and which hero's body flashes. */
  from: Int8Array;
  to: Int8Array;
  hero: Int8Array;
  /** Entity handle of the body. */
  handle: Uint32Array;
  /** Where it was hit, from its origin. NaN if that is not known. */
  at: Float32Array;
}

/** Sample i describes the game at tick i * ticksPerSample. */
export interface Replay {
  matchId?: string;
  tickRate: number;
  ticksPerSample: number;
  sampleCount: number;
  /** First tick with a match to show. Clips cut from a longer replay keep its tick numbers. */
  firstTick?: number;
  /** Where the clip asks playback to begin. */
  startTick?: number;
  /** Match clock per sample, in seconds. Negative before the match starts. */
  clock: Float32Array;
  heroes: HeroTrack[];
  /** Types and inputs of the tasks in the heroes' recipes, from src/replay/recipe.ts. */
  topologies?: (Uint8Array | undefined)[];
  kills: Kill[];
  bossKills?: BossKill[];
  soulBags?: SoulBag[];
  /** Per team, the rejuvenators still held and the tick they expire. */
  rejuvenators?: Change<{ count: number; until: number }>[][];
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
  /** What stands in the world but for the units and objectives, which have theirs. */
  figures?: Figure[];
  props?: Prop[];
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
  itemModifiers?: ModifierEffect[];
  effects?: EffectStream;
  flashes?: FlashStream;
}

/** One shot of a hero's or NPC's weapon. */
export interface Shot {
  weapon?: number;
  /** Whether a particle effect shows it in the air. */
  effect?: true;
  /** Entity handle, including the serial to distinguish reused indices. */
  trooper?: number;
  /** Non-lane shooter, such as a neutral or sentry. */
  npcHandle?: number;
  maxRange?: number;
  /** What this shot changes of its weapon: units per second, share of gravity and number of bullets. */
  speed?: number;
  gravity?: number;
  count?: number;
  /** Degrees by which the bullets of a shotgun may stray. */
  spread?: number;
  /** Whether it goes on through what it hits. */
  pierces?: true;
  /** Resource ids, in base 36, of the tracer flown instead of the weapon's and of those flown with it, by a mask of bullets. */
  tracer?: string;
  extra?: { id: string; bullets?: number }[];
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
  figure?: Figure;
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
  /** Reported expiry at each refresh, or zero while inside an aura. */
  expires?: Change<number>[];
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
  /** Set if the demo tells what it looks like: an effect of the stream, or nothing. */
  effect?: boolean;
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
  parse(file: Blob, onProgress: (fraction: number) => void, onHero?: (heroId: number, team: Team) => void): Promise<Replay>;
}

export type WorkerMessage =
  | { type: 'progress'; percent: number }
  | { type: 'hero'; heroId: number; team: Team }
  | { type: 'done'; replay: Replay }
  | { type: 'error'; message: string };
