-- ==============================================================================
-- p2p chats - Complete Supabase PostgreSQL Schema (Free Plan Compatible)
-- Tables (13 required + platform_settings):
--   1. profiles
--   2. conversations
--   3. conversation_members
--   4. messages
--   5. attachments
--   6. user_settings
--   7. blocked_users
--   8. pinned_chats
--   9. user_reports
--  10. user_invites
--  11. encryption_public_keys
--  12. user_devices
--  13. admin_roles
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. PROFILES
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_uid UUID UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  username_lower TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  user_code TEXT NOT NULL UNIQUE,
  bio TEXT NOT NULL DEFAULT 'Hey there! I am using p2p chats.',
  avatar_url TEXT,
  contact_email TEXT,
  account_status TEXT NOT NULL DEFAULT 'active' CHECK (account_status IN ('active', 'suspended', 'banned')),
  is_private BOOLEAN NOT NULL DEFAULT FALSE,
  is_premium BOOLEAN NOT NULL DEFAULT FALSE,
  premium_updated_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT username_format CHECK (username ~ '^[a-zA-Z0-9_]{4,32}$')
);

CREATE INDEX IF NOT EXISTS idx_profiles_username_lower ON public.profiles(username_lower);
CREATE INDEX IF NOT EXISTS idx_profiles_user_code ON public.profiles(user_code);

-- 2. CONVERSATIONS (Strictly 1-to-1 only; no group chats)
CREATE TABLE IF NOT EXISTS public.conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_pair_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. CONVERSATION_MEMBERS (Max 2 members per 1-to-1 conversation)
CREATE TABLE IF NOT EXISTS public.conversation_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_read_at TIMESTAMPTZ,
  UNIQUE(conversation_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_conv_members_user ON public.conversation_members(user_id);
CREATE INDEX IF NOT EXISTS idx_conv_members_conv ON public.conversation_members(conversation_id);

-- 4. MESSAGES (Stores E2EE ciphertext only — server & admins cannot decrypt)
CREATE TABLE IF NOT EXISTS public.messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  sender_public_key TEXT NOT NULL,
  encryption_version TEXT NOT NULL DEFAULT 'ECDH-P256-AES-256-GCM-v1',
  message_type TEXT NOT NULL DEFAULT 'text' CHECK (message_type IN ('text', 'file')),
  reply_to_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  edited_at TIMESTAMPTZ,
  deleted_for_everyone BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_by_users UUID[] NOT NULL DEFAULT '{}',
  delivered_at TIMESTAMPTZ,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON public.messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_sender ON public.messages(sender_id);

-- 5. ATTACHMENTS (Encrypted binary storage reference + encrypted metadata)
CREATE TABLE IF NOT EXISTS public.attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  uploader_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  storage_path TEXT NOT NULL,
  encrypted_meta TEXT NOT NULL,
  encrypted_meta_iv TEXT NOT NULL,
  mime_category TEXT NOT NULL CHECK (mime_category IN ('image', 'document')),
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0),
  sha256_ciphertext TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_attachments_conv ON public.attachments(conversation_id);
CREATE INDEX IF NOT EXISTS idx_attachments_uploader ON public.attachments(uploader_id);

-- 6. USER_SETTINGS
CREATE TABLE IF NOT EXISTS public.user_settings (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark')),
  photo_visibility TEXT NOT NULL DEFAULT 'everyone' CHECK (photo_visibility IN ('everyone', 'nobody')),
  show_last_seen BOOLEAN NOT NULL DEFAULT TRUE,
  show_online_status BOOLEAN NOT NULL DEFAULT TRUE,
  show_read_receipts BOOLEAN NOT NULL DEFAULT TRUE,
  private_account BOOLEAN NOT NULL DEFAULT FALSE,
  encrypted_key_backup TEXT,
  key_backup_salt TEXT,
  key_backup_iv TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. BLOCKED_USERS
CREATE TABLE IF NOT EXISTS public.blocked_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  blocker_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  blocked_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

CREATE INDEX IF NOT EXISTS idx_blocked_pair ON public.blocked_users(blocker_id, blocked_id);

-- 8. PINNED_CHATS
CREATE TABLE IF NOT EXISTS public.pinned_chats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  pinned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, conversation_id)
);

