import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig(({ mode }) => ({
  root: here('.'),
  base: './', // Forge serves the app from a nested path.
  plugins: [react()],
  build: { outDir: here('../static/build'), emptyOutDir: true, target: 'es2022' },
  // `npm run demo` swaps Jira for a stand-in that runs the real backend code on sample data.
  resolve: { alias: mode === 'demo' ? { '@forge/bridge': here('demo/bridge.js') } : {} },
  server: { port: 5178, strictPort: true, fs: { allow: [here('..')] } },
}));
