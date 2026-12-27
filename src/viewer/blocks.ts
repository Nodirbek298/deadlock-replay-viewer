/** Which of the 16 texels of a block, from the lowest bit up, belong to the second line of each way to split it. Laid down by the format. */
export const SPLITS = [
  0xcccc, 0x8888, 0xeeee, 0xecc8, 0xc880, 0xfeec, 0xfec8, 0xec80, 0xc800, 0xffec, 0xfe80, 0xe800, 0xffe8, 0xff00, 0xfff0, 0xf000,
  0xf710, 0x008e, 0x7100, 0x08ce, 0x008c, 0x7310, 0x3100, 0x8cce, 0x088c, 0x3110, 0x6666, 0x366c, 0x17e8, 0x0ff0, 0x718e, 0x399c,
  0xaaaa, 0xf0f0, 0x5a5a, 0x33cc, 0x3c3c, 0x55aa, 0x9696, 0xa55a, 0x73ce, 0x13c8, 0x324c, 0x3bdc, 0x6996, 0xc33c, 0x9966, 0x0660,
  0x0272, 0x04e4, 0x4e40, 0x2720, 0xc936, 0x936c, 0x39c6, 0x639c, 0x9336, 0x9cc6, 0x817e, 0xe718, 0xccf0, 0x0fcc, 0x7744, 0xee22,
];
/** The texel of the second line whose pick is a bit short. */
export const ANCHORS = [
  15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 2, 8, 2, 2, 8, 8, 15, 2, 8, 2, 2, 8, 8, 2, 2,
  15, 15, 6, 8, 2, 8, 15, 15, 2, 8, 2, 2, 2, 15, 15, 6, 6, 2, 6, 8, 15, 15, 2, 2, 15, 15, 15, 15, 15, 2, 2, 15,
];

export interface Job { id: number; file: Blob; color: boolean }
/** With the blocks of all its levels in a row, or as it is. */
export interface Picture { width: number; height: number; blocks?: ArrayBuffer; image?: ImageBitmap }

export async function decode(file: Blob): Promise<Picture & { image: ImageBitmap }> {
  const image = await createImageBitmap(file, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const { width, height } = image;
  return { width, height, image };
}

/** The sizes of a picture and its smaller levels down to a single texel, and the blocks that each takes. */
export const levelsOf = (width: number, height: number) => Array.from({ length: Math.floor(Math.log2(Math.max(width, height))) + 1 }, (_, level) => {
  const [w, h] = [width, height].map((side) => Math.max(1, side >> level));
  return { width: w, height: h, blocks: Math.ceil(w / 4) * Math.ceil(h / 4) };
});
