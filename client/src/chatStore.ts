import { openDB, type DBSchema } from "idb";
import { api, type ConversationListItem, type Message, type PublicUser } from "./api";

export type Thread = {
  peer?: PublicUser;
  messages: Message[];
  // Only server reads advance these boundaries. A POST can overtake unseen replies.
  before?: string;
  after?: string;
  unread?: boolean;
};

export type Outgoing = {
  message: Message;
  file?: File;
  failure?: string;
};

interface ChatDB extends DBSchema {
  lists: { key: string; value: ConversationListItem[] };
  threads: { key: [string, string]; value: Thread };
  outbox: { key: string; value: Outgoing; indexes: { owner: string } };
}

function openChats() {
  return openDB<ChatDB>("chatter", 1, {
    upgrade(db) {
      db.createObjectStore("lists");
      db.createObjectStore("threads");
      db.createObjectStore("outbox", { keyPath: "message.id" }).createIndex("owner", "message.sender_id");
    },
  });
}

type Snapshot = {
  conversations?: ConversationListItem[];
  threads: Record<string, Thread>;
  queue: Outgoing[];
  volatile: boolean;
  interrupted: boolean;
};

export function mergePage(thread: Thread, page: { messages: Message[]; hasMore: boolean }): Thread {
  const { messages, hasMore } = page;
  if (!messages.length) return thread;
  const split = thread.after ? thread.messages.findIndex((m) => m.id === thread.after) + 1 : 0;
  const ids = new Set(messages.map((m) => m.id));
  const ahead = thread.messages.slice(split).filter((m) => !ids.has(m.id));
  return {
    ...thread,
    messages: [...thread.messages.slice(0, split), ...messages, ...ahead],
    before: thread.after ? thread.before : hasMore ? messages[0].id : undefined,
    after: messages.at(-1)!.id,
  };
}

const recentLimit = 240;
function recent(thread: Thread): Thread {
  if (thread.messages.length <= recentLimit) return thread;
  const messages = thread.messages.slice(-recentLimit);
  // During a long offline backlog, keep the last *read* cursor in the saved window.
  if (thread.after && !messages.some((m) => m.id === thread.after)) return thread;
  return { ...thread, messages, before: messages[0].id };
}

type Notice = { sent: Message } | { changed: true };

// One store per signed-in account, independent of the currently mounted route.
export class ChatStore {
  private state: Snapshot = { threads: {}, queue: [], volatile: false, interrupted: false };
  private listeners = new Set<() => void>();
  private db?: Awaited<ReturnType<typeof openChats>>;
  private ready?: Promise<void>;
  private loading = new Map<string, Promise<void>>();
  private syncing = new Set<string>();
  private saving = new Set<string>();
  private memoryOnly = new Set<string>();
  private channel?: BroadcastChannel;
  private running = false;
  private draining = false;
  private timer?: ReturnType<typeof setTimeout>;
  private delay = 1000;

  constructor(readonly owner: string) {}

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(patch: Partial<Snapshot>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((notify) => notify());
  }

  private storageError = () => {
    if (!this.state.volatile) this.update({ volatile: true });
  };

  private init() {
    return this.ready ??= (async () => {
      try {
        this.db = await openChats();
        const conversations = await this.db.get("lists", this.owner);
        this.update({ conversations });
        await this.readQueue();
      } catch {
        this.storageError();
      }
    })();
  }

  private async readQueue() {
    if (!this.db) return;
    const saved = await this.db.getAllFromIndex("outbox", "owner", this.owner);
    const inMemory = (item: Outgoing) => this.saving.has(item.message.id) || this.memoryOnly.has(item.message.id);
    const local = this.state.queue.filter(inMemory);
    // Keep the original File object while a preview is on screen.
    const current = new Map(this.state.queue.map((item) => [item.message.id, item]));
    const queue = saved.filter((item) => !inMemory(item)).map((item) => {
      const previous = current.get(item.message.id);
      return previous && previous.failure === item.failure ? previous : item;
    }).concat(local);
    queue.sort((a, b) => a.message.created_at.localeCompare(b.message.created_at));
    this.update({ queue });
  }

