import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { defineConfig } from 'vite';

import { splitMap } from './scripts/split-map.ts';

const MAP = 'game/map.glb';

export default defineConfig(async ({ command }) => {
  // Relative base so the build works under any GitHub Pages project path.
  const config = { base: './', worker: { format: 'es' as const } };
  if (command !== 'build') return config;

  const parts = (await splitMap(readFileSync(`public/${MAP}`))).map((bytes, i) => ({ url: `game/map-${i + 1}.glb`, bytes }));
  const hashes: Record<string, string> = {};
  const add = (url: string, bytes: Buffer) => (hashes[url] = createHash('sha256').update(bytes).digest('hex'));
  for (const { url, bytes } of parts) add(url, bytes);
  for (const file of readdirSync('public/game', { recursive: true, encoding: 'utf8' })) {
    const url = `game/${file.replaceAll('\\', '/')}`;
    if (/\.(glb|bin)$|^game\/light/.test(url) && url !== MAP) add(url, readFileSync(`public/${url}`));
  }
  return {
    ...config,
    define: { __ASSET_HASHES__: hashes },
    plugins: [{
      name: 'split-map',
      closeBundle() {
        for (const { url, bytes } of parts) writeFileSync(`dist/${url}`, bytes);
        rmSync(`dist/${MAP}`);
      },
    }],
  };
});
