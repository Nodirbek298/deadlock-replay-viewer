import { formatClock } from './sample.ts';
import type { Replay } from './types.ts';

export class Playback {
  readonly replay: Replay;
  readonly lastTick: number;
  tick = 0;
  playing = false;
  loopStart?: number;
  loopEnd?: number;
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
    if (this.loopStart !== undefined && this.loopEnd !== undefined &&
        (this.tick < this.loopStart || this.tick > this.loopEnd)) this.clearLoop();
    if (this.tick === this.lastTick) this.playing = false;
  }

  step(direction: -1 | 1) {
    this.playing = false;
    this.seek(direction < 0 ? Math.ceil(this.tick) - 1 : Math.floor(this.tick) + 1);
  }

  get reviewTick() {
    return Math.floor(this.tick);
  }

  markIn() {
    if (this.tick === this.lastTick) return;
    this.loopStart = this.reviewTick;
    this.loopEnd = undefined;
  }

  markOut() {
    const end = this.reviewTick;
    if (this.loopStart === undefined || end <= this.loopStart) return;
    this.loopEnd = end;
    this.seek(this.playing ? this.loopStart : end);
  }

  clearLoop() {
    this.loopStart = this.loopEnd = undefined;
  }

  toggle() {
    if (!this.playing) {
      if (this.tick === this.loopEnd && this.loopStart !== undefined) this.tick = this.loopStart;
      else if (this.tick === this.lastTick) this.tick = 0;
    }
    this.playing = !this.playing;
    this.previous = undefined;
  }

  advance(now: number, speed: number) {
    if (!this.playing) return this.tick;
    // Discard time spent in a background tab or before the most recent seek.
    const elapsed = Math.min(Math.max(now - (this.previous ?? now), 0), 100);
    this.previous = now;
    const next = this.tick + elapsed * this.replay.tickRate * speed / 1000;
    if (this.loopStart !== undefined && this.loopEnd !== undefined && next >= this.loopEnd) {
      this.tick = this.loopStart + (next - this.loopStart) % (this.loopEnd - this.loopStart);
    } else {
      this.tick = Math.min(this.lastTick, next);
      if (this.tick === this.lastTick) this.playing = false;
    }
    return this.tick;
  }
}
