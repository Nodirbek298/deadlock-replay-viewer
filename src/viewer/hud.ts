import { abilityId, isGun } from '../replay/ability.ts';
import { formatClock, sampleHero } from '../replay/sample.ts';
import type { HeroState } from '../replay/sample.ts';
import { campRemaining, chargeAt, effectExpiryAt, firstAtOrAfter, itemActivityAt, itemHistories, lastAtOrBefore, reloadProgress, replayEffects, ultimateAt, ultimateReadyAt, type ItemHistory } from '../replay/timeline.ts';
import { staminaAt } from '../replay/stamina.ts';
import { teamOrder } from '../replay/spectator.ts';
import type { SpectatorAction } from '../replay/spectator.ts';
import { RELOAD, ZIPLINE } from '../replay/types.ts';
import type { ActiveEffect, BossKill, Cooldown, HeroStats, HeroTrack, IncomingDamage, Kill, Replay, SoulBag, Team } from '../replay/types.ts';
import gameRules from '../replay/gameRules.json' with { type: 'json' };
import { damageCounters, damageReport, reduction, sumShares } from './damage.ts';
import type { DamageShares, DamageSource } from './damage.ts';
import { write } from './frames.ts';
import { abilityImage, damageImage, hasPicture, heroImage, hudImage, mapImage } from './icons.ts';
import { effectLabel, effectTimer, killDescription, labelFor, labelsReady, sourceLabel, transactionLabel } from './labels.ts';
import { campCountdown } from './minimap.ts';
import { teamColor } from './scene.ts';
import { createItemCard, type ItemEffect } from './itemCard.ts';
import { heroPower, investmentFill, levelProgress, quickbuyStatus } from './shop.ts';
import { blowsTo, formatSouls, hurtFor, isLowHealth, recentLoss, soulCounts, soulsShown } from './vitals.ts';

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
const itemEffects = json<Record<string, ItemEffect[]>>('game/itemEffects.json', {});
const BOOST = abilityId('citadel_ability_zipline_boost');

const TEAM_NAMES = ['Hidden King', 'Archmother'];
const FEED_SECONDS = 8;
const FEED_ROWS = 5;
const LONGEST_RESPAWN = 300;
/** citadel_kill_streak_min. */
const KILL_STREAK = 3;
const STREAK_SECONDS = 5;
const REJUVENATOR_SECONDS = 180;
const FLIP_SECONDS = 0.3;
const RECHARGED_SECONDS = 0.3;
const BOSSES: Record<BossKill['kind'], [name: string, icon: string]> = {
  Guardian: ['Guardian', 'guardian'], Walker: ['Walker', 'walker'], 'Base Guardian': ['Base Guardians', 'guardian'],
  Shrine: ['Shrine', 'shrine'], Patron: ['Patron', 'patron'], 'Mid Boss': ['MidBoss', 'neutral'],
};
const LANES: Record<number, string> = { 1: 'yellow', 3: 'green', 4: 'blue', 6: 'green' };
/** Unsecured souls from which the game warns more strongly. */
const UNSECURED = [500, 1000, 2000];

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') =>
  Object.assign(document.createElement(tag), { className, textContent: text });

function abilityAt(hero: HeroTrack, i: number, tick: number, catalog?: HeroInfo) {
  const recorded = hero.signatures?.[i];
  const current = lastAtOrBefore(recorded?.changes ?? [], tick) ?? recorded;
  const primary = catalog?.abilities[i] || recorded?.name || '';
  const id = current?.id ?? (primary ? abilityId(primary) : 0);
  return { id, primary, ability: current?.name || primary };
}

const shareLength = ({ damage, before }: DamageShares['weapon']) => Math.max(damage, before || 0);
const damageLength = ({ weapon, spirit }: DamageShares) => shareLength(weapon) + shareLength(spirit);

/** A bar `track` Panorama pixels long. Without a track it leaves out what was taken off. */
function damageBar({ weapon, spirit, pure }: DamageShares, longest: number, track = 0) {
  const bar = el('span', 'damage-bar');
  for (const [type, share] of [['weapon', weapon], [pure && pure === spirit.damage ? 'pure' : 'spirit', spirit]] as const) {
    const part = bar.appendChild(el('i', type));
    const length = track ? shareLength(share) : share.damage;
    part.style.setProperty('--size', 100 * length / Math.max(1, longest) + '%');
    if (!track || !reduction(share.damage, share.before)) continue;
    const adjusted = Math.abs(share.before - share.damage) / length;
    const cut = part.appendChild(el('i'));
    cut.style.setProperty('--size', 100 * adjusted + '%');
    // Panorama starts and ends an edge on a dash and shares the rest out between the gaps.
    cut.style.setProperty('--gaps', String(Math.max(1, Math.ceil((track * adjusted * length / longest + 24) / 48) - 1)));
  }
  return bar;
}

/** Plays an animation of the stylesheet by the time since it began, so that it follows the replay's seeks, stops and speed. */
function play(element: HTMLElement, name: string, age: number, seconds: number) {
  const on = age >= 0 && age < seconds;
  element.classList.toggle(name, on);
  if (on) element.style.setProperty('--age', String(age));
  return on;
}

/** Writes souls with the game's smaller thousands suffix. */
function writeSouls(output: HTMLElement, text: string) {
  if (output.textContent === text) return;
  output.textContent = text.replace('k', '');
  if (text.endsWith('k')) output.append(el('small', '', 'k'));
}

