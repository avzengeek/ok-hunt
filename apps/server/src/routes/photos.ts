// Photos on pins and hunt logs.
//
//   GET    /api/photos?pin_id=…  or  ?hunt_log_id=…
//   PUT    /api/photos/:id        upsert the photo's RECORD (JSON, last-write-wins)
//   PUT    /api/photos/:id/file   upload the image itself (raw bytes, Content-Type image/…)
//   GET    /api/photos/:id/file   the image (login required, like every /api URL)
//   DELETE /api/photos/:id        soft delete
//
// WHY two steps: the record is small and syncs like any other record; the
// image is big and may be uploaded later (Milestone 4: a photo taken with no
// signal shows up for everyone once the phone reconnects).
//
// Files live in the photos volume as <year>/<id>.<ext>. The app shrinks
// images before upload (about 2000 px, ~0.5 MB), so the server never needs an
// image library. A deleted photo's file is kept on disk (like the database
// row), so a mistaken delete can still be undone from a backup.
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { deleteInputSchema, MAX_PHOTO_BYTES, PHOTO_MIME_TYPES, photoInputSchema, type Photo } from '@ok-hunt/shared';
import type { Sql } from '../db';
import { currentUserId } from '../auth';
import { HttpError } from '../errors';

export interface PhotoOptions {
  dir: string;
}

const idParams = z.object({ id: z.uuid() });
const listQuery = z.union([
  z.object({ pin_id: z.uuid() }),
  z.object({ hunt_log_id: z.uuid() }),
]);

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** Check the first bytes really are the image type the browser claimed. */
function looksLike(mime: string, b: Buffer) {
  if (mime === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (mime === 'image/png') return b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  if (mime === 'image/webp') return b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP';
  return false;
}

export function selectPhotos(sql: Sql) {
  return sql`
    SELECT ph.id, ph.property_id, ph.pin_id, ph.hunt_log_id, ph.caption, ph.taken_at, ph.width, ph.height, ph.tags,
           (ph.file_path IS NOT NULL) AS has_file, ph.mime_type, ph.size_bytes,
           ph.created_at, ph.updated_at, ph.deleted_at, ph.created_by, ph.server_seq,
           u.display_name AS created_by_name
    FROM photos ph
    LEFT JOIN users u ON u.id = ph.created_by`;
}

async function getPhoto(sql: Sql, id: string): Promise<(Photo & { file_path?: string }) | undefined> {
  const [row] = await sql<Photo[]>`${selectPhotos(sql)} WHERE ph.id = ${id}`;
  return row;
}

export async function photoRoutes(app: FastifyInstance, sql: Sql, opts: PhotoOptions) {
  // Accept raw image bodies (only the upload route uses them).
  app.addContentTypeParser([...PHOTO_MIME_TYPES], { parseAs: 'buffer', bodyLimit: MAX_PHOTO_BYTES }, (_req, body, done) =>
    done(null, body),
  );

  app.get('/api/photos', async (req) => {
    const q = listQuery.parse(req.query);
    return sql<Photo[]>`
      ${selectPhotos(sql)}
      WHERE ph.deleted_at IS NULL AND ${'pin_id' in q ? sql`ph.pin_id = ${q.pin_id}` : sql`ph.hunt_log_id = ${q.hunt_log_id}`}
      ORDER BY coalesce(ph.taken_at, ph.created_at)`;
  });

  app.put('/api/photos/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const p = photoInputSchema.parse(req.body);
    const userId = currentUserId(req);

    // The pin or log must exist and be on the stated property.
    const [parent] = p.pin_id
      ? await sql`SELECT property_id, deleted_at FROM pins WHERE id = ${p.pin_id}`
      : await sql`SELECT property_id, deleted_at FROM hunt_logs WHERE id = ${p.hunt_log_id}`;
    if (!parent || parent.deleted_at || parent.property_id !== p.property_id) {
      throw new HttpError(400, 'That pin or hunt log does not exist (or was deleted).');
    }

    const rows = await sql`
      INSERT INTO photos (id, property_id, pin_id, hunt_log_id, caption, taken_at, width, height, tags, updated_at, created_by, updated_by)
      VALUES (${id}, ${p.property_id}, ${p.pin_id}, ${p.hunt_log_id}, ${p.caption}, ${p.taken_at},
              ${p.width}, ${p.height}, ${p.tags}::text[], ${p.updated_at}, ${userId}, ${userId})
      ON CONFLICT (id) DO UPDATE SET
        caption = EXCLUDED.caption, taken_at = EXCLUDED.taken_at, tags = EXCLUDED.tags,
        width = coalesce(EXCLUDED.width, photos.width), height = coalesce(EXCLUDED.height, photos.height),
        updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by
        -- A photo can't be moved to another pin/log; only its caption etc. change.
      WHERE photos.deleted_at IS NULL AND photos.updated_at <= EXCLUDED.updated_at
      RETURNING id`;
    if (!rows.length) req.log.warn({ id, updated_at: p.updated_at }, 'Ignored older edit of %s', 'photo');
    return { applied: rows.length > 0, record: await getPhoto(sql, id) };
  });

  app.put('/api/photos/:id/file', async (req) => {
    const { id } = idParams.parse(req.params);
    currentUserId(req);
    const mime = (req.headers['content-type'] ?? '').split(';')[0];
    const body = req.body;
    if (!Buffer.isBuffer(body) || !(PHOTO_MIME_TYPES as readonly string[]).includes(mime)) {
      throw new HttpError(415, 'Send a JPEG, PNG or WebP image.');
    }
    if (!looksLike(mime, body)) throw new HttpError(400, `That file is not a real ${EXT[mime].toUpperCase()} image.`);

    const [row] = await sql`SELECT created_at, deleted_at FROM photos WHERE id = ${id}`;
    if (!row || row.deleted_at) throw new HttpError(404, 'Save the photo record first.');

    const rel = path.join(String(new Date(row.created_at).getUTCFullYear()), `${id}.${EXT[mime]}`);
    const full = path.join(opts.dir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    // Write to a temp name, then rename: a crash mid-write never leaves half a photo.
    const tmp = `${full}.${process.pid}.tmp`;
    await fs.writeFile(tmp, body);
    await fs.rename(tmp, full);
    await sql`UPDATE photos SET file_path = ${rel}, mime_type = ${mime}, size_bytes = ${body.length} WHERE id = ${id}`;
    return getPhoto(sql, id);
  });

  app.get('/api/photos/:id/file', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const [row] = await sql`SELECT file_path, mime_type, deleted_at FROM photos WHERE id = ${id}`;
    if (!row || row.deleted_at || !row.file_path) throw new HttpError(404, 'Photo not found');
    reply.header('Content-Type', row.mime_type);
    // "private": only this browser may cache it (never a shared proxy).
    reply.header('Cache-Control', 'private, max-age=604800');
    return reply.send(createReadStream(path.join(opts.dir, row.file_path)));
  });

  app.delete('/api/photos/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const { deleted_at } = deleteInputSchema.parse(req.body ?? {});
    const userId = currentUserId(req);
    const rows = await sql`
      UPDATE photos SET deleted_at = ${deleted_at}, updated_at = GREATEST(updated_at, ${deleted_at}::timestamptz), updated_by = ${userId}
      WHERE id = ${id} AND deleted_at IS NULL
      RETURNING id`;
    const record = await getPhoto(sql, id);
    if (!record) throw new HttpError(404, 'Photo not found');
    return { applied: rows.length > 0, record };
  });
}
