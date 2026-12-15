import type { Replay } from './types.ts';

export interface Fight {
  startTick: number;
  endTick: number;
  /** Mean position of the damage taken, in Source units. */
  x: number;
  y: number;
  z: number;
  /** Farthest participant from the center, at any point in the fight. */
  radius: number;
  /** Indices into Replay.heroes. */
  heroes: number[];
  /** Indices into Replay.kills. */
  kills: number[];
  /** Health lost by heroes on each team. */
  damage: [number, number];
}

// A hero losing health with an enemy hero this close is in a fight.
const ENGAGE_RANGE = 1500;
// Combat this close in time and space belongs to the same fight.
const GAP_SECONDS = 3;
const MERGE_RANGE = 3000;
// Smaller trades are lane harass, not fights.
const MIN_DAMAGE = 2500;
const MIN_HEROES = 3;

interface Open extends Fight {
  lastSample: number;
  points: number;
  members: Set<number>;
}

/** Fights between heroes, in order of their start. */
export function findFights(replay: Replay): Fight[] {
  const { heroes, ticksPerSample, tickRate } = replay;
  const gap = (GAP_SECONDS * tickRate) / ticksPerSample;
  const fights: Fight[] = [];
  let open: Open[] = [];

  const close = (fight: Open) => {
    const { lastSample, points, members, ...rest } = fight;
    fight.heroes = [...members].sort((a, b) => a - b);
    fight.endTick = lastSample * ticksPerSample;
    fight.kills = replay.kills.flatMap((kill, index) =>
      kill.tick >= fight.startTick && kill.tick <= fight.endTick + ticksPerSample && members.has(kill.victim) ? [index] : [],
    );
    if (rest.damage[0] + rest.damage[1] >= MIN_DAMAGE && members.size >= MIN_HEROES || fight.kills.length) {
      fights.push({ ...rest, heroes: fight.heroes, endTick: fight.endTick, kills: fight.kills });
    }
  };

  for (let i = 1; i < replay.sampleCount; i++) {
    open = open.filter((fight) => (i - fight.lastSample > gap ? (close(fight), false) : true));

    heroes.forEach((hero, h) => {
      // Measured at the previous sample, where a hero who just died still stands.
      const before = hero.health[i - 1];
      const lost = before - hero.health[i];
      if (!before || lost <= 0) return;
      const x = hero.pos[(i - 1) * 3], y = hero.pos[(i - 1) * 3 + 1], z = hero.pos[(i - 1) * 3 + 2];
      const enemies = heroes.flatMap((enemy, e) =>
        enemy.team !== hero.team && enemy.health[i - 1] &&
        Math.hypot(enemy.pos[(i - 1) * 3] - x, enemy.pos[(i - 1) * 3 + 1] - y) < ENGAGE_RANGE ? [e] : [],
      );
      if (!enemies.length) return;

      let fight = open.find((f) => Math.hypot(f.x - x, f.y - y) < MERGE_RANGE);
      if (!fight) {
        fight = {
          startTick: (i - 1) * ticksPerSample, endTick: 0, x, y, z, radius: 0, heroes: [], kills: [],
          damage: [0, 0], lastSample: i, points: 0, members: new Set(),
        };
        open.push(fight);
      }
      fight.points++;
      fight.x += (x - fight.x) / fight.points;
      fight.y += (y - fight.y) / fight.points;
      fight.z += (z - fight.z) / fight.points;
      fight.lastSample = i;
      fight.damage[hero.team] += lost;
      for (const member of [h, ...enemies]) {
        fight.members.add(member);
        const p = heroes[member].pos;
        fight.radius = Math.max(fight.radius, Math.hypot(p[(i - 1) * 3] - fight.x, p[(i - 1) * 3 + 1] - fight.y));
      }
    });
  }
  open.forEach(close);
  return fights.sort((a, b) => a.startTick - b.startTick);
}
