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
