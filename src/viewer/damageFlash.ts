import * as THREE from 'three';

import type { Replay } from '../replay/types.ts';
import settings from './damageFlashes.json' with { type: 'json' };
import { Compiler, random, sampleGradient } from './effectSim.ts';
import type { System } from './effectSim.ts';

/** What the shader of a body needs to flash. */
export type FlashUniforms = ReturnType<typeof flashUniforms>;
export const flashUniforms = () => ({
  /** Kind of flash plus its strength, brightness, number of spikes plus how deep they cut, and their turn. */
  flash: { value: new THREE.Vector4() },
  /** Where it was hit, in Source units, and the reach of the flash for each unit from the camera. */
  flashPoint: { value: new THREE.Vector4() },
});

interface Flash {
  seconds: number;
  brightness: number;
  colors: number[][];
  alpha: number[][];
  hit?: { size: number[]; spikes: number[]; sharpness: number[]; turn: number[]; growth: number[][] };
}
/** By the number that demos give each kind. */
const KINDS = settings as Flash[];
const LONGEST = Math.max(...KINDS.map(({ seconds }) => seconds));
const WIDTH = 32;

/** A row for each kind, the way the game's client fills its lookup texture. */
const texels = new Uint8Array(WIDTH * KINDS.length * 4);
const color = [0, 0, 0, 0];
KINDS.forEach(({ colors }, row) => {
  for (let x = 0; x < WIDTH; x++) {
    sampleGradient(colors, x / WIDTH, color);
    texels.set(color.map((value) => value * 255), (row * WIDTH + x) * 4);
  }
});
const lookup = new THREE.DataTexture(texels, WIDTH, KINDS.length);
lookup.colorSpace = THREE.SRGBColorSpace;
lookup.minFilter = lookup.magFilter = THREE.LinearFilter;
lookup.needsUpdate = true;
export const flashColors = { value: lookup };

/** `flashOn` gives the light of the flash at a place in view space, and how much of the surface it covers. `across` is 1 where the surface faces the camera. */
export const FLASH = `
  uniform vec4 flash, flashPoint;
  uniform sampler2D flashColors;
  vec4 flashOn(vec3 spot, float across) {
    float share = across;
    if (flashPoint.w > 0.0) {
      vec3 hit = (viewMatrix * vec4(flashPoint.x, flashPoint.z, -flashPoint.y, 1.0)).xyz;
      vec2 away = hit.xy - spot.xy;
      float reach = flashPoint.w * length(hit), spikes = floor(flash.z);
      if (spikes > 0.0) {
        float spike = 1.0 - abs(2.0 * fract((flash.w + atan(away.x, away.y) / 6.2831853) * spikes) - 1.0);
        reach *= mix(1.0 - fract(flash.z), 1.0, spike * spike);
      }
      share = length(away) / reach;
    }
    vec4 light = texture2D(flashColors, vec2(share, (floor(flash.x) + 0.5) / ${KINDS.length}.0));
    return vec4(light.rgb * flash.y, light.a * fract(flash.x));
  }
`;

const compiler = new Compiler();
const curve = (points: number[][]) => {
  const at = compiler.num({ type: 'COLLECTION_AGE', map: 'CURVE', curve: points });
  const clock = { time: 0 } as System;
  return (time: number) => {
    clock.time = time;
    return at(clock, -1);
  };
};
const CURVES = KINDS.map(({ alpha, hit }) => ({ alpha: curve(alpha), growth: hit && curve(hit.growth) }));

/** Sets the uniforms of a body that far into a flash. `seed` makes the same hit look the same whenever it is drawn. */
export function setFlash({ flash, flashPoint }: FlashUniforms, kind: number, seconds: number, x: number, y: number, z: number, seed: number) {
  const { brightness, hit, seconds: length } = KINDS[kind], { alpha, growth } = CURVES[kind];
  const time = Math.min(1, seconds / length);
  const between = ([low, high]: number[], salt: number) => low + (high - low) * random(seed, 0, salt);
  flash.value.set(kind + THREE.MathUtils.clamp(alpha(time), 0, 0.9999), brightness, 0, 0);
  flashPoint.value.set(x, y, z, 0);
  if (!hit || Number.isNaN(x)) return;
  const spikes = Math.floor(hit.spikes[0] + (hit.spikes[1] - hit.spikes[0] + 1) * random(seed, 0, 1));
  flash.value.z = spikes + Math.min(between(hit.sharpness, 2), 0.9999);
  flash.value.w = between(hit.turn, 3);
  flashPoint.value.w = between(hit.size, 0) * growth!(time);
}

/** Something that flashes, as it is drawn in this frame. */
interface Body { group: THREE.Object3D; model: { flash(): FlashUniforms } | null }

/** Lights up what the watched player hits, and that player when hit. The game shows no flashes but those. */
export function createFlashes({ flashes, heroes, tickRate }: Replay, bodies: Body[], unit: (handle: number) => Body | undefined) {
  const seen = heroes.map((): number[] => []);
  flashes?.tick.forEach((_, i) => {
    const from = flashes.from[i], to = flashes.to[i];
    seen[from]?.push(i);
    if (to !== from) seen[to]?.push(i);
  });
  const lit: FlashUniforms[] = [];
  const size = (i: number) => KINDS[flashes!.kind[i]].hit?.size[1] ?? 0;

  return (tick: number, watched: number) => {
    for (const { flash } of lit) flash.value.set(0, 0, 0, 0);
    lit.length = 0;
    const list = seen[watched];
    if (!flashes || !list) return;
    let low = 0, high = list.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (flashes.tick[list[middle]] <= tick) low = middle + 1;
      else high = middle;
    }
    const oldest = tick - LONGEST * tickRate;
    // A new flash takes the place of the one before, and of those that come at once the larger one stays.
    for (let n = low - 1; n >= 0 && flashes.tick[list[n]] > oldest; n--) {
      const i = list[n];
      let newest = true;
      for (let m = n + 1; m < low && newest; m++) {
        const other = list[m];
        newest = flashes.handle[other] !== flashes.handle[i] || (flashes.tick[other] === flashes.tick[i] && size(other) < size(i));
      }
      const kind = flashes.kind[i], seconds = (tick - flashes.tick[i]) / tickRate;
      if (!newest || seconds >= KINDS[kind].seconds) continue;
      const hero = flashes.hero[i];
      const body = hero >= 0 ? bodies[hero] : unit(flashes.handle[i]);
      if (!body?.model) continue;
      const uniforms = body.model.flash(), { x, y, z } = body.group.position;
      setFlash(uniforms, kind, seconds, x + flashes.at[i * 3], y + flashes.at[i * 3 + 1], z + flashes.at[i * 3 + 2], i);
      lit.push(uniforms);
    }
  };
}
