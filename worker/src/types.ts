export type UserRole = "user" | "admin";
export type UserStatus = "pending" | "approved" | "rejected";
export type MediaType = "image" | "video";

export type User = {
  id: string;
  username: string;
  password_hash: string;
  display_name: string | null;
  avatar_key: string | null;
  role: UserRole;
  status: UserStatus;
  created_at: string;
};

export type PublicUser = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_key: string | null;
  role: UserRole;
  status: UserStatus;
};

export type Session = {
  id: string;
  user_id: string;
  expires_at: string;
  created_at: string;
};

export type Conversation = {
  id: string;
  user_a_id: string;
  user_b_id: string;
  created_at: string;
};

export type Message = {
  id: string;
  conversation_id: string;
  sender_id: string;
  body: string | null;
  media_key: string | null;
  media_type: MediaType | null;
  created_at: string;
};

/** Job body written to PUSH_QUEUE by the message API. */
export type PushJob = {
  userId: string;
  title: string;
  body: string;
  url?: string;
};

export type Env = {
  DB: D1Database;
  MEDIA: R2Bucket;
  ASSETS: Fetcher;
  PUSH_QUEUE: Queue<PushJob>;
  APP_NAME: string;
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT: string;
  ADMIN_USERNAME: string;
  ADMIN_BOOTSTRAP_PASSWORD?: string;
  SESSION_SECRET?: string;
};

export type AppVariables = {
  user: PublicUser;
};
