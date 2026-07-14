import type { PublicUser } from "../api";
import { displayName, mediaUrl } from "../api";

export function Avatar({
  user,
  size = 44,
}: {
  user: Pick<PublicUser, "display_name" | "username" | "avatar_key">;
  size?: number;
}) {
  const src = mediaUrl(user.avatar_key);
  const initials = displayName(user).slice(0, 1).toUpperCase();
  return (
    <div className="avatar" style={{ width: size, height: size, fontSize: size * 0.4 }} aria-hidden>
      {src ? <img src={src} alt="" /> : <span>{initials}</span>}
    </div>
  );
}
