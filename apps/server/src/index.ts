// Server entry point: migrate the database, then start listening.
import { config } from './config';
import { connect } from './db';
import { runMigrations } from './migrate';
import { ensureOwnerUser } from './users';
import { buildApp } from './app';
import { loadPredictorConfig, startForecastWorker } from './forecast/worker';
import { startMonitor } from './monitor';
import { startPlanAlerts } from './planAlerts';

const sql = connect(config.databaseUrl);

const applied = await runMigrations(sql);
if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);
await ensureOwnerUser(sql);

// Forecast settings: defaults + optional JSON file (see README).
const forecast = { fetchFn: fetch, ...loadPredictorConfig(config.predictorConfigPath) };
const push = { contact: config.pushContact };

const app = await buildApp({
  sql,
  tiles: { cacheDir: config.tileCacheDir, userAgent: config.tileUserAgent },
  photos: { dir: config.photosDir },
  forecast,
  push,
  webDistDir: config.webDistDir,
  branding: { dir: config.brandingDir, background: config.iconBackground },
  logger: true,
});

await app.listen({ port: config.port, host: config.host });
const stopWorker = config.forecastWorker ? startForecastWorker(sql, forecast, push, app.log) : () => {};
// Hourly health check; alerts admins' phones about backups, disk, forecasts.
const stopMonitor = startMonitor(sql, push, config.photosDir, app.log);
// Evening-before plan for everyone booked on a stand tomorrow (Milestone 10).
const stopPlans = startPlanAlerts(sql, push, app.log);

// Docker sends SIGTERM on `docker compose down`; close cleanly.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    stopWorker();
    stopMonitor();
    stopPlans();
    await app.close();
    await sql.end();
    process.exit(0);
  });
}
