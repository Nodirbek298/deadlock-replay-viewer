import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function updateOrbit(controls: OrbitControls) {
  if (controls.update() || !controls.enableDamping) return;
  // OrbitControls can stop emitting changes with a small rotation left over for the next seek.
  controls.enableDamping = false;
  controls.update();
  controls.enableDamping = true;
}

// When frames keep arriving slower than SLOW_FRAME ms, well after the CPU finished its part, the GPU
// is behind and the resolution drops a step; after a run of frames faster than FAST_FRAME it rises.
const MIN_PIXEL_RATIO = 1;
const PIXEL_RATIO_STEP = 0.15;
const SLOW_FRAME = 24;
const FAST_FRAME = 18;
const GPU_BEHIND = 6;
const SLOW_RUN = 30;
const FAST_RUN = 180;
// Longer gaps are a hidden tab or a pause, not a slow frame.
const STALLED = 250;

export function adaptiveResolution() {
  let lastFrame = -Infinity;
  let slowFrames = 0;
  let fastFrames = 0;
  return (playing: boolean, ratio: number, best: number, started: number, cpu: number) => {
    if (!playing) {
      lastFrame = -Infinity;
      slowFrames = fastFrames = 0;
      return best;
    }
    const gap = started - lastFrame;
    lastFrame = started;
    if (gap > STALLED) return ratio;
    slowFrames = gap > SLOW_FRAME && gap - cpu > GPU_BEHIND ? slowFrames + 1 : 0;
    fastFrames = gap < FAST_FRAME ? fastFrames + 1 : 0;
    if (slowFrames >= SLOW_RUN && ratio > MIN_PIXEL_RATIO) {
      slowFrames = 0;
      return Math.max(MIN_PIXEL_RATIO, ratio - PIXEL_RATIO_STEP);
    }
    if (fastFrames >= FAST_RUN && ratio < best) {
      fastFrames = 0;
      return Math.min(best, ratio + PIXEL_RATIO_STEP);
    }
    return ratio;
  };
}

let resumed = 0;

/** Lets the page draw and answer in the middle of long work, once that has taken half a frame since it last did. */
export async function breathe() {
  if (performance.now() - resumed < 8) return;
  // Unlike a timer, not held back in a hidden tab.
  const { port1, port2 } = new MessageChannel();
  await new Promise((resolve) => {
    port1.onmessage = resolve;
    port2.postMessage(0);
  });
  port1.close();
  resumed = performance.now();
}

/** The size of an element, kept up to date. Asking the element itself in the middle of a frame lays the whole page out again. */
export function watchSize(element: Element, changed?: () => void): Pick<Element, 'clientWidth' | 'clientHeight'> {
  if (typeof ResizeObserver === 'undefined') return element;
  const size = { clientWidth: element.clientWidth, clientHeight: element.clientHeight };
  new ResizeObserver(() => {
    size.clientWidth = element.clientWidth;
    size.clientHeight = element.clientHeight;
    changed?.();
  }).observe(element);
  return size;
}

/** Sets the text of an element where that is another one. Browsers lay it out again even for the text it has. */
export function write(element: Element, text: string) {
  if (element.textContent !== text) element.textContent = text;
}

/** Alternate the cost of laying out the HUD and painting the minimap during steady playback. */
export function overlayFrames() {
  let previous: number | undefined;
  let map = false;
  return (hero: number | undefined, advancing: boolean) => {
    const changed = hero !== previous;
    previous = hero;
    if (hero === undefined) return;
    if (changed || !advancing) return 'both';
    map = !map;
    return map ? 'map' : 'hud';
  };
}

export function replayFrames(draw: (now: number) => boolean, schedule = requestAnimationFrame) {
  let pending = false;

  function requestDraw() {
    if (pending) return;
    pending = true;
    schedule(frame);
  }

  function frame(now: number) {
    pending = false;
    if (draw(now)) requestDraw();
  }

  return requestDraw;
}
