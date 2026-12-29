import * as THREE from 'three';

import { sampleHero, sampleUnit } from '../replay/sample.ts';
import type { HeroState, UnitState } from '../replay/sample.ts';
import { firstAtOrAfter, lastAtOrBefore } from '../replay/timeline.ts';
import type { Absorption, Hit, IncomingDamage, OrbHit, Replay, Unit, UnitHit } from '../replay/types.ts';
import { watchSize } from './frames.ts';
import { hitPosition } from './hits.ts';
import { hudImage, unitImages } from './icons.ts';
import { heroAnchor, hudRow, plateScale, statusOf, unitAt } from './plates.ts';

interface DamageShare {
  damage: number;
  /** The damage before resistances and shields, NaN when a hit did not record it. */
  before: number;
}

export interface DamageShares {
  weapon: DamageShare;
  /** Spirit and pure damage. */
  spirit: DamageShare;
  pure: number;
}

export interface DamageSource extends IncomingDamage, DamageShares {
  count: number;
  preDamage: number;
}

export function sumShares(sources: DamageShares[]) {
  const sum: DamageShares = { weapon: { damage: 0, before: 0 }, spirit: { damage: 0, before: 0 }, pure: 0 };
  for (const source of sources) {
    for (const type of ['weapon', 'spirit'] as const) {
      sum[type].damage += source[type].damage;
      sum[type].before += source[type].before;
    }
    sum.pure += source.pure;
  }
  return sum;
}

/** Percent taken off, negative for an increase. The game leaves out 3% and less. */
export function reduction(damage: number, before: number) {
  const percent = 100 - Math.trunc(100 * damage / before);
  return Math.abs(percent) > 3 ? percent : 0;
}

const COUNTER_SECONDS = 2;

/** What each source took off a hero since it last let up for two seconds, largest first, as counted under the hero's health. */
export function damageCounters(hits: readonly IncomingDamage[], tickRate: number) {
  const window = COUNTER_SECONDS * tickRate;
  const latest = new Map<number | string, { tick: number; since: number; source: number | string; hit: IncomingDamage; total: number }>();
  const counted = hits.map((hit) => {
    const source = hit.attacker >= 0 ? hit.attacker : hit.npc ?? hit.ability ?? hit.kind;
    const last = latest.get(source);
    const running = last && hit.tick - last.tick <= window ? last : { since: hit.tick, total: 0 };
    const count = { tick: hit.tick, since: running.since, source, hit, total: running.total + hit.damage };
    latest.set(source, count);
    return count;
  });
  return (tick: number) => {
    const rows: typeof counted = [];
    for (let i = firstAtOrAfter(counted, tick, false) - 1; i >= 0 && tick - counted[i].tick < window; i--) {
      if (!rows.some(({ source }) => source === counted[i].source)) rows.push(counted[i]);
    }
    return rows.sort((a, b) => b.total - a.total).slice(0, 4).map((row) => ({
      ...row, seen: Math.min(1, (tick - row.since) / tickRate / 0.2, (window + row.tick - tick) / tickRate / 0.2),
    }));
  };
}

