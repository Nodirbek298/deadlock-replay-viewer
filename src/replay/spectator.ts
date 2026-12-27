import type { HeroTrack } from './types.ts';

export type SpectatorAction = 'next' | 'previous' | 'team' | 'camera' | 'out' | 'in' | 'hide';

export function teamOrder(heroes: HeroTrack[], team: number) {
  return heroes.map((_, i) => i).filter((i) => heroes[i].team === team)
    .sort((a, b) => (heroes[a].slot ?? 0) - (heroes[b].slot ?? 0));
}

export function switchPlayer(heroes: HeroTrack[], selected: number, action: 'next' | 'previous' | 'team') {
  const team = heroes[selected]?.team ?? 0;
  const row = teamOrder(heroes, team);
  const at = row.indexOf(selected);
  if (action === 'team') {
    const other = teamOrder(heroes, 1 - team);
    return other[at] ?? other[0] ?? selected;
  }
  if (!row.length) return heroes.length ? 0 : -1;
  if (at < 0) return action === 'next' ? row[0] : row[row.length - 1];
  return row[(at + row.length + (action === 'next' ? 1 : -1)) % row.length];
}
