# P2P — Anti-bot / anti-abuse hardening (server-side, no new paid services)

You are editing the P2P chat app (Express + Vite + React 19 + SQLite, `server.ts` + `server/*.ts`, WebSockets via `ws`).
Goal: stop the common bot and script attacks (request floods, WebSocket floods, fake-account spam, login brute-force, bandwidth draining) **without breaking anything for real users**.

Implement EVERYTHING below. Work carefully: this is a live app with active users.

---

## 0. HARD RULES (do not violate)

1. **Do not break any existing feature.** These must keep working exactly as now: chat, offline sync after reconnect, notifications (Web Push + FCM), voice calls (WebRTC signalling over `/ws`), Miko voice call (`/ws/miko-call`), chunked file transfer from 100 MB to 5000 MB (`PUT /api/attachments/upload/:uploadId/chunk`), EPUB translation (job events/SSE), the buddy, the admin panel (`/api/khuljasimsim/*`), app releases upload, the Android APK and the Windows desktop app (both are WebViews of the same site).
2. **All domains keep working.** `p2pchat.cloud.run`, `p2p.work.gd`, `p2p.publicvm.com` and any other mapped domain. No redirects, no host allow-list, no cross-domain SSO.
3. **Do NOT add voice notes.** Do not add or remove any user-facing feature.
4. **No new paid service and no new npm dependency.** Write small in-memory helpers yourself (no `express-rate-limit`, no Redis).
5. **Pakistan mobile networks use CGNAT**: hundreds of real users can share ONE public IP. So:
   - For **logged-in** requests, rate-limit by **user id** (from the session token), not by IP.
   - Per-IP limits apply only to **unauthenticated** traffic, and must be generous.
6. Keep `app.set('trust proxy', 1)` as it is (Cloud Run). Use `req.ip` for the client IP. For WebSocket upgrades, use the first value of `x-forwarded-for`, falling back to `req.socket.remoteAddress`.
7. Every block returns a fast, cheap response: HTTP `429` with JSON `{ "error": "Too many requests. Please wait a moment and try again." }` plus a `Retry-After` header (in seconds). Never do DB work before the limiter has passed.
8. UI text stays **English**.

---

## 1. New file `server/security.ts` (the shared protection module)

Create one module that exports everything below. Everything is in memory and bounded.

### 1a. Token-bucket limiter with bounded memory

```ts
createLimiter({ name, capacity, refillPerSec, maxKeys = 50_000 })
  -> { take(key: string, cost = 1): { ok: boolean; retryAfterSec: number } }
```

- One `Map<string, { tokens: number; last: number }>` per limiter.
- **Memory safety:** a `setInterval(...).unref()` sweep every 60 s deletes buckets that are full and idle for more than 10 min. If `size > maxKeys`, delete the oldest entries (Map insertion order) down to 80 % of `maxKeys`.
- This must never grow without limit, even under an attack from millions of IPs.

### 1b. Temporary ban list ("strikes")

```ts
strike(ip: string, weight = 1)   // called whenever a request is rejected/abusive
isBanned(ip: string): number      // returns remaining ban seconds, 0 if not banned
```

- An IP that collects **60 strikes within 5 minutes** is banned for **10 minutes**. Repeat offenders get a ban of **60 minutes**.
- The ban map is bounded (max 50 000 keys) and swept every 60 s.
- **Never ban based on a logged-in user's traffic alone** (CGNAT). Strikes come only from:
  - unauthenticated floods,
  - invalid or forged session tokens,
  - failed logins,
  - malformed requests,
  - WebSocket protocol abuse.

### 1c. Stats for logging

- Counters for blocked requests per reason.
- Log **one** summary line every 60 s **only if** something was blocked, e.g. `[security] last 60s: 429=812 ban=3 wsRejected=140 topIPs=...`.
- Never log per request (that would flood logs during an attack). Never log tokens, passwords or message content.

### 1d. Export `getSessionUserIdFast(req)`

- Reads the bearer/session token **exactly the same way the existing auth code does**: reuse `verifySessionToken` from `server/auth.ts`, plus the same cookie/header names.
- Pure signature check only, **no DB query**.
- Returns the user id or `null`. Used by the limiter to decide "user key" vs "IP key".

---

## 2. HTTP protection in `server.ts`

