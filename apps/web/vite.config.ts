import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// Paths relative to this folder, wherever the build is started from.
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Builds the service worker (sw/sw.js) into the output as /sw.js, filling in
 * the list of every file this build produced and a version stamp. See the
 * comments in sw/sw.js.
 */
function serviceWorker(): Plugin {
  return {
    name: 'okhunt-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const assets = Object.keys(bundle)
        .filter((f) => f.startsWith('assets/'))
        .map((f) => `/${f}`);
      // Also save the icons and manifest so the installed app looks right offline.
      const extra = fs.readdirSync(here('public')).filter((f) => f !== 'sw.js').map((f) => `/${f}`);
      const source = fs
        .readFileSync(here('sw/sw.js'), 'utf8')
        .replace('__ASSETS__', JSON.stringify([...assets, ...extra]))
        .replace('__VERSION__', new Date().toISOString().replace(/\D/g, ''));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

// In development, Vite serves the React app on :5173 and forwards /api calls
// to the Node server on :3000. In production the Node server serves both.
export default defineConfig({
  plugins: [react(), serviceWorker()],
  // MapLibre alone is ~800 kB, so the default 500 kB warning always fires.
  build: { chunkSizeWarningLimit: 1500 },
  server: {
    host: true, // also listen on your LAN/Tailscale IP, so a phone can test it
    proxy: {
      '/api': 'http://127.0.0.1:3000',
    },
  },
});
