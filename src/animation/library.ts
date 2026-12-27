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

const ORDERS = [[1, 2, 3, 0], [0, 2, 3, 1], [0, 1, 3, 2], [0, 1, 2, 3]];

/** The order in which a file has the four parts of a rotation: the one that is largest in the first key comes last. */
export function partOrder(first: ArrayLike<number>) {
  let largest = 0;
  for (let k = 1; k < 4; k++) if (Math.abs(first[k]) > Math.abs(first[largest])) largest = k;
  return ORDERS[largest];
}

/** The last part of a rotation as the others have it, in 1/4096, with the sign it had a key before. A file has what this is off by. */
export function lastPart(x: number, y: number, z: number, before: number) {
  // No square root of a whole number is near a half, so this rounds alike everywhere.
  const part = Math.floor(Math.sqrt(Math.max(0, 4096 * 4096 - x * x - y * y - z * z)) + 0.5);
  return before < 0 ? -part : part;
}

export function readLibrary(buffer: ArrayBuffer): ClipLibrary {
  const length = new DataView(buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length))) as {
    clips: ([string, number, number, number] | null)[]; bones: string[]; parents: number[];
    masks: [string, Record<number, number>][]; tracks: number; times: number; values: number; lists: number; steps: number; streams: number[];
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
  const count = header.tracks / 2;
  const layout = words(header.tracks);
  const uses = words(count);
  const lengths = words(header.lists);
  const steps = words(header.steps);
  const bytes = new Uint8Array(buffer);
  let wide = header.streams.reduce((sum, size) => sum + size, at);
  const streams = header.streams.map((size) => {
    const differences = new Int16Array(size);
    for (let i = 0; i < size; i++) {
      let folded = bytes[at++];
      if (folded === 255) folded = bytes[wide++] | (bytes[wide++] << 8);
      differences[i] = (folded >> 1) ^ -(folded & 1);
    }
    return differences;
  });

  const rest = createPose(bones.length);
  for (let i = 0; i < bones.length; i++) {
    rest.position.set(transforms.subarray(i * 10, i * 10 + 3), i * 3);
    rest.rotation.set(transforms.subarray(i * 10 + 3, i * 10 + 7), i * 4);
    rest.scale.set(transforms.subarray(i * 10 + 7, i * 10 + 10), i * 3);
  }

  const lists = new Uint32Array(header.lists);
  let step = 0;
  lengths.forEach((keys, list) => {
    lists[list] = step++;
    for (let i = 1; i < keys; i++, step++) steps[step] += steps[step - 1];
  });

  const tracks = { bone: new Uint16Array(count), path: new Uint8Array(count), keys: new Uint32Array(count + 1), values: new Uint32Array(count) };
  const times = new Uint16Array(header.times);
  const values = new Float32Array(header.values);
  const moved = new Uint8Array(bones.length);
  const turns = { first: streams[0], later: streams.slice(2, 6), track: 0, key: 0 };
  const others = { first: streams[1], later: streams.slice(6), track: 0, key: 0 };
  let to = 0;
  for (let track = 0; track < count; track++) {
    const keys = layout[track * 2 + 1] >> 2;
    const path = layout[track * 2 + 1] & 3;
    const time = tracks.keys[track], list = lists[uses[track]];
    moved[tracks.bone[track] = layout[track * 2]] = 1;
    tracks.path[track] = path;
    tracks.keys[track + 1] = time + keys;
    tracks.values[track] = to;
    for (let i = 0; i < keys; i++) times[time + i] = steps[list + i];

    const kind = path === ROTATION ? turns : others;
    const size = path === ROTATION ? 4 : 3;
    const first = kind.first.subarray(kind.track, kind.track += size);
    const [x, y, z, w] = path === ROTATION ? partOrder(first) : ORDERS[3];
    const [dx, dy, dz, dw] = kind.later;
    let a = first[x], b = first[y], c = first[z], d = first[w];
    for (let i = kind.key, end = kind.key += keys - 1; ; i++) {
      values[to + x] = a / 4096;
      values[to + y] = b / 4096;
      values[to + z] = c / 4096;
      if (size === 4) values[to + w] = d / 4096;
      to += size;
      if (i >= end) break;
      // Sums wrap around at 16 bits.
      a = ((a + dx[i]) << 16) >> 16;
      b = ((b + dy[i]) << 16) >> 16;
      c = ((c + dz[i]) << 16) >> 16;
      if (size === 4) d = ((lastPart(a, b, c, d) + dw[i]) << 16) >> 16;
    }
  }

  let from = 0;
  const clips = header.clips.map((clip) => {
    if (!clip) return null;
    const [name, seconds, additive, tracks] = clip;
    from += tracks;
    return { name, seconds, additive: !!additive, first: from - tracks, last: from };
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
