import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

function assetHashes() {
  const files = readdirSync('public/game', { recursive: true, encoding: 'utf8' }).filter((file) => /\.(glb|bin)$/.test(file));
  return Object.fromEntries(files.map((file) => [
    `game/${file.replaceAll('\\', '/')}`,
    createHash('sha256').update(readFileSync(`public/game/${file}`)).digest('hex'),
  ]));
}

export default defineConfig(({ command }) => ({
  // Relative base so the build works under any GitHub Pages project path.
  base: './',
  worker: { format: 'es' },
  define: command === 'build' ? { __ASSET_HASHES__: assetHashes() } : {},
}));
