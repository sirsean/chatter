import { beforeEach, describe, expect, it } from "vitest";
import { MAX_IMAGE_BYTES } from "../../worker/src/media";
import { app } from "../../worker/src/index";
import { createTestEnv, type TestEnv } from "../helpers/env";

function cookieFrom(res: Response): string | null {
  const anyRes = res as Response & { getSetCookie?: () => string[] };
  if (typeof anyRes.getSetCookie === "function") {
    const line = anyRes.getSetCookie().find((c) => c.startsWith("chatter_session="));
    return line ? line.split(";")[0] : null;
  }
  const raw = res.headers.get("set-cookie");
  if (!raw) return null;
  const part = raw.split(",").find((c) => c.trim().startsWith("chatter_session=")) ?? raw;
  return part.split(";")[0].trim();
}

async function json<T = Record<string, unknown>>(res: Response): Promise<T> {
  return res.json() as Promise<T>;
}

describe("API integration", () => {
  let env: TestEnv;

  beforeEach(() => {
    env = createTestEnv({ ADMIN_BOOTSTRAP_PASSWORD: "admin-password-123" });
  });

  async function fetchApi(path: string, init: RequestInit = {}) {
    return app.fetch(new Request(`https://chatter.test${path}`, init), env);
  }

  async function signup(username: string, password = "password123") {
    const res = await fetchApi("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password, display_name: username }),
    });
    expect(res.status).toBe(200);
  }

  async function adminCookie() {
    const res = await fetchApi("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin-password-123" }),
    });
    expect(res.status).toBe(200);
    return cookieFrom(res)!;
  }

  async function approveAllPending(adminCk: string) {
    const pending = await json<{ pending: { id: string }[] }>(
      await fetchApi("/api/admin/pending", { headers: { Cookie: adminCk } }),
    );
    for (const u of pending.pending) {
      const res = await fetchApi(`/api/admin/users/${u.id}/approve`, {
        method: "POST",
        headers: { Cookie: adminCk, "Content-Type": "application/json" },
        body: "{}",
      });
      expect(res.status).toBe(200);
    }
  }

  async function login(username: string, password = "password123") {
    const res = await fetchApi("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    return { res, cookie: cookieFrom(res) };
  }

  async function seedApprovedPair() {
    await signup("dad");
    await signup("bowie");
    const adminCk = await adminCookie();
    await approveAllPending(adminCk);
    const dad = await login("dad");
    const bowie = await login("bowie");
    expect(dad.res.status).toBe(200);
    expect(bowie.res.status).toBe(200);
    return { adminCk, dadCookie: dad.cookie!, bowieCookie: bowie.cookie! };
  }

  async function startChat(dadCookie: string) {
    const users = await json<{ users: { id: string; username: string }[] }>(
      await fetchApi("/api/users", { headers: { Cookie: dadCookie } }),
    );
    const bowie = users.users.find((u) => u.username === "bowie")!;
    const conv = await json<{ id: string }>(
      await fetchApi("/api/conversations", {
        method: "POST",
        headers: { Cookie: dadCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ peer_id: bowie.id }),
      }),
    );
    return { conversationId: conv.id, bowieId: bowie.id };
  }

  it("marks prefetched history read only when the chat opens, even for an empty delta", async () => {
    const { dadCookie, bowieCookie } = await seedApprovedPair();
    const { conversationId } = await startChat(dadCookie);
    const path = `/api/conversations/${conversationId}/messages`;
    const headers = { Cookie: bowieCookie };
    const unread = async () => (await json<{ conversations: { unread_count: number }[] }>(
      await fetchApi("/api/conversations", { headers }),
    )).conversations[0].unread_count;
    await fetchApi(path, { method: "POST", headers: { Cookie: dadCookie }, body: JSON.stringify({ body: "hello" }) });
    const preview = await json<{ messages: { id: string }[] }>(await fetchApi(path + "?mode=prefetch", { headers }));
    expect(await unread()).toBe(1);
    const delta = await fetchApi(path + "?mode=read&after=" + preview.messages[0].id, { headers });
    expect(await json(delta)).toEqual({ messages: [], hasMore: false });
    expect(await unread()).toBe(0);
  });

  it("binds queued sends to the session and deduplicates concurrent and replayed sends", async () => {
    const { dadCookie, bowieCookie } = await seedApprovedPair();
    const { conversationId, bowieId } = await startChat(dadCookie);
    const me = await json<{ user: { id: string }; expiresAt: string }>(
      await fetchApi("/api/auth/me", { headers: { Cookie: dadCookie } }),
    );
    expect(Date.parse(me.expiresAt)).toBeGreaterThan(Date.now());
    const path = `/api/conversations/${conversationId}/messages`;
    const id = crypto.randomUUID();
    const send = (cookie: string, owner: string, key = id) => {
      const form = new FormData();
      form.set("media", new File(["photo"], "photo.jpg", { type: "image/jpeg" }));
      return fetchApi(path, {
        method: "POST",
        headers: { Cookie: cookie, "Idempotency-Key": key, "X-Chatter-User": owner },
        body: form,
      });
    };
    expect((await send(bowieCookie, me.user.id)).status).toBe(401);
    expect((await send(dadCookie, me.user.id, "invalid")).status).toBe(400);
    expect(env._sent).toHaveLength(0);
    const results = await Promise.all([send(dadCookie, me.user.id), send(dadCookie, me.user.id)]);
    const original = await json(results[0]);
    expect(original).toMatchObject({ message: { id, sender_id: me.user.id, media_type: "image" } });
    expect(await json(results[1])).toEqual(original);
    expect(await json(await send(dadCookie, me.user.id))).toEqual(original);
    expect((await send(bowieCookie, bowieId)).status).toBe(409);
    expect(env._sent).toHaveLength(1);
    expect(env._media.size).toBe(1);
    expect((await env.DB.prepare("SELECT id FROM messages").all()).results).toEqual([{ id }]);
  });

  it("bootstraps admin on first request and rejects bad admin login", async () => {
    const bad = await fetchApi("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "wrong" }),
    });
    expect(bad.status).toBe(401);

    const ok = await fetchApi("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin-password-123" }),
    });
    expect(ok.status).toBe(200);
    const body = await json<{ user: { role: string } }>(ok);
    expect(body.user.role).toBe("admin");
    expect(cookieFrom(ok)).toMatch(/^chatter_session=/);
  });

  it("signup → pending login blocked → admin approve → login → chat + enqueue push", async () => {
    for (const username of ["dad", "bowie"]) {
      await signup(username);
    }

    const dup = await fetchApi("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "dad", password: "password123" }),
    });
    expect(dup.status).toBe(409);

    const pendingLogin = await login("dad");
    expect(pendingLogin.res.status).toBe(403);

    const adminCk = await adminCookie();
    const pending = await json<{ pending: { id: string; username: string }[] }>(
      await fetchApi("/api/admin/pending", { headers: { Cookie: adminCk } }),
    );
    expect(pending.pending.map((u) => u.username).sort()).toEqual(["bowie", "dad"]);
    await approveAllPending(adminCk);

    const dadLogin = await login("dad");
    expect(dadLogin.res.status).toBe(200);
    const dadCookie = dadLogin.cookie!;

    const adminOnChat = await fetchApi("/api/users", { headers: { Cookie: adminCk } });
    expect(adminOnChat.status).toBe(403);

    const { conversationId, bowieId } = await startChat(dadCookie);

    env._sent.length = 0;
    const msg = await fetchApi(`/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { Cookie: dadCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ body: "Good morning princess!" }),
    });
    expect(msg.status).toBe(200);
    expect((await json<{ message: { body: string } }>(msg)).message.body).toBe("Good morning princess!");
    expect(env._sent).toEqual([
      expect.objectContaining({
        userId: bowieId,
        title: "dad",
        body: "Good morning princess!",
        url: `/chat/${conversationId}`,
      }),
    ]);

    const empty = await fetchApi(`/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { Cookie: dadCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ body: "   " }),
    });
    expect(empty.status).toBe(400);
  });

  it("rejects invalid signup payloads", async () => {
    const shortUser = await fetchApi("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "ab", password: "password123" }),
    });
    expect(shortUser.status).toBe(400);

    const shortPass = await fetchApi("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "validuser", password: "short" }),
    });
    expect(shortPass.status).toBe(400);
  });

  it("requires auth for protected routes", async () => {
    const res = await fetchApi("/api/conversations");
    expect(res.status).toBe(401);
  });

  describe("auth edge cases", () => {
    it("rejects wrong password and admin via user login", async () => {
      await signup("dad");
      await approveAllPending(await adminCookie());

      const wrong = await login("dad", "not-the-password");
      expect(wrong.res.status).toBe(401);

      const adminAsUser = await login("admin", "admin-password-123");
      expect(adminAsUser.res.status).toBe(401);
      expect((await json(adminAsUser.res)).error).toMatch(/admin/i);
    });

    it("blocks rejected users and shows pending gate when a session exists", async () => {
      await signup("kid");
      const adminCk = await adminCookie();
      const pending = await json<{ pending: { id: string; username: string }[] }>(
        await fetchApi("/api/admin/pending", { headers: { Cookie: adminCk } }),
      );
      const kid = pending.pending.find((u) => u.username === "kid")!;

      const reject = await fetchApi(`/api/admin/users/${kid.id}/reject`, {
        method: "POST",
        headers: { Cookie: adminCk, "Content-Type": "application/json" },
        body: "{}",
      });
      expect(reject.status).toBe(200);

      const rejectedLogin = await login("kid");
      expect(rejectedLogin.res.status).toBe(403);
      expect((await json(rejectedLogin.res)).status).toBe("rejected");

      await signup("waiting");
      const waiting = (
        await json<{ pending: { id: string; username: string }[] }>(
          await fetchApi("/api/admin/pending", { headers: { Cookie: adminCk } }),
        )
      ).pending.find((u) => u.username === "waiting")!;

      // Pending users can't log in, but /me still reports gate if a session row exists
      await env.DB.prepare(
        `INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
      )
        .bind(
          "pending-session",
          waiting.id,
          new Date(Date.now() + 60_000).toISOString(),
          new Date().toISOString(),
        )
        .run();
      const gated = await json<{ user: { username: string }; gate?: string }>(
        await fetchApi("/api/auth/me", { headers: { Cookie: "chatter_session=pending-session" } }),
      );
      expect(gated.user.username).toBe("waiting");
      expect(gated.gate).toBe("pending");
    });

    it("logout clears the session", async () => {
      await signup("dad");
      await approveAllPending(await adminCookie());
      const { cookie } = await login("dad");

      const before = await fetchApi("/api/auth/me", { headers: { Cookie: cookie! } });
      expect((await json<{ user: { username: string } | null }>(before)).user?.username).toBe("dad");

      const logout = await fetchApi("/api/auth/logout", {
        method: "POST",
        headers: { Cookie: cookie!, "Content-Type": "application/json" },
        body: "{}",
      });
      expect(logout.status).toBe(200);

      const after = await fetchApi("/api/auth/me", { headers: { Cookie: cookie! } });
      expect((await json<{ user: null }>(after)).user).toBeNull();
    });
  });

  describe("conversation authorization", () => {
    it("forbids outsiders from reading or posting in a chat", async () => {
      await signup("dad");
      await signup("bowie");
      await signup("stranger");
      await approveAllPending(await adminCookie());

      const dad = await login("dad");
      const stranger = await login("stranger");
      const { conversationId } = await startChat(dad.cookie!);

      const getConv = await fetchApi(`/api/conversations/${conversationId}`, {
        headers: { Cookie: stranger.cookie! },
      });
      expect(getConv.status).toBe(404);

      const getMsgs = await fetchApi(`/api/conversations/${conversationId}/messages`, {
        headers: { Cookie: stranger.cookie! },
      });
      expect(getMsgs.status).toBe(404);

      const post = await fetchApi(`/api/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { Cookie: stranger.cookie!, "Content-Type": "application/json" },
        body: JSON.stringify({ body: "intruder" }),
      });
      expect(post.status).toBe(404);
    });

    it("rejects chatting with yourself", async () => {
      const { dadCookie } = await seedApprovedPair();
      const me = await json<{ user: { id: string } }>(
        await fetchApi("/api/auth/me", { headers: { Cookie: dadCookie } }),
      );
      const res = await fetchApi("/api/conversations", {
        method: "POST",
        headers: { Cookie: dadCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ peer_id: me.user.id }),
      });
      expect(res.status).toBe(400);
    });
  });

  it("walks bounded message pages in both directions across timestamp ties", async () => {
    const { dadCookie } = await seedApprovedPair();
    const { conversationId, bowieId: sender } = await startChat(dadCookie);
    const path = `/api/conversations/${conversationId}/messages`;
    const headers = { Cookie: dadCookie };
    async function page(query = "") {
      const res = await fetchApi(path + query, { headers });
      expect(res.status).toBe(200);
      const { messages, hasMore } = await json<{ messages: { id: string }[]; hasMore: boolean }>(res);
      return { ids: messages.map((m) => m.id), hasMore };
    }

    expect(await page()).toEqual({ ids: [], hasMore: false });
    const ids = Array.from({ length: 85 }, (_, i) => `message-${85 - i}`);
    for (const mid of ids) {
      await env.DB.prepare(
        "INSERT INTO messages (id, conversation_id, sender_id, body, created_at) VALUES (?, ?, ?, ?, ?)",
      ).bind(mid, conversationId, sender, mid, "2026-07-16T12:00:00.000Z").run();
    }

    expect(await page(`?before=${ids[40]}`)).toEqual({ ids: ids.slice(0, 40), hasMore: false });
    // Fetching history alone must not mark the conversation read.
    const cursors = await env.DB.prepare("SELECT * FROM read_cursors").all();
    expect(cursors.results).toHaveLength(0);
    const newest = await page();
    expect(newest).toEqual({ ids: ids.slice(45), hasMore: true });
    const older = await page(`?before=${newest.ids[0]}`);
    expect(older).toEqual({ ids: ids.slice(5, 45), hasMore: true });
    expect(await page(`?before=${older.ids[0]}`)).toEqual({ ids: ids.slice(0, 5), hasMore: false });
    const next = await page(`?after=${ids[4]}`);
    expect(next).toEqual({ ids: ids.slice(5, 45), hasMore: true });
    expect(await page(`?after=${next.ids.at(-1)}`)).toEqual({ ...newest, hasMore: false });
    expect(await page(`?after=${ids.at(-1)}`)).toEqual({ ids: [], hasMore: false });
    expect((await fetchApi(path + "?before=a&after=b", { headers })).status).toBe(400);
  });

  describe("media messages and serving", () => {
    it("stores an image message in R2 and serves it", async () => {
      const { dadCookie, bowieCookie } = await seedApprovedPair();
      const { conversationId } = await startChat(dadCookie);

      const form = new FormData();
      form.append("body", "look");
      form.append("media", new File([new Uint8Array([1, 2, 3, 4])], "pic.png", { type: "image/png" }));

      const send = await fetchApi(`/api/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { Cookie: dadCookie },
        body: form,
      });
      expect(send.status).toBe(200);
      const msg = await json<{ message: { media_key: string; media_type: string; body: string } }>(send);
      expect(msg.message.media_type).toBe("image");
      expect(msg.message.body).toBe("look");
      expect(msg.message.media_key).toMatch(/^messages\//);
      expect(env._media.has(msg.message.media_key)).toBe(true);
      expect(env._sent[0]?.body).toBe("look");

      // Media-only message uses a generic preview
      env._sent.length = 0;
      const mediaOnly = new FormData();
      mediaOnly.append("media", new File([new Uint8Array([5])], "x.jpg", { type: "image/jpeg" }));
      const photo = await fetchApi(`/api/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { Cookie: dadCookie },
        body: mediaOnly,
      });
      expect(photo.status).toBe(200);
      expect(env._sent[0]?.body).toBe("sent a photo");

      const media = await fetchApi(`/api/media/${msg.message.media_key}`, {
        headers: { Cookie: bowieCookie },
      });
      expect(media.status).toBe(200);
      expect(media.headers.get("Content-Type")).toBe("image/png");
      expect(new Uint8Array(await media.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
    });

    it("rejects unsupported and oversized media", async () => {
      const { dadCookie } = await seedApprovedPair();
      const { conversationId } = await startChat(dadCookie);

      const pdf = new FormData();
      pdf.append("media", new File([new Uint8Array([1])], "x.pdf", { type: "application/pdf" }));
      expect(
        (
          await fetchApi(`/api/conversations/${conversationId}/messages`, {
            method: "POST",
            headers: { Cookie: dadCookie },
            body: pdf,
          })
        ).status,
      ).toBe(400);

      const huge = new FormData();
      huge.append(
        "media",
        new File([new Uint8Array(MAX_IMAGE_BYTES + 1)], "big.png", { type: "image/png" }),
      );
      const oversize = await fetchApi(`/api/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { Cookie: dadCookie },
        body: huge,
      });
      expect(oversize.status).toBe(400);
      expect((await json(oversize)).error).toMatch(/too large/i);
    });

    it("blocks path traversal on media URLs", async () => {
      const { dadCookie } = await seedApprovedPair();
      const res = await fetchApi("/api/media/avatars/../secrets.txt", {
        headers: { Cookie: dadCookie },
      });
      expect(res.status).toBe(404);
    });
  });

  describe("push HTTP and enqueue failure", () => {
    it("identifies the current registration privately and scopes removal to the owner", async () => {
      const { dadCookie, bowieCookie } = await seedApprovedPair();
      const post = (path: string, cookie: string, body: unknown) =>
        fetchApi(path, {
          method: "POST",
          headers: { Cookie: cookie, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      const browser = "https://example.test/browser";
      const app = "https://example.test/app";
      for (const endpoint of [browser, app]) {
        const response = await post("/api/push/subscribe", dadCookie, {
          endpoint, keys: { p256dh: "key", auth: "secret" },
        });
        expect(response.status).toBe(200);
      }
      const path = "/api/push/subscriptions";
      const list = async (cookie: string, endpoint = app) => {
        const response = await post(path, cookie, { endpoint });
        expect(response.status).toBe(200);
        return (await json<{ subscriptions: { id: string; current: boolean; created_at: string }[] }>(response)).subscriptions;
      };
      expect((await post(path, "", { endpoint: app })).status).toBe(401);
      expect(await list(bowieCookie)).toEqual([]);
      const registrations = await list(dadCookie);
      expect(registrations).toHaveLength(2);
      const here = registrations.find((r) => r.current)!;
      const other = registrations.find((r) => !r.current)!;
      for (const r of registrations) {
        expect(r).toEqual({ id: expect.any(String), current: expect.any(Boolean), created_at: expect.any(String) });
      }
      expect((await list(dadCookie, browser)).find((r) => r.current)?.id).toBe(other.id);
      const remove = (cookie: string) =>
        fetchApi(`${path}/${other.id}`, { method: "DELETE", headers: { Cookie: cookie } });
      await remove(bowieCookie);
      expect(await list(dadCookie)).toEqual(registrations);
      expect((await remove(dadCookie)).status).toBe(200);
      expect(await list(dadCookie)).toEqual([here]);
      expect(await list(dadCookie, browser)).toEqual([{ ...here, current: false }]);
    });

    it("subscribes and unsubscribes push endpoints", async () => {
      const { dadCookie } = await seedApprovedPair();

      const vapid = await json<{ publicKey: string }>(
        await fetchApi("/api/push/vapid-public-key", { headers: { Cookie: dadCookie } }),
      );
      expect(vapid.publicKey.length).toBeGreaterThan(0);

      const bad = await fetchApi("/api/push/subscribe", {
        method: "POST",
        headers: { Cookie: dadCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: "https://example/push" }),
      });
      expect(bad.status).toBe(400);

      const sub = await fetchApi("/api/push/subscribe", {
        method: "POST",
        headers: { Cookie: dadCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/tok",
          keys: { p256dh: "p", auth: "a" },
        }),
      });
      expect(sub.status).toBe(200);

      const row = await env.DB.prepare(`SELECT endpoint FROM push_subscriptions`).first<{ endpoint: string }>();
      expect(row?.endpoint).toContain("fcm.googleapis.com");

      const del = await fetchApi("/api/push/subscribe", {
        method: "DELETE",
        headers: { Cookie: dadCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: "https://fcm.googleapis.com/fcm/send/tok" }),
      });
      expect(del.status).toBe(200);
      expect((await env.DB.prepare(`SELECT id FROM push_subscriptions`).all()).results).toHaveLength(0);
    });

    it("still saves the message when queue enqueue fails", async () => {
      env = createTestEnv({ ADMIN_BOOTSTRAP_PASSWORD: "admin-password-123" }, { failSend: true });
      await signup("dad");
      await signup("bowie");
      await approveAllPending(await adminCookie());
      const dad = await login("dad");
      const { conversationId } = await startChat(dad.cookie!);

      const msg = await fetchApi(`/api/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { Cookie: dad.cookie!, "Content-Type": "application/json" },
        body: JSON.stringify({ body: "still delivered" }),
      });
      expect(msg.status).toBe(200);
      expect(env._sent).toHaveLength(0);

      const listed = await json<{ messages: { body: string }[] }>(
        await fetchApi(`/api/conversations/${conversationId}/messages`, {
          headers: { Cookie: dad.cookie! },
        }),
      );
      expect(listed.messages.some((m) => m.body === "still delivered")).toBe(true);
    });
  });

  describe("profile", () => {
    it("updates display name and avatar", async () => {
      const { dadCookie } = await seedApprovedPair();

      const renamed = await fetchApi("/api/me", {
        method: "PUT",
        headers: { Cookie: dadCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ display_name: "Dad" }),
      });
      expect(renamed.status).toBe(200);
      expect((await json<{ user: { display_name: string } }>(renamed)).user.display_name).toBe("Dad");

      const form = new FormData();
      form.append("display_name", "Papa");
      form.append("avatar", new File([new Uint8Array([9, 9])], "a.png", { type: "image/png" }));
      const withAvatar = await fetchApi("/api/me", {
        method: "PUT",
        headers: { Cookie: dadCookie },
        body: form,
      });
      expect(withAvatar.status).toBe(200);
      const user = (await json<{ user: { display_name: string; avatar_key: string } }>(withAvatar)).user;
      expect(user.display_name).toBe("Papa");
      expect(user.avatar_key).toMatch(/^avatars\//);
      expect(env._media.has(user.avatar_key)).toBe(true);

      const badAvatar = new FormData();
      badAvatar.append("avatar", new File([new Uint8Array([1])], "x.pdf", { type: "application/pdf" }));
      expect(
        (
          await fetchApi("/api/me", {
            method: "PUT",
            headers: { Cookie: dadCookie },
            body: badAvatar,
          })
        ).status,
      ).toBe(400);
    });
  });
});
