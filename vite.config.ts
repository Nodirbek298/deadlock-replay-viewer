import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

export default defineConfig(({ command }) => {
  // The viewer finds the parts of the map by these names. Only builds store files by their content.
  const hashes: Record<string, string> = {};
  for (const file of readdirSync('public/game', { recursive: true, encoding: 'utf8' })) {
    const url = `game/${file.replaceAll('\\', '/')}`;
    if (!/\.(glb|bin)$|^game\/(light|units\/pictures\/|fx\/(index|models\.))/.test(url)) continue;
    hashes[url] = command === 'build' ? createHash('sha256').update(readFileSync(`public/${url}`)).digest('hex') : '';
  }
  return {
    // Relative base so the build works under any GitHub Pages project path.
    base: './',
    worker: { format: 'es' },
    define: { __ASSET_HASHES__: hashes },
  };
});
