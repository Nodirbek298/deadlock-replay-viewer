import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';

import { loadAsset } from '../src/viewer/assets.ts';
import { createTextures } from '../src/viewer/effects.ts';
import { lightUniforms, loadLight } from '../src/viewer/lighting.ts';
import { readGlb, splitMap } from './split-map.ts';

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

export async function checkAssets() {
  const url = 'game/map-1.glb';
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
  const { caches, fetch, setTimeout, createImageBitmap } = globalThis;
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
    globalThis.setTimeout = ((run: () => void) => setTimeout(run)) as typeof setTimeout;
    const serve = (...replies: (number | string)[]) => {
      downloads = 0;
      globalThis.fetch = async () => {
        const reply = replies[Math.min(downloads++, replies.length - 1)];
        if (reply === 'offline') throw new TypeError('Failed to fetch');
        return typeof reply === 'number' ? new Response('', { status: reply }) : new Response(reply);
      };
    };
    serve('offline', 503, 'three');
    assert.equal(await read({}), 'three', 'a dropped connection and a server error are tried again');
    serve('offline');
    await assert.rejects(read({}));
    assert.equal(downloads, 3, 'gives up after three attempts');
    serve(404);
    await assert.rejects(read({}));
    assert.equal(downloads, 1, 'a missing file is not asked for again');

    serve('light');
    const closed = new Set<object>();
    Object.assign(globalThis, { createImageBitmap: async () => ({ close() { closed.add(this); } }) });
    const firstMap = new AbortController();
    await loadLight(firstMap.signal);
    for (const uniform of Object.values(lightUniforms)) {
      assert.ok(uniform.value);
      uniform.value.onUpdate!(uniform.value);
    }
    firstMap.abort();
    assert.ok(Object.values(lightUniforms).every(uniform => !uniform.value), 'new stages cannot reuse uploaded light images');
    assert.equal(closed.size, 5);
    const nextMap = new AbortController();
    const pending = loadLight(nextMap.signal);
    nextMap.abort();
    await pending;
    assert.ok(Object.values(lightUniforms).every(uniform => !uniform.value), 'a late download cannot repopulate a closed map');
    assert.equal(closed.size, 10);

    const started: string[] = [], ends = new Map<string, (reply?: string) => void>();
    globalThis.fetch = ((file: string) => new Promise((resolve, reject) => {
      started.push(file);
      ends.set(file, (reply) => reply ? resolve(new Response(reply)) : reject(new TypeError('Failed to fetch')));
    })) as typeof fetch;
    let now = 0;
    performance.now = () => now;
    const settle = () => new Promise((done) => setTimeout(done, 20));
    const ask = (file: string, rank?: number) => loadAsset(file, {}, rank).catch(() => null);
    const seen = async () => (await settle(), started.splice(0).join(' '));
    const sight = ask('sight', 4), heroes = ask('hero', 3), clips = ask('clips', 1), map = ask('map', 0);
    assert.equal(await seen(), 'map', 'what is needed later waits, whichever was asked for first');
    ask('hero');
    assert.equal(await seen(), '', 'one that is asked for again without a rank stays where it is');
    ends.get('map')!('bytes');
    await map;
    assert.equal(await seen(), 'clips', 'then the next rank goes');
    const again = ask('sight', 0);
    assert.equal(await seen(), 'sight', 'one that is needed now after all does not wait any longer');
    ends.get('sight')!('bytes');
    assert.equal(await sight, await again, 'and is downloaded once');
    for (const _ of [1, 2, 3]) {
      ends.get('clips')!();
      await settle();
    }
    assert.equal(await clips, null);
    assert.equal(await seen(), 'clips clips hero', 'one that fails lets the next go');
    const late = ask('map-2', 4);
    now = 4000;
    assert.equal(await seen(), '');
    now = 6000;
    assert.equal(await seen(), 'map-2', 'one that falls silent holds up nothing');
    ends.get('hero')!('bytes');
    ends.get('map-2')!('bytes');
    await Promise.all([heroes, late]);
    ask('texture', 0);
    const gun = ask('gun', 4);
    assert.equal(await seen(), 'texture');
    now += 11000;
    ask('another', 0);
    ends.get('texture')!('bytes');
    assert.equal(await seen(), 'another gun', 'what is asked for much later is not waited for');
    ends.get('another')!('bytes');
    ends.get('gun')!('bytes');
    await gun;

    Object.assign(globalThis, { createImageBitmap: async () => ({ width: 4096, height: 4096, close() {} }) });
    const effects = createTextures(() => {});
    effects.get('visible');
    effects.foresee('next');
    assert.equal(await seen(), 'game/fx/textures/visible.webp', 'future effects wait for the current frame');
    effects.get('next');
    assert.equal(await seen(), 'game/fx/textures/next.webp', 'seeking ahead promotes the waiting effect');
    ends.get('game/fx/textures/visible.webp')!('bytes');
    ends.get('game/fx/textures/next.webp')!('bytes');
    await settle();
    const next = effects.get('next');
    assert.ok(next);
    for (let i = 0; i < 120; i++) effects.trim();
    effects.foresee('next');
    effects.get('visible');
    effects.trim();
    assert.equal(effects.get('next'), next, 'a texture needed again soon survives eviction');
    effects.trim();
    effects.trim();
    effects.get('visible');
    effects.release();
    assert.equal(await seen(), '', 'wait for the context before reloading');
    effects.renew();
    assert.equal(await seen(), 'game/fx/textures/visible.webp', 'restore only pictures in use');
    ends.get('game/fx/textures/visible.webp')!('bytes');
    await settle();
    assert.ok(effects.get('visible'));
    effects.dispose();
  } finally {
    replace(caches);
    Object.assign(globalThis, { fetch, setTimeout, createImageBitmap });
    delete (performance as Partial<Performance>).now;
  }

  const contents = (glb: Buffer) => {
    const { json, bytes } = readGlb(glb);
    return json.meshes[0].primitives.map(({ material, attributes, extensions }: any) => {
      const { name, pbrMetallicRoughness, normalTexture, emissiveTexture, occlusionTexture, ...rest } = json.materials[material];
      const { baseColorTexture, metallicRoughnessTexture } = pbrMetallicRoughness ?? {};
      const images = [baseColorTexture, metallicRoughnessTexture, normalTexture, emissiveTexture, occlusionTexture].map((texture) => {
        if (!texture) return '';
        const { source, extensions } = json.textures[texture.index];
        return sha256(bytes(json.images[source ?? extensions.EXT_texture_webp.source].bufferView));
      });
      return JSON.stringify([name, rest, Object.keys(attributes), images,
        sha256(bytes(extensions.KHR_draco_mesh_compression.bufferView))]);
    });
  };
  const folder = new URL('../public/game/', import.meta.url);
  const names = (await readdir(folder)).filter((name) => /^map.*\.glb$/.test(name)).sort();
  const parts = await Promise.all(names.map((name) => readFile(new URL(name, folder))));
  const first = readGlb(parts[0]).json;
  assert.deepEqual(names, parts.map((_, i) => `map-${i + 1}.glb`), 'the viewer loads the parts in the order of their names');
  assert.ok(parts.every(({ length }) => length <= 95 * 2 ** 20), 'GitHub takes every part');
  assert.ok(parts[0].length < parts.reduce((sum, { length }) => sum + length, 0) / 2, 'the first part is under half of the map');
  assert.ok(first.materials.some(({ name }: any) => /winter_christmas_tree/.test(name)), 'the first part tells the season');
  const shops = parts.map((part) => readGlb(part).json).flatMap(({ materials, meshes, accessors }: any) => meshes[0].primitives
    .filter(({ material }: any) => materials[material].name === 'shop_01').map(({ attributes }: any) => accessors[attributes.POSITION]));
  assert.ok(shops.length && shops.every(({ min, max }) => min[0] < -8000 && max[0] > 8000), 'props with bones stand in their places, not in the middle of the map');
  const lit = parts.map((part) => readGlb(part).json).flatMap(({ materials, meshes }: any) => meshes[0].primitives
    .filter(({ attributes }: any) => '_LIGHT' in attributes).map(({ material }: any) => materials[material].name));
  assert.ok(lit.length > 200 && lit.some((name) => /asphalt/.test(name)), 'streets and walls know their place in the lightmap');
  const { overlayLight } = await import('./light.mjs' as string);
  // An overlay half a unit over one of two floors, with a wall through it.
  const { lights, offer } = overlayLight(Float32Array.of(10, 10, 0.5, 20, 10, 0.5, 10, 20, 0.5));
  const triangle = Uint32Array.of(0, 1, 2);
  offer(Float32Array.of(0, 0, -5, 100, 0, -5, 0, 100, -5), Float32Array.of(0.9, 0.9, 0.9, 0.9, 0.9, 0.9), triangle);
  offer(Float32Array.of(12, 0, 0, 12, 0, 100, 12, 100, 0), Float32Array.of(0.8, 0.8, 0.8, 0.8, 0.8, 0.8), triangle);
  offer(Float32Array.of(0, 0, 0, 100, 0, 0, 0, 100, 0), Float32Array.of(0.5, 0.1, 0.6, 0.1, 0.5, 0.2), triangle);
  assert.deepEqual([...lights].map((c) => Math.round(c * 1000)), [510, 110, 520, 110, 510, 120], 'overlays are lit as the surface they lie on');
  const halves = await splitMap(parts[0]);
  assert.ok(halves.length > 1);
  assert.deepEqual(halves.flatMap(contents).sort(), contents(parts[0]).sort(), 'the parts hold exactly the map');
  console.log('asset store and map parts ok');
}
