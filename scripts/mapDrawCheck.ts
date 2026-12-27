import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createMapCells } from '../src/viewer/mapCells.ts';
import { createMapDraw } from '../src/viewer/mapDraw.ts';

/** After its first frame the map is drawn in one go: the same triangles, each with its own values and textures. */
export function checkMapDraw() {
  const bound: unknown[] = [], calls: unknown[] = [], sent: Record<string, unknown> = {};
  const gl = {
    TRIANGLES: 4, SAMPLER_2D: 35678, SAMPLER_CUBE: 35680, TEXTURE_2D: 3553, TEXTURE_CUBE_MAP: 34067, TEXTURE0: 0, VERTEX_ARRAY_BINDING: 1,
    getParameter: () => 'vertices', bindVertexArray() {}, uniform1i: (at: string, unit: number) => { sent[at] = unit; },
    drawElements: (_: number, count: number, __: number, offset: number) => calls.push([sent.tone, bound[sent.map as number], count, offset / 2]),
  };
  const uniform = (id: string, type = 0) => ({ id, type, addr: id, cache: [], setValue: (_: unknown, value: unknown) => { sent[id] = value; } });
  const seq = [uniform('map', gl.SAMPLER_2D), uniform('sky', gl.SAMPLER_CUBE), uniform('tone'), uniform('fogNear')];
  const currentProgram = { program: {}, getUniforms: () => ({ seq, map: Object.fromEntries(seq.map((each) => [each.id, each])) }) };
  const held = new Map<object, object>();
  const renderer = {
    getContext: () => gl, extensions: { get: () => null }, properties: { get: (key: object) => held.get(key) },
    state: { useProgram() {}, setMaterial() {}, bindTexture: (_: number, texture: unknown, unit: number) => { bound[unit] = texture; } },
  };
  const texture = (name: string) => {
    const made = new THREE.Texture();
    held.set(made, { __webglTexture: name, __version: 0 });
    return made;
  };

  const cells = createMapCells(), drawn = createMapDraw(), sky = texture('sky');
  // A triangle ahead of the camera, 1100 more behind it, and one far ahead.
  const position = new THREE.Float32BufferAttribute([500, -20000, 9000].flatMap((x) => [x, 0, 0, x, 10, 0, x, 0, 10]), 3);
  const index = [0, 1, 2, ...Array.from({ length: 1100 }, () => [3, 4, 5]).flat(), 6, 7, 8];
  const meshes = ['brick', 'glass', 'wood', 'unread'].map((name, i) => {
    const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', position).setIndex(index),
      new THREE.MeshStandardMaterial({ transparent: name === 'glass' }));
    held.set(mesh.material, { currentProgram, uniforms: { map: { value: name === 'unread' ? null : texture(name) }, sky: { value: sky }, tone: { value: i } } });
    drawn.add(cells.add(mesh)!);
    return mesh;
  });
  const camera = new THREE.PerspectiveCamera(60, 1, 4, 27000);
  camera.lookAt(1, 0, 0);
  camera.updateMatrixWorld();
  const scene = Object.assign(new THREE.Scene(), { fog: new THREE.Fog(0, 5, 6) });
  const frame = () => {
    calls.length = 0;
    cells.cull(camera, new THREE.Matrix4());
    drawn.object.onBeforeRender(renderer as never, scene, camera, null!, null!, null!);
    return calls.slice();
  };
  assert.deepEqual(frame(), [], 'three.js draws it first');
  for (const mesh of meshes) mesh.onAfterRender(renderer as never, scene, camera, null!, null!, null!);
  const whole = frame();
  assert.deepEqual(meshes.map(({ visible }) => visible), [false, true, false, true], 'what is see-through or lacks a texture is left to three.js');
  assert.equal(sent.fogNear, 5);
  assert.deepEqual([...new Set(whole.map((call) => (call as unknown[]).slice(0, 2).join()))], ['0,brick', '2,wood']);
  const total = whole.reduce<number>((sum, call) => sum + (call as number[])[2], 0);
  assert.equal(total, 12, 'and only what is in view');
  camera.lookAt(-1, 0, 0);
  camera.updateMatrixWorld();
  assert.deepEqual(frame().map((call) => (call as unknown[]).slice(0, 3)), [[0, 'brick', 3300], [2, 'wood', 3300]]);
}