Put these middlewares **at the very top**: after `app.set('trust proxy', 1)` and the security-header middleware, but **BEFORE** `express.json(...)` and before the API router.

### 2a. Ban gate

If `isBanned(req.ip)`, respond `429` immediately with `Retry-After`.

### 2b. Cheap request sanity checks

Reject with `400` and add a strike if any of these is true:
- URL length > 4096.
- More than 100 headers.
- `content-length` on a non-upload route > 2 MB.

Upload routes are `/api/attachments/upload/*` and `/api/khuljasimsim/releases/*`; they keep their own existing limits.

### 2c. Global API limiter (on `/api/*`)

- Key = `u:<userId>` if `getSessionUserIdFast` returns a user, otherwise `ip:<ip>`.

| Traffic | Capacity | Refill |
|---|---|---|
| Logged-in user | 240 | 6/s |
| Anonymous IP | 120 | 3/s |

- On reject: send `429`. Strike the IP **only** for anonymous rejects.
- **Exempt** from this global limiter:
  - `GET /api/health`
  - `PUT /api/attachments/upload/:uploadId/chunk`
  - `/api/khuljasimsim/releases/*/chunk/*`
  - long-lived SSE / job-events streams (count only the initial connect)

### 2d. Upload-chunk limiter (separate, so big transfers never break)

- Applies to `PUT /api/attachments/upload/:uploadId/chunk`.
- Per user: capacity 120, refill 10/s.
- This allows a 5000 MB file (1000 × 5 MB chunks) to upload at full speed.

### 2e. Route-specific limits

Add or adjust these using the new limiter, keyed as stated. Keep the existing ones, but move them onto the new bounded limiter:

| Route | Key | Limit |
|---|---|---|
| `POST /api/auth/register` | IP | 5 per hour (burst 5) and 20 per day |
| `POST /api/auth/login` | IP | 20 per 15 min |
| `POST /api/auth/login` | account (email/username, lower-cased) | 10 failed attempts → that account's login is locked for 15 min (respond 429 with an English message). Successful login resets the counter. |
| Every failed login | IP | 1 strike |
| `GET /api/users/search` | user | 30 / min |
| AI endpoints: Miko/companion chat, Poop/translate requests, buddy react, anything that calls an external AI provider | user | 30 / min **and** a daily cap of 500 per user (store the daily counter in memory, reset at UTC midnight) |
| Starting a translation job | user | 20 / hour |
| `GET /buddy/models/:file` and `/buddy/*.glb` | IP | 40 per 10 min (protects the 10 GiB/month egress quota) |

Static assets can be served normally. The browser and service worker cache them.

### 2f. Replace the old leaking limiter

`server/auth.ts` has `rateBuckets = new Map<string, number[]>()`, which is never cleaned (memory leak under attack).

- Re-implement the exported `rateLimit(bucketKey, maxRequests, windowMs)` on top of the new bounded limiter.
- Keep the same signature and the same behaviour, so all existing call sites keep working.
- Logged-in requests must use the user key (CGNAT rule).

### 2g. Server timeouts (slow-request / slowloris protection)

After `http.createServer(app)`:

```ts
httpServer.headersTimeout = 20_000;
httpServer.requestTimeout = 300_000; // big chunk uploads on slow mobile must still finish
httpServer.keepAliveTimeout = 65_000;
httpServer.maxHeadersCount = 100;
```

---

## 3. WebSocket protection

Applies to `server/ws.ts` (`/ws`) and `server/mikoVoice.ts` (`/ws/miko-call`).

### 3a. Before `handleUpgrade` (in both `server.on('upgrade')` handlers)

- If the IP is banned: write `HTTP/1.1 429 Too Many Requests\r\nRetry-After: N\r\n\r\n` and `socket.destroy()`.
- Upgrade-rate limiter per IP: capacity 60, refill 1/s (CGNAT-safe). On reject: write 429, destroy, strike.
- **Verify the token BEFORE upgrading:**
  - Read `token` from the URL exactly as the connection handler does now and run `verifySessionToken`, a signature check only.
  - If it is missing or invalid: respond `401`, destroy the socket, add 2 strikes.
  - This stops unauthenticated sockets from costing DB queries.
  - Keep the existing DB checks (device / account_status) inside the connection handler.
