import { describe, expect, it } from "vitest";
import {
  getSessionIdFromCookie,
  hashPassword,
  isValidUsername,
  newId,
  nowIso,
  sanitizePlainText,
  sessionExpiryIso,
  toPublicUser,
  verifyPassword,
} from "../../worker/src/auth";
import type { User } from "../../worker/src/types";

describe("toPublicUser", () => {
  it("strips password_hash and created_at", () => {
    const user: User = {
      id: "u1",
      username: "bowie",
      password_hash: "secret",
      display_name: "Bowie",
      avatar_key: null,
      role: "user",
      status: "approved",
      created_at: "2026-01-01T00:00:00.000Z",
    };
    expect(toPublicUser(user)).toEqual({
      id: "u1",
      username: "bowie",
      display_name: "Bowie",
      avatar_key: null,
      role: "user",
      status: "approved",
    });
  });
});

describe("hashPassword / verifyPassword", () => {
  it("round-trips a correct password", async () => {
    const stored = await hashPassword("correct-horse-battery");
    expect(stored.startsWith("pbkdf2$100000$")).toBe(true);
    expect(await verifyPassword("correct-horse-battery", stored)).toBe(true);
  });

  it("rejects a wrong password", async () => {
    const stored = await hashPassword("correct-horse-battery");
    expect(await verifyPassword("wrong-password", stored)).toBe(false);
  });

  it("uses a unique salt per hash", async () => {
    const a = await hashPassword("same-password");
    const b = await hashPassword("same-password");
    expect(a).not.toEqual(b);
    expect(await verifyPassword("same-password", a)).toBe(true);
    expect(await verifyPassword("same-password", b)).toBe(true);
  });

  it("rejects malformed stored hashes", async () => {
    expect(await verifyPassword("x", "not-a-hash")).toBe(false);
    expect(await verifyPassword("x", "pbkdf2$1$only-three")).toBe(false);
    expect(await verifyPassword("x", "sha256$1$a$b")).toBe(false);
  });
});

describe("isValidUsername", () => {
  it("accepts 3–32 alphanumeric/underscore names", () => {
    expect(isValidUsername("abc")).toBe(true);
    expect(isValidUsername("bowie_12")).toBe(true);
    expect(isValidUsername("a".repeat(32))).toBe(true);
  });

  it("rejects invalid usernames", () => {
    expect(isValidUsername("ab")).toBe(false);
    expect(isValidUsername("a".repeat(33))).toBe(false);
    expect(isValidUsername("has-dash")).toBe(false);
    expect(isValidUsername("has space")).toBe(false);
    expect(isValidUsername("emoji😀")).toBe(false);
    expect(isValidUsername("")).toBe(false);
  });
});

describe("sanitizePlainText", () => {
  it("trims and strips control characters", () => {
    expect(sanitizePlainText("  hello\u0000world\u0007  ")).toBe("helloworld");
  });

  it("preserves newlines and tabs by default pattern (only strips C0 except tab/lf/cr handled)", () => {
    // Implementation strips \u0000-\u0008, \u000B, \u000C, \u000E-\u001F — keeps \t \n \r
    expect(sanitizePlainText("line1\nline2\tok")).toBe("line1\nline2\tok");
  });

  it("enforces max length after trim", () => {
    expect(sanitizePlainText("abcdef", 3)).toBe("abc");
    expect(sanitizePlainText("  abcdef  ", 3)).toBe("abc");
  });
});

describe("getSessionIdFromCookie", () => {
  it("returns null when missing", () => {
    expect(getSessionIdFromCookie(undefined)).toBeNull();
    expect(getSessionIdFromCookie("")).toBeNull();
    expect(getSessionIdFromCookie("other=1")).toBeNull();
  });

  it("parses chatter_session from a cookie header", () => {
    expect(getSessionIdFromCookie("chatter_session=abc-123")).toBe("abc-123");
    expect(getSessionIdFromCookie("foo=1; chatter_session=xyz; bar=2")).toBe("xyz");
  });

  it("keeps values that contain '='", () => {
    expect(getSessionIdFromCookie("chatter_session=a=b=c")).toBe("a=b=c");
  });
});

describe("ids and timestamps", () => {
  it("newId returns a UUID-looking string", () => {
    expect(newId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it("nowIso is an ISO timestamp", () => {
    const n = nowIso();
    expect(Date.parse(n)).not.toBeNaN();
    expect(n.endsWith("Z")).toBe(true);
  });

  it("sessionExpiryIso is ~30 days ahead", () => {
    const expiry = Date.parse(sessionExpiryIso());
    const days = (expiry - Date.now()) / (24 * 60 * 60 * 1000);
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThan(31);
  });
});
