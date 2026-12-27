import { deademParser } from './deadem.ts';
import type { ReplayParser, WorkerMessage } from './types.ts';

// The only place that names a backend.
const parser: ReplayParser = deademParser;

const post = (message: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

self.onmessage = async ({ data: file }: MessageEvent<Blob>) => {
  try {
    let percent = -1;
    const replay = await parser.parse(file, (fraction) => {
      const next = Math.floor(fraction * 100);
      if (next !== percent) post({ type: 'progress', percent: (percent = next) });
    }, (heroId, team) => post({ type: 'hero', heroId, team }));
    const arrays = [
      replay.clock,
      ...replay.heroes.flatMap((h) => [h.pos, h.ang, h.motion, h.moves, h.health, h.maxHealth, h.souls]),
      ...replay.heroes.flatMap((h) => h.view ? [h.view] : []),
      ...replay.heroes.flatMap((h) => h.balance ? [h.balance] : []),
      ...replay.heroes.flatMap((h) => h.unlocked ? [h.unlocked] : []),
      ...replay.heroes.flatMap((h) => h.ammo ? [h.ammo] : []),
      ...replay.heroes.flatMap((h) => h.stridePhase ? [h.stridePhase] : []),
      ...replay.heroes.flatMap((h) => [h.recipes, ...Object.values(h.bodyRecipes ?? {})])
        .flatMap((recipes) => recipes ? [recipes.topology, recipes.ends, recipes.data] : []),
      ...replay.units.flatMap((unit) => unit.health ? [unit.pos, unit.health] : [unit.pos]),
      ...(replay.soulOrbs ?? []).map((orb) => orb.pos),
      ...replay.projectiles.map((projectile) => projectile.pos),
      ...Object.values(replay.effects ?? {}).filter((value) => ArrayBuffer.isView(value)),
      ...(replay.effects?.tracks ?? []).map((track) => track.rows),
    ];
    post({ type: 'done', replay }, arrays.map((array) => array.buffer));
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