export function damageReport(replay: Replay, hero: number) {
  const [taken, dealt] = (['victim', 'attacker'] as const).map(side => {
    const blocks = replay.absorptions?.filter(block => block[side] === hero) ?? [];
    const absorbed = [0];
    for (const block of blocks) absorbed.push(absorbed[absorbed.length - 1] + block.amount);
    return { hits: replay.incoming?.filter(hit => hit[side] === hero && !hit.deferred) ?? [], blocks, absorbed };
  });
  const { health } = replay.heroes[hero];
  const lives: { tick: number; end: number }[] = [];
  for (let i = 0; i < health.length; i++) {
    const tick = i * replay.ticksPerSample;
    if (health[i] && !health[i - 1]) lives.push({ tick, end: Infinity });
    else if (!health[i] && health[i - 1]) lives[lives.length - 1].end = tick;
  }
  let previousHits: IncomingDamage[] | undefined;
  let previousStart = -1;
  let previousEnd = -1;
  let rows: DamageSource[] = [];
  return (tick: number, seconds = 0, outgoing = false, full = false) => {
    const { hits, blocks, absorbed: totals } = outgoing ? dealt : taken;
    // The incoming report keeps the last death until the hero takes another hit.
    let last = lastAtOrBefore(taken.hits, tick)?.tick ?? 0;
    if (outgoing) last = Math.max(last, lastAtOrBefore(dealt.hits, tick)?.tick ?? 0);
    const shown = lastAtOrBefore(lives, last);
    const ended = !full && !!shown && shown.end <= tick;
    const until = ended ? Math.min(tick, shown.end + replay.tickRate) : tick;
    const since = seconds ? until - seconds * replay.tickRate : shown?.tick ?? 0;
    const absorbed = totals[firstAtOrAfter(blocks, until, false)] - totals[firstAtOrAfter(blocks, since)];
    const start = firstAtOrAfter(hits, since);
    const end = firstAtOrAfter(hits, until, false);
    if (hits === previousHits && start === previousStart && end === previousEnd) return { rows, absorbed, ended };
    previousHits = hits;
    previousStart = start;
    previousEnd = end;
    const bySource = new Map<string, DamageSource>();
    for (let i = start; i < end; i++) {
      const hit = hits[i];
      const key = `${hit.attacker}:${hit.kind}:${hit.ability ?? hit.npc ?? ''}`;
      let row = bySource.get(key);
      if (!row) {
        row = { ...hit, damage: 0, preDamage: 0, count: 0, ...sumShares([]) };
        bySource.set(key, row);
      }
      const share = hit.type ? row.spirit : row.weapon;
      const before = hit.preDamage ?? (hit.damage ? NaN : 0);
      share.damage += hit.damage;
      share.before += before;
      if (hit.type === 'pure') row.pure += hit.damage;
      row.damage += hit.damage;
      row.preDamage += before;
      row.count++;
    }
    rows = [...bySource.values()].sort((a, b) => b.damage - a.damage);
    return { rows, absorbed, ended };
  };
}

interface Burst {
  tick: number;
  hits: (Hit | UnitHit)[];
  marker?: Hit | UnitHit;
  anchor: THREE.Vector3;
  amount: number;
  age: number;
}

/** What each number over a hero or unit counts: the damage that got through and what a shield took of it. */
function damageNumbers(replay: Replay) {
  const hits = [...replay.hits, ...(replay.unitHits ?? [])].sort((a, b) => a.tick - b.tick);
  const key = ({ tick, attacker, victim, type }: Hit | Absorption) => [tick, attacker, victim, type].join();
  const blocked = new Map<string, Hit>();
  for (const block of replay.absorptions ?? []) {
    const { tick, attacker, victim, type, crit, emphasized } = block;
    if (attacker < 0 || attacker === victim) continue;
    const id = key(block);
    const group = blocked.get(id) ?? { tick, attacker, victim, type, damage: 0 };
    group.damage += Math.floor(block.amount);
    if (crit) group.crit = true;
    if (emphasized) group.emphasized = true;
    blocked.set(id, group);
  }
  if (!blocked.size) return hits;
  const numbers = hits.map((hit) => {
    const block = 'victim' in hit ? blocked.get(key(hit)) : undefined;
    if (!block) return hit;
    blocked.delete(key(block));
    return { ...hit, damage: hit.damage + block.damage, crit: hit.crit || block.crit, emphasized: hit.emphasized || block.emphasized };
  });
  for (const block of blocked.values()) if (block.damage) numbers.push(block);
  return numbers.sort((a, b) => a.tick - b.tick);
}

