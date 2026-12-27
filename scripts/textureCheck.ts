import assert from 'node:assert/strict';

import type * as THREE from 'three';
import type { GLTFParser } from 'three/addons/loaders/GLTFLoader.js';

import { ANCHORS, levelsOf, SPLITS } from '../src/viewer/blocks.ts';
import { loadTexture, pictures } from '../src/viewer/textures.ts';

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
  const { plugin, filled } = pictures(() => [], true);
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
  Object.assign(globalThis, { createImageBitmap });
}
