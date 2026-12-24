import type { Fight } from '../replay/fights.ts';
import { formatClock, isStanding, sampleHero, sampleUnit } from '../replay/sample.ts';
import type { HeroState, UnitState } from '../replay/sample.ts';
import type { Objective, Replay, Unit, UnitTarget } from '../replay/types.ts';
import { campRemaining, lastAtOrBefore, objectiveStatus, ziplineTeams } from '../replay/timeline.ts';
import { heroImage, mapImage } from './icons.ts';
import { MAP_EXTENT } from './stage.ts';

function projection({ minimapBounds }: Replay) {
  const { minX, maxX, minY, maxY } = minimapBounds ??
    { minX: -MAP_EXTENT, maxX: MAP_EXTENT, minY: -MAP_EXTENT, maxY: MAP_EXTENT };
  return {
    mapX: (x: number) => (x - minX) / (maxX - minX),
    mapY: (y: number) => (maxY - y) / (maxY - minY),
  };
}

export function minimapHeroAt(
  replay: Replay | null | undefined, tick: number, xFraction: number, yFraction: number, radiusFraction: number,
) {
  if (!replay || Math.hypot(xFraction - 0.5, yFraction - 0.5) > 0.5) return -1;
  const { mapX, mapY } = projection(replay);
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

const laneColor = (team: number) => ['#e7b659', '#5b79e6'][team] ?? '#c8c8c8';

// The game lays its symbols out on a map of this many pixels.
const MAP_SIZE = 360;

/** The size and artwork of an objective, as an outline and a fill that shrinks with its health. */
const OBJECTIVES: Partial<Record<Objective['kind'], [number, string]>> = {
  Guardian: [40, 'boss'], 'Base Guardian': [40, 'boss'], Walker: [64, 'boss_t2'], Shrine: [32, 'boss_t2'], Patron: [80, 'patron'],
};

const campSymbol = ({ kind, npc = '' }: UnitTarget) => kind === 'Mid Boss' ? 'midboss' : kind !== 'Neutral' ? 'vault'
  : /weak/.test(npc) ? 'camp_small' : /strong/.test(npc) ? 'camp_large' : 'camp_medium';

/** Returns a draw function for a top-down view with north (+Y) up. */
export function createMinimap(canvas: HTMLCanvasElement, replay: Replay, fights: Fight[], requestDraw?: () => void) {
  let size = 0;
  const teamsAt = ziplineTeams(replay.ziplines);
  let teams: number[];
  const ctx = canvas.getContext('2d')!;
  const state = {} as HeroState;
  const symbols = new Map<string, HTMLImageElement>();
  const decoded = new Set<string>();
  const symbol = (name: string) => {
    if (!symbols.has(name)) {
      symbols.set(name, mapImage(name, () => {
        decoded.add(name);
        requestDraw?.();
      }));
    }
    return decoded.has(name) ? symbols.get(name) : undefined;
  };
  const plan = mapImage('plan', () => {
    size = 0;
    requestDraw?.();
  });
  const icons = replay.heroes.map(({ heroId }) => heroImage(heroId, '', true));
  if (requestDraw) for (const icon of icons) icon.onload = requestDraw;

  const { mapX, mapY } = projection(replay);
  const px = (x: number) => mapX(x) * size;
  const py = (y: number) => mapY(y) * size;

  const routes = document.createElement('canvas');
  function redraw(width: number, pixels: number, owners: number[]) {
    size = width;
    teams = owners;
    canvas.width = canvas.height = routes.width = routes.height = pixels;
    const lanes = routes.getContext('2d')!;
    lanes.scale(pixels / size, pixels / size);
    if (plan.naturalWidth) lanes.drawImage(plan, 0, 0, size, size);
    lanes.lineCap = 'round';
    for (const side of [-1, 0, 1]) {
      lanes.beginPath();
      for (let i = 0; i < teams.length; i++) {
        if (teams[i] !== side) continue;
        const { curve } = replay.ziplines[i];
        lanes.moveTo(px(curve[0]), py(curve[1]));
        lanes.bezierCurveTo(px(curve[3]), py(curve[4]), px(curve[6]), py(curve[7]), px(curve[9]), py(curve[10]));
      }
      lanes.lineWidth = size * 0.011;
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

  function mark(name: string, x: number, y: number, pixels: number, dim = 1) {
    const icon = symbol(name);
    if (!icon) return;
    const width = pixels / MAP_SIZE * size;
    ctx.globalAlpha = dim;
    ctx.drawImage(icon, x - width / 2, y - width / 2, width, width);
    ctx.globalAlpha = 1;
  }

  const tints = new Map<string, HTMLCanvasElement>();
  function tinted(name: string, team: number) {
    const icon = symbol(name);
    if (!icon) return;
    let layer = tints.get(name + team);
    if (!layer) {
      tints.set(name + team, layer = document.createElement('canvas'));
      const { naturalWidth: w, naturalHeight: h } = icon;
      layer.width = w;
      layer.height = h;
      const paint = layer.getContext('2d')!;
      paint.drawImage(icon, 0, 0);
      paint.globalCompositeOperation = 'multiply';
      paint.fillStyle = laneColor(team);
      paint.fillRect(0, 0, w, h);
      paint.globalCompositeOperation = 'destination-in';
      paint.drawImage(icon, 0, 0);
    }
    return layer;
  }

  function objectiveMark(name: string, team: number, x: number, y: number, pixels: number, health: number) {
    const outline = tinted(name, team);
    const fill = tinted(name + '_fill', team);
    if (!outline || !fill) return;
    const width = pixels / MAP_SIZE * size;
    ctx.save();
    ctx.translate(x, y);
    if (name === 'patron' && team === 0) ctx.rotate(Math.PI);
    ctx.drawImage(outline, -width / 2, -width / 2, width, width);
    ctx.beginPath();
    ctx.rect(-width / 2, width / 2 - width * health, width, width * health);
    ctx.clip();
    ctx.drawImage(fill, -width / 2, -width / 2, width, width);
    ctx.restore();
  }

  function healthArc(x: number, y: number, r: number, health: number, maxHealth: number, color: string) {
    const fraction = health / Math.max(maxHealth, health);
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, -Math.PI / 2, Math.PI * (2 * fraction - 0.5));
    ctx.stroke();
  }

  return (tick: number, selected: number, expanded = false, pointer?: { x: number; y: number }) => {
    const width = canvas.clientWidth;
    if (!width) return;
    const pixels = Math.round(width * Math.max(1.5, Math.min(devicePixelRatio, 3)));
    const owners = teamsAt(tick);
    if (size !== width || canvas.width !== pixels || teams !== owners) redraw(width, pixels, owners);
    const scale = pixels / size;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, size, size);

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
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (expanded) {
      for (const pickup of replay.pickups ?? []) {
        if (lastAtOrBefore(pickup.states, tick)?.active) mark(pickup.kind, px(pickup.x), py(pickup.y), pickup.kind === 'snack' ? 8 : 14);
      }
    }
    const camps: { x: number; y: number }[] = [];
    const gap = size * 0.036;
    for (const target of replay.neutrals ?? []) {
      if (tick >= (target.until ?? Infinity) || target.team >= 0) continue;
      const current = lastAtOrBefore(target.states, tick);
      if (!current?.health) continue;
      const x = px(current.x);
      const y = py(current.y);
      if (camps.some(c => Math.hypot(c.x - x, c.y - y) < gap)) continue;
      camps.push({ x, y });
      mark(campSymbol(target), x, y, target.kind === 'Mid Boss' ? 64 : 24);
    }
    for (const shop of replay.shops ?? []) {
      if (lastAtOrBefore(shop.states, tick)?.open) mark('shop', px(shop.x), py(shop.y), 18);
    }
    if (expanded && replay.camps?.length) {
      const now = replay.clock[Math.floor(tick / replay.ticksPerSample)];
      ctx.font = '800 ' + Math.max(10, size * 0.019) + 'px system-ui';
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#070807';
      for (const camp of replay.camps) {
        const left = campRemaining(camp, tick, now);
        if (!left || (!camp.boss && left > 60)) continue;
        const x = px(camp.x);
        const y = py(camp.y);
        if (camp.boss) mark('midboss', x, y, 64, 0.25);
        else if (camps.some(c => Math.hypot(c.x - x, c.y - y) < gap)) continue;
        camps.push({ x, y });
        const text = camp.boss ? formatClock(left) : String(left);
        ctx.fillStyle = camp.boss ? '#ffd998' : '#b9ecd1';
        ctx.strokeText(text, x, y);
        ctx.fillText(text, x, y);
      }
    }
    ctx.lineWidth = 1.5;
    let focus: { x: number; y: number; distance: number; text: string; color: string } | undefined;
    for (const objective of replay.objectives) {
      if (!isStanding(objective, tick)) continue;
      const { kind, team } = objective;
      const [pixels, art] = OBJECTIVES[kind] ?? [64, 'midboss'];
      const { state, core, transforming, name } = objectiveStatus(objective, tick);
      if (state && !state.health && !transforming) continue;
      const position = core ?? state ?? objective;
      const x = px(position.x);
      const y = py(position.y);
      const radius = pixels / MAP_SIZE * size / 3;
      if (expanded && pointer && state) {
        const distance = Math.hypot(pointer.x - x, pointer.y - y);
        if (distance <= radius + 4 && (!focus || distance < focus.distance)) {
          const text = transforming ? name : name + '  ' + state.health + ' / ' + state.maxHealth;
          focus = { x, y, distance, text, color: laneColor(team) };
        }
      }
      const health = state && !transforming ? Math.min(1, state.health / state.maxHealth) : 1;
      if (kind === 'Mid Boss') mark(art, x, y, pixels);
      else if (kind === 'Patron') {
        objectiveMark('patron', team, px(objective.x), py(objective.y), pixels, core || transforming ? 0 : health);
        objectiveMark('patron_core', team, x, y, pixels, core ? health : 1);
      } else objectiveMark(art, team, x, y, pixels, health);
    }
    ctx.globalAlpha = 0.6;
    ctx.strokeStyle = '#fff';
    for (const fight of fights) {
      if (!expanded || tick < fight.startTick || tick > fight.endTick) continue;
      ctx.beginPath();
      ctx.arc(px(fight.x), py(fight.y), Math.max(8, px(fight.radius) - px(0)), 0, Math.PI * 2);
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
      ctx.lineWidth = 1.75;
      healthArc(x, y, r, state.health, state.maxHealth, color);
      if (index === selected) {
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(x, y, r + 2, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    if (focus) {
      const font = Math.max(10, size * 0.024);
      ctx.font = 'bold ' + font + 'px system-ui';
      const w = Math.min(size * 0.75, ctx.measureText(focus.text).width + 16);
      const y = Math.max(size * 0.33, Math.min(size * 0.67, focus.y + (focus.y < size / 2 ? 2.5 : -2.5) * font));
      const half = Math.sqrt((size / 2) ** 2 - (Math.abs(y - size / 2) + font) ** 2) - w / 2;
      const x = Math.max(size / 2 - half, Math.min(size / 2 + half, focus.x));
      ctx.fillStyle = '#101213f5';
      ctx.fillRect(x - w / 2, y - font, w, 2 * font);
      ctx.fillStyle = focus.color;
      ctx.fillText(focus.text, x, y, w - 12);
    }
  };
}
