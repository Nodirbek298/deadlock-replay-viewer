import * as THREE from 'three';

const SIZE = 384;
const DEPTH = 56;
const STEP = 58;
const FLOOR = -1044;

const fixtures: Record<string, number> = {
  arch_asylum_ceiling_lamp_glass_01: 49,
  arch_fairfax_center_ceiling_light_illum_01: 3,
  factory_lamp_glass_01: 5,
  ceiling_lamp_illum_01: 21,
  street_lamp_illum_01: 12,
  broadway_lamp_illum_01: 12,
};

// The export keeps the fixtures but drops their lights. Integrate emitting area once in Source space.
export function lampField(meshes: THREE.Mesh[]) {
  let field: Float32Array | undefined;
  const triangle = new THREE.Triangle();
  const point = new THREE.Vector3();
  for (const mesh of meshes) {
    if (Array.isArray(mesh.material)) continue;
    const power = fixtures[mesh.material.name];
    if (!power) continue;
    const cone = mesh.material.name === 'arch_asylum_ceiling_lamp_glass_01' ? 0.72 : 2;
    const { index, attributes: { position } } = mesh.geometry;
    mesh.updateWorldMatrix(true, false);
    field ??= new Float32Array(SIZE * SIZE * DEPTH);
    for (let i = 0; i + 2 < (index?.count ?? position.count); i += 3) {
      triangle.setFromAttributeAndIndices(position, index?.getX(i) ?? i, index?.getX(i + 1) ?? i + 1, index?.getX(i + 2) ?? i + 2);
      triangle.a.applyMatrix4(mesh.matrixWorld);
      triangle.b.applyMatrix4(mesh.matrixWorld);
      triangle.c.applyMatrix4(mesh.matrixWorld);
      const flux = triangle.getArea() * power;
      if (flux < 1) continue;
      triangle.getMidpoint(point);
      const cx = point.x / STEP + SIZE / 2 - 0.5;
      const cy = point.y / STEP + SIZE / 2 - 0.5;
      const cz = (point.z - FLOOR) / STEP - 0.5;
      for (let z = Math.max(0, Math.ceil(cz - 8)); z <= Math.min(DEPTH - 1, cz); z++) {
        const dz = cz - z;
        const radius = Math.min(8, cone * dz);
        for (let y = Math.max(0, Math.ceil(cy - radius)); y <= Math.min(SIZE - 1, cy + radius); y++) {
          for (let x = Math.max(0, Math.ceil(cx - radius)); x <= Math.min(SIZE - 1, cx + radius); x++) {
            const side = (cx - x) ** 2 + (cy - y) ** 2;
            const d2 = side + dz * dz;
            if (d2 >= 64 || side >= radius * radius) continue;
            const beam = 1 - THREE.MathUtils.smoothstep(side / (radius * radius), 0.12, 1);
            const falloff = (1 - d2 / 64) ** 2 / ((2.5 + d2) * Math.sqrt(2.5 + d2));
            field[(z * SIZE + y) * SIZE + x] += 5.4 * flux * beam * falloff / (STEP * STEP);
          }
        }
      }
    }
  }
  if (!field) return;
  const energy = new Uint8Array(field.length);
  for (let i = 0; i < field.length; i++) energy[i] = Math.min(255, Math.round(field[i] * 48));
  const texture = new THREE.Data3DTexture(energy, SIZE, SIZE, DEPTH);
  texture.format = THREE.RedFormat;
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export function applyLamps(shader: Pick<THREE.WebGLProgramParametersWithUniforms, 'uniforms' | 'fragmentShader'>, lamps: THREE.IUniform<THREE.Data3DTexture | null>, strength = 1) {
  shader.uniforms.lampField = lamps;
  shader.fragmentShader = 'uniform highp sampler3D lampField;\n' + shader.fragmentShader.replace('#include <aomap_fragment>', `
    vec3 shade = mix(vec3(0.57, 0.58, 0.62), vec3(1.0), smoothstep(0.0, 0.88, dot(normal, viewMatrix[1].xyz)));
    reflectedLight.indirectDiffuse *= shade;
    reflectedLight.indirectSpecular *= shade;
    vec3 lampWorld = cameraPosition - vViewPosition * mat3(viewMatrix);
    vec3 lampUVW = vec3(lampWorld.x, -lampWorld.z, lampWorld.y + ${-FLOOR}.0) /
      vec3(${SIZE * STEP}.0, ${SIZE * STEP}.0, ${DEPTH * STEP}.0) + vec3(0.5, 0.5, 0.0);
    float illumination = texture(lampField, lampUVW).r * (${strength.toFixed(2)} * 255.0 / 48.0);
    if (lampUVW.z < 0.0 || lampUVW.z > 1.0) illumination = 0.0;
    float incidence = smoothstep(-0.7, 0.7, dot(normal, viewMatrix[1].xyz));
    reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(1.04, 1.09, 0.72) * illumination * incidence;
    #include <aomap_fragment>
  `);
}
