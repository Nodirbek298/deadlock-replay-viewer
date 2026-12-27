import * as THREE from 'three';

import type { Sorted } from './mapCells.ts';

// What three.js keeps to itself.
interface Uniform { id: string; type?: number; addr: WebGLUniformLocation; cache: unknown[]; setValue(gl: WebGL2RenderingContext, value: unknown): void }
interface Uniforms { seq: Uniform[]; map: Record<string, Uniform | undefined> }
type Values = Record<string, THREE.IUniform>;
interface Internals {
  properties: {
    get(material: THREE.Material): { currentProgram: { program: WebGLProgram; getUniforms(): Uniforms }; uniforms: Values };
    get(texture: THREE.Texture): { __webglTexture?: WebGLTexture; __version?: number };
  };
  state: {
    useProgram(program: WebGLProgram): boolean;
    bindTexture(target: number, texture: WebGLTexture | undefined, slot: number): void;
    setMaterial(material: THREE.Material, mirrored: boolean): void;
  };
}

/** A name that shaders have for a texture. Each has a unit of its own, so what all materials share stays in place. */
interface Slot { unit: number; target: number; value: THREE.IUniform; shared: boolean }
interface Place { world: THREE.Matrix4; view: THREE.Matrix4; normal: THREE.Matrix3; mirrored: boolean }
/** A shader, the values that are the same for all its materials, those that are not, and its textures. */
interface Look { program: WebGLProgram; uniforms: Uniforms; first: Values; common: Uniform[]; own: Uniform[]; samplers: [Uniform, Slot][]; frame: number; place?: Place }
interface Taken { part: Sorted; material: THREE.Material; values: Values; vertices: WebGLVertexArrayObject; look: Look; place: Place }

const isSame = (a: unknown, b: unknown) => a === b || !!(a as { equals?(b: unknown): boolean } | null)?.equals?.(b);
// These change with the camera, and three.js only brings them up to date in the materials it draws.
const HAZE = ['fogNear', 'fogFar'];

/**
 * Draws what is solid of the map in one go. It takes hundreds of materials that never change, and three.js would go over
 * all there is to each of them every frame. It draws each mesh once, which sets up everything that is used here.
 */
