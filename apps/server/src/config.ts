// All settings come from environment variables (Docker Compose sets them).
// Defaults make `npm run dev` work on a laptop with a local database.
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '../../..');

export const config = {
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? '127.0.0.1',
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://okhunt:okhunt@127.0.0.1:5432/okhunt',
  /** Where downloaded map tiles are cached on disk. */
  tileCacheDir: process.env.TILE_CACHE_DIR ?? path.join(repoRoot, 'data/tiles'),
  /** Uploaded photos. */
  photosDir: process.env.PHOTOS_DIR ?? path.join(repoRoot, 'data/photos'),
  tileUserAgent: process.env.TILE_USER_AGENT ?? 'ok-hunt self-hosted map (private use)',
  /** Built web app (apps/web/dist). If present, the server serves it too. */
  webDistDir: process.env.WEB_DIST_DIR ?? path.join(repoRoot, 'apps/web/dist'),
  /** Optional JSON file overriding forecast settings (ducks, deer, fish). */
  predictorConfigPath: process.env.PREDICTOR_CONFIG || undefined,
  /** Set FORECAST_WORKER=off to stop the 3-hourly weather downloads (e.g. while developing). */
  forecastWorker: process.env.FORECAST_WORKER !== 'off',
  /**
   * Sent to Apple's / Google's push services with each alert, so they can
   * contact whoever runs the server if something's wrong. Set PUSH_CONTACT
   * to "mailto:you@example.com" if you like; the default works.
   */
  pushContact: process.env.PUSH_CONTACT || 'mailto:ok-hunt@example.com',
  /**
   * Folder that may hold a custom logo (logo.png), turned into the app's
   * icons at start-up. Not in git: see src/branding.ts and the README.
   */
  brandingDir: process.env.BRANDING_DIR ?? path.join(repoRoot, 'branding'),
  /** Background behind the logo on home screen icons (CSS color). */
  iconBackground: process.env.ICON_BACKGROUND || '#e4e3d3',
  migrationsDir: path.resolve(import.meta.dirname, '../migrations'),
};
