import { abilityId } from '../replay/ability.ts';
import type { Playback } from '../replay/playback.ts';
import { isPulseLaunch } from '../replay/pulseGrenade.ts';
import { sampleHero } from '../replay/sample.ts';
import type { HeroState } from '../replay/sample.ts';
import { firstAtOrAfter } from '../replay/timeline.ts';
import type { Hit, IncomingDamage, Replay } from '../replay/types.ts';

interface Listener {
  x: number;
  y: number;
  z: number;
  rightX: number;
  rightY: number;
}

const interval = {
  shot: 0.04, nearby: 0.095, hit: 0.055, unit: 0.065, hurt: 0.12, cast: 0.15, soul: 0.12,
  pulse: 0.14, roll: 0.16, airDash: 0.14, parry: 0.2,
};
const castRate = (id: number) => 0.87 + (id % 9) * 0.035;
type Sound = keyof typeof interval;
interface Cue {
  gain: number;
  rate: number;
  pan: number;
  spatial: boolean;
  priority: number;
}

function eachEvent<T extends { tick: number }>(events: T[] | undefined, from: number, to: number, visit: (event: T) => void) {
  if (!events) return;
  for (let i = firstAtOrAfter(events, from, false); i < events.length && events[i].tick <= to; i++) visit(events[i]);
}

export function replaySounds(replay: Replay, selected: number, from: number, tick: number, listener: Listener,
  loop?: Pick<Playback, 'loopStart' | 'loopEnd' | 'wraps'>): Map<Sound, Cue> {
  let cues = new Map<Sound, Cue>();
  if (loop?.wraps && loop.loopStart !== undefined && loop.loopEnd !== undefined) {
    // The out point is exclusive. Even at high speed each cue competes only once per frame.
    if (loop.wraps > 1 || tick >= from) from = loop.loopStart - 1;
    else cues = replaySounds(replay, selected, loop.loopStart - 1, tick, listener);
    tick = loop.loopEnd - 1;
  }
  function add(sound: Sound, gain: number, rate: number, priority = 0, pan?: number) {
    if (!(gain > 0)) return;
    // Pellets, overlapping damage packets and fast playback share a single accent per frame.
    const previous = cues.get(sound);
    if (previous && (previous.priority > priority || (previous.priority === priority && previous.gain >= gain))) return;
    cues.set(sound, { gain, rate, priority, pan: pan ?? 0, spatial: pan !== undefined && sound !== 'hurt' });
  }

  function nearby(sound: Sound, point: { x: number; y: number; z: number }, range: number, gain: number, rate: number) {
    const dx = point.x - listener.x;
    const dy = point.y - listener.y;
    const distance = Math.hypot(dx, dy, point.z - listener.z);
    if (distance >= range) return;
    const pan = (listener.rightX * dx + listener.rightY * dy) / Math.max(distance, 100);
    add(sound, gain * (1 - distance / range) ** 2, rate, 0, pan * 0.86);
  }

  eachEvent(replay.shots, from, tick, shot => {
    if (shot.effect) {
      if (shot.weapon === undefined || isPulseLaunch(shot)) return;
      const rate = castRate(shot.weapon);
      // Later volleys can launch without another cast. A simultaneous cast wins the shared cue.
      if (selected >= 0 && shot.hero === selected) return add('cast', 0.5, rate);
      return nearby('cast', shot, 1800, 0.3, rate);
    }
    const rate = 0.84 + ((shot.weapon ?? 0) % 13) * 0.025 + (shot.tick % 7) * 0.01;
    if (selected >= 0 && shot.hero === selected) return add('shot', 0.78, rate);
    nearby('nearby', shot, 1800, shot.hero < 0 ? 0.19 : 0.39, rate);
  });
  for (const field of replay.pulseFields ?? []) {
    if (tick < field.tick || from >= field.end) continue;
    eachEvent(field.pulses, from, tick, pulse => nearby('pulse', field, 1900, 0.54, 1.13 - Math.min(0.45, pulse.radius / 1300)));
  }
  eachEvent(replay.movementSounds, from, tick, event => {
    const hero = replay.heroes[event.hero];
    if (!hero) return;
    const rate = 0.96 + (event.tick % 9) * 0.01;
    if (event.hero === selected) return add(event.kind, 0.56, rate);
    const position = sampleHero(replay, hero, event.tick, {} as HeroState);
    nearby(event.kind, position, 1200, 0.28, rate);
  });
  function sourcePan(yaw?: number) {
    if (yaw === undefined) return;
    const angle = yaw * Math.PI / 180;
    return (listener.rightX * Math.cos(angle) + listener.rightY * Math.sin(angle)) * 0.68;
  }

  function impact(sound: 'hit' | 'unit' | 'hurt',
    hit: Pick<Hit, 'damage' | 'melee' | 'crit' | 'impact' | 'periodicAbility'> & Partial<Pick<IncomingDamage, 'kind' | 'sourceYaw'>>) {
    const { damage, crit } = hit;
    const melee = hit.melee || hit.kind === 'Melee';
    if (damage <= 0 || (hit.periodicAbility && !hit.impact && !melee)) return;
    const weight = Math.min(1, Math.sqrt(damage / 120));
    const rate = melee ? 0.72 : 1.14 - weight * 0.24;
    add(sound, 0.32 + weight * 0.4, crit ? rate * 1.35 : rate, melee ? 3 : crit ? 2 : hit.impact ? 1 : 0, sourcePan(hit.sourceYaw));
  }

  if (selected >= 0) eachEvent(replay.incoming ?? replay.hits, from, tick, hit => {
    if (hit.victim === selected) impact('hurt', hit);
  });
  if (selected >= 0) eachEvent(replay.shieldContacts, from, tick, contact => {
    // A quieter contact must never suppress a real damage cue.
    if (contact.hero !== selected) return;
    add(contact.victim === selected ? 'hurt' : 'hit', 0.23, 1.14, -1, sourcePan(contact.sourceYaw));
  });
  if (!cues.has('hurt')) eachEvent(replay.trooperMeleeSounds, from, tick, swing => {
    nearby('unit', swing, 1000, 0.31, 0.72);
  });
  if (selected < 0) return cues;

  eachEvent(replay.hits, from, tick, hit => {
    if (hit.attacker === selected && hit.victim !== selected) impact('hit', hit);
  });
  eachEvent(replay.unitHits, from, tick, hit => {
    if (hit.attacker === selected) impact('unit', hit);
  });
  eachEvent(replay.orbHits, from, tick, hit => {
    // A confirmed orb strike can pay a different player or award souls several ticks later.
    if (hit.attacker === selected) add('unit', 0.3, 1.14, 1);
  });
  eachEvent(replay.casts, from, tick, cast => {
    if (cast.hero === selected) add('cast', 0.59, castRate(abilityId(cast.ability)));
  });
  eachEvent(replay.soulAwards, from, tick, award => {
    if (award.hero !== selected || award.amount <= 0) return;
    const pitch = award.pickup === 'ground' ? 0.92 : 1;
    add('soul', award.pickup ? 0.52 : 0.3, award.denied ? 0.78 : pitch + Math.min(0.25, award.amount / 400),
      award.denied ? 2 : award.pickup ? 1 : 0);
  });
  return cues;
}

