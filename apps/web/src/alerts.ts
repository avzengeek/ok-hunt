// Turning phone alerts on and off (Web Push; the server side is in
// apps/server/src/push.ts).
//
// Steps to turn them on:
//   1. ask permission to show notifications (the phone shows its own prompt;
//      it must come right after a tap, or browsers ignore it)
//   2. ask the browser for a push subscription, giving it our server's
//      public key so only our server can send to it
//   3. send the subscription to our server
//
// iPhone: only works for an app ADDED TO THE HOME SCREEN (iOS 16.4 or later),
// not in a Safari tab. That's Apple's rule.
import type { ForecastSpecies } from '@ok-hunt/shared';
import { api } from './api';

export type AlertSupport = 'ok' | 'needs-home-screen' | 'unsupported';

const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = () =>
  matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export function alertSupport(): AlertSupport {
  const ok = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (ok) return 'ok';
  return isIos() && !isInstalled() ? 'needs-home-screen' : 'unsupported';
}

/** "granted", "denied" (blocked in the phone's settings) or "default" (not asked yet). */
export function permission(): NotificationPermission {
  return 'Notification' in window ? Notification.permission : 'denied';
}

async function registration() {
  return navigator.serviceWorker.ready;
}

/** This phone's current subscription, or null if alerts are off. */
export async function currentSubscription() {
  if (alertSupport() !== 'ok') return null;
  return (await registration()).pushManager.getSubscription();
}

/** The server's key arrives as URL-safe base64; the browser wants raw bytes. */
function keyBytes(base64url: string) {
  const b64 = base64url.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(base64url.length / 4) * 4, '=');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** Turn alerts on for this phone, for the given forecasts. */
export async function enableAlerts(topics: ForecastSpecies[]) {
  if ((await Notification.requestPermission()) !== 'granted') {
    throw new Error('Notifications are blocked for this app. Allow them in the phone’s Settings, then try again.');
  }
  const { publicKey } = await api.pushKey();
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  try {
    // userVisibleOnly: we promise every push shows a notification (browsers require it).
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  } catch (err) {
    throw new Error(`This browser couldn’t sign up for alerts (${(err as Error).message}). Try the app installed on your phone’s home screen.`);
  }
  await api.pushSubscribe(sub.toJSON(), topics);
}

/** Which forecasts this phone gets alerts for (null: alerts are off). */
export async function alertTopics(): Promise<ForecastSpecies[] | null> {
  const sub = await currentSubscription();
  if (!sub) return null;
  return (await api.pushTopics(sub.endpoint)).topics;
}

/** Change which forecasts alert this phone. */
export async function setAlertTopics(topics: ForecastSpecies[]) {
  const sub = await currentSubscription();
  if (!sub) throw new Error('Alerts are off on this phone.');
  await api.pushSubscribe(sub.toJSON(), topics);
}

export async function disableAlerts() {
  const sub = await currentSubscription();
  if (!sub) return;
  await api.pushUnsubscribe(sub.endpoint).catch(() => {}); // offline: the server forgets it when a send fails
  await sub.unsubscribe();
}

/**
 * On app open: if alerts are on, tell the server again. Cheap, and it fixes
 * the cases where the server lost track (a new person signed in on this
 * phone, or the browser quietly renewed the subscription).
 */
export async function refreshSubscription() {
  try {
    const sub = await currentSubscription();
    if (sub && permission() === 'granted') await api.pushSubscribe(sub.toJSON());
  } catch {
    // Offline or not supported: try again next open.
  }
}
