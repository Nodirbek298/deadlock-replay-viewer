import { ANCHORS, decode, levelsOf, SPLITS } from './blocks.ts';
import type { Job, Picture } from './blocks.ts';

/**
 * Keeps pictures the way the game does, in blocks of 4 by 4 texels that the graphics card reads as they are (BC7).
 * That takes a quarter of the memory, and drawing the blocks here keeps the work off the page.
 */

const COLUMNS = 1024;
/** Mean square of what a picture may lose, in steps of 1 / 255: 40 dB. */
const WORST = 6.5;

const VERTEX = `#version 300 es
  void main() { gl_Position = vec4(gl_VertexID == 1 ? 3 : -1, gl_VertexID == 2 ? 3 : -1, 0, 1); }`;

// Each pixel is a block, one level of the picture after another. It tries the ways the format has of drawing one
// and keeps the nearest: all texels along one line between two colors, along one line for each half, or three
// channels along one line and the fourth on its own.
const FRAGMENT = `#version 300 es
  precision highp float;
  precision highp int;
  precision highp sampler2D;
  uniform sampler2D image;
  /** Whether its texels come as linear light. */
  uniform bool color;
  /** Always 16. With a number in its place, loops over the texels are unrolled, which takes seconds to compile. */
  uniform int count;
  layout(location = 0) out uvec4 block;
  /** Mean square of what is lost, in steps of 1 / 255. */
  layout(location = 1) out float loss;

  const int SPLITS[64] = int[64](${SPLITS.join()});
  const int ANCHORS[64] = int[64](${ANCHORS.join()});
  const int ALL = 65535;

  vec4 plain[16], texels[16];
  bool solid;

  struct Line { float error; ivec4 from, to; uvec2 picks; };

  mat4 spreadOf(int mask, vec4 on, out vec4 mean) {
    mean = vec4(0.0);
    float members = 0.0;
    for (int i = 0; i < count; i++) if ((mask >> i & 1) == 1) { mean += texels[i]; members++; }
    mean /= max(members, 1.0);
    mat4 spread = mat4(0.0);
    for (int i = 0; i < count; i++) if ((mask >> i & 1) == 1) { vec4 d = (texels[i] - mean) * on; spread += outerProduct(d, d); }
    return spread;
  }

  /** The direction in which the texels differ most. */
  vec4 axisOf(mat4 spread) {
    vec4 way = spread[0];
    float most = spread[0][0];
    if (spread[1][1] > most) { way = spread[1]; most = spread[1][1]; }
    if (spread[2][2] > most) { way = spread[2]; most = spread[2][2]; }
    if (spread[3][3] > most) { way = spread[3]; most = spread[3][3]; }
    if (most < 1e-3) return vec4(0.0);
    for (int i = 0; i < 6; i++) {
      way = spread * way;
      vec4 size = abs(way);
      way /= max(max(size.x, size.y), max(max(size.z, size.w), 1e-9));
    }
    return normalize(way);
  }

  vec4 shown(ivec4 value, int bits) { return vec4((value << (8 - bits)) | (value >> (2 * bits - 8))); }
  /** With "low" as the lowest bit, or any if that is below 0. */
  ivec4 rounded(vec4 value, int bits, int low) {
    float top = float((1 << bits) - 1);
    value *= top / 255.0;
    if (low < 0) return ivec4(clamp(floor(value + 0.5), 0.0, top));
    float odd = float(low);
    return ivec4(clamp(2.0 * floor((value - odd) * 0.5 + 0.5) + odd, odd, top - 1.0 + odd));
  }
  // What is black or see-through all over must stay just that.
  float distanceOf(vec4 d, vec4 value, vec4 on) { d *= on * (1.0 + 3.0 * vec4(equal(value, vec4(0.0)))); return dot(d, d); }

  /** Lowest bits of the ends of a line: of any kind, one for each, or one for both. */
  const int FREE = 0, EACH = 1, SHARED = 2;

  Line fit(int mask, vec4 on, int bits, int lows, int steps) {
    vec4 mean;
    vec4 way = axisOf(spreadOf(mask, on, mean));
    float low = 0.0, high = 0.0;
    for (int i = 0; i < count; i++) if ((mask >> i & 1) == 1) {
      float at = dot((texels[i] - mean) * on, way);
      low = min(low, at);
      high = max(high, at);
    }
    vec4 from = clamp(mean + way * low, 0.0, 255.0), to = clamp(mean + way * high, 0.0, 255.0);
    Line best = Line(1e9, ivec4(0), ivec4(0), uvec2(0u));
    for (int pass = 0; pass < count - 13; pass++) {
      Line line = Line(0.0, rounded(from, bits, -1), rounded(to, bits, -1), uvec2(0u));
      if (lows != FREE) {
        ivec4 even = rounded(from, bits, 0), odd = rounded(from, bits, 1), even2 = rounded(to, bits, 0), odd2 = rounded(to, bits, 1);
        float a = distanceOf(shown(odd, bits) - from, from, on) - distanceOf(shown(even, bits) - from, from, on);
        float b = distanceOf(shown(odd2, bits) - to, to, on) - distanceOf(shown(even2, bits) - to, to, on);
        if (lows == SHARED) a = b = a + b;
        if (solid && on.a > 0.0) a = b = -1.0;
        line.from = a < 0.0 ? odd : even;
        line.to = b < 0.0 ? odd2 : even2;
      }
      vec4 start = shown(line.from, bits), end = shown(line.to, bits), along = (end - start) * on;
      float size = dot(along, along);
      // Sums for the ends that would suit these picks best.
      vec3 shares = vec3(0.0);
      vec4 starts = vec4(0.0), ends = vec4(0.0);
      for (int i = 0; i < count; i++) if ((mask >> i & 1) == 1) {
        vec4 texel = texels[i];
        int pick = size > 0.0 ? int(clamp(floor(dot((texel - start) * on, along) / size * float(steps) + 0.5), 0.0, float(steps))) : 0;
        float share = float((64 * pick + steps / 2) / steps);
        line.error += distanceOf(floor(((64.0 - share) * start + share * end + 32.0) / 64.0) - texel, texel, on);
        if (i < 8) line.picks.x |= uint(pick) << (4 * i);
        else line.picks.y |= uint(pick) << (4 * i - 32);
        share /= 64.0;
        shares += vec3((1.0 - share) * (1.0 - share), share * (1.0 - share), share * share);
        starts += (1.0 - share) * texel;
        ends += share * texel;
      }
      if (line.error < best.error) best = line;
      float parts = shares.x * shares.z - shares.y * shares.y;
      if (line.error == 0.0 || parts < 1e-4) break;
      from = clamp((shares.z * starts - shares.y * ends) / parts, 0.0, 255.0);
      to = clamp((shares.x * ends - shares.y * starts) / parts, 0.0, 255.0);
    }
    return best;
  }

  /** The split whose halves are nearest to a line each. */
  int splitOf() {
    vec4 mean;
    vec4 on = vec4(1.0);
    mat4 all = spreadOf(ALL, on, mean);
    int best = 0;
    float least = 1e9;
    for (int split = 0; split < 64; split++) {
      vec4 sum = vec4(0.0);
      mat4 spread = mat4(0.0);
      float members = 0.0;
      for (int i = 0; i < count; i++) if ((SPLITS[split] >> i & 1) == 1) {
        vec4 d = texels[i] - mean;
        sum += d;
        spread += outerProduct(d, d);
        members++;
      }
      mat4 off = outerProduct(sum, sum);
      mat4 first = all - spread - off / (16.0 - members), second = spread - off / members;
      vec4 way = axisOf(first), way2 = axisOf(second);
      float left = first[0][0] + first[1][1] + first[2][2] + first[3][3] - dot(way, first * way)
        + second[0][0] + second[1][1] + second[2][2] + second[3][3] - dot(way2, second * way2);
      if (left < least) { least = left; best = split; }
    }
    return best;
  }

  vec4 turned(vec4 texel, int turn) {
    return turn == 1 ? texel.agbr : turn == 2 ? texel.rabg : turn == 3 ? texel.rgab : texel;
  }

  uint words[4];
  int written;
  void put(int value, int count) {
    int word = written >> 5, shift = written & 31;
    words[word] |= uint(value) << shift;
    if (shift + count > 32) words[word + 1] |= uint(value) >> (32 - shift);
    written += count;
  }
  int pickOf(uvec2 picks, int i) { return int((i < 8 ? picks.x >> (4 * i) : picks.y >> (4 * i - 32)) & 15u); }

  /** The first pick of a line leaves out its highest bit, so that must be 0. */
  Line anchored(Line line, int anchor, int steps) {
    if (2 * pickOf(line.picks, anchor) <= steps) return line;
    return Line(line.error, line.to, line.from, line.picks ^ (uint(steps) * 0x11111111u));
  }

  void main() {
    int index = int(gl_FragCoord.y) * ${COLUMNS} + int(gl_FragCoord.x), level = 0;
    ivec2 size = textureSize(image, 0), blocks = (size + 3) / 4;
    for (; index >= blocks.x * blocks.y && level < 16; level++) {
      index -= blocks.x * blocks.y;
      size = max(size / 2, 1);
      blocks = (size + 3) / 4;
    }
    block = uvec4(0u);
    loss = 0.0;
    if (level > 15) return;
    ivec2 corner = 4 * ivec2(index % blocks.x, index / blocks.x);
    solid = true;
    for (int i = 0; i < count; i++) {
      vec4 texel = texelFetch(image, min(corner + ivec2(i & 3, i >> 2), size - 1), level);
      if (color) texel.rgb = mix(12.92 * texel.rgb, 1.055 * pow(texel.rgb, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, texel.rgb));
      texels[i] = plain[i] = floor(texel * 255.0 + 0.5);
      if (texels[i].a < 255.0) solid = false;
    }

    int split = splitOf(), mode = 6, turn = 0, wide = 0;
    Line one, two;
    float least = 1e9;
    for (int way = 0; way < 8 && least > 0.0; way++) {
      int newMode = way == 0 ? 6 : way < 5 ? 5 : solid ? way == 5 ? 1 : 3 : way == 5 ? 7 : 4;
      int newTurn = way < 4 ? way : 0, newWide = way == 7 ? 1 : 0;
      if (solid && (way == 4 || way == 7)) continue;
      bool apart = newMode == 4 || newMode == 5, halves = !apart && newMode != 6;
      for (int i = 0; i < count; i++) texels[i] = turned(plain[i], newTurn);
      int bits = newMode == 7 ? 6 : newMode == 1 ? 7 : 8, lows = apart ? FREE : newMode == 1 ? SHARED : EACH, steps = newMode == 6 ? 15 : newMode == 1 ? 7 : 3;
      Line first, second;
      for (int i = 0; i < 2; i++) {
        if (newMode == 6 && i == 1) { second = Line(0.0, ivec4(0), ivec4(0), uvec2(0u)); break; }
        if (apart) {
          bits = newMode == 5 ? 7 + i : 5 + i;
          steps = newMode == 4 && i != newWide ? 7 : 3;
        }
        Line line = fit(halves ? i == 0 ? ALL - SPLITS[split] : SPLITS[split] : ALL,
          apart && i == 1 ? vec4(0.0, 0.0, 0.0, 1.0) : apart || newMode < 4 ? vec4(1.0, 1.0, 1.0, 0.0) : vec4(1.0), bits, lows, steps);
        if (i == 0) first = line;
        else second = line;
      }
      if (first.error + second.error < least) {
        least = first.error + second.error;
        mode = newMode;
        turn = newTurn;
        wide = newWide;
        one = first;
        two = second;
      }
    }

    // Its layout is that of the format: the mode, the ends channel by channel, their lowest bits, the picks.
    for (int i = 0; i < 4; i++) words[i] = 0u;
    written = 0;
    put(1 << mode, mode + 1);
    bool apart = mode == 4 || mode == 5, halves = !apart && mode != 6;
    int anchor = halves ? ANCHORS[split] : 0;
    int steps = mode == 6 ? 15 : mode == 1 || mode == 4 && wide == 1 ? 7 : 3, steps2 = mode == 4 ? 10 - steps : steps;
    one = anchored(one, 0, steps);
    two = anchored(two, anchor, steps2);
    if (halves) put(split, 6);
    if (apart) put(turn, 2);
    if (mode == 4) put(wide, 1);
    int bits = mode == 6 || mode == 3 || mode == 5 ? 7 : mode == 1 ? 6 : 5;
    for (int channel = 0; channel < (mode < 4 || apart ? 3 : 4); channel++) {
      put(one.from[channel] >> (apart ? 0 : 1), bits);
      put(one.to[channel] >> (apart ? 0 : 1), bits);
      if (!halves) continue;
      put(two.from[channel] >> 1, bits);
      put(two.to[channel] >> 1, bits);
    }
    if (!apart) {
      put(one.from.r & 1, 1);
      if (mode != 1) put(one.to.r & 1, 1);
      if (halves) put(two.from.r & 1, 1);
      if (halves && mode != 1) put(two.to.r & 1, 1);
    }
    if (apart) {
      put(two.from.a, bits + 1);
      put(two.to.a, bits + 1);
      // The short picks come first.
      for (int i = 0; i < count; i++) put(pickOf(wide == 1 ? two.picks : one.picks, i), i == 0 ? 1 : 2);
      for (int i = 0; i < count; i++) put(pickOf(wide == 1 ? one.picks : two.picks, i), (mode == 4 ? 3 : 2) - (i == 0 ? 1 : 0));
    } else for (int i = 0; i < count; i++) {
      put(pickOf(halves && (SPLITS[split] >> i & 1) == 1 ? two.picks : one.picks, i), (steps == 15 ? 4 : steps == 7 ? 3 : 2) - (i == 0 || i == anchor ? 1 : 0));
    }
    block = uvec4(words[0], words[1], words[2], words[3]);
    loss = min(least / 48.0, 6e4);
  }`;

