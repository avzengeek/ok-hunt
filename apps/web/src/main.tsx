import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Public Sans (US government open typeface, OFL). Bundled, so it works offline.
import '@fontsource-variable/public-sans';
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';
import { AuthGate } from './AuthGate';
import { applyTheme } from './theme';

// Apply the saved theme before the first render, so there's no flash.
applyTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthGate />
  </StrictMode>,
);

// The service worker makes the app open offline (see sw/sw.js). Only in the
// built app: during development it would keep serving stale files.
// Service workers need https:// (or localhost), which Tailscale Serve gives us.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('Service worker failed', err));
  });
}
