import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { loadAsset } from '../src/viewer/assets.ts';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export async function checkAssets() {
  const stored = new Map<string, Response>();
  const path = (key: string) => key.split('?')[0];
  const store = {
    match: async (key: string) => stored.get(key)?.clone(),
    put: async (key: string, response: Response) => void stored.set(key, response),
    delete: async (url: string) => [...stored.keys()].filter((key) => path(key) === url).map((key) => stored.delete(key)).length > 0,
  };
  let served = 'one';
  let downloads = 0;
  const { caches, fetch } = globalThis;
  const replace = (cache: unknown) => Object.defineProperty(globalThis, 'caches', { value: cache, configurable: true, writable: true });
  globalThis.fetch = async () => (downloads++, new Response(served));
  const read = async (hash?: string) => {
    const text = new TextDecoder().decode(await loadAsset('game/map.glb', hash));
    await new Promise((done) => setTimeout(done));
    return text;
  };
  try {
    replace({ open: async () => store });
    assert.deepEqual([await read(sha256('one')), await read(sha256('one')), downloads], ['one', 'one', 1], 'an unchanged file downloads once');
    assert.equal(await read(sha256('two')), 'one');
    assert.ok(![...stored.keys()].some((key) => key.includes(sha256('two'))), 'a stale edge copy is not stored as the new file');
    served = 'two';
    assert.equal(await read(sha256('two')), 'two');
    assert.deepEqual([...stored.keys()], [`game/map.glb?v=${sha256('two')}`], 'a new version replaces the old one');
    replace({ open: async () => { throw new Error('storage blocked'); } });
    assert.equal(await read(sha256('two')), 'two', 'blocked storage falls back to the network');
    globalThis.fetch = async () => new Response('', { status: 404 });
    await assert.rejects(read());
  } finally {
    replace(caches);
    globalThis.fetch = fetch;
  }
  console.log('asset store ok');
}
