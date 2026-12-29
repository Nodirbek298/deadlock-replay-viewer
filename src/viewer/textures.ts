import * as THREE from 'three';
import type { GLTFLoaderPlugin, GLTFParser } from 'three/addons/loaders/GLTFLoader.js';

import { loadAsset } from './assets.ts';
import { decode, levelsOf } from './blocks.ts';
import type { Job, Picture } from './blocks.ts';

const asked = new Map<number, (picture?: Picture) => void>();
let count = 0;

/** Reads pictures off the page, or is missing where that cannot be done. */
let worker = typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' ? undefined
  : new Worker(new URL('./textureWorker.ts', import.meta.url), { type: 'module' });
if (worker) {
  worker.onmessage = ({ data: { id, picture } }: MessageEvent<{ id: number; picture?: Picture }>) => {
    asked.get(id)!(picture);
    asked.delete(id);
  };
  worker.onerror = () => {
    worker = undefined;
    for (const answer of asked.values()) answer();
    asked.clear();
  };
}

const ask = (file: Blob, color: boolean) => new Promise<Picture | undefined>((answer) => {
  if (!worker) return answer(undefined);
  asked.set(++count, answer);
  worker.postMessage({ id: count, file, color } satisfies Job);
});

/** A texture and its clones, which have the picture in common. */
const users = new WeakMap<THREE.Texture['source'], THREE.Texture[]>();

/** Frees what only the graphics card needs once it has its copy, whichever of the texture's clones it gets that from. */
function releasing(texture: THREE.Texture): THREE.Texture {
  const { source } = texture;
  if (!users.get(source)?.push(texture)) users.set(source, [texture]);
  const release = () => {
    (source.data as Partial<ImageBitmap> | null)?.close?.();
    for (const mipmap of texture.mipmaps as THREE.CompressedTextureMipmap[]) mipmap.data = new Uint8Array();
  };
  texture.onUpdate = release;
  texture.addEventListener('dispose', release);
  texture.clone = () => {
    const { version } = source, clone = releasing(THREE.Texture.prototype.clone.call(texture));
    // three.js would send it all to the graphics card once more.
    source.version = version;
    return Object.assign(clone, { isCompressedTexture: isInBlocks(texture) });
  };
  return texture;
}

const isInBlocks = (texture: THREE.Texture) => !!(texture as Partial<THREE.CompressedTexture>).isCompressedTexture;

function inBlocks(blocks: ArrayBuffer, width: number, height: number) {
  let at = 0;
  const mipmaps = levelsOf(width, height).map((level): THREE.CompressedTextureMipmap => {
    const data = new Uint8Array(blocks, at, level.blocks * 16);
    at += data.byteLength;
    return { data, width: level.width, height: level.height };
  });
  return { image: { width, height }, mipmaps, format: THREE.RGBA_BPTC_Format, isCompressedTexture: true };
}

/** Reads a picture into a texture and its clones, as the game's own kind of blocks where the graphics card knows them. */
async function fill(texture: THREE.Texture, file: Blob) {
  const { width, height, blocks, image } = await ask(file, texture.colorSpace === THREE.SRGBColorSpace) ?? await decode(file);
  const picture = blocks ? inBlocks(blocks, width, height) : { image, mipmaps: [], format: THREE.RGBAFormat, isCompressedTexture: false };
  const sharing = users.get(texture.source)!;
  // All of them first, since each closes the picture that they share.
  for (const each of sharing) each.dispose();
  for (const each of sharing) {
    const generateMipmaps = !blocks && each.minFilter !== THREE.NearestFilter && each.minFilter !== THREE.LinearFilter;
    Object.assign(each, picture, { generateMipmaps, needsUpdate: true });
  }
}

/** `color` tells whether it is for colors, whose smaller sizes are made in linear light. */
function createTexture(color: boolean) {
  const texture = releasing(new THREE.Texture());
  texture.flipY = false;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  if (color) texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Reads a picture into a texture that one renderer can draw, and only once. */
export async function loadTexture(file: Blob, color: boolean) {
  const texture = createTexture(color);
  await fill(texture, file);
  return texture;
}

/** What a texture takes on the graphics card with its smaller sizes. */
export const bytesOf = (texture: THREE.Texture, { width, height } = texture.image as { width: number; height: number }) =>
  width * height * (isInBlocks(texture) ? 4 / 3 : 16 / 3);

type Uses = Record<string, { index?: number } | undefined>;

/** Notes what each texture is for: the names of the places in the materials that refer to it. */
function usesOf(part: Uses, uses = new Map<number, Set<string>>()) {
  for (const [name, value] of Object.entries(part)) {
    if (typeof value !== 'object' || !value) continue;
    if (value.index === undefined) usesOf(value as Uses, uses);
    else if (!uses.get(value.index)?.add(name)) uses.set(value.index, new Set([name]));
  }
  return uses;
}

// Browsers have no digests for pages that come without encryption, where nothing is shared then.
const fingerprint = async (file: Blob) => crypto.subtle ? new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())).join() : Math.random();

/**
 * Has a loader read the pictures of its models with loadTexture(). `colorsOf` lists the textures of a material that hold colors.
 * Models that have a picture in common share its texture, as long as they use it for the same.
 * With `ahead`, models are done before their pictures are, for which there is filled().
 */
export function pictures(colorsOf: (material: any) => ({ index: number } | undefined)[], ahead = false) {
  const shared = new Map<string, { texture: THREE.Texture; file: Blob; filled: Promise<void> }>();
  const plugin = (parser: GLTFParser): GLTFLoaderPlugin => {
    const { json } = parser;
    const colors = new Set(json.materials?.flatMap(colorsOf).map((info?: { index: number }) => info?.index)), uses = usesOf(json.materials ?? []);
    const read = async (url: string, index: number) => {
      // Those that several models have in common are files of their own.
      const file = url.startsWith('game/') ? new Blob([await loadAsset(url)]) : await (await fetch(url)).blob(), color = colors.has(index);
      const key = JSON.stringify([await fingerprint(file), json.samplers?.[json.textures[index].sampler], color, [...uses.get(index) ?? []].sort()]);
      const same = shared.get(key), texture = same ? same.texture.clone() : createTexture(color);
      const filled = same?.filled ?? fill(texture, file);
      if (!same) shared.set(key, { texture, file, filled });
      if (!ahead) await filled;
      return texture;
    };
    return {
      // In place of what three.js has for it.
      name: 'EXT_texture_webp',
      loadTexture(index) {
        const { extensions, source = extensions?.EXT_texture_webp?.source } = json.textures[index];
        const load = (url: string, done: (texture: THREE.Texture) => void, _?: unknown, fail?: (error: unknown) => void) => void read(url, index).then(done, fail);
        return parser.loadTextureImage(index, source, { load } as unknown as THREE.Loader);
      },
    };
  };
  return {
    plugin,
    filled: () => Promise.all([...shared.values()].map(({ filled }) => filled)),
    release() {
      for (const { texture } of shared.values()) for (const each of users.get(texture.source)!) each.dispose();
    },
    /** Reads them all again for a graphics card that has reset. */
    renew() {
      return Promise.allSettled(Array.from(shared.values(), ({ texture, file }) => fill(texture, file)));
    },
    forget: () => shared.clear(),
  };
}
