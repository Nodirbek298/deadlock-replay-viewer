import { abilityId, isGun } from '../replay/ability.ts';
import { formatClock, sampleHero } from '../replay/sample.ts';
import type { HeroState } from '../replay/sample.ts';
import { campRemaining, chargeAt, firstAtOrAfter, lastAtOrBefore, reloadProgress, replayEffects, ultimateAt } from '../replay/timeline.ts';
import { staminaAt } from '../replay/stamina.ts';
import { teamOrder } from '../replay/spectator.ts';
import type { SpectatorAction } from '../replay/spectator.ts';
import { RELOAD, ZIPLINE } from '../replay/types.ts';
import type { ActiveEffect, Cooldown, HeroTrack, ItemTransaction, Replay } from '../replay/types.ts';
import { damageTaken, reduction } from './damage.ts';
import type { DamagePeriod, DamageSource } from './damage.ts';
import { abilityImage, damageImage, heroImage, itemPath, mapImage } from './icons.ts';
import { effectLabel, killDescription, labelFor, labelsReady, transactionLabel } from './labels.ts';
import { teamColor } from './scene.ts';
import rules from './shopRules.json' with { type: 'json' };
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
const BOOST = abilityId('citadel_ability_zipline_boost');

const TEAM_NAMES = ['Hidden King', 'Archmother'];
const FEED_SECONDS = 8;
const FEED_ROWS = 5;
const LONGEST_RESPAWN = 300;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') =>
  Object.assign(document.createElement(tag), { className, textContent: text });

function abilityAt(hero: HeroTrack, i: number, tick: number, catalog?: HeroInfo) {
  const recorded = hero.signatures?.[i];
  const current = lastAtOrBefore(recorded?.changes ?? [], tick) ?? recorded;
  const primary = catalog?.abilities[i] || recorded?.name || '';
  const id = current?.id ?? (primary ? abilityId(primary) : 0);
  return { id, primary, ability: current?.name || primary };
}

/** Writes souls with the game's smaller thousands suffix. */
function writeSouls(output: HTMLElement, text: string) {
  if (output.textContent === text) return;
  output.textContent = text.replace('k', '');
  if (text.endsWith('k')) output.append(el('small', '', 'k'));
}

const STARTING_SOULS = 800;
const CATEGORIES = ['weapon', 'spirit', 'vitality'];
const itemCategory = (item: string) => itemPath(item)?.split('/')[1] ?? '';
const itemTier = (item: string) => (rules.tiers as Record<string, number>)[item] ?? 0;
/** Souls an item of each tier costs, from the shop. */
const TIER_COST = [0, 800, 1600, 3200, 6400];

