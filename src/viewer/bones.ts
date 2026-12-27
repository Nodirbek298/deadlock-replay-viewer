import * as THREE from 'three';

/** Numbers of bones for a shader. It takes floats, and for whole numbers the driver builds another one at the first draw, which stops the picture. */
export function floatNumbers(numbers: ArrayLike<number>) {
  const floats = new Uint16Array(numbers.length);
  for (let i = 0; i < floats.length; i++) floats[i] = THREE.DataUtils.toHalfFloat(numbers[i]);
  return new THREE.Float16BufferAttribute(floats, 4);
}

/** Puts a bone where its position, turn and size have it from its parent, as three.js does, but without ever leaving the numbers. */
function place({ parent, position: { x: px, y: py, z: pz }, quaternion, scale: { x: sx, y: sy, z: sz }, matrix, matrixWorld }: THREE.Object3D) {
  const { x, y, z, w } = quaternion;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
  const own = matrix.elements, from = parent!.matrixWorld.elements, to = matrixWorld.elements;
  const a = own[0] = (1 - (yy + zz)) * sx, b = own[1] = (xy + wz) * sx, c = own[2] = (xz - wy) * sx;
  const d = own[4] = (xy - wz) * sy, e = own[5] = (1 - (xx + zz)) * sy, f = own[6] = (yz + wx) * sy;
  const g = own[8] = (xz + wy) * sz, h = own[9] = (yz - wx) * sz, i = own[10] = (1 - (xx + yy)) * sz;
  own[12] = px;
  own[13] = py;
  own[14] = pz;
  for (let row = 0; row < 3; row++) {
    const u = from[row], v = from[row + 4], n = from[row + 8];
    to[row] = u * a + v * b + n * c;
    to[row + 4] = u * d + v * e + n * f;
    to[row + 8] = u * g + v * h + n * i;
    to[row + 12] = u * px + v * py + n * pz + from[row + 12];
  }
}

function pack({ bones, boneInverses, boneMatrices, boneTexture }: THREE.Skeleton) {
  const out = boneMatrices as Float32Array;
  for (let bone = 0, at = 0; bone < bones.length; bone++, at += 16) {
    const a = bones[bone].matrixWorld.elements, b = boneInverses[bone].elements;
    for (let row = 0; row < 3; row++) {
      const u = a[row], v = a[row + 4], n = a[row + 8];
      out[at + row] = u * b[0] + v * b[1] + n * b[2];
      out[at + row + 4] = u * b[4] + v * b[5] + n * b[6];
      out[at + row + 8] = u * b[8] + v * b[9] + n * b[10];
      out[at + row + 12] = u * b[12] + v * b[13] + n * b[14] + a[row + 12];
    }
    out[at + 3] = out[at + 7] = out[at + 11] = 0;
    out[at + 15] = 1;
  }
  if (boneTexture) boneTexture.needsUpdate = true;
}

/**
 * Moves the bones of a model, hundreds in some, in one go. three.js would step into each, and look for something to draw there.
 * What hangs from a bone has to be there before the first frame.
 */
export function gatherBones(model: THREE.Object3D) {
  let moves = 1;
  model.traverse((object) => {
    if (object instanceof THREE.SkinnedMesh) {
      const { skeleton } = object;
      let packed = 0;
      // three.js asks again for each pass that a model is drawn in, and for one that keeps still.
      skeleton.update = () => {
        if (packed !== moves) pack(skeleton);
        packed = moves;
      };
    }
    if (!(object instanceof THREE.Bone)) return;
    // Without this, three.js works out its angles as well with each turn.
    object.quaternion._onChange(() => {});
    if (object.parent instanceof THREE.Bone) return;
    object.visible = false;
    let bones: THREE.Object3D[] | undefined;
    object.updateMatrixWorld = () => {
      moves++;
      if (!bones) object.traverse((bone) => (bones ??= []).push(bone));
      for (let i = 0; i < bones!.length; i++) place(bones![i]);
    };
  });
}
