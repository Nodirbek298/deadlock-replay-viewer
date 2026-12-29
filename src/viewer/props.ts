import * as THREE from 'three';

import type { Prop, Replay } from '../replay/types.ts';
import { loadFigure } from './figureModel.ts';
import { toSource } from './heroModel.ts';
import type { Stage } from './stage.ts';

const { degToRad } = THREE.MathUtils;
const UPRIGHT = new THREE.Matrix4().makeRotationFromQuaternion(toSource(new THREE.Object3D(), 1).quaternion);

/** Where a prop has its model, which measures in meters with y up. */
export function placeProp({ x, y, z, angles: [pitch, yaw, roll], scale }: Prop, out: THREE.Matrix4) {
  out.makeRotationFromEuler(new THREE.Euler(degToRad(roll), degToRad(pitch), degToRad(yaw), 'ZYX')).multiply(UPRIGHT);
  return out.scale(new THREE.Vector3().setScalar(scale / 0.0254)).setPosition(x, y, z);
}

/** Draws what stands around until it is broken, all of one model at once. */
export function createProps({ props = [] }: Replay, parent: THREE.Object3D, rehearse: Stage['rehearse'], after: Promise<void>, requestDraw: () => void) {
  const kinds = new Map<string, { props: Prop[]; batches: THREE.BatchedMesh[]; shown: boolean[] }>();
  for (const prop of props) {
    const key = `${prop.model} ${prop.skin}`, kind = kinds.get(key);
    if (kind) kind.props.push(prop);
    else kinds.set(key, { props: [prop], batches: [], shown: [] });
  }
  let closed = false;
  const ready = (async () => {
    await after;
    for (const kind of kinds.values()) {
      if (closed) return;
      const kit = await loadFigure(kind.props[0].model, kind.props[0].skin);
      if (!kit) continue;
      const { scene } = kit.gltf, group = new THREE.Group(), place = new THREE.Matrix4();
      scene.updateMatrixWorld(true);
      const meshes: THREE.Mesh[] = [];
      scene.traverse((object) => { if (object instanceof THREE.Mesh) meshes.push(object); });
      meshes.forEach((mesh, i) => {
        for (let at: THREE.Object3D | null = mesh; at; at = at.parent) if (at.userData.piece) return;
        const { geometry } = mesh, material = kit.materials[i];
        const batch = new THREE.BatchedMesh(kind.props.length, geometry.attributes.position.count, geometry.index?.count ?? 0, material);
        batch.frustumCulled = batch.sortObjects = false;
        batch.castShadow = batch.receiveShadow = !material.transparent;
        const shape = batch.addGeometry(geometry), rest = new THREE.Matrix4().copy(mesh.matrixWorld);
        // Nothing moves the bones of what stands still, and they place the mesh.
        if (mesh instanceof THREE.SkinnedMesh) rest.multiplyMatrices(mesh.skeleton.bones[0].matrixWorld, mesh.skeleton.boneInverses[0]);
        for (const prop of kind.props) {
          const id = batch.addInstance(shape);
          batch.setMatrixAt(id, placeProp(prop, place).multiply(rest));
        }
        group.add(batch);
      });
      await rehearse(group);
      if (closed) return;
      kind.batches = [...group.children] as THREE.BatchedMesh[];
      for (const batch of kind.batches) for (let i = 0; i < kind.props.length; i++) batch.setVisibleAt(i, false);
      kind.shown = kind.props.map(() => false);
      parent.add(...kind.batches);
      requestDraw();
    }
  })();

  return {
    ready,
    update(tick: number) {
      for (const { props: list, batches, shown } of kinds.values()) {
        for (let i = 0; i < shown.length; i++) {
          const { tick: from, until = Infinity } = list[i], stands = tick >= from && tick < until;
          if (stands === shown[i]) continue;
          shown[i] = stands;
          for (const batch of batches) batch.setVisibleAt(i, stands);
        }
      }
    },
    dispose() {
      closed = true;
      for (const { batches } of kinds.values()) for (const batch of batches) batch.dispose();
    },
  };
}
