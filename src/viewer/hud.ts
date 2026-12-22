import { abilityId } from '../replay/ability.ts';
import { formatClock, sampleHero } from '../replay/sample.ts';
import type { HeroState } from '../replay/sample.ts';
import { firstAtOrAfter, lastAtOrBefore } from '../replay/timeline.ts';
import { teamOrder } from '../replay/spectator.ts';
import type { SpectatorAction } from '../replay/spectator.ts';
import { RELOAD, ZIPLINE } from '../replay/types.ts';
import type { Cooldown, Replay } from '../replay/types.ts';
import { damageTaken } from './damage.ts';
import type { DamagePeriod, DamageSource } from './damage.ts';
import { abilityImage, damageImage, heroImage } from './icons.ts';
import { itemBadge, itemIcon } from './itemIcon.ts';
import { teamColor } from './scene.ts';
import { formatSouls } from './vitals.ts';

interface HeroInfo {
  /** Signature abilities, in slot order. */
  abilities: string[];
  /** Base cooldowns in seconds, without items. */
  cooldowns: number[];
}

// Written by scripts/export-assets.mjs.
const json = <T>(url: string, fallback: T): Promise<T> =>
  fetch(url)
    .then((response) => (response.ok ? response.json() : fallback))
    .catch(() => fallback);
const heroInfo = json<Record<string, HeroInfo>>('game/heroes.json', {});
const abilityNames = json<Record<string, string>>('game/abilities.json', {});
const BOOST = abilityId('citadel_ability_zipline_boost');

const TEAM_NAMES = ['Hidden King', 'Archmother'];
const FEED_SECONDS = 8;
const FEED_ROWS = 5;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') =>
  Object.assign(document.createElement(tag), { className, textContent: text });

