import type { Fight } from '../replay/fights.ts';
import { isStanding, sampleHero, sampleUnit } from '../replay/sample.ts';
import type { HeroState, UnitState } from '../replay/sample.ts';
import type { Replay, Unit } from '../replay/types.ts';
import { lastAtOrBefore } from '../replay/timeline.ts';
import { heroImage, unitImages } from './icons.ts';
import { MAP_EXTENT, teamColor } from './scene.ts';

interface MapHeight {
  width: number;
  height: number;
  data: Float32Array;
}

// Reuse the map's top-surface heights. Texture rows run south to north.
function streetPlan({ width, height, data }: MapHeight) {
  const layer = document.createElement('canvas');
  layer.width = width / 2;
  layer.height = height / 2;
  const ctx = layer.getContext('2d')!;
  const image = ctx.createImageData(layer.width, layer.height);
  for (let y = 0; y < layer.height; y++) {
    const dy = (2 * y + 1) / layer.height - 1;
    for (let x = 0; x < layer.width; x++) {
      const i = (height - 2 - y * 2) * width + x * 2;
      const z = data[i];
      if (z < -10000) continue;
      const edge = Math.abs(z - data[i + 1]) > 480 || Math.abs(z - data[i + width]) > 480;
      const dx = (2 * x + 1) / layer.width - 1;
      const light = Math.max(0, 1 - dx * dx - dy * dy);
      const level = edge ? 44 + 26 * light : z > 1300 ? 5 : 6 + 34 * light * light;
      const k = (y * layer.width + x) * 4;
      image.data[k] = level * 0.52;
      image.data[k + 1] = level;
      image.data[k + 2] = level * 0.88;
      image.data[k + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return layer;
}

const mapX = (x: number) => (1 + x / MAP_EXTENT) / 2;
const mapY = (y: number) => (1 - y / MAP_EXTENT) / 2;

export function minimapHeroAt(
  replay: Replay | null | undefined, tick: number, xFraction: number, yFraction: number, radiusFraction: number,
) {
  if (!replay || Math.hypot(xFraction - 0.5, yFraction - 0.5) > 0.5) return -1;
  let nearest = -1;
  let best = Infinity;
  const state = {} as HeroState;
  for (let i = 0; i < replay.heroes.length; i++) {
    sampleHero(replay, replay.heroes[i], tick, state);
    if (!state.health) continue;
    const distance = Math.hypot(mapX(state.x) - xFraction, mapY(state.y) - yFraction);
    if (distance <= radiusFraction && distance < best) {
      best = distance;
      nearest = i;
    }
  }
  return nearest;
}

const laneColor = (team: number) => team === 0 ? '#f5bd5d' : team === 1 ? '#648cff' : teamColor(team);

/** Returns a draw function for a top-down view with north (+Y) up. */
export function createMinimap(canvas: HTMLCanvasElement, replay: Replay, fights: Fight[], requestDraw?: () => void) {
  let size = 0;
  let surface: MapHeight | undefined;
  const ctx = canvas.getContext('2d')!;
  const state = {} as HeroState;
  const iconFor = unitImages(requestDraw);
  const icons = replay.heroes.map(({ heroId }) => heroImage(heroId, '', true));
  if (requestDraw) for (const icon of icons) icon.onload = requestDraw;

  const px = (x: number) => mapX(x) * size;
  const py = (y: number) => mapY(y) * size;

  const routes = document.createElement('canvas');
  function redraw(width: number, pixels: number, heights?: MapHeight) {
    size = width;
    surface = heights;
    canvas.width = canvas.height = routes.width = routes.height = pixels;
    const lanes = routes.getContext('2d')!;
    lanes.scale(pixels / size, pixels / size);
    lanes.fillStyle = '#020404';
    lanes.fillRect(0, 0, size, size);
    if (heights) lanes.drawImage(streetPlan(heights), 0, 0, size, size);
    lanes.lineCap = 'round';
    for (const side of [-1, 0, 1]) {
      lanes.beginPath();
      for (const { team, curve } of replay.ziplines) {
        if (team !== side) continue;
        lanes.moveTo(px(curve[0]), py(curve[1]));
        lanes.bezierCurveTo(px(curve[3]), py(curve[4]), px(curve[6]), py(curve[7]), px(curve[9]), py(curve[10]));
      }
      lanes.lineWidth = size * 0.014;
      lanes.strokeStyle = '#020404';
      lanes.stroke();
      lanes.lineWidth = Math.max(1, size * 0.005);
      lanes.strokeStyle = laneColor(side);
      lanes.stroke();
    }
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

  function badge(icon: HTMLImageElement, x: number, y: number, r: number, color: string) {
    ctx.fillStyle = '#100f0c';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.drawImage(icon, x - r, y - r, r * 2, r * 2);
    ctx.strokeStyle = color;
    ctx.stroke();
  }

  return (tick: number, selected: number, heights?: MapHeight, expanded = false) => {
    const width = canvas.clientWidth;
    if (!width) return;
    const pixels = Math.round(width * Math.max(1.5, Math.min(devicePixelRatio, 3)));
    if (size !== width || canvas.width !== pixels || surface !== heights) redraw(width, pixels, heights);
    const scale = pixels / size;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, size, size);

    ctx.save();
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(routes, 0, 0, size, size);
    ctx.strokeStyle = '#0b0d11';
    ctx.lineWidth = 1;
    for (const unit of waves[Math.floor(tick / replay.tickRate)] ?? []) {
      if (tick >= (unit.deathTick ?? Infinity) || !sampleUnit(replay, unit, tick, soldier)) continue;
      ctx.fillStyle = laneColor(unit.team);
      ctx.beginPath();
      ctx.arc(px(soldier.x), py(soldier.y), 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    if (expanded) {
      const camps: { x: number; y: number }[] = [];
      const r = Math.max(6, size * 0.014);
      for (const target of replay.neutrals ?? []) {
        if (tick >= (target.until ?? Infinity)) continue;
        const state = lastAtOrBefore(target.states, tick);
        if (!state?.health) continue;
        const x = px(state.x);
        const y = py(state.y);
        if (camps.some((camp) => (camp.x - x) ** 2 + (camp.y - y) ** 2 < (2 * r + 1) ** 2)) continue;
        const icon = iconFor(target);
        if (!icon?.naturalWidth) continue;
        camps.push({ x, y });
        badge(icon, x, y, r, target.team < 0 ? '#b6ad92' : laneColor(target.team));
      }
    }
    ctx.lineWidth = 1.5;
    for (const objective of replay.objectives) {
      if (!isStanding(objective, tick)) continue;
      const { kind, team } = objective;
      const x = px(objective.x);
      const y = py(objective.y);
      const r = (kind === 'Walker' || kind === 'Patron' ? 6.5 : kind === 'Base Guardian' ? 3 : 4) * size / 240;
      const icon = iconFor(objective);
      if (icon?.naturalWidth && (expanded || r >= 5)) {
        badge(icon, x, y, Math.max(7, r * 1.2), laneColor(team));
        continue;
      }
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.PI / 4);
      ctx.strokeStyle = '#0b0d11';
      ctx.fillStyle = laneColor(team);
      ctx.beginPath();
      ctx.rect(-r, -r, r * 2, r * 2);
      ctx.fill();
      ctx.stroke();
      if (kind !== 'Guardian' && kind !== 'Base Guardian') {
        ctx.fillStyle = '#050809';
        ctx.fillRect(-r / 2, -r / 2, r, r);
      }
      ctx.restore();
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

    // Draw the followed portrait last when teammates overlap.
    for (let i = 0; i <= replay.heroes.length; i++) {
      const index = i === replay.heroes.length ? selected : i;
      const hero = replay.heroes[index];
      if (!hero || i === selected) continue;
      sampleHero(replay, hero, tick, state);
      if (!state.health) continue;
      const x = px(state.x);
      const y = py(state.y);
      const yaw = (state.cameraYaw * Math.PI) / 180;
      const r = Math.max(7, size * 0.037);
      const color = laneColor(hero.team);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(yaw) * r * 1.7, y - Math.sin(yaw) * r * 1.7);
      ctx.lineTo(x + Math.cos(yaw + 0.55) * r, y - Math.sin(yaw + 0.55) * r);
      ctx.lineTo(x + Math.cos(yaw - 0.55) * r, y - Math.sin(yaw - 0.55) * r);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = '#0b0d11';
      ctx.fill();
      ctx.save();
      ctx.clip();
      const icon = icons[index];
      if (icon.complete && icon.naturalWidth) {
        const side = Math.min(icon.naturalWidth, icon.naturalHeight);
        ctx.drawImage(icon, 0, 0, side, side, x - r, y - r, r * 2, r * 2);
      }
      ctx.restore();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      const fraction = state.health / Math.max(state.maxHealth, state.health);
      ctx.arc(x, y, r, -Math.PI / 2, Math.PI * (2 * fraction - 0.5));
      ctx.stroke();
      if (index === selected) {
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(x, y, r + 2, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.restore();
  };
}
