// Server entry point: migrate the database, then start listening.
import { config } from './config';
import { connect } from './db';
import { runMigrations } from './migrate';
import { ensureOwnerUser } from './users';
import { buildApp } from './app';

const sql = connect(config.databaseUrl);

const applied = await runMigrations(sql);
if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);
await ensureOwnerUser(sql);

const app = await buildApp({
  sql,
  tiles: { cacheDir: config.tileCacheDir, userAgent: config.tileUserAgent },
  photos: { dir: config.photosDir },
  webDistDir: config.webDistDir,
  logger: true,
});

await app.listen({ port: config.port, host: config.host });

// Docker sends SIGTERM on `docker compose down`; close cleanly.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    await app.close();
    await sql.end();
    process.exit(0);
  });
}
