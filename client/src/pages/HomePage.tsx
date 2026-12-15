import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, displayName, type ConversationListItem, type PublicUser } from "../api";
import { useAuth } from "../auth";
import { Avatar } from "../components/Avatar";
import { usePolling } from "../hooks/usePolling";
import { PushSettings } from "../components/PushSettings";
import { SyncStatus, useChats } from "../chats";

function previewText(c: ConversationListItem): string {
  const m = c.last_message;
  if (!m) return "Say hello!";
  if (m.body) return m.body;
  if (m.media_type === "image") return "📷 Photo";
  if (m.media_type === "video") return "🎬 Video";
  return "New message";
}

function formatTime(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function HomePage() {
  const { user, setUser } = useAuth();
  const navigate = useNavigate();
  const { store, conversations: saved, queue } = useChats();
  const [peers, setPeers] = useState<PublicUser[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);

  usePolling(() => store.refreshList(), 3000);
  const pending = new Map(queue.map((item) => [item.message.conversation_id, item]));
  const conversations = (saved ?? []).map((chat) => {
    const item = pending.get(chat.id);
    return item ? { ...chat, last_message: item.message } : chat;
  }).sort((a, b) => (b.last_message?.created_at ?? "").localeCompare(a.last_message?.created_at ?? ""));

  async function openPicker() {
    const res = await api.users();
    setPeers(res.users);
    setPickerOpen(true);
  }

  async function startChat(peerId: string) {
    const res = await api.createConversation(peerId);
    store.rememberChat(res);
    setPickerOpen(false);
    navigate(`/chat/${res.id}`);
  }

  async function logout() {
    await api.logout();
    setUser(null);
    navigate("/login");
  }

  if (!user) return null;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-brand">
          <img className="topbar-icon" src="/icon-192.png" alt="Chatter" width={36} height={36} />
          <span className="muted small">Hi, {displayName(user)}</span>
        </div>
        <div className="row">
          <Link className="btn ghost" to="/profile">
            Profile
          </Link>
          <button className="btn ghost" type="button" onClick={() => void logout()}>
            Log out
          </button>
        </div>
      </header>

      <main className="chat-list">
        <div className="list-head">
          <h1>Chats</h1>
          <button className="btn primary" type="button" onClick={() => void openPicker()}>
            Start a chat
          </button>
        </div>
        <SyncStatus />
        <PushSettings key={user.id} />

        {!saved ? null : conversations.length === 0 ? (
          <div className="empty-state">
            <p>No chats yet.</p>
            <p className="muted">Start a chat with someone who’s been approved.</p>
          </div>
        ) : (
          <ul className="convos">
            {conversations.map((c) => (
              <li key={c.id}>
                <Link to={`/chat/${c.id}`} className="convo-row">
                  <Avatar user={c.peer} />
                  <div className="convo-meta">
                    <div className="convo-top">
                      <strong>{displayName(c.peer)}</strong>
                      <span className="muted small">{formatTime(c.last_message?.created_at)}</span>
                    </div>
                    <div className="convo-bottom">
                      <span className="preview">
                        {pending.has(c.id) && (pending.get(c.id)?.failure ? "Not sent · " : "Pending · ")}
                        {previewText(c)}
                      </span>
                      {c.unread_count > 0 && <span className="badge">{c.unread_count}</span>}
                    </div>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </main>

      {pickerOpen && (
        <div className="modal-backdrop" onClick={() => setPickerOpen(false)} role="presentation">
          <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Start a chat">
            <h2>Start a chat</h2>
            {peers.length === 0 ? (
              <p className="muted">No other approved users yet.</p>
            ) : (
              <ul className="peer-list">
                {peers.map((p) => (
                  <li key={p.id}>
                    <button type="button" className="peer-row" onClick={() => void startChat(p.id)}>
                      <Avatar user={p} size={40} />
                      <span>{displayName(p)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <button className="btn ghost" type="button" onClick={() => setPickerOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
