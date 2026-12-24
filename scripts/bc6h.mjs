// Decodes unsigned BC6H, the format of the game's baked light.

// Per mode: endpoint bits, delta bits (0 when the endpoints are absolute), and where each header bit goes.
// Fields are named by channel and endpoint (w, x, y, z), and listed from the block's low bit. d is the partition.
const layout = (text) => text.split(' ').flatMap((part) => {
  const [, field, from, to] = part.match(/^(\w\w?)(?:\[(\d+)(?::(\d+))?\])$/);
  const [high, low] = [Number(from), Number(to ?? from)];
  return Array.from({ length: Math.abs(high - low) + 1 }, (_, i) => ['rgb'.indexOf(field[0]) * 4 + 'wxyz'.indexOf(field[1]), low + i * Math.sign(high - low)]);
});
const TWO = 'd[4:0]';
const FORMATS = new Map([
  [0x00, [10, [5, 5, 5], layout(`gy[4] by[4] bz[4] rw[9:0] gw[9:0] bw[9:0] rx[4:0] gz[4] gy[3:0] gx[4:0] bz[0] gz[3:0] bx[4:0] bz[1] by[3:0] ry[4:0] bz[2] rz[4:0] bz[3] ${TWO}`)]],
  [0x01, [7, [6, 6, 6], layout(`gy[5] gz[4] gz[5] rw[6:0] bz[0] bz[1] by[4] gw[6:0] by[5] bz[2] gy[4] bw[6:0] bz[3] bz[5] bz[4] rx[5:0] gy[3:0] gx[5:0] gz[3:0] bx[5:0] by[3:0] ry[5:0] rz[5:0] ${TWO}`)]],
  [0x02, [11, [5, 4, 4], layout(`rw[9:0] gw[9:0] bw[9:0] rx[4:0] rw[10] gy[3:0] gx[3:0] gw[10] bz[0] gz[3:0] bx[3:0] bw[10] bz[1] by[3:0] ry[4:0] bz[2] rz[4:0] bz[3] ${TWO}`)]],
  [0x06, [11, [4, 5, 4], layout(`rw[9:0] gw[9:0] bw[9:0] rx[3:0] rw[10] gz[4] gy[3:0] gx[4:0] gw[10] gz[3:0] bx[3:0] bw[10] bz[1] by[3:0] ry[3:0] bz[0] bz[2] rz[3:0] gy[4] bz[3] ${TWO}`)]],
  [0x0a, [11, [4, 4, 5], layout(`rw[9:0] gw[9:0] bw[9:0] rx[3:0] rw[10] by[4] gy[3:0] gx[3:0] gw[10] bz[0] gz[3:0] bx[4:0] bw[10] by[3:0] ry[3:0] bz[1] bz[2] rz[3:0] bz[4] bz[3] ${TWO}`)]],
  [0x0e, [9, [5, 5, 5], layout(`rw[8:0] by[4] gw[8:0] gy[4] bw[8:0] bz[4] rx[4:0] gz[4] gy[3:0] gx[4:0] bz[0] gz[3:0] bx[4:0] bz[1] by[3:0] ry[4:0] bz[2] rz[4:0] bz[3] ${TWO}`)]],
  [0x12, [8, [6, 5, 5], layout(`rw[7:0] gz[4] by[4] gw[7:0] bz[2] gy[4] bw[7:0] bz[3] bz[4] rx[5:0] gy[3:0] gx[4:0] bz[0] gz[3:0] bx[4:0] bz[1] by[3:0] ry[5:0] rz[5:0] ${TWO}`)]],
  [0x16, [8, [5, 6, 5], layout(`rw[7:0] bz[0] by[4] gw[7:0] gy[5] gy[4] bw[7:0] gz[5] bz[4] rx[4:0] gz[4] gy[3:0] gx[5:0] gz[3:0] bx[4:0] bz[1] by[3:0] ry[4:0] bz[2] rz[4:0] bz[3] ${TWO}`)]],
  [0x1a, [8, [5, 5, 6], layout(`rw[7:0] bz[1] by[4] gw[7:0] by[5] gy[4] bw[7:0] bz[5] bz[4] rx[4:0] gz[4] gy[3:0] gx[4:0] bz[0] gz[3:0] bx[5:0] by[3:0] ry[4:0] bz[2] rz[4:0] bz[3] ${TWO}`)]],
  [0x1e, [6, [0, 0, 0], layout(`rw[5:0] gz[4] bz[0] bz[1] by[4] gw[5:0] gy[5] by[5] bz[2] gy[4] bw[5:0] gz[5] bz[3] bz[5] bz[4] rx[5:0] gy[3:0] gx[5:0] gz[3:0] bx[5:0] by[3:0] ry[5:0] rz[5:0] ${TWO}`)]],
  [0x03, [10, [0, 0, 0], layout('rw[9:0] gw[9:0] bw[9:0] rx[9:0] gx[9:0] bx[9:0]')]],
  [0x07, [11, [9, 9, 9], layout('rw[9:0] gw[9:0] bw[9:0] rx[8:0] rw[10] gx[8:0] gw[10] bx[8:0] bw[10]')]],
  [0x0b, [12, [8, 8, 8], layout('rw[9:0] gw[9:0] bw[9:0] rx[7:0] rw[10:11] gx[7:0] gw[10:11] bx[7:0] bw[10:11]')]],
  [0x0f, [16, [4, 4, 4], layout('rw[9:0] gw[9:0] bw[9:0] rx[3:0] rw[10:15] gx[3:0] gw[10:15] bx[3:0] bw[10:15]')]],
]);

