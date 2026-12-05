-- ==============================================================================
-- p2p chats - Additive Migration: Premium Storage, Resumable Uploads, Admin Controls
-- Safe for existing production Supabase databases (NO DROP/TRUNCATE/DELETE).
-- ==============================================================================

-- 1. Additive Premium user status columns on profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_premium BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS premium_updated_at TIMESTAMPTZ;

-- 2. Index for per-user storage quota aggregation
CREATE INDEX IF NOT EXISTS idx_attachments_uploader ON public.attachments(uploader_id);

-- 3. Expand attachments file_size_bytes check safely to allow configurable Free (10 MB)
--    and Premium (up to 5 GB where bucket plan supports it) without dropping data
ALTER TABLE public.attachments
  DROP CONSTRAINT IF EXISTS attachments_file_size_bytes_check;
ALTER TABLE public.attachments
  ADD CONSTRAINT attachments_file_size_bytes_check CHECK (file_size_bytes > 0);
ALTER TABLE public.attachments
  ALTER COLUMN file_size_bytes TYPE BIGINT;

-- 4. Additive table for resumable chunked uploads tracking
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

-- 5. Additive table for upload failures & storage error audit logs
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

-- 6. RLS for new additive tables & platform_settings
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.resumable_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_errors ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'platform_settings' AND policyname = 'platform_settings_read_public'
  ) THEN
    CREATE POLICY "platform_settings_read_public" ON public.platform_settings
      FOR SELECT TO authenticated, anon
      USING (TRUE);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'platform_settings' AND policyname = 'platform_settings_write_admin'
  ) THEN
    CREATE POLICY "platform_settings_write_admin" ON public.platform_settings
      FOR ALL TO authenticated
      USING (public.is_admin())
      WITH CHECK (public.is_admin());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'resumable_uploads' AND policyname = 'resumable_uploads_own_all'
  ) THEN
    CREATE POLICY "resumable_uploads_own_all" ON public.resumable_uploads
      FOR ALL TO authenticated
      USING (uploader_id = public.current_profile_id())
      WITH CHECK (uploader_id = public.current_profile_id());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'storage_errors' AND policyname = 'storage_errors_admin_read'
  ) THEN
    CREATE POLICY "storage_errors_admin_read" ON public.storage_errors
      FOR SELECT TO authenticated
      USING (public.is_admin());
  END IF;
END $$;

-- 7. Additive default platform_settings (never overwrites existing values)
INSERT INTO public.platform_settings (key, value) VALUES
  ('registration_enabled', 'true'),
  ('messaging_enabled', 'true'),
  ('attachments_enabled', 'true'),
  ('image_uploads_enabled', 'true'),
  ('document_uploads_enabled', 'true'),
  ('premium_storage_enabled', 'true'),
  ('premium_privileges_enabled', 'true'),
  ('read_receipts_enabled', 'true'),
  ('typing_indicators_enabled', 'true'),
  ('online_status_enabled', 'true'),
  ('last_seen_enabled', 'true'),
  ('profile_photo_uploads_enabled', 'true'),
  ('user_search_enabled', 'true'),
  ('invite_links_enabled', 'true'),
  ('message_editing_enabled', 'true'),
  ('message_deletion_enabled', 'true'),
  ('delete_for_everyone_enabled', 'true'),
  ('user_reports_enabled', 'true'),
  ('user_blocking_enabled', 'true'),
  ('maintenance_mode', 'false'),
  ('pwa_install_enabled', 'true'),
  ('free_storage_quota_mb', '900'),
  ('free_max_file_size_mb', '10'),
  ('premium_max_file_size_mb', '5120'),
  ('max_avatar_size_mb', '2'),
  ('platform_storage_cap_mb', '0'),
  ('maintenance_banner', '')
ON CONFLICT (key) DO NOTHING;