export function createMapDraw() {
  const taken: Taken[] = [];
  const looks = new Map<WebGLProgram, Look>();
  const slots = new Map<string, Slot>();
  const places: Place[] = [];
  const eye = new THREE.Vector3();
  let frame = 0;

  const placeOf = (world: THREE.Matrix4) => {
    let place = places.find((other) => other.world.equals(world));
    if (!place) places.push(place = { world, view: new THREE.Matrix4(), normal: new THREE.Matrix3(), mirrored: world.determinant() < 0 });
    return place;
  };

  /** Notes what three.js, which has just drawn it, has set up for it. */
  function take(part: Sorted, renderer: THREE.WebGLRenderer) {
    const { mesh } = part, material = mesh.material as THREE.Material;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const { currentProgram, uniforms: values } = (renderer as unknown as Internals).properties.get(material);
    const { program } = currentProgram, uniforms = currentProgram.getUniforms();
    const used = uniforms.seq.filter(({ id }) => values[id] && !HAZE.includes(id));
    const targetOf = ({ type }: Uniform) => (type === gl.SAMPLER_2D ? gl.TEXTURE_2D : type === gl.SAMPLER_CUBE ? gl.TEXTURE_CUBE_MAP : 0);
    // Such as a texture that is missing, for which three.js has another.
    if (used.some((uniform) => !targetOf(uniform) === values[uniform.id].value instanceof THREE.Texture)) return;
    let look = looks.get(program);
    if (!look) {
      look = { program, uniforms, first: values, common: used.filter((uniform) => !targetOf(uniform)), own: [], samplers: [], frame: 0 };
      for (const uniform of used.filter(targetOf)) {
        const slot = slots.get(uniform.id) ?? { unit: slots.size, target: targetOf(uniform), value: values[uniform.id], shared: true };
        slots.set(uniform.id, slot);
        look.samplers.push([uniform, slot]);
      }
      looks.set(program, look);
    }
    for (const [{ id }, slot] of look.samplers) slot.shared &&= slot.value.value === values[id].value;
    const { first, common } = look;
    look.common = common.filter(({ id }) => isSame(first[id].value, values[id].value));
    look.own.push(...common.filter((uniform) => !look.common.includes(uniform)));
    taken.push({ part, material, values, look, place: placeOf(mesh.matrixWorld), vertices: gl.getParameter(gl.VERTEX_ARRAY_BINDING) });
    taken.sort((a, b) => a.material.id - b.material.id);
    part.taken = true;
  }

  const object = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3)),
    new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
  object.frustumCulled = false;
  // three.js draws the object itself after this, which puts its own vertices back in place.
  object.onBeforeRender = (renderer, scene, camera) => {
    if (!taken.length || !(camera as THREE.PerspectiveCamera).isPerspectiveCamera) return;
    const { properties, state } = renderer as unknown as Internals;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const multi = renderer.extensions.get('WEBGL_multi_draw') as WEBGL_multi_draw | null;
    const { near, far } = scene.fog as THREE.Fog;
    const bind = ({ unit, target }: Slot, texture: THREE.Texture) => {
      let held = properties.get(texture);
      if (texture.version > 0 && !texture.isRenderTargetTexture && held.__version !== texture.version) {
        renderer.initTexture(texture);
        held = properties.get(texture);
      }
      state.bindTexture(target, held.__webglTexture, gl.TEXTURE0 + unit);
    };
    frame++;
    eye.setFromMatrixPosition(camera.matrixWorld);
    for (const { world, view, normal } of places) normal.getNormalMatrix(view.multiplyMatrices(camera.matrixWorldInverse, world));
    for (const slot of slots.values()) if (slot.shared) bind(slot, slot.value.value);
    for (const { part, material, values, vertices, look, place } of taken) {
      if (!part.stretches) continue;
      const { uniforms: { map }, own, samplers } = look;
      state.useProgram(look.program);
      if (look.frame !== frame) {
        look.frame = frame;
        look.place = undefined;
        map.projectionMatrix?.setValue(gl, camera.projectionMatrix);
        map.viewMatrix?.setValue(gl, camera.matrixWorldInverse);
        map.cameraPosition?.setValue(gl, eye);
        map.isOrthographic?.setValue(gl, false);
        map.fogNear?.setValue(gl, near);
        map.fogFar?.setValue(gl, far);
        for (const uniform of look.common) uniform.setValue(gl, look.first[uniform.id].value);
        for (const [{ addr, cache }, { unit }] of samplers) {
          if (cache[0] === unit) continue;
          gl.uniform1i(addr, unit);
          cache[0] = unit;
        }
      }
      if (look.place !== place) {
        look.place = place;
        map.modelViewMatrix?.setValue(gl, place.view);
        map.normalMatrix?.setValue(gl, place.normal);
        map.modelMatrix?.setValue(gl, place.world);
      }
      for (let i = 0; i < own.length; i++) own[i].setValue(gl, values[own[i].id].value);
      for (let i = 0; i < samplers.length; i++) {
        const [{ id }, slot] = samplers[i];
        if (!slot.shared) bind(slot, values[id].value);
      }
      material.alphaToCoverage = values.holeDepth?.value > 0;
      state.setMaterial(material, place.mirrored);
      material.alphaToCoverage = false;
      gl.bindVertexArray(vertices);
      const { counts, offsets, stretches, type } = part;
      if (multi) multi.multiDrawElementsWEBGL(gl.TRIANGLES, counts, 0, type, offsets, 0, stretches);
      else for (let i = 0; i < stretches; i++) gl.drawElements(gl.TRIANGLES, counts[i], type, offsets[i]);
    }
  };

  return {
    object,
    /** Has this drawn along with the rest from when three.js has first drawn it. */
    add(part: Sorted) {
      const { mesh } = part, { onAfterRender } = mesh;
      if ((mesh.material as THREE.Material).transparent) return;
      let tried = false;
      mesh.onAfterRender = (...draw) => {
        onAfterRender.apply(mesh, draw);
        if (!tried) take(part, draw[0]);
        tried = true;
      };
    },
  };
}
