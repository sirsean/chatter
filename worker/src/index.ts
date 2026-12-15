import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import {
  clearSessionCookie,
  createSession,
  deleteSession,
  getSessionIdFromCookie,
  getUserBySession,
  hashPassword,
  isValidUsername,
  newId,
  nowIso,
  sanitizePlainText,
  setSessionCookie,
  toPublicUser,
  verifyPassword,
} from "./auth";
import {
  findUserById,
  findUserByUsername,
  getConversationPeer,
  getOrCreateConversation,
  listApprovedPeers,
  listConversationsForUser,
  listMessages,
  listPendingUsers,
  markConversationRead,
  userInConversation,
} from "./db";
import {
  detectMediaKind,
  extensionFor,
  getMediaObject,
  maxBytesFor,
  putMediaObject,
} from "./media";
import { deletePushSubscription, enqueuePush, handlePushQueue, savePushSubscription } from "./push";
import type { AppVariables, Env, Message, PushJob } from "./types";

type App = { Bindings: Env; Variables: AppVariables };

const app = new Hono<App>();

async function ensureAdmin(env: Env) {
  const username = (env.ADMIN_USERNAME || "admin").toLowerCase();
  const existing = await findUserByUsername(env.DB, username);
  if (existing) return;
  const password = env.ADMIN_BOOTSTRAP_PASSWORD;
  if (!password) return;
  const password_hash = await hashPassword(password);
  await env.DB.prepare(
    `INSERT INTO users (id, username, password_hash, display_name, avatar_key, role, status, created_at)
     VALUES (?, ?, ?, ?, NULL, 'admin', 'approved', ?)`,
  )
    .bind(newId(), username, password_hash, "Admin", nowIso())
    .run();
}

app.use("*", async (c, next) => {
  try {
    await ensureAdmin(c.env);
  } catch {
    // DB may not be migrated yet
  }
  await next();
});

const requireAuth = (opts: { admin?: boolean; approved?: boolean } = {}) =>
  createMiddleware<App>(async (c, next) => {
    const sid = getSessionIdFromCookie(c.req.header("Cookie"));
    if (!sid) return c.json({ error: "Unauthorized" }, 401);
    const user = await getUserBySession(c.env.DB, sid);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    // The session cookie may have changed in another tab since this work was queued.
    const expected = c.req.header("X-Chatter-User");
    if (expected && expected !== user.id) return c.json({ error: "Account changed" }, 401);
    if (opts.admin && user.role !== "admin") return c.json({ error: "Forbidden" }, 403);
    if (opts.approved && user.role === "user" && user.status !== "approved") {
      return c.json({ error: "Account not approved", status: user.status }, 403);
    }
    // Admins can use admin routes; chat routes require approved users only
    if (opts.approved && user.role === "admin") {
      return c.json({ error: "Use the user login for chat" }, 403);
    }
    c.set("user", toPublicUser(user));
    await next();
  });

app.post("/api/auth/signup", async (c) => {
  const body = await c.req.json<{ username?: string; password?: string; display_name?: string }>();
  const username = (body.username || "").trim();
  const password = body.password || "";
  const display_name = sanitizePlainText(body.display_name || username, 64);

  if (!isValidUsername(username)) {
    return c.json({ error: "Username must be 3–32 characters (letters, numbers, underscore)" }, 400);
  }
  if (password.length < 8) {
    return c.json({ error: "Password must be at least 8 characters" }, 400);
  }

  const existing = await findUserByUsername(c.env.DB, username);
  if (existing) return c.json({ error: "Username already taken" }, 409);

  const password_hash = await hashPassword(password);
  await c.env.DB.prepare(
    `INSERT INTO users (id, username, password_hash, display_name, avatar_key, role, status, created_at)
     VALUES (?, ?, ?, ?, NULL, 'user', 'pending', ?)`,
  )
    .bind(newId(), username.toLowerCase(), password_hash, display_name, nowIso())
    .run();

  return c.json({
    ok: true,
    message: "Signup received. An admin must approve your account before you can log in.",
  });
});

app.post("/api/auth/login", async (c) => {
  const body = await c.req.json<{ username?: string; password?: string }>();
  const username = (body.username || "").trim();
  const password = body.password || "";

  const user = await findUserByUsername(c.env.DB, username);
  if (!user) {
    return c.json({ error: "Invalid username or password" }, 401);
  }
  if (!(await verifyPassword(password, user.password_hash))) {
    return c.json({ error: "Invalid username or password" }, 401);
  }
  if (user.role === "admin") {
    return c.json({ error: "Admin accounts sign in at /admin/login" }, 401);
  }
  if (user.status === "pending") {
    return c.json({ error: "Your account is waiting for admin approval", status: "pending" }, 403);
  }
  if (user.status === "rejected") {
    return c.json({ error: "Your signup was not approved", status: "rejected" }, 403);
  }

  const session = await createSession(c.env.DB, user.id);
  setSessionCookie(c, session.id, session.expires_at);
  return c.json({ user: toPublicUser(user), expiresAt: session.expires_at });
});

