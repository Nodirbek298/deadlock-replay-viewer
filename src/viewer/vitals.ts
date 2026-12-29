import type { HeroState } from '../replay/sample.ts';
import { firstAtOrAfter } from '../replay/timeline.ts';
import type { Replay } from '../replay/types.ts';

type Blows = readonly { tick: number; damage: number }[];

export const formatSouls = (souls: number) => (souls < 1000 ? String(souls) : `${(souls / 1000).toFixed(1)}k`);

/** Whether the game flags a hero's health as low: at 20% of 1000 health, easing down to 10% from 2750. */
export function isLowHealth({ health, maxHealth }: Pick<HeroState, 'health' | 'maxHealth'>) {
  const share = 0.2 - 0.1 * Math.max(0, Math.min(1, (maxHealth - 1000) / 1750));
  return health > 0 && health <= maxHealth * share;
}

/** What each hit took off a hero's health or shields, which bars show alike. */
export function blowsTo({ incoming = [], absorptions = [] }: Pick<Replay, 'incoming' | 'absorptions'>, hero: number) {
  const blows = [];
  for (const { victim, tick, damage } of incoming) if (victim === hero && damage > 0) blows.push({ tick, damage });
  for (const { victim, tick, amount } of absorptions) if (victim === hero) blows.push({ tick, damage: amount });
  return blows.sort((a, b) => a.tick - b.tick);
}

/** Health that a bar still shows as just lost: all of it for 0.3 s after a hit, then draining at three full bars a second. */
export function recentLoss(hits: Blows, tick: number, tickRate: number, full: number) {
  let lost = 0;
  let last: number | undefined;
  let since = tick - 0.64 * tickRate;
  for (let i = firstAtOrAfter(hits, tick, false) - 1; i >= 0 && hits[i].tick >= since; i--) {
    last ??= hits[i].tick;
    since = hits[i].tick - 0.3 * tickRate;
    lost += hits[i].damage;
  }
  return last === undefined ? 0 : Math.max(0, lost - 3 * full * Math.max(0, (tick - last) / tickRate - 0.3));
}

/** How long ago the hits began that came less than `gap` seconds apart, in seconds, unless the last one is longer ago than that. */
export function hurtFor(hits: Blows, tick: number, tickRate: number, gap: number) {
  let i = firstAtOrAfter(hits, tick, false) - 1;
  if (i < 0 || tick - hits[i].tick >= gap * tickRate) return;
  while (i > 0 && hits[i].tick - hits[i - 1].tick < gap * tickRate) i--;
  return (tick - hits[i].tick) / tickRate;
}

/** The runs of the soul counter, which the game never jumps: each starts from the souls it shows when the balance changes. */
export function soulCounts(balance: ArrayLike<number>, ticksPerSample: number, tickRate: number, firstTick = 0) {
  const runs: { tick: number; from: number; to: number; ticks: number; change: number; flash: number }[] = [];
  let seconds = 0.8;
  for (let i = Math.floor(firstTick / ticksPerSample) + 1; i < balance.length; i++) {
    const change = balance[i] - balance[i - 1];
    if (!change) continue;
    const tick = i * ticksPerSample;
    const last = runs[runs.length - 1];
    const from = last ? soulsShown(last, tick) : balance[i - 1];
    // At least ten souls a second.
    const ticks = Math.min(seconds, Math.abs(balance[i] - from) / 10) * tickRate;
    seconds = 0.125 + 0.675 * Math.max(0, Math.min(1, (Math.abs(change) - 30) / 470));
    runs.push({ tick, from, to: balance[i], ticks, change, flash: seconds });
  }
  return runs;
}

export function soulsShown({ tick: start, from, to, ticks }: ReturnType<typeof soulCounts>[number], tick: number): number {
  return tick < start + ticks ? Math.trunc(from + (to - from) * (tick - start) / ticks) : to;
}

/** The ultimate's badge and the health bar over a hero or unit, with a notch at every 250 health. */
export function createVitals() {
  const element = document.createElement('span');
  element.className = 'vitals';
  const ultimate = element.appendChild(document.createElement('i'));
  const bar = element.appendChild(document.createElement('i'));
  bar.className = 'hp';
  const track = bar.appendChild(document.createElement('i'));
  const fill = track.appendChild(document.createElement('i'));
  const barrier = track.appendChild(document.createElement('i'));
  barrier.className = 'shield';
  const loss = track.appendChild(document.createElement('i'));
  loss.className = 'loss';
  let shown = '';

  return {
    element,
    update({ health, maxHealth }: Pick<HeroState, 'health' | 'maxHealth'>, ready: boolean, lost: number, shield = 0) {
      const key = `${health}/${maxHealth}/${ready}/${lost}/${shield}`;
      if (key === shown) return;
      shown = key;
      const full = Math.max(maxHealth, health + shield + lost, 1);
      ultimate.className = ready ? 'ult ready' : 'ult';
      fill.style.width = `${(100 * health) / full}%`;
      barrier.style.width = `${(100 * shield) / full}%`;
      loss.style.width = `${(100 * lost) / full}%`;
      bar.style.setProperty('--notch', `${25000 / full}%`);
    },
  };
}
