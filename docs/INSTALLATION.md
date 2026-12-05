# p2p chats — Installation Guide

## Prerequisites (Strictly Free Services)
- Node.js v20+ (v22 recommended)
- A free [Supabase](https://supabase.com) account (Free Plan: 500 MB database, 1 GB file storage, 200 concurrent Realtime connections)

## 1. Install Dependencies
```bash
npm install
```

## 2. Configure Environment Variables
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```

### Where to obtain your free Supabase credentials:
1. Log in to [https://supabase.com/dashboard](https://supabase.com/dashboard) and create a new **Free** project.
2. Open **Project Settings -> API**.
3. Copy **Project URL** -> paste into `VITE_SUPABASE_URL=` in `.env`.
4. Copy **anon / public key** -> paste into `VITE_SUPABASE_ANON_KEY=` in `.env`.
5. Copy **service_role key** -> paste into `SUPABASE_SERVICE_ROLE_KEY=` in `.env` (keep strictly server-side; never prefix with `VITE_`).

## 3. Apply the Supabase Database Schema & RLS Policies
1. Open the **SQL Editor** in your Supabase Dashboard.
2. Run the entire contents of `supabase/schema.sql`.
3. Run the entire contents of `supabase/rls.sql`.

## 4. Run Locally
```bash
npm run dev
```
The app and WebSocket server start together on `http://localhost:3000`.
When Supabase credentials are not yet supplied in `.env`, p2p chats automatically operates using its local embedded SQLite + WebSocket server so you can test every feature immediately.
