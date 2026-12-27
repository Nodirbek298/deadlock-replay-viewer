import assert from 'node:assert/strict';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

import { loadMap } from '../src/viewer/map.ts';

/** A load that another one replaces shows nothing more, and frees its decoders without waiting for the rest. */
export async function checkMapLoad() {
  const { fetch, createImageBitmap } = globalThis;
  const { dispose } = DRACOLoader.prototype;
  let disposed = 0;
  DRACOLoader.prototype.dispose = function () {
    disposed++;
    return dispose.call(this);
  };
  globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
  const empty = () => Response.json({ asset: { version: '2.0' }, scene: 0, scenes: [{}] });
  for (const held of ['map-', 'light']) {
    const releases: (() => void)[] = [];
    globalThis.fetch = async (url) => {
      if (String(url).includes(held)) await new Promise<void>((resolve) => { releases.push(resolve); });
      return empty();
    };
    const replaced = new AbortController();
    let shown = 0;
    const load = loadMap(() => shown++, replaced.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    replaced.abort();
    assert.equal(disposed, 1, `stopped while it waits for the ${held}`);
    for (const release of releases) release();
    await load;
    assert.equal(shown, 0, `stopped while it waits for the ${held}`);
    disposed = 0;
  }
  Object.assign(globalThis, { fetch, createImageBitmap });
  DRACOLoader.prototype.dispose = dispose;
}
