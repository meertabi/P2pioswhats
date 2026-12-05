-- ==============================================================================
-- p2p chats - Additive Migration: Permanent Account Sync & Reactions
-- Safe for existing production Supabase databases (NO DROP/TRUNCATE/DELETE).
-- ==============================================================================

-- 1. Additive authentication & badge columns on profiles for full backend sync
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS password_hash TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS verification_badge TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS badge_updated_at TIMESTAMPTZ;

-- 2. Additive persistent device session columns on user_devices
ALTER TABLE public.user_devices
  ADD COLUMN IF NOT EXISTS session_token_hash TEXT,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

-- 3. Additive platform_settings timestamp column if missing
ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 4. Additive table for per-message emoji reactions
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

ALTER TABLE public.message_reactions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'message_reactions' AND policyname = 'message_reactions_member_all'
  ) THEN
    CREATE POLICY "message_reactions_member_all" ON public.message_reactions
      FOR ALL TO authenticated
      USING (public.is_conversation_member(conversation_id))
      WITH CHECK (public.is_conversation_member(conversation_id) AND user_id = public.current_profile_id());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'message_reactions'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.message_reactions;
  END IF;
END $$;

-- 5. Additive admin_credentials table (persists admin setup across restarts)
CREATE TABLE IF NOT EXISTS public.admin_credentials (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  admin_email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.admin_credentials ENABLE ROW LEVEL SECURITY;