function synthesize(context: AudioContext, sound: Sound) {
  const duration = sound === 'soul' ? 0.44 : sound === 'cast' ? 0.34 : sound === 'hit' || sound === 'unit' ? 0.12 : 0.21;
  const clip = context.createBuffer(1, Math.ceil(context.sampleRate * duration), context.sampleRate);
  const data = clip.getChannelData(0);
  let seed = 1931;
  let low = 0;
  let body = 0;
  const phase = Math.PI * 2;
  for (let i = 0; i < data.length; i++) {
    const t = i / context.sampleRate;
    seed = Math.imul(seed, 1664525) + 1013904223 | 0;
    const white = seed / 2147483648;
    low += (white - low) * 0.08;
    body += (white - body) * 0.45;
    const transient = (body - low) * Math.exp(-t * 110);
    let value: number;
    if (sound === 'soul') {
      const u = Math.max(0, t - 0.064);
      value = 0.37 * Math.sin(phase * 660 * t) * Math.exp(-t * 17)
        + (0.36 * Math.sin(phase * 990 * u) + 0.12 * Math.sin(phase * 1998 * u)) * Math.exp(-u * 12);
    } else if (sound === 'pulse') {
      const drop = 1 - Math.exp(-t * 34);
      value = (0.46 * Math.sin(phase * (100 * t + 3 * drop)) + 0.22 * Math.sin(phase * (530 * t + 5 * drop)) +
        0.7 * low) * Math.exp(-t * 17);
    } else if (sound === 'cast') {
      value = (1.35 * low + 0.28 * Math.sin(phase * (125 + t * 530) * t)) * (1 - Math.exp(-t * 70)) * Math.exp(-t * 12);
    } else if (sound === 'parry') {
      value = 0.65 * transient + (0.34 * Math.sin(phase * 610 * t) + 0.17 * Math.sin(phase * 1547 * t)
        + 0.12 * Math.sin(phase * 2483 * t)) * Math.exp(-t * 17);
    } else if (sound === 'airDash') {
      const rush = (1 - Math.exp(-t * 55)) * Math.exp(-t * 14);
      value = (0.8 * body + 0.22 * Math.sin(phase * (440 - 930 * t) * t)) * rush;
    } else if (sound === 'roll') {
      const landing = Math.max(0, t - 0.11);
      value = 1.3 * low * Math.exp(-t * 11) + 0.31 * Math.sin(phase * 102 * landing) * Math.exp(-landing * 42);
    } else if (sound === 'hit' || sound === 'unit') {
      const frequency = sound === 'hit' ? 1350 : 770;
      value = 0.7 * transient + 0.36 * Math.sin(phase * frequency * t) * Math.exp(-t * 48)
        + 0.2 * Math.sin(phase * frequency * 1.52 * t) * Math.exp(-t * 79);
    } else {
      const pulse = Math.sin(phase * (84 * t + 1.8 * (1 - Math.exp(-t * 110))));
      value = sound === 'hurt' ? (0.56 * pulse + 0.9 * low) * Math.exp(-t * 21)
        : (sound === 'nearby' ? 0.26 : 0.83) * transient + (1.35 * low + 0.43 * pulse) * Math.exp(-t * 26);
    }
    data[i] = value * Math.min(1, t * 1000, (duration - t) * 100);
  }
  return clip;
}

