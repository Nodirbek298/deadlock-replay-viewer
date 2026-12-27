import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function updateOrbit(controls: OrbitControls) {
  if (controls.update() || !controls.enableDamping) return;
  // OrbitControls can stop emitting changes with a small rotation left over for the next seek.
  controls.enableDamping = false;
  controls.update();
  controls.enableDamping = true;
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
