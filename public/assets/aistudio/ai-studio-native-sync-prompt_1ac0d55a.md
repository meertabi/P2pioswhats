# AI Studio prompt — p2p v2.0 native sync (server side)

Copy everything below the line into Google AI Studio (Build) for the p2pchats project.

---

The Android app (v2.0.0, package com.p2pchats.app) now has a native, WhatsApp-style chat core. The phone keeps its own encrypted-at-rest SQLite DB as the source of truth and decrypts with the same E2EE keys as the website (ECDH P-256 → HKDF-SHA256 "p2p-chats-e2ee-v1" → AES-256-GCM). The server stays a relay. Please make these **small, backward-compatible** server changes. Do NOT change any existing field names, existing behaviour, the website UI or the crypto.

## 1) FCM data push: include the encrypted message (so a closed app can decrypt instantly)

File `server/push.ts` → `notifyUserNewMessagePush(params)` and `server/fcm.ts` → `buildFcmDataPayload(payload)`.

- Add optional params to `notifyUserNewMessagePush`: `ciphertext?: string`, `iv?: string`, `senderPublicKey?: object`.
- Add the same optional fields to `PushNotificationPayload` (`ciphertext?: string; iv?: string; senderPublicKey?: string;`, where senderPublicKey is the JSON string of the JWK).
- In `buildFcmDataPayload` add them to the **FCM data map only**:
  ```ts
  if (payload.ciphertext && payload.iv && payload.ciphertext.length <= 2800) {
    data.ciphertext = payload.ciphertext;
    data.iv = payload.iv;
    if (payload.senderPublicKey && payload.senderPublicKey.length <= 600) data.senderPublicKey = payload.senderPublicKey;
  }
  ```
  (FCM's limit is 4 KB in total. Long messages just skip the ciphertext, and the app fetches them over REST.)
- Do NOT put ciphertext into the Web Push (browser) payload. Only FCM gets it.
- Pass the values at every `notifyUserNewMessagePush` call site:
  - text send in `POST /conversations/:id/messages` (~line 3374): `ciphertext`, `iv`, `senderPublicKey: JSON.stringify(senderPublicKey)`
  - file messages: (~5062 and ~5599) pass nothing, or only the caption ciphertext. Either is fine.
- The body text stays "New encrypted message" (the app replaces it with the real decrypted text).

## 2) Muted chats: silent data push (so muted chats are still saved on the phone)

In `notifyUserNewMessagePush`, currently `if (isConversationMutedForUser(...)) return;`.
Change this so that for muted conversations it still sends **FCM only** (no Web Push) with `silent: 'true'` in the data map and no title/body. Do not show anything in the browser. The Android app saves the message and shows no notification when `silent === 'true'`.
- Add `silent?: boolean` to `PushNotificationPayload`; in `buildFcmDataPayload`: `if (payload.silent) data.silent = 'true';`
- Blocked users: keep returning early (no push at all).

## 3) GET messages: add an `after` cursor (fast incremental sync)

File `server/routes.ts` → `router.get('/conversations/:id/messages', ...)` (~line 3059).

- Read `const after = typeof req.query.after === 'string' && req.query.after.trim() ? req.query.after.trim() : null;`
- When `after` is set (and `before` is not):
  - SQL: same SELECT/filters, plus `AND m.created_at > ?` (after), `ORDER BY m.created_at ASC LIMIT ?` (limit*3+20)
  - apply the same `deleted_by_users_json` filter, then `hasMoreNewer = filtered.length > limit`, `pageRows = filtered.slice(0, limit)` (already ascending, no reverse)
  - respond `{ messages: visible, hasMoreOlder: false, hasMoreNewer }`
- When `after` is NOT set, behaviour is exactly as today (`{ messages, hasMoreOlder }`). The website is unaffected.
- The app detects support by the presence of the `hasMoreNewer` key.

## 4) (Optional, nice) Edits/deletes reach a closed app

When a message is edited (`message:edit`) or deleted for everyone (`message:delete`), also send an FCM data push to the other member with `type: 'message_update'`, `conversationId`, `messageId`, `silent: 'true'`. (The app ignores unknown types today and will use this in a later version.)

## Acceptance

- Website behaves exactly as before (no UI change, same responses when `after` is absent).
- An FCM message push for a short text now carries `ciphertext`, `iv`, `senderPublicKey` (JWK JSON string), and the whole data map stays under 4 KB.
- A muted chat → Android receives a data-only push with `silent: 'true'`. Browsers receive nothing.
- `GET /api/conversations/:id/messages?after=2026-01-01T00:00:00.000Z&limit=100` returns ascending messages newer than the cursor, plus `hasMoreNewer`.
- TypeScript compiles; no new dependencies.