app.post("/api/auth/logout", async (c) => {
  const sid = getSessionIdFromCookie(c.req.header("Cookie"));
  if (sid) await deleteSession(c.env.DB, sid);
  clearSessionCookie(c);
  return c.json({ ok: true });
});

app.get("/api/auth/me", async (c) => {
  const sid = getSessionIdFromCookie(c.req.header("Cookie"));
  if (!sid) return c.json({ user: null });
  const user = await getUserBySession(c.env.DB, sid);
  if (!user) return c.json({ user: null });
  return c.json({
    user: toPublicUser(user),
    expiresAt: user.session_expires,
    gate: user.role === "user" && user.status !== "approved" ? user.status : undefined,
  });
});

app.post("/api/admin/login", async (c) => {
  const body = await c.req.json<{ username?: string; password?: string }>();
  const username = (body.username || "").trim();
  const password = body.password || "";

  const user = await findUserByUsername(c.env.DB, username);
  if (!user || user.role !== "admin") {
    return c.json({ error: "Invalid credentials" }, 401);
  }
  if (!(await verifyPassword(password, user.password_hash))) {
    return c.json({ error: "Invalid credentials" }, 401);
  }

  const session = await createSession(c.env.DB, user.id);
  setSessionCookie(c, session.id, session.expires_at);
  return c.json({ user: toPublicUser(user) });
});

app.get("/api/admin/pending", requireAuth({ admin: true }), async (c) => {
  const pending = await listPendingUsers(c.env.DB);
  return c.json({ pending });
});

app.post("/api/admin/users/:id/approve", requireAuth({ admin: true }), async (c) => {
  const id = c.req.param("id");
  const user = await findUserById(c.env.DB, id);
  if (!user || user.role !== "user") return c.json({ error: "User not found" }, 404);
  await c.env.DB.prepare(`UPDATE users SET status = 'approved' WHERE id = ?`).bind(id).run();
  return c.json({ ok: true });
});

app.post("/api/admin/users/:id/reject", requireAuth({ admin: true }), async (c) => {
  const id = c.req.param("id");
  const user = await findUserById(c.env.DB, id);
  if (!user || user.role !== "user") return c.json({ error: "User not found" }, 404);
  await c.env.DB.prepare(`UPDATE users SET status = 'rejected' WHERE id = ?`).bind(id).run();
  return c.json({ ok: true });
});

app.get("/api/users", requireAuth({ approved: true }), async (c) => {
  const users = await listApprovedPeers(c.env.DB, c.get("user").id);
  return c.json({ users });
});

app.get("/api/me", requireAuth({ approved: true }), async (c) => {
  return c.json({ user: c.get("user") });
});

app.put("/api/me", requireAuth({ approved: true }), async (c) => {
  const me = c.get("user");
  const contentType = c.req.header("Content-Type") || "";

  if (contentType.includes("multipart/form-data")) {
    const form = await c.req.formData();
    const displayNameRaw = form.get("display_name");
    const display_name =
      typeof displayNameRaw === "string" ? sanitizePlainText(displayNameRaw, 64) : undefined;
    const file = form.get("avatar");

    let avatar_key: string | undefined;
    if (file instanceof File && file.size > 0) {
      const kind = detectMediaKind(file.type);
      if (kind !== "image") return c.json({ error: "Avatar must be an image" }, 400);
      if (file.size > maxBytesFor("avatar")) return c.json({ error: "Avatar too large (max 10MB)" }, 400);
      avatar_key = `avatars/${me.id}/${newId()}.${extensionFor(file.type)}`;
      await putMediaObject(c.env.MEDIA, avatar_key, await file.arrayBuffer(), file.type);
    }

    if (display_name !== undefined) {
      await c.env.DB.prepare(`UPDATE users SET display_name = ? WHERE id = ?`).bind(display_name, me.id).run();
    }
    if (avatar_key) {
      await c.env.DB.prepare(`UPDATE users SET avatar_key = ? WHERE id = ?`).bind(avatar_key, me.id).run();
    }

    const updated = await findUserById(c.env.DB, me.id);
    return c.json({ user: updated ? toPublicUser(updated) : me });
  }

  const body = await c.req.json<{ display_name?: string }>();
  if (typeof body.display_name === "string") {
    await c.env.DB.prepare(`UPDATE users SET display_name = ? WHERE id = ?`)
      .bind(sanitizePlainText(body.display_name, 64), me.id)
      .run();
  }
  const updated = await findUserById(c.env.DB, me.id);
  return c.json({ user: updated ? toPublicUser(updated) : me });
});

