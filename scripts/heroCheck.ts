import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import * as THREE from 'three';

import bodies from '../src/replay/bodies.json' with { type: 'json' };
import { recipeSizes } from '../src/replay/recipe.ts';
import type { HeroPose } from '../src/replay/timeline.ts';
import { readLibrary } from '../src/animation/library.ts';
import { createEquipment } from '../src/viewer/equipment.ts';
import { heroLayers, heroUniforms } from '../src/viewer/heroShading.ts';
import { thin } from '../src/viewer/lighting.ts';
import { readGlb } from './split-map.ts';

const folder = new URL('../public/game/heroes/', import.meta.url);

/** The names of the parts of an exported hero that show for a mesh group mask. */
async function partsOf(file: string) {
  const { json } = readGlb(await readFile(new URL(file, folder)));
  const model = new THREE.Group();
  model.userData = json.scenes[0].extras;
  for (const { name, extras } of json.meshes) {
    const part = new THREE.Mesh();
    part.name = name.slice(name.indexOf('.') + 1);
    part.userData = extras;
    model.add(part);
  }
  const equip = createEquipment(model);
  return (meshMask?: bigint) => {
    equip({ meshMask } as HeroPose);
    return model.children.filter((part) => part.visible).map((part) => part.name);
  };
}

export async function checkHeroes() {
  const seen = new Map<string, string>();
  for (const file of await readdir(folder)) {
    const { json } = readGlb(await readFile(new URL(file, folder)));
    const parts = json.meshes.map((mesh: { name: string }) => mesh.name).join();
    assert.ok(!seen.has(parts), `${file} repeats ${seen.get(parts)}`);
    seen.set(parts, file);
    assert.ok((await partsOf(file))().length, `${file} shows nothing by default`);
    for (const { name, extras, primitives } of json.meshes) {
      assert.ok(BigInt(extras.groups), `${file} ${name} is in no mesh group`);
      for (const { attributes, material } of primitives) {
        const { pbrMetallicRoughness: { baseColorTexture, baseColorFactor = [1, 1, 1] } = {}, extras: { glass } = {} } = json.materials[material];
        const color = baseColorTexture || 'COLOR_0' in attributes || Math.min(...baseColorFactor.slice(0, 3)) < 0.99;
        assert.ok(color || glass, `${file} ${json.materials[material].name} lost its color`);
      }
    }
  }

  for (const body of ['werewolf_transform', 'nano_catform_model', 'rabbit', 'baba_pigeon_transform', 'pocket_frog_small']) {
    assert.ok(Object.values(bodies).includes(body) && [...seen.values()].includes(`${body}.glb`), `${body} is known and exported`);
    const { buffer, byteOffset, byteLength } = gunzipSync(await readFile(new URL(`../clips/${body}.bin`, folder)));
    const { clips, bones } = readLibrary(buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer);
    assert.deepEqual(recipeSizes(body)?.slice(0, 2), [clips.length, bones.length], `recordings of ${body} fit its clips`);
  }

  const rats = await partsOf('84.glb');
  const start = 183240753217n;
  assert.deepEqual(rats(), rats(start), 'a replay that sends no groups shows the usual ones');
  assert.ok(rats(start).includes('ammo_full') && !rats(start).includes('ammo_17'));
  assert.ok(rats(183240753409n).includes('ammo_17') && !rats(183240753409n).includes('ammo_full'));
  assert.ok(!rats(start).includes('ratking_banner_model') && rats(4n).includes('ratking_banner_model'));
  assert.deepEqual(rats(1n << 38n), ['rattyguard_g_model']);
  const builder = await partsOf('8.glb');
  for (const [mask, turret, canister] of [[43n, false, false], [51n, true, false], [75n, false, true]] as const) {
    const shown = builder(mask);
    assert.deepEqual([shown.includes('turret_carry'), shown.includes('healing_canister'), shown.includes('gun')], [turret, canister, true]);
  }
  for (const [file, usual, hidden] of [
    ['50.glb', undefined, 'frog'],
    ['72.glb', 'weapon', 'punkgoat_head_jitter01'], ['72.glb', 'punkgoat_model', 'punkgoat_bat_jitter'],
    ['85.glb', 'chessmaster', 'chessmaster_hero_picker'], ['86.glb', 'head', 'jar'],
  ] as const) {
    const shown = (await partsOf(file))();
    assert.ok(!shown.includes(hidden) && (!usual || shown.includes(usual)), `${file} shows its ${hidden}`);
  }

  const rage = (await partsOf('72.glb'))(0b1101n);
  assert.deepEqual([1, 2].map((n) => rage.includes(`punkgoat_head_jitter0${n}`)), [true, true], 'Billy rages without his spikes');
  const { json: billy } = readGlb(await readFile(new URL('72.glb', folder)));
  const spikes = [1, 2].map((n) => billy.materials.find((material: { name: string }) => material.name === `punkgoat_border_jitter0${n}`).extras);
  assert.deepEqual(spikes.map(({ angle, boost, alphaScrolls }) => ({ angle, boost, alphaScrolls })), [
    { angle: 2.059, boost: undefined, alphaScrolls: [[0, 0.1, 0.1], [0, 0, 0]] }, { angle: -4.302, boost: [3, 20000], alphaScrolls: undefined },
  ], 'what thins out the spikes is lost');

  const geometry = new THREE.BufferGeometry();
  const rest = new THREE.Matrix4();
  const layers = (extras: object, changes: THREE.MeshStandardMaterialParameters = {}) => {
    const material = new THREE.MeshStandardMaterial(changes);
    material.userData = extras;
    return heroLayers(material, geometry, heroUniforms(), rest);
  };
  const [fur] = layers({ boost: [3, 20000] }, { alphaTest: 0.5 });
  const tuft = new THREE.Mesh(geometry, fur);
  thin(tuft, () => false);
  (tuft.onBeforeRender as () => void)();
  assert.ok(fur.alphaToCoverage, 'a cutout keeps multisample coverage even when the hero is fully visible');
  (tuft.onAfterRender as () => void)();
  assert.equal(fur.uniforms.cutoff.value, 0.5);
  assert.ok(!layers({})[0].alphaToCoverage, 'opaque surfaces retain the character mask');

  const solid = { blending: THREE.NoBlending, depthWrite: true, blendSrc: THREE.SrcAlphaFactor };
  const dark = { blending: THREE.CustomBlending, depthWrite: false, blendSrc: THREE.ZeroFactor }, glow = { ...dark, blendSrc: THREE.OneFactor };
  for (const [drawn, expected] of [
    [layers({}), [solid]],
    [layers({ outline: { width: 0.1, mask: 1, tint: [0, 0, 0] } }), [solid, dark]],
    [layers({ outline: { width: 0.1, mask: 1 } }), [solid, { ...solid, depthWrite: false }]],
    [layers({ glass: true }), [solid, dark, glow]],
    [layers({ additive: true }, { transparent: true }), [glow]],
  ] as const) {
    assert.deepEqual(drawn.map(({ blending, depthWrite, blendSrc }) => ({ blending, depthWrite, blendSrc })), expected);
    assert.ok(drawn.every((layer) => layer.uniforms.rest.value === rest));
    assert.ok(drawn.every((layer) => layer.transparent), 'heroes draw after their silhouettes');
  }
}
