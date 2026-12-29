import * as THREE from 'three';

import { recordedPose } from '../animation/recorded.ts';
import { Place } from '../animation/tasks.ts';
import { sampleHero } from '../replay/sample.ts';
import type { HeroState } from '../replay/sample.ts';
import { DASH } from '../replay/types.ts';
import type { HeroTrack, Replay } from '../replay/types.ts';
import { SPRITE_LIGHT } from './grade.ts';
import { HERO_ORDER } from './heroModel.ts';
import type { HeroModel } from './heroModel.ts';
import { particles, SPRITE, SPRITE_GLSL } from './sprites.ts';

const POINTS = 25;
/** Seconds that the flame of a boot lasts, and its largest radius. */
const LIFE = 0.33;
const RADIUS = 6;
/** Units per second at which a boot blows it out, and what is left of that after a second. */
const BLOW = 150;
const SLOWED = 0.9 ** 30;
/** Farthest that a dash can carry him between two points of the flame. */
const JUMP = 100;
const END_GLOW = 0.09;
const BOOTS = ['jet_0_L', 'jet_0_R'];
const UP = new THREE.Vector3(0, 0, 1);
const PLASMA = 'particle-beam_plasma_03';

function jetHistory(replay: Replay, hero: HeroTrack, { library, object }: HeroModel) {
  if (!library) return;
  const bones = BOOTS.map(name => library.bones.indexOf(name));
  const read = recordedPose(library, hero, replay.topologies);
  if (!read || bones.includes(-1)) return;
  const place = new Place(), rotation = new THREE.Quaternion();
  const frames = Array.from({ length: POINTS + 1 }, () => ({
    sample: -1, valid: false, jets: bones.map(() => ({ point: new THREE.Vector3(), axis: new THREE.Vector3() })),
  }));
  return (point: THREE.Vector3, boot: number, sample: number, offset: number, slot: number) => {
    const frame = frames[slot];
    if (frame.sample !== sample) {
      frame.sample = sample;
      const pose = read(sample);
      frame.valid = !!pose;
      if (pose) for (const [i, jet] of frame.jets.entries()) {
        place.read(pose, library.parents, bones[i]);
        jet.point.fromArray(place.position).applyMatrix4(object.matrix);
        rotation.fromArray(place.rotation);
        jet.axis.set(i ? -1 : 1, 0, 0).applyQuaternion(rotation).transformDirection(object.matrix);
      }
    }
    if (!frame.valid) return false;
    const jet = frame.jets[boot];
    point.copy(jet.point).addScaledVector(jet.axis, offset);
    return true;
  };
}

