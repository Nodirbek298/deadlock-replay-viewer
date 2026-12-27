/** Local transforms of a skeleton's bones, in meters with Y up. */
export interface BonePose {
  position: Float32Array;
  rotation: Float32Array;
  scale: Float32Array;
}

export interface LibraryClip {
  name: string;
  seconds: number;
  /** Holds differences to add to a pose, in place of a pose. */
  additive: boolean;
  /** Range of the clip's tracks. */
  first: number;
  last: number;
}

/** Every clip of a hero's animation graph, written by scripts/export-assets.mjs, by the numbers a replay refers to them with. */
export interface ClipLibrary {
  /** Null for numbers the game gives to something other than a clip. */
  clips: (LibraryClip | null)[];
  bones: string[];
  parents: number[];
  /** Weight of each bone, per mask. */
  masks: Float32Array[];
  maskNames: string[];
  rest: BonePose;
  still: BonePose;
  /** Whether any clip moves the bone. */
  moved: Uint8Array;
  tracks: { bone: Uint16Array; path: Uint8Array; keys: Uint32Array; values: Uint32Array };
  times: Uint16Array;
  values: Float32Array;
}

const POSITION = 0;
const ROTATION = 1;

export function createPose(bones: number): BonePose {
  const pose = { position: new Float32Array(bones * 3), rotation: new Float32Array(bones * 4), scale: new Float32Array(bones * 3).fill(1) };
  for (let i = 3; i < pose.rotation.length; i += 4) pose.rotation[i] = 1;
  return pose;
}

export function readLibrary(buffer: ArrayBuffer): ClipLibrary {
  const length = new DataView(buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length))) as {
    clips: ([string, number, number, number] | null)[]; bones: string[]; parents: number[];
    masks: [string, Record<number, number>][]; tracks: number; times: number; values: number;
  };
  let at = 4 + length;
  const { bones, parents } = header;
  const transforms = new Float32Array(buffer, at, bones.length * 10);
  at += transforms.byteLength;
  function words(count: number) {
    const low = new Uint8Array(buffer, at, count);
    const high = new Uint8Array(buffer, at + count, count);
    at += count * 2;
    const result = new Uint16Array(count);
    for (let i = 0; i < count; i++) result[i] = low[i] | (high[i] << 8);
    return result;
  }
  const layout = words(header.tracks);
  const times = words(header.times);
  const folded = words(header.values);

  const rest = createPose(bones.length);
  for (let i = 0; i < bones.length; i++) {
    rest.position.set(transforms.subarray(i * 10, i * 10 + 3), i * 3);
    rest.rotation.set(transforms.subarray(i * 10 + 3, i * 10 + 7), i * 4);
    rest.scale.set(transforms.subarray(i * 10 + 7, i * 10 + 10), i * 3);
  }

  const count = header.tracks / 2;
  const tracks = { bone: new Uint16Array(count), path: new Uint8Array(count), keys: new Uint32Array(count + 1), values: new Uint32Array(count) };
  const values = new Float32Array(header.values);
  const moved = new Uint8Array(bones.length);
  let read = 0;
  for (let track = 0; track < count; track++) {
    const keys = layout[track * 2 + 1] >> 2;
    const path = layout[track * 2 + 1] & 3;
    const size = path === ROTATION ? 4 : 3;
    moved[tracks.bone[track] = layout[track * 2]] = 1;
    tracks.path[track] = path;
    tracks.keys[track + 1] = tracks.keys[track] + keys;
    tracks.values[track] = read;
    for (let k = 0; k < size; k++) {
      let value = 0;
      for (let i = 0; i < keys; i++) {
        const difference = folded[read + k * keys + i];
        value += (difference >> 1) ^ -(difference & 1);
        values[read + i * size + k] = value / 4096;
      }
    }
    read += keys * size;
  }

  let first = 0;
  const clips = header.clips.map((clip) => {
    if (!clip) return null;
    const [name, seconds, additive, tracks] = clip;
    first += tracks;
    return { name, seconds, additive: !!additive, first: first - tracks, last: first };
  });
  const masks = header.masks.map(([, weights]) => {
    const mask = new Float32Array(bones.length);
    for (const bone in weights) mask[bone] = weights[bone];
    return mask;
  });
  return { clips, bones, parents, masks, maskNames: header.masks.map(([name]) => name), rest, still: createPose(bones.length), moved, tracks, times, values };
}

/** Moves the rotation `a` towards `b` the short way round. */
export function mixRotation(out: Float32Array, o: number, a: Float32Array, i: number, b: Float32Array, j: number, weight: number) {
  const dot = a[i] * b[j] + a[i + 1] * b[j + 1] + a[i + 2] * b[j + 2] + a[i + 3] * b[j + 3];
  const cosine = Math.abs(dot);
  let one = 1 - weight;
  let other = weight;
  if (cosine < 0.95) {
    const angle = Math.acos(cosine);
    one = Math.sin(one * angle);
    other = Math.sin(other * angle);
  }
  if (dot < 0) other = -other;
  const x = a[i] * one + b[j] * other;
  const y = a[i + 1] * one + b[j + 1] * other;
  const z = a[i + 2] * one + b[j + 2] * other;
  const w = a[i + 3] * one + b[j + 3] * other;
  const scale = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
  out[o] = x * scale;
  out[o + 1] = y * scale;
  out[o + 2] = z * scale;
  out[o + 3] = w * scale;
}

/** Poses all bones as the clip has them at `phase`, a fraction of its length. */
export function sampleClip({ rest, still, tracks, times, values }: ClipLibrary, clip: LibraryClip, phase: number, out: BonePose) {
  const start = clip.additive ? still : rest;
  out.position.set(start.position);
  out.rotation.set(start.rotation);
  out.scale.set(start.scale);
  const time = Math.max(0, Math.min(1, phase)) * 65535;
  for (let track = clip.first; track < clip.last; track++) {
    const from = tracks.keys[track];
    let low = from;
    let high = tracks.keys[track + 1] - 1;
    if (time >= times[high]) low = high;
    else {
      while (high - low > 1) {
        const middle = (low + high) >> 1;
        if (times[middle] <= time) low = middle;
        else high = middle;
      }
    }
    const t = high > low ? Math.max(0, (time - times[low]) / (times[high] - times[low])) : 0;
    const path = tracks.path[track];
    const bone = tracks.bone[track];
    if (path === ROTATION) {
      const a = tracks.values[track] + (low - from) * 4;
      const b = tracks.values[track] + (high - from) * 4;
      mixRotation(out.rotation, bone * 4, values, a, values, b, t);
    } else {
      const target = path === POSITION ? out.position : out.scale;
      const a = tracks.values[track] + (low - from) * 3;
      const b = tracks.values[track] + (high - from) * 3;
      for (let k = 0; k < 3; k++) target[bone * 3 + k] = values[a + k] * (1 - t) + values[b + k] * t;
    }
  }
}