/** The scoreboard stops when a player leaves, and shows that moment until they return. */
function scoreboardTick({ connection = [] }: HeroTrack, tick: number) {
  let i = firstAtOrAfter(connection, tick, false) - 1;
  if (i < 0 || connection[i].value === 'connected') return tick;
  while (i > 0 && connection[i - 1].value !== 'connected') i--;
  return connection[i].tick;
}

/** The top bar, kill feed and followed hero's panel, drawn into `root`. */
export function createHud(root: HTMLElement, fixedPanels: HTMLElement[], replay: Replay, onSelect: (hero: number) => void,
  onSpectate: (action: SpectatorAction) => void, requestDraw: () => void) {
  const state = {} as HeroState;
  const { heroes, tickRate, ticksPerSample, sampleCount } = replay;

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
    const network = el('span', 'network-status');
    const face = el('span', 'portrait-face');
    const art = heroImage(hero.heroId, hero.hero, 'top');
    face.style.setProperty('--art', `url('${art.src}')`);
    face.append(art, hp, timer, network);
    const streak = el('span', 'kill-streak');
    const streakCount = el('b');
    const streakLabel = el('span');
    streak.append(streakCount, streakLabel);
    streak.hidden = true;
    button.append(face, worth, badge, el('span', 'critical', 'Critical'), streak);
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => onSelect(index));
    const firstBlood = replay.kills.find((kill) => kill.firstBlood && kill.killer === index)?.tick ?? -Infinity;
    return { button, title, fill, timer, worth, badge, streak, streakCount, streakLabel, firstBlood };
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
  const rejuvenators = el('div', 'rejuvenators');
  const dial = el('div', 'rejuvenator-dial');
  const dialTime = el('output');
  dial.append(el('i', 'ring'), hudImage('rejuvenator'), dialTime);
  const charges = [0, 1].map((team) => {
    const side = el('div');
    const time = el('output');
    side.title = TEAM_NAMES[team] + ' rejuvenators';
    side.append(time);
    return { side, time, count: 0 };
  });
  rejuvenators.append(charges[0].side, dial, charges[1].side);
  score.append(rejuvenators);
  const midBoss = replay.camps?.find((camp) => camp.boss);
  const top = el('header', 'topbar');
  const effects = el('ul', 'active-effects');
  effects.setAttribute('aria-label', 'Active effects and recent purchases for the followed hero');
  top.append(sides[0], score, sides[1], effects);
  const applications = replayEffects(replay);
  type Interval = Pick<ActiveEffect, 'tick' | 'end' | 'to' | 'stacks' | 'armor' | 'expires'>;
  const indicators = new Map<string, { hits: Interval[]; row: HTMLElement; timer?: HTMLElement }>();

  const incoming = el('section', 'incoming');
  incoming.setAttribute('aria-label', 'Damage report');
  const header = incoming.appendChild(el('div', 'damage-header'));
  const avatar = el('button', 'damage-hero');
  avatar.setAttribute('aria-label', 'Open the damage report');
  const title = el('button', 'damage-title');
  const scope = el('select');
  scope.setAttribute('aria-label', 'Damage period');
  for (const [seconds, label] of [[0, 'Current Life'], [600, '10 minutes'], [300, '5 minutes'], [180, '3 minutes'], [60, '1 minute'], [30, '30s']]) {
    scope.add(new Option(String(label), String(seconds)));
  }
  const heading = el('div', 'damage-heading');
  heading.append(title, el('span', 'last-death', '(Last Death)'), scope);
  const close = el('button', 'damage-close');
  close.setAttribute('aria-label', 'Close the damage report');
  header.append(avatar, heading, close);
  let mode: 'tab' | 'compact' | 'outgoing' | 'full';
  function setMode(next: typeof mode) {
    incoming.dataset.mode = mode = next;
    title.textContent = next === 'outgoing' ? 'Outgoing Damage' : 'Incoming Damage';
    avatar.tabIndex = next === 'tab' ? 0 : -1;
    previousRows = undefined;
    lastTick = -1;
  }
  header.onclick = (event) => {
    // Firefox sends the click that picks a period from the option.
    if (scope.contains(event.target as Node)) return;
    setMode(event.target === close ? 'tab' : mode === 'compact' ? 'outgoing' : 'compact');
    // A click from the keyboard would leave the focus on a hidden button.
    if (!event.detail && mode === 'tab') avatar.focus();
  };
  // Playback keys stay with the page after a mouse click here.
  incoming.onmousedown = (event) => { if (!scope.contains(event.target as Node)) event.preventDefault(); };
  const split = incoming.appendChild(el('div', 'damage-split'));
  const columns = el('div', 'damage-columns');
  const columnToggle = el('button', '', 'Damage By Hero');
  columnToggle.setAttribute('aria-expanded', 'true');
  columnToggle.onclick = () => {
    columnToggle.setAttribute('aria-expanded', String(!incoming.classList.toggle('no-columns')));
    previousRows = undefined;
    lastTick = -1;
  };
  const byHero = incoming.appendChild(el('div', 'damage-by-hero'));
  byHero.append(columnToggle, columns);
  const sources = el('ol');
  sources.setAttribute('aria-label', 'Damage by source');
  const totals = el('div', 'damage-total');
  const total = el('b');
  const more = el('button', '', 'Show More');
  more.onclick = () => setMode('full');
  const sum = el('div');
  sum.append('Total Damage: ', total);
  totals.append(sum, more);
  incoming.append(sources, totals);
  const spacious = matchMedia('(min-width: 900px) and (min-height: 520px)');
  let wide = spacious.matches;
  incoming.hidden = true;
  let damageAt: ReturnType<typeof damageReport> | undefined;
  let previousRows: DamageSource[] | undefined;
  let lastTick = -1;
  // The HUD is made anew once the whole match is read, and must not undo what was picked by then.
  const before = root.querySelector<HTMLElement>('.incoming');
  setMode(before?.dataset.mode as typeof mode ?? (wide ? 'compact' : 'tab'));
  scope.value = before?.querySelector('select')?.value ?? '0';
  if (before?.classList.contains('no-columns')) columnToggle.click();
  const sourceImage = ({ attacker, kind, ability, npc }: IncomingDamage) => {
    const source = heroes[attacker];
    return source ? heroImage(source.heroId, source.hero) : hasPicture(kind) ? damageImage(kind, npc ?? ability) : undefined;
  };

  const feed = el('ol', 'feed');
  feed.setAttribute('aria-label', 'Kill feed');
  let feedKey = '';
  type FeedEvent = Kill | BossKill | SoulBag;
  const news = ([] as FeedEvent[]).concat(replay.kills, replay.bossKills ?? [], replay.soulBags ?? [])
    .sort((a, b) => a.tick - b.tick);

  function plate(side: string, team: Team, image: HTMLElement, label: string) {
    const panel = el('span', side + ' team-' + team);
    if (team >= 0) panel.style.setProperty('--team', teamColor(team));
    panel.append(image, el('b', '', label));
    return panel;
  }
  function heroPlate(side: string, index: number) {
    const { heroId, hero, team, player } = heroes[index];
    return plate(side, team, heroImage(heroId, hero), player || hero);
  }
  function feedRow(event: FeedEvent) {
    const row = el('li');
    if ('hero' in event) {
      const { hero, victim, gold } = event;
      row.className = 'soul-bag';
      const bag = plate('victim', heroes[hero].team, el('span', 'reward', String(gold)), 'Soul Bag');
      const owner = el('span', 'owner');
      owner.style.setProperty('--team', teamColor(heroes[victim].team));
      const stolen = heroes[hero].team !== heroes[victim].team;
      if (stolen) owner.append(el('strong', '', 'Stolen!'));
      if (hero !== victim) owner.append(heroImage(heroes[victim].heroId, heroes[victim].hero, true));
      bag.append(owner);
      row.append(heroPlate('killer', hero), bag);
      row.title = `${heroes[hero].hero} ${stolen ? 'steals' : 'recovers'} a Soul Bag from ${heroes[victim].hero}`;
      row.setAttribute('aria-label', row.title);
      return row;
    }
    const { killer, gold, ability } = event;
    const boss = 'kind' in event ? event : undefined;
    const kill = 'kind' in event ? undefined : event;
    const source = heroes[killer] ? heroPlate('killer', killer)
      : boss?.trooper !== undefined ? plate('killer', boss.killerTeam, hudImage('trooper'), 'Trooper #' + boss.trooper) : undefined;
    if (source) {
      const extra = el('span', 'extra');
      for (const i of kill?.assisters ?? []) extra.append(heroImage(heroes[i].heroId, heroes[i].hero, true));
      if (gold) extra.append(el('span', 'reward', String(gold)));
      if (extra.childElementCount) {
        source.append(extra);
        row.className = 'detailed';
      }
      row.append(source);
    }
    const cause = el('span', 'cause');
    if (ability) {
      const icon = damageImage(isGun(ability) ? 'Gun damage' : 'Ability', ability);
      icon.alt = labelFor(ability);
      if (!ability.startsWith('upgrade_')) icon.className = 'washed';
      cause.append(icon);
    }
    cause.append(el('i', 'cross'), el('i', 'arrow'));
    row.append(cause);
    const hero = (i: number) => heroes[i]?.hero ?? 'The map';
    if (boss) {
      const [name, icon] = BOSSES[boss.kind];
      const victim = plate('victim', boss.team, hudImage(icon), name);
      const lane = LANES[boss.lane ?? 0];
      if (lane && boss.kind !== 'Mid Boss') victim.querySelector('b')!.before(hudImage('lane_' + lane));
      row.classList.add('boss');
      row.classList.toggle('neutral', boss.team < 0);
      row.append(victim);
      row.title = (boss.trooper === undefined ? hero(killer) : 'A trooper') + ' destroyed ' + name + (ability ? ' with ' + labelFor(ability) : '');
    } else {
      row.append(heroPlate('victim', kill!.victim));
      row.title = killDescription(kill!, hero);
    }
    row.setAttribute('aria-label', row.title);
    return row;
  }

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
  const barLost = meter.appendChild(el('i', 'lost'));
  const barShield = meter.appendChild(el('i', 'shield'));
  const regen = bar.appendChild(el('em', 'regen'));
  const barText = bar.appendChild(el('span'));
  const health = barText.appendChild(el('b'));
  const maximum = barText.appendChild(el('small'));
  const losses = [0, 1, 2, 3].map((i) => {
    const row = barText.appendChild(el('output', 'recent-loss'));
    row.title = 'Recent damage from one source';
    row.style.setProperty('--row', String(i));
    return { row, source: row.appendChild(el('i')), amount: row.appendChild(document.createTextNode('')) };
  });
  let lossesAt: ReturnType<typeof damageCounters> | undefined;
  const lossIcons = new Map<number | string, HTMLImageElement | undefined>();
  const wallet = el('div', 'wallet');
  const souls = el('output', 'souls');
  const soulCount = souls.appendChild(el('span'));
  let counts: ReturnType<typeof soulCounts> = [];
  let blows: ReturnType<typeof blowsTo> = [];
  const unsecured = el('output', 'unsecured');
  unsecured.title = 'Souls lost on death';
  const unsecuredAmount = el('b');
  unsecured.append(unsecuredAmount, el('span', '', 'Haunted Souls'));
  wallet.append(souls, unsecured);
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
  resources.append(level, wallet, stamina, ammo, boost);
  const queue = el('div', 'queue');
  const queueCount = el('small', 'queue-size');
  let queued: string[] | undefined;
  let priced: HeroStats | undefined;
  let wealth = 0;
  const district = el('div', 'district');
  const districtName = el('span');
  const building = el('span');
  district.append(districtName, building);
  let lastDistrict = 0;
  let histories = new Map<string, ItemHistory>();
  let lastSlots: number | undefined;
  let lastItems: string[] | undefined;
  const itemTimers: { cell: HTMLElement; timers: Cooldown[]; history?: ItemHistory }[] = [];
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
    ['out', 'Zoom Out', ''], ['in', 'Zoom In', ''],
    ['team', 'Change Team', 'T'], ['hide', 'Hide HUD', 'H'],
  ] as const) {
    const button = el('button');
    const hint = el('kbd', '', key);
    if (action === 'next' || action === 'previous' || action === 'out' || action === 'in') hint.className = action;
    button.append(hint, label);
    if (key) button.setAttribute('aria-keyshortcuts', key);
    if (action === 'next') button.title = 'Left click in shoulder view or press ]';
    if (action === 'previous') button.title = 'Right click in shoulder view or press [';
    if (action === 'out') button.title = 'Scroll down in shoulder view';
    if (action === 'in') button.title = 'Scroll up in shoulder view';
    button.onclick = () => onSpectate(action);
    controls.append(button);
  }
  const timers = el('div', 'timers');
  const nextCamp = campCountdown(replay);
  const campNames = { camp_small: 'Small Camps', camp_medium: 'Medium Camps', camp_large: 'Large Camps', vault: 'Sinner’s Sacrifice' };
  let campIcon: keyof typeof campNames | undefined = 'camp_small';
  const opening = { crates: 180, bridge: 300, tunnelCrates: 300, ...replay.mapSpawns };
  const bridges = replay.pickups?.filter(p => p.kind === 'bridge') ?? [];
  const spawns = [
    [replay.camps?.length ? 'camp' : 120, 'Small Camps', 'camp_small'], [opening.crates, 'Crates & Statues', 'crate'],
    // The game counts to the crates here too, though the first snacks appear 30 seconds sooner.
    [opening.crates, 'Healing Snacks', 'health'], ['bridge', 'Bridge Buffs', 'bridge'],
    [opening.tunnelCrates, 'Tunnel Crates', 'crate'], ['boss', 'Mid Boss', 'midboss'],
  ] as const;
  const countdowns = spawns.map(([at, label, icon]) => {
    const row = el('div');
    const time = el('time');
    row.append(time, label, mapImage(icon));
    timers.append(row);
    return { at, row, time };
  });
  stats.append(readouts, bar, resources, inventory, queue);
  const itemCard = createItemCard(stats, replay, itemEffects);
  panel.append(watching, controls, stats, abilities, timers, district);
  root.replaceChildren(top, feed, panel, incoming);
  const reserved: DOMRect[] = [];
  const panels = [...fixedPanels, top, watching, incoming, effects, bar, barText, stats, abilities, points, boost, ammo,
    ...slots.flatMap(({ slot, key }) => [slot, key])];
  const resize = new ResizeObserver(() => {
    reserved.length = 0;
    for (const part of panels) {
      const box = part.getBoundingClientRect();
      if (box.width && box.height) reserved.push(box);
    }
    requestDraw();
  });
  for (const part of [...panels, panel]) resize.observe(part);

  let info: Record<string, HeroInfo> = {};
  let shown = -1;
  let lastPeriod = '';
  const showHero = (index: number) => {
    shown = index;
    lastTick = -1;
    panel.hidden = index < 0;
    root.classList.toggle('following', index >= 0);
    itemCard.hide();
    lastItems = undefined;
    queued = undefined;
    queue.replaceChildren();
    effects.replaceChildren();
    indicators.clear();
    incoming.hidden = index < 0 || !replay.incoming;
    damageAt = incoming.hidden ? undefined : damageReport(replay, index);
    previousRows = undefined;
    if (index < 0) return;
    const hero = heroes[index];
    root.style.setProperty('--team', teamColor(hero.team));
    root.classList.toggle('enemy-team', hero.team === 1);
    avatar.replaceChildren(heroImage(hero.heroId));
    counts = hero.balance ? soulCounts(hero.balance, ticksPerSample, tickRate, replay.firstTick) : [];
    blows = blowsTo(replay, index);
    lossesAt = damageCounters(replay.incoming?.filter((hit) => hit.victim === index && hit.damage > 0) ?? [], tickRate);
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
    histories = itemHistories(replay, index);
    const orders = replay.transactions?.filter(order => order.hero === index) ?? [];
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
    reserved,
    dispose: () => resize.disconnect(),
    dismissItem: itemCard.hide,
    update(tick: number, selected: number) {
      tick = Math.floor(tick);
      if (tick === lastTick && selected === shown && scope.value === lastPeriod && spacious.matches === wide) return;
      lastTick = tick;
      lastPeriod = scope.value;
      const sample = Math.min(Math.floor(tick / ticksPerSample), sampleCount - 1);
      write(clock, formatClock(replay.clock[sample]));
      const totals = [0, 0];
      heroes.forEach((hero, index) => {
        const shownTick = scoreboardTick(hero, tick);
        sampleHero(replay, hero, shownTick, state);
        if (hero.team === 0 || hero.team === 1) totals[hero.team] += state.souls;
        const { button, title, fill, timer, worth, badge, streak, streakCount, streakLabel, firstBlood } = portraits[index];
        const net = formatSouls(state.souls);
        writeSouls(worth, net);
        const dead = !state.health;
        button.classList.toggle('dead', dead);
        let fell = Math.floor(shownTick / ticksPerSample);
        const flipped = fell - Math.ceil(FLIP_SECONDS * tickRate / ticksPerSample);
        while (fell > flipped && !hero.health[fell]) fell--;
        play(button, 'fallen', dead && fell > flipped ? (tick - (fell + 1) * ticksPerSample) / tickRate : -1, FLIP_SECONDS);
        const connection = lastAtOrBefore(hero.connection ?? [], tick)?.value ?? 'connected';
        button.classList.toggle('disconnected', connection !== 'connected');
        button.classList.toggle('abandoned', connection === 'abandoned');
        button.classList.toggle('rejuvenated', !!lastAtOrBefore(hero.rejuvenated ?? [], shownTick)?.value);
        const kills = lastAtOrBefore(hero.streaks ?? [], tick);
        const spree = !!kills && kills.value >= KILL_STREAK;
        button.classList.toggle('on-streak', spree);
        const first = tick >= firstBlood && tick < firstBlood + STREAK_SECONDS * tickRate;
        const age = first ? tick - firstBlood : spree ? tick - kills.tick : Infinity;
        const cheer = age < STREAK_SECONDS * tickRate;
        streak.hidden = !cheer;
        button.classList.toggle('cheered', cheer);
        if (cheer) {
          streak.style.setProperty('--age', String(age / tickRate));
          write(streakCount, first ? '' : String(kills!.value));
          write(streakLabel, first ? 'First\nBlood!' : 'Kill\nStreak!');
        }
        const low = isLowHealth(state);
        button.classList.toggle('low', low);
        if (low) button.style.setProperty('--now', String(tick / tickRate));
        button.classList.toggle('selected', index === selected);
        if (button.ariaPressed !== String(index === selected)) button.ariaPressed = String(index === selected);
        fill.style.height = `${(100 * state.health) / Math.max(state.maxHealth, state.health, 1)}%`;
        const ult = ultimateAt(hero, shownTick);
        play(badge, 'recharged', (tick - (ultimateReadyAt(hero, shownTick) ?? Infinity)) / tickRate, RECHARGED_SECONDS);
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
        const back = lastAtOrBefore(hero.respawns ?? [], tick);
        write(timer, dead && back && back.value >= tick ? String(Math.ceil((back.value - tick) / tickRate)) : '');
      });
      let buffLeft = 0;
      for (const [team, charge] of charges.entries()) {
        const { count = 0, until = 0 } = lastAtOrBefore(replay.rejuvenators?.[team] ?? [], tick)?.value ?? {};
        if (count !== charge.count) {
          charge.count = count;
          charge.side.querySelector('img')?.remove();
          if (count) charge.side.prepend(hudImage('rejuv_' + Math.min(count, 4)));
        }
        const left = count ? Math.max(0, until - tick) / tickRate : 0;
        charge.side.style.visibility = left ? '' : 'hidden';
        if (left) write(charge.time, formatClock(Math.ceil(left)));
        buffLeft = Math.max(buffLeft, left);
      }
      const bossLeft = midBoss ? campRemaining(midBoss, tick, replay.clock[sample]) : 0;
      rejuvenators.hidden = !buffLeft && !bossLeft;
      if (!rejuvenators.hidden) {
        dial.classList.toggle('waiting', !buffLeft);
        dial.style.setProperty('--left', String(buffLeft ? Math.min(1, buffLeft / REJUVENATOR_SECONDS) : 1));
        write(dialTime, buffLeft ? '' : formatClock(bossLeft));
      }
      teamSouls.forEach((output, team) => {
        const value = totals[team];
        writeSouls(output, value < 1000 ? String(value) : Math.floor(value / 1000) + 'k');
        output.title = TEAM_NAMES[team] + ' · ' + value + ' souls';
      });

      const to = firstAtOrAfter(news, tick, false);
      let from = to;
      while (from > 0 && to - from < FEED_ROWS && news[from - 1].tick > tick - FEED_SECONDS * tickRate) from--;
      const key = `${from}:${to}`;
      if (key !== feedKey) {
        feedKey = key;
        feed.replaceChildren(...news.slice(from, to).map(feedRow));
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
          end = Math.max(end, effectExpiryAt(hit, tick));
        }
        row.hidden = !count || (hits[0].to !== undefined && !heroes[selected].health[sample]);
        if (row.hidden || !timer) continue;
        const protection = armor ? Math.ceil(armor.remaining) + '/' + Math.ceil(armor.max) + ' Armor \u00b7 ' : '';
        write(timer, protection + effectTimer(end - tick, tickRate, count > 1 ? count : undefined));
      }
      if (spacious.matches !== wide) setMode((wide = spacious.matches) ? 'compact' : 'tab');
      const now = replay.clock[sample];
      const camp = nextCamp(tick, now);
      let bridge = opening.bridge ?? 0;
      for (const pickup of bridges) {
        const drop = lastAtOrBefore(pickup.states, tick);
        if (drop?.next && (bridge <= now || drop.next < bridge)) bridge = drop.next;
      }
      const seconds = Math.floor(now);
      const leftByType = { boss: bossLeft, camp: camp.left, bridge: bridge - seconds };
      let nextRow: HTMLElement | undefined;
      let soonest = Infinity;
      for (const { at, row, time } of countdowns) {
        const left = typeof at === 'string' ? leftByType[at] : (at ?? 0) - seconds;
        const hidden = left <= 0 || now < 0;
        if (row.hidden !== hidden) row.hidden = hidden;
        if (hidden) continue;
        if (at === 'camp' && camp.icon !== campIcon) {
          campIcon = camp.icon;
          row.replaceChildren(time, campIcon ? campNames[campIcon] : 'Camps', mapImage(campIcon ?? 'camp_small'));
        }
        if (left < soonest) {
          soonest = left;
          nextRow = row;
        }
        row.style.setProperty('--left', 100 * left / Math.min(left + now, LONGEST_RESPAWN) + '%');
        const text = formatClock(left);
        write(time, text);
      }
      for (const { row } of countdowns) row.classList.toggle('next', row === nextRow);
      if (timers.hidden === !!nextRow) timers.hidden = !nextRow;
      const report = damageAt?.(tick, Number(scope.value), mode === 'outgoing', mode === 'full');
      incoming.classList.toggle('ended', !!report?.ended);
      const rows = report?.rows;
      if (rows && rows !== previousRows && mode !== 'tab') {
        previousRows = rows;
        total.textContent = String(rows.reduce((amount, row) => amount + row.damage, 0));
        sum.title = report.absorbed ? 'Shields absorbed another ' + (report.absorbed < 0.5 ? '<1' : Math.round(report.absorbed)) : '';
        const byColumn = mode === 'full' && !incoming.classList.contains('no-columns');
        if (mode === 'full') {
          const shares = sumShares(rows);
          const { weapon, spirit } = shares;
          const share = (damage: number) => 100 * damage / Math.max(1, weapon.damage + spirit.damage);
          split.replaceChildren(el('b', '', Math.trunc(share(weapon.damage)) + '%'),
            damageBar(shares, weapon.damage + spirit.damage), el('b', '', Math.trunc(share(spirit.damage)) + '%'));
        }
        if (byColumn) {
          const enemies = heroes.flatMap(({ team }, i) => team === heroes[selected].team ? [] : [i]);
          const shares = [...enemies, -1].map(i => sumShares(rows.filter(row => row.attacker === i)));
          const tallest = Math.max(...shares.map(damageLength));
          columns.replaceChildren(...shares.map((share, i) => {
            const enemy = heroes[enemies[i]];
            const column = el('span');
            column.append(damageBar(share, tallest, 100), enemy ? heroImage(enemy.heroId, enemy.hero) : damageImage('Trooper'));
            column.title = `${enemy?.hero ?? 'Neutrals'}: ${share.weapon.damage + share.spirit.damage}`;
            return column;
          }));
        }
        const listed = rows.slice(0, mode !== 'full' ? 6 : byColumn ? 10 : 13);
        const longest = Math.max(...listed.map(damageLength));
        sources.replaceChildren(...listed.map((sourceRow) => {
          const { attacker, damage, preDamage, count, kind, ability } = sourceRow;
          const row = el('li');
          const source = heroes[attacker];
          const label = sourceLabel(sourceRow);
          row.append(sourceImage(sourceRow) ?? el('span'));
          const meter = el('span', 'damage-meter');
          meter.append(damageBar(sourceRow, longest, 234));
          if (source && hasPicture(kind)) meter.append(damageImage(kind, ability));
          meter.append(el('span', '', label));
          if (count > 1 && (damage || preDamage)) meter.append(el('small', '', 'x' + count));
          const percent = reduction(damage, preDamage);
          if (percent) {
            const less = percent > 0;
            row.classList.add(less ? 'reduced' : 'increased');
            meter.append(el('small', 'adjusted', (less ? '-' : '+') + Math.abs(percent) + '%'));
            meter.title = `${Math.abs(percent)}% ${less ? 'less' : 'more'} than before resistances and shields`;
          }
          row.title = `${source ? source.hero + ' · ' : ''}${label} ×${count}`;
          row.append(meter, el('b', '', String(damage)));
          return row;
        }));
      }
      const hero = heroes[selected];
      sampleHero(replay, hero, tick, state);
      const shield = state.health ? lastAtOrBefore(hero.shield ?? [], tick)?.amount ?? 0 : 0;
      const full = Math.max(state.maxHealth, state.health + shield + recentLoss(blows, tick, tickRate, state.maxHealth), 1);
      bar.style.setProperty('--notch', `${25000 / full}%`);
      meter.style.setProperty('--hp', `${(100 * state.health) / full}%`);
      barShield.style.height = `${(100 * shield) / full}%`;
      const hurt = state.health ? hurtFor(blows, tick, tickRate, 0.5) : undefined;
      barLost.hidden = hurt === undefined;
      if (hurt !== undefined) {
        const before = Math.floor((tick - hurtFor(blows, tick, tickRate, 1)! * tickRate) / ticksPerSample) - 1;
        const lost = Math.min(full, hero.health[before] ?? 0) - state.health;
        barLost.style.height = Math.max(0, 100 * lost / full) + '%';
        barLost.style.opacity = String(Math.min(1, hurt));
      }
      const deferred = state.health ? lastAtOrBefore(hero.deferredDamage ?? [], tick)?.amount ?? 0 : 0;
      barFill.style.setProperty('--deferred', Math.min(100, 100 * deferred / Math.max(state.health, 1)) + '%');
      const pending = deferred ? ' \u00b7 ' + Math.ceil(deferred) + ' pending damage' : '';
      const shielded = shield ? ' \u00b7 ' + shield + ' shield' : '';
      bar.title = state.health + ' / ' + state.maxHealth + ' health' + shielded + pending;
      bar.setAttribute('aria-label', bar.title);
      const recent = state.health && lossesAt ? lossesAt(tick) : [];
      for (const [i, { row, source: image, amount }] of losses.entries()) {
        row.hidden = !recent[i];
        if (row.hidden) continue;
        const { source, hit, total, seen } = recent[i];
        if (!lossIcons.has(source)) lossIcons.set(source, sourceImage(hit));
        const icon = lossIcons.get(source);
        if (image.firstChild !== (icon ?? null)) image.replaceChildren(...icon ? [icon] : []);
        amount.data = String(total);
        row.style.opacity = String(seen);
      }
      write(health, String(state.health + shield));
      write(maximum, ` / ${state.maxHealth}`);
      const low = isLowHealth(state);
      bar.classList.toggle('low', low);
      if (low) bar.style.setProperty('--now', String(tick / tickRate));
      const balance = hero.balance?.[sample] ?? state.souls;
      const run = lastAtOrBefore(counts, tick);
      write(soulCount, (run ? soulsShown(run, tick) : balance).toLocaleString('en-US'));
      const change = Math.abs(run?.change ?? 0);
      const counting = play(souls, 'counting', run && change >= 30 ? (tick - run.tick) / tickRate : -1, run?.flash ?? 0);
      if (counting && run) souls.dataset.change = (run.change > 0 ? 'gain-' : 'loss-') + (change < 100 ? 'min' : change < 500 ? 'med' : 'max');
      else if (souls.dataset.change) delete souls.dataset.change;
      const loose = lastAtOrBefore(hero.unsecured ?? [], tick)?.value ?? 0;
      unsecured.hidden = !loose;
      if (loose) {
        write(unsecuredAmount, loose.toLocaleString('en-US'));
        unsecured.dataset.danger = String(UNSECURED.filter((from) => loose >= from).length);
        unsecured.style.setProperty('--now', String(tick / tickRate));
      }
      const area = lastAtOrBefore(hero.district ?? [], tick)?.value ?? 0;
      if (area !== lastDistrict) {
        lastDistrict = area;
        [districtName.textContent, building.textContent] = gameRules.districts[area - 1] ?? ['', ''];
      }
      district.hidden = !area;
      const energy = staminaAt(hero, tick, ticksPerSample);
      stamina.hidden = !energy;
      if (energy) {
        stamina.max = energy.max;
        stamina.value = energy.value;
        stamina.style.setProperty('--pips', String(energy.max));
        stamina.style.setProperty('--full', String(Math.floor(energy.value) / energy.max));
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
        write(boostSeconds, seconds ? String(seconds) : '✓');
        boost.style.setProperty('--left', String(remaining ? Math.min(1, remaining / speedBoost.duration) : 0));
        boostInfo.hidden = !(hero.moves[sample] & ZIPLINE);
        write(boostInfo, seconds ? 'Zipline Speed Boost ' + seconds + 's' : 'Zipline Speed Boost ready');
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
      write(rounds, String(clip));
      write(capacity, limit ? ' / ' + limit : '');
      ammo.setAttribute('aria-label', (reloading ? 'Reloading, ' : '') + clip + ' rounds' + (limit ? ' of ' + limit : ''));
      regen.hidden = current?.regen === undefined;
      write(regen, current?.regen?.toFixed(1) ?? '');
      level.hidden = !current;
      write(level, String(current?.level ?? ''));
      if (current) {
        const progress = levelProgress(current.level, state.souls);
        level.style.setProperty('--fill', progress * 100 + '%');
      }
      const bonus = current?.investment;
      if (current && bonus) {
        const { weapon, spirit } = heroPower(hero.heroId, current);
        readout(0, String(weapon), '%', 'Weapon damage from shop investment and items');
        readout(1, String(spirit), '', 'Spirit power from shop investment, level and items');
      } else {
        readout(0, limit ? String(limit) : undefined, 'MAG', 'Magazine capacity');
        readout(1, current?.regen?.toFixed(1), 'HP/S', 'Health regeneration per second');
      }
      readout(2, String(state.maxHealth), 'HP', bonus
        ? 'Maximum health · Vitality bonus from shop investment +' + bonus.vitality : 'Maximum health');
      const available = current?.abilityPoints;
      points.hidden = available === undefined;
      const text = available === undefined ? '' : String(available);
      write(points, text);
      inventory.hidden = !current;
      if (!current) {
        lastItems = undefined;
        for (const gauge of gauges) gauge.style.removeProperty('--invested');
      } else if (current.items !== lastItems) {
        lastItems = current.items;
        lastSlots = undefined;
        itemTimers.length = 0;
        const cells = Array.from({ length: Math.max(12, current.items.length) }, (_, i) => {
          const item = current.items[i];
          const cell = el('span');
          if (!item) return cell;
          cell.setAttribute('role', 'listitem');
          itemCard.tile(cell, item);
          const timers = hero.cooldowns?.[abilityId(item)];
          const history = histories.get(item);
          if (timers?.length || history?.effects.length) itemTimers.push({ cell, timers: timers ?? [], history });
          return cell;
        });
        const focused = document.activeElement;
        const restore = focused instanceof HTMLElement && inventory.contains(focused) && focused.dataset.item;
        inventory.replaceChildren(...cells);
        if (restore) cells.find(cell => cell.dataset.item === restore)?.focus({ preventScroll: true });
        ['weapon', 'spirit', 'vitality'].forEach((kind, i) => {
          gauges[i].style.setProperty('--invested', investmentFill(current.items, kind) + '%');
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
      const wanted = lastAtOrBefore(hero.quickbuy ?? [], tick)?.value;
      const repriced = wanted !== queued;
      if (repriced) {
        if (wanted?.[0] !== queued?.[0]) {
          const tile = el('span');
          if (wanted?.length) {
            itemCard.tile(tile, wanted[0]);
            tile.setAttribute('role', 'img');
          }
          queue.replaceChildren(tile, queueCount);
        }
        queued = wanted;
        if (wanted?.length) queue.firstElementChild!.setAttribute('aria-label', 'Quick Buy · ' + wanted.map(item => labelFor(item)).join(', '));
      }
      queue.hidden = !wanted?.length || !current;
      if (wanted?.length && current && (repriced || current !== priced || balance !== wealth)) {
        const { ready, blocked } = quickbuyStatus(wanted, current, balance);
        queue.dataset.status = blocked ?? (ready ? 'ready' : 'waiting');
        write(queueCount, String(ready));
        [priced, wealth] = [current, balance];
      }
      if (queue.dataset.status === 'ready') queue.style.setProperty('--now', String(tick / tickRate));
      if (current) for (const { cell, timers, history } of itemTimers) {
        const activity = itemActivityAt(history, tick);
        const active = !!activity?.active.length;
        cell.toggleAttribute('data-active', active);
        const timer = activity?.order?.sell ? undefined : lastAtOrBefore(timers, tick);
        const left = timer ? timer.ready - tick : 0;
        if (timer && left > 0) {
          const seconds = String(Math.ceil(left / tickRate));
          if (cell.dataset.cooldown !== seconds) cell.dataset.cooldown = seconds;
          cell.style.setProperty('--left', String(Math.min(1, left / timer.duration)));
        } else if (cell.dataset.cooldown) {
          delete cell.dataset.cooldown;
          cell.style.removeProperty('--left');
        }
        const status = (active ? 'Effect active. ' : '') + (cell.dataset.cooldown ? cell.dataset.cooldown + 's cooldown remaining' : '');
        if (cell.ariaDescription !== (status || null)) cell.ariaDescription = status || null;
      }
      if (current) itemCard.update(tick, current.items, histories, wanted, hero.balance?.[sample]);
      else itemCard.hide();
      abilities.classList.toggle('riding', !!(hero.moves[sample] & ZIPLINE));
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
        let nextCharge = 0;
        if (charge) {
          const count = String(charge.count);
          const { capacity } = charge;
          const remaining = capacity === charge.count ? 0 : charge.remaining;
          const fill = remaining && charge.duration ? 1 - Math.min(1, remaining / charge.duration) : 0;
          slot.charges.classList.toggle('segments', !!capacity);
          write(slot.charges, capacity ? '' : count);
          if (capacity) {
            slot.charges.style.setProperty('--step', 100 / capacity + '%');
            slot.charges.style.setProperty('--full', 100 * charge.count / capacity + '%');
            slot.charges.style.setProperty('--fill', 100 * (charge.count + fill) / capacity + '%');
            title += ' · ' + count + '/' + capacity + (capacity === 1 ? ' charge' : ' charges');
          } else {
            slot.charges.style.setProperty('--fill', String(fill));
            title += ' · ' + count + (charge.count === 1 ? ' charge' : ' charges');
          }
          nextCharge = Math.ceil(remaining / tickRate);
          if (nextCharge) title += ' · Next in ' + nextCharge + 's';
        }
        const last = locked || ult ? undefined : lastAtOrBefore(slot.timers, tick);
        const left = locked ? 0 : ult?.remaining ?? (last ? last.ready - tick : 0);
        const duration = ult?.duration ?? last?.duration ?? 0;
        const seconds = Math.ceil(left / tickRate);
        if (seconds > 0 && seconds !== nextCharge) title += ' · Cooldown ' + seconds + 's';
        if (slot.slot.title !== title) {
          slot.slot.title = title;
          slot.slot.setAttribute('aria-label', title);
        }
        slot.slot.classList.toggle('cooling', left > 0);
        slot.slot.style.setProperty('--left', duration && left > 0 ? String(Math.min(1, left / duration)) : '0');
        write(slot.cooldown, left > 0 ? String(seconds) : '');
      }
    },
  };
}
