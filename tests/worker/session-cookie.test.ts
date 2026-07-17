import { describe, expect, it } from "vitest";
import {
  clearSessionCookie,
  createSession,
  hashPassword,
  setSessionCookie,
} from "../../worker/src/auth";
import { createTestDb } from "../helpers/sqlite-d1";

function mockHonoContext(url: string) {
  const cookies: string[] = [];
  return {
    req: { url },
    header(name: string, value: string, opts?: { append?: boolean }) {
      if (name.toLowerCase() !== "set-cookie") return;
      if (opts?.append) cookies.push(value);
      else cookies.splice(0, cookies.length, value);
    },
    cookies,
  };
}

describe("session cookies", () => {
  it("sets HttpOnly Lax cookie and Secure on https", () => {
    const https = mockHonoContext("https://chatter.sirsean.me/api/auth/login");
    setSessionCookie(https as never, "sess-1", new Date(Date.now() + 60_000).toISOString());
    expect(https.cookies[0]).toContain("chatter_session=sess-1");
    expect(https.cookies[0]).toContain("HttpOnly");
    expect(https.cookies[0]).toContain("SameSite=Lax");
    expect(https.cookies[0]).toContain("Secure");
    expect(https.cookies[0]).toMatch(/Max-Age=\d+/);
  });

  it("omits Secure on http", () => {
    const http = mockHonoContext("http://127.0.0.1:8787/api/auth/login");
    setSessionCookie(http as never, "sess-2", new Date(Date.now() + 60_000).toISOString());
    expect(http.cookies[0]).not.toContain("Secure");
  });

  it("clears the cookie", () => {
    const https = mockHonoContext("https://chatter.sirsean.me/");
    clearSessionCookie(https as never);
    expect(https.cookies[0]).toContain("chatter_session=");
    expect(https.cookies[0]).toContain("Max-Age=0");
    expect(https.cookies[0]).toContain("Secure");
  });
});

describe("createSession", () => {
  it("persists a session row", async () => {
    const db = createTestDb();
    const hash = await hashPassword("password123");
    await db
      .prepare(
        `INSERT INTO users (id, username, password_hash, display_name, avatar_key, role, status, created_at)
         VALUES ('u1', 'dad', ?, 'Dad', NULL, 'user', 'approved', ?)`,
      )
      .bind(hash, new Date().toISOString())
      .run();

    const session = await createSession(db, "u1");
    const row = await db
      .prepare(`SELECT user_id FROM sessions WHERE id = ?`)
      .bind(session.id)
      .first<{ user_id: string }>();
    expect(row?.user_id).toBe("u1");
    expect(Date.parse(session.expires_at)).toBeGreaterThan(Date.now());
  });
});
