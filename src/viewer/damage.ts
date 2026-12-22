import * as THREE from 'three';

import { sampleUnit } from '../replay/sample.ts';
import type { UnitState } from '../replay/sample.ts';
import { firstAtOrAfter, lastAtOrBefore } from '../replay/timeline.ts';
import type { Hit, IncomingDamage, OrbHit, Replay, UnitHit, UnitTarget } from '../replay/types.ts';
import { hitPosition } from './hits.ts';
import { unitImages } from './icons.ts';
import { stackNameplates, type Nameplate } from './vitals.ts';
import type { createWalls } from './walls.ts';

export interface DamageSource extends IncomingDamage {
  count: number;
}

export type DamagePeriod = 'life' | 'previous' | 'recent' | 'match';

export function damageTaken(replay: Replay, victim: number) {
  const hits = replay.incoming?.filter((hit) => hit.victim === victim) ?? [];
  const { health } = replay.heroes[victim];
  const lives = health[0] ? [{ tick: 0 }] : [];
  for (let i = 1; i < health.length; i++) {
    if (!health[i - 1] && health[i]) lives.push({ tick: i * replay.ticksPerSample });
  }
  let previousStart = -1;
  let previousEnd = -1;
  let rows: DamageSource[] = [];
  return (tick: number, period: DamagePeriod = 'life') => {
    const life = firstAtOrAfter(lives, tick, false) - 1;
    const since = period === 'recent' ? tick - 30 * replay.tickRate : period === 'match' ? 0
      : lives[period === 'previous' ? life - 1 : life]?.tick ?? 0;
    const start = firstAtOrAfter(hits, since);
    const end = period === 'previous' ? firstAtOrAfter(hits, lives[life]?.tick ?? 0) : firstAtOrAfter(hits, tick, false);
    if (start === previousStart && end === previousEnd) return rows;
    previousStart = start;
    previousEnd = end;
    const bySource = new Map<string, DamageSource>();
    for (let i = start; i < end; i++) {
      const hit = hits[i];
      const key = `${hit.attacker}:${hit.kind}:${hit.ability ?? hit.npc ?? ''}`;
      const row = bySource.get(key);
      if (row) {
        row.damage += hit.damage;
        row.count++;
      } else bySource.set(key, { ...hit, count: 1 });
    }
    rows = [...bySource.values()].sort((a, b) => b.damage - a.damage);
    return rows;
  };
}

interface Burst {
  tick: number;
  hits: (Hit | UnitHit)[];
  last: Hit | UnitHit;
  marker?: Hit | UnitHit;
  anchor: THREE.Vector3;
  amount: number;
  age: number;
}

export function damageTimeline(replay: Replay) {
  const groups: Burst[] = [];
  const latest = new Map<string, Burst>();
  const point = new THREE.Vector3();
  const hits = [...replay.hits, ...(replay.unitHits ?? [])].sort((a, b) => a.tick - b.tick);
  for (const hit of hits) {
    const unit = 'handle' in hit;
    const key = hit.attacker + ':' + (unit ? 'u' + hit.handle : hit.victim);
    const prev = latest.get(key);
    if (unit) point.set(hit.x, hit.y, hit.z);
    else hitPosition(replay, hit, 64, point);
    if (prev && hit.tick - prev.tick < replay.tickRate * (unit ? 0.1 : 0.25) && prev.anchor.distanceToSquared(point) < 120 ** 2) {
      prev.hits.push(hit);
    } else {
      const group = { tick: hit.tick, hits: [hit], last: hit, anchor: point.clone(), amount: 0, age: 0 };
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
        group.last = hit;
        if (hit.impact || hit.melee) group.marker = hit;
      }
      visible.push(group);
    }
    return visible;
  };
}