function createEncoder() {
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2', { alpha: false, antialias: false, depth: false });
  if (!gl?.getExtension('EXT_texture_compression_bptc') || !gl.getExtension('EXT_color_buffer_float')) return;
  const program = gl.createProgram();
  for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('Without small textures:', gl.getProgramInfoLog(program), ...gl.getAttachedShaders(program)!.map((shader) => gl.getShaderInfoLog(shader)));
    return;
  }
  gl.useProgram(program);
  const color = gl.getUniformLocation(program, 'color');
  gl.uniform1i(gl.getUniformLocation(program, 'count'), 16);
  const frame = gl.createFramebuffer(), least = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);

  const surface = (format: number, width: number, height: number, levels = 1) => {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, levels, format, width, height);
    return texture;
  };
  /** Copies pixels to where they can be read without holding everything up until they are drawn. */
  const copy = (width: number, height: number, format: number, type: number) => {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, width * height * 16, gl.STREAM_READ);
    gl.readPixels(0, 0, width, height, format, type, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    return <T extends ArrayBufferView>(out: T) => {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.deleteBuffer(buffer);
      return out;
    };
  };

  /** The blocks of all levels of a picture in a row, unless they lose too much of it or the graphics card has reset. */
  const encode = async ({ width, height, image }: Awaited<ReturnType<typeof decode>>, isColor: boolean) => {
    const levels = levelsOf(width, height), count = levels.reduce((sum, { blocks }) => sum + blocks, 0);
    const rows = Math.ceil(count / COLUMNS), smallest = levelsOf(COLUMNS, rows).length - 1;
    const blocks = surface(gl.RGBA32UI, COLUMNS, rows), losses = surface(gl.R16F, COLUMNS, rows, smallest + 1);
    const texture = surface(isColor ? gl.SRGB8_ALPHA8 : gl.RGBA8, width, height, levels.length);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
    image.close();
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, blocks, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, losses, 0);
    gl.uniform1i(color, Number(isColor));
    gl.viewport(0, 0, COLUMNS, rows);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const readBlocks = copy(COLUMNS, rows, gl.RGBA_INTEGER, gl.UNSIGNED_INT);
    // Its smallest level is the mean.
    gl.bindTexture(gl.TEXTURE_2D, losses);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, least);
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, losses, smallest);
    const readLoss = copy(1, 1, gl.RGBA, gl.FLOAT);
    const drawn = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!;
    gl.flush();
    for (const done of [texture, blocks, losses]) gl.deleteTexture(done);
    while (gl.getSyncParameter(drawn, gl.SYNC_STATUS) === gl.UNSIGNALED) await new Promise((resolve) => setTimeout(resolve, 1));
    gl.deleteSync(drawn);
    const [loss] = readLoss(new Float32Array(4)), { buffer } = readBlocks(new Uint8Array(rows * COLUMNS * 16));
    return gl.isContextLost() || loss > WORST ? undefined : buffer;
  };
  return { encode, isLost: () => gl.isContextLost() };
}

