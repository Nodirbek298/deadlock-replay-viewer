import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function updateOrbit(controls: OrbitControls) {
  if (controls.update() || !controls.enableDamping) return;
  // OrbitControls can stop emitting changes with a small rotation left over for the next seek.
  controls.enableDamping = false;
  controls.update();
  controls.enableDamping = true;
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
