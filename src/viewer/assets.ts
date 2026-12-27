// SHA-256 of each model file by URL, filled in by vite.config.ts for builds only.
declare const __ASSET_HASHES__: Record<string, string>;
const hashes = typeof __ASSET_HASHES__ === 'undefined' ? {} : __ASSET_HASHES__;

export const assetNames = (prefix: string) => Object.keys(hashes).filter((url) => url.startsWith(prefix)).sort();

async function sha256(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** What a file is for, from what is needed at once to what can wait longest. */
export const RANK = {
  now: 0,
  /** Small, and wanted by the time the map is unpacked. */
  opening: 1,
  /** Units in sight of the hero shown first. */
  nearby: 2,
  /** The heroes of the other side along with the rest of the map, as a page busy with its first frames is late to start another rank. */
  rest: 3,
  /** Units that come later or stand far off. */
  later: 4,
};
/** Milliseconds without a byte after which a download holds up no other. */
const SILENT = 5000;
/** A file only waits for those asked for at most so many milliseconds after it. A match that keeps asking would never let it go. */
const OVERTAKEN = 10000;

interface Asked {
  rank: number;
  at: number;
  /** When it last moved on. */
  moved: number;
  /** Set while it waits. */
  start?: () => void;
  bytes: Promise<ArrayBuffer>;
}

/** Everything that is on its way. */
const asked = new Map<string, Asked>();
let nextLook: ReturnType<typeof setTimeout>;

/** Lets go what no longer waits for a file of a lower rank. */
function startNext() {
  clearTimeout(nextLook);
  const now = performance.now();
  const isHeld = ({ rank, at }: Asked) => [...asked.values()].some((other) =>
    other.rank < rank && other.at < at + OVERTAKEN && (other.start || now - other.moved < SILENT));
  let waits = false;
  for (const file of asked.values()) {
    if (!file.start) continue;
    if (isHeld(file)) {
      waits = true;
      continue;
    }
    file.moved = now;
    file.start();
    file.start = undefined;
  }
  // Nothing tells when a download falls silent.
  if (waits) nextLook = setTimeout(startNext, 1000);
}

const keyOf = (url: string, known = hashes) => `${url}?v=${known[url]}`;

export const isComing = (url: string) => asked.has(keyOf(url));

/** Has a file that is on its way come sooner. */
export function moveUp(url: string, rank = RANK.now, known = hashes) {
  const file = asked.get(keyOf(url, known));
  if (!file || file.rank <= rank) return;
  file.rank = rank;
  startNext();
}

/** Tries again after a dropped connection or a server error, but not for a file that is not there. */
async function download(url: string, file: Asked, waits = [1000, 3000]): Promise<ArrayBuffer> {
  let failure: unknown;
  try {
    const response = await fetch(url, { priority: file.rank ? 'low' : undefined });
    if (response.ok) {
      return await new Response(response.body!.pipeThrough(new TransformStream({
        transform(part, passed) {
          file.moved = performance.now();
          passed.enqueue(part);
        },
      }))).arrayBuffer();
    }
    failure = new Error(`${url}: HTTP ${response.status}`);
    if (response.status < 500) waits = [];
  } catch (error) {
    failure = error;
  }
  if (!waits.length) throw failure;
  await new Promise((resolve) => setTimeout(resolve, waits[0]));
  return download(url, file, waits.slice(1));
}

async function read(url: string, known: Record<string, string>, file: Asked) {
  const hash = known[url], key = keyOf(url, known);
  const store = hash ? await globalThis.caches?.open('game').catch(() => undefined) : undefined;
  const hit = await store?.match(key).catch(() => undefined);
  if (hit) return hit.arrayBuffer();
  if (file.rank) {
    await new Promise<void>((resolve) => {
      file.start = resolve;
      startNext();
    });
  }
  file.moved = performance.now();
  const bytes = await download(hash ? key : url, file);
  // An edge server can still hold the previous file for a few minutes after a deploy.
  if (store && await sha256(bytes) === hash) keep(store, key, new Response(bytes.slice(0)), known).catch(() => {});
  return bytes;
}

/**
 * Reads a file of public/game/, from the browser's own store while its content is unchanged.
 * GitHub Pages stamps every file with the deploy time, so the HTTP cache starts over with each deploy.
 * A download waits for those of a lower rank. One that is on its way already is joined, and moves up only if a lower `rank` is given.
 */
export function loadAsset(url: string, known = hashes, rank?: number): Promise<ArrayBuffer> {
  const key = keyOf(url, known), coming = asked.get(key);
  if (coming) {
    if (rank !== undefined) moveUp(url, rank, known);
    return coming.bytes;
  }
  const now = performance.now();
  const file: Asked = { rank: rank ?? RANK.now, at: now, moved: now, bytes: undefined! };
  asked.set(key, file);
  return file.bytes = read(url, known, file).finally(() => {
    asked.delete(key);
    startNext();
  });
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
