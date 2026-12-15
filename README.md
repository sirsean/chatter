# Chatter

Family chat app on Cloudflare Workers: admin-approved signups, 1:1 messaging with text/emoji/images/videos, profiles, and Web Push.

## Stack

- **Frontend:** React + Vite (PWA), mobile-first
- **API:** Hono on Cloudflare Workers
- **Database:** Cloudflare D1
- **Media:** Cloudflare R2
- **Auth:** HttpOnly session cookies + PBKDF2-SHA256 password hashes (100k iterations, random salt)

## Prerequisites

- Node 20+
- Cloudflare account
- Wrangler (`npm i` installs it locally)

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars   # then edit passwords / VAPID keys
npm run db:migrate:local
npm run build:client
npx wrangler dev
```

Open the URL Wrangler prints (usually `http://127.0.0.1:8787`).

### Admin bootstrap

On first request, if no admin user exists and `ADMIN_BOOTSTRAP_PASSWORD` is set (in `.dev.vars` or as a Worker secret), Chatter creates:

- Username: `admin` (or `ADMIN_USERNAME`)
- Role: `admin`
- Status: `approved`

Sign in at `/admin/login`.

To hash a password yourself:

```bash
npm run bootstrap:admin -- "your-password"
```

### User flow

1. Sign up at `/signup` (status = pending)
2. Admin approves at `/admin`
3. User signs in at `/login`
4. Home lists chats; **Start a chat** opens a 1:1 with another approved user
5. Conversation polls ~every 2s while the tab is visible

## Deploy

1. Create D1 and R2 resources:

```bash
npx wrangler d1 create chatter
npx wrangler r2 bucket create chatter-media
```

2. Put the printed `database_id` into `wrangler.toml` under `[[d1_databases]]`.

3. Generate VAPID keys (replace the sample keys used for local demo):

```bash
npx web-push generate-vapid-keys
```

Set the public key in `wrangler.toml` `[vars] VAPID_PUBLIC_KEY`, then:

```bash
npx wrangler secret put VAPID_PRIVATE_KEY
npx wrangler secret put ADMIN_BOOTSTRAP_PASSWORD
```

`VAPID_SUBJECT` is set to `https://chatter.sirsean.me` in `wrangler.toml`. The Worker is bound to that custom domain on deploy (`routes` with `custom_domain = true`; `sirsean.me` must be on the same Cloudflare account).

4. Migrate and deploy:

```bash
npm run db:migrate:remote
npm run deploy
```

After first deploy, open the site once so the admin user is created from `ADMIN_BOOTSTRAP_PASSWORD`, then rotate/remove that secret if you prefer.

## Local chats and updates

- The production build versions the service worker from the app files. It installs the new shell before removing the previous version. A fresh home screen reloads automatically. During use, **Update ready · Reload** lets you finish your draft first.
- IndexedDB keeps a separate chat list, recent messages and outbox per account. Home preloads the eight most recent chats, up to two changed chats per poll. This preserves unread counts. Opening a chat resumes from its last server cursor and older messages load on scroll. The local history window normally holds up to 240 messages per chat.
- Text and attachments appear immediately. Pending messages survive a restart when browser storage is available. Keep the app open or reopen it to resume sending. Network errors retry automatically. Rejected sends offer **Retry** and **Remove**.
- The Worker checks the expected account on sync and uses the queued UUID as the message primary key to prevent duplicate inserts and pushes. Older clients can still send without a key.
- A public profile and the server session expiry allow offline startup. Signing out removes this profile. Local history and unsent items remain on the device for that account. Clearing site data removes them, including any unsent messages. The app shell cache excludes API responses and private media. Previously sent photos and videos can require a connection.

## Push notifications

- Works in browsers that support the Push API (Chrome/Edge/Firefox; Safari/iOS only after **Add to Home Screen**).
- After login, tap **Enable push notifications** on the home screen.
- If you receive duplicate alerts, open **Notifications on** in the app you want to keep. **Here** marks its registration. Compare the times shown with the original browser, then choose **Turn off** for the extra registration. This leaves other devices alone. You can re-enable a removed registration from that browser.
- New messages enqueue a job on Cloudflare Queues (`chatter-push`); a consumer Worker delivers Web Push to the recipient’s subscriptions (with retries and a dead-letter queue).
- Worker logs: `push.enqueued`, `push.dequeue`, `push.send`, `push.succeeded` / `push.failed`.

## Tests

```bash
npm test          # single run
npm run test:watch
```

Vitest covers worker auth/crypto, media validation, D1 helpers (via `node:sqlite`), push enqueue/notify/queue consumer behavior, client API helpers, and Hono API flows (signup → approve → message → push enqueue).

## Project layout

```
client/          React SPA + service worker
worker/src/      Hono API
migrations/      D1 SQL migrations
tests/           Vitest unit + API integration tests
scripts/         Admin password hash helper
wrangler.toml    Workers / D1 / R2 / assets config
```

## Security notes

- Passwords never stored in plaintext
- Sessions stored in D1; cookie is `HttpOnly`, `SameSite=Lax`, `Secure` on HTTPS
- Media types and sizes are validated (images ≤10MB, videos ≤50MB, avatars ≤10MB)
- Message text is plain text (emoji OK); HTML is not rendered as markup
