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
}

export interface Kill {
  tick: number;
  /** Index into Replay.heroes. */
  victim: number;
  /** Index into Replay.heroes, or -1 when the killer was not a hero. */
  killer: number;
}

export interface Objective {
  kind: string;
  team: Team;
  x: number;
  y: number;
  z: number;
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
  objectives: Objective[];
}

export interface ReplayParser {
  /** onProgress receives the fraction of the file consumed, 0..1. */
  parse(file: Blob, onProgress: (fraction: number) => void): Promise<Replay>;
}

export type WorkerMessage =
  | { type: 'progress'; percent: number }
  | { type: 'done'; replay: Replay }
  | { type: 'error'; message: string };