export function createReplayAudio() {
  let context: AudioContext | undefined;
  let master: GainNode;
  let volume = 0;
  const clips = new Map<Sound, AudioBuffer>();
  const playing = new Map<AudioBufferSourceNode, number>();
  const next = new Map<Sound | 'nearbyMove', { until: number; priority: number }>();
  let lastTick: number | undefined;
  let lastHero = -1;

  function reset() {
    for (const source of playing.keys()) source.stop();
    playing.clear();
    next.clear();
    lastTick = undefined;
  }

  async function setVolume(value: number) {
    if (!(value > 0)) {
      volume = 0;
      reset();
      return;
    }
    if (!context) {
      context = new AudioContext();
      master = context.createGain();
      master.gain.value = 0;
      const compressor = context.createDynamicsCompressor();
      compressor.threshold.value = -12;
      compressor.ratio.value = 6;
      master.connect(compressor).connect(context.destination);
    }
    volume = Math.min(value, 1);
    master.gain.setTargetAtTime(volume * 0.7, context.currentTime, 0.008);
    if (context.state !== 'running') await context.resume();
  }

  function update(player: Playback, selected: number, from: number, listener: Listener) {
    if (!volume || !context) return;
    const { playing: running, tick, replay, wraps } = player;
    if (!running || context.state !== 'running' || document.hidden) {
      if (lastTick !== undefined) reset();
      return;
    }
    if (!wraps && tick === lastTick && selected === lastHero) return;
    if (!wraps && tick < from) return reset();
    if (wraps || (lastTick !== undefined && (lastTick !== from || selected !== lastHero))) reset();
    if (!wraps && lastTick === undefined && from === player.loopStart && player.loopEnd !== undefined) from--;
    lastTick = tick;
    lastHero = selected;
    if (!wraps && Math.floor(tick) <= Math.floor(from)) return;
    const now = context.currentTime;
    for (const [sound, cue] of replaySounds(replay, selected, from, tick, listener, player)) {
      const gate = cue.spatial && sound !== 'nearby' && sound !== 'pulse' ? 'nearbyMove' : sound;
      const previous = next.get(gate);
      if (previous && now < previous.until && previous.priority >= cue.priority) continue;
      if (cue.spatial && playing.size >= 8) continue;
      if (playing.size >= 12) {
        // Only trade a fading tail for a new cue, never cut through an attack.
        let tail: AudioBufferSourceNode | undefined;
        let progress = 0.5;
        for (const [source, start] of playing) {
          const played = (now - start) * source.playbackRate.value / source.buffer!.duration;
          if (played > progress) {
            progress = played;
            tail = source;
          }
        }
        if (!tail) continue;
        tail.stop();
        playing.delete(tail);
      }
      const gap = cue.priority ? (sound === 'soul' ? 0.065 : 0.048) : interval[sound];
      next.set(gate, { until: now + gap, priority: cue.priority });
      if (!clips.has(sound)) clips.set(sound, synthesize(context, sound));
      const source = context.createBufferSource();
      source.buffer = clips.get(sound)!;
      source.playbackRate.value = cue.rate;
      const level = context.createGain();
      level.gain.value = cue.gain;
      const stereo = context.createStereoPanner();
      stereo.pan.value = cue.pan;
      source.connect(level).connect(stereo).connect(master);
      source.onended = () => playing.delete(source);
      playing.set(source, now);
      source.start();
    }
  }

  return { setVolume, update, reset };
}
