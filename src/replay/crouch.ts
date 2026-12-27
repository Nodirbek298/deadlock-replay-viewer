/** The client blends from standing to crouched with this deceleration, in full blends per second squared. */
const CROUCH_SPEED = 80;

/** Eases the recorded view height, which jumps when a hero crouches or stands up. */
export function crouchEase() {
  let from = 0;
  let to = 0;
  let start = 0;
  let speed = 0;
  const at = (tick: number, interval: number) => {
    const left = Math.sqrt(Math.abs(to - from) / speed) - (tick - start) * interval;
    return left > 0 ? to - Math.sign(to - from) * speed * left * left : to;
  };
  return (height: number, crouching: boolean, tick: number, interval: number) => {
    if (height !== to) {
      // A transformation also changes the view height, at once.
      from = crouching && to ? at(tick, interval) : height;
      speed = CROUCH_SPEED * Math.abs(height - to);
      to = height;
      start = tick;
    }
    return at(tick, interval);
  };
}
