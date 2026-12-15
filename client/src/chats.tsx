import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChatStore } from "./chatStore";

const ChatContext = createContext<ChatStore | null>(null);

export function Chats({ owner, children }: { owner: string; children: ReactNode }) {
  const store = useMemo(() => new ChatStore(owner), [owner]);
  useEffect(() => store.start(), [store]);
  return <ChatContext.Provider value={store}>{children}</ChatContext.Provider>;
}

export function useChatStore() {
  return useContext(ChatContext)!;
}

export function useChats() {
  const store = useChatStore();
  return { store, ...useSyncExternalStore(store.subscribe, store.snapshot) };
}

export function SyncStatus() {
  const { volatile, interrupted } = useChats();
  const [offline, setOffline] = useState(!navigator.onLine);
  useEffect(() => {
    const check = () => setOffline(!navigator.onLine);
    window.addEventListener("offline", check);
    window.addEventListener("online", check);
    return () => {
      window.removeEventListener("offline", check);
      window.removeEventListener("online", check);
    };
  }, []);
  const status = volatile ? "Local storage unavailable. Keep Chatter open until messages send."
    : offline ? "Offline · Messages will send when connected"
    : interrupted ? "Waiting to reconnect · Retrying automatically" : "";
  return status ? <div className="sync-status" role="status">{status}</div> : null;
}
