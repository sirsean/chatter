import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, displayName } from "../api";
import { useAuth } from "../auth";
import { Avatar } from "../components/Avatar";

export function ProfilePage() {
  const { user, setUser } = useAuth();
  const [display, setDisplay] = useState(user?.display_name || user?.username || "");
  const [avatar, setAvatar] = useState<File | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (!user) return null;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await api.updateProfile({
        display_name: display,
        avatar: avatar || undefined,
      });
      setUser(res.user);
      setAvatar(null);
      setMessage("Profile saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <Link to="/" className="back">
          ← Chats
        </Link>
        <p className="brand compact">Profile</p>
      </header>
      <main className="panel profile">
        <div className="profile-hero">
          <Avatar user={user} size={88} />
          <div>
            <h1>{displayName(user)}</h1>
            <p className="muted">@{user.username}</p>
          </div>
        </div>
        <form className="stack" onSubmit={(e) => void onSubmit(e)}>
          <label>
            Display name
            <input value={display} onChange={(e) => setDisplay(e.target.value)} maxLength={64} />
          </label>
          <label>
            Profile picture
            <input
              type="file"
              accept="image/jpeg,image/png,image/gif,image/webp"
              onChange={(e) => setAvatar(e.target.files?.[0] || null)}
            />
          </label>
          {error && <p className="error">{error}</p>}
          {message && <p className="success">{message}</p>}
          <button className="btn primary" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save profile"}
          </button>
        </form>
      </main>
    </div>
  );
}
