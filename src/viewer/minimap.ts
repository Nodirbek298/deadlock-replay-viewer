import type { Fight } from '../replay/fights.ts';
import { isStanding, sampleHero } from '../replay/sample.ts';
import type { HeroState } from '../replay/sample.ts';
import type { Replay } from '../replay/types.ts';
import { heroIcon } from './hud.ts';
import { MAP_EXTENT, teamColor } from './scene.ts';

const ICON_RADIUS = 10;

/** Returns a draw function for a top-down view with north (+Y) up. */
export function createMinimap(canvas: HTMLCanvasElement, replay: Replay, fights: Fight[]) {
  const size = canvas.clientWidth;
  const scale = Math.min(devicePixelRatio, 2);
  canvas.width = canvas.height = size * scale;
  const ctx = canvas.getContext('2d')!;
  const state = {} as HeroState;
  const icons = replay.heroes.map(({ heroId }) => Object.assign(new Image(), { src: heroIcon(heroId) }));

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
      const r = ICON_RADIUS;
      ctx.fillStyle = teamColor(hero.team);
      // A pointer toward where the hero looks, under its icon.
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(yaw) * (r + 6), y - Math.sin(yaw) * (r + 6));
      ctx.lineTo(x + Math.cos(yaw + 0.7) * r, y - Math.sin(yaw + 0.7) * r);
      ctx.lineTo(x + Math.cos(yaw - 0.7) * r, y - Math.sin(yaw - 0.7) * r);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#0b0d11';
      ctx.beginPath();
      ctx.arc(x, y, r - 2, 0, Math.PI * 2);
      ctx.fill();
      if (icons[index].complete && icons[index].naturalWidth) ctx.drawImage(icons[index], x - r, y - r, r * 2, r * 2);
      if (index === selected) {
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, r + 1.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    });
  };
}
