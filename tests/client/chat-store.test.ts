/** @vitest-environment happy-dom */
import "fake-indexeddb/auto";
import { afterEach, expect, it, vi } from "vitest";
import { api, type Message, type PublicUser } from "../../client/src/api";
import { ChatStore, mergePage } from "../../client/src/chatStore";

const peer: PublicUser = {
  id: "peer", username: "peer", display_name: null, avatar_key: null, role: "user", status: "approved",
};

function msg(id: string, sender_id = peer.id): Message {
  return { id, conversation_id: "chat", sender_id, created_at: new Date().toISOString(),
    body: id, media_type: null, media_key: null };
}

const stops: (() => void)[] = [];
function start(owner: string) {
  const store = new ChatStore(owner);
  stops.push(store.start());
  return store;
}
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reconciles a polled send without skipping replies or duplicating the bubble", () => {
  const sent = msg("sent", "me");
  const thread = { messages: [msg("earlier"), sent], after: "earlier", before: "earlier" };
  const page = mergePage(thread, { messages: [msg("reply")], hasMore: true });
  expect(page.messages.map((m) => m.id)).toEqual(["earlier", "reply", "sent"]);
  expect(page.after).toBe("reply");
  const latest = mergePage(page, { messages: [sent, msg("later")], hasMore: false });
  expect(latest.messages.map((m) => m.id)).toEqual(["earlier", "reply", "sent", "later"]);
  expect(latest.before).toBe("earlier");
});

it("restores a cached conversation and catches up across multiple pages from its read cursor", async () => {
  const conversations = [{ id: "chat", peer, last_message: null, unread_count: 0 }];
  vi.spyOn(api, "conversations").mockResolvedValue({ conversations });
  const messages = vi.spyOn(api, "messages")
    .mockResolvedValueOnce({ messages: [msg("a")], hasMore: true })
    .mockResolvedValueOnce({ messages: [msg("older")], hasMore: false })
    .mockResolvedValueOnce({ messages: [msg("b")], hasMore: true })
    .mockResolvedValueOnce({ messages: [msg("c")], hasMore: false });
  const first = start("reader");
  await first.refreshList();
  await first.sync("chat");
  await first.older("chat", "a");
  stops.pop()!();
  const second = start("reader");
  await second.open("chat");
  expect(second.snapshot().conversations).toMatchObject([{ id: "chat", peer, last_message: { id: "a" } }]);
  expect(second.snapshot().threads.chat.messages.map((m) => m.id)).toEqual(["older", "a"]);
  await second.sync("chat");
  expect(messages.mock.calls.map((args) => args[2])).toEqual([undefined, { before: "a" }, { after: "a" }, { after: "b" }]);
  expect(second.snapshot().threads.chat.messages.map((m) => m.id)).toEqual(["older", "a", "b", "c"]);
  const other = start("other");
  await other.open("chat");
  expect(other.snapshot().conversations).toBeUndefined();
  expect(other.snapshot().threads.chat.messages).toEqual([]);
});

it("warms recent chats without clearing unread counts until opened", async () => {
  const last = msg("warm");
  vi.spyOn(api, "conversations").mockResolvedValue({
    conversations: [{ id: "chat", peer, last_message: last, unread_count: 1 }],
  });
  const messages = vi.spyOn(api, "messages")
    .mockResolvedValueOnce({ messages: [last], hasMore: false })
    .mockResolvedValueOnce({ messages: [], hasMore: false });
  const store = start("warm-reader");
  await store.refreshList();
  await store.refreshList();
  expect(messages).toHaveBeenCalledExactlyOnceWith("chat", "warm-reader", undefined, "prefetch");
  expect(store.snapshot().conversations?.[0].unread_count).toBe(1);
  await store.sync("chat");
  expect(messages).toHaveBeenLastCalledWith("chat", "warm-reader", { after: "warm" }, "read");
  expect(store.snapshot().conversations?.[0].unread_count).toBe(0);
});

it("queues immediately, survives offline restart, retries with the same ID and drains in order", async () => {
  vi.stubGlobal("navigator", { onLine: false });
  const send = vi.spyOn(api, "sendMessage").mockRejectedValueOnce(new Error("lost response"))
    .mockImplementation(async (_, payload, identity) => ({
      message: { ...msg(identity!.id, identity!.owner), body: payload.body! },
    }));
  const first = start("writer");
  await first.open("chat");
  vi.spyOn(Date, "now").mockReturnValue(Date.now());
  first.enqueue("chat", "one", null);
  first.enqueue("chat", "two", null);
  const ids = first.snapshot().queue.map((item) => item.message.id);
  expect(ids).toHaveLength(2);
  expect(send).not.toHaveBeenCalled();
  stops.pop()!();
  const other = start("not-writer");
  await other.open("chat");
  expect(other.snapshot().queue).toEqual([]);
  const next = start("writer");
  await next.open("chat");
  expect(next.snapshot().queue.map((item) => item.message.id)).toEqual(ids);
  vi.stubGlobal("navigator", { onLine: true });
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(next.snapshot().interrupted).toBe(true));
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(next.snapshot().queue).toHaveLength(0));
  expect(send.mock.calls.map((call) => call[2]?.id)).toEqual([ids[0], ids[0], ids[1]]);
  expect(next.snapshot().threads.chat.messages.map((m) => m.body)).toEqual(["one", "two"]);
  expect(next.snapshot().threads.chat.after).toBeUndefined();
});

it("keeps rejected messages actionable and lets the next send proceed", async () => {
  vi.stubGlobal("navigator", { onLine: true });
  vi.spyOn(api, "sendMessage").mockRejectedValueOnce(Object.assign(new Error("Rejected"), { status: 400 }))
    .mockImplementation(async (_, __, identity) => ({ message: msg(identity!.id, identity!.owner) }));
  const store = start("reject");
  await store.open("chat");
  store.enqueue("chat", "bad", null);
  store.enqueue("chat", "good", null);
  await vi.waitFor(() => expect(store.snapshot().threads.chat.messages).toHaveLength(1));
  const failed = store.snapshot().queue[0];
  expect(failed.failure).toBe("Rejected");
  store.retry(failed);
  await vi.waitFor(() => expect(store.snapshot().queue).toHaveLength(0));
  expect(store.snapshot().threads.chat.messages).toHaveLength(2);
});
