import type { Fight } from '../replay/fights.ts';
import { formatClock, isStanding, sampleHero, sampleUnit } from '../replay/sample.ts';
import type { HeroState, UnitState } from '../replay/sample.ts';
import type { HeroTrack, Objective, Replay, Unit, UnitTarget } from '../replay/types.ts';
import { campRemaining, lastAtOrBefore, objectiveStatus, ziplineTeams } from '../replay/timeline.ts';
import { watchSize } from './frames.ts';
import { heroImage, mapImage } from './icons.ts';
import { MAP_EXTENT } from './stage.ts';

/** The share of the plate that the map leaves free on each side. */
export const MAP_INSET = 0.05;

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
  if (!replay || Math.hypot(xFraction - 0.5, yFraction - 0.5) > 0.5 / (1 - 2 * MAP_INSET)) return -1;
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

export const laneColor = (team: number) => ['#e7b659', '#5b79e6'][team] ?? '#c8c8c8';
const heroColor = (team: number) => ['#d4860b', '#4d75c3'][team] ?? '#c8c8c8';

// The game lays its symbols out on a map of this many pixels.
const MAP_SIZE = 360;

/** World units the game moves an icon away from the middle of the map, from m_MiniMapOffsets in generic_data.vdata. */
const OFFSETS: Partial<Record<Objective['kind'], [number, number]>> = {
  Patron: [0, 1000], Shrine: [0, 400], 'Base Guardian': [500, 0],
};
const SHOP_OFFSETS: Record<number, [number, number] | undefined> = { 0: [-3000, -1800], 1: [600, -100], 6: [-800, 200] };
const MIDDLE_LANE = 4;

/** The size and artwork of an objective, as an outline and a fill that shrinks with its health. */
const OBJECTIVES: Partial<Record<Objective['kind'], [number, string]>> = {
  Guardian: [40, 'boss'], 'Base Guardian': [40, 'boss'], Walker: [64, 'boss_t2'], Shrine: [32, 'boss_t2'], Patron: [80, 'patron'],
};

interface Focus {
  x: number;
  y: number;
  distance: number;
  text: string;
  color: string;
}

const campSymbol = ({ kind, npc = '' }: UnitTarget) => kind === 'Mid Boss' ? 'midboss' : kind !== 'Neutral' ? 'vault'
  : /weak/.test(npc) ? 'camp_small' : /strong/.test(npc) ? 'camp_large' : 'camp_medium';

/** A camp can contain weaker companions. Match its first spawn before any of them move away. */
export function campCountdown(replay: Replay) {
  const camps = (replay.camps ?? []).filter(camp => !camp.boss).map(camp => {
    const spawned = camp.timers.find(timer => !timer.at)?.tick;
    const group = new Set((replay.neutrals ?? []).filter(({ states: [first] }) =>
      first && first.tick === spawned && Math.hypot(first.x - camp.x, first.y - camp.y) < 300).map(campSymbol));
    const icon = (['vault', 'camp_large', 'camp_medium', 'camp_small'] as const).find(key => group.has(key));
    return { camp, icon };
  });
  return (tick: number, now: number) => {
    let next: typeof camps[number] | undefined;
    let soonest = Infinity;
    for (const entry of camps) {
      const at = lastAtOrBefore(entry.camp.timers, tick)?.at;
      if (at && at > now && at < soonest) {
        next = entry;
        soonest = at;
      }
    }
    return { left: next ? Math.ceil(soonest - now) : 0, icon: next?.icon };
  };
}