/** The jets of Shiv's boots while he dashes. */
export function createDashTrails(replay: Replay, world: THREE.Group,
  heroes: { hero: HeroTrack; group: THREE.Group; model: HeroModel | null; timeline?: { turnAt(sample: number): number } }[],
  texture?: (name: string) => THREE.Texture | undefined) {
  const shiv = heroes.find(({ hero }) => hero.heroId === 19);
  if (!shiv) return () => {};
  const jets = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { particles: { value: particles } },
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    vertexShader: `
      varying vec2 offset;
      varying float strength;
      void main() {
        offset = position.xy;
        vec4 center = modelViewMatrix * instanceMatrix[3];
        strength = instanceMatrix[1].y * smoothstep(12.0, 55.0, -center.z);
        center.xy += offset * instanceMatrix[0].x;
        gl_Position = projectionMatrix * center;
      }`,
    fragmentShader: `
      varying vec2 offset;
      varying float strength;
      ${SPRITE_GLSL}
      void main() {
        gl_FragColor = vec4(${SPRITE_LIGHT} * vec3(0.01, 1.0, 0.73) * particle(${SPRITE.disc}.0, offset) * strength, 1.0);
      }`,
  }), 2);
  jets.frustumCulled = jets.visible = false;
  jets.renderOrder = HERO_ORDER + 1;

  const geometry = new THREE.BufferGeometry();
  const places = new THREE.BufferAttribute(new Float32Array(2 * POINTS * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const ways = new THREE.BufferAttribute(new Float32Array(2 * POINTS * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage);
  /** Half the width with the side as its sign, the distance along the ribbon and the strength. */
  const looks = new THREE.BufferAttribute(new Float32Array(2 * POINTS * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', places).setAttribute('way', ways).setAttribute('look', looks);
  const links = new THREE.BufferAttribute(new Uint16Array(2 * (POINTS - 1) * 6), 1).setUsage(THREE.DynamicDrawUsage);
  geometry.setIndex(links);
  const flame = texture ? texture(PLASMA) : typeof document === 'undefined' ? new THREE.Texture()
    : new THREE.TextureLoader().load(`game/fx/textures/${PLASMA}.webp`);
  if (!texture && flame) {
    flame.wrapS = flame.wrapT = THREE.RepeatWrapping;
    flame.flipY = false;
  }
  const ribbons = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    uniforms: { flame: { value: flame } },
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: `
      attribute vec3 way, look;
      varying vec3 at;
      void main() {
        vec4 center = modelViewMatrix * vec4(position, 1.0);
        vec3 side = cross((modelViewMatrix * vec4(way, 0.0)).xyz, center.xyz);
        center.xyz += side * (look.x / max(length(side), 0.0001));
        at = vec3(step(0.0, look.x), -look.y / 100.0, look.z * smoothstep(12.0, 55.0, -center.z));
        gl_Position = projectionMatrix * center;
      }`,
    fragmentShader: `
      uniform sampler2D flame;
      varying vec3 at;
      void main() {
        gl_FragColor = vec4(${SPRITE_LIGHT} * vec3(0.0, 0.8, 0.3) * texture2D(flame, at.xy).a * at.z, 1.0);
      }`,
  }));
  ribbons.frustumCulled = ribbons.visible = false;
  ribbons.renderOrder = HERO_ORDER + 1;
  world.add(jets, ribbons);

  const step = replay.ticksPerSample;
  const span = LIFE * replay.tickRate, spacing = span / (POINTS - 1);
  const { hero, group, timeline } = shiv;
  const jet = new THREE.Vector3();
  const blow = new THREE.Vector3();
  const point = new THREE.Vector3();
  const before = new THREE.Vector3();
  const way = new THREE.Vector3();
  const frame = new THREE.Matrix4();
  const toWorld = new THREE.Matrix4();
  const past = {} as HeroState;
  let sockets: (THREE.Object3D | undefined)[] | undefined;
  let history: ReturnType<typeof jetHistory>;
  return (tick: number) => {
    jets.visible = ribbons.visible = false;
    jets.count = 0;
    const { model } = shiv;
    const at = Math.floor(tick / step);
    if (!model?.object.visible || !group.visible || !hero.health[at]) return;
    let last = at;
    while (last >= 0 && !(hero.moves[last] & DASH)) {
      if (tick - (last + 1) * step >= span || !hero.health[last]) return;
      last--;
    }
    if (last < 0) return;
    const end = Math.min(tick, (last + 1) * step), over = tick - end;
    const first = Math.ceil(end / spacing);
    const glow = 1 - THREE.MathUtils.smoothstep(over / replay.tickRate, 0, END_GLOW);
    if (!sockets) {
      sockets = BOOTS.map(name => model.object.getObjectByName(name));
      history = jetHistory(replay, hero, model);
    }
    world.updateWorldMatrix(true, false);
    toWorld.copy(world.matrixWorld).invert();
    const { scale } = group;
    let count = 0;
    looks.array.fill(0);
    places.array.fill(0);
    for (const [boot, socket] of sockets.entries()) {
      if (!socket) continue;
      socket.updateWorldMatrix(true, false);
      jet.setFromMatrixPosition(socket.matrixWorld).applyMatrix4(toWorld);
      // The right one is mounted the other way round.
      blow.setFromMatrixColumn(socket.matrixWorld, 0).multiplyScalar(boot ? -1 : 1).transformDirection(toWorld);
      if (glow) {
        frame.makeScale(10 * scale.x, glow * 1.15, 1).setPosition(jet);
        jets.setMatrixAt(jets.count++, frame);
      }
      let length = 0;
      let connected = false, emitted = last;
      let i = 0;
      for (; i < POINTS; i++) {
        // Keep the interior points at fixed emission times even between ticks and on rewind.
        const index = first - i;
        const when = i === 0 ? end : i === POINTS - 1 ? tick - span : index * spacing;
        if (when < tick - span || when < 0) break;
        // A second dash can start before the first flame fades, even between two points.
        while (emitted * step > when && hero.health[emitted]) {
          emitted--;
          if (!(hero.moves[emitted] & DASH)) connected = false;
        }
        if (!hero.health[emitted]) break;
        if (!(hero.moves[emitted] & DASH)) continue;
        const age = (tick - when) / replay.tickRate;
        const offset = BLOW * (1 - SLOWED ** age) / -Math.log(SLOWED) - 3.5;
        if (!age) point.copy(jet).addScaledVector(blow, offset * scale.x);
        else {
          sampleHero(replay, hero, when, past);
          const sample = when / step;
          let yaw = THREE.MathUtils.degToRad(past.bodyYaw + (timeline?.turnAt(sample) ?? 0));
          const slot = i === 0 ? POINTS : i === POINTS - 1 ? POINTS - 1 : index % (POINTS - 1);
          if (history?.(point, boot, sample, offset, slot)) point.multiplyScalar(scale.x);
          else {
            point.copy(jet).sub(group.position).addScaledVector(blow, offset * scale.x);
            yaw -= group.rotation.z;
          }
          point.applyAxisAngle(UP, yaw);
          point.x += past.x;
          point.y += past.y;
          point.z += past.z;
        }
        if (connected) {
          way.subVectors(point, before);
          if (way.length() > JUMP) break;
          length += way.length();
          const v = (boot * POINTS + i - 1) * 2;
          links.array[count++] = v;
          links.array[count++] = v + 1;
          links.array[count++] = v + 2;
          links.array[count++] = v + 2;
          links.array[count++] = v + 1;
          links.array[count++] = v + 3;
        } else {
          connected = true;
          length = 0;
          way.copy(blow);
        }
        before.copy(point);
        const life = age / LIFE;
        const radius = RADIUS * scale.x * Math.min(1, life / 0.25) ** 0.3 * (1 - THREE.MathUtils.clamp((life - 0.33) / 0.67, 0, 1));
        const strength = 0.6 * (1 - THREE.MathUtils.smoothstep(life, 0.5, 1));
        for (let side = 0; side < 2; side++) {
          const v = (boot * POINTS + i) * 2 + side;
          places.setXYZ(v, point.x, point.y, point.z);
          ways.setXYZ(v, way.x, way.y, way.z);
          looks.setXYZ(v, side ? radius : -radius, length, strength);
        }
      }
      for (let v = (boot * POINTS + i) * 2; v < (boot + 1) * POINTS * 2; v++) places.setXYZ(v, before.x, before.y, before.z);
    }
    geometry.setDrawRange(0, count);
    ribbons.visible = count > 0;
    jets.visible = jets.count > 0;
    if (jets.visible) jets.instanceMatrix.needsUpdate = true;
    if (ribbons.visible && texture) {
      const image = texture(PLASMA);
      ribbons.visible = !!image;
      ribbons.material.uniforms.flame.value = image;
    }
    if (ribbons.visible) links.needsUpdate = places.needsUpdate = ways.needsUpdate = looks.needsUpdate = true;
  };
}
