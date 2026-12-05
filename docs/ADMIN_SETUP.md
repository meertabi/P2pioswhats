# p2p chats — Admin Setup & Security Guide

## Security Architecture
- Normal users **cannot** promote themselves to administrator from the frontend, profile settings, or public registration routes.
- No public links to the administrator portal appear anywhere in the website navigation, footer, or chat workspace.
- The administrator portal is served strictly at `/khuljasimsim`, and every admin API endpoint verifies a dedicated backend-signed `Authorization: Bearer` admin token (`requireAdmin`). Hiding the URL alone is never relied upon for security: direct navigation to `/khuljasimsim` always requires backend-verified authentication.
- Creator attribution (`@moscow_bunny`) is strictly informational and holds **zero** automatic administrative privileges.
- Administrators **cannot** decrypt end-to-end encrypted (`ECDH P-256 + AES-256-GCM`) messages or attachments. Admins can only view report metadata and decrypted evidence **voluntarily submitted** by the reporting user.

## Method 1: Environment Variable Secret (Recommended for Production)
1. Set `ADMIN_PASSCODE` in your server deployment Secrets / Environment panel (and optionally `ADMIN_EMAIL` if overriding the authorized default `meerweb@gmail.com`).
2. Restart the server so the backend reads the configured deployment secret.
3. Navigate directly to `/khuljasimsim` and sign in with the authorized administrator email and passcode.

## Method 2: First-Run Admin Setup (Preview & Initial Deployment)
1. If `ADMIN_PASSCODE` is not set in the server environment and no administrator passcode has been initialized yet, navigate directly to `/khuljasimsim`.
2. Enter the authorized administrator email and choose an administrator passcode in the first-run setup form.
3. The backend verifies the authorized email, hashes the passcode with `crypto.scrypt` + a 16-byte random salt, stores it in `admin_credentials`, issues a persistent `HttpOnly` admin session cookie + backend-signed token, and permanently locks the first-run setup endpoint (`403 Forbidden` on subsequent attempts).

## Supabase Direct SQL Assignment
When managing an external Supabase project via Edge Functions, assign or verify admin accounts strictly through the Supabase SQL Editor (service-role context) and never expose service-role keys or passcodes in client code.
