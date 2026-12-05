# p2p chats — Free Deployment Guide

This guide deploys **p2p chats** using 100% free-tier infrastructure without requiring a paid custom domain or paid plugins.

## Backend & Database (Supabase Free Plan)
1. Provision your free project at [https://supabase.com/dashboard](https://supabase.com/dashboard).
2. Execute `supabase/schema.sql` and `supabase/rls.sql` in the SQL Editor (or run `supabase/migrations/20261123_realtime_and_delete.sql` when upgrading an existing deployment without losing data).
3. Optional Edge Functions (Free Plan includes 500,000 invocations/month):
   ```bash
   npx supabase login
   npx supabase link --project-ref YOUR_PROJECT_REF
   npx supabase functions deploy rate-limit-auth
   npx supabase functions deploy admin-action
   ```

## Full-Stack Hosting (Free Tiers)
You can deploy the Express + WebSocket + Vite build to any free Node.js host (such as Render Free Web Service, Railway Trial/Hobby, or Koyeb Free Tier) or build the static bundle for Cloudflare Pages / Vercel Free Tier when running directly against Supabase Realtime:

```bash
npm run build
npm start
```

### Environment Variables on Your Host
Set these in your hosting provider's Secrets / Environment panel:
- `PORT=3000`
- `NODE_ENV=production`
- `SESSION_SECRET=<64-char random hex string>`
- `ADMIN_PASSCODE=<strong administrator passcode>`
- `ADMIN_EMAIL=<optional override; defaults to authorized admin email>`
- `VITE_SUPABASE_URL=<your Supabase URL>`
- `VITE_SUPABASE_ANON_KEY=<your Supabase anon key>`
- `SUPABASE_SERVICE_ROLE_KEY=<your Supabase service_role key>`

## Free-Tier Limits & Quotas
- Supabase Free Plan provides 500 MB PostgreSQL storage, 1 GB encrypted file storage, and up to 200 concurrent Realtime connections.
- File uploads are capped at 5 MB per encrypted attachment to preserve free-tier storage capacity.
