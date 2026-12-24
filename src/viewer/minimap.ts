import type { Fight } from '../replay/fights.ts';
import { formatClock, isStanding, sampleHero, sampleUnit } from '../replay/sample.ts';
import type { HeroState, UnitState } from '../replay/sample.ts';
import type { Replay, Unit } from '../replay/types.ts';
import { campRemaining, lastAtOrBefore, objectiveStatus, ziplineTeams } from '../replay/timeline.ts';
import { heroImage, mapImage, unitImages } from './icons.ts';
import { teamColor } from './scene.ts';
import { MAP_EXTENT } from './stage.ts';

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

const laneColor = (team: number) => team === 0 ? '#f5bd5d' : team === 1 ? '#648cff' : teamColor(team);

/** Returns a draw function for a top-down view with north (+Y) up. */
export function createMinimap(canvas: HTMLCanvasElement, replay: Replay, fights: Fight[], requestDraw?: () => void) {
  let size = 0;
  const teamsAt = ziplineTeams(replay.ziplines);
  let teams: number[];
  let surface: MapHeight | undefined;
  let terrain: HTMLCanvasElement | undefined;
  const ctx = canvas.getContext('2d')!;
  const state = {} as HeroState;
  const iconFor = unitImages(requestDraw);
  const markers = {
    shop: mapImage('shop', requestDraw),
    snack: mapImage('snack', requestDraw),
    bridge: mapImage('bridge', requestDraw),
  };
  const icons = replay.heroes.map(({ heroId }) => heroImage(heroId, '', true));
  if (requestDraw) for (const icon of icons) icon.onload = requestDraw;

  const { mapX, mapY } = projection(replay);
  const px = (x: number) => mapX(x) * size;
  const py = (y: number) => mapY(y) * size;

  const routes = document.createElement('canvas');
  function redraw(width: number, pixels: number, owners: number[], heights?: MapHeight) {
    size = width;
    teams = owners;
    if (surface !== heights) {
      surface = heights;
      terrain = heights && streetPlan(heights);
    }
    canvas.width = canvas.height = routes.width = routes.height = pixels;
    const lanes = routes.getContext('2d')!;
    lanes.scale(pixels / size, pixels / size);
    lanes.fillStyle = '#020404';
    lanes.fillRect(0, 0, size, size);
    if (terrain) {
      const left = px(-MAP_EXTENT), top = py(MAP_EXTENT);
      lanes.drawImage(terrain, left, top, px(MAP_EXTENT) - left, py(-MAP_EXTENT) - top);
    }
    lanes.lineCap = 'round';
    for (const side of [-1, 0, 1]) {
      lanes.beginPath();
      for (let i = 0; i < teams.length; i++) {
        if (teams[i] !== side) continue;
        const { curve } = replay.ziplines[i];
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

  function marker(kind: keyof typeof markers, text: string, x: number, y: number, width: number) {
    const icon = markers[kind];
    if (icon?.naturalWidth) {
      const height = width * icon.naturalHeight / icon.naturalWidth;
      ctx.drawImage(icon, x - width / 2, y - height / 2, width, height);
    } else {
      ctx.strokeText(text, x, y);
      ctx.fillText(text, x, y);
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

  function healthArc(x: number, y: number, r: number, health: number, maxHealth: number, color: string) {
    const fraction = health / Math.max(maxHealth, health);
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, -Math.PI / 2, Math.PI * (2 * fraction - 0.5));
    ctx.stroke();
  }

  return (tick: number, selected: number, heights?: MapHeight, expanded = false, pointer?: { x: number; y: number }) => {
    const width = canvas.clientWidth;
    if (!width) return;
    const pixels = Math.round(width * Math.max(1.5, Math.min(devicePixelRatio, 3)));
    const owners = teamsAt(tick);
    if (size !== width || canvas.width !== pixels || surface !== heights || teams !== owners) redraw(width, pixels, owners, heights);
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
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (expanded && replay.pickups?.length) {
      ctx.strokeStyle = '#070807';
      ctx.lineWidth = 3;
      for (const pickup of replay.pickups) {
        if (!lastAtOrBefore(pickup.states, tick)?.active) continue;
        const snack = pickup.kind === 'snack';
        const width = Math.max(10, size * (snack ? 0.021 : 0.03));
        ctx.font = '900 ' + (snack ? width : Math.max(10, size * 0.018)) + 'px system-ui';
        ctx.fillStyle = snack ? '#96e4bd' : '#ffce7d';
        marker(pickup.kind, snack ? '+' : 'Buff', px(pickup.x), py(pickup.y), width);
      }
    }
    ctx.lineWidth = 1;
    const camps: { x: number; y: number }[] = [];
    const radius = expanded ? Math.max(6, size * 0.014) : Math.max(3, size * 0.018);
    for (const target of replay.neutrals ?? []) {
      if (tick >= (target.until ?? Infinity) || (!expanded && target.team >= 0)) continue;
      const current = lastAtOrBefore(target.states, tick);
      if (!current?.health) continue;
      const x = px(current.x);
      const y = py(current.y);
      if (camps.some(c => (c.x - x) ** 2 + (c.y - y) ** 2 < (2 * radius + 1) ** 2)) continue;
      const icon = iconFor(target);
      if (!icon?.naturalWidth) continue;
      camps.push({ x, y });
      badge(icon, x, y, radius, target.team < 0 ? '#82dbad' : laneColor(target.team));
    }
    if (replay.shops?.length) {
      const width = Math.max(10, size * 0.051);
      ctx.font = '800 ' + Math.max(7, size * 0.021) + 'px system-ui';
      const half = markers.shop?.naturalWidth ? width / 2 : ctx.measureText('Shop').width / 2;
      ctx.strokeStyle = '#07110d';
      ctx.fillStyle = '#7affad';
      ctx.lineWidth = 2;
      for (const shop of replay.shops) {
        if (!lastAtOrBefore(shop.states, tick)?.open) continue;
        let x = px(shop.x);
        const y = py(shop.y);
        for (const tower of replay.objectives) {
          if (tower.kind !== 'Guardian' || !isStanding(tower, tick) || Math.abs(y - py(tower.y)) >= width) continue;
          const dx = x - px(tower.x);
          if (Math.abs(dx) < width) x = px(tower.x) + (dx < 0 ? -width : width);
        }
        const edge = Math.sqrt(Math.max(0, (size / 2) ** 2 - (Math.abs(y - size / 2) + width / 2) ** 2));
        const margin = size / 2 - edge + half + 1;
        x = Math.max(margin, Math.min(size - margin, x));
        if (expanded) camps.push({ x, y });
        marker('shop', 'Shop', x, y, width);
      }
    }
    if (expanded && replay.camps?.length) {
      const now = replay.clock[Math.floor(tick / replay.ticksPerSample)];
      ctx.font = '800 ' + Math.max(10, size * 0.019) + 'px system-ui';
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#070807';
      for (const camp of replay.camps) {
        const left = campRemaining(camp, tick, now);
        if (!left || (!camp.boss && left > 60)) continue;
        const x = camp.boss ? size * 0.32 : px(camp.x);
        const y = camp.boss ? size * 0.19 : py(camp.y);
        if (!camp.boss && camps.some(c => Math.abs(c.x - x) < 3 * radius && Math.abs(c.y - y) < 2 * radius)) continue;
        camps.push({ x, y });
        const text = camp.boss ? 'Mid Boss ' + formatClock(left) : String(left);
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
      const { state, core, transforming, name } = objectiveStatus(objective, tick);
      if (state && !state.health && !transforming) continue;
      const position = core ?? state ?? objective;
      const x = px(position.x);
      const y = py(position.y);
      const r = (kind === 'Walker' || kind === 'Patron' ? 6.5 : kind === 'Base Guardian' ? 3 : 4) * size / 240;
      const icon = iconFor(objective);
      const color = laneColor(team);
      const artwork = icon?.naturalWidth && (expanded || r >= 5);
      const radius = artwork ? Math.max(7, r * 1.2) : r * Math.SQRT2 + 1;
      if (expanded && pointer && state) {
        const distance = Math.hypot(pointer.x - x, pointer.y - y);
        if (distance <= radius + 4 && (!focus || distance < focus.distance)) {
          const text = transforming ? name : name + '  ' + state.health + ' / ' + state.maxHealth;
          focus = { x, y, distance, text, color };
        }
      }
      const partial = !transforming && state && state.health < state.maxHealth;
      if (artwork) {
        badge(icon, x, y, radius, partial || transforming ? '#0b0d11' : color);
      } else {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.PI / 4);
        ctx.strokeStyle = '#0b0d11';
        ctx.fillStyle = color;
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
      if (partial) {
        ctx.lineWidth = expanded ? 2.5 : 2;
        ctx.strokeStyle = '#0b0d11';
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.stroke();
        healthArc(x, y, radius, state.health, state.maxHealth, color);
        ctx.lineWidth = 1.5;
      }
    }
    ctx.globalAlpha = 0.6;
    ctx.strokeStyle = '#fff';
    for (const fight of fights) {
      if (tick < fight.startTick || tick > fight.endTick) continue;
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
    ctx.restore();
  };
}
