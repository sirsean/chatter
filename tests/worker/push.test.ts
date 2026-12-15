import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@block65/webcrypto-web-push", () => ({
  buildPushPayload: vi.fn(async () => ({
    method: "POST",
    headers: { authorization: "WebPush test" },
    body: new Uint8Array([1, 2, 3]),
  })),
}));

import { buildPushPayload } from "@block65/webcrypto-web-push";
import {
  deletePushSubscription,
  enqueuePush,
  handlePushQueue,
  notifyUser,
  savePushSubscription,
} from "../../worker/src/push";
import type { PushJob } from "../../worker/src/types";
import { createTestEnv } from "../helpers/env";
import { hashPassword } from "../../worker/src/auth";

async function seedUser(db: D1Database, id: string, username: string) {
  const hash = await hashPassword("password123");
  await db
    .prepare(
      `INSERT INTO users (id, username, password_hash, display_name, avatar_key, role, status, created_at)
       VALUES (?, ?, ?, ?, NULL, 'user', 'approved', ?)`,
    )
    .bind(id, username, hash, username, new Date().toISOString())
    .run();
}

function queueMessage(body: PushJob, attempts = 1) {
  const ack = vi.fn();
  const retry = vi.fn();
  return {
    msg: {
      id: "qid",
      timestamp: new Date(),
      body,
      attempts,
      ack,
      retry,
    } as unknown as Message<PushJob>,
    ack,
    retry,
  };
}

describe("enqueuePush", () => {
  it("writes the job to PUSH_QUEUE", async () => {
    const env = createTestEnv();
    await enqueuePush(env, {
      userId: "u1",
      title: "Dad",
      body: "hello",
      url: "/chat/c1",
    });
    expect(env._sent).toEqual([
      { userId: "u1", title: "Dad", body: "hello", url: "/chat/c1" },
    ]);
  });
});

describe("savePushSubscription / deletePushSubscription", () => {
  it("inserts and updates by endpoint", async () => {
    const env = createTestEnv();
    await seedUser(env.DB, "u1", "dad");
    await seedUser(env.DB, "u2", "bowie");

    await savePushSubscription(env.DB, "u1", {
      endpoint: "https://fcm.googleapis.com/fcm/send/abc",
      keys: { p256dh: "p1", auth: "a1" },
    });
    let rows = await env.DB.prepare(`SELECT user_id, p256dh FROM push_subscriptions`)
      .all<{ user_id: string; p256dh: string }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results![0].user_id).toBe("u1");

    await savePushSubscription(env.DB, "u2", {
      endpoint: "https://fcm.googleapis.com/fcm/send/abc",
      keys: { p256dh: "p2", auth: "a2" },
    });
    rows = await env.DB.prepare(`SELECT user_id, p256dh FROM push_subscriptions`)
      .all<{ user_id: string; p256dh: string }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results![0].user_id).toBe("u2");
    expect(rows.results![0].p256dh).toBe("p2");

    await deletePushSubscription(env.DB, "u2", "https://fcm.googleapis.com/fcm/send/abc");
    rows = await env.DB.prepare(`SELECT id FROM push_subscriptions`).all();
    expect(rows.results).toHaveLength(0);
  });
});

