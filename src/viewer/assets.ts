// SHA-256 of each model file by URL, filled in by vite.config.ts for builds only.
declare const __ASSET_HASHES__: Record<string, string>;
const hashes = typeof __ASSET_HASHES__ === 'undefined' ? {} : __ASSET_HASHES__;

export const assetNames = (prefix: string) => Object.keys(hashes).filter((url) => url.startsWith(prefix)).sort();

async function sha256(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Tries again after a dropped connection or a server error, but not for a file that is not there. */
async function download(url: string, priority?: RequestPriority, waits = [1000, 3000]): Promise<ArrayBuffer> {
  let failure: unknown;
  try {
    const response = await fetch(url, { priority });
    if (response.ok) return await response.arrayBuffer();
    failure = new Error(`${url}: HTTP ${response.status}`);
    if (response.status < 500) waits = [];
  } catch (error) {
    failure = error;
  }
  if (!waits.length) throw failure;
  await new Promise((resolve) => setTimeout(resolve, waits[0]));
  return download(url, priority, waits.slice(1));
}

/**
 * Reads a file of public/game/, from the browser's own store while its content is unchanged.
 * GitHub Pages stamps every file with the deploy time, so the HTTP cache starts over with each deploy.
 */
export async function loadAsset(url: string, known = hashes, priority?: RequestPriority): Promise<ArrayBuffer> {
  const hash = known[url];
  const key = `${url}?v=${hash}`;
  const store = hash ? await globalThis.caches?.open('game').catch(() => undefined) : undefined;
  const hit = await store?.match(key).catch(() => undefined);
  if (hit) return hit.arrayBuffer();
  const bytes = await download(hash ? key : url, priority);
  // An edge server can still hold the previous file for a few minutes after a deploy.
  if (store && await sha256(bytes) === hash) keep(store, key, new Response(bytes.slice(0)), known).catch(() => {});
  return bytes;
}

const tidied = new WeakSet<Record<string, string>>();

async function keep(store: Cache, key: string, response: Response, known: Record<string, string>) {
  // Once for each page, as it is hundreds of files against as many names.
  if (!tidied.has(known)) {
    tidied.add(known);
    const current = Object.entries(known).map(([url, hash]) => `/${url}?v=${hash}`);
    for (const request of await store.keys()) {
      if (!current.some((end) => request.url.endsWith(end))) await store.delete(request);
    }
  }
  await store.put(key, response);
}