/** Returns a draw function for a top-down view with north (+Y) up. */
export function createMinimap(canvas: HTMLCanvasElement, replay: Replay, fights: Fight[], requestDraw?: () => void) {
  let plate = 0;
  let size = 0;
  const teamsAt = ziplineTeams(replay.ziplines);
  let teams: number[];
  const frame = watchSize(canvas, requestDraw);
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
  const plan = mapImage('plan', requestDraw);
  const icons = replay.heroes.map(({ heroId }) => heroImage(heroId, '', true));
  if (requestDraw) for (const icon of icons) icon.onload = requestDraw;

  const { mapX, mapY } = projection(replay);
  const px = (x: number) => mapX(x) * size;
  const py = (y: number) => mapY(y) * size;

  const routes = document.createElement('canvas');
  function redraw(width: number, pixels: number, owners: number[]) {
    plate = width;
    size = width * (1 - 2 * MAP_INSET);
    teams = owners;
    canvas.width = canvas.height = routes.width = routes.height = pixels;
    const lanes = routes.getContext('2d')!;
    lanes.setTransform(pixels / plate, 0, 0, pixels / plate, pixels * MAP_INSET, pixels * MAP_INSET);
    lanes.lineCap = 'round';
    lanes.lineWidth = Math.max(1, size * 2 / MAP_SIZE);
    for (const side of [0, 1]) {
      lanes.beginPath();
      for (let i = 0; i < teams.length; i++) {
        if (teams[i] !== side) continue;
        const { curve } = replay.ziplines[i];
        lanes.moveTo(px(curve[0]), py(curve[1]));
        lanes.bezierCurveTo(px(curve[3]), py(curve[4]), px(curve[6]), py(curve[7]), px(curve[9]), py(curve[10]));
      }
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

  // The two guardians of a base lane share one icon.
  const objectives: Objective[][] = [];
  const midBosses: Objective[][] = [];
  for (const objective of replay.objectives) {
    const pair = objective.kind === 'Base Guardian' && objective.lane !== undefined &&
      objectives.find(([o]) => o.kind === objective.kind && o.team === objective.team && o.lane === objective.lane);
    if (pair) pair.push(objective);
    else (objective.kind === 'Mid Boss' ? midBosses : objectives).push([objective]);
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
  function tinted(name: string, color: string) {
    const icon = symbol(name);
    if (!icon) return;
    let layer = tints.get(name + color);
    if (!layer) {
      tints.set(name + color, layer = document.createElement('canvas'));
      const { naturalWidth: w, naturalHeight: h } = icon;
      layer.width = w;
      layer.height = h;
      const paint = layer.getContext('2d')!;
      paint.drawImage(icon, 0, 0);
      // A multiply blend would color the art's soft black edge as well.
      const art = paint.getImageData(0, 0, w, h);
      const wash = parseInt(color.slice(1), 16);
      for (let i = 0; i < art.data.length; i += 4) {
        art.data[i] *= (wash >> 16) / 255;
        art.data[i + 1] *= (wash >> 8 & 255) / 255;
        art.data[i + 2] *= (wash & 255) / 255;
      }
      paint.putImageData(art, 0, 0);
    }
    return layer;
  }

  function objectiveMark(name: string, team: number, x: number, y: number, pixels: number, health: number) {
    const outline = tinted(name, laneColor(team));
    const fill = tinted(name + '_fill', laneColor(team));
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

  function drawHero(index: number, tick: number) {
    const hero = replay.heroes[index];
    sampleHero(replay, hero, tick, state);
    if (!state.health) return;
    const x = px(state.x);
    const y = py(state.y);
    const r = Math.max(7, size * 0.035);
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = heroColor(hero.team);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    const icon = icons[index];
    if (!icon.complete || !icon.naturalWidth) return;
    const side = Math.min(icon.naturalWidth, icon.naturalHeight);
    const inner = r * 0.85;
    ctx.save();
    ctx.clip();
    ctx.drawImage(icon, 0, 0, side, side, x - inner, y - inner, inner * 2, inner * 2);
    ctx.restore();
  }

  function drawCone(hero: HeroTrack, tick: number) {
    sampleHero(replay, hero, tick, state);
    const cone = state.health && tinted('cone', '#9dffdc');
    if (!cone) return;
    const reach = size * 0.65;
    ctx.save();
    ctx.globalAlpha = 0.4;
    ctx.translate(px(state.x), py(state.y));
    ctx.rotate(-state.cameraYaw * Math.PI / 180);
    ctx.drawImage(cone, -reach / 2, -reach / 2, reach, reach);
    ctx.restore();
  }

  /** Returns the objective nearest to the pointer, out of these and `focus`. */
  function drawObjectives(groups: Objective[][], tick: number, pointer?: { x: number; y: number }, focus?: Focus) {
    for (const group of groups) {
      const { kind, team } = group[0];
      const [pixels, art] = OBJECTIVES[kind] ?? [64, 'midboss'];
      let standing: ReturnType<typeof objectiveStatus> | undefined;
      let wx = 0;
      let wy = 0;
      let health = 0;
      let maxHealth = 0;
      for (const objective of group) {
        const status = objectiveStatus(objective, tick);
        wx += objective.x / group.length;
        wy += objective.y / group.length;
        maxHealth += status.state?.maxHealth ?? 0;
        if (!isStanding(objective, tick) || (status.state && !status.state.health && !status.transforming)) continue;
        standing ??= status;
        health += status.state?.health ?? 0;
      }
      if (!standing) continue;
      const { state, core, transforming, name } = standing;
      const [right, up] = OFFSETS[kind] ?? [0, 0];
      const dx = group[0].lane === MIDDLE_LANE ? 0 : Math.sign(wx) * right;
      const dy = Math.sign(wy) * up;
      const homeX = px(wx + dx);
      const homeY = py(wy + dy);
      const x = core ? px(core.x + dx) : homeX;
      const y = core ? py(core.y + dy) : homeY;
      const radius = pixels / MAP_SIZE * size / 3;
      if (pointer && state) {
        const distance = Math.hypot(pointer.x - x, pointer.y - y);
        if (distance <= radius + 4 && (!focus || distance < focus.distance)) {
          const text = transforming ? name : name + '  ' + health + ' / ' + maxHealth;
          focus = { x, y, distance, text, color: laneColor(team) };
        }
      }
      const fill = state && !transforming ? Math.min(1, health / maxHealth) : 1;
      if (kind === 'Mid Boss') mark(art, x, y, pixels);
      else if (kind === 'Patron') {
        objectiveMark('patron', team, homeX, homeY, pixels, core || transforming ? 0 : fill);
        objectiveMark('patron_core', team, x, y, pixels, core ? fill : 1);
      } else objectiveMark(art, team, x, y, pixels, fill);
    }
    return focus;
  }

  return (tick: number, selected: number, expanded = false, pointer?: { x: number; y: number }) => {
    const width = frame.clientWidth;
    if (!width) return;
    const pixels = Math.round(width * Math.max(1.5, Math.min(devicePixelRatio, 3)));
    const owners = teamsAt(tick);
    if (plate !== width || canvas.width !== pixels || teams !== owners) redraw(width, pixels, owners);
    ctx.setTransform(pixels / plate, 0, 0, pixels / plate, pixels * MAP_INSET, pixels * MAP_INSET);
    const inset = plate * MAP_INSET;
    ctx.clearRect(-inset, -inset, plate, plate);

    const followed = replay.heroes[selected];
    if (followed) drawCone(followed, tick);
    if (plan.naturalWidth) ctx.drawImage(plan, 0, 0, size, size);
    // The game cuts only cables and troopers off at the edge of the map. They start behind the Patron's arc.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, size, size);
    ctx.clip();
    ctx.drawImage(routes, -inset, -inset, plate, plate);
    const dot = Math.max(1.5, size * 2 / MAP_SIZE);
    for (const unit of waves[Math.floor(tick / replay.tickRate)] ?? []) {
      if (tick >= (unit.deathTick ?? Infinity) || !sampleUnit(replay, unit, tick, soldier)) continue;
      ctx.fillStyle = laneColor(unit.team);
      ctx.beginPath();
      ctx.arc(px(soldier.x), py(soldier.y), dot, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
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
      if (!lastAtOrBefore(shop.states, tick)?.open) continue;
      const [dx, dy] = SHOP_OFFSETS[shop.lane ?? -1] ?? [0, 0];
      mark('shop', px(shop.x + Math.sign(shop.x) * dx), py(shop.y + Math.sign(shop.y) * dy), 18);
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
    const hover = expanded ? pointer : undefined;
    const boss = drawObjectives(midBosses, tick, hover);
    for (const enemies of [true, false]) {
      for (let i = 0; i < replay.heroes.length; i++) {
        if (i !== selected && (replay.heroes[i].team !== followed?.team) === enemies) drawHero(i, tick);
      }
    }

    const focus = drawObjectives(objectives, tick, hover, boss);
    ctx.lineWidth = 1.5;
    ctx.globalAlpha = 0.6;
    ctx.strokeStyle = '#fff';
    for (const fight of fights) {
      if (!expanded || tick < fight.startTick || tick > fight.endTick) continue;
      ctx.beginPath();
      ctx.arc(px(fight.x), py(fight.y), Math.max(8, px(fight.radius) - px(0)), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    if (followed) drawHero(selected, tick);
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
