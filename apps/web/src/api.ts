// All talk with the server goes through these functions.
//
// MILESTONE 4 NOTE: when offline mode arrives, the UI will call a local store
// (IndexedDB) instead, and that store will call these functions to sync. The
// request shapes (PUT with a client id + updated_at) are already the sync
// format, so these functions won't change.
import type { Pin, PinInput, Property, PropertyInput, WriteResult } from '@ok-hunt/shared';

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error ?? `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  listProperties: () => request<Property[]>('GET', '/api/properties'),
  saveProperty: (id: string, input: PropertyInput) =>
    request<WriteResult<Property>>('PUT', `/api/properties/${id}`, input),
  deleteProperty: (id: string) =>
    request<WriteResult<Property>>('DELETE', `/api/properties/${id}`, { deleted_at: new Date().toISOString() }),

  listPins: (propertyId: string) => request<Pin[]>('GET', `/api/pins?property_id=${propertyId}`),
  savePin: (id: string, input: PinInput) => request<WriteResult<Pin>>('PUT', `/api/pins/${id}`, input),
  deletePin: (id: string) =>
    request<WriteResult<Pin>>('DELETE', `/api/pins/${id}`, { deleted_at: new Date().toISOString() }),
};
