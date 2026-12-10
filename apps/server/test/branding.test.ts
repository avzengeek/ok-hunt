// The custom logo (branding.ts): icons are made at the right sizes, with a
// solid background where phones need one, and nothing happens without a logo.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { brandingRoutes, clearBackground, findLogo, makeIcons } from '../src/branding';

async function tmpLogo(): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'okhunt-brand-'));
  // A wide orange box on a transparent background stands in for a logo.
  const png = await sharp({ create: { width: 300, height: 150, channels: 4, background: '#ff6a13' } }).png().toBuffer();
  fs.writeFileSync(path.join(dir, 'logo.png'), png);
  return dir;
}

describe('custom logo', () => {
  it('finds nothing in an empty or missing folder', () => {
    expect(findLogo(undefined)).toBeNull();
    expect(findLogo(fs.mkdtempSync(path.join(os.tmpdir(), 'okhunt-empty-')))).toBeNull();
  });

  it('makes every icon at its size', async () => {
    const dir = await tmpLogo();
    const icons = await makeIcons(findLogo(dir)!, '#e4e3d3');
    const sizes: Record<string, number> = {
      '/icon-192.png': 192, '/icon-512.png': 512, '/icon-maskable-512.png': 512,
      '/apple-touch-icon.png': 180, '/favicon.svg': 64, '/logo.png': 256,
    };
    for (const [url, size] of Object.entries(sizes)) {
      const meta = await sharp(icons.get(url)!).metadata();
      expect([url, meta.width, meta.height]).toEqual([url, size, size]);
    }
    // The iPhone icon's corner is the solid background, not transparent.
    const { data } = await sharp(icons.get('/apple-touch-icon.png')!).raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 4)]).toEqual([0xe4, 0xe3, 0xd3, 255]);
    // The maskable one keeps more padding: its top 20% is all background.
    const m = await sharp(icons.get('/icon-maskable-512.png')!).extract({ left: 0, top: 0, width: 512, height: 100 }).stats();
    expect(m.channels[0].min).toBe(0xe4);
  });

  it('serves the icons only when there is a logo', async () => {
    const withLogo = Fastify();
    await brandingRoutes(withLogo, await tmpLogo(), '#e4e3d3');
    const res = await withLogo.inject('/icon-192.png');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect((await withLogo.inject('/favicon.svg')).headers['content-type']).toBe('image/png');

    const without = Fastify();
    await brandingRoutes(without, fs.mkdtempSync(path.join(os.tmpdir(), 'okhunt-none-')), '#e4e3d3');
    expect((await without.inject('/logo.png')).statusCode).toBe(404);
  });

  it('clears a baked-in background but keeps the same color inside the logo', async () => {
    // 100x100 light gray, a black ring 20..80, light gray again inside it.
    const gray = { r: 247, g: 247, b: 247, alpha: 1 };
    const ring = await sharp({ create: { width: 60, height: 60, channels: 4, background: '#000' } })
      .composite([{ input: await sharp({ create: { width: 40, height: 40, channels: 4, background: gray } }).png().toBuffer(), left: 10, top: 10 }])
      .png().toBuffer();
    const img = await sharp({ create: { width: 100, height: 100, channels: 4, background: gray } })
      .composite([{ input: ring, left: 20, top: 20 }]).png().toBuffer();
    const out = await clearBackground(img);
    const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([60, 60]); // cropped to the ring
    expect(data[3]).toBe(255); // corner is now the ring: solid
    const mid = (30 * 60 + 30) * 4;
    expect([...data.subarray(mid, mid + 4)]).toEqual([247, 247, 247, 255]); // inside kept
    // Already-transparent images come back unchanged.
    const clear = await sharp({ create: { width: 10, height: 10, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    expect(await clearBackground(clear)).toBe(clear);
  });
});
