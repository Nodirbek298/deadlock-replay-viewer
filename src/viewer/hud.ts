import { abilityId } from '../replay/ability.ts';
import { formatClock, sampleHero } from '../replay/sample.ts';
import type { HeroState } from '../replay/sample.ts';
import { firstAtOrAfter, lastAtOrBefore } from '../replay/timeline.ts';
import { RELOAD } from '../replay/types.ts';
import type { Cooldown, Replay } from '../replay/types.ts';
import { damageTaken } from './damage.ts';
import type { DamageSource } from './damage.ts';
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
export const heroIcon = (heroId: number) => `game/icons/heroes/${heroId}.webp`;

const TEAM_NAMES = ['Hidden King', 'Archmother'];
const FEED_SECONDS = 8;
const FEED_ROWS = 5;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') =>
  Object.assign(document.createElement(tag), { className, textContent: text });

function image(src: string, alt: string) {
  const img = el('img');
  img.src = src;
  img.alt = alt;
  // Heroes without exported art fall back to their initials.
  img.addEventListener('error', () => img.replaceWith(el('b', 'initials', alt.slice(0, 2))), { once: true });
  return img;
}

/** The top bar, kill feed and followed hero's panel, drawn into `root`. */
export function createHud(root: HTMLElement, replay: Replay, onSelect: (hero: number) => void) {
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
    button.style.setProperty('--team', teamColor(hero.team));
    button.title = `${hero.hero} (${hero.player})`;
    const hp = el('i', 'hp');
    const fill = hp.appendChild(el('i'));
    const timer = el('span', 'respawn');
    const worth = el('span', 'net-worth');
    const face = el('span', 'portrait-face');
    face.append(image(`game/icons/heroes/${hero.heroId}_top.webp`, hero.hero), timer, hp);
    button.append(face, worth);
    button.addEventListener('click', () => onSelect(index));
    return { button, fill, timer, worth, hero };
  });
  const teamSouls = [0, 1].map(() => el('output', 'team-souls'));
  const clock = el('output', 'match-clock');
  const score = el('div', 'score');
  score.append(clock);
  const sides = [0, 1].map((team) => {
    const side = el('div', `side team-${team}`);
    side.style.setProperty('--team', teamColor(team));
    const title = el('div', 'team');
    title.style.setProperty('--team', teamColor(team));
    title.title = TEAM_NAMES[team];
    title.append(teamSouls[team], el('span', '', TEAM_NAMES[team]));
    score.append(title);
    const row = el('div', 'portraits');
    row.append(...portraits.filter(({ hero }) => hero.team === team)
      .sort((a, b) => (a.hero.slot ?? 0) - (b.hero.slot ?? 0))
      .map(({ button }) => button));
    side.append(row);
    return side;
  });
  const top = el('header', 'topbar');
  top.append(sides[0], score, sides[1]);

  const incoming = el('details', 'incoming');
  const total = el('b');
  const summary = el('summary', '', 'Incoming damage');
  summary.append(total);
  const sources = el('ol');
  incoming.append(summary, el('small', '', 'Current life'), sources);
  incoming.open = window.innerWidth >= 1000 && window.innerHeight >= 660;
  incoming.hidden = true;
  let damageAt: ReturnType<typeof damageTaken> | undefined;
  let previousRows: DamageSource[] | undefined;

  const feed = el('ol', 'feed');
  let feedKey = '';

  const panel = el('section', 'hero-panel');
  panel.hidden = true;
  const card = el('div', 'card');
  const name = el('b');
  const player = el('span');
  const bar = el('div', 'bar');
  const barFill = bar.appendChild(el('i'));
  const barText = bar.appendChild(el('span'));
  const health = barText.appendChild(el('b'));
  const maximum = barText.appendChild(el('small'));
  const souls = el('output', 'souls');
  const ammo = el('output', 'ammo');
  const resources = el('div', 'resources');
  resources.append(souls, ammo);
  const slots = [0, 1, 2, 3].map(() => {
    const slot = el('div', 'ability');
    const cooldown = el('span', 'cooldown');
    return { slot, cooldown, label: '', timers: [] as Cooldown[] };
  });
  const abilities = el('div', 'abilities');
  abilities.append(...slots.map(({ slot }) => slot));
  const who = el('div', 'who');
  who.append(name, player);
  const stats = el('div', 'stats');
  stats.append(who, bar, resources);
  panel.append(card, stats, abilities);
  root.replaceChildren(top, feed, panel, incoming);

  let info: Record<string, HeroInfo> = {};
  let names: Record<string, string> = {};
  let shown = -1;
  const showHero = (index: number) => {
    shown = index;
    panel.hidden = index < 0;
    incoming.hidden = index < 0 || !replay.incoming;
    damageAt = incoming.hidden ? undefined : damageTaken(replay, index);
    previousRows = undefined;
    if (index < 0) return;
    const hero = heroes[index];
    panel.style.setProperty('--team', teamColor(hero.team));
    souls.title = hero.balance ? 'Spendable souls' : 'Net worth';
    card.replaceChildren(image(`game/icons/heroes/${hero.heroId}_top.webp`, hero.hero));
    name.textContent = hero.hero;
    player.textContent = hero.player;
    const { abilities: slotted = [], cooldowns = [] } = info[hero.heroId] ?? {};
    slots.forEach((slot, i) => {
      const ability = slotted[i];
      slot.slot.hidden = !ability;
      if (!ability) return;
      slot.label = names[ability] ?? ability;
      slot.slot.replaceChildren(image(`game/icons/abilities/${ability}.webp`, names[ability] ?? ability), slot.cooldown);
      const duration = (cooldowns[i] ?? 0) * tickRate;
      slot.timers = hero.cooldowns?.[abilityId(ability)] ?? replay.casts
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
        fill.style.width = `${(100 * state.health) / Math.max(state.maxHealth, state.health, 1)}%`;
        const back = respawns[index][sample];
        timer.textContent = dead && back >= 0 ? String(Math.ceil((back * ticksPerSample - tick) / tickRate)) : '';
      });
      teamSouls.forEach((output, team) => (output.textContent = formatSouls(totals[team])));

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
            if (killerHero) row.append(image(heroIcon(killerHero.heroId), killerHero.hero));
            row.append(el('span', 'arrow', '➜'), image(heroIcon(heroes[victim].heroId), heroes[victim].hero));
            row.title = `${killerHero?.hero ?? 'The map'} killed ${heroes[victim].hero}`;
            return row;
          }),
        );
      }

      if (selected !== shown) showHero(selected);
      if (selected < 0) return;
      const rows = damageAt?.(tick);
      if (rows && rows !== previousRows) {
        previousRows = rows;
        total.textContent = String(rows.reduce((sum, row) => sum + row.damage, 0));
        sources.replaceChildren(...rows.map(({ attacker, damage, count, kind, ability }) => {
          const row = el('li');
          const source = heroes[attacker];
          const label = (ability && names[ability]) || kind;
          if (source) row.append(image(heroIcon(source.heroId), source.hero));
          else row.append(el('i'));
          const meter = el('span', '', label);
          meter.style.setProperty('--amount', `${100 * damage / rows[0].damage}%`);
          meter.style.setProperty('--source', kind === 'Ability' ? '#9354a3' : '#af7422');
          row.title = `${source ? source.hero + ' · ' : ''}${label} ×${count}`;
          row.append(meter, el('small', '', `×${count}`), el('b', '', String(damage)));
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
      ammo.textContent = ammo.hidden ? '' : hero.moves[sample] & RELOAD ? `Reloading · ${clip}` : `${clip} ammo`;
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