  start() {
    this.running = true;
    void this.init();
    if (typeof BroadcastChannel !== "undefined") {
      this.channel = new BroadcastChannel("chatter-outbox-" + this.owner);
      this.channel.onmessage = async ({ data }: MessageEvent<Notice>) => {
        await this.init();
        if ("sent" in data) await this.accept(data.sent);
        await this.readQueue().catch(this.storageError);
        this.wake();
      };
    }
    window.addEventListener("online", this.wake);
    document.addEventListener("visibilitychange", this.wake);
    this.wake();
    return () => {
      this.running = false;
      clearTimeout(this.timer);
      this.channel?.close();
      this.channel = undefined;
      window.removeEventListener("online", this.wake);
      document.removeEventListener("visibilitychange", this.wake);
    };
  }

  async refreshList() {
    await this.init();
    const { conversations } = await api.conversations(this.owner);
    if (JSON.stringify(conversations) !== JSON.stringify(this.state.conversations)) {
      this.setList(conversations);
    }
    // Warm recent chats in the background without generating read receipts.
    // Limit concurrent work on the first launch of a new device.
    let remaining = 2;
    for (const chat of conversations.slice(0, 8)) {
      if (!this.running || !remaining) break;
      if (!chat.last_message) continue;
      await this.open(chat.id);
      if (this.state.threads[chat.id].after !== chat.last_message.id) {
        remaining--;
        await this.sync(chat.id, true);
      }
    }
  }

  private setList(conversations: ConversationListItem[]) {
    this.update({ conversations });
    void this.db?.put("lists", conversations, this.owner).catch(this.storageError);
  }

  rememberChat(chat: { id: string; peer: PublicUser }) {
    const list = this.state.conversations ?? [];
    if (!list.some((c) => c.id === chat.id)) {
      this.setList([{ id: chat.id, peer: chat.peer, last_message: null, unread_count: 0 }, ...list]);
    }
  }

  async open(id: string) {
    await this.init();
    if (this.state.threads[id]) return;
    if (!this.loading.has(id)) {
      this.loading.set(id, (async () => {
        const thread = await this.db?.get("threads", [this.owner, id]).catch(this.storageError);
        const peer = this.state.conversations?.find((c) => c.id === id)?.peer;
        const loaded = thread || { messages: [] };
        this.update({ threads: { ...this.state.threads, [id]: { ...loaded, peer: peer ?? loaded.peer } } });
      })().finally(() => this.loading.delete(id)));
    }
    await this.loading.get(id);
  }

  private async save(id: string, thread: Thread) {
    this.update({ threads: { ...this.state.threads, [id]: thread } });
    await this.db?.put("threads", recent(thread), [this.owner, id]).catch(this.storageError);
  }

  async sync(id: string, background = false) {
    if (this.syncing.has(id)) return;
    this.syncing.add(id);
    try {
      await this.open(id);
      let peer = this.state.conversations?.find((c) => c.id === id)?.peer ?? this.state.threads[id].peer;
      if (!peer) peer = (await api.conversation(id, this.owner)).peer;
      do {
        const { after, unread } = this.state.threads[id];
        const mode = background ? "prefetch" : unread ? "read" : undefined;
        const page = await api.messages(id, this.owner, after ? { after } : undefined, mode);
        const current = this.state.threads[id];
        const merged = mergePage(current, page);
        if (merged !== current || peer !== current.peer || (!background && unread)) {
          await this.save(id, { ...merged, peer, unread: background });
        }
        if (!background && (!after || !page.hasMore)) {
          const latest = merged.messages.at(-1);
          const list = this.state.conversations;
          const chat = list?.find((c) => c.id === id);
          if (list && chat && latest && (chat.unread_count || chat.last_message?.id !== latest.id)
              && (!chat.last_message || chat.last_message.created_at <= latest.created_at)) {
            this.setList(list.map((c) => c.id === id ? { ...c, last_message: latest, unread_count: 0 } : c));
          }
        }
        if (!after || !page.hasMore || !page.messages.length) break;
      } while (this.running);
    } finally {
      this.syncing.delete(id);
    }
  }

  async older(id: string, before: string) {
    const page = await api.messages(id, this.owner, { before });
    const current = this.state.threads[id];
    if (current.before !== before) return;
    await this.save(id, {
      ...current,
      messages: [...page.messages, ...current.messages],
      before: page.hasMore ? page.messages[0].id : undefined,
    });
  }