-- 9. USER_REPORTS (Voluntary decrypted evidence only when reporter chooses to attach it)
CREATE TABLE IF NOT EXISTS public.user_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reported_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  voluntary_evidence_text TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
  admin_notes TEXT NOT NULL DEFAULT '',
  reviewed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. USER_INVITES
CREATE TABLE IF NOT EXISTS public.user_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  invite_token TEXT NOT NULL UNIQUE,
  uses_count INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11. ENCRYPTION_PUBLIC_KEYS
CREATE TABLE IF NOT EXISTS public.encryption_public_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  public_key_jwk JSONB NOT NULL,
  fingerprint TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  rotated_at TIMESTAMPTZ
);

-- 12. USER_DEVICES
CREATE TABLE IF NOT EXISTS public.user_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  device_label TEXT NOT NULL,
  user_agent TEXT NOT NULL,
  last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13. ADMIN_ROLES (Backend-only assignment; never self-service)
CREATE TABLE IF NOT EXISTS public.admin_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'super_admin')),
  granted_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- PLATFORM_SETTINGS
CREATE TABLE IF NOT EXISTS public.platform_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.resumable_uploads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  uploader_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  original_ext TEXT NOT NULL,
  mime_category TEXT NOT NULL CHECK (mime_category IN ('image', 'document')),
  expected_encrypted_size BIGINT NOT NULL,
  uploaded_bytes BIGINT NOT NULL DEFAULT 0,
  chunk_size INTEGER NOT NULL,
  total_chunks INTEGER NOT NULL,
  next_chunk_index INTEGER NOT NULL DEFAULT 0,
  temp_filename TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  sender_public_key TEXT NOT NULL,
  encrypted_meta TEXT NOT NULL,
  encrypted_meta_iv TEXT NOT NULL,
  reply_to_id UUID,
  client_message_id TEXT,
  status TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'completed', 'cancelled', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_resumable_uploads_user ON public.resumable_uploads(uploader_id, status);

CREATE TABLE IF NOT EXISTS public.storage_errors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  username TEXT,
  conversation_id UUID,
  error_code TEXT NOT NULL,
  error_message TEXT NOT NULL,
  file_name TEXT,
  attempted_bytes BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_storage_errors_created ON public.storage_errors(created_at DESC);

-- Private Supabase Storage Bucket for encrypted attachments (Free Plan caps at 50 MB / 1 GB; Pro/Object Storage higher)
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('encrypted-attachments', 'encrypted-attachments', FALSE, 52428800)
ON CONFLICT (id) DO NOTHING;

-- Enable Supabase Realtime for 1-to-1 messaging (with full row payloads on UPDATE/DELETE)
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS verification_badge TEXT NOT NULL DEFAULT 'none' CHECK (verification_badge IN ('none', 'green', 'gold'));
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS badge_updated_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.message_reactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(message_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_reactions_conv_msg ON public.message_reactions(conversation_id, message_id);
ALTER TABLE public.message_reactions REPLICA IDENTITY FULL;

ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS client_message_id TEXT;
CREATE INDEX IF NOT EXISTS idx_messages_conv_created_desc ON public.messages(conversation_id, created_at DESC);
ALTER TABLE public.messages REPLICA IDENTITY FULL;
ALTER TABLE public.attachments REPLICA IDENTITY FULL;

ALTER PUBLICATION supabase_realtime ADD TABLE public.messages;
ALTER PUBLICATION supabase_realtime ADD TABLE public.conversation_members;
ALTER PUBLICATION supabase_realtime ADD TABLE public.message_reactions;
