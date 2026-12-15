import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { api, type PublicUser } from "./api";
import { AuthContext, useAuth } from "./auth";
import { AdminLoginPage, AdminPanelPage } from "./pages/AdminPages";
import { LoginPage, SignupPage } from "./pages/AuthPages";
import { ChatPage } from "./pages/ChatPage";
import { HomePage } from "./pages/HomePage";
import { ProfilePage } from "./pages/ProfilePage";
import { Chats } from "./chats";
import { useAppUpdate } from "./hooks/useAppUpdate";

function RequireUser({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="loading">Loading…</div>;
  if (!user || user.role !== "user" || user.status !== "approved") {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }
  return <>{children}</>;
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/signup" element={<SignupPage />} />
      <Route path="/admin/login" element={<AdminLoginPage />} />
      <Route path="/admin" element={<AdminPanelPage />} />
      <Route
        path="/"
        element={
          <RequireUser>
            <HomePage />
          </RequireUser>
        }
      />
      <Route
        path="/chat/:id"
        element={
          <RequireUser>
            <ChatPage />
          </RequireUser>
        }
      />
      <Route
        path="/profile"
        element={
          <RequireUser>
            <ProfilePage />
          </RequireUser>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

const sessionKey = "chatter:profile";

function cachedProfile(): PublicUser | null {
  try {
    const cached = JSON.parse(localStorage.getItem(sessionKey) || "null");
    if (cached?.user.role === "user" && cached.user.status === "approved" && Date.parse(cached.expiresAt) > Date.now()) {
      return cached.user;
    }
  } catch { /* Private storage unavailable. */ }
  return null;
}

export function App() {
  const [user, changeUser] = useState(cachedProfile);
  const [loading, setLoading] = useState(!user);
  const generation = useRef(0);
  const updateReady = useAppUpdate();

  const setUser = useCallback((next: PublicUser | null, expiresAt?: string) => {
    generation.current++;
    changeUser(next);
    setLoading(false);
    try {
      if (next?.role !== "user" || next.status !== "approved") {
        localStorage.removeItem(sessionKey);
      } else if (expiresAt) {
        // No cookie or credentials. The server still authenticates every sync request.
        localStorage.setItem(sessionKey, JSON.stringify({ user: next, expiresAt }));
      }
    } catch { /* Fall back to a network sign-in check on the next launch. */ }
  }, []);

  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const res = await api.me();
      if (request === generation.current) setUser(res.user, res.expiresAt);
    } catch {
      if (request === generation.current) setLoading(false);
    }
  }, [setUser]);

  useEffect(() => {
    const check = () => { void refresh(); };
    const resume = () => { if (document.visibilityState === "visible") check(); };
    const changed = (event: StorageEvent) => {
      if (event.key === sessionKey || event.key === null) {
        generation.current++;
        changeUser(cachedProfile());
        check();
      }
    };
    check();
    window.addEventListener("online", check);
    window.addEventListener("storage", changed);
    window.addEventListener("chatter-session-changed", check);
    document.addEventListener("visibilitychange", resume);
    return () => {
      generation.current++;
      window.removeEventListener("online", check);
      window.removeEventListener("storage", changed);
      window.removeEventListener("chatter-session-changed", check);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [refresh]);

  return (
    <AuthContext.Provider value={{ user, loading, refresh, setUser }}>
      {updateReady && (
        <button type="button" className="btn primary app-update" onClick={() => location.reload()}>
          Update ready · Reload
        </button>
      )}
      {user?.role === "user" && user.status === "approved"
        ? <Chats key={user.id} owner={user.id}><AppRoutes /></Chats>
        : <AppRoutes />}
    </AuthContext.Provider>
  );
}
