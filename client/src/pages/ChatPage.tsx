import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { api, displayName, mediaUrl, type Message, type PublicUser } from "../api";
import { useAuth } from "../auth";
import { Avatar } from "../components/Avatar";
import { usePolling } from "../hooks/usePolling";

const EMOJIS = ["😀", "😂", "😍", "🥰", "😎", "🤔", "👍", "❤️", "🎉", "🌟", "🐶", "🌈"];

export function ChatPage() {
  const { id = "" } = useParams();
  const { user } = useAuth();
  const [peer, setPeer] = useState<PublicUser | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const latestRef = useRef<string | undefined>(undefined);

  const scrollDown = () => bottomRef.current?.scrollIntoView({ behavior: "smooth" });

  const loadInitial = useCallback(async () => {
    if (!id) return;
    const [conv, msgs] = await Promise.all([api.conversation(id), api.messages(id)]);
    setPeer(conv.peer);
    setMessages(msgs.messages);
    latestRef.current = msgs.messages.at(-1)?.created_at;
    setTimeout(scrollDown, 50);
  }, [id]);

  useEffect(() => {
    void loadInitial().catch((err) => setError(err instanceof Error ? err.message : "Failed to load"));
  }, [loadInitial]);

  const poll = useCallback(async () => {
    if (!id) return;
    const since = latestRef.current;
    const res = await api.messages(id, since);
    if (res.messages.length) {
      setMessages((prev) => {
        const ids = new Set(prev.map((m) => m.id));
        const next = [...prev];
        for (const m of res.messages) {
          if (!ids.has(m.id)) next.push(m);
        }
        return next;
      });
      latestRef.current = res.messages.at(-1)?.created_at || since;
      setTimeout(scrollDown, 30);
    }
  }, [id]);

  usePolling(poll, 2000, !!user && !!id);

  async function onSend(e: FormEvent) {
    e.preventDefault();
    if (!id || (!text.trim() && !file)) return;
    setSending(true);
    setError("");
    try {
      const res = await api.sendMessage(id, { body: text.trim() || undefined, media: file || undefined });
      setMessages((prev) => (prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]));
      latestRef.current = res.message.created_at;
      setText("");
      setFile(null);
      setTimeout(scrollDown, 30);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Send failed");
    } finally {
      setSending(false);
    }
  }

  if (!user) return null;

  return (
    <div className="app-shell chat-shell">
      <header className="topbar chat-top">
        <Link to="/" className="back">
          ←
        </Link>
        {peer && (
          <div className="chat-peer">
            <Avatar user={peer} size={36} />
            <strong>{displayName(peer)}</strong>
          </div>
        )}
      </header>

      <div className="messages">
        {messages.map((m) => {
          const mine = m.sender_id === user.id;
          const src = mediaUrl(m.media_key);
          return (
            <div key={m.id} className={`bubble-row ${mine ? "mine" : "theirs"}`}>
              <div className={`bubble ${mine ? "mine" : "theirs"}`}>
                {m.body && <p className="bubble-text">{m.body}</p>}
                {src && m.media_type === "image" && (
                  <a href={src} target="_blank" rel="noreferrer">
                    <img className="bubble-media" src={src} alt="" />
                  </a>
                )}
                {src && m.media_type === "video" && (
                  <video className="bubble-media" src={src} controls playsInline />
                )}
                <time>{new Date(m.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
              </div>
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>

      {error && <p className="error pad">{error}</p>}

      <form className="composer" onSubmit={(e) => void onSend(e)}>
        {file && (
          <div className="attach-preview">
            <span>{file.name}</span>
            <button type="button" className="btn ghost" onClick={() => setFile(null)}>
              Remove
            </button>
          </div>
        )}
        <div className="composer-row">
          <button type="button" className="icon-btn" onClick={() => setEmojiOpen((v) => !v)} aria-label="Emoji">
            ☺
          </button>
          <label className="icon-btn" aria-label="Attach">
            ＋
            <input
              type="file"
              accept="image/*,video/mp4,video/webm,video/quicktime"
              hidden
              onChange={(e) => setFile(e.target.files?.[0] || null)}
            />
          </label>
          <input
            className="composer-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Message…"
            maxLength={4000}
          />
          <button className="btn primary send" type="submit" disabled={sending || (!text.trim() && !file)}>
            Send
          </button>
        </div>
        {emojiOpen && (
          <div className="emoji-bar">
            {EMOJIS.map((e) => (
              <button key={e} type="button" onClick={() => setText((t) => t + e)}>
                {e}
              </button>
            ))}
          </div>
        )}
      </form>
    </div>
  );
}