// Which of the two endpoint pairs each texel of a block uses, a bit per texel.
const PARTITIONS = [
  0xcccc, 0x8888, 0xeeee, 0xecc8, 0xc880, 0xfeec, 0xfec8, 0xec80, 0xc800, 0xffec, 0xfe80, 0xe800, 0xffe8, 0xff00, 0xfff0, 0xf000,
  0xf710, 0x008e, 0x7100, 0x08ce, 0x008c, 0x7310, 0x3100, 0x8cce, 0x088c, 0x3110, 0x6666, 0x366c, 0x17e8, 0x0ff0, 0x718e, 0x399c,
];
// The texel of the second pair whose index is stored without its top bit.
const ANCHORS = [15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 2, 8, 2, 2, 8, 8, 15, 2, 8, 2, 2, 8, 8, 2, 2];
const WEIGHTS = { 3: [0, 9, 18, 27, 37, 46, 55, 64], 4: [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64] };

const HALF = Float32Array.from({ length: 0x7c00 }, (_, h) => (h >> 10 ? 2 ** ((h >> 10) - 15) * (1 + (h & 1023) / 1024) : (h / 1024) * 2 ** -14));

function decodeBlock(bytes, offset, texels) {
  let at = 0;
  const bit = () => (bytes[offset + (at >> 3)] >> (at++ & 7)) & 1;
  const read = (count) => {
    let value = 0;
    for (let i = 0; i < count; i++) value |= bit() << i;
    return value;
  };
  let mode = read(2);
  if (mode > 1) mode |= read(3) << 2;
  const format = FORMATS.get(mode);
  if (!format) return texels.fill(0);
  const [bits, deltas, fields] = format;
  const ends = new Int32Array(12);
  let partition = 0;
  for (const [field, k] of fields) {
    if (field < 0) partition |= bit() << k;
    else ends[field] |= bit() << k;
  }
  const pairs = fields.at(-1)[0] < 0 ? 2 : 1;
  for (let c = 0; c < 3; c++) {
    for (let e = 0; e < pairs * 2; e++) {
      let value = ends[c * 4 + e];
      if (e && deltas[c]) value = (ends[c * 4] + ((value << (32 - deltas[c])) >> (32 - deltas[c]))) & ((1 << bits) - 1);
      if (e || !deltas[c]) ends[c * 4 + e] = value;
    }
    for (let e = 0; e < pairs * 2; e++) {
      const value = ends[c * 4 + e];
      if (bits < 15 && value) ends[c * 4 + e] = value === (1 << bits) - 1 ? 0xffff : ((value << 16) + 0x8000) >> bits;
    }
  }
  const size = pairs === 2 ? 3 : 4;
  for (let i = 0; i < 16; i++) {
    const second = pairs === 2 ? (PARTITIONS[partition] >> i) & 1 : 0;
    const weight = WEIGHTS[size][read(i === 0 || (second && i === ANCHORS[partition]) ? size - 1 : size)];
    for (let c = 0; c < 3; c++) {
      const [a, b] = [ends[c * 4 + second * 2], ends[c * 4 + second * 2 + 1]];
      texels[i * 3 + c] = HALF[Math.min(0x7bff, (((a * (64 - weight) + b * weight + 32) >> 6) * 31) >> 6)];
    }
  }
}

/** The RGB texels of one width by height slice of blocks starting at `offset`. */
export function decodeSlice(bytes, offset, width, height) {
  const out = new Float32Array(width * height * 3);
  const texels = new Float32Array(48);
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4, offset += 16) {
      decodeBlock(bytes, offset, texels);
      for (let i = 0; i < 16; i++) out.set(texels.subarray(i * 3, i * 3 + 3), ((y + (i >> 2)) * width + x + (i & 3)) * 3);
    }
  }
  return out;
}
