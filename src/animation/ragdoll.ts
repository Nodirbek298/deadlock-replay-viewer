import * as THREE from 'three';

/** Written by scripts/export-assets.mjs, in Source units and in the space of the bones. */
export interface RagdollData {
  mass: number;
  /** The body that takes all of a push, or -1 when that is one without a shape. */
  pushed?: number;
  parts: { bone: string; mass: number; center: number[]; inertia: number[]; capsules: number[][]; hulls?: number[][] }[];
  joints: { a: number; b: number; from: number[]; to: number[]; swing?: number; twist?: number[]; drag: number }[];
  /** Pairs of bodies that reach into each other in the rest pose. */
  overlaps: number[][];
}

/** What a ragdoll can fall on, in the space of the scene. */
export interface Ground {
  around(box: THREE.Box3): boolean;
  /**
   * Adds seven numbers to `out` for each surface that a capsule is within `reach` of: the nearest point on it, its
   * normal and the gap in between.
   */
  rests(from: THREE.Vector3, to: THREE.Vector3, radius: number, reach: number, out: number[]): void;
}

const STEP = 1 / 64;
const SUBSTEPS = 4;
const H = STEP / SUBSTEPS;
const GRAVITY = 800;
// Of the surface that all of these bodies have, against one alike.
const FRICTION = 0.8;
const ELASTICITY = 0.25;
/** The speed from which bodies bounce. */
const BOUNCE = 40;
/** How fast bodies that reach into something are pushed out of it. */
const PUSH_OUT = 160;
const REST_SPEED = 4;
const REST_SPIN = 0.2;
const REST_STEPS = 32;
/** Bodies wedged between walls never hold quite still. They rest once they get less far than this in some steps. */
const WEDGED = 4;
const WEDGED_STEPS = 48;
/** Triangles are looked up again once a body leaves the region of the last time. */
const REGION = 48;

/** A spring that corrects errors at `hertz`, with what is left of the last impulses. */
function soft(hertz: number, damping: number) {
  const omega = 2 * Math.PI * hertz;
  const a1 = 2 * damping + H * omega;
  const a2 = H * omega * a1;
  return { rate: omega / a1, mass: a2 / (1 + a2), impulse: 1 / (1 + a2) };
}
const JOINT = soft(60, 5);
const RIGID = { rate: 0, mass: 1, impulse: 0 };
const CONTACT = soft(30, 10);

const vector = new THREE.Vector3();
const turn = new THREE.Quaternion();
const [end, other, from, to] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

/** The nearest points of two segments, as how far along each they are. */
const nearest = { s: 0, t: 0, x: 0, y: 0, z: 0 };
export function nearestOnSegments(
  ax: number, ay: number, az: number, ux: number, uy: number, uz: number,
  bx: number, by: number, bz: number, vx: number, vy: number, vz: number,
) {
  const wx = ax - bx, wy = ay - by, wz = az - bz;
  const uu = ux * ux + uy * uy + uz * uz, vv = vx * vx + vy * vy + vz * vz, uv = ux * vx + uy * vy + uz * vz;
  const uw = ux * wx + uy * wy + uz * wz, vw = vx * wx + vy * wy + vz * wz;
  const scale = uu * vv - uv * uv;
  let s = scale > 1e-6 * uu * vv ? Math.max(0, Math.min(1, (uv * vw - vv * uw) / scale)) : 0.5;
  let t = vv > 1e-9 ? (uv * s + vw) / vv : 0;
  if (t < 0 || t > 1 || vv <= 1e-9) {
    t = Math.max(0, Math.min(1, t));
    s = uu > 1e-9 ? Math.max(0, Math.min(1, (uv * t - uw) / uu)) : 0;
  }
  nearest.s = s;
  nearest.t = t;
  nearest.x = wx + ux * s - vx * t;
  nearest.y = wy + uy * s - vy * t;
  nearest.z = wz + uz * s - vz * t;
  return nearest;
}

/**
 * Lets the bodies of a dead hero fall as the game does: with the speed that its bones had, or with the push of what
 * killed it instead, by the joints and weights of its model. The same start always falls alike, so that seeking does not
 * change where a body lies.
 */
