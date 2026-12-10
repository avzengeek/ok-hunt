// All talk with the server goes through these functions.
//
// The screens mostly don't call these directly: they use the phone's local
// store (offline/store.ts), and the sync (offline/sync.ts) calls the server.
// Screens call the server directly only for online-only things: signing in,
// managing hunters, weather lookups and refreshing the forecast.
import type {
  AuthStatus,
  CreateUserInput,
  HuntLog,
  HuntLogInput,
  Photo,
  PhotoInput,
  Pin,
  PinInput,
  AlertTopic,
  ForecastSpecies,
  Health,
  Prediction,
  SyncChanges,
  Property,
  PropertyInput,
  UpdateUserInput,
  User,
  WeatherAt,
  WindForecast,
  WriteResult,
} from '@ok-hunt/shared';

/** Fired when the server says the session is gone; the app shows the login screen. */
export const SIGNED_OUT_EVENT = 'okhunt:signed-out';

/** The request never reached the server (no signal, server down). */
export class NetworkError extends Error {
  constructor() {
    super('No connection to the server.');
  }
}

/** The server answered with an error status. */
export class HttpError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const raw = body instanceof Blob;
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': raw ? body.type : 'application/json' },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
  } catch {
    throw new NetworkError();
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    // 401 on anything but the login form itself = signed out (expired, or
    // an admin reset the password). Tell the app.
    if (res.status === 401 && !url.startsWith('/api/auth/')) window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
    throw new HttpError(data.error ?? `Request failed (${res.status})`, res.status);
  }
  return res.json() as Promise<T>;
}

const deleted = () => ({ deleted_at: new Date().toISOString() });

export const api = {
  // ---- accounts ----
  authStatus: () => request<AuthStatus>('GET', '/api/auth/status'),
  setup: (input: { username: string; display_name: string; password: string }) =>
    request<{ ok: true }>('POST', '/api/auth/setup', input),
  login: (username: string, password: string) => request<{ ok: true }>('POST', '/api/auth/login', { username, password }),
  logout: () => request<{ ok: true }>('POST', '/api/auth/logout', {}),
  changePassword: (current_password: string, new_password: string) =>
    request<{ ok: true }>('POST', '/api/auth/password', { current_password, new_password }),
  listUsers: () => request<User[]>('GET', '/api/users'),
  createUser: (input: CreateUserInput) => request<User>('POST', '/api/users', input),
  updateUser: (id: string, input: UpdateUserInput) => request<User>('PATCH', `/api/users/${id}`, input),

  // ---- map data ----
  listProperties: () => request<Property[]>('GET', '/api/properties'),
  saveProperty: (id: string, input: PropertyInput) =>
    request<WriteResult<Property>>('PUT', `/api/properties/${id}`, input),
  deleteProperty: (id: string) => request<WriteResult<Property>>('DELETE', `/api/properties/${id}`, deleted()),
  /** Move everything from property fromId into id (online only). */
  mergeProperty: (id: string, fromId: string) =>
    request<WriteResult<Property>>('POST', `/api/properties/${id}/merge`, { from_id: fromId }),

  listPins: (propertyId: string) => request<Pin[]>('GET', `/api/pins?property_id=${propertyId}`),
  savePin: (id: string, input: PinInput) => request<WriteResult<Pin>>('PUT', `/api/pins/${id}`, input),
  deletePin: (id: string) => request<WriteResult<Pin>>('DELETE', `/api/pins/${id}`, deleted()),

  // ---- hunt logs ----
  listHuntLogs: (propertyId: string, pinId?: string) =>
    request<HuntLog[]>('GET', `/api/hunt-logs?property_id=${propertyId}${pinId ? `&pin_id=${pinId}` : ''}`),
  saveHuntLog: (id: string, input: HuntLogInput) => request<WriteResult<HuntLog>>('PUT', `/api/hunt-logs/${id}`, input),
  deleteHuntLog: (id: string) => request<WriteResult<HuntLog>>('DELETE', `/api/hunt-logs/${id}`, deleted()),
  weatherAt: (lat: number, lon: number, time: string) =>
    request<WeatherAt>('GET', `/api/weather/at?lat=${lat}&lon=${lon}&time=${encodeURIComponent(time)}`),

  // ---- forecasts: ducks, deer, fish ----
  getPrediction: (propertyId: string, species: ForecastSpecies) =>
    request<{ prediction: Prediction | null }>('GET', `/api/predictions?property_id=${propertyId}&species=${species}`),
  refreshPrediction: (propertyId: string, species: ForecastSpecies) =>
    request<{ prediction: Prediction | null }>('POST', '/api/predictions/refresh', { property_id: propertyId, species }),

  // ---- wind for the map (from the saved forecast weather) ----
  getWind: (propertyId: string) => request<{ wind: WindForecast | null }>('GET', `/api/wind?property_id=${propertyId}`),

  sync: (since: number) => request<SyncChanges>('GET', `/api/sync?since=${since}`),

  // ---- photos ----
  listPhotos: (owner: { pin_id: string } | { hunt_log_id: string }) =>
    request<Photo[]>('GET', `/api/photos?${new URLSearchParams(owner)}`),
  savePhoto: (id: string, input: PhotoInput) => request<WriteResult<Photo>>('PUT', `/api/photos/${id}`, input),
  uploadPhotoFile: (id: string, image: Blob) => request<Photo>('PUT', `/api/photos/${id}/file`, image),
  deletePhoto: (id: string) => request<WriteResult<Photo>>('DELETE', `/api/photos/${id}`, deleted()),
  photoUrl: (id: string) => `/api/photos/${id}/file`,

  // ---- phone alerts ----
  pushKey: () => request<{ publicKey: string }>('GET', '/api/push/key'),
  /** Left out, `topics` keeps what the server has for this phone. */
  pushSubscribe: (sub: PushSubscriptionJSON, topics?: AlertTopic[]) =>
    request<{ ok: true }>('PUT', '/api/push/subscription', { ...sub, ...(topics ? { topics } : {}) }),
  pushTopics: (endpoint: string) =>
    request<{ topics: AlertTopic[] | null }>('GET', `/api/push/subscription?endpoint=${encodeURIComponent(endpoint)}`),
  pushUnsubscribe: (endpoint: string) => request<{ ok: true }>('DELETE', '/api/push/subscription', { endpoint }),
  /** Admins: backups, disk space, forecasts. */
  adminHealth: () => request<Health>('GET', '/api/admin/health'),
  pushTest: () => request<{ sent: number; failed: number; removed: number }>('POST', '/api/push/test'),
};
