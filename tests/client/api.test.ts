/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, displayName, mediaUrl } from "../../client/src/api";

describe("mediaUrl", () => {
  it("returns null for empty keys", () => {
    expect(mediaUrl(null)).toBeNull();
    expect(mediaUrl(undefined)).toBeNull();
    expect(mediaUrl("")).toBeNull();
  });

  it("encodes each path segment", () => {
    expect(mediaUrl("avatars/user 1/pic.png")).toBe("/api/media/avatars/user%201/pic.png");
    expect(mediaUrl("messages/c1/file.jpg")).toBe("/api/media/messages/c1/file.jpg");
  });
});

describe("displayName", () => {
  it("prefers display_name then username", () => {
    expect(displayName({ display_name: "Dad", username: "sirsean" })).toBe("Dad");
    expect(displayName({ display_name: null, username: "bowie" })).toBe("bowie");
    expect(displayName({ display_name: "", username: "bowie" })).toBe("bowie");
  });
});

describe("api.request behavior", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("returns JSON on success", async () => {
    globalThis.fetch = vi.fn(async () =>
      Response.json({ user: { id: "1", username: "dad" } }),
    ) as typeof fetch;

    const res = await api.me();
    expect(res.user).toMatchObject({ id: "1", username: "dad" });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      "/api/auth/me",
      expect.objectContaining({ credentials: "include" }),
    );
  });

  it("throws with server error message", async () => {
    globalThis.fetch = vi.fn(async () =>
      Response.json({ error: "Unauthorized" }, { status: 401 }),
    ) as typeof fetch;

    await expect(api.login({ username: "x", password: "y" })).rejects.toThrow("Unauthorized");
  });

  it("sends JSON for text messages and FormData for media", async () => {
    const calls: RequestInit[] = [];
    globalThis.fetch = vi.fn(async (_url, init) => {
      calls.push(init ?? {});
      return Response.json({
        message: {
          id: "m1",
          conversation_id: "c1",
          sender_id: "u1",
          body: "hi",
          media_key: null,
          media_type: null,
          created_at: "2026-07-16T00:00:00.000Z",
        },
      });
    }) as typeof fetch;

    await api.sendMessage("c1", { body: "hi" });
    expect(calls[0].body).toBe(JSON.stringify({ body: "hi" }));
    expect((calls[0].headers as Record<string, string>)["Content-Type"]).toBe("application/json");

    const file = new File(["x"], "pic.png", { type: "image/png" });
    await api.sendMessage("c1", { body: "cap", media: file });
    expect(calls[1].body).toBeInstanceOf(FormData);
    const form = calls[1].body as FormData;
    expect(form.get("body")).toBe("cap");
    expect(form.get("media")).toBeInstanceOf(File);
  });
});
