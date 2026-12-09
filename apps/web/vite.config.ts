import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development, Vite serves the React app on :5173 and forwards /api calls
// to the Node server on :3000. In production the Node server serves both.
export default defineConfig({
  plugins: [react()],
  // MapLibre alone is ~800 kB, so the default 500 kB warning always fires.
  build: { chunkSizeWarningLimit: 1500 },
  server: {
    host: true, // also listen on your LAN/Tailscale IP, so a phone can test it
    proxy: {
      '/api': 'http://127.0.0.1:3000',
    },
  },
});
