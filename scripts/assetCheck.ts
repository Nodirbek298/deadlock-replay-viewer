import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { loadAsset } from '../src/viewer/assets.ts';
import { readGlb, splitMap } from './split-map.ts';

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

export async function checkAssets() {
  const url = 'game/map.glb';
  const page = 'https://example.org/viewer/';
  const stored = new Map<string, Response>();
  const store = {
    keys: async () => [...stored.keys()].map((key) => ({ url: key })),
    match: async (key: string) => stored.get(page + key)?.clone(),
    put: async (key: string, response: Response) => void stored.set(page + key, response),
    delete: async (request: { url: string }) => stored.delete(request.url),
  };
  let served = 'one';
  let downloads = 0;
  const { caches, fetch } = globalThis;
  const replace = (cache: unknown) => Object.defineProperty(globalThis, 'caches', { value: cache, configurable: true, writable: true });
  globalThis.fetch = async () => (downloads++, new Response(served));
  const read = async (known: Record<string, string>) => {
    const text = new TextDecoder().decode(await loadAsset(url, known));
    await new Promise((done) => setTimeout(done));
    return text;
  };
  const one = { [url]: sha256('one') }, two = { [url]: sha256('two') };
  try {
    replace({ open: async () => store });
    assert.deepEqual([await read(one), await read(one), downloads], ['one', 'one', 1], 'an unchanged file downloads once');
    assert.equal(await read(two), 'one');
    assert.deepEqual([...stored.keys()], [`${page}${url}?v=${one[url]}`], 'a stale edge copy is not stored as the new file');
    served = 'two';
    stored.set(`${page}game/dropped.glb?v=0`, new Response(''));
    assert.equal(await read(two), 'two');
    assert.deepEqual([...stored.keys()], [`${page}${url}?v=${two[url]}`], 'files of earlier versions are dropped');
    replace({ open: async () => { throw new Error('storage blocked'); } });
    assert.equal(await read(two), 'two', 'blocked storage falls back to the network');
    globalThis.fetch = async () => new Response('', { status: 404 });
    await assert.rejects(read({}));
  } finally {
    replace(caches);
    globalThis.fetch = fetch;
  }

  const contents = (glb: Buffer) => {
    const { json, bytes } = readGlb(glb);
    return json.meshes[0].primitives.map(({ material, attributes, extensions }: any) => {
      const { name, pbrMetallicRoughness, normalTexture, ...rest } = json.materials[material];
      const images = [pbrMetallicRoughness?.baseColorTexture, normalTexture].map((texture) => {
        if (!texture) return '';
        const { source, extensions } = json.textures[texture.index];
        return sha256(bytes(json.images[source ?? extensions.EXT_texture_webp.source].bufferView));
      });
      return JSON.stringify([name, rest.alphaMode, rest.doubleSided, Object.keys(attributes), images,
        sha256(bytes(extensions.KHR_draco_mesh_compression.bufferView))]);
    });
  };
  const map = await readFile(new URL('../public/game/map.glb', import.meta.url));
  const parts = await splitMap(map);
  assert.deepEqual(parts.flatMap(contents).sort(), contents(map).sort(), 'the parts hold exactly the map');
  assert.ok(parts[0].length < map.length / 2, 'the first part is under half of the map');
  console.log('asset store and map parts ok');
}
