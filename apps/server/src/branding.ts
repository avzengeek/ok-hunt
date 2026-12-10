// Custom logo, kept OUT of git.
//
// The repo is public, so a logo you don't own the rights to (a team logo,
// say) must not be committed. Instead you put ONE image in a folder on the
// server (`branding/logo.png` next to docker-compose.yml; that folder is in
// .gitignore), and at start-up this file makes every icon the app needs from
// it, in memory:
//
//   /icon-192.png, /icon-512.png   home screen icon (Android, desktop)
//   /icon-maskable-512.png         Android "adaptive" icon: the phone crops it
//                                  to a circle or squircle, so the logo gets
//                                  more padding to stay inside the safe zone
//   /apple-touch-icon.png          iPhone home screen; iOS paints transparent
//                                  areas black, so it gets a solid background
//   /favicon.svg                   browser tab (sent as a PNG; browsers go by
//                                  the Content-Type, not the file name)
//   /logo.png                      the logo alone, for the sign-in screen
//
// No logo file: none of these routes are added, so the built-in icons from
// apps/web/public are served as usual (and /logo.png is a 404, which the
// sign-in screen takes as "no logo").
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { FastifyInstance } from 'fastify';

/** File names looked for, in this order. */
export const LOGO_FILES = ['logo.png', 'logo.webp', 'logo.jpg', 'logo.jpeg', 'logo.svg'];

/** url → PNG bytes. */
export type IconSet = Map<string, Buffer>;

/** Finds the logo in `dir`, or null if there isn't one. */
export function findLogo(dir: string | undefined): string | null {
  if (!dir) return null;
  for (const name of LOGO_FILES) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

/**
 * One square icon: the logo shrunk to fit inside `size` minus `pad` (a
 * fraction of the size on each side), centered on `background` (or a
 * transparent one when background is null).
 */
async function square(logo: Buffer, size: number, pad: number, background: string | null): Promise<Buffer> {
  const inner = Math.round(size * (1 - 2 * pad));
  const fitted = await sharp(logo)
    .resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();
  return sharp({
    create: { width: size, height: size, channels: 4, background: background ?? { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([{ input: fitted, gravity: 'centre' }])
    .png()
    .toBuffer();
}

/**
 * Many logos downloaded from the web have a white or light gray box baked in
 * around them instead of a transparent background. If all four corners are
 * the same solid color, clear that color, but only where it touches the edge
 * of the picture (a "flood fill" from the border, like a paint bucket), so
 * the same color INSIDE the logo (a face, the white of an eye) stays.
 * Then crop to what's left, so the logo fills the icon.
 */
export async function clearBackground(input: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const px = (x: number, y: number) => (y * w + x) * 4;
  const corners = [px(0, 0), px(w - 1, 0), px(0, h - 1), px(w - 1, h - 1)];
  const [r, g, b, a] = data.subarray(corners[0], corners[0] + 4);
  const TOLERANCE = 24; // how far (per color channel) still counts as "the background"
  const isBg = (i: number) =>
    data[i + 3] > 200 && Math.abs(data[i] - r) <= TOLERANCE && Math.abs(data[i + 1] - g) <= TOLERANCE && Math.abs(data[i + 2] - b) <= TOLERANCE;
  // Already transparent, or the corners differ (a photo, a full-bleed logo): leave it.
  if (a <= 200 || !corners.every(isBg)) return input;

  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (x: number, y: number) => {
    const k = y * w + x;
    if (!seen[k]) { seen[k] = 1; stack.push(k); }
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (stack.length) {
    const k = stack.pop()!;
    if (!isBg(k * 4)) continue; // part of the logo: stop spreading here
    data[k * 4 + 3] = 0; // make it transparent
    const x = k % w, y = (k - x) / w;
    if (x > 0) push(x - 1, y);
    if (x < w - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < h - 1) push(x, y + 1);
  }
  // trim() crops away the now-transparent border.
  return sharp(data, { raw: { width: w, height: h, channels: 4 } }).png().trim().png().toBuffer();
}

/** Makes every icon from the logo file. `background` is a CSS color like #e4e3d3. */
export async function makeIcons(logoFile: string, background: string): Promise<IconSet> {
  // Read once; .rotate() applies a phone photo's EXIF rotation, if any.
  const logo = await clearBackground(await sharp(fs.readFileSync(logoFile)).rotate().png().toBuffer());
  return new Map([
    ['/icon-192.png', await square(logo, 192, 0.08, background)],
    ['/icon-512.png', await square(logo, 512, 0.08, background)],
    // Android's safe zone is the middle 80% circle: ~20% padding keeps it all.
    ['/icon-maskable-512.png', await square(logo, 512, 0.2, background)],
    ['/apple-touch-icon.png', await square(logo, 180, 0.08, background)],
    ['/favicon.svg', await square(logo, 64, 0, null)],
    ['/logo.png', await square(logo, 256, 0, null)],
  ]);
}

/**
 * Adds the icon routes if there's a logo. Called before the web app's static
 * files are registered; Fastify prefers these exact routes over the static
 * files' catch-all, so they win.
 */
export async function brandingRoutes(app: FastifyInstance, dir: string | undefined, background: string) {
  const logoFile = findLogo(dir);
  if (!logoFile) {
    // Say so, so "why isn't my logo showing?" has an answer in the logs.
    if (dir) app.log.info(`No custom logo: no ${LOGO_FILES.join(' / ')} in ${dir}. Using the built-in icons.`);
    return;
  }
  let icons: IconSet;
  try {
    icons = await makeIcons(logoFile, background);
  } catch (err) {
    // A broken image shouldn't stop the whole app: log it, use the built-in icons.
    app.log.error(`Custom logo ${logoFile} could not be read, using the built-in icons: ${(err as Error).message}`);
    return;
  }
  app.log.info(`Using custom logo ${logoFile}`);
  for (const [url, png] of icons) {
    app.get(url, async (_req, reply) =>
      reply
        .type('image/png')
        // Re-check each time, so swapping the logo shows up after a restart.
        .header('Cache-Control', 'no-cache')
        .send(png),
    );
  }
}
