/** 0 = Amber (Hidden King), 1 = Sapphire (Archmother), -1 = neutral. */
export type Team = number;

export interface HeroTrack {
  player: string;
  /** m_nHeroID; names the model file in public/game/heroes/. */
  heroId: number;
  hero: string;
  team: Team;
  /** x, y, z per sample, in Source units with Z up. */
  pos: Float32Array;
  /** Eye pitch, yaw per sample, in degrees. */
  ang: Float32Array;
  /** 0 while dead or not yet spawned. */
  health: Uint16Array;
  maxHealth: Uint16Array;
  /** Souls earned so far (net worth), per sample. */
  souls: Uint32Array;
  /** ON_GROUND, DUCKED and ZIPLINE bits per sample. */
  moves: Uint8Array;
}

export const ON_GROUND = 1;
/** Crouched or sliding. */
export const DUCKED = 2;
export const ZIPLINE = 4;

export interface Kill {
  tick: number;
  /** Index into Replay.heroes. */
  victim: number;
  /** Index into Replay.heroes, or -1 when the killer was not a hero. */
  killer: number;
}

/** Damage one hero dealt another within one sample. */
export interface Hit {
  tick: number;
  /** Indices into Replay.heroes. */
  attacker: number;
  victim: number;
  damage: number;
}

export interface Cast {
  tick: number;
  /** Index into Replay.heroes. */
  hero: number;
  /** The game's internal name, e.g. citadel_ability_chrono_pulse_grenade. */
  ability: string;
}

export interface Objective {
  kind: string;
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
  tickRate: number;
  ticksPerSample: number;
  sampleCount: number;
  /** Match clock per sample, in seconds. Negative before the match starts. */
  clock: Float32Array;
  heroes: HeroTrack[];
  kills: Kill[];
  /** In order of tick. */
  hits: Hit[];
  /** Signature abilities only, in order of tick. */
  casts: Cast[];
  objectives: Objective[];
  ziplines: Zipline[];
  /** In order of tick. */
  shots: Shot[];
  unitStride: number;
  units: Unit[];
  projectiles: Projectile[];
}

/** One shot of a hero's or trooper's weapon. */
export interface Shot {
  tick: number;
  /** Index into Replay.heroes, or -1 for a trooper. */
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
  team: Team;
  /** Index of its first sample; units are sampled every Replay.unitStride samples. */
  start: number;
  /** x, y, z, yaw in degrees, per sample. */
  pos: Int16Array;
}

/** An ability's projectile, from launch to impact. */
export interface Projectile {
  team: Team;
  /** Size of its effect, in Source units. */
  radius: number;
  /** Index of its first sample. */
  start: number;
  /** x, y, z per sample. */
  pos: Float32Array;
}

/** A span of zipline cable between two nodes. */
export interface Zipline {
  team: Team;
  /** A cubic Bézier: start, two control points and end, x, y, z each. */
  curve: number[];
}

export interface ReplayParser {
  /** onProgress receives the fraction of the file consumed, 0..1. */
  parse(file: Blob, onProgress: (fraction: number) => void): Promise<Replay>;
}

export type WorkerMessage =
  | { type: 'progress'; percent: number }
  | { type: 'done'; replay: Replay }
  | { type: 'error'; message: string };
