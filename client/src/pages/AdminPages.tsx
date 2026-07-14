import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, type PublicUser } from "../api";
import { useAuth } from "../auth";

export function AdminLoginPage() {
  const { setUser, user } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (user?.role === "admin") navigate("/admin", { replace: true });
  }, [user, navigate]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await api.adminLogin({ username, password });
      setUser(res.user);
      navigate("/admin");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-shell admin">
      <div className="auth-card">
        <p className="brand">Chatter Admin</p>
        <h1>Admin sign in</h1>
        <p className="sub">Approve new accounts before they can chat.</p>
        <form onSubmit={onSubmit} className="stack">
          <label>
            Username
            <input value={username} onChange={(e) => setUsername(e.target.value)} required />
          </label>
          <label>
            Password
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
          {error && <p className="error">{error}</p>}
          <button className="btn primary" disabled={busy} type="submit">
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </div>
    </div>
  );
}

export function AdminPanelPage() {
  const { user, setUser } = useAuth();
  const navigate = useNavigate();
  const [pending, setPending] = useState<PublicUser[]>([]);
  const [error, setError] = useState("");

  async function load() {
    try {
      const res = await api.pending();
      setPending(res.pending);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    }
  }

  useEffect(() => {
    if (!user || user.role !== "admin") {
      navigate("/admin/login", { replace: true });
      return;
    }
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [user, navigate]);

  async function decide(id: string, action: "approve" | "reject") {
    if (action === "approve") await api.approve(id);
    else await api.reject(id);
    await load();
  }

  async function logout() {
    await api.logout();
    setUser(null);
    navigate("/admin/login");
  }

  if (!user || user.role !== "admin") return null;

  return (
    <div className="app-shell admin-shell">
      <header className="topbar">
        <p className="brand compact">Chatter Admin</p>
        <button className="btn ghost" type="button" onClick={() => void logout()}>
          Log out
        </button>
      </header>
      <main className="panel">
        <h1>Pending signups</h1>
        <p className="sub">Approve people you trust before they can use Chatter.</p>
        {error && <p className="error">{error}</p>}
        {pending.length === 0 ? (
          <p className="empty">No pending requests.</p>
        ) : (
          <ul className="pending-list">
            {pending.map((u) => (
              <li key={u.id}>
                <div>
                  <strong>{u.display_name || u.username}</strong>
                  <span className="muted">@{u.username}</span>
                </div>
                <div className="row">
                  <button className="btn primary" type="button" onClick={() => void decide(u.id, "approve")}>
                    Approve
                  </button>
                  <button className="btn danger" type="button" onClick={() => void decide(u.id, "reject")}>
                    Reject
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}
