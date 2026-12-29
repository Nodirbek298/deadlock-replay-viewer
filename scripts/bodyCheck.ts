import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as THREE from 'three';

import type { Replay } from '../src/replay/types.ts';
import { createStatuses, statusLook, statusUniforms } from '../src/viewer/bodyStatus.ts';
import { createFlashes, flashUniforms } from '../src/viewer/damageFlash.ts';
import { compileEffect, STEP, System } from '../src/viewer/effectSim.ts';
import type { SystemData } from '../src/viewer/effectSim.ts';

const FX = 'public/game/fx';

function checkFlashes() {
  const rows = [
    // tick, kind, from, to, hero, handle
    [100, 0, 0, 1, 1, 71], [100, 3, 0, 1, 1, 71], [100, 0, 0, 1, 1, 71], [103, 0, 0, -1, -1, 90], [200, 1, 1, 1, 1, 71],
  ];
  const column = (i: number) => rows.map((row) => row[i]);
  const flashes = {
    tick: Uint32Array.from(column(0)), kind: Uint8Array.from(column(1)), from: Int8Array.from(column(2)), to: Int8Array.from(column(3)),
    hero: Int8Array.from(column(4)), handle: Uint32Array.from(column(5)), at: new Float32Array(rows.length * 3).fill(5),
  };
  const body = () => {
    const uniforms = flashUniforms(), group = new THREE.Object3D();
    group.position.set(10, 20, 30);
    return { group, model: { flash: () => uniforms }, uniforms };
  };
  const heroes = [body(), body()], unit = body();
  const update = createFlashes({ flashes, heroes, tickRate: 64 } as unknown as Replay, heroes, (handle) => handle === 90 ? unit : undefined);
  const [, { uniforms: { flash, flashPoint } }] = heroes;
  update(100, 0);
  assert.equal(Math.floor(flash.value.x), 3, 'the largest of those at once stays');
  assert.equal(flash.value.z, 12.5);
  assert.deepEqual(flashPoint.value.toArray().slice(0, 3), [15, 25, 35], 'it stays where the body was hit');
  const once = [...flash.value, ...flashPoint.value];
  update(103, 0);
  assert.ok(unit.uniforms.flash.value.x > 0 && flash.value.x > 3);
  update(100, 0);
  assert.deepEqual([...flash.value, ...flashPoint.value], once, 'a hit looks the same whenever it is drawn');
  assert.equal(unit.uniforms.flash.value.x, 0, 'going back takes it off');
  update(107, 0);
  assert.equal(flash.value.x, 0, 'it is over after a tenth of a second');
  update(200, 0);
  assert.equal(flash.value.x, 0, 'nobody sees the flashes of others');
  update(200, 1);
  assert.ok(flash.value.x > 1 && flashPoint.value.w === 0);
}

function checkStatuses() {
  const systems: Record<string, SystemData> = JSON.parse(gunzipSync(readFileSync(`${FX}/systems/status_fx.bin`)).toString());
  const compile = (path: string) => compileEffect((name) => systems[name], path, new Map())!;
  for (const path in systems) {
    const look = statusLook(compile(path))!;
    for (const name of [look.warp, ...look.images.map(([, image]) => image)]) assert.ok(!name || existsSync(`${FX}/textures/${name}.webp`), `texture ${name} of ${path}`);
  }
  const system = compile('particles/status_fx/status_fx_inferno_fire_bomb_charge.vpcf'), look = statusLook(system)!;
  look.warp = undefined;
  const root = new System(system, 1, { world: { eye: [0, 0, 0], ground: () => undefined }, bodies: [] });
  const run = (steps: number) => {
    for (let i = 0; i < steps; i++) root.step(STEP);
  };
  const body = statusUniforms(), texture = new THREE.Texture();
  const statuses = createStatuses(() => texture, () => {});
  run(32);
  const credit = statusLook(compile('particles/status_fx/status_fx_respawn_credit.vpcf'))!;
  const requested: string[] = [];
  const pending = createStatuses(name => { requested.push(name); return undefined; }, () => {});
  pending.show(() => body, credit, root, 0, 2);
  assert.deepEqual(requested, credit.images.map(([, name]) => name), 'request every layer on the first frame');
  assert.equal(body.statusSize.value.x, 0);
  pending.dispose();
  statuses.show(() => body, look, root, 5, 2);
  assert.deepEqual(body.statusSize.value.toArray(), [1, 50, 0]);
  assert.deepEqual(body.statusDrift.value.toArray(), [0, 0, 80]);
  assert.equal(body.statusGlow.value.z, 2, 'its detail glows');
  statuses.show(() => body, { ...look, mode: 1 }, root, 4, 2);
  assert.equal(body.statusGlow.value.z, 2, 'the last to start is the one that shows');
  statuses.clear();
  assert.equal(body.statusSize.value.x, 0);
  assert.equal(body.statusDetail.value, null, 'the body lets go of the images');
  root.end();
  run(200);
  statuses.show(() => body, look, root, 5, 2);
  assert.equal(body.statusSize.value.x, 0, 'nothing is left of it once it has ended');
}

export function checkBodies() {
  checkFlashes();
  checkStatuses();
}