export function damageTimeline(replay: Replay, hits = damageNumbers(replay)) {
  const objectives = new Set(replay.objectives.map(({ target }) => target));
  const groups: Burst[] = [];
  const latest = new Map<string, Burst>();
  const point = new THREE.Vector3();
  for (const hit of hits) {
    const unit = 'handle' in hit;
    const key = hit.attacker + ':' + (unit ? 'u' + hit.handle : hit.victim);
    const prev = latest.get(key);
    if (unit) point.set(hit.x, hit.y, hit.z);
    else hitPosition(replay, hit, 64, point);
    const objective = unit && hit.target && objectives.has(hit.target);
    const window = unit && !objective ? 0.1 : 0.25;
    if (prev && hit.tick - prev.tick < replay.tickRate * window && (objective || prev.anchor.distanceToSquared(point) < 120 ** 2)) {
      prev.hits.push(hit);
    } else {
      const group = { tick: hit.tick, hits: [hit], anchor: point.clone(), amount: 0, age: 0 };
      latest.set(key, group);
      groups.push(group);
    }
  }

  const visible: Burst[] = [];
  return (tick: number, attacker = -1) => {
    visible.length = 0;
    for (let i = firstAtOrAfter(groups, tick, false) - 1; i >= 0; i--) {
      const group = groups[i];
      group.age = (tick - group.tick) / replay.tickRate;
      if (group.age >= 1) break;
      if (attacker >= 0 && group.hits[0].attacker !== attacker) continue;
      group.amount = 0;
      group.marker = undefined;
      for (const hit of group.hits) {
        if (hit.tick > tick) break;
        group.amount += hit.damage;
        if (hit.impact || hit.melee) group.marker = hit;
      }
      visible.push(group);
    }
    return visible;
  };
}

/** Adds up events of one key that start within `window` ticks, so each carries the sum so far. */
function runningTotals<T extends { tick: number; amount: number }>(events: T[], key: (event: T) => string, window: number) {
  const latest = new Map<string, { start: number; id: number; amount: number }>();
  return events.map((event, id) => {
    let group = latest.get(key(event));
    if (!group || event.tick - group.start >= window) latest.set(key(event), group = { start: event.tick, id, amount: 0 });
    group.amount += event.amount;
    return { ...event, amount: group.amount, start: group.start, group: group.id };
  });
}

/** Where the game puts a number over an objective, seen along `sight`: level with where it stands for a viewer
    inside its collision box, and otherwise where the box is closest to the line of sight. */
export function pointInSight(sight: THREE.Ray, feet: THREE.Vector3, box: THREE.Box3, out: THREE.Vector3) {
  const { origin, direction } = sight;
  if (box.containsPoint(origin)) {
    const level = ((feet.x - origin.x) * direction.x + (feet.y - origin.y) * direction.y) / (direction.x ** 2 + direction.y ** 2);
    if (level >= 0) return sight.at(level, out);
  }
  // Along the line the box first comes closer and then recedes, with a stretch in between where the line is inside.
  const turn = (past: (slope: number) => boolean) => {
    let near = 0;
    let far = origin.distanceTo(feet);
    for (let i = 0; i < 24; i++) {
      const middle = (near + far) / 2;
      sight.at(middle, out);
      const { x, y, z } = out;
      box.clampPoint(out, out);
      if (past((x - out.x) * direction.x + (y - out.y) * direction.y + (z - out.z) * direction.z)) far = middle;
      else near = middle;
    }
    return far;
  };
  sight.at((turn((slope) => slope >= 0) + turn((slope) => slope > 0)) / 2, out);
  return box.clampPoint(out, out);
}

interface NumberStyle {
  /** Colors at the hit and 0.3 s later. */
  from: [number, number, number];
  to: [number, number, number];
  x: number;
  y: number;
  size?: number;
  weight?: number;
  scale?: number;
}

