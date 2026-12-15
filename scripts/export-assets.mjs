// Exports the Deadlock map from a local install to public/game/map.glb with
// Source2Viewer-CLI (https://github.com/ValveResourceFormat/ValveResourceFormat).
//
//   node scripts/export-assets.mjs --game "<Steam>/steamapps/common/Deadlock" --cli <path to Source2Viewer-CLI> [--map dl_midtown] [--heroes]
//
// Textured, the map is several GiB. Instead each surface gets the average color of its
// material's color texture as a vertex color, and the meshes are simplified.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { inflateSync } from 'node:zlib';

import { Document, NodeIO } from '@gltf-transform/core';
import { KHRDracoMeshCompression } from '@gltf-transform/extensions';
import { draco, weld } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { MeshoptSimplifier } from 'meshoptimizer';

const { values: options } = parseArgs({
  options: {
    game: { type: 'string', default: process.env.DEADLOCK_DIR },
    cli: { type: 'string', default: 'Source2Viewer-CLI' },
    map: { type: 'string', default: 'dl_midtown' },
    heroes: { type: 'boolean', default: false },
  },
});

// Heroes reach about ±9,600 x and ±10,400 y on dl_midtown; past that is backdrop.
const KEEP = { x: 11000, y: 12000, zMin: -3000, zMax: 9000 };
// In Source units (inches).
const SIMPLIFY_ERROR = 12;
// Decals, effects, invisible helpers, and the skyline around the map, which hides the action.
const SKIP = /_agg_overlay_|backdrop|cloud|flame|_fx|particle|tools|nodraw|_mt_|skybox|water_/;
const UNKNOWN = [0.25, 0.25, 0.25];
const FOLIAGE_MATERIAL = /leaves|foliage|grass|ivy/;
// Foliage is tinted by painted vertex colors, which the export does not carry.
const FOLIAGE = [0.05, 0.12, 0.03];
// Leaf cards do not simplify; this fraction of them is kept.
const FOLIAGE_KEPT = 0.5;

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!options.game) fail('Pass --game <Deadlock install directory> or set DEADLOCK_DIR.');
const citadel = join(options.game, 'game', 'citadel');
if (!existsSync(citadel)) fail(`Not a Deadlock install: ${citadel} does not exist.`);

const mapPackage = join(citadel, 'maps', `${options.map}.vpk`);
if (!existsSync(mapPackage)) {
  const available = readdirSync(join(citadel, 'maps')).filter((name) => name.endsWith('.vpk'));
  fail(`Map "${options.map}" not found. Available: ${available.join(', ') || 'none'}`);
}
const assetPackage = join(citadel, 'pak01_dir.vpk');
const output = resolve(import.meta.dirname, '..', 'public', 'game');

function runCli(args, { quiet = false } = {}) {
  if (!quiet) console.log(`${options.cli} ${args.join(' ')}`);
  const { status, error, stdout } = spawnSync(options.cli, args, {
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
    maxBuffer: 1 << 30,
  });
  if (error) throw new Error(`Could not run ${options.cli} (${error.message}). Pass its location with --cli <path>.`);
  if (status !== 0) throw new Error(`${options.cli} failed with exit code ${status}.`);
  return stdout;
}

// Color textures are sRGB; vertex colors are linear.
const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** Decodes an 8-bit, non-interlaced PNG, which is what Source2Viewer writes. */
function decodePng(file) {
  let pos = 8, width, height, depth, colorType;
  const idat = [];
  while (pos < file.length) {
    const length = file.readUInt32BE(pos), type = file.toString('latin1', pos + 4, pos + 8);
    const data = file.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') [width, height, depth, colorType] = [data.readUInt32BE(0), data.readUInt32BE(4), data[8], data[9]];
    if (type === 'IDAT') idat.push(data);
    pos += 12 + length;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (depth !== 8 || !channels) return null;
  const raw = inflateSync(Buffer.concat(idat));
  const row = width * channels, data = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)], line = raw.subarray(y * (row + 1) + 1, (y + 1) * (row + 1));
    for (let x = 0; x < row; x++) {
      const a = x >= channels ? data[y * row + x - channels] : 0;
      const b = y ? data[(y - 1) * row + x] : 0;
      const c = x >= channels && y ? data[(y - 1) * row + x - channels] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const predicted = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
      data[y * row + x] = (line[x] + predicted) & 255;
    }
  }
  return { width, height, channels, data };
}

