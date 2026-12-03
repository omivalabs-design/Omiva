# InstaFlow — Zero-AI Instagram Automation Suite

A production-ready, zero-AI Instagram Business automation platform built with **Node.js (Express + SQLite / `better-sqlite3`)** and the official **Instagram API with Instagram Login** (`graph.instagram.com`, configurable `GRAPH_API_VERSION=v26.0`).

Designed specifically for clean **Meta App Review (Live Mode / Advanced Access)** with full OAuth 2.0, compliant two-step Comment-to-DM consent, follow verification (`is_user_follow_business`), automated dated-folder Reel scheduling, and required legal/data-deletion endpoints.

---

## Features & Architecture

1. **Meta OAuth 2.0 (`AUTH_MODE=unified` or `AUTH_MODE=instagram_login`)**
   - Supports Meta's current **Instagram API with Unified Login** (`AUTH_MODE=unified`, `facebook.com/{version}/dialog/oauth` + `config_id` + `graph.facebook.com`, Business Integration System User Access Token) as well as legacy **Instagram API with Instagram Login** (`AUTH_MODE=instagram_login`, `api.instagram.com` + `graph.instagram.com` + 60-day token refresh).
   - For `instagram_login`, `node-cron` runs every 7 days and auto-refreshes tokens older than 40 days via `GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token`.

2. **Module A — Comment-to-DM Bot with Two-Step Consent & Follow Verification**
   - Verifies `X-Hub-Signature-256` against the raw request body using `META_APP_SECRET`.
   - Returns `HTTP 200 OK` immediately before running async Graph API work.
   - SQLite idempotency (`processed_events`) prevents duplicate replies/DMs on Meta webhook retries.
   - **Two-Step Flow (avoids Meta Error #230):**
     1. On `comments` webhook: matches per-post (`media_id`) or global keyword rule, replies publicly (`POST /{comment_id}/replies`), and sends a Private Reply DM (`recipient: { comment_id }`) with Quick Reply `"Send me the link 👇"` (`GET_LINK:<rule_id>`).
     2. On `messages` / `messaging_postbacks` (`GET_LINK:<rule_id>` or `VERIFY_FOLLOW:<rule_id>`): queries `GET /{igsid}?fields=username,is_user_follow_business`. Delivers the link DM if following (or if `require_follow` is false), otherwise sends a profile button + `"I'm Following ✅"` quick reply (`VERIFY_FOLLOW:<rule_id>`).

3. **Module B — Automated Dated-Folder Reel Publisher (Zero AI)**
   - Watches `REELS_QUEUE_DIR` (`./reels_queue`) for `YYYY-MM-DD/` folders containing:
     - `video.mp4` (required)
     - `caption.txt` (required)
     - `dm_config.json` (optional — auto-creates a post-specific Comment-to-DM rule upon publish)
   - Pluggable video hosting via `HOST_MODE`:
     - `HOST_MODE=self`: serves `video.mp4` from `GET /temp-media/:signedToken` (15-minute HMAC-signed expiring URL with HTTP `Range` support).
     - `HOST_MODE=r2`: uploads to Cloudflare R2 (`@aws-sdk/client-s3`) and optionally deletes after publish.
   - Executes the 3-step Meta Reels pipeline (`/{ig_user_id}/media` -> poll `/{container_id}?fields=status_code,status` every 20s up to 15 times -> `/{ig_user_id}/media_publish`), renames folder to `YYYY-MM-DD_POSTED`, and writes `publish_receipt.json`.

4. **Module C — Meta App Review Web UI & Compliance Routes**
   - `/` — Landing page with "Connect Instagram Account" button.
   - `/dashboard` — Protected control panel (Account & token expiry, Keyword Rules CRUD, Reel Queue Viewer, Live Webhook Activity Log).
   - `/privacy-policy`, `/terms`, `/data-deletion` (GET status page + Meta signed `POST` deletion callback).

---

## Local Setup & Testing

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment
```bash
cp .env.example .env
```
Fill in `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `META_APP_SECRET`, `WEBHOOK_VERIFY_TOKEN`, `SESSION_SECRET`, and `PUBLIC_BASE_URL`.

### 3. Run the Signed Webhook Simulation Suite
Verify HMAC signature validation, SQLite idempotency, keyword matching, two-step consent, `is_user_follow_business` gating, and `/data-deletion` locally without touching Meta's servers:
```bash
npm run test:webhook
```

### 4. Start the Server
```bash
npm start
# or for development auto-reload:
npm run dev
```

### 5. Manual Reel Publish CLI
Place `video.mp4` inside `reels_queue/2026-12-05/` (alongside the sample `caption.txt` and `dm_config.json`) and run:
```bash
npm run publish-now -- 2026-12-05
# Or without args to publish today's IST date folder:
npm run publish-now
```

---

## Meta App Dashboard Configuration

1. **App Type & Product:** Add **Instagram** (`API setup with Instagram login`).
2. **Valid OAuth Redirect URIs:**
   ```
   https://your-domain.com/auth/instagram/callback
   ```
3. **Webhooks (Instagram object):**
   - Callback URL: `https://your-domain.com/webhook`
   - Verify Token: exact value of `WEBHOOK_VERIFY_TOKEN` in `.env`
   - Subscribe to fields: `comments`, `messages`, `messaging_postbacks`
4. **App Settings -> Basic:**
   - Privacy Policy URL: `https://your-domain.com/privacy-policy`
   - Terms of Service URL: `https://your-domain.com/terms`
   - User Data Deletion (Data Deletion Request URL): `https://your-domain.com/data-deletion`

---

## Free-Tier Deployment Guide (Render / Railway)

### Option A: Render.com (Web Service)
1. Push this repository to GitHub/GitLab.
2. Create a new **Web Service** on Render:
   - Build Command: `npm install`
   - Start Command: `npm start`
3. Add a persistent disk (if using SQLite + `reels_queue` across restarts) mounted at `/app/data` and set `SQLITE_DB_PATH=/app/data/ig_automation.db`. *(Note: Render's free tier does not include persistent disks—for 100% free persistence on Render, or use Railway's free trial / Fly.io free volume / Turso; otherwise `HOST_MODE=r2` works well with Cloudflare R2's 10 GB free tier).*
4. Set all environment variables from `.env.example`, setting `NODE_ENV=production` and `PUBLIC_BASE_URL=https://your-service.onrender.com`.

### Option B: Railway
1. Connect your repo in Railway (`npm install` / `npm start` auto-detected).
2. Attach a Volume mounted at `/data` and set:
   - `SQLITE_DB_PATH=/data/ig_automation.db`
   - `REELS_QUEUE_DIR=/data/reels_queue`
3. Generate a public Railway domain and set `PUBLIC_BASE_URL=https://your-app.up.railway.app`.
