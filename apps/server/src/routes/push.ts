// Phone alerts (see ../push.ts for how Web Push works).
//
//   GET    /api/push/key            the server's public key (phones need it to subscribe)
//   GET    /api/push/subscription?endpoint=…  this phone's alert topics, or null
//   PUT    /api/push/subscription   turn alerts on for this phone, body =
//                                   PushSubscription (+ optional topics:
//                                   which forecasts to alert for)
//   DELETE /api/push/subscription   turn them off, body = { endpoint }
//   POST   /api/push/test           send a test notification to my own phones
//
// A subscription belongs to the signed-in user. If someone else signs in on
// the same phone and turns alerts on, it moves to them.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pushSubscriptionSchema } from '@ok-hunt/shared';
import type { Sql } from '../db';
import { currentUserId } from '../auth';
import { sendToUsers, vapidKeys, type PushDeps } from '../push';

const unsubscribeBody = z.object({ endpoint: z.string().max(2000) });
const endpointQuery = z.object({ endpoint: z.string().max(2000) });

export async function pushRoutes(app: FastifyInstance, sql: Sql, deps: PushDeps) {
  app.get('/api/push/key', async () => ({ publicKey: (await vapidKeys(sql)).publicKey }));

  app.get('/api/push/subscription', async (req) => {
    const { endpoint } = endpointQuery.parse(req.query);
    const [row] = await sql<{ topics: string[] }[]>`
      SELECT topics FROM push_subscriptions WHERE endpoint = ${endpoint} AND user_id = ${currentUserId(req)}`;
    return { topics: row?.topics ?? null };
  });

  app.put('/api/push/subscription', async (req) => {
    const s = pushSubscriptionSchema.parse(req.body);
    const userId = currentUserId(req);
    // New phones start with duck alerts; `topics` left out keeps what's stored.
    const topics = s.topics ? [...new Set(s.topics)] : null;
    await sql`
      INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, user_agent, topics)
      VALUES (${s.endpoint}, ${userId}, ${s.keys.p256dh}, ${s.keys.auth}, ${String(req.headers['user-agent'] ?? '').slice(0, 300)},
              COALESCE(${topics}::text[], '{duck}'))
      ON CONFLICT (endpoint) DO UPDATE SET
        user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent,
        topics = COALESCE(${topics}::text[], push_subscriptions.topics)`;
    return { ok: true };
  });

  app.delete('/api/push/subscription', async (req) => {
    const { endpoint } = unsubscribeBody.parse(req.body ?? {});
    // Only your own: you can't turn off someone else's alerts.
    await sql`DELETE FROM push_subscriptions WHERE endpoint = ${endpoint} AND user_id = ${currentUserId(req)}`;
    return { ok: true };
  });

  app.post('/api/push/test', async (req) => {
    const report = await sendToUsers(sql, deps, [currentUserId(req)], {
      title: 'OK Hunt',
      body: 'Alerts are working. You’ll hear from us when a great day is coming.',
      url: '/',
      tag: 'test',
    });
    return report;
  });
}