// Sizes and offsets are pixels on a 1080-high screen.
const BULLET: NumberStyle = { from: [255, 209, 141], to: [157, 98, 11], x: 30, y: 10 };
const CRIT: NumberStyle = { from: [255, 239, 215], to: [255, 235, 84], x: 30, y: 10, weight: 700, scale: 1.3 };
const SPIRIT: NumberStyle = { from: [231, 200, 255], to: [206, 144, 255], x: 0, y: -10 };
const MELEE: NumberStyle = { ...BULLET, x: 20, y: 30, size: 34, weight: 700 };
const PURE: NumberStyle = { from: [221, 221, 221], to: [255, 255, 255], x: 25, y: 0, weight: 700 };
const HEALING: NumberStyle = { from: [211, 252, 150], to: [100, 151, 23], x: 0, y: -30, scale: 0.8 };
// Where numbers start and end sideways as they rise, one path after the other.
const DRIFTS = [[0, -20], [5, -10], [0, 0], [-5, 10], [-10, 20]];
const SOUL_HEIGHT = 35;
const SOUL_COLOR = '#70f8c1';
const FONT = '"Valve Oracle", system-ui, sans-serif';
const FONT_SIZE = 20;

const styleOf = ({ type, crit }: Hit | UnitHit) =>
  type === 'spirit' ? SPIRIT : type === 'melee' ? MELEE : type === 'pure' ? PURE : crit ? CRIT : BULLET;

export interface LabelBox {
  left: number; right: number; top: number; bottom: number;
  bar?: boolean;
}

