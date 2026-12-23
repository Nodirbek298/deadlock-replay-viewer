// SHA-256 of each model file by URL, filled in by vite.config.ts for builds only.
declare const __ASSET_HASHES__: Record<string, string>;
const hashes = typeof __ASSET_HASHES__ === 'undefined' ? {} : __ASSET_HASHES__;

export const assetNames = (prefix: string) => Object.keys(hashes).filter((url) => url.startsWith(prefix)).sort();

async function sha256(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Reads a file of public/game/, from the browser's own store while its content is unchanged.
 * GitHub Pages stamps every file with the deploy time, so the HTTP cache starts over with each deploy.
 */
export async function loadAsset(url: string, known = hashes): Promise<ArrayBuffer> {
  const hash = known[url];
  const key = `${url}?v=${hash}`;
  const store = hash ? await globalThis.caches?.open('game').catch(() => undefined) : undefined;
  const hit = await store?.match(key).catch(() => undefined);
  if (hit) return hit.arrayBuffer();
  const response = await fetch(hash ? key : url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const bytes = await response.arrayBuffer();
  // An edge server can still hold the previous file for a few minutes after a deploy.
  if (store && await sha256(bytes) === hash) keep(store, key, new Response(bytes.slice(0)), known).catch(() => {});
  return bytes;
}

async function keep(store: Cache, key: string, response: Response, known: Record<string, string>) {
  const current = Object.entries(known).map(([url, hash]) => `/${url}?v=${hash}`);
  for (const request of await store.keys()) {
    if (!current.some((end) => request.url.endsWith(end))) await store.delete(request);
  }
  await store.put(key, response);
}
