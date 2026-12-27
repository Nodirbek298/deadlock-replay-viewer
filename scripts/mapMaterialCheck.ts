import assert from 'node:assert/strict';
import * as THREE from 'three';

import { HERO_ORDER } from '../src/viewer/heroModel.ts';
import { orbitCutaway, prepareMapMesh } from '../src/viewer/map.ts';
import { VEIL_ORDER } from '../src/viewer/mapMaterials.ts';

/** The materials whose textures sit in glTF slots meant for other things reach the shader as what they are. */
export function checkMapMaterials() {
  const prepared = (userData: Record<string, unknown>, options: THREE.MeshStandardMaterialParameters = {}) => {
    const geometry = new THREE.PlaneGeometry();
    geometry.setAttribute('uv1', geometry.attributes.uv.clone());
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial(options));
    Object.assign(mesh.material.userData, userData);
    prepareMapMesh(mesh);
    const { vertexShader, fragmentShader } = THREE.ShaderLib.standard;
    const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader, fragmentShader };
    orbitCutaway(new THREE.Vector2()).call(mesh.material, shader);
    return { mesh, material: mesh.material, shader };
  };

  const [map, near, far, mask] = [0, 1, 2, 3].map(() => new THREE.Texture());
  const layer = { tint: [1, 0.5, 0.2], glow: 2, offset: 0.1, limit: 0.5, secondUv: true };
  const window = prepared({ window: { paint: [1, 0, 0.5], layers: [layer, layer] } }, { map, metalnessMap: near, roughnessMap: near, emissiveMap: far, aoMap: mask });
  const { uniforms } = window.shader;
  assert.deepEqual([uniforms.windowNear.value, uniforms.windowFar.value, uniforms.windowMask.value], [near, far, mask]);
  assert.deepEqual([near, far, mask].map(({ colorSpace }) => colorSpace), [THREE.SRGBColorSpace, THREE.SRGBColorSpace, THREE.NoColorSpace]);
  const { metalnessMap, roughnessMap, emissiveMap, aoMap } = window.material;
  assert.deepEqual([metalnessMap, roughnessMap, emissiveMap, aoMap], [null, null, null, null], 'the layers of a window are not its metal, light or shade');
  assert.deepEqual(uniforms.windowLayer.value[0].toArray(), [2, 0.1, 0.5, 1]);
  assert.ok(window.material.defines?.WINDOW && 'USE_UV1' in window.material.defines);

  const veil = prepared({ veil: { twoSided: false, smoke: [1, 1, 1, 1], waves: [1, 2], hue: [0, 1], warpBrightness: [1, 1], sides: [[[0, 1], [2, 3], [4, 5]], [[6, 7], [8, 9], [10, 11]]] } }, { map, transparent: true });
  assert.deepEqual(veil.shader.uniforms.veilSides.value.map((range: THREE.Vector2) => range.x), [0, 2, 4, 6, 8, 10]);
  assert.equal(map.colorSpace, THREE.NoColorSpace, 'the masks of a veil are not a color');
  assert.ok(VEIL_ORDER > HERO_ORDER && VEIL_ORDER < HERO_ORDER + 1, 'veils are drawn over heroes and under effects');
  assert.deepEqual([veil.material.depthWrite, veil.material.forceSinglePass], [true, true]);
  assert.equal(veil.mesh.renderOrder, VEIL_ORDER);

  let copies = 0;
  const drawn: number[] = [];
  const render = { frame: 7 };
  const effect = (renderOrder: number) => ({ object: new THREE.Mesh(), geometry: veil.mesh.geometry, material: veil.material, group: null, renderOrder });
  const screen = new THREE.WebGLRenderTarget(8, 8);
  const renderer = {
    info: { render }, getRenderTarget: () => screen, initRenderTarget() {}, properties: { get: () => ({}) }, state: { bindFramebuffer() {} },
    getContext: () => ({ blitFramebuffer: () => copies++ }),
    renderLists: { get: () => ({ transparent: [HERO_ORDER, VEIL_ORDER, HERO_ORDER + 1].map(effect) }) },
    renderBufferDirect: () => drawn.push(copies),
  };
  const draw = () => [veil.mesh, veil.mesh].forEach((piece) => piece.onBeforeRender(renderer as never, new THREE.Scene(), new THREE.Camera(), piece.geometry, veil.material, null as never));
  draw();
  assert.deepEqual([copies, drawn], [1, [1]], 'all veils share one copy of the screen, with the effects in it');
  render.frame++;
  draw();
  assert.equal(copies, 2);

  const glass = prepared({ glass: true }, { transparent: true }).material;
  assert.deepEqual([glass.blendSrc, glass.blendDst, glass.fog], [THREE.ZeroFactor, THREE.SrcColorFactor, false], 'glass tints what is behind it');
  const neon = prepared({ glass: true }, { transparent: true, emissive: '#ff0000' }).material;
  assert.deepEqual([neon.blendSrc, neon.blendDst], [THREE.OneFactor, THREE.OneMinusSrcAlphaFactor], 'neon tubes add their light');

  const painted = prepared({ paintMask: true, tintedGlow: true, fadedGlow: true });
  assert.deepEqual(['PAINT_MASK', 'TINTED_GLOW', 'FADED_GLOW'].map((name) => painted.material.defines?.[name]), [1, 1, 1]);
  const moving = prepared({ tintedGlow: 'layer', glowScroll: [0.15, 0, 0.5] }, { emissive: '#ffffff', emissiveIntensity: 8, emissiveMap: new THREE.Texture() });
  assert.deepEqual(['TINTED_GLOW', 'GLOW_SCROLL'].map((name) => moving.material.defines?.[name]), [2, 1]);
  assert.deepEqual([moving.shader.uniforms.glowScroll.value.toArray(), moving.shader.uniforms.glowLevel.value], [[0.15, 0, 0.5], 8]);
  for (const part of ['windowAt(sampledDiffuseColor)', 'sampledDiffuseColor.a), 1.0)', 'shine *= vColor.a', 'totalEmissiveRadiance += diffuseColor.rgb * glow;', 'gl_FragColor = veilAt(vMapUv)',
    'texture2D(emissiveMap, glowUv)', '(0.1 + totalEmissiveRadiance) * level / (0.1 + level)']) {
    assert.ok(painted.shader.fragmentShader.includes(part), part);
  }
  assert.ok(painted.shader.vertexShader.includes('layerUv = uv1;'));
}
