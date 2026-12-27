import { gzipSync } from 'node:zlib';

import { lastPart, partOrder } from '../src/animation/library.ts';

/** The low and the high bytes of numbers up to 65535. */
const split = (list) => Buffer.concat([Buffer.from(list), Buffer.from(list.map((value) => value >> 8))]);

/**
 * Clips for src/animation/library.ts, gzipped: a JSON header, the rest pose, the bone and `keys * 4 + path` of each
 * track and which list of key times it uses, those lists, and the values in 1/4096, of which `values` has all parts
 * of a key together. The file has them apart, first keys and then the differences between keys, each largest part of a
 * rotation as what it differs from lastPart(). Small numbers take a byte, the others a 255 and two bytes at the end.
 */
export function packLibrary({ clips, bones, parents, masks }, rest, tracks, times, values) {
  const streams = Array.from({ length: 9 }, () => []);
  const put = (stream, difference) => {
    // Small differences of either sign become small numbers.
    const wrapped = (difference << 16) >> 16;
    streams[stream].push((wrapped << 1) ^ (wrapped >> 31));
  };
  const lists = new Map(), uses = [], lengths = [], steps = [];
  let time = 0, at = 0;
  for (let track = 0; track < tracks.length; track += 2) {
    const keys = tracks[track + 1] >> 2, turns = (tracks[track + 1] & 3) === 1, size = turns ? 4 : 3;
    const list = times.slice(time, time += keys), key = list.join();
    if (!lists.has(key)) {
      lists.set(key, lists.size);
      lengths.push(keys);
      steps.push(...list.map((value, i) => value - (list[i - 1] ?? 0)));
    }
    uses.push(lists.get(key));
    const first = values.slice(at, at + size);
    for (const value of first) put(turns ? 0 : 1, value);
    const [x, y, z, w] = turns ? partOrder(first) : [0, 1, 2];
    for (let i = at + size, end = at += keys * size; i < end; i += size) {
      [x, y, z].forEach((k, stream) => put((turns ? 2 : 6) + stream, values[i + k] - values[i - size + k]));
      if (turns) put(5, values[i + w] - lastPart(values[i + x], values[i + y], values[i + z], values[i - size + w]));
    }
  }
  const json = Buffer.from(JSON.stringify({
    clips, bones, parents, masks, tracks: tracks.length, times: times.length, values: values.length,
    lists: lengths.length, steps: steps.length, streams: streams.map((stream) => stream.length),
  }));
  const header = Buffer.alloc(4 + Math.ceil(json.length / 4) * 4, ' ');
  header.writeUInt32LE(header.length - 4);
  json.copy(header, 4);
  const bytes = streams.map((stream) => Buffer.from(stream.map((value) => Math.min(value, 255))));
  const wide = streams.flat().filter((value) => value >= 255).flatMap((value) => [value & 255, value >> 8]);
  return gzipSync(Buffer.concat([header, Buffer.from(rest.buffer), ...[tracks, uses, lengths, steps].map(split), ...bytes, Buffer.from(wide)]), { level: 9 });
}

/**
 * What can be seen from where for src/viewer/sight.ts, gzipped. `rows` has a bit for each cluster that a cluster sees.
 * The file has each row up to its own cluster, as what differs from the most alike of the 255 before it, and how far
 * back that is. The rest mirrors it, but for the pairs in `odd`.
 */
export function packSight({ box, kinds, masks, clusterOf, maskOf, clusters, rows }) {
  const rowBytes = clusters / 8, bits = Uint8Array.from({ length: 256 }, (_, i) => i.toString(2).replaceAll('0', '').length);
  const sees = (from, to) => rows[from * rowBytes + (to >> 3)] >> (to & 7) & 1;
  // As the reader has it once it gets to a row.
  const known = Buffer.alloc(rows.length), back = Buffer.alloc(clusters), changes = [], odd = [];
  for (let i = 0; i < clusters; i++) {
    const row = Buffer.from(rows.subarray(i * rowBytes, i * rowBytes + (i >> 3) + 1));
    row[i >> 3] &= (2 << (i & 7)) - 1;
    let fewest = Infinity;
    for (let j = 0; j <= Math.min(i, 255); j++) {
      const other = (i - j) * rowBytes;
      let count = 0;
      for (let k = 0; k < row.length && count < fewest; k++) count += bits[row[k] ^ known[other + k]];
      if (count < fewest) [fewest, back[i]] = [count, j];
    }
    row.forEach((byte, k) => changes.push(byte ^ known[(i - back[i]) * rowBytes + k]));
    row.copy(known, i * rowBytes);
    for (let j = 0; j < i; j++) {
      if (sees(i, j)) known[j * rowBytes + (i >> 3)] |= 1 << (i & 7);
      if (sees(i, j) !== sees(j, i)) odd.push(j, i);
    }
  }
  const header = Int32Array.of(kinds.length, clusterOf.length, masks.length / 8, clusters, ...box, odd.length);
  return gzipSync(Buffer.concat([
    Buffer.from(header.buffer), masks, Buffer.from(clusterOf.buffer), Buffer.from(maskOf.buffer), Buffer.from(Uint16Array.from(odd).buffer), back, Buffer.from(changes), kinds,
  ]), { level: 9 });
}
