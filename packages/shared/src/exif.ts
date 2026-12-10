// Reading the "date taken" out of a JPEG, for trail camera photos.
//
// Cameras store it in the EXIF block near the start of the file as text like
// "2026:11:28 06:42:13", in the camera's own clock with NO time zone. Trail
// cams are set to local time, so we read it as the property's time zone.
//
// A full EXIF library is large; we need one field, so this reads just enough
// of the format:
//   JPEG = a list of segments, each "FF xx" + 2-byte length. EXIF lives in
//   segment FF E1 ("APP1"), which starts with "Exif\0\0" and then a TIFF file:
//     - 2 bytes byte order: "II" = little-endian (Intel), "MM" = big-endian
//     - 42, then the offset of the first directory (IFD0)
//   A directory is a count + 12-byte entries (tag, type, count, value/offset).
//   IFD0 has DateTime (0x0132) and a pointer (0x8769) to the Exif directory,
//   which has DateTimeOriginal (0x9003): the moment the shutter fired.

const DATE_TIME = 0x0132;
const EXIF_POINTER = 0x8769;
const DATE_TIME_ORIGINAL = 0x9003;

/** The local "date taken" as "YYYY-MM-DDTHH:MM:SS", or null if there isn't one. */
export function readExifDate(buffer: ArrayBuffer): string | null {
  const v = new DataView(buffer);
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null; // not a JPEG
  let pos = 2;
  while (pos + 4 <= v.byteLength) {
    if (v.getUint8(pos) !== 0xff) return null;
    const marker = v.getUint8(pos + 1);
    const len = v.getUint16(pos + 2);
    // Start of the image data: EXIF always comes before this.
    if (marker === 0xda) return null;
    if (marker === 0xe1 && ascii(v, pos + 4, 6) === 'Exif\0\0') {
      try {
        return readTiff(v, pos + 10);
      } catch {
        return null; // damaged EXIF: no date rather than a crash
      }
    }
    pos += 2 + len;
  }
  return null;
}

function ascii(v: DataView, start: number, length: number) {
  let s = '';
  for (let i = 0; i < length && start + i < v.byteLength; i++) s += String.fromCharCode(v.getUint8(start + i));
  return s;
}

function readTiff(v: DataView, tiff: number): string | null {
  const little = ascii(v, tiff, 2) === 'II';
  const u16 = (at: number) => v.getUint16(tiff + at, little);
  const u32 = (at: number) => v.getUint32(tiff + at, little);
  if (u16(2) !== 42) return null;

  /** Map of tag -> the entry's offset, for one directory. */
  const readDir = (at: number) => {
    const tags = new Map<number, number>();
    const n = u16(at);
    for (let i = 0; i < n; i++) tags.set(u16(at + 2 + i * 12), at + 2 + i * 12);
    return tags;
  };
  /** An ASCII value (dates are 20 bytes, so always stored at an offset). */
  const text = (entry: number) => ascii(v, tiff + u32(entry + 8), u32(entry + 4)).replace(/\0+$/, '');

  const ifd0 = readDir(u32(4));
  let raw: string | undefined;
  const exifAt = ifd0.get(EXIF_POINTER);
  if (exifAt !== undefined) {
    const original = readDir(u32(exifAt + 8)).get(DATE_TIME_ORIGINAL);
    if (original !== undefined) raw = text(original);
  }
  if (!raw && ifd0.has(DATE_TIME)) raw = text(ifd0.get(DATE_TIME)!);

  // "2026:11:28 06:42:13" -> "2026-11-28T06:42:13". Cameras with an unset
  // clock write zeros or blanks; treat that as no date.
  const m = raw?.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
  if (!m || m[1] === '0000' || m[2] === '00') return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
}

/**
 * Turn a wall-clock time in a time zone into a real instant (ISO, UTC).
 * Example: "2026-11-28T06:42:13" in America/Chicago -> "2026-11-28T12:42:13.000Z".
 *
 * JavaScript can't do this directly, so: pretend the wall time is UTC, ask
 * Intl what the zone's clock reads at that instant, and shift by the
 * difference. Done twice, so it's right on daylight-saving change days too.
 */
export function zonedTimeToUtc(local: string, timeZone: string): string {
  const [date, time = '00:00:00'] = local.split('T');
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi, s = 0] = time.split(':').map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  let t = wall - offsetMs(wall, timeZone);
  t = wall - offsetMs(t, timeZone);
  return new Date(t).toISOString();
}

/** How far the zone's clock is ahead of UTC at instant t (negative in the US). */
function offsetMs(t: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(t));
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(t / 1000) * 1000;
}