/** The material's average color, linear RGB, and whether it is tinted by vertex colors. */
function materialColor(vmatFile, root, key) {
  const text = readFileSync(vmatFile, 'utf8');
  const vector = (name) => text.match(new RegExp(`"${name}"\\s+"\\[([^\\]]+)\\]"`))?.[1].split(/\s+/).map(Number);
  const texture = text.match(/"TextureColor\w*"\s+"([^"]+\.png)"/)?.[1];
  const tint = vector('g_vColorTint1?') ?? [1, 1, 1];
  const paint = /"F_PAINT_VERTEX_COLORS"\s+"1"/.test(text);
  let rgb = vector('TextureColor\\w*')?.slice(0, 3).map(toLinear);
  const image = texture && existsSync(join(root, texture)) && decodePng(readFileSync(join(root, texture)));
  if (image) {
    // Average over opaque texels only, or leaf cards come out white.
    const cutout = image.channels === 4 && /"F_(ALPHA_TEST|TRANSLUCENT)"\s+"1"/.test(text);
    const step = Math.max(1, Math.floor((image.width * image.height) / 65536));
    const sum = [0, 0, 0];
    let count = 0;
    for (let i = 0; i < image.width * image.height; i += step) {
      if (cutout && image.data[i * 4 + 3] < 128) continue;
      count++;
      for (let k = 0; k < 3; k++) sum[k] += toLinear(image.data[i * image.channels + Math.min(k, image.channels - 1)] / 255);
    }
    if (count) rgb = sum.map((s) => s / count);
  } else if (FOLIAGE_MATERIAL.test(key)) {
    rgb = FOLIAGE;
  }
  return rgb && { rgb: rgb.map((c, k) => c * toLinear(tint[k])), paint };
}

/** World-geometry meshes are named after their material, e.g. n0_lr0_agg_merge_wood_rough_01_layer_4_fragment1. */
const materialKey = (meshName) => meshName.match(/^n\d+_lr\d+_agg_(?:merge|prop)_(.+?)_\d+_fragment\d+$/)?.[1];

