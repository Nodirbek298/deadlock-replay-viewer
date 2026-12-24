import type { HeroState } from '../replay/sample.ts';

export const formatSouls = (souls: number) => (souls < 1000 ? String(souls) : `${(souls / 1000).toFixed(1)}k`);

export interface Nameplate {
  x: number;
  bottom: number;
  width: number;
  height: number;
  center?: { y: number };
}

const inColumn = (a: Nameplate, b: Nameplate) => Math.abs(a.x - b.x) < (a.width + b.width) / 2;

const spans = (box: Nameplate, panel: DOMRectReadOnly) =>
  box.x + box.width / 2 > panel.left && box.x - box.width / 2 < panel.right;

export function stackNameplates(boxes: Nameplate[], above: DOMRectReadOnly[] = [], below: DOMRectReadOnly[] = []) {
  boxes.sort((a, b) => b.bottom - a.bottom);
  const anchors = boxes.map((box) => box.bottom);
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i];
    for (const panel of below) {
      if (spans(box, panel) && box.bottom > panel.top && box.bottom - box.height < panel.bottom) box.bottom = panel.top - 2;
    }
    for (let j = 0; j < i; j++) {
      const other = boxes[j];
      if (inColumn(box, other)) box.bottom = Math.min(box.bottom, other.bottom - other.height - 2);
    }
  }
  // Stack back down where the roster or a spectator panel leaves too little room above.
  for (let i = boxes.length - 1; i >= 0; i--) {
    const box = boxes[i];
    let top = Math.max(0, box.bottom - box.height);
    for (let j = i + 1; j < boxes.length; j++) {
      if (inColumn(box, boxes[j])) top = Math.max(top, boxes[j].bottom + 2);
    }
    for (const panel of above) {
      if (spans(box, panel) && top < panel.bottom && top + box.height > panel.top) top = panel.bottom + 2;
    }
    box.bottom = top + box.height;
    if (box.center) box.center.y = (anchors[i] - top) / box.height;
    else for (const panel of below) {
      if (!spans(box, panel) || top >= panel.bottom || box.bottom <= panel.top) continue;
      const left = box.x + box.width / 2 - panel.left;
      const right = panel.right - box.x + box.width / 2;
      if (Math.min(left, right) < box.width / 2) box.x += left < right ? -left - 2 : right + 2;
    }
  }
}

/** The ultimate's badge and the health bar over a hero, with a notch at every 250 health. */
export function createVitals() {
  const element = document.createElement('span');
  element.className = 'vitals';
  const ultimate = element.appendChild(document.createElement('i'));
  const bar = element.appendChild(document.createElement('i'));
  bar.className = 'hp';
  const fill = bar.appendChild(document.createElement('i'));
  let shown = '';

  return {
    element,
    update({ health, maxHealth }: HeroState, ready: boolean) {
      const key = `${health}/${maxHealth}/${ready}`;
      if (key === shown) return;
      shown = key;
      const full = Math.max(maxHealth, health, 1);
      ultimate.className = ready ? 'ult ready' : 'ult';
      fill.style.width = `${(100 * health) / full}%`;
      bar.style.setProperty('--notch', `${25000 / full}%`);
    },
  };
}
