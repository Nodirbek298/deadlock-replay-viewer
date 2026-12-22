import type { HeroState } from '../replay/sample.ts';

export const heroIcon = (heroId: number) => `game/icons/heroes/${heroId}.webp`;
export const formatSouls = (souls: number) => (souls < 1000 ? String(souls) : `${(souls / 1000).toFixed(1)}k`);

/** Health bar with health and souls beside it, for the roster and the hero labels. */
export function createVitals(heroId: number) {
  const element = document.createElement('span');
  element.className = 'vitals';
  const icon = element.appendChild(document.createElement('img'));
  icon.alt = '';
  icon.onerror = () => icon.remove();
  icon.src = heroIcon(heroId);
  const bar = element.appendChild(document.createElement('i'));
  bar.className = 'hp';
  const fill = bar.appendChild(document.createElement('i'));
  const health = element.appendChild(document.createElement('small'));
  health.className = 'health';
  const souls = element.appendChild(document.createElement('small'));
  souls.className = 'souls';
  let shown = '';

  return {
    element,
    update({ health: hp, maxHealth, souls: earned }: HeroState) {
      const key = `${hp}/${maxHealth}/${earned}`;
      if (key === shown) return;
      shown = key;
      fill.style.width = `${(100 * hp) / Math.max(maxHealth, hp, 1)}%`;
      health.textContent = hp ? String(hp) : '';
      souls.textContent = formatSouls(earned);
    },
  };
}