const temp = mkdtempSync(join(tmpdir(), 'deadlock-export-'));
try {
  runCli(['--input', mapPackage, '--vpk_filepath', `maps/${options.map}.vmap_c`, '--gltf_export_format', 'gltf', '--output', temp]);
  const gltf = JSON.parse(readFileSync(join(temp, 'maps', `${options.map}.gltf`), 'utf8'));

  // Decompile the materials the map uses, which also writes their textures as PNG.
  const keys = new Set(gltf.meshes.map((mesh) => materialKey(mesh.name)).filter(Boolean));
  const materialRoot = join(temp, 'materials');
  const vmatFiles = new Map();
  const wanted = [];
  for (const line of runCli(['--input', assetPackage, '--vpk_extensions', 'vmat_c', '--vpk_list'], { quiet: true }).split('\n')) {
    const path = line.split(' ')[0];
    const name = basename(path, '.vmat_c');
    if ((keys.has(name) || keys.has(`${name}_layer`)) && !vmatFiles.has(name)) {
      vmatFiles.set(name, join(materialRoot, path.replace(/_c$/, '')));
      wanted.push(path);
    }
  }
  // Batches keep the command line under the Windows limit.
  for (let i = 0; i < wanted.length; i += 100) {
    const batch = wanted.slice(i, i + 100).join(',');
    runCli(['--input', assetPackage, '--vpk_filepath', batch, '--decompile', '--threads', '8', '--output', materialRoot], { quiet: true });
  }
  console.log(`Decompiled ${vmatFiles.size} materials for ${keys.size} material names`);

  const colors = new Map();
  const colorFor = (key) => {
    if (!key) return null;
    if (!colors.has(key)) {
      const file = vmatFiles.get(key) ?? vmatFiles.get(key.replace(/_layer$/, ''));
      colors.set(key, file && existsSync(file) ? materialColor(file, materialRoot, key) : null);
    }
    return colors.get(key);
  };

  const buffers = gltf.buffers.map((buffer) => openSync(join(temp, 'maps', buffer.uri), 'r'));
  const TYPES = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
  const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
  function readAccessor(index) {
    const accessor = gltf.accessors[index];
    const view = gltf.bufferViews[accessor.bufferView];
    const Type = TYPES[accessor.componentType];
    const size = SIZES[accessor.type];
    const stride = (view.byteStride ?? size * Type.BYTES_PER_ELEMENT) / Type.BYTES_PER_ELEMENT;
    const bytes = Buffer.alloc((stride * (accessor.count - 1) + size) * Type.BYTES_PER_ELEMENT);
    readSync(buffers[view.buffer], bytes, 0, bytes.length, (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0));
    const source = new Type(bytes.buffer, bytes.byteOffset, bytes.length / Type.BYTES_PER_ELEMENT);
    const array = new Type(accessor.count * size);
    for (let i = 0; i < accessor.count; i++) for (let k = 0; k < size; k++) array[i * size + k] = source[i * stride + k];
    return { array, size };
  }

  await MeshoptSimplifier.ready;
  const out = { positions: [], colors: [], indices: [], vertexCount: 0 };

  function addPrimitive(meshName, primitive, matrix) {
    if (SKIP.test(meshName)) return;
    const material = colorFor(materialKey(meshName)) ?? { rgb: UNKNOWN, paint: false };
    const { array: source } = readAccessor(primitive.attributes.POSITION);
    const indices = primitive.indices !== undefined
      ? readAccessor(primitive.indices).array
      : Uint32Array.from({ length: source.length / 3 }, (_, i) => i);
    const vertexColors = material.paint && primitive.attributes.COLOR_0 !== undefined ? readAccessor(primitive.attributes.COLOR_0) : null;

    // Weld by position so UV seams do not stop simplification.
    const remap = new Map(), welded = new Map();
    const positions = [], colors = [];
    const local = new Uint32Array(indices.length);
    for (let i = 0; i < indices.length; i++) {
      const v = indices[i];
      let r = remap.get(v);
      if (r === undefined) {
        const [x, y, z] = [source[v * 3], source[v * 3 + 1], source[v * 3 + 2]];
        const world = [0, 1, 2].map((k) => matrix[k] * x + matrix[4 + k] * y + matrix[8 + k] * z + matrix[12 + k]);
        // The exporter writes meters, Y up; replays use inches, Z up.
        const p = [world[2] / 0.0254, world[0] / 0.0254, world[1] / 0.0254];
        const key = p.map((c) => Math.round(c * 4)).join();
        r = welded.get(key);
        if (r === undefined) {
          r = welded.size;
          welded.set(key, r);
          positions.push(...p);
          for (let k = 0; k < 3; k++) {
            const value = vertexColors?.array[v * vertexColors.size + k];
            const tint = value === undefined ? 1 : vertexColors.array instanceof Uint8Array ? toLinear(value / 255) : value;
            colors.push(material.rgb[k] * tint);
          }
        }
        remap.set(v, r);
      }
      local[i] = r;
    }

    const inside = (v) => {
      const [x, y, z] = [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
      return Math.abs(x) <= KEEP.x && Math.abs(y) <= KEEP.y && z > KEEP.zMin && z < KEEP.zMax;
    };
    // Leaf cards are quads, two triangles each, so thin them a quad at a time;
    // stepping by the golden ratio spreads the kept ones evenly for any fraction.
    const thin = FOLIAGE_MATERIAL.test(meshName);
    const kept = [];
    for (let i = 0; i < local.length; i += 3) {
      if (thin && ((Math.floor(i / 6) * 0.618034) % 1) >= FOLIAGE_KEPT) continue;
      if (inside(local[i]) && inside(local[i + 1]) && inside(local[i + 2])) kept.push(local[i], local[i + 1], local[i + 2]);
    }
    if (!kept.length) return;

    const [simplified] = MeshoptSimplifier.simplify(
      Uint32Array.from(kept), Float32Array.from(positions), 3, 0, SIMPLIFY_ERROR, ['ErrorAbsolute', 'Prune'],
    );
    const used = new Map();
    out.indices.push(simplified.map((v) => {
      let r = used.get(v);
      if (r === undefined) {
        used.set(v, (r = used.size));
        out.positions.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
        out.colors.push(colors[v * 3], colors[v * 3 + 1], colors[v * 3 + 2]);
      }
      return r + out.vertexCount;
    }));
    out.vertexCount += used.size;
  }

  const multiply = (a, b) => Array.from({ length: 16 }, (_, i) => {
    const [c, r] = [Math.floor(i / 4), i % 4];
    return a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  });
  function nodeMatrix({ matrix, rotation: [x, y, z, w] = [0, 0, 0, 1], scale: [sx, sy, sz] = [1, 1, 1], translation = [0, 0, 0] }) {
    return matrix ?? [
      (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
      2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
      2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
      ...translation, 1,
    ];
  }
  function visit(index, parent) {
    const node = gltf.nodes[index];
    const matrix = multiply(parent, nodeMatrix(node));
    if (node.mesh !== undefined) {
      const mesh = gltf.meshes[node.mesh];
      for (const primitive of mesh.primitives) addPrimitive(mesh.name, primitive, matrix);
    }
    for (const child of node.children ?? []) visit(child, matrix);
  }
  for (const root of gltf.scenes[0].nodes) visit(root, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  const document = new Document();
  const buffer = document.createBuffer();
  const accessor = (type, array) => document.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const indexArray = new Uint32Array(out.indices.reduce((sum, part) => sum + part.length, 0));
  out.indices.reduce((offset, part) => (indexArray.set(part, offset), offset + part.length), 0);
  const primitive = document.createPrimitive()
    .setAttribute('POSITION', accessor('VEC3', new Float32Array(out.positions)))
    .setAttribute('COLOR_0', accessor('VEC3', new Float32Array(out.colors)))
    .setIndices(accessor('SCALAR', indexArray));
  document.createScene().addChild(document.createNode('map').setMesh(document.createMesh('map').addPrimitive(primitive)));
  document.createExtension(KHRDracoMeshCompression).setRequired(true);
  await document.transform(weld(), draco({ quantizePosition: 16, quantizeColor: 8 }));

  const io = new NodeIO()
    .registerExtensions([KHRDracoMeshCompression])
    .registerDependencies({ 'draco3d.encoder': await draco3d.createEncoderModule() });
  mkdirSync(output, { recursive: true });
  const file = join(output, 'map.glb');
  await io.write(file, document);
  console.log(`Wrote ${file} (${indexArray.length / 3} triangles, ${(statSync(file).size / 2 ** 20).toFixed(1)} MiB)`);

  // TODO: stage 3 hero models. Untested beyond the CLI options parsing.
  if (options.heroes) {
    runCli([
      '--input', assetPackage,
      '--vpk_filepath', 'models/heroes',
      '--vpk_extensions', 'vmdl_c',
      '--gltf_export_format', 'glb',
      '--gltf_export_animations',
      '--gltf_export_materials',
      '--gltf_textures_adapt',
      '--output', join(output, 'heroes'),
    ]);
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
