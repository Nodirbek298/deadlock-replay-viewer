import type { Fight } from '../replay/fights.ts';
import { isStanding, sampleHero } from '../replay/sample.ts';
import type { HeroState } from '../replay/sample.ts';
import type { Replay } from '../replay/types.ts';
import { MAP_EXTENT, teamColor } from './scene.ts';

/** Returns a draw function for a top-down view with north (+Y) up. */
export function createMinimap(canvas: HTMLCanvasElement, replay: Replay, fights: Fight[]) {
  const size = canvas.clientWidth;
  const scale = Math.min(devicePixelRatio, 2);
  canvas.width = canvas.height = size * scale;
  const ctx = canvas.getContext('2d')!;
  const state = {} as HeroState;

  const px = (x: number) => ((x / MAP_EXTENT + 1) * size) / 2;
  const py = (y: number) => ((1 - y / MAP_EXTENT) * size) / 2;

  return (tick: number, selected: number) => {
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, size, size);

    ctx.globalAlpha = 0.6;
    for (const objective of replay.objectives) {
      if (!isStanding(objective, tick)) continue;
      ctx.fillStyle = teamColor(objective.team);
      ctx.fillRect(px(objective.x) - 3, py(objective.y) - 3, 6, 6);
    }
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    for (const fight of fights) {
      if (tick < fight.startTick || tick > fight.endTick) continue;
      ctx.beginPath();
      ctx.arc(px(fight.x), py(fight.y), Math.max(8, (fight.radius * size) / (2 * MAP_EXTENT)), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    replay.heroes.forEach((hero, index) => {
      sampleHero(replay, hero, tick, state);
      if (!state.health) return;
      const x = px(state.x);
      const y = py(state.y);
      const yaw = (state.yaw * Math.PI) / 180;
      ctx.fillStyle = ctx.strokeStyle = teamColor(hero.team);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(yaw) * 9, y - Math.sin(yaw) * 9);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
      if (index === selected) {
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(x, y, 6.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    });
  };
}
