export type PublicUser = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_key: string | null;
  role: "user" | "admin";
  status: "pending" | "approved" | "rejected";
};

export type PushRegistration = {
  id: string;
  created_at: string;
  current: boolean;
};

export type Message = {
  id: string;
  conversation_id: string;
  sender_id: string;
  body: string | null;
  media_key: string | null;
  media_type: "image" | "video" | null;
  created_at: string;
};

export type ConversationListItem = {
  id: string;
  peer: PublicUser;
  last_message: {
    id: string;
    body: string | null;
    media_type: "image" | "video" | null;
    sender_id: string;
    created_at: string;
  } | null;
  unread_count: number;
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "include",
    signal: AbortSignal.timeout?.(init?.body instanceof FormData ? 180_000 : 20_000),
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...init?.headers,
    },
  });
  if (res.status === 401 && new Headers(init?.headers).has("X-Chatter-User")) {
    window.dispatchEvent(new Event("chatter-session-changed"));
  }
  const data = await res.json().catch(() => {
    if (res.ok) throw new Error("Incomplete response");
    return {};
  });
  if (!res.ok) {
    const err = new Error((data as { error?: string }).error || res.statusText) as Error & {
      status?: number;
      data?: unknown;
    };
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data as T;
}

export const api = {
  me: () => request<{ user: PublicUser | null; gate?: string; expiresAt?: string }>("/api/auth/me"),
  signup: (body: { username: string; password: string; display_name?: string }) =>
    request<{ ok: boolean; message: string }>("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  login: (body: { username: string; password: string }) =>
    request<{ user: PublicUser; expiresAt: string }>("/api/auth/login", { method: "POST", body: JSON.stringify(body) }),
  logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST", body: "{}" }),
  adminLogin: (body: { username: string; password: string }) =>
    request<{ user: PublicUser }>("/api/admin/login", { method: "POST", body: JSON.stringify(body) }),
  pending: () => request<{ pending: PublicUser[] }>("/api/admin/pending"),
  approve: (id: string) =>
    request<{ ok: boolean }>(`/api/admin/users/${id}/approve`, { method: "POST", body: "{}" }),
  reject: (id: string) =>
    request<{ ok: boolean }>(`/api/admin/users/${id}/reject`, { method: "POST", body: "{}" }),
  users: () => request<{ users: PublicUser[] }>("/api/users"),
  conversations: (owner: string) => request<{ conversations: ConversationListItem[] }>("/api/conversations", {
    headers: { "X-Chatter-User": owner },
  }),
  createConversation: (peer_id: string) =>
    request<{ id: string; peer: PublicUser }>("/api/conversations", {
      method: "POST",
      body: JSON.stringify({ peer_id }),
    }),
  conversation: (id: string, owner: string) =>
    request<{ id: string; peer: PublicUser }>(`/api/conversations/${id}`, { headers: { "X-Chatter-User": owner } }),
  messages: (id: string, owner: string, cursor?: { before: string } | { after: string }, mode?: "prefetch" | "read") => {
    const params = new URLSearchParams(cursor);
    if (mode) params.set("mode", mode);
    const query = params.size ? `?${params}` : "";
    return request<{ messages: Message[]; hasMore: boolean }>(`/api/conversations/${id}/messages${query}`, {
      headers: { "X-Chatter-User": owner },
    });
  },
  sendMessage: async (id: string, payload: { body?: string; media?: File }, identity?: { owner: string; id: string }) => {
    const headers: Record<string, string> = identity
      ? { "X-Chatter-User": identity.owner, "Idempotency-Key": identity.id }
      : {};
    if (payload.media) {
      const form = new FormData();
      if (payload.body) form.append("body", payload.body);
      form.append("media", payload.media);
      return request<{ message: Message }>(`/api/conversations/${id}/messages`, {
        method: "POST",
        body: form,
        headers,
      });
    }
    return request<{ message: Message }>(`/api/conversations/${id}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ body: payload.body || "" }),
    });
  },
  updateProfile: async (payload: { display_name?: string; avatar?: File }) => {
    const form = new FormData();
    if (payload.display_name !== undefined) form.append("display_name", payload.display_name);
    if (payload.avatar) form.append("avatar", payload.avatar);
    return request<{ user: PublicUser }>("/api/me", { method: "PUT", body: form, headers: {} });
  },
  vapidKey: () => request<{ publicKey: string }>("/api/push/vapid-public-key"),
  pushSubscriptions: (endpoint: string) =>
    request<{ subscriptions: PushRegistration[] }>("/api/push/subscriptions", {
      method: "POST",
      body: JSON.stringify({ endpoint }),
    }),
  removePushSubscription: (id: string) =>
    request<{ ok: boolean }>(`/api/push/subscriptions/${encodeURIComponent(id)}`, { method: "DELETE" }),
  pushSubscribe: (subscription: PushSubscriptionJSON) =>
    request<{ ok: boolean }>("/api/push/subscribe", {
      method: "POST",
      body: JSON.stringify(subscription),
    }),
};

export function mediaUrl(key: string | null | undefined): string | null {
  if (!key) return null;
  return `/api/media/${key.split("/").map(encodeURIComponent).join("/")}`;
}

export function displayName(user: Pick<PublicUser, "display_name" | "username">): string {
  return user.display_name || user.username;
}