/** The top bar, kill feed and followed hero's panel, drawn into `root`. */
export function createHud(root: HTMLElement, replay: Replay, onSelect: (hero: number) => void,
  onSpectate: (action: SpectatorAction) => void, requestDraw: () => void) {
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
    const title = `${hero.hero} (${hero.player})`;
    button.title = title;
    const badge = el('i', 'ultimate');
    badge.hidden = true;
    const hp = el('i', 'hp');
    const fill = hp.appendChild(el('i'));
    const timer = el('span', 'respawn');
    const worth = el('span', 'net-worth');
    const face = el('span', 'portrait-face');
    face.append(heroImage(hero.heroId, hero.hero, 'top'), hp, timer);
    button.append(face, worth, badge);
    button.addEventListener('click', () => onSelect(index));
    return { button, title, fill, timer, worth, badge };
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
  const effects = el('ul', 'active-effects');
  effects.setAttribute('aria-label', 'Active effects and recent purchases for the followed hero');
  top.append(sides[0], score, sides[1], effects);
  const applications = replayEffects(replay);
  type Interval = Pick<ActiveEffect, 'tick' | 'end' | 'to' | 'stacks' | 'armor'>;
  const indicators = new Map<string, { hits: Interval[]; row: HTMLElement; timer?: HTMLElement }>();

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
  const summaryValues = el('div');
  const absorbed = el('div', 'absorbed-total');
  summaryValues.append('Total Damage: ', total, absorbed);
  totals.append(summaryValues, more);
  incoming.append(summary, scope, sources, totals);
  const spacious = matchMedia('(min-width: 900px) and (min-height: 520px)');
  let wide = incoming.open = spacious.matches;
  incoming.hidden = true;
  let damageAt: ReturnType<typeof damageTaken> | undefined;
  let previousRows: DamageSource[] | undefined;

  const feed = el('ol', 'feed');
  feed.setAttribute('aria-label', 'Kill feed');
  let feedKey = '';

  const panel = el('section', 'hero-panel');
  panel.setAttribute('aria-label', 'Followed hero');
  panel.hidden = true;
  const card = el('div', 'card');
  const name = el('b');
  const player = el('span');
  const bar = el('div', 'bar');
  bar.setAttribute('role', 'img');
  const meter = bar.appendChild(el('div', 'health-meter'));
  const barFill = meter.appendChild(el('i'));
  const regen = bar.appendChild(el('em', 'regen'));
  const barText = bar.appendChild(el('span'));
  const health = barText.appendChild(el('b'));
  const maximum = barText.appendChild(el('small'));
  const loss = barText.appendChild(el('output', 'recent-loss'));
  loss.title = 'Damage taken in the last second';
  const souls = el('output', 'souls');
  const stamina = el('meter', 'stamina');
  stamina.setAttribute('aria-label', 'Stamina');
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
  const gauges = [el('output'), el('output'), el('output')];
  readouts.append(...gauges);
  for (const gauge of gauges) gauge.append(el('b'), el('small'), el('i'));
  function readout(index: number, value: string | undefined, unit: string, title: string) {
    const gauge = gauges[index];
    gauge.hidden = value === undefined;
    if (value === undefined) return;
    const [number, suffix] = gauge.children;
    if (number.textContent !== value) number.textContent = value;
    if (gauge.title === title) return;
    suffix.textContent = unit;
    gauge.title = title;
    gauge.setAttribute('aria-label', title);
  }
  resources.append(level, souls, stamina, ammo, boost);
  let orders: ItemTransaction[] = [];
  let lastSlots: number | undefined;
  let lastItems: string[] | undefined;
  const itemTimers: { cell: HTMLElement; timers: Cooldown[] }[] = [];
  const slots = [0, 1, 2, 3].map((i) => {
    const slot = el('div', 'ability');
    slot.setAttribute('role', 'img');
    const cooldown = el('span', 'cooldown');
    const charges = el('span', 'charges');
    const key = el('kbd', '', String(i + 1));
    return { slot, cooldown, charges, key, id: -1, label: '', timers: [] as Cooldown[] };
  });
  const abilities = el('div', 'abilities');
  const points = el('output', 'ability-points');
  points.title = 'Available ability points';
  points.setAttribute('aria-label', points.title);
  abilities.append(...slots.map(({ slot }) => slot), points);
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
    const hint = el('kbd', '', key);
    if (action === 'next' || action === 'previous') hint.className = action;
    button.append(hint, label);
    button.setAttribute('aria-keyshortcuts', key);
    if (action === 'next') button.title = 'Left click in shoulder view or press ]';
    if (action === 'previous') button.title = 'Right click in shoulder view or press [';
    button.onclick = () => onSpectate(action);
    controls.append(button);
  }
  const timers = el('div', 'timers');
  const opening = replay.mapSpawns ?? { snacks: 180, crates: 180, bridge: 300, tunnelCrates: 300 };
  const bridges = replay.pickups?.filter(p => p.kind === 'bridge') ?? [];
  const firstSnack = replay.pickups?.find(p => p.kind === 'snack' && p.states.length)?.states[0].tick;
  const spawns = [
    [replay.camps?.length ? 'camp' : 120, 'Small Camps', 'camp_small'], [opening.crates, 'Crates & Statues', 'crate'],
    ['snacks', 'Healing Snacks', 'health'], ['bridge', 'Bridge Buffs', 'bridge'],
    [opening.tunnelCrates, 'Tunnel Crates', 'crate'], ['boss', 'Mid Boss', 'midboss'],
  ] as const;
  const countdowns = spawns.map(([at, label, icon]) => {
    const row = el('div');
    const time = el('time');
    row.append(time, label, mapImage(icon));
    timers.append(row);
    return { at, row, time };
  });
  stats.append(readouts, bar, resources, inventory);
  panel.append(watching, controls, stats, abilities, timers);
  root.replaceChildren(top, feed, panel, incoming);

  let info: Record<string, HeroInfo> = {};
  let shown = -1;
  let lastTick = -1;
  let lastPeriod = '';
  const showHero = (index: number) => {
    shown = index;
    lastTick = -1;
    panel.hidden = index < 0;
    root.classList.toggle('following', index >= 0);
    lastItems = undefined;
    effects.replaceChildren();
    indicators.clear();
    incoming.hidden = index < 0 || !replay.incoming;
    damageAt = incoming.hidden ? undefined : damageTaken(replay, index);
    previousRows = undefined;
    if (index < 0) return;
    const hero = heroes[index];
    root.style.setProperty('--team', teamColor(hero.team));
    root.classList.toggle('enemy-team', hero.team === 1);
    avatar.replaceChildren(heroImage(hero.heroId));
    souls.title = hero.balance ? 'Spendable souls' : 'Net worth';
    card.replaceChildren(heroImage(hero.heroId, hero.hero));
    name.textContent = hero.hero;
    player.textContent = hero.player;
    for (const slot of slots) slot.id = -1;
    function indicate(hit: Interval, label: string, from: number, ability?: string, timed = true) {
      const key = from + ':' + label;
      let group = indicators.get(key);
      if (!group) {
        const caster = heroes[from];
        const row = el('li', caster.team === hero.team ? 'friendly' : '');
        const timer = timed ? el('b') : undefined;
        row.hidden = true;
        row.title = from === index ? label : label + ' · ' + caster.hero;
        if (ability) row.append(abilityImage(ability, ''));
        row.append(el('span', '', label));
        if (timer) row.append(timer);
        effects.append(row);
        group = { hits: [], row, timer };
        indicators.set(key, group);
      }
      group.hits.push(hit);
    }
    for (const effect of applications) {
      if ((effect.to ?? effect.from) === index) indicate(effect, effectLabel(effect), effect.from, effect.ability);
    }
    for (const pickup of replay.pickups ?? []) {
      for (const { tick, collector, until, buff } of pickup.states) {
        if (collector !== index || until === undefined) continue;
        const label = buff ? buff[0].toUpperCase() + buff.slice(1) + ' Buff' : 'Healing Snack';
        indicate({ tick, end: until, to: index }, label, index);
      }
    }
    orders = replay.transactions?.filter(order => order.hero === index) ?? [];
    for (const [i, order] of orders.entries()) {
      const { tick, item } = order;
      const next = orders[i + 1]?.tick;
      const end = Math.min(tick + 2 * tickRate, next > tick ? next : Infinity);
      indicate({ tick, end }, transactionLabel(order), index, item, false);
    }
    for (const gain of replay.statGains ?? []) {
      if (gain.hero !== index) continue;
      indicate({ tick: gain.tick, end: gain.tick + 2 * tickRate }, '+' + gain.maxHealth + ' Max HP', index, undefined, false);
    }
  };
  Promise.all([heroInfo, labelsReady]).then(([loadedInfo]) => {
    info = loadedInfo;
    feedKey = '';
    lastTick = -1;
    for (const { button } of portraits) button.removeAttribute('aria-description');
    if (shown >= 0) showHero(shown);
    requestDraw();
  });

  return {
    upperPanels: [top, effects, watching, controls, incoming],
    lowerPanels: [stats, abilities, timers, barText, bar, ammo, boost],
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
        const { button, title, fill, timer, worth, badge } = portraits[index];
        const net = formatSouls(state.souls);
        writeSouls(worth, net);
        const dead = !state.health;
        button.classList.toggle('dead', dead);
        button.classList.toggle('selected', index === selected);
        if (button.ariaPressed !== String(index === selected)) button.ariaPressed = String(index === selected);
        fill.style.height = `${(100 * state.health) / Math.max(state.maxHealth, state.health, 1)}%`;
        const ult = ultimateAt(hero, tick);
        const seconds = ult ? Math.ceil(ult.remaining / tickRate) : 0;
        const status = !ult ? '' : !ult.trained ? 'Locked' : seconds ? seconds + 's' : 'Ready';
        const description = status && (ult?.trigger ? 'Follow-up ' : 'Ultimate ') + status;
        if (button.ariaDescription !== description) {
          button.ariaDescription = description;
          button.title = description ? title + ' · ' + description : title;
          badge.hidden = !ult?.trained;
          badge.classList.toggle('cooling', seconds > 0);
          badge.classList.toggle('trigger', !!ult?.trigger);
        }
        const back = respawns[index][sample];
        timer.textContent = dead && back >= 0 ? String(Math.ceil((back * ticksPerSample - tick) / tickRate)) : '';
      });
      teamSouls.forEach((output, team) => {
        const value = totals[team];
        writeSouls(output, value < 1000 ? String(value) : Math.floor(value / 1000) + 'k');
        output.title = TEAM_NAMES[team] + ' · ' + value + ' souls';
      });

      const first = firstAtOrAfter(replay.kills, tick, false);
      let from = first;
      while (from > 0 && first - from < FEED_ROWS && replay.kills[from - 1].tick > tick - FEED_SECONDS * tickRate) from--;
      const key = `${from}:${first}`;
      if (key !== feedKey) {
        feedKey = key;
        feed.replaceChildren(
          ...replay.kills.slice(from, first).map(kill => {
            const { killer, victim, assisters, gold, firstBlood, ability } = kill;
            const row = el('li');
            const unit = (name: string, hero: HeroTrack) => {
              const panel = el('span', name + ' team-' + hero.team);
              panel.style.setProperty('--team', teamColor(hero.team));
              panel.append(heroImage(hero.heroId, hero.hero), el('b', '', hero.player || hero.hero));
              return panel;
            };
            const killerHero = heroes[killer];
            if (killerHero) {
              const panel = unit('killer', killerHero);
              const extra = el('span', 'extra');
              for (const i of assisters ?? []) extra.append(heroImage(heroes[i].heroId, heroes[i].hero, true));
              if (gold) extra.append(el('span', 'reward', String(gold)));
              if (firstBlood) extra.append(el('strong', '', 'First Blood'));
              if (extra.childElementCount) {
                panel.append(extra);
                row.className = 'detailed';
              }
              row.append(panel);
            }
            const cause = el('span', 'cause');
            if (ability) {
              const icon = damageImage(isGun(ability) ? 'Gun damage' : 'Ability', ability);
              icon.alt = labelFor(ability);
              cause.append(icon);
            }
            cause.append(el('i', 'cross'), el('i', 'arrow'));
            row.append(cause, unit('victim', heroes[victim]));
            row.title = killDescription(kill, i => heroes[i]?.hero ?? 'The map');
            row.setAttribute('aria-label', row.title);
            return row;
          }),
        );
      }

      if (selected !== shown) showHero(selected);
      if (selected < 0) return;
      for (const { hits, row, timer } of indicators.values()) {
        let count = 0;
        let end = 0;
        let armor;
        for (const hit of hits) {
          if (tick < hit.tick || tick >= hit.end) continue;
          count += hit.stacks ? lastAtOrBefore(hit.stacks, tick)?.count || 1 : 1;
          if (hit.armor) armor = lastAtOrBefore(hit.armor, tick);
          end = Math.max(end, hit.end);
        }
        row.hidden = !count || (hits[0].to !== undefined && !heroes[selected].health[sample]);
        if (row.hidden || !timer) continue;
        const left = (Math.ceil(10 * (end - tick) / tickRate) / 10).toFixed(1);
        const protection = armor ? Math.ceil(armor.remaining) + '/' + Math.ceil(armor.max) + ' Armor \u00b7 ' : '';
        const time = protection + (count > 1 ? '×' + count + ' · ' : '') + left + 's';
        if (timer.textContent !== time) timer.textContent = time;
      }
      if (spacious.matches !== wide) wide = incoming.open = spacious.matches;
      const now = replay.clock[sample];
      let next = 0;
      let boss = 0;
      for (const camp of replay.camps ?? []) {
        const left = campRemaining(camp, tick, now);
        if (camp.boss) boss = left;
        else if (left && (!next || next > left)) next = left;
      }
      let bridge = opening.bridge ?? 0;
      for (const pickup of bridges) {
        const drop = lastAtOrBefore(pickup.states, tick);
        if (drop?.next && (bridge <= now || drop.next < bridge)) bridge = drop.next;
      }
      const seconds = Math.floor(now);
      const leftByType = {
        boss, camp: next, bridge: bridge - seconds,
        snacks: firstSnack !== undefined && tick >= firstSnack ? 0 : (opening.snacks ?? 0) - seconds,
      };
      let nextRow: HTMLElement | undefined;
      let soonest = Infinity;
      for (const { at, row, time } of countdowns) {
        const left = typeof at === 'string' ? leftByType[at] : (at ?? 0) - seconds;
        const hidden = left <= 0 || now < 0;
        if (row.hidden !== hidden) row.hidden = hidden;
        if (hidden) continue;
        if (left < soonest) {
          soonest = left;
          nextRow = row;
        }
        row.style.setProperty('--left', 100 * left / Math.min(left + now, LONGEST_RESPAWN) + '%');
        const text = formatClock(left);
        if (time.textContent !== text) time.textContent = text;
      }
      for (const { row } of countdowns) row.classList.toggle('next', row === nextRow);
      if (timers.hidden === !!nextRow) timers.hidden = !nextRow;
      const report = damageAt?.(tick, scope.value as DamagePeriod);
      const rows = report?.rows;
      const blocked = report?.absorbed ?? 0;
      const amount = blocked ? 'Absorbed ' + (blocked < 0.5 ? '<1' : Math.round(blocked)) : '';
      if (absorbed.textContent !== amount) absorbed.textContent = amount;
      if (rows && rows !== previousRows) {
        previousRows = rows;
        const sum = rows.reduce((amount, row) => amount + row.damage, 0);
        const longest = Math.max(...rows.map((row) => Math.max(row.damage, row.preDamage ?? 0)));
        total.textContent = String(sum);
        more.disabled = !rows.length;
        sources.replaceChildren(...rows.map((sourceRow) => {
          const { attacker, damage, count, kind, ability, npc } = sourceRow;
          const row = el('li');
          const source = heroes[attacker];
          const label = ability ? labelFor(ability) : npc?.startsWith('neutral_')
            ? npc.replace(/^neutral_/, '').replaceAll('_', ' ') : kind;
          row.append(source ? heroImage(source.heroId, source.hero) : damageImage(kind, npc ?? ability));
          const meter = el('span', 'damage-meter');
          if (source && kind !== 'Other') meter.append(damageImage(kind, ability));
          meter.append(el('span', '', label));
          if (count > 1) meter.append(el('small', '', 'x' + count));
          const percent = reduction(sourceRow);
          if (percent) {
            meter.append(el('small', 'reduced', (percent > 0 ? '-' : '+') + Math.abs(percent) + '%'));
            meter.title = percent + '% less damage than the recorded amount before reductions';
          }
          const full = Math.max(damage, sourceRow.preDamage ?? 0);
          meter.style.setProperty('--full', `${100 * full / longest}%`);
          meter.style.setProperty('--amount', `${100 * damage / longest}%`);
          if (kind === 'Ability') meter.classList.add('spirit');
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
      bar.style.setProperty('--notch', `${25000 / Math.max(state.maxHealth, state.health, 1)}%`);
      barFill.style.setProperty('--hp', `${(100 * state.health) / Math.max(state.maxHealth, state.health, 1)}%`);
      const deferred = state.health ? lastAtOrBefore(hero.deferredDamage ?? [], tick)?.amount ?? 0 : 0;
      barFill.style.setProperty('--deferred', Math.min(100, 100 * deferred / Math.max(state.health, 1)) + '%');
      const pending = deferred ? ' \u00b7 ' + Math.ceil(deferred) + ' pending damage' : '';
      bar.title = state.health + ' / ' + state.maxHealth + ' health' + pending;
      bar.setAttribute('aria-label', bar.title);
      loss.hidden = !state.health || !report?.recent;
      loss.textContent = report?.recent ? String(report.recent) : '';
      health.textContent = String(state.health);
      maximum.textContent = ` / ${state.maxHealth}`;
      bar.classList.toggle('low', state.health > 0 && state.health < 0.3 * state.maxHealth);
      souls.textContent = formatSouls(hero.balance?.[sample] ?? state.souls);
      const energy = staminaAt(hero, tick, ticksPerSample);
      stamina.hidden = !energy;
      if (energy) {
        stamina.max = energy.max;
        stamina.value = energy.value;
        stamina.style.setProperty('--pips', String(energy.max));
        stamina.style.setProperty('--energy', String(energy.value / energy.max));
      }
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
      if (reloading) {
        const progress = reloadProgress(hero, tick, ticksPerSample);
        ammo.style.setProperty('--reload', progress === undefined ? '7%' : progress * 100 + '%');
      }
      rounds.textContent = String(clip);
      capacity.textContent = limit ? ' / ' + limit : '';
      ammo.style.setProperty('--rounds', String(limit ? Math.min(1, clip / limit) : 1));
      ammo.setAttribute('aria-label', (reloading ? 'Reloading, ' : '') + clip + ' rounds' + (limit ? ' of ' + limit : ''));
      regen.hidden = current?.regen === undefined;
      regen.textContent = current?.regen?.toFixed(1) ?? '';
      level.hidden = !current;
      level.textContent = String(current?.level ?? '');
      if (current) {
        const [from, to] = [rules.levels[current.level - 1] ?? 0, rules.levels[current.level] ?? Infinity];
        const progress = Math.max(0, Math.min(1, (state.souls - STARTING_SOULS - from) / (to - from)));
        level.style.setProperty('--fill', progress * 100 + '%');
      }
      const bonus = current?.investment;
      if (bonus) {
        readout(0, String(bonus.weapon), '%', 'Weapon bonus from shop investment');
        readout(1, String(bonus.spirit), '', 'Spirit bonus from shop investment');
      } else {
        readout(0, limit ? String(limit) : undefined, 'MAG', 'Magazine capacity');
        readout(1, current?.regen?.toFixed(1), 'HP/S', 'Health regeneration per second');
      }
      readout(2, String(state.maxHealth), 'HP', bonus
        ? 'Maximum health · Vitality bonus from shop investment +' + bonus.vitality : 'Maximum health');
      const available = current?.abilityPoints;
      points.hidden = available === undefined;
      const text = available === undefined ? '' : String(available);
      if (points.textContent !== text) points.textContent = text;
      inventory.hidden = !current;
      if (current && current.items !== lastItems) {
        lastItems = current.items;
        lastSlots = undefined;
        itemTimers.length = 0;
        const cells = Array.from({ length: Math.max(12, current.items.length) }, (_, i) => {
          const item = current.items[i];
          const cell = el('span');
          if (!item) return cell;
          const order = lastAtOrBefore(orders.filter(e => e.item === item), current.tick);
          const title = order && !order.sell
            ? transactionLabel(order) + ' · ' + formatClock(replay.clock[Math.floor(order.tick / ticksPerSample)])
            : labelFor(item);
          cell.title = title;
          cell.tabIndex = 0;
          cell.setAttribute('role', 'listitem');
          cell.setAttribute('aria-label', title);
          cell.className = 'item ' + itemCategory(item);
          cell.append(abilityImage(item, ''));
          const tier = itemTier(item);
          if (tier) cell.append(el('small', '', ['', 'I', 'II', 'III', 'IV', 'V'][tier]));
          const timers = hero.cooldowns?.[abilityId(item)];
          if (timers?.length) itemTimers.push({ cell, timers });
          return cell;
        });
        inventory.replaceChildren(...cells);
        CATEGORIES.forEach((category, i) => {
          const spent = current.items.reduce((sum, item) => sum + (itemCategory(item) === category ? TIER_COST[itemTier(item)] ?? 0 : 0), 0);
          const steps = rules.investment.filter((threshold) => spent >= threshold).length;
          gauges[i].style.setProperty('--invested', 100 * steps / rules.investment.length + '%');
        });
      }
      if (current && current.inventorySlots !== lastSlots) {
        lastSlots = current.inventorySlots;
        const open = Math.max(lastSlots ?? 12, current.items.length);
        inventory.setAttribute('aria-label', 'Equipped items: ' + current.items.length + ' of ' + open + ' unlocked slots');
        for (let i = 0; i < inventory.children.length; i++) {
          inventory.children[i].classList.toggle('unavailable', i >= open);
        }
      }
      if (current) for (const { cell, timers } of itemTimers) {
        const timer = lastAtOrBefore(timers, tick);
        const left = timer ? timer.ready - tick : 0;
        if (timer && left > 0) {
          const seconds = String(Math.ceil(left / tickRate));
          if (cell.dataset.cooldown !== seconds) {
            cell.dataset.cooldown = seconds;
            cell.ariaDescription = seconds + 's remaining';
          }
          cell.style.setProperty('--left', String(Math.min(1, left / timer.duration)));
        } else if (cell.dataset.cooldown) {
          delete cell.dataset.cooldown;
          cell.removeAttribute('aria-description');
          cell.style.removeProperty('--left');
        }
      }
      const catalog = info[hero.heroId];
      for (const [i, slot] of slots.entries()) {
        const { id, ability, primary } = abilityAt(hero, i, tick, catalog);
        if (id !== slot.id) {
          slot.id = id;
          slot.slot.hidden = !id;
          if (!id) continue;
          slot.label = ability ? labelFor(ability) : 'Ability ' + (i + 1);
          slot.slot.replaceChildren(abilityImage(ability, slot.label, primary), slot.cooldown, slot.charges, slot.key);
          const duration = ability === primary ? (catalog?.cooldowns[i] ?? 0) * tickRate : 0;
          slot.timers = hero.cooldowns?.[id] ?? replay.casts
            .filter((cast) => cast.hero === selected && cast.ability === ability)
            .map(({ tick }) => ({ tick, ready: tick + duration, duration }));
        }
        if (!id) continue;
        const ult = i === 3 ? ultimateAt(hero, tick) : undefined;
        const locked = ult ? !ult.trained : hero.unlocked !== undefined && !(hero.unlocked[sample] & (1 << i));
        slot.slot.classList.toggle('locked', locked);
        const rank = locked ? undefined : lastAtOrBefore(hero.signatures?.[i]?.upgrades ?? [], tick)?.rank;
        if (rank === undefined) {
          if (slot.slot.dataset.rank) delete slot.slot.dataset.rank;
        } else if (slot.slot.dataset.rank !== String(rank)) slot.slot.dataset.rank = String(rank);
        const charge = locked ? undefined : chargeAt(hero, id, tick);
        slot.charges.hidden = !charge;
        let title = locked ? `${slot.label} (Locked)` : slot.label;
        if (rank !== undefined) title += ' \u00b7 ' + rank + '/3 upgrades';
        if (charge) {
          const count = String(charge.count);
          if (slot.charges.textContent !== count) slot.charges.textContent = count;
          const fill = charge.duration ? 1 - Math.min(1, charge.remaining / charge.duration) : 1;
          slot.charges.style.setProperty('--fill', String(fill));
          title += ' · ' + count + (charge.count === 1 ? ' charge' : ' charges');
          if (charge.remaining) title += ' · Next in ' + Math.ceil(charge.remaining / tickRate) + 's';
        }
        if (slot.slot.title !== title) {
          slot.slot.title = title;
          slot.slot.setAttribute('aria-label', title);
        }
        const last = locked || ult ? undefined : lastAtOrBefore(slot.timers, tick);
        const left = ult?.remaining ?? (last ? last.ready - tick : 0);
        const duration = ult?.duration ?? last?.duration ?? 0;
        slot.slot.classList.toggle('cooling', left > 0);
        slot.slot.style.setProperty('--left', duration && left > 0 ? String(Math.min(1, left / duration)) : '0');
        slot.cooldown.textContent = left > 0 ? String(Math.ceil(left / tickRate)) : '';
      }
    },
  };
}