export function createRagdoll(data: RagdollData) {
  const { parts, joints } = data;
  const count = parts.length;
  const position = new Float64Array(count * 3);
  const rotation = new Float64Array(count * 4);
  const speed = new Float64Array(count * 3);
  const spin = new Float64Array(count * 3);
  /** How far each body has moved and turned since the start of a step. */
  const moved = new Float64Array(count * 3);
  const turned = new Float64Array(count * 3);
  const lightness = Float64Array.from(parts, ({ mass }) => 1 / mass);
  /** Inverse of the inertia, of the body itself and as it lies. */
  const ease = new Float64Array(count * 9);
  const inertia = new Float64Array(count * 9);
  const centers = Float64Array.from(parts.flatMap(({ center }) => center));
  const matrix = new THREE.Matrix3();
  parts.forEach(({ inertia: [xx, yy, zz, xy, xz, yz] }, i) => {
    matrix.set(xx, xy, xz, xy, yy, yz, xz, yz, zz).invert().toArray(ease as unknown as number[], i * 9);
  });

  // Each capsule, and each corner of a hull as one without a size: its body, both ends from the center of mass and its radius.
  const shapes = parts.flatMap(({ capsules, hulls, center: [x, y, z] }, body) => [
    ...capsules.map(([ax, ay, az, bx, by, bz, radius]) => ({ body, radius, a: [ax - x, ay - y, az - z], b: [bx - x, by - y, bz - z] })),
    ...(hulls ?? []).flatMap((hull) => Array.from({ length: hull.length / 3 }, (_, i) => {
      const corner = [hull[i * 3] - x, hull[i * 3 + 1] - y, hull[i * 3 + 2] - z];
      return { body, radius: 0, a: corner, b: corner };
    })),
  ]);
  const ends = new Float64Array(shapes.length * 6);
  const apart = new Set([...joints.map(({ a, b }) => [a, b]), ...data.overlaps].map(([a, b]) => Math.min(a, b) * count + Math.max(a, b)));
  const pairs = shapes.flatMap((a, i) => shapes.flatMap((b, j) =>
    j <= i || a.body === b.body || !a.radius || !b.radius || apart.has(Math.min(a.body, b.body) * count + Math.max(a.body, b.body)) ? [] : [i, j]));
  const reaches = shapes.map(({ a, b, radius }) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 2 + radius);

  // For each joint: the pull in three directions, two that keep a hinge or weld straight, the limits, and the drag.
  const pulls = new Float64Array(joints.length * 11);
  const arms = joints.map(({ a, b, from, to }) => ({
    a, b,
    armA: new THREE.Vector3().fromArray(from).sub(vector.fromArray(centers, a * 3)),
    armB: new THREE.Vector3().fromArray(to).sub(vector.fromArray(centers, b * 3)),
    turnA: new THREE.Quaternion().fromArray(from, 3).normalize(),
    turnB: new THREE.Quaternion().fromArray(to, 3).normalize(),
  }));

  // For each contact: the bodies, the normal, the point from both centers, the gap, the speed it began with and the impulses.
  const MAX = 160;
  const SIZE = 18;
  const contacts = new Float64Array(MAX * SIZE);
  let touching = 0;
  const found: number[] = [];

  let frames: Float32Array[] = [];
  let still = 0;
  let ground: Ground | null = null;
  const region = new THREE.Box3();
  const box = new THREE.Box3();

  /** Moves the ends of the capsules along with their bodies. */
  function place() {
    for (let i = 0; i < shapes.length; i++) {
      const { body, a, b } = shapes[i];
      const k = body * 3;
      turn.fromArray(rotation as unknown as number[], body * 4);
      vector.fromArray(a).applyQuaternion(turn);
      ends[i * 6] = position[k] + vector.x;
      ends[i * 6 + 1] = position[k + 1] + vector.y;
      ends[i * 6 + 2] = position[k + 2] + vector.z;
      vector.fromArray(b).applyQuaternion(turn);
      ends[i * 6 + 3] = position[k] + vector.x;
      ends[i * 6 + 4] = position[k + 1] + vector.y;
      ends[i * 6 + 5] = position[k + 2] + vector.z;
    }
  }

  /** Turns the inertia of the bodies along with them. */
  function orient() {
    for (let i = 0; i < count; i++) {
      const x = rotation[i * 4], y = rotation[i * 4 + 1], z = rotation[i * 4 + 2], w = rotation[i * 4 + 3];
      const r00 = 1 - 2 * (y * y + z * z), r01 = 2 * (x * y - z * w), r02 = 2 * (x * z + y * w);
      const r10 = 2 * (x * y + z * w), r11 = 1 - 2 * (x * x + z * z), r12 = 2 * (y * z - x * w);
      const r20 = 2 * (x * z - y * w), r21 = 2 * (y * z + x * w), r22 = 1 - 2 * (x * x + y * y);
      const k = i * 9;
      const xx = ease[k], xy = ease[k + 1], xz = ease[k + 2], yy = ease[k + 4], yz = ease[k + 5], zz = ease[k + 8];
      const a0 = r00 * xx + r01 * xy + r02 * xz, a1 = r00 * xy + r01 * yy + r02 * yz, a2 = r00 * xz + r01 * yz + r02 * zz;
      const b0 = r10 * xx + r11 * xy + r12 * xz, b1 = r10 * xy + r11 * yy + r12 * yz, b2 = r10 * xz + r11 * yz + r12 * zz;
      const c0 = r20 * xx + r21 * xy + r22 * xz, c1 = r20 * xy + r21 * yy + r22 * yz, c2 = r20 * xz + r21 * yz + r22 * zz;
      inertia[k] = a0 * r00 + a1 * r01 + a2 * r02;
      inertia[k + 1] = inertia[k + 3] = a0 * r10 + a1 * r11 + a2 * r12;
      inertia[k + 2] = inertia[k + 6] = a0 * r20 + a1 * r21 + a2 * r22;
      inertia[k + 4] = b0 * r10 + b1 * r11 + b2 * r12;
      inertia[k + 5] = inertia[k + 7] = b0 * r20 + b1 * r21 + b2 * r22;
      inertia[k + 8] = c0 * r20 + c1 * r21 + c2 * r22;
    }
  }

  /** Pushes a body with an impulse at `r` from its center. */
  function push(body: number, rx: number, ry: number, rz: number, x: number, y: number, z: number) {
    const k = body * 3;
    speed[k] += x * lightness[body];
    speed[k + 1] += y * lightness[body];
    speed[k + 2] += z * lightness[body];
    twist(body, ry * z - rz * y, rz * x - rx * z, rx * y - ry * x);
  }
  function twist(body: number, x: number, y: number, z: number) {
    const k = body * 3, i = body * 9;
    spin[k] += inertia[i] * x + inertia[i + 1] * y + inertia[i + 2] * z;
    spin[k + 1] += inertia[i + 3] * x + inertia[i + 4] * y + inertia[i + 5] * z;
    spin[k + 2] += inertia[i + 6] * x + inertia[i + 7] * y + inertia[i + 8] * z;
  }
  const easeAbout = (body: number, x: number, y: number, z: number) => {
    const i = body * 9;
    return x * (inertia[i] * x + inertia[i + 1] * y + inertia[i + 2] * z) + y * (inertia[i + 3] * x + inertia[i + 4] * y + inertia[i + 5] * z)
      + z * (inertia[i + 6] * x + inertia[i + 7] * y + inertia[i + 8] * z);
  };

  function touch(a: number, b: number, x: number, y: number, z: number, nx: number, ny: number, nz: number, gap: number) {
    if (touching === MAX) return;
    const i = touching++ * SIZE;
    const ax = x - position[a * 3], ay = y - position[a * 3 + 1], az = z - position[a * 3 + 2];
    contacts[i] = a;
    contacts[i + 1] = b;
    contacts[i + 2] = nx;
    contacts[i + 3] = ny;
    contacts[i + 4] = nz;
    contacts[i + 5] = ax;
    contacts[i + 6] = ay;
    contacts[i + 7] = az;
    contacts[i + 8] = b < 0 ? 0 : x - position[b * 3];
    contacts[i + 9] = b < 0 ? 0 : y - position[b * 3 + 1];
    contacts[i + 10] = b < 0 ? 0 : z - position[b * 3 + 2];
    contacts[i + 11] = gap;
    contacts[i + 12] = closing(i);
    contacts[i + 13] = contacts[i + 14] = contacts[i + 15] = contacts[i + 16] = 0;
    contacts[i + 17] = 1 / easeAlong(i, nx, ny, nz);
  }
  /** How easily the bodies of a contact give way there, times the length of the direction squared. */
  function easeAlong(i: number, x: number, y: number, z: number) {
    let sum = 0;
    for (let j = 0; j < 2; j++) {
      const body = contacts[i + j];
      if (body < 0) break;
      const rx = contacts[i + 5 + j * 3], ry = contacts[i + 6 + j * 3], rz = contacts[i + 7 + j * 3];
      sum += lightness[body] * (x * x + y * y + z * z) + easeAbout(body, ry * z - rz * y, rz * x - rx * z, rx * y - ry * x);
    }
    return sum;
  }

  /** Sets `vector` to how the bodies of a contact move past each other there. */
  function slip(i: number) {
    const a = contacts[i] * 3, b = contacts[i + 1] * 3;
    const ax = contacts[i + 5], ay = contacts[i + 6], az = contacts[i + 7];
    vector.set(speed[a] + spin[a + 1] * az - spin[a + 2] * ay, speed[a + 1] + spin[a + 2] * ax - spin[a] * az, speed[a + 2] + spin[a] * ay - spin[a + 1] * ax);
    if (b < 0) return vector;
    const bx = contacts[i + 8], by = contacts[i + 9], bz = contacts[i + 10];
    vector.x -= speed[b] + spin[b + 1] * bz - spin[b + 2] * by;
    vector.y -= speed[b + 1] + spin[b + 2] * bx - spin[b] * bz;
    vector.z -= speed[b + 2] + spin[b] * by - spin[b + 1] * bx;
    return vector;
  }
  function closing(i: number) {
    slip(i);
    return vector.x * contacts[i + 2] + vector.y * contacts[i + 3] + vector.z * contacts[i + 4];
  }
  function shove(i: number, x: number, y: number, z: number) {
    push(contacts[i], contacts[i + 5], contacts[i + 6], contacts[i + 7], x, y, z);
    if (contacts[i + 1] >= 0) push(contacts[i + 1], contacts[i + 8], contacts[i + 9], contacts[i + 10], -x, -y, -z);
  }

  function collide() {
    touching = 0;
    place();
    box.makeEmpty();
    for (let i = 0; i < ends.length; i += 3) box.expandByPoint(vector.fromArray(ends as unknown as number[], i));
    if (ground) {
      box.expandByScalar(24);
      if (!region.containsBox(box)) ground.around(region.copy(box).expandByScalar(REGION));
    }
    for (let i = 0; i < shapes.length; i++) {
      const { body, radius } = shapes[i];
      from.fromArray(ends as unknown as number[], i * 6);
      to.fromArray(ends as unknown as number[], i * 6 + 3);
      const k = body * 3;
      const reach = 1 + STEP * (Math.hypot(speed[k], speed[k + 1], speed[k + 2])
        + Math.hypot(spin[k], spin[k + 1], spin[k + 2]) * Math.max(from.distanceTo(vector.fromArray(position as unknown as number[], k)), to.distanceTo(vector)));
      if (!ground) {
        for (const at of radius ? [from, to] : [from]) {
          if (at.y - radius < floor + reach) touch(body, -1, at.x, floor, at.z, 0, 1, 0, at.y - radius - floor);
        }
        continue;
      }
      found.length = 0;
      ground.rests(from, to, radius, reach, found);
      for (let j = 0; j < found.length; j += 7) {
        touch(body, -1, found[j], found[j + 1], found[j + 2], found[j + 3], found[j + 4], found[j + 5], found[j + 6]);
      }
    }
    for (let p = 0; p < pairs.length; p += 2) {
      const i = pairs[p] * 6, j = pairs[p + 1] * 6;
      const far = reaches[pairs[p]] + reaches[pairs[p + 1]] + 1;
      const dx = ends[i] + ends[i + 3] - ends[j] - ends[j + 3], dy = ends[i + 1] + ends[i + 4] - ends[j + 1] - ends[j + 4];
      const dz = ends[i + 2] + ends[i + 5] - ends[j + 2] - ends[j + 5];
      if (dx * dx + dy * dy + dz * dz > 4 * far * far) continue;
      const { s, x, y, z } = nearestOnSegments(ends[i], ends[i + 1], ends[i + 2], ends[i + 3] - ends[i], ends[i + 4] - ends[i + 1], ends[i + 5] - ends[i + 2],
        ends[j], ends[j + 1], ends[j + 2], ends[j + 3] - ends[j], ends[j + 4] - ends[j + 1], ends[j + 5] - ends[j + 2]);
      const a = shapes[pairs[p]], b = shapes[pairs[p + 1]];
      const distance = Math.hypot(x, y, z);
      const gap = distance - a.radius - b.radius;
      if (gap > 1 || distance < 0.01) continue;
      const nx = x / distance, ny = y / distance, nz = z / distance;
      const inside = a.radius + gap / 2;
      touch(a.body, b.body, ends[i] + (ends[i + 3] - ends[i]) * s - nx * inside, ends[i + 1] + (ends[i + 4] - ends[i + 1]) * s - ny * inside,
        ends[i + 2] + (ends[i + 5] - ends[i + 2]) * s - nz * inside, nx, ny, nz, gap);
    }
  }

  function solveContacts(bias: boolean) {
    for (let c = 0; c < touching; c++) {
      const i = c * SIZE;
      const a = contacts[i] * 3, b = contacts[i + 1] * 3;
      const nx = contacts[i + 2], ny = contacts[i + 3], nz = contacts[i + 4];
      const ax = contacts[i + 5], ay = contacts[i + 6], az = contacts[i + 7];
      let gap = contacts[i + 11] + nx * (moved[a] + turned[a + 1] * az - turned[a + 2] * ay)
        + ny * (moved[a + 1] + turned[a + 2] * ax - turned[a] * az) + nz * (moved[a + 2] + turned[a] * ay - turned[a + 1] * ax);
      if (b >= 0) {
        const bx = contacts[i + 8], by = contacts[i + 9], bz = contacts[i + 10];
        gap -= nx * (moved[b] + turned[b + 1] * bz - turned[b + 2] * by) + ny * (moved[b + 1] + turned[b + 2] * bx - turned[b] * bz)
          + nz * (moved[b + 2] + turned[b] * by - turned[b + 1] * bx);
      }
      let rate = 0, mass = 1, keep = 0;
      if (gap > 0) rate = gap / H;
      else if (bias) {
        rate = Math.max(CONTACT.rate * gap, -PUSH_OUT);
        mass = CONTACT.mass;
        keep = CONTACT.impulse;
      }
      const before = contacts[i + 13];
      const impulse = Math.max(0, before - contacts[i + 17] * mass * (closing(i) + rate) - keep * before);
      contacts[i + 13] = impulse;
      shove(i, nx * (impulse - before), ny * (impulse - before), nz * (impulse - before));

      slip(i);
      const normal = vector.x * nx + vector.y * ny + vector.z * nz;
      const sx = vector.x - normal * nx, sy = vector.y - normal * ny, sz = vector.z - normal * nz;
      const slipping = sx * sx + sy * sy + sz * sz;
      if (slipping < 1e-9) continue;
      const weight = slipping / easeAlong(i, sx, sy, sz);
      let x = contacts[i + 14] - weight * sx, y = contacts[i + 15] - weight * sy, z = contacts[i + 16] - weight * sz;
      const length = Math.hypot(x, y, z), most = FRICTION * impulse;
      if (length > most) {
        x *= most / length;
        y *= most / length;
        z *= most / length;
      }
      shove(i, x - contacts[i + 14], y - contacts[i + 15], z - contacts[i + 16]);
      contacts[i + 14] = x;
      contacts[i + 15] = y;
      contacts[i + 16] = z;
    }
  }

  const armA = new THREE.Vector3();
  const armB = new THREE.Vector3();
  const frameA = new THREE.Quaternion();
  const frameB = new THREE.Quaternion();
  const axis = new THREE.Vector3();
  const side = new THREE.Vector3();
  const pull = new THREE.Vector3();
  const gapOf = new THREE.Vector3();
  const stiff = new THREE.Matrix3();
  /** Whether the impulses of the last time have yet to be applied. */
  let warm = false;

  /** Turns two bodies about `direction` until they do so at `-rate`, with an impulse kept at `slot`. */
  function hinge(slot: number, a: number, b: number, direction: THREE.Vector3, rate: number, mass: number, keep: number, limit: boolean) {
    const { x, y, z } = direction;
    const free = easeAbout(a, x, y, z) + easeAbout(b, x, y, z);
    if (free < 1e-12) return;
    if (warm) turnApart(a, b, x, y, z, pulls[slot]);
    const relative = x * (spin[b * 3] - spin[a * 3]) + y * (spin[b * 3 + 1] - spin[a * 3 + 1]) + z * (spin[b * 3 + 2] - spin[a * 3 + 2]);
    const before = pulls[slot];
    let impulse = before - mass * (relative + rate) / free - keep * before;
    if (limit) impulse = Math.min(0, impulse);
    pulls[slot] = impulse;
    turnApart(a, b, x, y, z, impulse - before);
  }
  function turnApart(a: number, b: number, x: number, y: number, z: number, impulse: number) {
    twist(a, -x * impulse, -y * impulse, -z * impulse);
    twist(b, x * impulse, y * impulse, z * impulse);
  }

  function solveJoint(index: number, bias: boolean) {
    const arm = arms[index];
    const { a, b } = arm;
    const { swing, twist: range, drag } = joints[index];
    const slot = index * 11;
    turn.fromArray(rotation as unknown as number[], a * 4);
    armA.copy(arm.armA).applyQuaternion(turn);
    frameA.multiplyQuaternions(turn, arm.turnA);
    turn.fromArray(rotation as unknown as number[], b * 4);
    armB.copy(arm.armB).applyQuaternion(turn);
    frameB.multiplyQuaternions(turn, arm.turnB);
    const i = a * 3, j = b * 3;
    const { rate, mass, impulse: keep } = bias ? JOINT : RIGID;

    // How far the second body is turned from the first, about the axis of the joint and away from it.
    axis.set(0, 0, 1).applyQuaternion(frameB);
    frameB.premultiply(turn.copy(frameA).invert());
    if (frameB.w < 0) frameB.set(-frameB.x, -frameB.y, -frameB.z, -frameB.w);
    if (warm) {
      pull.fromArray(pulls as unknown as number[], slot);
      push(a, armA.x, armA.y, armA.z, -pull.x, -pull.y, -pull.z);
      push(b, armB.x, armB.y, armB.z, pull.x, pull.y, pull.z);
      pull.fromArray(pulls as unknown as number[], slot + 8);
      turnApart(a, b, pull.x, pull.y, pull.z, 1);
    }

    // Joints of the game hold still until something overcomes their friction.
    const most = drag * GRAVITY * H;
    if (most) {
      pull.set(spin[j] - spin[i], spin[j + 1] - spin[i + 1], spin[j + 2] - spin[i + 2]);
      if (swing === undefined) pull.copy(axis).multiplyScalar(pull.dot(axis));
      const size = pull.length();
      if (size > 1e-9) {
        side.copy(pull).divideScalar(size);
        pull.multiplyScalar(-1 / (easeAbout(a, side.x, side.y, side.z) + easeAbout(b, side.x, side.y, side.z)));
        side.fromArray(pulls as unknown as number[], slot + 8);
        pull.add(side).clampLength(0, most).toArray(pulls as unknown as number[], slot + 8);
        pull.sub(side);
        turnApart(a, b, pull.x, pull.y, pull.z, 1);
      }
    }

    if (range) {
      const angle = 2 * Math.atan2(frameB.z, frameB.w);
      const low = angle - range[0], high = range[1] - angle;
      if (low < 0.5) {
        axis.negate();
        hinge(slot + 5, a, b, axis, low > 0 ? -low / H : -Math.max(rate * low, -8), low > 0 ? 1 : mass, low > 0 ? 0 : keep, true);
        axis.negate();
      } else pulls[slot + 5] = 0;
      if (high < 0.5) hinge(slot + 6, a, b, axis, high > 0 ? -high / H : -Math.max(rate * high, -8), high > 0 ? 1 : mass, high > 0 ? 0 : keep, true);
      else pulls[slot + 6] = 0;
    }
    // The axis of the second body as the first one sees it.
    const { x, y, z, w } = frameB;
    side.set(2 * (x * z + y * w), 2 * (y * z - x * w), 0);
    if (swing) {
      const lean = Math.hypot(side.x, side.y);
      const left = swing - Math.atan2(lean, 1 - 2 * (x * x + y * y));
      if (lean > 1e-6 && left < 0.5) {
        side.set(-side.y / lean, side.x / lean, 0).applyQuaternion(frameA);
        hinge(slot + 7, a, b, side, left > 0 ? -left / H : -Math.max(rate * left, -8), left > 0 ? 1 : mass, left > 0 ? 0 : keep, true);
      } else pulls[slot + 7] = 0;
    } else {
      const { x: leanX, y: leanY } = side;
      hinge(slot + 3, a, b, side.set(1, 0, 0).applyQuaternion(frameA), -leanY * rate, mass, keep, false);
      hinge(slot + 4, a, b, side.set(0, 1, 0).applyQuaternion(frameA), leanX * rate, mass, keep, false);
      if (!range) hinge(slot + 5, a, b, axis, 2 * Math.atan2(z, w) * rate, mass, keep, false);
    }

    gapOf.set(position[j] - position[i], position[j + 1] - position[i + 1], position[j + 2] - position[i + 2]).add(armB).sub(armA).multiplyScalar(rate);
    gapOf.x += speed[j] + spin[j + 1] * armB.z - spin[j + 2] * armB.y - speed[i] - spin[i + 1] * armA.z + spin[i + 2] * armA.y;
    gapOf.y += speed[j + 1] + spin[j + 2] * armB.x - spin[j] * armB.z - speed[i + 1] - spin[i + 2] * armA.x + spin[i] * armA.z;
    gapOf.z += speed[j + 2] + spin[j] * armB.y - spin[j + 1] * armB.x - speed[i + 2] - spin[i] * armA.y + spin[i + 1] * armA.x;
    const e = stiff.elements;
    e.fill(0);
    e[0] = e[4] = e[8] = lightness[a] + lightness[b];
    soften(e, a, armA);
    soften(e, b, armB);
    gapOf.applyMatrix3(stiff.invert());
    side.fromArray(pulls as unknown as number[], slot);
    pull.copy(side).multiplyScalar(-keep).addScaledVector(gapOf, -mass);
    side.add(pull).toArray(pulls as unknown as number[], slot);
    push(a, armA.x, armA.y, armA.z, -pull.x, -pull.y, -pull.z);
    push(b, armB.x, armB.y, armB.z, pull.x, pull.y, pull.z);
  }

  /** Adds how easily a body gives way at `arm` from its center by turning. */
  function soften(e: number[], body: number, { x, y, z }: THREE.Vector3) {
    const i = body * 9;
    const xx = inertia[i], xy = inertia[i + 1], xz = inertia[i + 2], yy = inertia[i + 4], yz = inertia[i + 5], zz = inertia[i + 8];
    e[0] += y * y * zz - 2 * y * z * yz + z * z * yy;
    e[4] += x * x * zz - 2 * x * z * xz + z * z * xx;
    e[8] += x * x * yy - 2 * x * y * xy + y * y * xx;
    const a = y * z * xz + x * z * yz - x * y * zz - z * z * xy;
    const b = x * y * yz + y * z * xy - x * z * yy - y * y * xz;
    const c = x * y * xz + x * z * xy - y * z * xx - x * x * yz;
    e[1] += a;
    e[3] += a;
    e[2] += b;
    e[6] += b;
    e[5] += c;
    e[7] += c;
  }

  function step() {
    orient();
    collide();
    moved.fill(0);
    turned.fill(0);
    for (let sub = 0; sub < SUBSTEPS; sub++) {
      for (let k = 1; k < speed.length; k += 3) speed[k] -= GRAVITY * H;
      for (let i = 0; i < touching * SIZE; i += SIZE) {
        const n = contacts[i + 13];
        if (n) shove(i, contacts[i + 2] * n + contacts[i + 14], contacts[i + 3] * n + contacts[i + 15], contacts[i + 4] * n + contacts[i + 16]);
      }
      warm = true;
      for (let i = 0; i < arms.length; i++) solveJoint(i, true);
      warm = false;
      solveContacts(true);
      for (let i = 0; i < count; i++) {
        const k = i * 3, q = i * 4;
        for (let j = 0; j < 3; j++) {
          position[k + j] += speed[k + j] * H;
          moved[k + j] += speed[k + j] * H;
          turned[k + j] += spin[k + j] * H;
        }
        turn.fromArray(rotation as unknown as number[], q);
        frameA.set(spin[k] * H / 2, spin[k + 1] * H / 2, spin[k + 2] * H / 2, 0).multiply(turn);
        turn.set(turn.x + frameA.x, turn.y + frameA.y, turn.z + frameA.z, turn.w + frameA.w).normalize().toArray(rotation as unknown as number[], q);
      }
      for (let i = 0; i < arms.length; i++) solveJoint(i, false);
      solveContacts(false);
    }
    for (let i = 0; i < touching * SIZE; i += SIZE) {
      if (contacts[i + 12] > -BOUNCE || !contacts[i + 13]) continue;
      const before = contacts[i + 13];
      const impulse = Math.max(0, before - contacts[i + 17] * (closing(i) + ELASTICITY * contacts[i + 12]));
      contacts[i + 13] = impulse;
      shove(i, contacts[i + 2] * (impulse - before), contacts[i + 3] * (impulse - before), contacts[i + 4] * (impulse - before));
    }
    let fastest = 0, dizziest = 0;
    for (let k = 0; k < speed.length; k += 3) {
      fastest = Math.max(fastest, speed[k] ** 2 + speed[k + 1] ** 2 + speed[k + 2] ** 2);
      dizziest = Math.max(dizziest, spin[k] ** 2 + spin[k + 1] ** 2 + spin[k + 2] ** 2);
    }
    still = fastest < REST_SPEED ** 2 && dizziest < REST_SPIN ** 2 ? still + 1 : 0;
  }

  /** Keeps where the bones of the bodies are: a point and a turn for each, and the lowest point of them all. */
  function record() {
    const frame = new Float32Array(count * 7 + 1);
    for (let i = 0; i < count; i++) {
      turn.fromArray(rotation as unknown as number[], i * 4);
      vector.fromArray(centers as unknown as number[], i * 3).applyQuaternion(turn);
      frame[i * 7] = position[i * 3] - vector.x;
      frame[i * 7 + 1] = position[i * 3 + 1] - vector.y;
      frame[i * 7 + 2] = position[i * 3 + 2] - vector.z;
      turn.toArray(frame as unknown as number[], i * 7 + 3);
    }
    place();
    let low = Infinity;
    for (let i = 0; i < shapes.length; i++) if (shapes[i].radius) low = Math.min(low, Math.min(ends[i * 6 + 1], ends[i * 6 + 4]) - shapes[i].radius);
    frame[count * 7] = low;
    frames.push(frame);
  }

  /** Whether the bodies are about where they were some steps ago. */
  function wedged() {
    const now = frames.length - 1;
    if (now < 2 * WEDGED_STEPS) return false;
    const a = frames[now - WEDGED_STEPS], b = frames[now];
    let sum = 0;
    for (let i = 0; i < count * 7; i += 7) sum += Math.hypot(b[i] - a[i], b[i + 1] - a[i + 1], b[i + 2] - a[i + 2]);
    return sum < WEDGED * count;
  }

  let floor = 0;
  const bones = [new THREE.Matrix4(), new THREE.Matrix4()];
  const scaling = new THREE.Vector3();

  return {
    /**
     * Starts a fall from where the bones are `now`, having been `before` a tenth of a second earlier, both as matrices of
     * the scene one after another. A `push` replaces their speed. Without any `ground` they fall on a floor at `height`.
     */
    start(now: Float32Array, before: Float32Array, thrust: THREE.Vector3, on: Ground | null, height: number) {
      ground = on;
      floor = height;
      frames = [];
      still = 0;
      region.makeEmpty();
      pulls.fill(0);
      for (let i = 0; i < count; i++) {
        bones[0].fromArray(now, i * 16).decompose(from, turn, scaling);
        bones[1].fromArray(before, i * 16).decompose(to, frameB, scaling);
        vector.fromArray(centers as unknown as number[], i * 3);
        end.copy(vector).applyQuaternion(turn).add(from).toArray(position as unknown as number[], i * 3);
        other.copy(vector).applyQuaternion(frameB).add(to);
        end.sub(other).multiplyScalar(10).toArray(speed as unknown as number[], i * 3);
        turn.toArray(rotation as unknown as number[], i * 4);
        frameB.invert().premultiply(turn);
        if (frameB.w < 0) frameB.set(-frameB.x, -frameB.y, -frameB.z, -frameB.w);
        const sine = Math.hypot(frameB.x, frameB.y, frameB.z);
        const rate = sine > 1e-9 ? 20 * Math.atan2(sine, frameB.w) / sine : 0;
        spin[i * 3] = frameB.x * rate;
        spin[i * 3 + 1] = frameB.y * rate;
        spin[i * 3 + 2] = frameB.z * rate;
      }
      if (thrust.lengthSq()) {
        orient();
        speed.fill(0);
        // The game's weight for a push, of which the bodies take their share by mass, and one of them the whole.
        const weight = 100 + (data.mass - 10) * 400 / 140;
        for (let i = 0; i < count; i++) {
          const share = weight * (data.pushed === i ? 1 : parts[i].mass / data.mass);
          if (data.pushed !== i) {
            turn.fromArray(rotation as unknown as number[], i * 4);
            end.fromArray(centers as unknown as number[], i * 3).applyQuaternion(turn).negate();
          } else end.set(0, 0, 0);
          push(i, end.x, end.y, end.z, thrust.x * share, thrust.y * share, thrust.z * share);
        }
      }
      record();
    },

    /** Where the bodies are some time into the fall, as `record` keeps them. */
    at(seconds: number, out: Float32Array) {
      const at = seconds / STEP;
      const next = Math.ceil(at);
      while (frames.length <= next && still < REST_STEPS) {
        step();
        record();
        if (wedged()) still = REST_STEPS;
      }
      const a = frames[Math.min(Math.floor(at), frames.length - 1)], b = frames[Math.min(next, frames.length - 1)];
      const t = at - Math.floor(at);
      for (let i = 0; i < a.length; i++) out[i] = a[i] + (b[i] - a[i]) * t;
      for (let i = 0; i < count && t; i++) {
        turn.fromArray(a, i * 7 + 3).slerp(frameB.fromArray(b, i * 7 + 3), t).toArray(out as unknown as number[], i * 7 + 3);
      }
    },
  };
}
