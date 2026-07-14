import { buildPushPayload } from "@block65/webcrypto-web-push";
import type { Env } from "./types";

type PushRow = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};

export async function savePushSubscription(
  db: D1Database,
  userId: string,
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
): Promise<void> {
  const existing = await db
    .prepare(`SELECT id FROM push_subscriptions WHERE endpoint = ?`)
    .bind(sub.endpoint)
    .first<{ id: string }>();
  const now = new Date().toISOString();
  if (existing) {
    await db
      .prepare(
        `UPDATE push_subscriptions SET user_id = ?, p256dh = ?, auth = ?, created_at = ? WHERE id = ?`,
      )
      .bind(userId, sub.keys.p256dh, sub.keys.auth, now, existing.id)
      .run();
    return;
  }
  await db
    .prepare(
      `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(crypto.randomUUID(), userId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, now)
    .run();
}

export async function deletePushSubscription(db: D1Database, userId: string, endpoint: string): Promise<void> {
  await db
    .prepare(`DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?`)
    .bind(userId, endpoint)
    .run();
}

export async function notifyUser(
  env: Env,
  userId: string,
  payload: { title: string; body: string; url?: string },
): Promise<void> {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return;

  const { results } = await env.DB.prepare(
    `SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?`,
  )
    .bind(userId)
    .all<PushRow>();

  const rows = results ?? [];
  if (!rows.length) return;

  const vapid = {
    subject: env.VAPID_SUBJECT || "https://chatter.sirsean.me",
    publicKey: env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
  };

  await Promise.all(
    rows.map(async (row) => {
      try {
        const subscription = {
          endpoint: row.endpoint,
          expirationTime: null,
          keys: { p256dh: row.p256dh, auth: row.auth },
        };
        const built = await buildPushPayload(
          {
            data: JSON.stringify(payload),
            options: {
              ttl: 60 * 60,
              urgency: "normal",
            },
          },
          subscription,
          vapid,
        );
        const res = await fetch(row.endpoint, built);
        if (res.status === 404 || res.status === 410) {
          await env.DB.prepare(`DELETE FROM push_subscriptions WHERE id = ?`).bind(row.id).run();
        }
      } catch {
        // Ignore per-subscription push failures
      }
    }),
  );
}