/** How many pictures the graphics card is given at once, which draws the page in between. */
const LANES = 4;
/** How many more are decoded meanwhile. */
const AHEAD = 12;
/** Pictures of fewer texels are kept as they are. Tables of numbers are among them, and they take no memory to speak of. */
const SMALL = 256 * 256;

const jobs: (Job & { picture?: ReturnType<typeof decode> })[] = [];
let lanes = 0;
let encoder: ReturnType<typeof createEncoder>;

async function read({ file, color, picture: decoded = decode(file) }: typeof jobs[number]): Promise<Picture> {
  for (const next of jobs.slice(0, AHEAD)) next.picture ??= decode(next.file);
  const picture = await decoded, { width, height } = picture;
  if (encoder?.isLost()) encoder = createEncoder();
  if (!encoder || width % 4 || height % 4 || width * height < SMALL) return picture;
  const blocks = await encoder.encode(picture, color);
  return blocks ? { width, height, blocks } : decode(file);
}

async function work() {
  lanes++;
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { id } = job;
    try {
      const picture = await read(job);
      self.postMessage({ id, picture }, { transfer: [picture.blocks ?? picture.image!] });
    } catch {
      self.postMessage({ id });
    }
  }
  lanes--;
}

encoder = createEncoder();
self.onmessage = ({ data }: MessageEvent<Job>) => {
  jobs.push(data);
  if (lanes < LANES) work();
};
