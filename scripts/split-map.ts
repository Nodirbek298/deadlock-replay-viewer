import draco3d from 'draco3dgltf';

// Share of the map's surface in the first part: the streets and buildings, in under half of the bytes.
const FIRST = 0.85;
// GitHub takes no file over 100 MB, which is 95.4 MiB.
const LARGEST = 95 * 2 ** 20;
// The viewer works out the season from the first part.
const NEEDED_FIRST = /winter_christmas_tree/;

export function readGlb(glb: Buffer) {
  const length = glb.readUInt32LE(12);
  const json = JSON.parse(glb.toString('utf8', 20, 20 + length));
  const bytes = (view: number) => {
    const { byteOffset = 0, byteLength } = json.bufferViews[view];
    return glb.subarray(28 + length + byteOffset, 28 + length + byteOffset + byteLength);
  };
  return { json, bytes };
}

function writeGlb(json: any, chunks: Buffer[]) {
  const body = Buffer.concat(chunks);
  json.buffers = [{ byteLength: body.length }];
  const text = Buffer.from(JSON.stringify(json));
  const head = Buffer.concat([text, Buffer.alloc(-text.length & 3, ' ')]);
  const header = Buffer.alloc(20);
  header.write('glTF');
  [2, 28 + head.length + body.length, head.length, 0x4e4f534a].forEach((value, i) => header.writeUInt32LE(value, 4 + i * 4));
  const chunk = Buffer.alloc(8);
  chunk.writeUInt32LE(body.length);
  chunk.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, head, chunk, body]);
}

/** Copies some of the map's primitives with what they use. The compressed geometry and images stay byte for byte. */
function pick({ json, bytes }: ReturnType<typeof readGlb>, primitives: any[]) {
  const out: any = { ...json, accessors: [], materials: [], textures: [], images: [], bufferViews: [] };
  const chunks: Buffer[] = [];
  let offset = 0;
  const moved = new Map<string, number>();
  const move = (list: string, index: number, copy: (item: any) => any) => {
    const key = list + index;
    if (!moved.has(key)) {
      const item = copy(structuredClone(json[list][index]));
      moved.set(key, out[list].push(item) - 1);
    }
    return moved.get(key)!;
  };
  const view = (index: number) => move('bufferViews', index, (item) => {
    const data = bytes(index);
    const padded = Buffer.concat([data, Buffer.alloc(-data.length & 3)]);
    chunks.push(padded);
    item.byteOffset = offset;
    offset += padded.length;
    return item;
  });
  const image = (index: number) => move('images', index, (item) => ({ ...item, bufferView: view(item.bufferView) }));
  const texture = (index: number) => move('textures', index, (item) => {
    for (const source of [item, ...Object.values<any>(item.extensions ?? {})]) {
      if (source.source !== undefined) source.source = image(source.source);
    }
    return item;
  });
  const retexture = (item: any) => {
    for (const [key, value] of Object.entries<any>(item)) {
      if (!value || typeof value !== 'object') continue;
      if (key.endsWith('Texture')) value.index = texture(value.index);
      else retexture(value);
    }
    return item;
  };
  const accessor = (index: number) => move('accessors', index, (item) => item);
  const copies = primitives.map((primitive) => {
    const copy = structuredClone(primitive);
    copy.indices = accessor(copy.indices);
    for (const name in copy.attributes) copy.attributes[name] = accessor(copy.attributes[name]);
    copy.material = move('materials', copy.material, retexture);
    const draco = copy.extensions.KHR_draco_mesh_compression;
    draco.bufferView = view(draco.bufferView);
    return copy;
  });
  out.meshes = [{ ...json.meshes[0], primitives: copies }];
  return writeGlb(out, chunks);
}

/** Cuts the map in files that together hold exactly its geometry, those with the most surface for their size first. */
export async function splitMap(glb: Buffer) {
  const map = readGlb(glb);
  const { json, bytes } = map;
  const decoder = await draco3d.createDecoderModule();
  const reader = new decoder.Decoder();
  const surface = (primitive: any) => {
    const { bufferView, attributes } = primitive.extensions.KHR_draco_mesh_compression;
    const data = bytes(bufferView);
    const buffer = new decoder.DecoderBuffer();
    buffer.Init(new Int8Array(data.buffer, data.byteOffset, data.length), data.length);
    const mesh = new decoder.Mesh();
    reader.DecodeBufferToMesh(buffer, mesh);
    const faces = mesh.num_faces(), points = mesh.num_points();
    const memory = decoder._malloc(12 * Math.max(faces, points));
    reader.GetTrianglesUInt32Array(mesh, 12 * faces, memory);
    const index = new Uint32Array(decoder.HEAPU8.buffer, memory, 3 * faces).slice();
    reader.GetAttributeDataArrayForAllPoints(mesh, reader.GetAttributeByUniqueId(mesh, attributes.POSITION), decoder.DT_FLOAT32, 12 * points, memory);
    const p = new Float32Array(decoder.HEAPU8.buffer, memory, 3 * points).slice();
    for (const item of [mesh, buffer]) decoder.destroy(item);
    decoder._free(memory);
    let area = 0;
    for (let i = 0; i < index.length; i += 3) {
      const [a, b, c] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3];
      const [ux, uy, uz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
      const [vx, vy, vz] = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
      area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    }
    return { primitive, area, value: area / data.length, needed: NEEDED_FIRST.test(json.materials[primitive.material].name) };
  };
  const pieces = json.meshes[0].primitives.map(surface).sort((a: any, b: any) => b.needed - a.needed || b.value - a.value);
  const total = pieces.reduce((sum: number, { area }: any) => sum + area, 0);
  let covered = 0;
  const count = pieces.findIndex(({ area }: any) => (covered += area) >= FIRST * total) + 1;
  const files = (part: any[]): Buffer[] => {
    if (!part.length) return [];
    const file = pick(map, part.map(({ primitive }) => primitive));
    if (file.length <= LARGEST || part.length === 1) return [file];
    const half = Math.ceil(part.length / 2);
    return [part.slice(0, half), part.slice(half)].flatMap(files);
  };
  return [pieces.slice(0, count), pieces.slice(count)].flatMap(files);
}