/** The top bar, kill feed and followed hero's panel, drawn into `root`. */
export function createHud(root: HTMLElement, replay: Replay, onSelect: (hero: number) => void,
  onSpectate: (action: SpectatorAction) => void) {
  const state = {} as HeroState;
  const { heroes, tickRate, ticksPerSample, sampleCount } = replay;

  // For each sample a hero is dead, the sample they are back; -1 while alive or if they never return.
  const respawns = heroes.map(({ health }) => {
    const back = new Int32Array(sampleCount).fill(-1);
    let next = -1;
    for (let s = sampleCount - 1; s >= 0; s--) {
      if (health[s] > 0) next = s;
      else back[s] = next;
    }
    return back;
  });

  const portraits = heroes.map((hero, index) => {
    const button = el('button', 'portrait');
    button.setAttribute('aria-label', 'Watch ' + hero.hero);
    button.title = `${hero.hero} (${hero.player})`;
    const hp = el('i', 'hp');
    const fill = hp.appendChild(el('i'));
    const timer = el('span', 'respawn');
    const worth = el('span', 'net-worth');
    const face = el('span', 'portrait-face');
    face.append(heroImage(hero.heroId, hero.hero), timer, hp);
    button.append(face, worth);
    button.addEventListener('click', () => onSelect(index));
    return { button, fill, timer, worth, hero };
  });
  const teamSouls = [0, 1].map(() => el('output', 'team-souls'));
  const clock = el('output', 'match-clock');
  const score = el('div', 'score');
  score.setAttribute('aria-live', 'off');
  score.append(clock);
  const sides = [0, 1].map((team) => {
    const side = el('div', `side team-${team}`);
    side.style.setProperty('--team', teamColor(team));
    side.setAttribute('aria-label', TEAM_NAMES[team]);
    const title = el('div', 'team');
    title.style.setProperty('--team', teamColor(team));
    title.title = TEAM_NAMES[team];
    title.setAttribute('aria-label', TEAM_NAMES[team]);
    const crest = el('i', 'crest');
    crest.setAttribute('aria-hidden', 'true');
    title.append(teamSouls[team], crest);
    score.append(title);
    const row = el('div', 'portraits');
    row.append(...teamOrder(heroes, team).map((index) => portraits[index].button));
    side.append(row);
    return side;
  });
  const top = el('header', 'topbar');
  top.append(sides[0], score, sides[1]);

  const incoming = el('details', 'incoming');
  const summary = el('summary');
  const avatar = el('span', 'damage-hero');
  summary.append(avatar, el('strong', '', 'Incoming Damage'), el('span', 'disclosure'));
  const scope = el('select');
  scope.setAttribute('aria-label', 'Damage period');
  for (const [value, label] of [['life', 'Current Life'], ['previous', 'Previous Life'], ['recent', 'Last 30 Seconds'], ['match', 'Match']]) {
    scope.add(new Option(label, value));
  }
  const sources = el('ol');
  sources.setAttribute('aria-label', 'Damage by source');
  const totals = el('div', 'damage-total');
  const total = el('b');
  const more = el('button', '', 'Show More');
  more.setAttribute('aria-expanded', 'false');
  more.onclick = () => {
    const expanded = incoming.classList.toggle('expanded');
    more.setAttribute('aria-expanded', String(expanded));
    more.textContent = expanded ? 'Show Less' : 'Show More';
  };
  totals.append(el('span', '', 'Total Damage'), total, more);
  incoming.append(summary, scope, sources, totals);
  const spacious = matchMedia('(min-width: 900px) and (min-height: 520px)');
  let wide = incoming.open = spacious.matches;
  incoming.hidden = true;
  let damageAt: ReturnType<typeof damageTaken> | undefined;
  let previousRows: DamageSource[] | undefined;

  const feed = el('ol', 'feed');
  let feedKey = '';

  const panel = el('section', 'hero-panel');
  panel.setAttribute('aria-label', 'Followed hero');
  panel.hidden = true;
  const card = el('div', 'card');
  const name = el('b');
  const player = el('span');
  const bar = el('div', 'bar');
  const meter = bar.appendChild(el('div', 'health-meter'));
  const barFill = meter.appendChild(el('i'));
  const regen = bar.appendChild(el('em', 'regen'));
  const barText = bar.appendChild(el('span'));
  const health = barText.appendChild(el('b'));
  const maximum = barText.appendChild(el('small'));
  const souls = el('output', 'souls');
  const ammo = el('output', 'ammo');
  const rounds = el('b');
  const capacity = el('small');
  ammo.append(rounds, capacity);
  const boost = el('output', 'boost');
  const boostSeconds = el('b');
  const boostInfo = el('span');
  boost.append(boostSeconds, boostInfo);
  const resources = el('div', 'resources');
  const level = el('output', 'level');
  level.title = 'Level';
  const inventory = el('div', 'inventory');
  inventory.setAttribute('role', 'list');
  inventory.setAttribute('aria-label', 'Equipped items');
  const readouts = el('div', 'readouts');
  const gauges = ['Magazine capacity', 'Health regeneration per second', 'Maximum health'].map((label) => {
    const gauge = el('output');
    gauge.title = label;
    gauge.setAttribute('aria-label', label);
    readouts.append(gauge);
    return gauge;
  });
  resources.append(level, souls, ammo, boost);
  let lastItems: string[] | undefined;
  const slots = [0, 1, 2, 3].map((i) => {
    const slot = el('div', 'ability');
    const cooldown = el('span', 'cooldown');
    const key = el('kbd', '', String(i + 1));
    return { slot, cooldown, key, label: '', timers: [] as Cooldown[] };
  });
  const abilities = el('div', 'abilities');
  abilities.append(...slots.map(({ slot }) => slot));
  const who = el('div', 'who');
  who.append(name, player);
  const stats = el('div', 'stats');
  const watching = el('div', 'watching');
  watching.append(card, who);
  const controls = el('nav', 'spectator');
  controls.setAttribute('aria-label', 'Spectator controls');
  for (const [action, label, key] of [
    ['next', 'Next Player', ']'], ['previous', 'Previous Player', '['], ['camera', 'Change Camera', 'C'],
    ['team', 'Change Team', 'T'], ['hide', 'Hide HUD', 'H'],
  ] as const) {
    const button = el('button');
    button.append(el('kbd', '', key), label);
    button.setAttribute('aria-keyshortcuts', key);
    if (action === 'next') button.title = 'Left click in shoulder view or press ]';
    if (action === 'previous') button.title = 'Right click in shoulder view or press [';
    button.onclick = () => onSpectate(action);
    controls.append(button);
  }
  const timers = el('details', 'timers');
  timers.open = true;
  timers.append(el('summary', '', 'Opening Timers'));
  const spawns = [
    [120, 'Small Camps'], [180, 'Crates & Statues'], [180, 'Healing Snacks'], [300, 'Bridge Buffs'], [300, 'Tunnel Crates'],
  ] as const;
  const countdowns = spawns.map(([at, label]) => {
    const row = el('div');
    const time = el('time');
    row.append(time, label);
    timers.append(row);
    return { at, row, time };
  });
  let previousSecond: number | undefined;
  stats.append(readouts, bar, resources, inventory);
  panel.append(watching, controls, stats, abilities, timers);
  root.replaceChildren(top, feed, panel, incoming);

  let info: Record<string, HeroInfo> = {};
  let names: Record<string, string> = {};
  const labelFor = (key: string) => names[key] ?? key.replace(/^(citadel_)?(ability|upgrade)_/, '').replaceAll('_', ' ');
  let shown = -1;
  let lastTick = -1;
  let lastPeriod = '';
  const showHero = (index: number) => {
    shown = index;
    lastTick = -1;
    panel.hidden = index < 0;
    root.classList.toggle('following', index >= 0);
    lastItems = undefined;
    incoming.hidden = index < 0 || !replay.incoming;
    damageAt = incoming.hidden ? undefined : damageTaken(replay, index);
    previousRows = undefined;
    if (index < 0) return;
    const hero = heroes[index];
    root.style.setProperty('--team', teamColor(hero.team));
    avatar.replaceChildren(heroImage(hero.heroId));
    souls.title = hero.balance ? 'Spendable souls' : 'Net worth';
    card.replaceChildren(heroImage(hero.heroId, hero.hero));
    name.textContent = hero.hero;
    player.textContent = hero.player;
    const { abilities: slotted = [], cooldowns = [] } = info[hero.heroId] ?? {};
    slots.forEach((slot, i) => {
      const recorded = hero.signatures?.[i];
      const ability = slotted[i] || recorded?.name || '';
      slot.slot.hidden = !ability && !recorded;
      if (slot.slot.hidden) return;
      slot.label = ability ? labelFor(ability) : 'Ability ' + (i + 1);
      const icon = abilityImage(ability, slot.label, slotted[i] ? undefined : i);
      slot.slot.replaceChildren(icon, slot.cooldown, slot.key);
      const duration = (cooldowns[i] ?? 0) * tickRate;
      const id = slotted[i] || !recorded ? abilityId(ability) : recorded.id;
      slot.timers = hero.cooldowns?.[id] ?? replay.casts
        .filter((cast) => cast.hero === index && cast.ability === ability)
        .map(({ tick }) => ({ tick, ready: tick + duration, duration }));
    });
  };
  Promise.all([heroInfo, abilityNames]).then(([loadedInfo, loadedNames]) => {
    info = loadedInfo;
    names = loadedNames;
    if (shown >= 0) showHero(shown);
  });

  return {
    update(tick: number, selected: number) {
      tick = Math.floor(tick);
      if (tick === lastTick && selected === shown && scope.value === lastPeriod && spacious.matches === wide) return;
      lastTick = tick;
      lastPeriod = scope.value;
      const sample = Math.min(Math.floor(tick / ticksPerSample), sampleCount - 1);
      clock.textContent = formatClock(replay.clock[sample]);
      const totals = [0, 0];
      heroes.forEach((hero, index) => {
        sampleHero(replay, hero, tick, state);
        if (hero.team === 0 || hero.team === 1) totals[hero.team] += state.souls;
        const { button, fill, timer, worth } = portraits[index];
        const net = formatSouls(state.souls);
        if (worth.textContent !== net) worth.textContent = net;
        const dead = !state.health;
        button.classList.toggle('dead', dead);
        button.classList.toggle('selected', index === selected);
        if (button.ariaPressed !== String(index === selected)) button.ariaPressed = String(index === selected);
        fill.style.height = `${(100 * state.health) / Math.max(state.maxHealth, state.health, 1)}%`;
        const back = respawns[index][sample];
        timer.textContent = dead && back >= 0 ? String(Math.ceil((back * ticksPerSample - tick) / tickRate)) : '';
      });
      teamSouls.forEach((output, team) => {
        const value = totals[team];
        output.textContent = value < 1000 ? String(value) : Math.floor(value / 1000) + 'k';
        output.title = TEAM_NAMES[team] + ' · ' + value + ' souls';
      });

      const first = firstAtOrAfter(replay.kills, tick, false);
      let from = first;
      while (from > 0 && first - from < FEED_ROWS && replay.kills[from - 1].tick > tick - FEED_SECONDS * tickRate) from--;
      const key = `${from}:${first}`;
      if (key !== feedKey) {
        feedKey = key;
        feed.replaceChildren(
          ...replay.kills.slice(from, first).map(({ killer, victim }) => {
            const row = el('li');
            const killerHero = heroes[killer];
            row.style.setProperty('--team', teamColor(killerHero ? killerHero.team : 1 - heroes[victim].team));
            row.append(killerHero ? heroImage(killerHero.heroId, killerHero.hero) : damageImage('Other'));
            row.append(el('span', 'arrow', '➜'), heroImage(heroes[victim].heroId, heroes[victim].hero));
            row.title = `${killerHero?.hero ?? 'The map'} killed ${heroes[victim].hero}`;
            return row;
          }),
        );
      }

      if (selected !== shown) showHero(selected);
      if (selected < 0) return;
      if (spacious.matches !== wide) wide = incoming.open = spacious.matches;
      const second = Math.floor(replay.clock[sample]);
      if (previousSecond !== second) {
        previousSecond = second;
        timers.hidden = second < 0 || second >= spawns[spawns.length - 1][0];
        for (const { at, row, time } of countdowns) {
          row.hidden = at <= second;
          time.textContent = formatClock(at - second);
        }
      }
      const rows = damageAt?.(tick, scope.value as DamagePeriod);
      if (rows && rows !== previousRows) {
        previousRows = rows;
        const sum = rows.reduce((amount, row) => amount + row.damage, 0);
        total.textContent = String(sum);
        more.disabled = !rows.length;
        sources.replaceChildren(...rows.map(({ attacker, damage, count, kind, ability }) => {
          const row = el('li');
          const source = heroes[attacker];
          const label = ability ? labelFor(ability) : kind;
          row.append(source ? heroImage(source.heroId, source.hero) : damageImage(kind));
          const meter = el('span', 'damage-meter');
          let type: HTMLElement;
          if (ability && source && info[source.heroId]?.abilities.includes(ability)) type = abilityImage(ability, '');
          else if (ability && /^(citadel_)?upgrade_/.test(ability)) type = damageImage(kind, label);
          else if (kind === 'Melee') type = damageImage(kind);
          else type = el('i', kind === 'Gun damage' ? 'bullet' : kind === 'Ability' ? 'magic' : '');
          meter.append(type, el('span', '', label));
          if (count > 1) meter.append(el('small', '', '×' + count));
          meter.style.setProperty('--amount', `${100 * damage / rows[0].damage}%`);
          meter.style.setProperty('--source', kind === 'Ability' ? '#9354a3' : '#af7422');
          row.title = `${source ? source.hero + ' · ' : ''}${label} ×${count}`;
          row.append(meter, el('b', '', String(damage)));
          const detail = el('div', 'source-detail');
          detail.textContent = (source?.hero ?? kind) + ' · ' + count + (count === 1 ? ' hit' : ' hits') + ' · ' + Math.round(100 * damage / sum) + '%';
          row.append(detail);
          return row;
        }));
      }
      const hero = heroes[selected];
      sampleHero(replay, hero, tick, state);
      barFill.style.setProperty('--hp', `${(100 * state.health) / Math.max(state.maxHealth, state.health, 1)}%`);
      health.textContent = String(state.health);
      maximum.textContent = ` / ${state.maxHealth}`;
      souls.textContent = formatSouls(hero.balance?.[sample] ?? state.souls);
      const clip = hero.ammo?.[sample] ?? -1;
      const transformed = hero.heroId === 80 && lastAtOrBefore(hero.alternateForm ?? [], tick)?.active;
      ammo.hidden = !state.health || clip < 0 || !!transformed;
      const speedBoost = lastAtOrBefore(hero.cooldowns?.[BOOST] ?? [], tick);
      const remaining = speedBoost ? Math.max(0, speedBoost.ready - tick) : 0;
      boost.hidden = !speedBoost || !state.health;
      if (speedBoost) {
        const seconds = Math.ceil(remaining / tickRate);
        boost.classList.toggle('ready', seconds === 0);
        boostSeconds.textContent = seconds ? String(seconds) : '✓';
        boost.style.setProperty('--left', String(remaining ? Math.min(1, remaining / speedBoost.duration) : 0));
        boostInfo.hidden = !(hero.moves[sample] & ZIPLINE);
        boostInfo.textContent = seconds ? 'Zipline Speed Boost ' + seconds + 's' : 'Zipline Speed Boost ready';
        boost.setAttribute('aria-label', boostInfo.textContent);
        boost.title = boostInfo.textContent;
      }
      const current = lastAtOrBefore(hero.stats ?? [], tick);
      const limit = current?.capacity && Math.max(clip, current.capacity);
      const reloading = !!(hero.moves[sample] & RELOAD);
      ammo.classList.toggle('reloading', reloading);
      rounds.textContent = String(clip);
      capacity.textContent = limit ? ' / ' + limit : '';
      ammo.style.setProperty('--rounds', String(limit ? Math.min(1, clip / limit) : 1));
      ammo.setAttribute('aria-label', (reloading ? 'Reloading, ' : '') + clip + ' rounds' + (limit ? ' of ' + limit : ''));
      regen.hidden = current?.regen === undefined;
      regen.textContent = current?.regen?.toFixed(1) ?? '';
      level.hidden = !current;
      level.textContent = String(current?.level ?? '');
      gauges[0].hidden = !limit;
      gauges[0].textContent = String(limit ?? '');
      gauges[1].hidden = regen.hidden;
      gauges[1].textContent = regen.textContent;
      gauges[2].textContent = String(state.maxHealth);
      inventory.hidden = !current;
      if (current && current.items !== lastItems) {
        lastItems = current.items;
        const cells = Array.from({ length: Math.max(12, current.items.length) }, (_, i) => {
          const item = current.items[i];
          const cell = el('span');
          if (!item) return cell;
          const title = labelFor(item);
          cell.title = title;
          cell.tabIndex = 0;
          cell.setAttribute('role', 'listitem');
          cell.setAttribute('aria-label', title);
          cell.className = 'item';
          if (item === 'upgrade_endurance') {
            cell.classList.add('regen-item');
            cell.textContent = '+';
          } else cell.append(itemIcon(title), el('small', '', itemBadge(title)));
          return cell;
        });
        inventory.replaceChildren(...cells);
      }
      for (const [i, slot] of slots.entries()) {
        const locked = hero.unlocked !== undefined && !(hero.unlocked[sample] & (1 << i));
        slot.slot.classList.toggle('locked', locked);
        const title = locked ? `${slot.label} (Locked)` : slot.label;
        if (slot.slot.title !== title) slot.slot.title = title;
        const last = locked ? undefined : lastAtOrBefore(slot.timers, tick);
        const left = last ? last.ready - tick : 0;
        slot.slot.classList.toggle('cooling', left > 0);
        slot.slot.style.setProperty('--left', last && left > 0 ? String(Math.min(1, left / last.duration)) : '0');
        slot.cooldown.textContent = left > 0 ? String(Math.ceil(left / tickRate)) : '';
      }
    },
  };
}