  enqueue(conversation_id: string, body: string, file: File | null) {
    // IndexedDB breaks equal index keys by UUID. Keep local send order even
    // when multiple submissions happen within the same clock tick.
    const last = this.state.queue.at(-1)?.message.created_at;
    const created = Math.max(Date.now(), last ? Date.parse(last) + 1 : 0);
    const message: Message = {
      id: crypto.randomUUID(), sender_id: this.owner, conversation_id,
      created_at: new Date(created).toISOString(), body: body || null, media_key: null,
      media_type: file ? file.type.startsWith("video/") ? "video" : "image" : null,
    };
    const item = { message, file: file ?? undefined };
    this.update({ queue: [...this.state.queue, item] });
    void this.persist(item);
  }

  private async persist(item: Outgoing) {
    const id = item.message.id;
    this.saving.add(id);
    await this.init();
    try {
      await this.db?.put("outbox", item);
      this.memoryOnly.delete(id);
      this.channel?.postMessage({ changed: true });
    } catch {
      this.memoryOnly.add(id);
      this.storageError();
    } finally {
      this.saving.delete(id);
      this.wake();
    }
  }

  retry(item: Outgoing) {
    const next = { ...item, failure: undefined };
    this.update({ queue: this.state.queue.map((row) => row === item ? next : row) });
    void this.persist(next);
  }

  async discard(item: Outgoing) {
    await this.db?.delete("outbox", item.message.id).catch(this.storageError);
    this.memoryOnly.delete(item.message.id);
    this.update({ queue: this.state.queue.filter((row) => row.message.id !== item.message.id) });
    this.channel?.postMessage({ changed: true });
    this.wake();
  }

  private async accept(message: Message) {
    const id = message.conversation_id;
    await this.open(id);
    const thread = this.state.threads[id];
    if (!thread.messages.some((m) => m.id === message.id)) {
      await this.save(id, { ...thread, messages: [...thread.messages, message] });
    }
    const list = this.state.conversations;
    const chat = list?.find((c) => c.id === id);
    if (list && chat && (!chat.last_message || chat.last_message.created_at <= message.created_at)) {
      this.setList([{ ...chat, last_message: message }, ...list.filter((c) => c.id !== id)]);
    }
    this.memoryOnly.delete(message.id);
    this.update({ queue: this.state.queue.filter((row) => row.message.id !== message.id), interrupted: false });
  }

  private wake = () => {
    if (!this.running || this.draining || !navigator.onLine) return;
    clearTimeout(this.timer);
    this.draining = true;
    void this.runQueue().finally(() => {
      this.draining = false;
    });
  };

  private async runQueue() {
    await this.init();
    if (!this.state.queue.length) return;
    // Tabs share IndexedDB. Avoid uploading the same attachment from each tab.
    // The server also deduplicates on browsers without Web Locks.
    if (navigator.locks && this.db && !this.state.volatile) {
      await navigator.locks.request("chatter-send-" + this.owner, async () => {
        if (!this.running) return;
        await this.readQueue().catch(this.storageError);
        await this.drain();
      }).catch(() => this.drain());
    } else {
      await this.drain();
    }
  }

  private async drain() {
    while (this.running && navigator.onLine) {
      const item = this.state.queue.find((row) => !row.failure);
      if (!item || this.saving.has(item.message.id)) return;
      const { id, conversation_id, body } = item.message;
      try {
        const { message } = await api.sendMessage(conversation_id, {
          body: body ?? undefined, media: item.file,
        }, { owner: this.owner, id });
        if (message.id !== id || message.sender_id !== this.owner || message.conversation_id !== conversation_id) {
          throw new Error("Unconfirmed message");
        }
        await this.accept(message);
        await this.db?.delete("outbox", id).catch(this.storageError);
        this.channel?.postMessage({ sent: message });
        this.delay = 1000;
      } catch (error) {
        const { status } = error as { status?: number };
        if (status && status >= 400 && status < 500 && ![401, 408, 429].includes(status)) {
          const failed = { ...item, failure: error instanceof Error ? error.message || "Send failed" : "Send failed" };
          this.update({ queue: this.state.queue.map((row) => row.message.id === id ? failed : row) });
          await this.db?.put("outbox", failed).catch(this.storageError);
          this.channel?.postMessage({ changed: true });
          continue;
        }
        this.update({ interrupted: true });
        if (this.running) this.timer = setTimeout(this.wake, this.delay);
        this.delay = Math.min(30000, this.delay * 2);
        return;
      }
    }
  }
}
