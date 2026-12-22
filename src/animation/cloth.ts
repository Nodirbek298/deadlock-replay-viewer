import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';

interface Seam {
  vertices: number[];
  adjacent: Set<number>;
}

const panels = new WeakMap<THREE.BufferGeometry, Seam[]>();

const anchors: Record<string, string> = {
  dynamoclothes: 'coat_main',
  wraithwraith_model_2: 'coat_0',
  magicianmagician_body_1: 'spine_2',
  fencerfencer_model_1: 'spine_1',
  familiar_wipclothes_1: 'spine_3',
  familiar_wipclothes_2: 'spine_3',
  unicornunicorn_jacket: 'spine_2',
};

// The export includes physics joints at rest but no solver to move them with the body.
export function bindCloth({ scene, animations }: Pick<GLTF, 'scene' | 'animations'>) {
  if (animations.some((clip) => clip.tracks.some((track) => track.name.startsWith('$cloth')))) return;
  scene.updateMatrixWorld(true);
  scene.traverse((mesh) => {
    if (!(mesh instanceof THREE.SkinnedMesh)) return;
    const { bones } = mesh.skeleton;
    const cloth = bones.map((bone) => bone.name.startsWith('$cloth'));
    if (!cloth.includes(true)) return;
    const index = (name: string) => bones.findIndex((bone) => bone.name === name);
    const anchor = index(anchors[mesh.name] ?? 'pelvis');
    if (anchor < 0) return;
    const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
    const thigh = index('leg_upper_L');
    const right = index('leg_upper_R');
    const shin = index('leg_lower_L');
    const dress = mesh.name === 'geistghost_4' && thigh >= 0 && right >= 0 && shin >= 0;
    const point = new THREE.Vector3();
    const hip = dress ? bones[thigh].getWorldPosition(point).y : 0;
    const knee = dress ? bones[shin].getWorldPosition(point).y : 0;
    const seams = new Map<string, Seam>();
    const neighbors = new Map<number, Set<number>>();
    for (let i = 0; i < skinIndex.count; i++) {
      if (![0, 1, 2, 3].some((j) => cloth[skinIndex.getComponent(i, j)] && skinWeight.getComponent(i, j))) continue;
      // Vertices split at UV seams must receive the same weights.
      const key = [position.getX(i), position.getY(i), position.getZ(i)].join('/');
      let seam = seams.get(key);
      if (!seam) {
        seam = { vertices: [], adjacent: new Set() };
        seams.set(key, seam);
      }
      seam.vertices.push(i);
      neighbors.set(i, seam.adjacent);
      if (dress && cloth[skinIndex.getX(i)]) {
        const y = mesh.getVertexPosition(i, point).y;
        // Leave room for the bent knee and pull the open edge clear of the other leg.
        const ease = THREE.MathUtils.smoothstep(y, 0.16, knee) * (1 - THREE.MathUtils.smoothstep(y, knee + 0.15, hip - 0.06));
        const x = position.getX(i);
        position.setX(i, x + (0.05 - 0.7 * Math.min(0, x)) * ease);
        position.setZ(i, position.getZ(i) * (1 + 0.3 * ease));
        const waist = THREE.MathUtils.smoothstep(y, hip - 0.37, hip);
        const slit = (1 - THREE.MathUtils.smoothstep(point.x, -0.3, -0.1)) * THREE.MathUtils.smoothstep(y, knee - 0.21, knee + 0.24);
        const hem = 1 - THREE.MathUtils.smoothstep(y, knee - 0.22, knee + 0.22);
        skinIndex.setXYZW(i, anchor, thigh, shin, right);
        skinWeight.setXYZW(i, waist, (1 - waist - hem) * (1 - slit), hem, (1 - waist - hem) * slit);
      } else {
        for (let j = 0; j < 4; j++) {
          if (cloth[skinIndex.getComponent(i, j)]) skinIndex.setComponent(i, j, anchor);
        }
      }
    }
    if (!neighbors.size || !mesh.geometry.index) return;
    panels.set(mesh.geometry, Array.from(seams.values()));
    const triangles = mesh.geometry.index.array;
    for (let k = 0; k < triangles.length; k++) {
      const a = triangles[k];
      const b = triangles[k % 3 === 2 ? k - 2 : k + 1];
      neighbors.get(a)?.add(b);
      neighbors.get(b)?.add(a);
    }
    // Blend into the animated edges while keeping the four strongest bone influences.
    for (let pass = 0; pass < 5; pass++) {
      for (const { vertices, adjacent } of seams.values()) {
        const i = vertices[0];
        const weights = new Map<number, number>();
        for (const vertex of [i, ...adjacent]) {
          for (let j = 0; j < 4; j++) {
            const bone = skinIndex.getComponent(vertex, j);
            const w = skinWeight.getComponent(vertex, j);
            if (w) weights.set(bone, (weights.get(bone) ?? 0) + w);
          }
        }
        const top = [...weights].sort((a, b) => b[1] - a[1]).slice(0, 4);
        const total = top.reduce((sum, row) => sum + row[1], 0);
        if (!total) continue;
        for (const vertex of vertices) {
          let rest = 1;
          for (let j = 3; j >= 0; j--) {
            skinIndex.setComponent(vertex, j, top[j]?.[0] ?? 0);
            skinWeight.setComponent(vertex, j, j ? (top[j]?.[1] ?? 0) / total : rest);
            rest -= skinWeight.getComponent(vertex, j);
          }
        }
      }
    }
  });
}

