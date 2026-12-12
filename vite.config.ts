import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the build works under any GitHub Pages project path.
  base: './',
  worker: { format: 'es' },
});