describe("notifyUser", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.mocked(buildPushPayload).mockClear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("skips when VAPID keys are missing", async () => {
    const env = createTestEnv({ VAPID_PRIVATE_KEY: undefined });
    const outcome = await notifyUser(env, "u1", { title: "t", body: "b" });
    expect(outcome).toEqual({ ok: true });
    expect(buildPushPayload).not.toHaveBeenCalled();
  });

  it("skips when the user has no subscriptions", async () => {
    const env = createTestEnv();
    await seedUser(env.DB, "u1", "dad");
    const outcome = await notifyUser(env, "u1", { title: "t", body: "b" });
    expect(outcome).toEqual({ ok: true });
    expect(buildPushPayload).not.toHaveBeenCalled();
  });

  it("sends to each subscription and reports success", async () => {
    const env = createTestEnv();
    await seedUser(env.DB, "u1", "dad");
    await savePushSubscription(env.DB, "u1", {
      endpoint: "https://fcm.googleapis.com/fcm/send/tok",
      keys: { p256dh: "p", auth: "a" },
    });

    globalThis.fetch = vi.fn(async () => new Response(null, { status: 201 })) as typeof fetch;

    const outcome = await notifyUser(env, "u1", { title: "Bowie", body: "hi", url: "/chat/1" });
    expect(outcome).toEqual({ ok: true });
    expect(buildPushPayload).toHaveBeenCalledOnce();
    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://fcm.googleapis.com/fcm/send/tok",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("delivers once per distinct registration and stops sending to a removed browser", async () => {
    const env = createTestEnv();
    await seedUser(env.DB, "u1", "dad");
    const browser = "https://fcm.googleapis.com/fcm/send/browser";
    const app = "https://fcm.googleapis.com/fcm/send/app";
    for (const endpoint of [browser, app, app]) {
      await savePushSubscription(env.DB, "u1", { endpoint, keys: { p256dh: "p", auth: "a" } });
    }
    const send = vi.fn(async (_url: RequestInfo | URL) => new Response(null, { status: 201 }));
    globalThis.fetch = send as typeof fetch;
    const payload = { title: "Bowie", body: "hi" };
    await notifyUser(env, "u1", payload);
    expect(send.mock.calls.map(([url]) => url).sort()).toEqual([app, browser]);

    await deletePushSubscription(env.DB, "u1", browser);
    send.mockClear();
    await notifyUser(env, "u1", payload);
    expect(send.mock.calls.map(([url]) => url)).toEqual([app]);
  });

  it("removes gone subscriptions without counting as failure", async () => {
    const env = createTestEnv();
    await seedUser(env.DB, "u1", "dad");
    await savePushSubscription(env.DB, "u1", {
      endpoint: "https://fcm.googleapis.com/fcm/send/gone",
      keys: { p256dh: "p", auth: "a" },
    });

    globalThis.fetch = vi.fn(async () => new Response(null, { status: 410 })) as typeof fetch;

    const outcome = await notifyUser(env, "u1", { title: "t", body: "b" });
    expect(outcome).toEqual({ ok: true });
    const left = await env.DB.prepare(`SELECT id FROM push_subscriptions`).all();
    expect(left.results).toHaveLength(0);
  });

  it("returns ok:false when the push service rejects", async () => {
    const env = createTestEnv();
    await seedUser(env.DB, "u1", "dad");
    await savePushSubscription(env.DB, "u1", {
      endpoint: "https://fcm.googleapis.com/fcm/send/bad",
      keys: { p256dh: "p", auth: "a" },
    });

    globalThis.fetch = vi.fn(async () => new Response("nope", { status: 500 })) as typeof fetch;

    const outcome = await notifyUser(env, "u1", { title: "t", body: "b" });
    expect(outcome).toEqual({ ok: false });
  });

  it("returns ok:false when fetch throws", async () => {
    const env = createTestEnv();
    await seedUser(env.DB, "u1", "dad");
    await savePushSubscription(env.DB, "u1", {
      endpoint: "https://fcm.googleapis.com/fcm/send/err",
      keys: { p256dh: "p", auth: "a" },
    });

    globalThis.fetch = vi.fn(async () => {
      throw new Error("network down");
    }) as typeof fetch;

    const outcome = await notifyUser(env, "u1", { title: "t", body: "b" });
    expect(outcome).toEqual({ ok: false });
  });
});

describe("handlePushQueue", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("keeps the notification tag stable across retries but distinct for identical messages", async () => {
    const env = createTestEnv();
    await seedUser(env.DB, "u1", "dad");
    await savePushSubscription(env.DB, "u1", {
      endpoint: "https://example.test/app", keys: { p256dh: "p", auth: "a" },
    });
    vi.mocked(buildPushPayload).mockClear();
    globalThis.fetch = vi.fn(async () => new Response(null, { status: 201 })) as typeof fetch;
    const job = { userId: "u1", title: "Bowie", body: "hi" };
    const messages = [queueMessage(job).msg, queueMessage(job, 2).msg, { ...queueMessage(job).msg, id: "next" }];
    await handlePushQueue({ messages, queue: "chatter-push" } as MessageBatch<PushJob>, env);
    const tags = vi.mocked(buildPushPayload).mock.calls.map(([payload]) => JSON.parse(String(payload.data)).tag);
    expect(tags).toEqual(["qid", "qid", "next"]);
  });

  it("acks successful jobs and retries failures", async () => {
    const env = createTestEnv();
    await seedUser(env.DB, "ok-user", "ok");
    await seedUser(env.DB, "bad-user", "bad");
    await savePushSubscription(env.DB, "ok-user", {
      endpoint: "https://fcm.googleapis.com/fcm/send/ok",
      keys: { p256dh: "p", auth: "a" },
    });
    await savePushSubscription(env.DB, "bad-user", {
      endpoint: "https://fcm.googleapis.com/fcm/send/bad",
      keys: { p256dh: "p", auth: "a" },
    });

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes("/ok")) return new Response(null, { status: 201 });
      return new Response("err", { status: 503 });
    }) as typeof fetch;

    const ok = queueMessage({ userId: "ok-user", title: "t", body: "b" });
    const bad = queueMessage({ userId: "bad-user", title: "t", body: "b" }, 2);

    await handlePushQueue({ messages: [ok.msg, bad.msg], queue: "chatter-push" } as MessageBatch<PushJob>, env);

    expect(ok.ack).toHaveBeenCalledOnce();
    expect(ok.retry).not.toHaveBeenCalled();
    expect(bad.retry).toHaveBeenCalledOnce();
    expect(bad.ack).not.toHaveBeenCalled();
  });

  it("acks when there are no subscriptions (nothing to retry)", async () => {
    const env = createTestEnv();
    await seedUser(env.DB, "u1", "dad");
    const { msg, ack, retry } = queueMessage({ userId: "u1", title: "t", body: "b" });
    await handlePushQueue({ messages: [msg], queue: "chatter-push" } as MessageBatch<PushJob>, env);
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
  });
});