export function createClothCollision(model: THREE.Object3D) {
  const collisions: ((slide: number) => void)[] = [];
  model.traverse((mesh) => {
    if (!(mesh instanceof THREE.SkinnedMesh)) return;
    const panel = panels.get(mesh.geometry);
    if (panel) collisions.push(garment(model, mesh, panel));
  });
  if (collisions.length) return (slide = 0) => {
    for (const collide of collisions) collide(slide);
  };
}

function garment(model: THREE.Object3D, mesh: THREE.SkinnedMesh, panel: Seam[]) {
  const { bones, boneInverses } = mesh.skeleton;
  const joints = new Map<number, THREE.Matrix4>();
  const { skinIndex, skinWeight, position } = mesh.geometry.attributes;
  const displacements = new Map<number, THREE.Vector3>();
  for (const { vertices } of panel) {
    const delta = new THREE.Vector3();
    for (const i of vertices) displacements.set(i, delta);
  }
  const points = panel.map(({ vertices, adjacent }) => {
    const i = vertices[0];
    const rest = new THREE.Vector3().fromBufferAttribute(position, i);
    const bind = mesh.getVertexPosition(i, new THREE.Vector3());
    const weights = [];
    for (let j = 0; j < 4; j++) {
      const weight = skinWeight.getComponent(i, j);
      if (!weight) continue;
      const bone = skinIndex.getComponent(i, j);
      if (!joints.has(bone)) joints.set(bone, new THREE.Matrix4());
      weights.push({ matrix: joints.get(bone)!, weight });
    }
    const fade = 1 - THREE.MathUtils.smoothstep(bind.y, 1.18, 1.37);
    const neighbors = Array.from(adjacent, (index) => displacements.get(index));
    return { vertices, rest, bind, weights, fade, neighbors, delta: displacements.get(i)!, skin: new THREE.Matrix4(), posed: new THREE.Vector3() };
  });
  // Resolve the covered leg last so the open edge cannot push fabric through its knee.
  const segments = mesh.name !== 'geistghost_4' ? [] : ['R', 'L'].flatMap((side) => {
    const hip = model.getObjectByName('leg_upper_' + side);
    const knee = model.getObjectByName('leg_lower_' + side);
    const ankle = model.getObjectByName('ankle_' + side);
    if (!hip || !knee || !ankle) return [];
    return [segment(hip, knee, 0.206, 0.165), segment(knee, ankle, 0.165, 0.111)];
  });

  type Point = typeof points[number];
  const edges: { a: Point; b: Point; max: number; share: number }[] = [];
  if (segments.length) {
    const byVertex = new Map<number, Point>();
    for (const p of points) for (const i of p.vertices) byVertex.set(i, p);
    for (const [i, a] of points.entries()) {
      for (const j of panel[i].adjacent) {
        const b = byVertex.get(j);
        if (!b || a.vertices[0] >= b.vertices[0] || !(a.fade + b.fade)) continue;
        edges.push({ a, b, max: 1.25 * a.bind.distanceTo(b.bind), share: a.fade / (a.fade + b.fade) });
      }
    }
  }

  function segment(start: THREE.Object3D, end: THREE.Object3D, upper: number, lower: number) {
    const line = new THREE.Line3(start.getWorldPosition(new THREE.Vector3()), end.getWorldPosition(new THREE.Vector3()));
    const rotation = start.getWorldQuaternion(new THREE.Quaternion()).invert();
    const normals = points.map(({ bind }) => {
      const center = line.closestPointToPoint(bind, false, new THREE.Vector3());
      return center.subVectors(bind, center).normalize().applyQuaternion(rotation);
    });
    const limit = start.name.endsWith('_R') ? 0.09 : 0.14;
    return { start, end, upper, lower, line, rotation, normals, limit };
  }

  // Skeleton clones share geometry, but each garment deforms independently.
  mesh.geometry = mesh.geometry.clone();
  const start = Math.min(...displacements.keys());
  const count = Math.max(...displacements.keys()) - start + 1;
  const output = new THREE.Float32BufferAttribute(position.count * 3, 3).setUsage(THREE.DynamicDrawUsage);
  for (let i = 0; i < position.count; i++) output.setXYZ(i, position.getX(i), position.getY(i), position.getZ(i));
  mesh.geometry.setAttribute('position', output);
  const local = new THREE.Matrix4();
  const relative = new THREE.Matrix4();
  const point = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const away = new THREE.Vector3();
  let onFloor = false;
  return (slide: number) => {
    if (!segments.length && !slide && !onFloor) return;
    onFloor = slide > 0;
    mesh.updateWorldMatrix(true, false);
    local.copy(mesh.matrixWorld).invert();
    for (const { start, end, line, rotation } of segments) {
      start.getWorldPosition(line.start).applyMatrix4(local);
      end.getWorldPosition(line.end).applyMatrix4(local);
      relative.multiplyMatrices(local, start.matrixWorld).decompose(point, rotation, away);
    }
    for (const [bone, matrix] of joints) {
      bones[bone].updateWorldMatrix(true, false);
      matrix.multiplyMatrices(local, bones[bone].matrixWorld).multiply(boneInverses[bone]).multiply(mesh.bindMatrix);
    }
    for (let i = 0; i < points.length; i++) {
      const { rest, weights, fade, skin, delta } = points[i];
      skin.elements.fill(0);
      for (const { matrix, weight } of weights) {
        for (let k = 0; k < 16; k++) skin.elements[k] += weight * matrix.elements[k];
      }
      point.copy(rest).applyMatrix4(skin);
      delta.copy(point);
      for (const { line, upper, lower, rotation, normals, limit } of segments) {
        const t = line.closestPointToPointParameter(point, true);
        const radius = THREE.MathUtils.lerp(upper, lower, t);
        line.at(t, away);
        away.subVectors(point, away);
        const distance = away.length();
        if (distance >= radius + 0.18) continue;
        // Keep the original side of the fabric when a joint crosses through it.
        normal.copy(normals[i]).applyQuaternion(rotation);
        const depth = radius - away.dot(normal);
        if (depth <= 0) continue;
        const contact = 1 - THREE.MathUtils.smoothstep(distance, radius + 0.025, radius + 0.18);
        point.addScaledVector(normal, Math.min(depth, limit) * fade * contact);
      }
      delta.subVectors(point, delta).clampLength(0, 0.14);
    }
    for (const { neighbors, skin, delta, posed, rest } of points) {
      away.copy(delta).multiplyScalar(2);
      for (const neighbor of neighbors) if (neighbor) away.add(neighbor);
      posed.copy(rest).applyMatrix4(skin).addScaledVector(away, 1 / (neighbors.length + 2));
    }
    // A crossed leg can push the open slit back through its neighbor. Alternate contact and edge constraints.
    for (let pass = 0; pass < 5 && segments.length; pass++) {
      for (const { posed, fade } of points) {
        for (const { line, upper, lower } of segments) {
          const t = line.closestPointToPointParameter(posed, true);
          const radius = THREE.MathUtils.lerp(upper, lower, t);
          line.at(t, away).sub(posed);
          const d = away.length();
          if (d < radius) posed.addScaledVector(away, fade * (d - radius) / Math.max(d, 0.85 * radius));
        }
      }
      for (const { a, b, max, share } of edges) {
        away.subVectors(a.posed, b.posed);
        const d = away.length();
        if (d <= max) continue;
        away.multiplyScalar(1 - max / d);
        a.posed.addScaledVector(away, -share);
        b.posed.addScaledVector(away, 1 - share);
      }
    }
    for (const { vertices, rest, skin, posed } of points) {
      point.copy(rest);
      if ((segments.length || slide) && Math.abs(skin.determinant()) > 1e-5) {
        point.copy(posed);
        const lift = Math.max(0, 0.025 - model.position.y - point.y) * slide;
        point.y += lift;
        point.z -= lift * 0.85;
        point.applyMatrix4(skin.invert());
      }
      for (const index of vertices) output.setXYZ(index, point.x, point.y, point.z);
    }
    output.clearUpdateRanges();
    output.addUpdateRange(start * 3, count * 3);
    output.needsUpdate = true;
  };
}