export function createDamageOverlay(replay: Replay, ctx: CanvasRenderingContext2D, world: THREE.Object3D,
  camera: THREE.Camera, teamColor: (team: number) => string, requestDraw?: () => void) {
  const damageAt = damageTimeline(replay);
  const awards = replay.soulAwards ?? [];
  const orbHits = replay.orbHits ?? [];
  const marked = new Set<number>();
  const state = {} as UnitState;
  const screen = new THREE.Vector3();

  const bars: (Nameplate & {
    length: number; team: number; fraction: number; age: number; text: string; icon?: HTMLImageElement;
  })[] = [];
  const iconFor = unitImages(requestDraw);
  const direction = new THREE.Vector3();

  function nearbyTarget(target: UnitTarget, tick: number, width: number, height: number, walls: ReturnType<typeof createWalls>) {
    if (target.handle === undefined || marked.has(target.handle) || tick < target.states[0].tick || tick >= (target.until ?? Infinity)) return;
    const next = firstAtOrAfter(target.states, tick, false);
    const current = target.states[next - 1];
    if (!current?.health) return;
    screen.set(current.x, current.y, current.z);
    const later = target.states[next];
    if (later?.health) {
      // Stationary samples are omitted. Only interpolate into the next recorded movement step.
      const span = Math.min(later.tick - current.tick, replay.unitStride * replay.ticksPerSample);
      if (later.tick - tick < span) screen.lerp(direction.set(later.x, later.y, later.z), 1 - (later.tick - tick) / span);
    }
    screen.z += target.height * 0.6;
    world.localToWorld(screen);
    direction.subVectors(screen, camera.position);
    const distance = direction.length();
    if (distance > 1250 || distance < 1) return;
    screen.project(camera);
    if (Math.abs(screen.z) > 1 || Math.abs(screen.x) > 1 || Math.abs(screen.y) > 1) return;
    if (walls(camera.position, direction.divideScalar(distance), distance) < distance - 3) return;
    const icon = iconFor(target);
    if (!icon?.naturalWidth) return;
    bars.push({ x: (screen.x + 1) * width / 2, bottom: (1 - screen.y) * height / 2 + 15,
      width: 32, height: 34, length: 28, team: target.team, fraction: Math.min(1, current.health / current.maxHealth),
      age: 0, text: '', icon });
  }

  function healthBar({ handle, target }: UnitHit, tick: number, age: number, width: number, height: number) {
    if (marked.has(handle)) return;
    marked.add(handle);
    const current = target && lastAtOrBefore(target.states, tick);
    if (target && !current) return;
    const lane = !target || target.kind === 'Trooper';
    let health = current?.health;
    let maximum = current?.maxHealth;
    let team = target?.team;
    if (lane) {
      const unit = replay.units.find(u => u.handle === handle && sampleUnit(replay, u, tick, state));
      if (!unit || tick >= (unit.deathTick ?? Infinity)) return;
      team = unit.team;
      health ??= unit.health?.[Math.floor(tick / (replay.unitStride * replay.ticksPerSample)) - unit.start];
      maximum ??= unit.maxHealth;
      screen.set(state.x, state.y, state.z + 102);
    } else if (current) screen.set(current.x, current.y, current.z + target.height + 20);
    else return;
    if (!health || !maximum || maximum <= 1 || team === undefined) return;
    world.localToWorld(screen).project(camera);
    if (Math.abs(screen.z) > 1 || Math.abs(screen.x) > 1 || screen.y < -1) return;
    const icon = lane || !requestDraw ? undefined : iconFor(target);
    const text = lane ? '' : target.kind + ' ' + health;
    const length = lane ? 32 : Math.ceil(Math.max(86, ctx.measureText(text).width));
    const half = (length + (icon ? 29 : 0)) / 2;
    const x = THREE.MathUtils.clamp((screen.x + 1) * width / 2, half + 2, width - half - 2);
    const bottom = Math.max(lane ? 6 : height * 0.19, (1 - screen.y) * height / 2 + 6);
    bars.push({ x, bottom, width: half * 2 + 2, height: lane ? 6 : 25, length,
      team, fraction: Math.min(1, health / maximum), age, text, icon });
  }

  function paintBar(bar: typeof bars[number]) {
    const { length, team, fraction, age, text, icon } = bar;
    const x = Math.round(bar.x - length / 2 + (icon && text ? 14.5 : 0));
    const y = Math.round(bar.bottom - 6);
    ctx.globalAlpha = 1 - THREE.MathUtils.smoothstep(age, 0.75, 1);
    ctx.fillStyle = '#1e1714';
    ctx.fillRect(x - 1, y - 1, length + 2, text ? 7 : 5);
    ctx.fillStyle = teamColor(team);
    ctx.fillRect(x, y, length * fraction, text ? 5 : 3);
    if (icon?.naturalWidth) {
      const left = text ? x - 29 : x + 2;
      const top = text ? y - 17 : y - 26;
      ctx.fillStyle = '#171410cf';
      ctx.fillRect(left, top, 24, 24);
      ctx.drawImage(icon, left + 1, top + 1, 22, 22);
    }
    if (!text) return;
    ctx.strokeText(text, x + length / 2, y - 5);
    ctx.fillStyle = '#fff2d8';
    ctx.fillText(text, x + length / 2, y - 5);
  }

  function label(text: string, x: number, y: number, color: string, age: number) {
    ctx.globalAlpha = 1 - THREE.MathUtils.smoothstep(age, 0.35, 1);
    ctx.fillStyle = color;
    ctx.strokeText(text, x, y);
    ctx.fillText(text, x, y);
  }

  return (tick: number, followed: number, chest: number, layout?: {
    nameplates: Nameplate[]; above: DOMRectReadOnly[]; below: DOMRectReadOnly[]; walls: ReturnType<typeof createWalls> | null;
  }) => {
    const { clientWidth: width, clientHeight: height } = ctx.canvas;
    ctx.clearRect(0, 0, width, height);
    ctx.font = '800 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgb(24 13 7 / 0.85)';
    const bursts = damageAt(tick, followed);
    bars.length = 0;
    marked.clear();
    if (followed >= 0) {
      for (const { last, age } of bursts) {
        if ('handle' in last) healthBar(last, tick, age, width, height);
      }
      if (layout?.walls) {
        for (const target of replay.neutrals ?? []) nearbyTarget(target, tick, width, height, layout.walls);
      }
    }
    if (layout) {
      layout.nameplates.push(...bars);
      stackNameplates(layout.nameplates, layout.above, layout.below);
    }
    for (const bar of bars) paintBar(bar);

    ctx.font = '800 14px system-ui, sans-serif';
    let marker: Hit | UnitHit | OrbHit | undefined;
    for (const { hits: [hit], last, marker: contact, anchor, amount, age } of bursts) {
      if (contact && (!marker || marker.tick < contact.tick)) marker = contact;
      if ('handle' in hit) screen.copy(anchor);
      else hitPosition(replay, hit, chest, screen);
      world.localToWorld(screen).project(camera);
      if (Math.abs(screen.z) > 1) continue;
      const x = (screen.x + 1) * width / 2 + ('handle' in hit ? 23 : 34);
      const y = (1 - screen.y) * height / 2 - age * 64;
      const color = followed < 0 ? teamColor(replay.heroes[hit.attacker].team) : last.crit ? '#ffac56' : '#fff2bf';
      label(String(Math.round(amount)), x, y, color, age);
    }

    if (followed >= 0) {
      for (let i = firstAtOrAfter(orbHits, tick, false) - 1; i >= 0; i--) {
        const orb = orbHits[i];
        if (orb.tick <= (marker?.tick ?? -1) || tick - orb.tick >= 0.18 * replay.tickRate) break;
        if (orb.attacker === followed) {
          marker = orb;
          break;
        }
      }
      if (marker) {
        const t = (tick - marker.tick) / (0.18 * replay.tickRate);
        if (t < 1) {
          ctx.beginPath();
          const r = 5 + t * 4;
          for (const dx of [-1, 1]) for (const dy of [-1, 1]) {
            ctx.moveTo(width / 2 + dx * r, height / 2 + dy * r);
            ctx.lineTo(width / 2 + dx * (r + 5), height / 2 + dy * (r + 5));
          }
          ctx.globalAlpha = 1 - t * t;
          ctx.stroke();
          ctx.lineWidth = 1.6;
          ctx.strokeStyle = !('damage' in marker) ? '#81ffd0' : marker.crit ? '#ff9b47' : '#fff6dd';
          ctx.stroke();
          ctx.lineWidth = 3;
          ctx.strokeStyle = '#142320';
        }
      }

      ctx.font = '900 17px system-ui, sans-serif';
      let row = 0;
      for (let i = firstAtOrAfter(awards, tick, false) - 1; i >= 0 && row < 4; i--) {
        const award = awards[i];
        const age = (tick - award.tick) / replay.tickRate;
        if (age >= 1) break;
        if (award.hero !== followed) continue;
        const text = (award.denied ? 'Deny ' : '') + '+$' + award.amount;
        label(text, width * 0.6, height * 0.45 - age * 36 - row++ * 21, award.denied ? '#ffc18b' : '#81ffd0', age);
      }
    }
    ctx.globalAlpha = 1;
  };
}
