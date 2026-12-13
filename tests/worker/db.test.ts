import { beforeEach, describe, expect, it } from "vitest";
import {
  createSession,
  deleteSession,
  getUserBySession,
  hashPassword,
} from "../../worker/src/auth";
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
} from "../../worker/src/db";
import { createTestDb } from "../helpers/sqlite-d1";

async function insertUser(
  db: D1Database,
  opts: {
    id: string;
    username: string;
    role?: "user" | "admin";
    status?: "pending" | "approved" | "rejected";
    display_name?: string | null;
  },
) {
  const hash = await hashPassword("password123");
  await db
    .prepare(
      `INSERT INTO users (id, username, password_hash, display_name, avatar_key, role, status, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
    )
    .bind(
      opts.id,
      opts.username,
      hash,
      opts.display_name ?? opts.username,
      opts.role ?? "user",
      opts.status ?? "approved",
      new Date().toISOString(),
    )
    .run();
}

describe("db helpers", () => {
  let db: D1Database;

  beforeEach(() => {
    db = createTestDb();
  });

  describe("users", () => {
    it("finds users by username case-insensitively", async () => {
      await insertUser(db, { id: "1", username: "Bowie" });
      const found = await findUserByUsername(db, "bowie");
      expect(found?.id).toBe("1");
      expect(found?.username).toBe("Bowie");
    });

    it("finds users by id", async () => {
      await insertUser(db, { id: "1", username: "dad" });
      expect((await findUserById(db, "1"))?.username).toBe("dad");
      expect(await findUserById(db, "missing")).toBeNull();
    });

    it("lists pending users only", async () => {
      await insertUser(db, { id: "1", username: "a", status: "pending" });
      await insertUser(db, { id: "2", username: "b", status: "approved" });
      await insertUser(db, { id: "3", username: "c", status: "pending", role: "admin" });
      const pending = await listPendingUsers(db);
      expect(pending.map((u) => u.username)).toEqual(["a"]);
    });

    it("lists approved peers excluding self and non-users", async () => {
      await insertUser(db, { id: "1", username: "dad", display_name: "Dad" });
      await insertUser(db, { id: "2", username: "bowie", display_name: "Bowie" });
      await insertUser(db, { id: "3", username: "pending", status: "pending" });
      await insertUser(db, { id: "4", username: "admin", role: "admin" });
      const peers = await listApprovedPeers(db, "1");
      expect(peers.map((p) => p.username)).toEqual(["bowie"]);
    });
  });

  describe("sessions", () => {
    it("creates and resolves a session", async () => {
      await insertUser(db, { id: "1", username: "dad" });
      const session = await createSession(db, "1");
      const user = await getUserBySession(db, session.id);
      expect(user?.username).toBe("dad");
    });

    it("returns null for deleted or unknown sessions", async () => {
      await insertUser(db, { id: "1", username: "dad" });
      const session = await createSession(db, "1");
      await deleteSession(db, session.id);
      expect(await getUserBySession(db, session.id)).toBeNull();
      expect(await getUserBySession(db, "nope")).toBeNull();
    });

    it("returns null for expired sessions", async () => {
      await insertUser(db, { id: "1", username: "dad" });
      await db
        .prepare(
          `INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
        )
        .bind("expired", "1", "2000-01-01T00:00:00.000Z", "2000-01-01T00:00:00.000Z")
        .run();
      expect(await getUserBySession(db, "expired")).toBeNull();
    });
  });

  describe("conversations", () => {
    beforeEach(async () => {
      await insertUser(db, { id: "aaa", username: "alice", display_name: "Alice" });
      await insertUser(db, { id: "bbb", username: "bob", display_name: "Bob" });
    });

    it("creates a conversation with ordered user ids", async () => {
      const created = await getOrCreateConversation(db, "bbb", "aaa");
      expect(created.created).toBe(true);
      const again = await getOrCreateConversation(db, "aaa", "bbb");
      expect(again.created).toBe(false);
      expect(again.id).toBe(created.id);
    });

    it("checks membership and resolves peer", async () => {
      const { id } = await getOrCreateConversation(db, "aaa", "bbb");
      expect(await userInConversation(db, id, "aaa")).toBe(true);
      expect(await userInConversation(db, id, "zzz")).toBe(false);
      const peer = await getConversationPeer(db, id, "aaa");
      expect(peer?.username).toBe("bob");
      expect(await getConversationPeer(db, "missing", "aaa")).toBeNull();
    });

    it("lists conversations with unread counts", async () => {
      const { id } = await getOrCreateConversation(db, "aaa", "bbb");
      await db
        .prepare(
          `INSERT INTO messages (id, conversation_id, sender_id, body, media_key, media_type, created_at)
           VALUES (?, ?, ?, ?, NULL, NULL, ?)`,
        )
        .bind("m1", id, "bbb", "hi alice", "2026-07-16T12:00:00.000Z")
        .run();
      await db
        .prepare(
          `INSERT INTO messages (id, conversation_id, sender_id, body, media_key, media_type, created_at)
           VALUES (?, ?, ?, ?, NULL, NULL, ?)`,
        )
        .bind("m2", id, "bbb", "again", "2026-07-16T12:01:00.000Z")
        .run();

      let list = await listConversationsForUser(db, "aaa");
      expect(list).toHaveLength(1);
      expect(list[0].peer.username).toBe("bob");
      expect(list[0].unread_count).toBe(2);
      expect(list[0].last_message?.body).toBe("again");

      await markConversationRead(db, "aaa", id, "2026-07-16T12:00:30.000Z");
      list = await listConversationsForUser(db, "aaa");
      expect(list[0].unread_count).toBe(1);

      await markConversationRead(db, "aaa", id, "2026-07-16T12:01:00.000Z");
      list = await listConversationsForUser(db, "aaa");
      expect(list[0].unread_count).toBe(0);
    });
  });

  describe("messages", () => {
    it("lists recent messages and since-filtered messages", async () => {
      await insertUser(db, { id: "aaa", username: "alice" });
      await insertUser(db, { id: "bbb", username: "bob" });
      const { id } = await getOrCreateConversation(db, "aaa", "bbb");

      for (const [mid, body, at] of [
        ["m1", "one", "2026-07-16T10:00:00.000Z"],
        ["m2", "two", "2026-07-16T11:00:00.000Z"],
        ["m3", "three", "2026-07-16T12:00:00.000Z"],
      ] as const) {
        await db
          .prepare(
            `INSERT INTO messages (id, conversation_id, sender_id, body, media_key, media_type, created_at)
             VALUES (?, ?, ?, ?, NULL, NULL, ?)`,
          )
          .bind(mid, id, "aaa", body, at)
          .run();
      }

      const { messages: all } = await listMessages(db, id);
      expect(all.map((m) => m.body)).toEqual(["one", "two", "three"]);

      const { messages: since } = await listMessages(db, id, { since: "2026-07-16T10:30:00.000Z" });
      expect(since.map((m) => m.body)).toEqual(["two", "three"]);
    });
  });
});
