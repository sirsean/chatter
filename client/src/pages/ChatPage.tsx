import { memo, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { api, displayName, mediaUrl, type Message, type PublicUser } from "../api";
import { useAuth } from "../auth";
import { Avatar } from "../components/Avatar";
import { useChatScroll } from "../hooks/useChatScroll";
import { usePolling } from "../hooks/usePolling";

const EMOJIS = ["😀", "😂", "😍", "🥰", "😎", "🤔", "👍", "❤️", "🎉", "🌟", "🐶", "🌈"];

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

// Older browsers need an explicit content height when the draft or line wrapping changes.
function resizeComposer(input: HTMLTextAreaElement) {
  const { paddingTop, paddingBottom } = getComputedStyle(input);
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight - parseFloat(paddingTop) - parseFloat(paddingBottom)}px`;
}

const MessageRows = memo(function MessageRows({ messages, userId }: { messages: Message[]; userId: string }) {
  return messages.map((m) => {
    const side = m.sender_id === userId ? "mine" : "theirs";
    const src = mediaUrl(m.media_key);
    return (
      <div key={m.id} className={`bubble-row ${side}`}>
        <div className={`bubble ${side}`}>
          {m.body && <p className="bubble-text">{m.body}</p>}
          {src && m.media_type === "image" && (
            <a href={src} target="_blank" rel="noreferrer">
              <img className="bubble-media" src={src} alt="View image" loading="lazy" />
            </a>
          )}
          {src && m.media_type === "video" && (
            <video className="bubble-media" src={src} preload="metadata" controls playsInline />
          )}
          <time>{timeFormat.format(new Date(m.created_at))}</time>
        </div>
      </div>
    );
  });
});

export function ChatPage() {
  const { id } = useParams();
  const { user } = useAuth();
  return id && user ? <Chat key={id} id={id} user={user} /> : null;
}

function Chat({ id, user }: { id: string; user: PublicUser }) {
  const [peer, setPeer] = useState<PublicUser | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [before, setBefore] = useState<string>();
  const [historyFailed, setHistoryFailed] = useState(false);
  const [loadError, setLoadError] = useState("");
  const polling = useRef(false);
  const latest = useRef<string | undefined>(undefined);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { viewportRef, listRef, onScroll, scrollToLatest, restorePosition } = useChatScroll();

  useLayoutEffect(() => {
    if (CSS.supports("field-sizing", "content")) return;
    const input = inputRef.current!;
    let width = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (input.clientWidth === width) return;
      width = input.clientWidth;
      resizeComposer(input);
      restorePosition();
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [restorePosition]);

  useLayoutEffect(() => {
    if (!CSS.supports("field-sizing", "content")) resizeComposer(inputRef.current!);
  }, [text]);

  // usePolling runs immediately. Only a completed read advances the cursor,
  // so a send can't skip a peer's reply that arrived between polls.
  usePolling(async () => {
    if (polling.current) return;
    polling.current = true;
    try {
      const after = latest.current;
      const [conv, page] = await Promise.all([
        peer ? null : api.conversation(id),
        api.messages(id, after ? { after } : undefined),
      ]);
      if (conv) setPeer(conv.peer);
      setLoadError("");
      if (!after && page.hasMore) setBefore(page.messages[0].id);
      if (!page.messages.length) return;
      latest.current = page.messages.at(-1)!.id;
      setMessages((prev) => {
        if (prev.at(-1)?.id === after) return [...prev, ...page.messages];
        // Keep local sends beyond this page, in server order once polled.
        const split = after ? prev.findIndex((m) => m.id === after) + 1 : 0;
        const seen = new Set(page.messages.map((m) => m.id));
        const pending = prev.slice(split).filter((m) => !seen.has(m.id));
        return [...prev.slice(0, split), ...page.messages, ...pending];
      });
    } catch (err) {
      if (!peer) setLoadError(err instanceof Error ? err.message : "Failed to load");
    } finally {
      polling.current = false;
    }
  }, 2000);

  useEffect(() => {
    const first = listRef.current?.firstElementChild;
    if (!before || !first || historyFailed) return;
    const observer = new IntersectionObserver(
      async ([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        try {
          const page = await api.messages(id, { before });
          setMessages((prev) => [...page.messages, ...prev]);
          setBefore(page.hasMore ? page.messages[0].id : undefined);
        } catch {
          setHistoryFailed(true);
        }
      },
      { root: viewportRef.current, rootMargin: "800px 0px 0px" },
    );
    observer.observe(first);
    return () => observer.disconnect();
  }, [id, before, historyFailed, listRef, viewportRef]);

  // Restore before a change in composer height can trigger a chat scroll event.
  useLayoutEffect(restorePosition, [messages, historyFailed, text, restorePosition]);

  async function onSend(e: FormEvent) {
    e.preventDefault();
    if (sending || (!text.trim() && !file)) return;
    setSending(true);
    setError("");
    try {
      const res = await api.sendMessage(id, { body: text.trim() || undefined, media: file || undefined });
      setMessages((prev) => (prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]));
      setText("");
      setFile(null);
      scrollToLatest();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Send failed");
    } finally {
      setSending(false);
    }
  }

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

      <div className="messages" ref={viewportRef} onScroll={onScroll}>
        {historyFailed && (
          <button className="btn ghost" onClick={() => setHistoryFailed(false)}>
            Retry loading earlier messages
          </button>
        )}
        <div className="message-list" ref={listRef}>
          <MessageRows messages={messages} userId={user.id} />
        </div>
      </div>

      {(error || loadError) && <p className="error pad">{error || loadError}</p>}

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
          <textarea
            ref={inputRef}
            className="composer-input"
            aria-label="Message"
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            enterKeyHint="send"
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              if (!e.repeat) e.currentTarget.form?.requestSubmit();
            }}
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
