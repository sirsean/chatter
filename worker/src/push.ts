import { buildPushPayload } from "@block65/webcrypto-web-push";
import type { Env, PushJob } from "./types";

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

function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return "invalid-endpoint";
  }
}

export type NotifyOutcome = {
  /** True when there is nothing left to retry (success or intentional skip). */
  ok: boolean;
};

/** Enqueue a push job. Returns once the write is acknowledged by Queues. */
export async function enqueuePush(env: Env, job: PushJob): Promise<void> {
  await env.PUSH_QUEUE.send(job);
  console.log("push.enqueued", {
    userId: job.userId,
    title: job.title,
    url: job.url ?? null,
  });
}

/**
 * Deliver a push to all of a user's subscriptions.
 * Never throws — returns `{ ok: false }` when the consumer should retry.
 */
export async function notifyUser(
  env: Env,
  userId: string,
  payload: { title: string; body: string; url?: string; tag?: string },
): Promise<NotifyOutcome> {
  try {
    if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
      console.warn("push.skip", { userId, reason: "missing_vapid_keys" });
      return { ok: true };
    }

    const { results } = await env.DB.prepare(
      `SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?`,
    )
      .bind(userId)
      .all<PushRow>();

    const rows = results ?? [];
    if (!rows.length) {
      console.warn("push.skip", { userId, reason: "no_subscriptions" });
      return { ok: true };
    }

    const vapid = {
      subject: env.VAPID_SUBJECT || "https://chatter.sirsean.me",
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY,
    };

    console.log("push.notify", {
      userId,
      subscriptionCount: rows.length,
      title: payload.title,
      url: payload.url ?? null,
    });

    let failures = 0;
    await Promise.all(
      rows.map(async (row) => {
        const host = endpointHost(row.endpoint);
        console.log("push.send", { userId, subscriptionId: row.id, host });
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
            console.warn("push.failed", {
              userId,
              subscriptionId: row.id,
              host,
              status: res.status,
              removed: true,
            });
            // Gone subscription — don't retry; nothing useful left for this row.
            return;
          }
          if (!res.ok) {
            failures += 1;
            const detail = (await res.text().catch(() => "")).slice(0, 200);
            console.error("push.failed", {
              userId,
              subscriptionId: row.id,
              host,
              status: res.status,
              detail: detail || null,
            });
            return;
          }
          console.log("push.succeeded", {
            userId,
            subscriptionId: row.id,
            host,
            status: res.status,
          });
        } catch (err) {
          failures += 1;
          console.error("push.failed", {
            userId,
            subscriptionId: row.id,
            host,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }),
    );

    return { ok: failures === 0 };
  } catch (err) {
    console.error("push.notify_error", {
      userId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { ok: false };
  }
}

/** Process a batch of push jobs from chatter-push. */
export async function handlePushQueue(batch: MessageBatch<PushJob>, env: Env): Promise<void> {
  for (const msg of batch.messages) {
    const job = msg.body;
    console.log("push.dequeue", {
      userId: job.userId,
      attempts: msg.attempts,
      title: job.title,
    });
    const outcome = await notifyUser(env, job.userId, {
      title: job.title,
      body: job.body,
      url: job.url,
      // A partial failure can retry the same queue message on every subscription.
      tag: msg.id,
    });
    if (outcome.ok) {
      msg.ack();
    } else {
      console.warn("push.retry", { userId: job.userId, attempts: msg.attempts });
      msg.retry();
    }
  }
}
