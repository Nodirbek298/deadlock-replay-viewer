import type { Fight } from '../replay/fights.ts';
import { isStanding, sampleHero, sampleUnit } from '../replay/sample.ts';
import type { HeroState, UnitState } from '../replay/sample.ts';
import type { Replay, Unit } from '../replay/types.ts';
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

  const routes = document.createElement('canvas');
  routes.width = routes.height = canvas.width;
  const lanes = routes.getContext('2d')!;
  lanes.scale(scale, scale);
  lanes.lineCap = 'round';
  for (const side of [-1, 0, 1]) {
    lanes.beginPath();
    for (const { team, curve } of replay.ziplines) {
      if (team !== side) continue;
      lanes.moveTo(px(curve[0]), py(curve[1]));
      lanes.bezierCurveTo(px(curve[3]), py(curve[4]), px(curve[6]), py(curve[7]), px(curve[9]), py(curve[10]));
    }
    lanes.globalAlpha = 0.55;
    lanes.lineWidth = 5;
    lanes.strokeStyle = '#0b0d11';
    lanes.stroke();
    lanes.lineWidth = 1.75;
    lanes.strokeStyle = teamColor(side);
    lanes.stroke();
  }

  const waves: Unit[][] = [];
  const step = replay.ticksPerSample * replay.unitStride;
  const soldier = {} as UnitState;
  for (const unit of replay.units) {
    const end = unit.deathTick ?? unit.dormantTick ?? (unit.start + unit.pos.length / 4 - 1) * step;
    for (let second = Math.floor(unit.start * step / replay.tickRate); second <= end / replay.tickRate; second++) {
      (waves[second] ??= []).push(unit);
    }
  }

  return (tick: number, selected: number) => {
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, size, size);

    ctx.drawImage(routes, 0, 0, size, size);
    ctx.strokeStyle = '#0b0d11';
    ctx.lineWidth = 1;
    for (const unit of waves[Math.floor(tick / replay.tickRate)] ?? []) {
      if (tick >= (unit.deathTick ?? Infinity) || !sampleUnit(replay, unit, tick, soldier)) continue;
      ctx.fillStyle = teamColor(unit.team);
      ctx.beginPath();
      ctx.arc(px(soldier.x), py(soldier.y), 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.lineWidth = 1.5;
    for (const objective of replay.objectives) {
      if (!isStanding(objective, tick)) continue;
      const { kind, team } = objective;
      const x = px(objective.x);
      const y = py(objective.y);
      ctx.fillStyle = teamColor(team);
      ctx.beginPath();
      if (kind === 'Patron' || kind === 'Mid Boss' || kind === 'Shrine') {
        const r = kind === 'Shrine' ? 4 : 6;
        ctx.moveTo(x, y - r);
        ctx.lineTo(x + r, y);
        ctx.lineTo(x, y + r);
        ctx.lineTo(x - r, y);
        ctx.closePath();
      } else {
        const r = kind === 'Walker' ? 4 : kind === 'Base Guardian' ? 2 : 3;
        ctx.rect(x - r, y - r, 2 * r, 2 * r);
      }
      ctx.fill();
      ctx.stroke();
      if (kind === 'Walker' || kind === 'Patron' || kind === 'Mid Boss') {
        ctx.fillStyle = '#0b0d11';
        ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
      }
    }
    ctx.globalAlpha = 0.6;
    ctx.strokeStyle = '#fff';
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
      const yaw = (state.cameraYaw * Math.PI) / 180;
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