- **Global cap:** if total open sockets on this instance > 4000, respond `503` and destroy. This protects memory.

### 3b. `new WebSocketServer({ noServer: true, ... })` options

| Server | `maxPayload` | Other options |
|---|---|---|
| `/ws` | `512 * 1024` | `perMessageDeflate: false` (compression bombs and CPU) |
| `/ws/miko-call` | `256 * 1024` | `perMessageDeflate: false` |

### 3c. Per-user socket cap

| Server | Max sockets per user | When exceeded |
|---|---|---|
| `/ws` | 8 | Close the **oldest** socket with code `4008 'Too many connections'`, so a real user who opens a new tab/app never gets locked out |
| `/ws/miko-call` | 2 | Same rule |

### 3d. Per-socket message rate on `/ws`

- Token bucket per socket: capacity 120, refill 30/s. This is enough for ICE-candidate bursts during a call and for the sync burst after reconnect.
- If exceeded, drop the message.
- If exceeded more than 5 times within 10 s, close with `1008 'Rate limit'` and add a strike.
- Messages that are not valid JSON, or that have an unknown `type`: ignore. After 20 such messages, close with `1008`.

### 3e. `/ws/miko-call`

- Do **not** add a per-message rate limit, because audio frames are frequent. Only `maxPayload` and the caps above apply.
- Keep all existing Miko behaviour and voice settings untouched.

### 3f. Client reconnect backoff (prevents self-DDoS after a deploy/restart)

In the frontend WebSocket client (the code that connects to `/ws`):
- Make reconnects use exponential backoff with jitter: 1 s, 2 s, 4 s … max 30 s, plus random 0–1000 ms.
- Reset the backoff after a connection stays open for 30 s.
- On close code `4008`, do **not** auto-reconnect that tab.
- When the server replies 429/503 to the upgrade, wait at least 15 s.
- Keep the existing incoming-call / push / offline logic exactly as it is.

Make sure the API client also respects `429`: show the English message and never retry in a tight loop. Use backoff and honour `Retry-After`.

---

## 4. Fake-account protection (optional Cloudflare Turnstile, OFF by default)

- If **both** env vars `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are set:
  - Show the Cloudflare Turnstile widget on the **Register** form only.
  - Verify the token server-side at `https://challenges.cloudflare.com/turnstile/v0/siteverify` before creating the account.
  - On failure: `400` with "Verification failed. Please try again."
- If the env vars are **not** set, behave exactly like now. Nothing visible changes and nothing breaks.
- Expose the site key to the frontend through the existing public-config endpoint (never expose the secret).
- The widget must also work inside the Android APK and desktop WebViews (Turnstile supports WebViews).

---

## 5. "Under attack" switch (env flag, OFF by default)

If env `P2P_UNDER_ATTACK=1`:
- Halve all anonymous limits.
- Set register to 2 per hour per IP.
- Require Turnstile on register (if the keys exist).
- Block new WebSocket upgrades from IPs with any strikes in the last 10 min.

Logged-in users keep working normally.

---

## 6. Verification (do all of it, and report results)

1. `npm run lint` (tsc --noEmit): 0 errors. `npm run build`: success.
2. Normal use is unchanged:
   - Log in, open chats, send messages, react, search a user.
   - Go offline → come back online: the sync burst must NOT hit any limit.
   - Start a voice call: signalling works.
   - Miko call works.
   - Upload a file in chunks: no 429 at full speed.
3. Locally simulate abuse with a small script against **localhost only** (never against the live domains):
   - 500 anonymous `GET /api/...` in a loop → after ~120 you get `429` with `Retry-After`, then a temporary ban.
   - 100 WebSocket upgrades with no token → all rejected **before** upgrade (no DB query); the IP gets banned.
   - Open 12 `/ws` sockets for the same user → the oldest ones get closed with `4008`; the newest work.
   - Send 1000 messages/sec on one socket → dropped, then closed with `1008`.
   - Send a 2 MB WebSocket frame → the connection closes (`maxPayload`).
   - 15 wrong passwords for one account → locked for 15 min; the correct password works after the lock.
4. Run the server for a while under the loop: memory stays flat (the maps are bounded).
5. Confirm no secret, token or password is logged.

Report back: the list of changed files, and the exact limits that were applied.
