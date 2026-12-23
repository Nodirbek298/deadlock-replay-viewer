import * as THREE from 'three';

import { isStanding, sampleHero, sampleUnit } from '../replay/sample.ts';
import type { HeroState, UnitState } from '../replay/sample.ts';
import { firstAtOrAfter, lastAtOrBefore, objectiveStatus } from '../replay/timeline.ts';
import type { Absorption, Heal, Hit, IncomingDamage, Objective, OrbHit, Replay, UnitHit, UnitTarget } from '../replay/types.ts';
import { hitPosition } from './hits.ts';
import { unitImages } from './icons.ts';
import { stackNameplates, type Nameplate } from './vitals.ts';
import type { createWalls } from './walls.ts';

export interface DamageSource extends IncomingDamage {
  count: number;
}

export function reduction({ damage, preDamage }: IncomingDamage) {
  if (!preDamage || preDamage - damage < 1) return 0;
  return Math.round(100 * (1 - damage / preDamage));
}

export type DamagePeriod = 'life' | 'previous' | 'recent' | 'match';

export function damageTaken(replay: Replay, victim: number) {
  const hits = replay.incoming?.filter((hit) => hit.victim === victim) ?? [];
  const blocks = replay.absorptions?.filter((block) => block.victim === victim) ?? [];
  const totals = [0];
  for (const block of blocks) totals.push(totals[totals.length - 1] + block.amount);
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
    let recent = 0;
    for (let i = firstAtOrAfter(hits, tick, false) - 1; i >= 0; i--) {
      const hit = hits[i];
      if (hit.tick <= tick - replay.tickRate || hit.tick < (lives[life]?.tick ?? 0)) break;
      recent += hit.damage;
    }
    const since = period === 'recent' ? tick - 30 * replay.tickRate : period === 'match' ? 0
      : lives[period === 'previous' ? life - 1 : life]?.tick ?? 0;
    const previous = period === 'previous';
    const until = previous ? lives[life]?.tick ?? 0 : tick;
    const absorbed = totals[firstAtOrAfter(blocks, until, previous)] - totals[firstAtOrAfter(blocks, since)];
    const start = firstAtOrAfter(hits, since);
    const end = firstAtOrAfter(hits, until, previous);
    if (start === previousStart && end === previousEnd) return { rows, absorbed, recent };
    previousStart = start;
    previousEnd = end;
    const bySource = new Map<string, DamageSource>();
    for (let i = start; i < end; i++) {
      const hit = hits[i];
      const key = `${hit.attacker}:${hit.kind}:${hit.ability ?? hit.npc ?? ''}`;
      const row = bySource.get(key);
      if (row) {
        row.damage += hit.damage;
        row.preDamage = row.preDamage && hit.preDamage ? row.preDamage + hit.preDamage : undefined;
        row.count++;
      } else bySource.set(key, { ...hit, count: 1 });
    }
    rows = [...bySource.values()].sort((a, b) => b.damage - a.damage);
    return { rows, absorbed, recent };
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

function objectiveTargets(replay: Replay) {
  const targets = new Map<UnitTarget, Objective>();
  for (const objective of replay.objectives) if (objective.target) targets.set(objective.target, objective);
  return targets;
}

export function damageTimeline(replay: Replay, objectives = objectiveTargets(replay)) {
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
    const objective = unit && hit.target && objectives.has(hit.target);
    const window = unit && !objective ? 0.1 : 0.25;
    if (prev && hit.tick - prev.tick < replay.tickRate * window && (objective || prev.anchor.distanceToSquared(point) < 120 ** 2)) {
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

function soulTimeline(replay: Replay) {
  const latest = new Map<number, { start: number; id: number; amount: number }>();
  return (replay.soulAwards ?? []).map(({ tick, hero, denied, amount }, id) => {
    const key = hero * 2 + (denied ? 1 : 0);
    let group = latest.get(key);
    if (!group || tick - group.start >= replay.tickRate) {
      group = { start: tick, id, amount: 0 };
      latest.set(key, group);
    }
    group.amount += amount;
    return { tick, hero, denied, amount: group.amount, group: group.id };
  });
}

export function createDamageOverlay(replay: Replay, ctx: CanvasRenderingContext2D, world: THREE.Object3D,
  camera: THREE.Camera, teamColor: (team: number) => string, requestDraw?: () => void) {
  const objectives = objectiveTargets(replay);
  const damageAt = damageTimeline(replay, objectives);
  const awards = soulTimeline(replay);
  const shownAwards = new Set<number>();
  const blocks = replay.absorptions ?? [];
  const incoming = [...replay.incoming ?? [], ...blocks.filter(block => !block.damage)]
    .filter(hit => hit.sourceYaw !== undefined && !hit.periodicAbility).sort((a, b) => a.tick - b.tick);
  const bearings: number[] = [];
  const heals = replay.heals ?? [];
  const popups = new Map<number, { event: Heal | Absorption; amount: number }>();
  const recipient = {} as HeroState;
  const orbHits = replay.orbHits ?? [];
  const marked = new Set<number>();
  const recent = new Map<UnitTarget, number>();
  const state = {} as UnitState;
  const screen = new THREE.Vector3();

  const bars: (Nameplate & {
    length: number; team: number; fraction?: number; age: number; text: string; icon?: HTMLImageElement;
  })[] = [];
  const iconFor = unitImages(requestDraw);
  const direction = new THREE.Vector3();

  function visible(walls: ReturnType<typeof createWalls>, range: number) {
    world.localToWorld(screen);
    direction.subVectors(screen, camera.position);
    const distance = direction.length();
    if (distance > range || distance < 1) return false;
    screen.project(camera);
    if (Math.abs(screen.z) > 1 || Math.abs(screen.x) > 1 || Math.abs(screen.y) > 1) return false;
    return walls(camera.position, direction.divideScalar(distance), distance) >= distance - 3;
  }

  function nearbyTarget(target: UnitTarget, tick: number, width: number, height: number, walls: ReturnType<typeof createWalls>) {
    if (target.handle === undefined || marked.has(target.handle) || tick >= (target.until ?? Infinity)) return;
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
    if (!visible(walls, 1250)) return;
    const icon = iconFor(target);
    if (!icon?.naturalWidth) return;
    bars.push({ x: (screen.x + 1) * width / 2, bottom: (1 - screen.y) * height / 2 + 15,
      width: 32, height: 34, length: 28, team: target.team, fraction: Math.min(1, current.health / current.maxHealth),
      age: 0, text: '', icon });
  }

  function objectiveBar(target: UnitTarget, objective: Objective, tick: number, width: number, height: number,
    walls?: ReturnType<typeof createWalls> | null) {
    const age = recent.get(target);
    if ((!walls && age === undefined) || !isStanding(objective, tick)) return;
    const { state, core, name, transforming } = objectiveStatus(objective, tick);
    if (!state?.health || state.maxHealth <= 1) return;
    const { x, y, z } = core ?? state;
    const extent = core?.height ?? target.height * (lastAtOrBefore(objective.scales ?? [], tick)?.scale ?? 1);
    screen.set(x, y, core ? z : z + extent * 0.6);
    const nearby = walls && visible(walls, 2200);
    if (!nearby && age === undefined) return;
    screen.set(x, y, z + extent + 20);
    const text = transforming ? name : name + ' ' + state.health;
    const fraction = transforming ? undefined : Math.min(1, state.health / state.maxHealth);
    projectBar(width, height, nearby ? 0 : age!, target.team, fraction, text, requestDraw ? iconFor(target) : undefined);
  }

  function healthBar({ handle, target }: UnitHit, tick: number, age: number, width: number, height: number) {
    if (marked.has(handle)) return;
    marked.add(handle);
    if (target && objectives.has(target)) {
      recent.set(target, age);
      return;
    }
    if (tick >= (target?.until ?? Infinity)) return;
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
    const icon = lane || !requestDraw ? undefined : iconFor(target);
    projectBar(width, height, age, team, Math.min(1, health / maximum), lane ? '' : target.kind + ' ' + health, icon);
  }

  function projectBar(width: number, height: number, age: number, team: number, fraction: number | undefined,
    text: string, icon?: HTMLImageElement) {
    world.localToWorld(screen).project(camera);
    if (Math.abs(screen.z) > 1 || Math.abs(screen.x) > 1 || screen.y < -1) return;
    const lane = !text;
    const length = lane ? 32 : Math.ceil(Math.max(86, ctx.measureText(text).width));
    const half = (length + (icon ? 29 : 0)) / 2;
    const x = THREE.MathUtils.clamp((screen.x + 1) * width / 2, half + 2, width - half - 2);
    const bottom = Math.max(lane ? 6 : height * 0.19, (1 - screen.y) * height / 2 + 6);
    bars.push({ x, bottom, width: half * 2 + 2, height: lane ? 6 : 25, length, team, fraction, age, text, icon });
  }

  function paintBar(bar: typeof bars[number]) {
    const { length, team, fraction, age, text, icon } = bar;
    const x = Math.round(bar.x - length / 2 + (icon && text ? 14.5 : 0));
    const y = Math.round(bar.bottom - 6);
    ctx.globalAlpha = 1 - THREE.MathUtils.smoothstep(age, 0.75, 1);
    if (fraction !== undefined) {
      ctx.fillStyle = '#1e1714';
      ctx.fillRect(x - 1, y - 1, length + 2, text ? 7 : 5);
      ctx.fillStyle = teamColor(team);
      ctx.fillRect(x, y, length * fraction, text ? 5 : 3);
    }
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

  const labels: (Nameplate & { text: string; color: string; age: number; font: string; icon?: HTMLImageElement })[] = [];
  function label(text: string, x: number, y: number, color: string, age: number, icon?: HTMLImageElement) {
    const extra = icon?.naturalWidth ? 23 : 0;
    labels.push({ text, color, age, font: ctx.font, icon, x: x + extra / 2, bottom: y + 4,
      width: ctx.measureText(text).width + extra + 4, height: extra || 19 });
  }

  return (tick: number, followed: number, chest: number, layout?: {
    nameplates: Nameplate[]; above: DOMRectReadOnly[]; below: DOMRectReadOnly[]; walls: ReturnType<typeof createWalls> | null;
  }) => {
    const { clientWidth: width, clientHeight: height } = ctx.canvas;
    ctx.clearRect(0, 0, width, height);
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
    ctx.font = '800 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgb(24 13 7 / 0.85)';
    const bursts = damageAt(tick, followed);
    bars.length = 0;
    marked.clear();
    recent.clear();
    if (followed >= 0) {
      for (const { last, age } of bursts) {
        if ('handle' in last) healthBar(last, tick, age, width, height);
      }
      for (const [target, objective] of objectives) objectiveBar(target, objective, tick, width, height, layout?.walls);
      if (layout?.walls) {
        for (const target of replay.neutrals ?? []) nearbyTarget(target, tick, width, height, layout.walls);
      }
    }
    labels.length = 0;

    ctx.font = '800 14px system-ui, sans-serif';
    let marker: Hit | UnitHit | OrbHit | Absorption | undefined;
    for (const { hits: [hit], last, marker: contact, anchor, amount, age } of bursts) {
      if (contact && (!marker || marker.tick < contact.tick)) marker = contact;
      if ('handle' in hit) screen.copy(anchor);
      else hitPosition(replay, hit, chest, screen);
      world.localToWorld(screen).project(camera);
      if (Math.abs(screen.z) > 1) continue;
      const x = (screen.x + 1) * width / 2 + ('handle' in hit ? 23 : 34);
      const y = (1 - screen.y) * height / 2 - age * 64;
      const color = followed < 0 ? teamColor(replay.heroes[hit.attacker].team) : last.crit ? '#ffac56' : '#fff2bf';
      const value = String(Math.round(amount));
      if (x < 0 || x > width || y < 0 || y > height) continue;
      const icon = followed >= 0 && 'handle' in hit && (hit.target?.kind === 'Slide Trap' || hit.target?.kind === 'Chess Piece') &&
        !hit.target.states.length ? iconFor(hit.target) : undefined;
      label(value, x, y, color, age, icon);
    }

    if (followed >= 0) {
      popups.clear();
      for (const events of [blocks, heals]) {
        for (let i = firstAtOrAfter(events, tick, false) - 1; i >= 0; i--) {
          const event = events[i];
          if (tick - event.tick >= replay.tickRate) break;
          const healing = 'to' in event;
          const target = healing ? event.to : event.victim;
          if (target !== followed && (healing ? event.from : event.attacker) !== followed) continue;
          if (!healing && target !== followed && event.impact && !event.damage && event.tick > (marker?.tick ?? -1)) marker = event;
          const key = healing ? target : -1 - target;
          const popup = popups.get(key);
          if (!popup) popups.set(key, { event, amount: event.amount });
          else if (popup.event.tick === event.tick) popup.amount += event.amount;
        }
      }
      for (const { event, amount } of popups.values()) {
        const healing = 'to' in event;
        const target = healing ? event.to : event.victim;
        const age = (tick - event.tick) / replay.tickRate;
        let x = width * 0.36;
        let y = height * 0.45;
        if (target !== followed) {
          if (healing) {
            const pos = sampleHero(replay, replay.heroes[target], event.tick, recipient);
            screen.set(pos.x, pos.y, pos.z + chest);
          } else hitPosition(replay, event, chest, screen);
          world.localToWorld(screen).project(camera);
          if (Math.abs(screen.z) > 1 || Math.abs(screen.x) > 1 || Math.abs(screen.y) > 1) continue;
          const offset = healing ? 30 : 54;
          x = Math.max(offset, (1 + screen.x) * width / 2 - offset);
          y = (1 - screen.y) * height / 2;
        }
        y -= age * 38;
        if (healing) label('+' + Math.round(amount), x, y - 21, '#8ff894', age);
        else {
          label((amount < 0.5 ? '<1' : Math.round(amount)) + ' absorbed', x, y, '#9cdeff', age);
          if (target === followed && event.shield !== undefined) {
            label('Shield ' + event.shield + '/' + event.shieldMax, x, y + 18, '#9cdeff', age);
          }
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
      ctx.font = '900 17px system-ui, sans-serif';
      shownAwards.clear();
      for (let i = firstAtOrAfter(awards, tick, false) - 1; i >= 0; i--) {
        const award = awards[i];
        const age = (tick - award.tick) / replay.tickRate;
        if (age >= 1) break;
        if (award.hero !== followed || shownAwards.has(award.group)) continue;
        const text = (award.denied ? 'Deny ' : '') + '+$' + award.amount;
        label(text, width * 0.6, height * 0.45 - age * 36 - shownAwards.size * 21, award.denied ? '#ffc18b' : '#81ffd0', age);
        shownAwards.add(award.group);
      }
    }
    if (layout) {
      layout.nameplates.push(...bars, ...labels);
      stackNameplates(layout.nameplates, layout.above, layout.below);
    }
    ctx.font = '800 11px system-ui, sans-serif';
    for (const bar of bars) paintBar(bar);
    for (const box of labels) {
      const { icon, age, text, bottom } = box;
      const x = box.x - (icon?.naturalWidth ? 11.5 : 0);
      ctx.font = box.font;
      ctx.globalAlpha = 1 - THREE.MathUtils.smoothstep(age, 0.35, 1);
      ctx.fillStyle = box.color;
      ctx.strokeText(text, x, bottom - 4);
      ctx.fillText(text, x, bottom - 4);
      if (icon?.naturalWidth) ctx.drawImage(icon, box.x + box.width / 2 - 22, bottom - 20, 20, 20);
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
        ctx.stroke();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = 'amount' in marker ? '#9cdeff' : !('damage' in marker) ? '#81ffd0' : marker.crit ? '#ff9b47' : '#fff6dd';
        ctx.stroke();
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#142320';
      }
    }
    ctx.globalAlpha = 1;
  };
}
