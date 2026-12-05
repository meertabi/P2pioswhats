# p2p chats — Security Testing Checklist

- [x] **Authentication & Passwords**: Username + Password only; no Forgot Password / Reset Password routes or UI; passwords hashed server-side with `crypto.scrypt` + per-user 16-byte random salt + `timingSafeEqual`.
- [x] **Username Uniqueness**: Case-insensitive uniqueness enforced via `username_lower` UNIQUE database constraint (`^[a-zA-Z0-9_]{4,32}$`).
- [x] **End-to-End Encryption (E2EE)**: Standard Web Crypto API (`ECDH P-256` key exchange + `HKDF-SHA256` + `AES-256-GCM` 256-bit authenticated encryption with random 96-bit IVs). Private keys stored locally on device in IndexedDB; server stores only ciphertext and public keys.
- [x] **Encrypted Key Backup**: Passphrase-encrypted export/backup using `PBKDF2-SHA256` (600,000 iterations) + `AES-256-GCM`.
- [x] **Encrypted File Sharing**: Files are encrypted client-side in-browser before upload; executable extensions (`.exe`, `.sh`, `.bat`, `.js`, `.html`, `.svg`, etc.) are blocked on both client and server; 5 MB limit enforced; storage paths resolved safely via UUIDs.
- [x] **Privacy Enforcement**: Profile photo visibility (`everyone` / `nobody`), Last Seen, Online Status, Read Receipts, Private Account, and User Blocking are enforced on the server API and WebSocket layer (not only UI hiding).
- [x] **1-to-1 Isolation**: `participant_pair_key` enforces strictly 1-to-1 conversations with zero duplicate threads and zero group chats.
- [x] **Admin Separation**: No public admin links anywhere in the UI; admin portal is isolated on `/khuljasimsim` with mandatory backend `requireAdmin` token verification on every request; admins have zero endpoints or keys to decrypt user conversations.
- [x] **Rate Limiting & XSS**: Sliding-window rate limits on auth, search, uploads, and admin actions; React safe text binding prevents HTML/script injection.
