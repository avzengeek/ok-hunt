// Records get their permanent id on the device that creates them (see
// docs/sync.md). crypto.randomUUID() only exists on "secure" pages (https://
// or localhost), so when testing over plain http on your LAN we fall back to
// building a v4 UUID from crypto.getRandomValues(), which works everywhere.
export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // variant
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** "Now" as an ISO timestamp, used as updated_at for every edit. */
export const nowIso = () => new Date().toISOString();
