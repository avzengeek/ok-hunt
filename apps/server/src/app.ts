// Builds the Fastify app. Kept separate from index.ts (which starts listening)
// so tests can create an app and send it fake requests without a real port.
import fs from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { brandingRoutes } from './branding';
import fastifyCookie from '@fastify/cookie';
import { ZodError } from 'zod';
import type { Sql } from './db';
import { HttpError } from './errors';
import { propertyRoutes } from './routes/properties';
import { pinRoutes } from './routes/pins';
import { tileRoutes, type TileOptions } from './routes/tiles';
import { authRoutes } from './routes/auth';
import { userRoutes } from './routes/users';
import { huntLogRoutes } from './routes/huntLogs';
import { weatherRoutes, type WeatherOptions } from './routes/weather';
import { photoRoutes, type PhotoOptions } from './routes/photos';
import { registerAuthHook, requireAdmin } from './auth';
import { predictionRoutes } from './routes/predictions';
import { syncRoutes } from './routes/sync';
import type { ForecastDeps } from './forecast/worker';
import { trackRoutes } from './routes/tracks';
import { standAssignmentRoutes } from './routes/standAssignments';
import { collectHealth } from './monitor';
import { pushRoutes } from './routes/push';
import { windRoutes } from './routes/wind';
import { seasonRoutes } from './routes/seasons';
import type { PushDeps } from './push';

export interface AppOptions {
  sql: Sql;
  tiles: TileOptions;
  photos: PhotoOptions;
  weather?: WeatherOptions;
  forecast: ForecastDeps;
  push: PushDeps;
  /** Folder with the built web app, served at "/" when it exists. */
  webDistDir?: string;
  /** Optional folder with a custom logo (see branding.ts) and its icon background. */
  branding?: { dir?: string; background: string };
  logger?: boolean;
}

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? false,
    // Boundaries can have many points; allow request bodies up to 5 MB.
    bodyLimit: 5 * 1024 * 1024,
    // Behind Tailscale Serve (or any proxy), trust its X-Forwarded-* headers
    // so we see the real client address and whether it used https.
    trustProxy: true,
  });

  await app.register(fastifyCookie);
  // Every /api request (except login itself) must come from a signed-in user.
  registerAuthHook(app, opts.sql);

  // Turn our errors into clean JSON responses instead of generic 500s.
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: 'Invalid input', issues: err.issues });
    }
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send({ error: err.message });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.status(status).send({ error: (err as Error).message });
    req.log.error(err);
    return reply.status(500).send({ error: 'Something went wrong on the server' });
  });

  app.get('/api/health', async () => {
    await opts.sql`SELECT 1`;
    return { ok: true, time: new Date().toISOString() };
  });

  // Admins: backups, disk space, forecasts (see monitor.ts).
  app.get('/api/admin/health', async (req) => {
    requireAdmin(req);
    return collectHealth(opts.sql, opts.photos.dir);
  });

  await propertyRoutes(app, opts.sql);
  await pinRoutes(app, opts.sql);
  await tileRoutes(app, opts.tiles);
  await authRoutes(app, opts.sql);
  await userRoutes(app, opts.sql);
  await huntLogRoutes(app, opts.sql);
  await weatherRoutes(app, opts.weather);
  await photoRoutes(app, opts.sql, opts.photos);
  await predictionRoutes(app, opts.sql, opts.forecast);
  await syncRoutes(app, opts.sql);
  await trackRoutes(app, opts.sql);
  await standAssignmentRoutes(app, opts.sql);
  await pushRoutes(app, opts.sql, opts.push);
  await windRoutes(app, opts.sql, opts.forecast.now);
  await seasonRoutes(app, opts.sql);

  // In production the same server also serves the web app, so there's only
  // one thing to run and one port to expose.
  // A custom logo (kept out of git) replaces the built-in icons.
  if (opts.branding) await brandingRoutes(app, opts.branding.dir, opts.branding.background);
  if (opts.webDistDir && fs.existsSync(opts.webDistDir)) {
    await app.register(fastifyStatic, {
      root: opts.webDistDir,
      // Files in /assets/ have a content hash in their name, so they never
      // change: let browsers keep them for a year. Everything else (the page,
      // sw.js, the manifest) must be re-checked so updates reach phones.
      setHeaders(res, filePath) {
        res.header('Cache-Control', /[\\/]assets[\\/]/.test(filePath) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
    // Any unknown non-API URL gets index.html (the React app handles routing).
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) return reply.sendFile('index.html');
      return reply.status(404).send({ error: 'Not found' });
    });
  }

  return app;
}
