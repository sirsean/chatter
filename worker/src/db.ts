import type { MediaType, Message, PublicUser, User } from "./types";

export async function findUserByUsername(db: D1Database, username: string): Promise<User | null> {
  return (
    (await db.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE").bind(username).first<User>()) ??
    null
  );
}

export async function findUserById(db: D1Database, id: string): Promise<User | null> {
  return (await db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<User>()) ?? null;
}

export async function listPendingUsers(db: D1Database): Promise<PublicUser[]> {
  const { results } = await db
    .prepare(
      `SELECT id, username, display_name, avatar_key, role, status, created_at
       FROM users WHERE status = 'pending' AND role = 'user'
       ORDER BY created_at ASC`,
    )
    .all<PublicUser>();
  return results ?? [];
}

export async function listApprovedPeers(db: D1Database, excludeUserId: string): Promise<PublicUser[]> {
  const { results } = await db
    .prepare(
      `SELECT id, username, display_name, avatar_key, role, status
       FROM users
       WHERE status = 'approved' AND role = 'user' AND id != ?
       ORDER BY COALESCE(display_name, username) COLLATE NOCASE ASC`,
    )
    .bind(excludeUserId)
    .all<PublicUser>();
  return results ?? [];
}

export type ConversationListItem = {
  id: string;
  peer: PublicUser;
  last_message: {
    id: string;
    body: string | null;
    media_type: MediaType | null;
    sender_id: string;
    created_at: string;
  } | null;
  unread_count: number;
};

export async function listConversationsForUser(db: D1Database, userId: string): Promise<ConversationListItem[]> {
  const { results: convos } = await db
    .prepare(
      `SELECT c.id, c.user_a_id, c.user_b_id, c.created_at
       FROM conversations c
       WHERE c.user_a_id = ? OR c.user_b_id = ?
       ORDER BY c.created_at DESC`,
    )
    .bind(userId, userId)
    .all<{ id: string; user_a_id: string; user_b_id: string; created_at: string }>();

  const items: ConversationListItem[] = [];
  for (const c of convos ?? []) {
    const peerId = c.user_a_id === userId ? c.user_b_id : c.user_a_id;
    const peerRow = await db
      .prepare(
        `SELECT id, username, display_name, avatar_key, role, status FROM users WHERE id = ?`,
      )
      .bind(peerId)
      .first<PublicUser>();
    if (!peerRow) continue;

    const last = await db
      .prepare(
        `SELECT id, body, media_type, sender_id, created_at FROM messages
         WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .bind(c.id)
      .first<{
        id: string;
        body: string | null;
        media_type: MediaType | null;
        sender_id: string;
        created_at: string;
      }>();

    const cursor = await db
      .prepare(`SELECT last_read_at FROM read_cursors WHERE user_id = ? AND conversation_id = ?`)
      .bind(userId, c.id)
      .first<{ last_read_at: string }>();

    const lastRead = cursor?.last_read_at ?? "1970-01-01T00:00:00.000Z";
    const unread = await db
      .prepare(
        `SELECT COUNT(*) as n FROM messages
         WHERE conversation_id = ? AND sender_id != ? AND created_at > ?`,
      )
      .bind(c.id, userId, lastRead)
      .first<{ n: number }>();

    items.push({
      id: c.id,
      peer: peerRow,
      last_message: last
        ? {
            id: last.id,
            body: last.body,
            media_type: last.media_type,
            sender_id: last.sender_id,
            created_at: last.created_at,
          }
        : null,
      unread_count: unread?.n ?? 0,
    });
  }

  items.sort((a, b) => {
    const aTime = a.last_message?.created_at ?? "";
    const bTime = b.last_message?.created_at ?? "";
    return bTime.localeCompare(aTime);
  });

  return items;
}

export async function getOrCreateConversation(
  db: D1Database,
  userId: string,
  peerId: string,
): Promise<{ id: string; created: boolean }> {
  const [a, b] = userId < peerId ? [userId, peerId] : [peerId, userId];
  const existing = await db
    .prepare(`SELECT id FROM conversations WHERE user_a_id = ? AND user_b_id = ?`)
    .bind(a, b)
    .first<{ id: string }>();
  if (existing) return { id: existing.id, created: false };

  const id = crypto.randomUUID();
  const created_at = new Date().toISOString();
  await db
    .prepare(`INSERT INTO conversations (id, user_a_id, user_b_id, created_at) VALUES (?, ?, ?, ?)`)
    .bind(id, a, b, created_at)
    .run();
  return { id, created: true };
}

export async function userInConversation(db: D1Database, conversationId: string, userId: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT id FROM conversations WHERE id = ? AND (user_a_id = ? OR user_b_id = ?)`,
    )
    .bind(conversationId, userId, userId)
    .first();
  return !!row;
}

export async function getConversationPeer(
  db: D1Database,
  conversationId: string,
  userId: string,
): Promise<PublicUser | null> {
  const c = await db
    .prepare(`SELECT user_a_id, user_b_id FROM conversations WHERE id = ?`)
    .bind(conversationId)
    .first<{ user_a_id: string; user_b_id: string }>();
  if (!c) return null;
  const peerId = c.user_a_id === userId ? c.user_b_id : c.user_a_id;
  return (
    (await db
      .prepare(`SELECT id, username, display_name, avatar_key, role, status FROM users WHERE id = ?`)
      .bind(peerId)
      .first<PublicUser>()) ?? null
  );
}

const MESSAGE_PAGE_SIZE = 40;

export async function listMessages(
  db: D1Database,
  conversationId: string,
  { before, after, since }: { before?: string; after?: string; since?: string } = {},
) {
  // The conversation/created_at index ends in rowid, giving same-ms sends
  // insertion order. Resolve the public message ID within this chat only.
  const forward = !!(after || since);
  const order = forward ? "ASC" : "DESC";
  const values = [conversationId];
  let boundary = "";
  const cursor = before || after;
  if (cursor) {
    boundary = `AND (created_at, rowid) ${before ? "<" : ">"} (
      SELECT created_at, rowid FROM messages WHERE conversation_id = ? AND id = ?
    )`;
    values.push(conversationId, cursor);
  } else if (since) {
    boundary = "AND created_at > ?";
    values.push(since);
  }
  const { results } = await db
    .prepare(
      `SELECT * FROM messages WHERE conversation_id = ? ${boundary}
       ORDER BY created_at ${order}, rowid ${order} LIMIT ?`,
    )
    .bind(...values, MESSAGE_PAGE_SIZE + 1)
    .all<Message>();
  const messages = results.slice(0, MESSAGE_PAGE_SIZE);
  if (!forward) messages.reverse();
  return { messages, hasMore: results.length > MESSAGE_PAGE_SIZE };
}

export async function markConversationRead(
  db: D1Database,
  userId: string,
  conversationId: string,
  at: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO read_cursors (user_id, conversation_id, last_read_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id, conversation_id) DO UPDATE
       SET last_read_at = MAX(last_read_at, excluded.last_read_at)`,
    )
    .bind(userId, conversationId, at)
    .run();
}