app.get("/api/conversations", requireAuth({ approved: true }), async (c) => {
  const conversations = await listConversationsForUser(c.env.DB, c.get("user").id);
  return c.json({ conversations });
});

app.post("/api/conversations", requireAuth({ approved: true }), async (c) => {
  const me = c.get("user");
  const body = await c.req.json<{ peer_id?: string }>();
  const peerId = body.peer_id;
  if (!peerId) return c.json({ error: "peer_id required" }, 400);
  if (peerId === me.id) return c.json({ error: "Cannot chat with yourself" }, 400);

  const peer = await findUserById(c.env.DB, peerId);
  if (!peer || peer.role !== "user" || peer.status !== "approved") {
    return c.json({ error: "User not found" }, 404);
  }

  const { id, created } = await getOrCreateConversation(c.env.DB, me.id, peerId);
  return c.json({ id, created, peer: toPublicUser(peer) });
});

app.get("/api/conversations/:id", requireAuth({ approved: true }), async (c) => {
  const me = c.get("user");
  const id = c.req.param("id");
  if (!(await userInConversation(c.env.DB, id, me.id))) {
    return c.json({ error: "Not found" }, 404);
  }
  const peer = await getConversationPeer(c.env.DB, id, me.id);
  return c.json({ id, peer });
});

app.get("/api/conversations/:id/messages", requireAuth({ approved: true }), async (c) => {
  const me = c.get("user");
  const id = c.req.param("id");
  if (!(await userInConversation(c.env.DB, id, me.id))) {
    return c.json({ error: "Not found" }, 404);
  }
  const { before, after, since, mode } = c.req.query();
  const cursors = [before, after, since].filter((value) => value !== undefined);
  if (cursors.length > 1 || cursors[0] === "") {
    return c.json({ error: "Expected a single non-empty message cursor" }, 400);
  }
  const page = await listMessages(c.env.DB, id, { before, after, since });
  const latest = page.messages.at(-1);
  if (!before && mode !== "prefetch") {
    // After a background catch-up, opening the chat may return an empty delta.
    // Mark only the cursor the client displayed, never a newer unseen message.
    const viewed = latest ?? (after && mode === "read"
      ? await c.env.DB.prepare("SELECT created_at FROM messages WHERE conversation_id = ? AND id = ?")
          .bind(id, after).first<{ created_at: string }>()
      : null);
    if (viewed) await markConversationRead(c.env.DB, me.id, id, viewed.created_at);
  }
  return c.json(page);
});

