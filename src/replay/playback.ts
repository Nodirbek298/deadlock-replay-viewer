import { formatClock } from './sample.ts';
import { firstAtOrAfter, replayEffects } from './timeline.ts';
import type { Fight } from './fights.ts';
import type { ActiveEffect, ItemTransaction, Kill, Objective, Replay } from './types.ts';

// The game's citadel_replay_marker_time_offset and citadel_replay_prev_marker_threshold.
const MARKER_LEAD_SECONDS = 5;
const PREVIOUS_MARKER_SECONDS = 2;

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
  readonly firstTick: number;
  readonly lastTick: number;
  private readonly startTick: number;
  tick: number;
  playing = false;
  loopStart?: number;
  loopEnd?: number;
  private previous?: number;
  private landed?: number;

  constructor(replay: Replay) {
    this.replay = replay;
    this.lastTick = (replay.sampleCount - 1) * replay.ticksPerSample;
    this.firstTick = Math.min(replay.firstTick ?? 0, this.lastTick);
    this.startTick = Math.max(this.firstTick, Math.min(replay.startTick ?? 0, this.lastTick));
    this.tick = this.startTick;
  }

  /** How far a tick is along the timeline, from 0 to 1. */
  progress(tick: number) {
    return (tick - this.firstTick) / Math.max(1, this.lastTick - this.firstTick);
  }

  clockAt(tick: number) {
    const sample = Math.floor(Math.max(this.firstTick, Math.min(tick, this.lastTick)) / this.replay.ticksPerSample);
    return formatClock(this.replay.clock[sample]);
  }

  seek(tick: number) {
    this.tick = Math.max(this.firstTick, Math.min(tick, this.lastTick));
    this.previous = this.landed = undefined;
    if (this.loopStart !== undefined && this.loopEnd !== undefined &&
        (this.tick < this.loopStart || this.tick > this.loopEnd)) this.clearLoop();
    if (this.tick === this.lastTick) this.playing = false;
  }

  seekMarker(event: ReplayEvent) {
    this.land(event, this.leadFor([event]));
  }

  private leadFor(events: ReplayEvent[]) {
    const still = !this.playing && events.some((event) => 'effect' in event || 'transaction' in event);
    return still ? 0 : MARKER_LEAD_SECONDS * this.replay.tickRate;
  }

  private land(event: ReplayEvent, lead: number) {
    this.seek(event.tick - lead);
    this.landed = this.tick;
  }

  /** The event a press of Previous or Next goes to, given the playback speed. */
  adjacentEvent(events: ReplayEvent[], direction: -1 | 1, speed: number): ReplayEvent | undefined {
    const lead = this.leadFor(events);
    if (direction > 0) return events[firstAtOrAfter(events, this.tick + lead, false)];
    let from = this.tick;
    if (this.playing) {
      const grace = PREVIOUS_MARKER_SECONDS * this.replay.tickRate * Math.max(1, speed);
      const since = this.tick - (this.landed ?? -Infinity);
      from -= since >= 0 && since < grace ? since : grace;
    }
    return from > this.firstTick ? events[firstAtOrAfter(events, from + lead) - 1] : undefined;
  }

  seekEvent(events: ReplayEvent[], direction: -1 | 1, speed: number) {
    const event = this.adjacentEvent(events, direction, speed);
    if (event) this.land(event, this.leadFor(events));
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
      else if (this.tick === this.lastTick) this.tick = this.startTick;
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