export function createDamageOverlay(replay: Replay, ctx: CanvasRenderingContext2D, world: THREE.Object3D,
  camera: THREE.Camera, teamColor: (team: number) => string, requestDraw?: () => void,
  sightAt?: (hero: number, tick: number, sight: THREE.Ray) => void) {
  const { lerp, clamp } = THREE.MathUtils;
  const numbers = damageNumbers(replay);
  const damageAt = damageTimeline(replay, numbers);
  // Souls for a hero kill are told by the kill feed.
  const awards = runningTotals((replay.soulAwards ?? []).filter(({ heroKill }) => !heroKill),
    ({ hero, handle }) => `${hero}:${handle}`, replay.tickRate);
  const heals = runningTotals(replay.heals ?? [], ({ from, to }) => `${from}:${to}`, 0.1 * replay.tickRate);
  const shown = new Set<number>();
  const blocks = replay.absorptions ?? [];
  const incoming = replay.incoming?.filter(hit => hit.sourceYaw !== undefined && !hit.periodicAbility) ?? [];
  const bearings: number[] = [];
  const recipient = {} as HeroState;
  const frame = watchSize(ctx.canvas);
  const orbHits = replay.orbHits ?? [];
  const troopers = new Map<UnitHit, Unit | undefined>();
  const isTrooper = ({ target }: UnitHit) => !target || target.kind === 'Trooper';
  const labels: LabelBox[] = [];
  // Assign rapid hits once so older numbers never swap columns as others fade.
  const columns = new Uint8Array(numbers.length);
  const previous = new Map<string, number>();
  for (const [i, hit] of numbers.entries()) {
    if (hit.emphasized || hit.type === 'melee' || ('handle' in hit && (!isTrooper(hit) || hit.type))) continue;
    const key = hit.attacker + ':' + ('handle' in hit ? hit.handle : hit.victim + ':' + (hit.type ?? 'bullet'));
    const last = previous.get(key);
    if (last !== undefined && hit.tick - numbers[last].tick < replay.tickRate * 0.2) columns[i] = 1 - columns[last];
    previous.set(key, i);
  }
  const aims = new Map<UnitHit, THREE.Vector3>();
  const sight = new THREE.Ray();
  const box = new THREE.Box3();
  const state = {} as UnitState;
  const screen = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const iconFor = unitImages(requestDraw);
  const soul = requestDraw && hudImage('soul');
  let greenSoul: HTMLCanvasElement | undefined;
  let width = 0;
  let height = 0;
  let pixel = 1;
  if (requestDraw) Promise.all([400, 700].map((weight) => document.fonts.load(`${weight} 14px "Valve Oracle"`))).then(requestDraw);

  /** Turns a map position in `screen` into canvas pixels, where the game's HUD puts it. False behind the camera. */
  function project(shoulder = true) {
    world.localToWorld(screen).project(camera);
    if (Math.abs(screen.z) > 1) return false;
    screen.x = (screen.x + 1) * width / 2;
    screen.y = (1 - screen.y) * height / 2;
    if (shoulder) screen.y = hudRow(screen.y, height);
    return true;
  }

  function heroPoint(index: number, tick: number) {
    const { x, y, z, viewHeight } = sampleHero(replay, replay.heroes[index], tick, recipient);
    return screen.set(x, y, z + heroAnchor(replay.heroes[index].heroId, viewHeight));
  }

  /** Numbers over heroes shrink with distance like their health bars; those over units keep their size. */
  function heroScale() {
    const distance = offset.subVectors(world.localToWorld(offset.copy(screen)), camera.position).length();
    return 600 * camera.projectionMatrix.elements[5] * plateScale(distance) / Math.max(1, distance);
  }

  /** Moves `screen` to where a struck unit stands, or was last seen. False if that is not known. */
  function unitPoint(hit: UnitHit, tick: number) {
    const { target, handle } = hit;
    if (isTrooper(hit)) {
      if (!troopers.has(hit)) troopers.set(hit, replay.units.find((unit) =>
        unit.handle === handle && (unit.deathTick === hit.tick || sampleUnit(replay, unit, hit.tick, state))));
      const unit = troopers.get(hit);
      if (!unit) return false;
      if (sampleUnit(replay, unit, tick, state)) screen.set(state.x, state.y, state.z);
      else screen.fromArray(unit.pos, unit.pos.length - 4);
      return true;
    }
    if (unitAt(replay, target!, tick, screen)) return true;
    const last = lastAtOrBefore(target!.states, tick);
    if (last) screen.set(last.x, last.y, last.z);
    return !!last;
  }

  /** Moves `screen` to where the number for a hit belongs: over a unit as it moves, or where the shooter aimed at an objective. */
  function numberPoint(hit: UnitHit, tick: number) {
    const { target } = hit;
    if (!target?.box || !sightAt) {
      if (unitPoint(hit, tick)) screen.z += statusOf(target ?? { kind: 'Trooper', team: -1 }).numbers ?? 0;
      else screen.set(hit.x, hit.y, hit.z);
      return;
    }
    let point = aims.get(hit);
    if (!point) {
      aims.set(hit, point = new THREE.Vector3(hit.x, hit.y, hit.z));
      if (unitPoint(hit, hit.tick)) {
        sightAt(hit.attacker, hit.tick, sight);
        box.min.fromArray(target.box.min).add(screen);
        box.max.fromArray(target.box.max).add(screen);
        pointInSight(sight, screen, box, point);
      }
    }
    screen.copy(point);
  }

  // Numbers change size with each frame, and the browser is slow to set up a font of a new size.
  let set = 0;
  const setFont = (weight: number) => {
    if (weight !== set) ctx.font = `${set = weight} ${FONT_SIZE}px ${FONT}`;
  };

  function text(value: string, x: number, y: number, size: number, weight: number, color: string, opacity: number) {
    const scale = size / FONT_SIZE;
    setFont(weight);
    ctx.globalAlpha = opacity;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.lineWidth = Math.max(2, size / 6) / scale;
    ctx.strokeText(value, 0, 0);
    ctx.fillStyle = color;
    ctx.fillText(value, 0, 0);
    ctx.restore();
  }

  function freeRow(left: number, right: number, y: number, size: number, rising = true) {
    const half = size / 2;
    const clash = (row: number) => labels.find(box => left < box.right && right > box.left &&
      row - half < box.bottom && row + half > box.top);
    let row = y;
    let box;
    while ((box = clash(row))) row = box.top - half - 1;
    if (row !== y && (!rising || row < half || y - row > 2 * size)) {
      let below = y;
      while ((box = clash(below))) below = box.bottom + half + 1;
      if (row < half || (below + half <= height && below - y < y - row)) row = below;
    }
    return row;
  }

  function place(x: number, y: number, reach: number, size: number, extra = 0, rising = true) {
    const half = size / 2;
    x = clamp(x, reach, Math.max(reach, width - reach - extra));
    y = clamp(y, half, height - half);
    // Sliding past a narrow bar avoids jumping between rows above and below it.
    for (const box of labels) {
      if (!box.bar || x - reach >= box.right || x + reach + extra <= box.left) continue;
      if (y + 2 * size <= box.top || y - 2 * size >= box.bottom) continue;
      const side = x < box.left ? box.left - reach - extra - 1 : box.right + reach + 1;
      if (side >= reach && side + reach + extra <= width) x = side;
    }
    let row = freeRow(x - reach, x + reach + extra, y, size, rising);
    // A tall damage report above the minimap can leave no room in this column.
    const step = (2 * reach + extra + 1) * (x < width / 2 ? 1 : -1);
    while (row + half > height && x + step >= reach && x + step + reach + extra <= width) {
      x += step;
      row = freeRow(x - reach, x + reach + extra, y, size, rising);
    }
    labels.push({ left: x - reach, right: x + reach + extra, top: row - half, bottom: row + half });
    return { x, y: row };
  }

  /** Draws a number that pops up at `screen`, rises, drifts and fades. */
  function popup(value: string, style: NumberStyle, age: number, path: number, scale: number, big = false, icon?: HTMLImageElement, column = 0) {
    const fade = 1 - clamp((age / (big ? 1.2 : 1) - 0.35) / 0.4, 0, 1);
    if (!fade) return;
    const t = age / 2;
    const unit = pixel * scale;
    let x = screen.x + unit * (style.x + (big ? 0 : lerp(DRIFTS[path % 5][0], DRIFTS[path % 5][1], t)));
    const y = screen.y + unit * (style.y - (big ? 0 : 80 * t));
    const grown = big ? age < 0.2 ? lerp(1, 1.7, age / 0.2) : lerp(1.7, 1.5, Math.min(1, (age - 0.2) / 0.2))
      : t < 0.1 ? lerp(1, 1.5, t / 0.1) : lerp(1.5, 1, Math.min(1, t / 0.1 - 1));
    const turned = Math.min(1, age / 0.3);
    const channel = (i: number) => Math.min(255, Math.round((big ? 2 : 1) * lerp(style.from[i], style.to[i], turned)));
    const size = Math.max(9, (style.size ?? 14) * (style.scale ?? 1) * unit * grown * (big ? 1.5 : 1));
    if (column && !big) {
      const shift = Math.max(18, 42 * unit) * (style === SPIRIT ? -1 : 1);
      x += x + shift < size || x + shift + size > width ? -shift : shift;
    }
    drawNumber(value, x, y, size, style.weight ?? 400, `rgb(${channel(0)} ${channel(1)} ${channel(2)})`, fade, icon);
  }

  function textReach(metrics: TextMetrics, size: number) {
    const reach = Math.max(FONT_SIZE / 2, metrics.width / 2, metrics.actualBoundingBoxLeft, metrics.actualBoundingBoxRight);
    return reach * size / FONT_SIZE + Math.max(1, size / 12) + 1;
  }

  function drawNumber(value: string, x: number, y: number, size: number, weight: number, color: string, opacity: number, icon?: HTMLImageElement) {
    setFont(weight);
    const metrics = ctx.measureText(value);
    const half = textReach(metrics, size);
    const extra = icon?.naturalWidth ? 3 + size * 1.4 : 0;
    const tall = extra ? size * 1.4 : size;
    if (Math.max(screen.x, x + half + extra) < 0 || Math.min(screen.x, x - half) > width) return;
    if (Math.max(screen.y, y + tall / 2) < 0 || Math.min(screen.y, y - tall / 2) > height) return;
    ({ x, y } = place(x, y, half, tall, extra));
    text(value, x, y, size, weight, color, opacity);
    if (icon?.naturalWidth) ctx.drawImage(icon, x + metrics.width * size / FONT_SIZE / 2 + 3, y - size * 0.7, size * 1.4, size * 1.4);
  }

  function tintSoul(image: HTMLImageElement) {
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const paint = canvas.getContext('2d')!;
    paint.drawImage(image, 0, 0);
    paint.globalCompositeOperation = 'source-in';
    paint.fillStyle = SOUL_COLOR;
    paint.fillRect(0, 0, canvas.width, canvas.height);
    return canvas;
  }

  /** Draws the souls a payout is worth over the place it came from, with the soul icon to the left. */
  function payout({ amount }: typeof awards[number], age: number) {
    const t = age / 3;
    const opacity = t < 0.03 ? lerp(0.2, 0.8, t / 0.03) : t < 0.05 ? 0.8 : lerp(0.8, 0, (t - 0.05) / 0.25);
    const unit = pixel * (t < 0.03 ? lerp(0.6, 1.2, t / 0.03) : lerp(1.2, 0.8, Math.min(1, (t - 0.03) / 0.02)));
    const value = String(amount);
    const size = 40 * unit;
    setFont(700);
    const icon = soul && soul.naturalWidth ? greenSoul ??= tintSoul(soul) : undefined;
    const beside = icon ? 38 * unit : 0;
    const metrics = ctx.measureText(value);
    const reach = textReach(metrics, size) + beside / 2;
    const { x, y } = place(screen.x, clamp(screen.y, size, Math.max(size, height - size)), reach, size, 0, false);
    text(value, x + beside / 2, y, size, 700, SOUL_COLOR, opacity);
    if (!icon) return;
    const half = (metrics.width * size / FONT_SIZE + beside) / 2;
    const tall = 36 * unit;
    const wide = Math.min(30 * unit, tall * icon.width / icon.height);
    ctx.drawImage(icon, x - half + 15 * unit - wide / 2, y - tall / 2, wide, tall);
  }

  return (tick: number, followed: number, chest: number, reserved?: typeof labels) => {
    ({ clientWidth: width, clientHeight: height } = frame);
    // The size of the other HUD, but never too small to read.
    pixel = clamp(Math.min(width / 1600, height / 900), 0.9, 1.776) / 1.2;
    ctx.clearRect(0, 0, width, height);
    // A canvas that has changed size has forgotten its font.
    set = 0;
    if (followed >= 0 && incoming.length && sampleHero(replay, replay.heroes[followed], tick, recipient).health) {
      bearings.length = 0;
      const radius = Math.min(width, height) * 0.132;
      for (let i = firstAtOrAfter(incoming, tick, false) - 1; i >= 0; i--) {
        const hit = incoming[i];
        const age = (tick - hit.tick) / (0.4 * replay.tickRate);
        if (age >= 1) break;
        if (hit.victim !== followed) continue;
        const bearing = THREE.MathUtils.degToRad(recipient.cameraYaw - hit.sourceYaw!) - Math.PI / 2;
        if (bearings.some(other => Math.cos(other - bearing) > 0.9)) continue;
        bearings.push(bearing);
        ctx.globalAlpha = 1 - age * age;
        ctx.beginPath();
        ctx.arc(width / 2, height / 2, radius, bearing - 0.22, bearing + 0.22);
        ctx.strokeStyle = '#241515ad';
        ctx.lineWidth = 2 + radius * 0.04;
        ctx.stroke();
        ctx.strokeStyle = hit.damage ? '#ff5543' : '#8edaff';
        ctx.lineWidth = Math.max(2, radius * 0.04);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgb(0 0 0 / 0.7)';
    labels.length = 0;
    if (reserved) labels.push(...reserved);
    if (followed >= 0) {
      // Reserve the full extent even between hits so the marker fading out never moves a number.
      const x = width / 2, y = height / 2;
      labels.push({ left: x - 16, right: x + 16, top: y - 16, bottom: y + 16 });
    }
    const bursts = damageAt(tick, followed);
    let marker: Hit | UnitHit | OrbHit | Absorption | undefined;
    for (const { hits: [hit], marker: contact, anchor, amount, age } of bursts) {
      if (contact && (!marker || marker.tick < contact.tick)) marker = contact;
      if (followed >= 0) continue;
      if ('handle' in hit) screen.copy(anchor);
      else hitPosition(replay, hit, chest, screen);
      if (!project(false)) continue;
      drawNumber(String(Math.round(amount)), screen.x + ('handle' in hit ? 23 : 34), screen.y - age * 64,
        14, 700, teamColor(replay.heroes[hit.attacker].team), 1 - THREE.MathUtils.smoothstep(age, 0.35, 1));
    }

    if (followed >= 0) {
      for (let i = firstAtOrAfter(numbers, tick, false) - 1; i >= 0; i--) {
        const hit = numbers[i];
        const age = (tick - hit.tick) / replay.tickRate;
        if (age >= 0.9) break;
        if (hit.attacker !== followed) continue;
        let full: number | undefined;
        let scale = 1;
        let icon: HTMLImageElement | undefined;
        if ('handle' in hit) {
          numberPoint(hit, tick);
          const { target } = hit;
          // However hard they are hit, the game never makes a number big for a trooper's share of health.
          if (isTrooper(hit)) scale = 0.8;
          else full = lastAtOrBefore(target!.states, tick)?.maxHealth;
          if ((target?.kind === 'Slide Trap' || target?.kind === 'Chess Piece') && !target.states.length) icon = iconFor(target);
        } else {
          heroPoint(hit.victim, tick);
          full = recipient.maxHealth;
          scale = heroScale();
        }
        if (project()) popup(String(Math.round(hit.damage)), styleOf(hit), age, i, scale,
          hit.emphasized || (!!full && hit.damage >= full / 4), icon, columns[i]);
      }

      shown.clear();
      for (let i = firstAtOrAfter(heals, tick, false) - 1; i >= 0; i--) {
        const { from, to, amount, start, group, tick: healed } = heals[i];
        if (tick - healed >= replay.tickRate) break;
        if (from !== followed || to === followed || shown.has(group)) continue;
        shown.add(group);
        heroPoint(to, tick);
        const scale = heroScale();
        if (project()) popup(`+${Math.round(amount)}`, HEALING, (tick - start) / replay.tickRate, group, scale);
      }

      for (let i = firstAtOrAfter(blocks, tick, false) - 1; i >= 0; i--) {
        const event = blocks[i];
        if (event.tick <= (marker?.tick ?? -1) || tick - event.tick >= 0.18 * replay.tickRate) break;
        if (event.attacker === followed && event.victim !== followed && event.impact && !event.damage) {
          marker = event;
          break;
        }
      }
      for (let i = firstAtOrAfter(orbHits, tick, false) - 1; i >= 0; i--) {
        const orb = orbHits[i];
        if (orb.tick <= (marker?.tick ?? -1) || tick - orb.tick >= 0.18 * replay.tickRate) break;
        if (orb.attacker === followed) {
          marker = orb;
          break;
        }
      }
      shown.clear();
      for (let i = firstAtOrAfter(awards, tick, false) - 1; i >= 0; i--) {
        const award = awards[i];
        const age = (tick - award.tick) / replay.tickRate;
        if (age >= 0.9) break;
        if (award.hero !== followed || shown.has(award.group)) continue;
        shown.add(award.group);
        screen.set(award.x, award.y, award.z + SOUL_HEIGHT);
        if (project()) payout(award, age);
      }
    }
    if (followed >= 0 && marker) {
      const t = (tick - marker.tick) / (0.18 * replay.tickRate);
      if (t < 1) {
        ctx.beginPath();
        const r = 5 + t * 4;
        for (const dx of [-1, 1]) for (const dy of [-1, 1]) {
          ctx.moveTo(width / 2 + dx * r, height / 2 + dy * r);
          ctx.lineTo(width / 2 + dx * (r + 5), height / 2 + dy * (r + 5));
        }
        ctx.globalAlpha = 1 - t * t;
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#142320';
        ctx.stroke();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = 'amount' in marker ? '#9cdeff' : !('damage' in marker) ? '#81ffd0' : marker.crit ? '#ff9b47' : '#fff6dd';
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  };
}
