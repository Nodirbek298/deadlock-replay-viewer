import assert from 'node:assert/strict';

import sharp from 'sharp';
import type * as THREE from 'three';
import type { GLTFParser } from 'three/addons/loaders/GLTFLoader.js';

import { ANCHORS, levelsOf, SPLITS } from '../src/viewer/blocks.ts';
import { loadSkins } from '../src/viewer/figureModel.ts';
import { renewTextures } from '../src/viewer/heroModel.ts';
import { loadTexture, pictures } from '../src/viewer/textures.ts';

/** A model in two skins whose pictures are files of their own, of which one is not there. */
async function checkFiles() {
  const { fetch, createImageBitmap } = globalThis, { error } = console;
  const asked: string[] = [], read: string[] = [];
  const texture = (index: number) => ({ index, texCoord: 0 });
  const model = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    images: ['usual', 'other', 'gone'].map((name) => ({ uri: `pictures/${name}.webp` })), textures: [{ source: 0 }, { source: 1 }, { source: 2 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: texture(0) }, normalTexture: texture(2) }, { pbrMetallicRoughness: { baseColorTexture: texture(1) } }],
    meshes: [{ primitives: [{ attributes: {}, material: 0, extensions: { KHR_materials_variants: { mappings: [{ material: 1, variants: [0] }] } } }] }],
    extensions: { KHR_materials_variants: { variants: [{ name: 'other' }] } },
  };
  Object.assign(globalThis, {
    self: globalThis,
    fetch: async (url: string) => {
      asked.push(url);
      return url.endsWith('.glb') ? Response.json(model) : new Response(url, { status: url.includes('gone') ? 404 : 200 });
    },
    createImageBitmap: async (file: Blob) => {
      read.push(await file.text());
      return { width: 8, height: 8, close() {} };
    },
  });
  console.error = () => {};
  try {
    const [usual, other] = (await loadSkins('shared')).map((kit) => kit!.materials[0]);
    const [first, second, gone] = ['usual', 'other', 'gone'].map((name) => `game/units/pictures/${name}.webp`);
    assert.ok(usual.map && other.map && usual.map.source !== other.map.source, 'each skin has its picture');
    assert.equal(usual.normalMap, null, 'a model does without a picture that is not there');
    assert.deepEqual(asked, ['game/units/shared.glb', first, gone, second]);
    renewTextures();
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    assert.deepEqual([asked.length, ...read], [4, first, second, first, second], 'a graphics card that has reset gets them without another download');
  } finally {
    Object.assign(globalThis, { fetch, createImageBitmap });
    delete (globalThis as { self?: unknown }).self;
    console.error = error;
  }
}

async function checkAlpha() {
  const { packAlpha } = await import('./pictures.mjs' as string);
  const [width, height] = [64, 48];
  const data = Buffer.from(Array.from({ length: width * height * 4 }, (_, i) => (i % 4 === 3 ? Math.abs(i % 251 - 125) : i * 7 >> 5)));
  const pixels = (file: Buffer) => sharp(file).raw().toBuffer();
  const file = await sharp(data, { raw: { width, height, channels: 4 } }).webp({ quality: 90, alphaQuality: 90, exact: true }).toBuffer(), packed = await packAlpha(file);
  assert.ok(packed.length < file.length && packed.readUInt32LE(4) === packed.length - 8);
  assert.deepEqual(await pixels(packed), await pixels(file), 'alpha is packed without loss');
  assert.equal(await packAlpha(packed), packed, 'and only once');
}

/** The tables that the graphics card reads blocks by, and textures that let go of their picture without being sent again. */
export async function checkTextures() {
  assert.equal(new Set(SPLITS).size, 64);
  SPLITS.forEach((split, i) => {
    assert.equal(split & 1, 0, `the first texel is on the first line in split ${i}`);
    assert.ok(split >> ANCHORS[i] & 1, `the short pick is on the second line in split ${i}`);
  });
  assert.deepEqual(levelsOf(16, 4).map(({ width, height, blocks }) => [width, height, blocks]), [[16, 4, 4], [8, 2, 2], [4, 1, 1], [2, 1, 1], [1, 1, 1]]);

  const { createImageBitmap } = globalThis;
  let closed = 0;
  globalThis.createImageBitmap = async () => {
    // Long enough for another model to ask for the same picture meanwhile.
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    return { width: 8, height: 8, close: () => { closed++; } };
  };
  const texture = await loadTexture(new Blob(), true), { version } = texture.source;
  const clone = texture.clone().clone();
  assert.equal(clone.source, texture.source);
  assert.equal(texture.source.version, version, 'a clone has nothing sent again');
  assert.equal(closed, 0);
  clone.onUpdate!(clone);
  assert.equal(closed, 1, 'any clone lets go of the picture');

  closed = 0;
  const { plugin, filled, release, renew } = pictures(() => [], true);
  const parser = {
    json: { textures: [{ source: 0 }, { source: 1 }] },
    loadTextureImage: (_index: number, _source: number, { load }: THREE.TextureLoader) => new Promise((done, fail) => { load('data:,same', done, undefined, fail); }),
  };
  const { loadTexture: load } = plugin(parser as unknown as GLTFParser);
  const [one, other] = (await Promise.all([load!(0), load!(1)])) as THREE.Texture[];
  await filled();
  assert.notEqual(one, other);
  assert.equal(one.source, other.source, 'models share a picture that they have in common');
  assert.ok(one.image && one.version && other.version);
  assert.equal(closed, 0, 'textures that share a picture do not close it before the graphics card has it');
  const old = one.image;
  let released = 0;
  for (const texture of [one, other]) texture.addEventListener('dispose', () => released++);
  release();
  assert.equal(released, 2, 'both texture handles are released with the old context');
  await renew();
  assert.notEqual(one.image, old, 'restoration waits for the new pixels before drawing');
  assert.equal(one.image, other.image, 'the replacement is shared too');
  Object.assign(globalThis, { createImageBitmap });
  await checkFiles();
  await checkAlpha();
}
