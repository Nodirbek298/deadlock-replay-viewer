import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import sharp from 'sharp';

import { readGlb } from './split-map.ts';

// Below this, one more request costs about what the copies do.
const WORTH_A_REQUEST = 8 * 2 ** 10;

const words = (...values) => Buffer.from(Uint32Array.from(values).buffer);
const chunk = (name, data) => Buffer.concat([Buffer.from(name), words(data.length), data, Buffer.alloc(data.length & 1)]);
const joinChunks = (chunks) => chunk('RIFF', Buffer.concat([Buffer.from('WEBP'), ...chunks.map(([name, data]) => chunk(name, data))]));

function chunksOf(webp) {
  const chunks = [];
  for (let at = 12; at < webp.length;) {
    const size = webp.readUInt32LE(at + 4);
    chunks.push([webp.toString('latin1', at, at + 4), webp.subarray(at + 8, at + 8 + size)]);
    at += 8 + size + (size & 1);
  }
  return chunks;
}

/** The filters of WebP: each value less the one before it, the one above it, or what both and the one between them suggest. */
const filtered = (plane, width, filter) => plane.map((value, i) => {
  if (!filter || !i) return value;
  const left = plane[i - 1], above = plane[i - width];
  if (i < width) return value - left;
  if (i % width === 0 || filter === 2) return value - above;
  return value - (filter === 1 ? left : Math.min(255, Math.max(0, left + above - plane[i - width - 1])));
});

const pixels = (webp) => sharp(webp).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

/** Packs the alpha of a lossy WebP as tightly as lossless WebP can, which the encoder itself does not take the time for. The picture stays the same. */
export async function packAlpha(webp) {
  const chunks = chunksOf(webp), at = chunks.findIndex(([name]) => name === 'ALPH');
  if (at < 0) return webp;
  const [, alpha] = chunks[at], { data, info: { width, height } } = await pixels(webp);
  const plane = data.filter((_, i) => i % 4 === 3);
  const packed = await Promise.all([0, 1, 2, 3].map(async (filter) => {
    const gray = sharp(filtered(plane, width, filter), { raw: { width, height, channels: 1 } }).webp({ lossless: true, quality: 100, effort: 6 });
    const [[, bits]] = chunksOf(await gray.toBuffer());
    // Alpha goes without the size at the start, and tells its filter instead.
    return Buffer.concat([Buffer.of(alpha[0] & 0x30 | filter << 2 | 1), bits.subarray(5)]);
  }));
  const smallest = packed.reduce((a, b) => (b.length < a.length ? b : a));
  if (smallest.length >= alpha.length) return webp;
  const file = joinChunks(chunks.with(at, ['ALPH', smallest]));
  return (await pixels(file)).data.equals(data) ? file : webp;
}

/** Puts other pictures in the place of a model's: the bytes of each, or where its file is. All else stays byte for byte. */
export function withPictures(glb, pictures) {
  const { json } = readGlb(glb), body = glb.subarray(28 + glb.readUInt32LE(12));
  const parts = [], bufferViews = [];
  let size = 0;
  const add = (data) => {
    const padded = Buffer.concat([data, Buffer.alloc(-data.length & 3)]), byteOffset = size;
    parts.push(padded);
    size += padded.length;
    return { byteOffset, byteLength: data.length };
  };
  const old = new Set(json.images.map(({ bufferView }) => bufferView));
  json.images.forEach((image, i) => {
    delete image.bufferView;
    delete image.uri;
    if (typeof pictures[i] === 'string') image.uri = pictures[i];
    else image.bufferView = bufferViews.push({ buffer: 0, ...add(pictures[i]) }) - 1;
  });
  const moved = json.bufferViews.map((view, i) => {
    if (old.has(i)) return undefined;
    const packed = view.extensions?.EXT_meshopt_compression ?? view, { byteOffset = 0, byteLength } = packed;
    Object.assign(packed, add(body.subarray(byteOffset, byteOffset + byteLength)));
    return bufferViews.push(view) - 1;
  });
  for (const accessor of json.accessors) accessor.bufferView = moved[accessor.bufferView];
  json.bufferViews = bufferViews;
  json.buffers[0].byteLength = size;
  const text = Buffer.from(JSON.stringify(json)), head = Buffer.concat([text, Buffer.alloc(-text.length & 3, ' ')]);
  return Buffer.concat([Buffer.from('glTF'), words(2, 28 + head.length + size, head.length, 0x4e4f534a), head, words(size, 0x004e4942), ...parts]);
}

/**
 * Stores the pictures that several models of a folder have in common once, as files under pictures/ that the models refer to.
 * Models that were exported anew have all of theirs inside, and may no longer share one that others still refer to.
 */
export function sharePictures(folder) {
  mkdirSync(join(folder, 'pictures'), { recursive: true });
  const users = new Map(), kept = new Set();
  const models = readdirSync(folder).filter((file) => file.endsWith('.glb')).map((name) => {
    const file = join(folder, name), glb = readFileSync(file), { json, bytes } = readGlb(glb);
    const pictures = (json.images ?? []).map(({ uri, bufferView }) => {
      const data = uri ? readFileSync(join(folder, uri)) : bytes(bufferView);
      return { uri, data, name: `pictures/${createHash('sha256').update(data).digest('hex').slice(0, 16)}.webp` };
    });
    for (const picture of new Set(pictures.map((picture) => picture.name))) users.set(picture, (users.get(picture) ?? 0) + 1);
    return { file, glb, pictures };
  });
  for (const { file, glb, pictures } of models) {
    const wanted = pictures.map(({ name, data }) => (users.get(name) > 1 && data.length >= WORTH_A_REQUEST ? name : data));
    pictures.forEach(({ name, data }, i) => {
      if (wanted[i] !== name || kept.has(name)) return;
      kept.add(name);
      writeFileSync(join(folder, name), data);
    });
    if (pictures.some(({ uri }, i) => !!uri !== (typeof wanted[i] === 'string'))) writeFileSync(file, withPictures(glb, wanted));
  }
  for (const file of readdirSync(join(folder, 'pictures'))) if (!kept.has(`pictures/${file}`)) rmSync(join(folder, 'pictures', file));
}
