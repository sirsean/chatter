import { useEffect, useState, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { api, type PublicUser } from "./api";
import { AuthContext, useAuth } from "./auth";
import { AdminLoginPage, AdminPanelPage } from "./pages/AdminPages";
import { LoginPage, SignupPage } from "./pages/AuthPages";
import { ChatPage } from "./pages/ChatPage";
import { HomePage } from "./pages/HomePage";
import { ProfilePage } from "./pages/ProfilePage";
import { registerServiceWorker } from "./push";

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

export function App() {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [loading, setLoading] = useState(true);

  async function refresh() {
    try {
      const res = await api.me();
      setUser(res.user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    void registerServiceWorker();
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, refresh, setUser }}>
      <AppRoutes />
    </AuthContext.Provider>
  );
}
