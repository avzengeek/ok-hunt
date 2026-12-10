// Phone notifications with Web Push: the standard way a web app (installed
// on the home screen) gets notifications, with no app store and no account.
//
// HOW IT WORKS
//   1. The server makes a key pair once (VAPID keys) and keeps it in the
//      app_settings table. The public half goes to phones.
//   2. A phone that turns alerts on asks its browser for a "subscription":
//      a URL at Apple's or Google's push service, plus keys of its own. The
//      app sends that to us (routes/push.ts) and we store it.
//   3. To notify, we encrypt the message with the phone's keys (only that
//      phone can read it), sign the request with our private key (so the
//      push service knows it's really us), and POST it to the URL. Apple or
//      Google deliver it, even when the app is closed.
// The web-push library does steps 3's encryption and signing.
//
// FREE: no paid service, no API key, no sign-up. The push services are part
// of iOS / Android / desktop browsers.
import { generateVAPIDKeys, sendNotification, type PushSubscription, type RequestOptions } from 'web-push';
import type { PushMessage } from '@ok-hunt/shared';
import type { Sql } from './db';

export interface PushDeps {
  /** Who runs this server: a mailto: or https: URL, sent to the push services. */
  contact: string;
  /** Replaced in tests so nothing is really sent. */
  send?: (sub: PushSubscription, payload: string, options: RequestOptions) => Promise<{ statusCode: number }>;
}

interface Keys {
  publicKey: string;
  privateKey: string;
}

let cachedKeys: Keys | undefined;

/** The server's VAPID keys, made on first use. */
export async function vapidKeys(sql: Sql): Promise<Keys> {
  if (cachedKeys) return cachedKeys;
  const fresh = generateVAPIDKeys();
  // If two requests race on a brand-new server, the first insert wins and
  // both read back the same keys.
  await sql`INSERT INTO app_settings (key, value) VALUES ('vapid', ${sql.json(fresh as never)}) ON CONFLICT (key) DO NOTHING`;
  const [row] = await sql<{ value: Keys }[]>`SELECT value FROM app_settings WHERE key = 'vapid'`;
  cachedKeys = row.value;
  return cachedKeys;
}

/** For tests, which wipe the database between runs. */
export function forgetCachedKeys() {
  cachedKeys = undefined;
}

export interface SendReport {
  sent: number;
  failed: number;
  /** Subscriptions the push service said are gone (app removed, alerts off). */
  removed: number;
}

/**
 * Send one message to every phone of the given users (or of everyone).
 * With `topic`, only phones that turned that alert on ('duck', 'deer' or
 * 'fish'). One phone failing never stops the others.
 */
export async function sendToUsers(
  sql: Sql, deps: PushDeps, userIds: string[] | 'all', msg: PushMessage, topic?: string,
): Promise<SendReport> {
  const subs = await sql<{ endpoint: string; p256dh: string; auth: string }[]>`
    SELECT s.endpoint, s.p256dh, s.auth FROM push_subscriptions s
    JOIN users u ON u.id = s.user_id
    WHERE u.deleted_at IS NULL ${userIds === 'all' ? sql`` : sql`AND s.user_id IN ${sql(userIds)}`}
      ${topic ? sql`AND ${topic} = ANY(s.topics)` : sql``}`;
  const report: SendReport = { sent: 0, failed: 0, removed: 0 };
  if (!subs.length) return report;

  const keys = await vapidKeys(sql);
  const send = deps.send ?? sendNotification;
  const payload = JSON.stringify(msg);

  await Promise.all(
    subs.map(async (s) => {
      try {
        await send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
          vapidDetails: { subject: deps.contact, ...keys },
          // Drop it if the phone is off for 12 hours: a stale alert is useless.
          TTL: 12 * 3600,
          urgency: 'normal',
          // Same topic = a newer message replaces one still waiting for delivery.
          ...(msg.tag ? { topic: msg.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) } : {}),
        });
        report.sent++;
        await sql`UPDATE push_subscriptions SET last_sent_at = now() WHERE endpoint = ${s.endpoint}`;
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        // 404 / 410: the subscription no longer exists. Forget it.
        if (status === 404 || status === 410) {
          await sql`DELETE FROM push_subscriptions WHERE endpoint = ${s.endpoint}`;
          report.removed++;
        } else {
          report.failed++;
        }
      }
    }),
  );
  return report;
}
