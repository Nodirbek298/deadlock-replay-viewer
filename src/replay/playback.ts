import { formatClock } from './sample.ts';
import type { Replay } from './types.ts';

export class Playback {
  readonly replay: Replay;
  readonly lastTick: number;
  tick = 0;
  playing = false;
  private previous?: number;

  constructor(replay: Replay) {
    this.replay = replay;
    this.lastTick = (replay.sampleCount - 1) * replay.ticksPerSample;
  }

  clockAt(tick: number) {
    const sample = Math.floor(Math.max(0, Math.min(tick, this.lastTick)) / this.replay.ticksPerSample);
    return formatClock(this.replay.clock[sample]);
  }

  seek(tick: number) {
    this.tick = Math.max(0, Math.min(tick, this.lastTick));
    this.previous = undefined;
    if (this.tick === this.lastTick) this.playing = false;
  }

  toggle() {
    if (!this.playing && this.tick === this.lastTick) this.tick = 0;
    this.playing = !this.playing;
    this.previous = undefined;
  }

  advance(now: number, speed: number) {
    if (!this.playing) return this.tick;
    // Discard time spent in a background tab or before the most recent seek.
    const elapsed = Math.min(Math.max(now - (this.previous ?? now), 0), 100);
    this.previous = now;
    this.tick = Math.min(this.lastTick, this.tick + elapsed * this.replay.tickRate * speed / 1000);
    if (this.tick === this.lastTick) this.playing = false;
    return this.tick;
  }
}
