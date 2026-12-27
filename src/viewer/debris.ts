import * as THREE from 'three';

// The game's gravity and what its physics takes for a surface that names no other, in Source units and seconds.
const GRAVITY = 800;
const FRICTION = 0.8;
const ELASTICITY = 0.25;

const STEP = 1 / 64;
const ROUNDS = 6;
/** Slower than this a piece no longer bounces, and slower than the second for so many steps it lies still. */
const BOUNCE = 40;
const REST = 4;
const CALM = 32;

export interface Shape {
  middle: THREE.Vector3;
  /** What it lands on, around its middle. */
  corners: THREE.Vector3[];
  /** The inverse of its inertia for a mass of one. */
  inverse: THREE.Matrix3;
}

const DIRECTIONS = [-1, 0, 1].flatMap((x) => [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((z) => new THREE.Vector3(x, y, z))))
  .filter((direction) => direction.lengthSq());

/** The shape of a loose piece of a model that stands at the origin. */
export function shapeOf(piece: THREE.Object3D): Shape {
  const farthest = DIRECTIONS.map(() => ({ along: -Infinity, at: new THREE.Vector3() }));
  const vertex = new THREE.Vector3();
  piece.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const { position } = object.geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      vertex.fromBufferAttribute(position, i).applyMatrix4(object.matrixWorld);
      DIRECTIONS.forEach((direction, k) => {
        const along = direction.dot(vertex);
        if (along <= farthest[k].along) return;
        farthest[k].along = along;
        farthest[k].at.copy(vertex);
      });
    }
  });
  const corners = [...new Map(farthest.map(({ at }) => [at.toArray().join(), at])).values()];
  const middle = corners.reduce((sum, corner) => sum.add(corner), new THREE.Vector3()).divideScalar(corners.length);
  let xx = 0, yy = 0, zz = 0, xy = 0, xz = 0, yz = 0;
  for (const corner of corners) {
    const { x, y, z } = corner.sub(middle);
    xx += x * x; yy += y * y; zz += z * z;
    xy -= x * y; xz -= x * z; yz -= y * z;
  }
  // A box weighs a third of what its corners would, and nothing is as thin as a line.
  const thin = (xx + yy + zz) * 0.01;
  const inverse = new THREE.Matrix3().set(
    yy + zz + thin, xy, xz,
    xy, xx + zz + thin, yz,
    xz, yz, xx + yy + thin,
  ).multiplyScalar(1 / 3 / corners.length).invert();
  return { middle, corners, inverse };
}

const UP = new THREE.Vector3(0, 1, 0);
const rotation = new THREE.Matrix4();
const turned = new THREE.Matrix3();
const inverseNow = new THREE.Matrix3();
const slide = new THREE.Vector3();
const lever = new THREE.Vector3();
const impulse = new THREE.Vector3();
const whirl = new THREE.Quaternion();

/** A piece that falls, tumbles and comes to rest on level ground, always in the same way after the same launch. */
export function createDebris({ middle, corners, inverse }: Shape) {
  const place = new THREE.Vector3(), turn = new THREE.Quaternion();
  const velocity = new THREE.Vector3(), spin = new THREE.Vector3();
  const lastPlace = new THREE.Vector3(), lastTurn = new THREE.Quaternion();
  const contacts = corners.map(() => ({ arm: new THREE.Vector3(), touches: false, target: 0, push: 0, drag: new THREE.Vector3() }));
  let steps = 0, calm = 0, inch = 1;

  const speedAt = (arm: THREE.Vector3) => slide.crossVectors(spin, arm).add(velocity);
  const give = (arm: THREE.Vector3, along: THREE.Vector3) => 1 + lever.crossVectors(arm, along).applyMatrix3(inverseNow).cross(arm).dot(along);
  const hit = (arm: THREE.Vector3) => {
    velocity.add(impulse);
    spin.add(lever.crossVectors(arm, impulse).applyMatrix3(inverseNow));
  };

  function advance(floor: number) {
    lastPlace.copy(place);
    lastTurn.copy(turn);
    if (calm >= CALM) return;
    velocity.y -= GRAVITY * inch * STEP;
    turned.setFromMatrix4(rotation.makeRotationFromQuaternion(turn));
    inverseNow.copy(turned).multiply(inverse).multiply(turned.transpose());
    let touching = false;
    contacts.forEach((contact, i) => {
      const { arm } = contact;
      arm.copy(corners[i]).applyQuaternion(turn);
      const { y } = speedAt(arm), gap = place.y + arm.y - floor, fast = y < -BOUNCE * inch;
      contact.touches = gap <= 0 || !fast && y * STEP < -gap;
      if (!contact.touches) return;
      touching = true;
      // Those about to touch may still come down, or it would rock from one to the next.
      contact.target = fast ? -ELASTICITY * y : -Math.max(0, gap) / STEP;
      contact.push = 0;
      contact.drag.setScalar(0);
    });
    for (let round = 0; touching && round < ROUNDS; round++) {
      for (const contact of contacts) {
        if (!contact.touches) continue;
        const { arm, drag, target } = contact;
        const before = contact.push;
        contact.push = Math.max(0, before + (target - speedAt(arm).y) / give(arm, UP));
        impulse.set(0, contact.push - before, 0);
        hit(arm);
        const speed = speedAt(arm).setY(0).length();
        if (!speed) continue;
        slide.divideScalar(speed);
        impulse.copy(drag);
        drag.addScaledVector(slide, -speed / give(arm, slide)).clampLength(0, FRICTION * contact.push);
        impulse.subVectors(drag, impulse);
        hit(arm);
      }
    }
    place.addScaledVector(velocity, STEP);
    whirl.set(spin.x * STEP / 2, spin.y * STEP / 2, spin.z * STEP / 2, 0).multiply(turn);
    turn.set(turn.x + whirl.x, turn.y + whirl.y, turn.z + whirl.z, turn.w + whirl.w).normalize();
    let depth = 0, reach = 0;
    for (const { arm } of contacts) {
      depth = Math.max(depth, floor - place.y - arm.y);
      reach = Math.max(reach, arm.length());
    }
    // Little by little, since lifting it all at once would set it rocking.
    place.y += depth * 0.2;
    calm = touching && velocity.length() + spin.length() * reach < REST * inch ? calm + 1 : 0;
  }

  return {
    /** Which way its middle lies from a point. */
    away: (point: THREE.Vector3, target: THREE.Vector3) => target.subVectors(middle, point).normalize(),
    /** Sends it off from its place in the model, where a Source unit measures `unit`, turning by `twist` in a second. */
    launch(flight: THREE.Vector3, unit: number, twist?: THREE.Vector3) {
      inch = unit;
      velocity.copy(flight).multiplyScalar(inch);
      if (twist) spin.copy(twist);
      else spin.setScalar(0);
      place.copy(middle);
      turn.identity();
      steps = calm = 0;
      lastPlace.copy(place);
      lastTurn.copy(turn);
    },
    /** Moves the piece, which was at `from` in the model, to where it is some seconds after its launch. */
    pose(piece: THREE.Object3D, from: THREE.Vector3, seconds: number, floor: number) {
      for (; steps * STEP < seconds; steps++) advance(floor);
      const share = steps ? 1 - (steps - seconds / STEP) : 0;
      piece.quaternion.slerpQuaternions(lastTurn, turn, share);
      piece.position.subVectors(from, middle).applyQuaternion(piece.quaternion).add(slide.lerpVectors(lastPlace, place, share));
    },
  };
}
