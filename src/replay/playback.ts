import { formatClock } from './sample.ts';
import { firstAtOrAfter, replayEffects } from './timeline.ts';
import type { Fight } from './fights.ts';
import type { ActiveEffect, ItemTransaction, Kill, Objective, Replay } from './types.ts';

const MARKER_LEAD_SECONDS = 3;

export type ReplayEvent =
  | { tick: number; kill: Kill }
  | { tick: number; transaction: ItemTransaction }
  | { tick: number; fight: Fight }
  | { tick: number; objective: Objective; transition?: boolean }
  | { tick: number; effect: ActiveEffect };

export function replayEvents(replay: Replay, fights: Fight[], filter: string, hero: number) {
  const events: ReplayEvent[] = [];
  if (filter === 'kill' || filter === 'all') {
    for (const kill of replay.kills) {
      if (filter === 'all' || hero < 0 || kill.killer === hero || kill.victim === hero) events.push({ tick: kill.tick, kill });
    }
  }
  if (filter === 'shop' || filter === 'all') {
    for (const transaction of replay.transactions ?? []) {
      if (filter === 'all' || hero < 0 || transaction.hero === hero) events.push({ tick: transaction.tick, transaction });
    }
  }
  if (filter === 'fight' || filter === 'all') {
    for (const fight of fights) events.push({ tick: fight.startTick, fight });
  }
  if (filter === 'objective' || filter === 'all') {
    for (const objective of replay.objectives) {
      const transition = objective.phases?.find(state => state.phase === 2);
      if (transition) events.push({ tick: transition.tick, objective, transition: true });
      if (objective.destroyedTick !== null) events.push({ tick: objective.destroyedTick, objective });
    }
  }
  if (filter === 'effect' || filter === 'all') {
    for (const effect of replayEffects(replay)) {
      if (filter === 'all' || hero < 0 || effect.from === hero || effect.to === hero) {
        events.push({ tick: effect.tick, effect });
      }
    }
  }
  return events.sort((a, b) => a.tick - b.tick);
}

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

  seekMarker(event: ReplayEvent) {
    const lead = !this.playing && ('effect' in event || 'transaction' in event) ? 0 : MARKER_LEAD_SECONDS * this.replay.tickRate;
    this.seek(event.tick - lead);
  }

  seekEvent(events: ReplayEvent[], direction: -1 | 1) {
    const index = direction < 0 ? firstAtOrAfter(events, this.tick) - 1 : firstAtOrAfter(events, this.tick, false);
    if (events[index]) this.seek(events[index].tick);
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
