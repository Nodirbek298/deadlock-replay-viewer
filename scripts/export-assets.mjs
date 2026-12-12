// Stub asset pipeline: exports the Deadlock map and hero models to glTF from a
// local install with Source2Viewer-CLI (https://github.com/ValveResourceFormat/ValveResourceFormat).
// Output goes to public/game/, which is gitignored. Valve assets must never be
// committed or deployed.
//
//   node scripts/export-assets.mjs --game "<Steam>/steamapps/common/Deadlock" [--cli <path>] [--map dl_midtown] [--dry-run]
//
// TODO: Draco-compress the output and write a manifest the viewer can load.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values: options } = parseArgs({
  options: {
    game: { type: 'string', default: process.env.DEADLOCK_DIR },
    cli: { type: 'string', default: 'Source2Viewer-CLI' },
    map: { type: 'string', default: 'dl_midtown' },
    'dry-run': { type: 'boolean', default: false },
  },
});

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
const gltf = ['--gltf_export_format', 'glb', '--gltf_export_materials', '--gltf_textures_adapt'];

const jobs = {
  map: ['--input', mapPackage, '--vpk_extensions', 'vmap_c', ...gltf],
  // The prefix covers both models/heroes_wip/ and models/heroes_staging/.
  heroes: [
    '--input', join(citadel, 'pak01_dir.vpk'),
    '--vpk_filepath', 'models/heroes',
    '--vpk_extensions', 'vmdl_c',
    '--gltf_export_animations',
    ...gltf,
  ],
};

for (const [name, args] of Object.entries(jobs)) {
  const command = [...args, '--output', join(output, name)];
  console.log(`${options.cli} ${command.join(' ')}`);
  if (options['dry-run']) continue;

  const { status, error } = spawnSync(options.cli, command, { stdio: 'inherit' });
  if (error) fail(`Could not run ${options.cli} (${error.message}). Pass its location with --cli <path>.`);
  if (status !== 0) fail(`The ${name} export failed with exit code ${status}.`);
}
