-- ==============================================================================
-- p2p chats - Non-Destructive Migration (Preserves all existing accounts & chats)
-- Run safely in Supabase SQL Editor on existing deployments.
-- ==============================================================================

-- 1. Add optional client-side deduplication ID & fast descending pagination index
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS client_message_id TEXT;

CREATE INDEX IF NOT EXISTS idx_messages_conv_created_desc
  ON public.messages(conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_messages_client_dedup
  ON public.messages(conversation_id, sender_id, client_message_id)
  WHERE client_message_id IS NOT NULL;

-- 2. Enable full row payloads for Supabase Realtime UPDATE/DELETE synchronization
ALTER TABLE public.messages REPLICA IDENTITY FULL;
ALTER TABLE public.attachments REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.messages;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'conversation_members'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.conversation_members;
  END IF;
END $$;

-- 3. Ensure Telegram-style 1-to-1 Delete for Everyone can remove associated attachments
--    Strictly restricted to participants of that 1-to-1 conversation (Admins still blocked).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'attachments' AND policyname = 'attachments_delete_participant'
  ) THEN
    CREATE POLICY "attachments_delete_participant" ON public.attachments
      FOR DELETE TO authenticated
      USING (public.is_conversation_member(conversation_id));
  END IF;
END $$;