app.post("/api/conversations/:id/messages", requireAuth({ approved: true }), async (c) => {
  const me = c.get("user");
  const conversationId = c.req.param("id");
  if (!(await userInConversation(c.env.DB, conversationId, me.id))) {
    return c.json({ error: "Not found" }, 404);
  }

  // Old clients can omit the key. A queued send reuses its UUID on every attempt.
  const key = c.req.header("Idempotency-Key");
  if (key !== undefined && (!c.req.header("X-Chatter-User") ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(key))) {
    return c.json({ error: "Invalid send identity" }, 400);
  }
  const id = key ?? newId();
  const existing = () => c.env.DB.prepare(
    "SELECT * FROM messages WHERE id = ? AND conversation_id = ? AND sender_id = ?",
  ).bind(id, conversationId, me.id).first<Message>();
  if (key) {
    const message = await existing();
    if (message) return c.json({ message });
  }

  const contentType = c.req.header("Content-Type") || "";
  let body: string | null = null;
  let media_key: string | null = null;
  let media_type: "image" | "video" | null = null;

  if (contentType.includes("multipart/form-data")) {
    const form = await c.req.formData();
    const text = form.get("body");
    if (typeof text === "string" && text.trim()) body = sanitizePlainText(text);
    const file = form.get("media");
    if (file instanceof File && file.size > 0) {
      const kind = detectMediaKind(file.type);
      if (!kind) return c.json({ error: "Unsupported media type" }, 400);
      if (file.size > maxBytesFor(kind)) {
        return c.json(
          { error: kind === "image" ? "Image too large (max 10MB)" : "Video too large (max 50MB)" },
          400,
        );
      }
      media_type = kind;
      media_key = `messages/${conversationId}/${newId()}.${extensionFor(file.type)}`;
      await putMediaObject(c.env.MEDIA, media_key, await file.arrayBuffer(), file.type);
    }
  } else {
    const json = await c.req.json<{ body?: string }>();
    if (typeof json.body === "string" && json.body.trim()) body = sanitizePlainText(json.body);
  }

  if (!body && !media_key) {
    return c.json({ error: "Message must include text or media" }, 400);
  }

  const created_at = nowIso();
  const inserted = await c.env.DB.prepare(
    `INSERT INTO messages (id, conversation_id, sender_id, body, media_key, media_type, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING RETURNING id`,
  )
    .bind(id, conversationId, me.id, body, media_key, media_type, created_at)
    .first();
  if (!inserted) {
    // Only the winning insert sends a push. Concurrent uploads use separate R2 keys.
    if (media_key) await c.env.MEDIA.delete(media_key);
    const message = await existing();
    if (message) return c.json({ message });
    return c.json({ error: "Message ID in use" }, 409);
  }

  await markConversationRead(c.env.DB, me.id, conversationId, created_at);

  const peer = await getConversationPeer(c.env.DB, conversationId, me.id);
  if (peer) {
    const preview = body
      ? body.slice(0, 80)
      : media_type === "image"
        ? "sent a photo"
        : media_type === "video"
          ? "sent a video"
          : "sent a message";
    try {
      await enqueuePush(c.env, {
        userId: peer.id,
        title: me.display_name || me.username,
        body: preview,
        url: `/chat/${conversationId}`,
      });
    } catch (err) {
      // Message is already saved; don't fail the send if the queue write fails.
      console.error("push.enqueue_failed", {
        conversationId,
        userId: peer.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  } else {
    console.warn("push.skip", { conversationId, reason: "no_peer" });
  }

  return c.json({
    message: {
      id,
      conversation_id: conversationId,
      sender_id: me.id,
      body,
      media_key,
      media_type,
      created_at,
    },
  });
});

app.get("/api/media/*", requireAuth({ approved: true }), async (c) => {
  const url = new URL(c.req.url);
  const key = decodeURIComponent(url.pathname.replace(/^\/api\/media\//, ""));
  if (!key || key.includes("..")) return c.json({ error: "Not found" }, 404);

  const obj = await getMediaObject(c.env.MEDIA, key);
  if (!obj) return c.json({ error: "Not found" }, 404);

  const headers = new Headers();
  headers.set("Content-Type", obj.httpMetadata?.contentType || "application/octet-stream");
  headers.set("Cache-Control", "private, max-age=3600");
  return new Response(obj.body, { headers });
});

app.get("/api/push/vapid-public-key", requireAuth({ approved: true }), async (c) => {
  return c.json({ publicKey: c.env.VAPID_PUBLIC_KEY || "" });
});

// Compare on the server so other subscriptions' endpoints and keys stay private.
app.post("/api/push/subscriptions", requireAuth({ approved: true }), async (c) => {
  const { endpoint } = await c.req.json<{ endpoint?: string }>();
  if (typeof endpoint !== "string" || !endpoint) return c.json({ error: "endpoint required" }, 400);
  const { results } = await c.env.DB.prepare(
    `SELECT id, created_at, endpoint = ? AS current FROM push_subscriptions
     WHERE user_id = ? ORDER BY created_at DESC, id`,
  )
    .bind(endpoint, c.get("user").id)
    .all<{ id: string; created_at: string; current: number }>();
  return c.json({ subscriptions: results.map((row) => ({ ...row, current: Boolean(row.current) })) });
});

app.delete("/api/push/subscriptions/:id", requireAuth({ approved: true }), async (c) => {
  await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE user_id = ? AND id = ?")
    .bind(c.get("user").id, c.req.param("id"))
    .run();
  return c.json({ ok: true });
});

app.post("/api/push/subscribe", requireAuth({ approved: true }), async (c) => {
  const me = c.get("user");
  const body = await c.req.json<{
    endpoint?: string;
    keys?: { p256dh?: string; auth?: string };
  }>();
  if (!body.endpoint || !body.keys?.p256dh || !body.keys?.auth) {
    return c.json({ error: "Invalid subscription" }, 400);
  }
  await savePushSubscription(c.env.DB, me.id, {
    endpoint: body.endpoint,
    keys: { p256dh: body.keys.p256dh, auth: body.keys.auth },
  });
  return c.json({ ok: true });
});

app.delete("/api/push/subscribe", requireAuth({ approved: true }), async (c) => {
  const me = c.get("user");
  const body = await c.req.json<{ endpoint?: string }>();
  if (!body.endpoint) return c.json({ error: "endpoint required" }, 400);
  await deletePushSubscription(c.env.DB, me.id, body.endpoint);
  return c.json({ ok: true });
});

app.all("*", async (c) => c.env.ASSETS.fetch(c.req.raw));

export { app };

const worker: ExportedHandler<Env> = {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  queue: (batch, env) => handlePushQueue(batch as MessageBatch<PushJob>, env),
};

export default worker;
