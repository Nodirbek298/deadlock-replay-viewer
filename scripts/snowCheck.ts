import assert from 'node:assert/strict';
import * as THREE from 'three';

import { applySnow, createSnowfall, snowExposure } from '../src/viewer/snow.ts';

export function checkSnow() {
  function plane(name: string, width: number, z: number) {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, width), new THREE.MeshStandardMaterial({ name }));
    mesh.position.set(-400, 1300, z);
    return mesh;
  }
  const roof = plane('roof', 240, 500);
  roof.rotation.x = Math.PI;
  const card = plane('cutout', 800, 750);
  card.material.alphaTest = 0.5;
  const texture = snowExposure([roof, plane('street_curb_01_blend', 800, 90), card, plane('temple_portal', 800, 900),
    plane('park_tree_leaves_01', 800, 950), plane('stone_tile_01_tintable_nosnowocclusion', 800, 1200)]);
  const { width, data } = texture.image;
  assert.ok(data);
  const cell = (n: number) => Math.floor((n / 22000 + 0.5) * width);
  const at = (x: number, y: number) => data[cell(y) * width + cell(x)];
  assert.equal(at(-400, 1300), 500, 'roof blocks snow on the street below, regardless of winding');
  assert.equal(at(-140, 1300), 90, 'a tree or cutout does not shelter the street');
  assert.equal(at(-400, -1300), -65536, 'map Y is not flipped');
  const { vertexShader, fragmentShader } = THREE.ShaderLib.standard;
  const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader, fragmentShader };
  applySnow(shader, texture);
  assert.equal(shader.uniforms.snowHeight.value, texture);
  assert.ok(shader.vertexShader.includes('mapPoint = vec3(surface.x, -surface.z, surface.y)'));
  assert.ok(shader.fragmentShader.includes('step(roof, vec4(mapPoint.z'));
  const flakes = createSnowfall();
  assert.equal(flakes.material.depthWrite, false);
  assert.equal(flakes.material.depthTest, true);
  assert.equal(flakes.frustumCulled, false, 'positions wrap around the camera in the shader');
  assert.deepEqual(flakes.geometry.attributes.position.array, createSnowfall().geometry.attributes.position.array,
    'reloading a replay keeps snow in the same places');
  texture.dispose();
}
