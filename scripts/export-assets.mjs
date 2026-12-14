// Exports the Deadlock map from a local install to public/game/map.glb with
// Source2Viewer-CLI (https://github.com/ValveResourceFormat/ValveResourceFormat).
//
//   node scripts/export-assets.mjs --game "<Steam>/steamapps/common/Deadlock" --cli <path to Source2Viewer-CLI> [--map dl_midtown] [--heroes] [--dry-run]
//
// The map's render meshes come out above 2 GiB, so this uses its collision mesh,
// Draco-compressed.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { NodeIO } from '@gltf-transform/core';
import { KHRONOS_EXTENSIONS } from '@gltf-transform/extensions';
import { draco, join as joinPrimitives, prune, weld } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';

const { values: options } = parseArgs({
  options: {
    game: { type: 'string', default: process.env.DEADLOCK_DIR },
    cli: { type: 'string', default: 'Source2Viewer-CLI' },
    map: { type: 'string', default: 'dl_midtown' },
    heroes: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
  },
});

// Collision groups that are invisible in game: clip brushes, sky, camera and line-of-sight blockers.
const HIDDEN_GROUPS = /clip|sky|passbullets|BlockCamera|^physics_blocklos/;

// Half-size of the kept area. Heroes reach about ±9,600 x and ±10,400 y on dl_midtown;
// beyond that are backdrop slabs and closed-off rooms tens of thousands of units out.
const KEEP_EXTENT = [11000, 12000];

/** Clips triangles to |x| <= KEEP_EXTENT[0], |y| <= KEEP_EXTENT[1]. Returns unindexed positions. */
function clipToExtent(positions, indices) {
  const out = [];
  const vertex = (i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  for (let t = 0; t < indices.length; t += 3) {
    let polygon = [vertex(indices[t]), vertex(indices[t + 1]), vertex(indices[t + 2])];
    for (const axis of [0, 1]) {
      for (const sign of [-1, 1]) {
        const inside = (p) => sign * p[axis] <= KEEP_EXTENT[axis];
        const next = [];
        polygon.forEach((p, i) => {
          const q = polygon[(i + 1) % polygon.length];
          if (inside(p)) next.push(p);
          if (inside(p) !== inside(q)) {
            const s = (sign * KEEP_EXTENT[axis] - p[axis]) / (q[axis] - p[axis]);
            next.push(p.map((v, k) => v + (q[k] - v) * s));
          }
        });
        polygon = next;
      }
    }
    for (let i = 1; i + 1 < polygon.length; i++) out.push(...polygon[0], ...polygon[i], ...polygon[i + 1]);
  }
  return new Float32Array(out);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!options.game) fail('Pass --game <Deadlock install directory> or set DEADLOCK_DIR.');
const citadel = join(options.game, 'game', 'citadel');
if (!existsSync(citadel)) fail(`Not a Deadlock install: ${citadel} does not exist.`);

const mapPackage = join(citadel, 'maps', `${options.map}.vpk`);
if (!existsSync(mapPackage)) {
  const available = readdirSync(join(citadel, 'maps')).filter((name) => name.endsWith('.vpk'));
  fail(`Map "${options.map}" not found. Available: ${available.join(', ') || 'none'}`);
}

const output = resolve(import.meta.dirname, '..', 'public', 'game');

function runCli(args) {
  console.log(`${options.cli} ${args.join(' ')}`);
  if (options['dry-run']) return;
  const { status, error } = spawnSync(options.cli, args, { stdio: ['ignore', 'ignore', 'inherit'] });
  if (error) fail(`Could not run ${options.cli} (${error.message}). Pass its location with --cli <path>.`);
  if (status !== 0) fail(`${options.cli} failed with exit code ${status}.`);
}

const raw = mkdtempSync(join(tmpdir(), 'deadlock-export-'));
try {
  runCli([
    '--input', mapPackage,
    '--vpk_filepath', `maps/${options.map}/world_physics.vmdl_c`,
    '--gltf_export_format', 'glb',
    '--output', raw,
  ]);

  if (!options['dry-run']) {
    const io = new NodeIO()
      .registerExtensions(KHRONOS_EXTENSIONS)
      .registerDependencies({ 'draco3d.encoder': await draco3d.createEncoderModule() });

    const document = await io.read(join(raw, 'maps', options.map, 'world_physics_physics.glb'));
    for (const node of document.getRoot().listNodes()) {
      const mesh = node.getMesh();
      if (mesh && HIDDEN_GROUPS.test(mesh.getName())) {
        node.dispose();
        continue;
      }
      // Drop the exporter's meters/Y-up conversion so the map shares replay coordinates.
      node.setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]).setScale([1, 1, 1]);
      for (const primitive of mesh?.listPrimitives() ?? []) {
        const positions = clipToExtent(primitive.getAttribute('POSITION').getArray(), primitive.getIndices().getArray());
        primitive
          .setAttribute('NORMAL', null)
          .setAttribute('TEXCOORD_0', null)
          .setAttribute('POSITION', document.createAccessor().setType('VEC3').setArray(positions))
          .setIndices(null);
      }
    }

    await document.transform(
      prune(),
      weld(),
      joinPrimitives(),
      prune(),
      draco({ quantizePosition: 16 }),
    );

    mkdirSync(output, { recursive: true });
    const file = join(output, 'map.glb');
    await io.write(file, document);
    console.log(`Wrote ${file} (${(statSync(file).size / 2 ** 20).toFixed(1)} MiB)`);
  }

  // TODO: stage 3 hero models. Untested beyond the CLI options parsing.
  if (options.heroes) {
    runCli([
      '--input', join(citadel, 'pak01_dir.vpk'),
      '--vpk_filepath', 'models/heroes',
      '--vpk_extensions', 'vmdl_c',
      '--gltf_export_format', 'glb',
      '--gltf_export_animations',
      '--gltf_export_materials',
      '--gltf_textures_adapt',
      '--output', join(output, 'heroes'),
    ]);
  }
} finally {
  rmSync(raw, { recursive: true, force: true });
}
