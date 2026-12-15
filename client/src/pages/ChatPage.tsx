import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { displayName, mediaUrl, type Message, type PublicUser } from "../api";
import { SyncStatus, useChats, useChatStore } from "../chats";
import type { Outgoing } from "../chatStore";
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

const Bubble = memo(function Bubble({ message: m, mine, item }: {
  message: Message;
  mine: boolean;
  item?: Outgoing;
}) {
  const store = useChatStore();
  const side = mine ? "mine" : "theirs";
  const [preview, setPreview] = useState<string>();
  // Keep the local media displayed through acknowledgement. Switching to the
  // remote URL mid-animation would blank the image or restart the video.
  const file = useRef(item?.file).current;
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const src = preview || mediaUrl(m.media_key);
  return (
    <div className={`bubble-row ${side}`}>
      <div className={`bubble ${side}${item ? " pending" : ""}`}>
        {m.body && <p className="bubble-text">{m.body}</p>}
        {src && m.media_type === "image" && (
          <a href={src} target="_blank" rel="noreferrer">
            <img className="bubble-media" src={src} alt="View image" loading="lazy" />
          </a>
        )}
        {src && m.media_type === "video" && (
          <video className="bubble-media" src={src} preload="metadata" controls playsInline />
        )}
        {item?.failure && (
          <div className="send-failure">
            <span role="alert">{item.failure}</span>
            <button type="button" onClick={() => store.retry(item)}>Retry</button>
            <button type="button" onClick={() => void store.discard(item)}>Remove</button>
          </div>
        )}
        <time dateTime={m.created_at}>
          {item ? (item.failure ? "Not sent" : "Pending") : timeFormat.format(new Date(m.created_at))}
        </time>
      </div>
    </div>
  );
});

export function ChatPage() {
  const { id } = useParams();
  const { user } = useAuth();
  return id && user ? <Chat key={id} id={id} user={user} /> : null;
}

function Chat({ id, user }: { id: string; user: PublicUser }) {
  const { store, threads, queue } = useChats();
  const thread = threads[id];
  const peer = thread?.peer;
  const before = thread?.before;
  const messages = useMemo(() => {
    const sent = thread?.messages ?? [];
    const ids = new Set(sent.map((m) => m.id));
    const pending = queue.filter((row) => row.message.conversation_id === id && !ids.has(row.message.id));
    return [
      ...sent.map((message) => ({ message, item: undefined })),
      ...pending.map((item) => ({ message: item.message, item })),
    ];
  }, [thread, queue, id]);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [loadError, setLoadError] = useState("");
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

  useEffect(() => { void store.open(id); }, [store, id]);
  usePolling(async () => {
    try {
      await store.sync(id);
      setLoadError("");
    } catch (err) {
      if (!peer) setLoadError(err instanceof Error ? err.message : "Failed to load");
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
          await store.older(id, before);
        } catch {
          setHistoryFailed(true);
        }
      },
      { root: viewportRef.current, rootMargin: "800px 0px 0px" },
    );
    observer.observe(first);
    return () => observer.disconnect();
  }, [store, id, before, historyFailed, listRef, viewportRef]);

  // Restore before a change in composer height can trigger a chat scroll event.
  useLayoutEffect(restorePosition, [messages, historyFailed, text, restorePosition]);

  function onSend(e: FormEvent) {
    e.preventDefault();
    if (!text.trim() && !file) return;
    store.enqueue(id, text.trim(), file);
    setText("");
    setFile(null);
    setEmojiOpen(false);
    inputRef.current?.focus({ preventScroll: true });
    scrollToLatest();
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

      <SyncStatus />
      <div className="messages" ref={viewportRef} onScroll={onScroll}>
        {historyFailed && (
          <button className="btn ghost" onClick={() => setHistoryFailed(false)}>
            Retry loading earlier messages
          </button>
        )}
        <div className="message-list" ref={listRef}>
          {messages.map(({ message, item }) => (
            <Bubble key={message.id} message={message} mine={message.sender_id === user.id} item={item} />
          ))}
        </div>
      </div>

      {loadError && !peer && <p className="error pad">{loadError}</p>}

      <form className="composer" onSubmit={onSend}>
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
              onChange={(e) => {
                setFile(e.target.files?.[0] || null);
                e.target.value = "";
              }}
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
          <button className="btn primary send" type="submit" disabled={!text.trim() && !file}>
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
