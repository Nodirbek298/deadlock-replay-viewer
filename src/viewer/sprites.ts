import * as THREE from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';

import { abilityId } from '../replay/ability.ts';
import { HERO_ORDER } from './heroModel.ts';
import effectColors from './effectColors.json' with { type: 'json' };

/** Cells of particles.webp, in the order of PARTICLES in scripts/export-assets.mjs. */
export const SPRITE = { glow: 0, disc: 1, flare: 2, burst: 3, ring: 4, streak: 5, flash: 6, cone: 7, spark: 8, cloud: 9, flame: 10, beam: 11 };
/** How a sprite is placed: facing the camera, stretched along an axis from its origin, or lying as its matrix says. */
const UP = new THREE.Vector3(0, 0, 1);
const FACING = 0, STRETCHED = 1, LYING = 2;

export const particles = typeof document === 'undefined' ? new THREE.Texture() : new THREE.TextureLoader().load('game/fx/particles.webp');

const palette = effectColors as unknown as Record<string, [string, string | null, string | null]>;
const color = (hex: string | null | undefined) => (hex ? new THREE.Color(hex) : undefined);
export const abilityColor = (ability: string) => color(palette[ability]?.[0]);

/** Tracer and muzzle flash of each weapon, by the subclass ID that shots carry. */
const weapons = new Map(Object.entries(palette).filter(([, [, shot, flash]]) => shot || flash).map(([name, [, shot, flash]]) =>
  [abilityId(name), { shot: color(shot ?? flash)!, flash: color(flash ?? shot)! }]));
const fallback = weapons.get(abilityId('weapon_base'))!;
export const weaponColors = (weapon?: number) => weapons.get(weapon ?? 0) ?? fallback;

/** Sample of a cell: the shader declares `particles` and passes the cell and a position from -1 to 1. */
export const SPRITE_GLSL = `
  uniform sampler2D particles;
  float particle(float cell, vec2 at) {
    // A varying comes back a little off its whole number.
    cell = floor(cell + 0.5);
    vec2 corner = vec2(mod(cell, 4.0), 2.0 - floor(cell / 4.0));
    // The full size, because repeated cells have seams where the smaller sizes would show.
    return textureLod(particles, (corner + 0.5 + 0.48 * clamp(at, -1.0, 1.0)) / vec2(4.0, 3.0), 0.0).r;
  }`;

/** Quads that draw one cell each, added to the picture. */
export function createSprites(max: number) {
  const geometry = new THREE.PlaneGeometry(2, 2);
  const sprite = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
  geometry.setAttribute('sprite', sprite);
  const mesh = new THREE.InstancedMesh(geometry, new THREE.ShaderMaterial({
    uniforms: { particles: { value: particles } },
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: `
      attribute vec3 sprite;
      varying vec2 at;
      varying vec3 tint;
      varying float cell;
      void main() {
        at = position.xy;
        tint = instanceColor;
        cell = sprite.x;
        vec4 p = modelViewMatrix * instanceMatrix[3];
        if (sprite.y > 1.5) {
          p = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        } else if (sprite.y > 0.5) {
          vec3 axis = mat3(modelViewMatrix) * instanceMatrix[1].xyz;
          p.xyz += axis * (0.5 + 0.5 * at.y);
          vec3 across = cross(axis, p.xyz);
          // An axis that points at the eye has no side to widen to.
          p.xyz += across / max(length(across), 1e-4) * instanceMatrix[0].x * at.x;
        } else {
          float c = cos(sprite.z), s = sin(sprite.z);
          p.xy += mat2(c, s, -s, c) * at * instanceMatrix[0].x;
        }
        gl_Position = projectionMatrix * p;
      }`,
    fragmentShader: `
      varying vec2 at;
      varying vec3 tint;
      varying float cell;
      ${SPRITE_GLSL}
      void main() {
        gl_FragColor = vec4(tint * particle(cell, at), 1.0);
      }`,
  }), max);
  mesh.frustumCulled = false;
  // Heroes write depth during the transparent pass. Draw effects against that depth.
  mesh.renderOrder = HERO_ORDER + 1;
  const matrix = new THREE.Matrix4();
  const turn = new THREE.Quaternion();
  const size = new THREE.Vector3();
  const tint = new THREE.Color();
  let count = 0;

  function add(color: THREE.Color, brightness: number, cell: number, mode: number, spin = 0) {
    mesh.setMatrixAt(count, matrix);
    mesh.setColorAt(count, tint.copy(color).multiplyScalar(brightness));
    sprite.setXYZ(count++, cell, mode, spin);
  }

  return {
    mesh,
    get free() { return max - count; },
    facing(position: THREE.Vector3, radius: number, color: THREE.Color, brightness: number, cell = SPRITE.glow, spin = 0) {
      if (count >= max) return;
      matrix.makeScale(radius, radius, radius).setPosition(position);
      add(color, brightness, cell, FACING, spin);
    },
    /** From `position` along `axis`, whose length is that of the sprite. */
    stretched(position: THREE.Vector3, axis: THREE.Vector3, radius: number, color: THREE.Color, brightness: number, cell: number) {
      if (count >= max) return;
      matrix.set(radius, axis.x, 0, position.x, 0, axis.y, 0, position.y, 0, axis.z, radius, position.z, 0, 0, 0, 1);
      add(color, brightness, cell, STRETCHED);
    },
    /** Flat on the ground, or across `normal`. */
    lying(position: THREE.Vector3, radius: number, color: THREE.Color, brightness: number, cell = SPRITE.ring, normal = UP) {
      if (count >= max) return;
      matrix.compose(position, turn.setFromUnitVectors(UP, normal), size.set(radius, radius, 1));
      add(color, brightness, cell, LYING);
    },
    clear() { count = 0; },
    flush() {
      mesh.count = count;
      mesh.visible = count > 0;
      if (!count) return;
      upload(mesh.instanceMatrix, count);
      upload(sprite, count);
      upload(mesh.instanceColor!, count);
    },
  };
}

/** Send only the instances in use to the GPU. */
export function upload(buffer: THREE.InstancedBufferAttribute | THREE.InterleavedBuffer, count: number) {
  buffer.clearUpdateRanges();
  buffer.addUpdateRange(0, count * ('stride' in buffer ? buffer.stride : buffer.itemSize));
  buffer.needsUpdate = true;
}

/** Lines with the soft profile of the game's beam texture. `linewidth` is in pixels. */
export function createBeamLines(linewidth: number) {
  const material = new LineMaterial({
    vertexColors: true, linewidth, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  material.uniforms.particles = { value: particles };
  material.fragmentShader = material.fragmentShader
    .replace('void main() {', `${SPRITE_GLSL}\nvoid main() {`)
    .replace('gl_FragColor = vec4( diffuseColor.rgb, alpha );', `gl_FragColor = vec4( diffuseColor.rgb, alpha * particle(${SPRITE.beam}.0, vec2(vUv.x, 0.0)) );`);
  return material;
}
