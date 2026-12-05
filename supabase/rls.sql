-- ==============================================================================
-- p2p chats - Supabase Row Level Security (RLS) Policies
-- Enforces:
--   - 1-to-1 conversation membership isolation
--   - Block enforcement (blocked users cannot start chats or send messages)
--   - Privacy settings (profile photo visibility, private accounts)
--   - Admin isolation (admins CANNOT read E2EE messages or attachments)
--   - Backend-only admin role management
-- ==============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blocked_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pinned_chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.encryption_public_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_roles ENABLE ROW LEVEL SECURITY;

-- Helper: resolve current profile ID from auth.uid()
CREATE OR REPLACE FUNCTION public.current_profile_id()
RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT id FROM public.profiles WHERE auth_uid = auth.uid() LIMIT 1;
$$;

-- Helper: check if caller is an authorized admin
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_roles
    WHERE user_id = public.current_profile_id()
  );
$$;

-- Helper: check if either user has blocked the other
CREATE OR REPLACE FUNCTION public.is_blocked_between(user_a UUID, user_b UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.blocked_users
    WHERE (blocker_id = user_a AND blocked_id = user_b)
       OR (blocker_id = user_b AND blocked_id = user_a)
  );
$$;

-- Helper: check conversation membership
CREATE OR REPLACE FUNCTION public.is_conversation_member(conv_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.conversation_members
    WHERE conversation_id = conv_id AND user_id = public.current_profile_id()
  );
$$;

-- 1. PROFILES
CREATE POLICY "profiles_select_authenticated" ON public.profiles
  FOR SELECT TO authenticated
  USING (
    id = public.current_profile_id()
    OR public.is_admin()
    OR (account_status = 'active' AND NOT public.is_blocked_between(id, public.current_profile_id()))
  );

CREATE POLICY "profiles_update_own" ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = public.current_profile_id())
  WITH CHECK (id = public.current_profile_id());

-- 2. CONVERSATIONS
CREATE POLICY "conversations_select_member" ON public.conversations
  FOR SELECT TO authenticated
  USING (public.is_conversation_member(id));

-- 3. CONVERSATION_MEMBERS
CREATE POLICY "conv_members_select_member" ON public.conversation_members
  FOR SELECT TO authenticated
  USING (public.is_conversation_member(conversation_id));

-- 4. MESSAGES (Strictly conversation participants ONLY — Admins have NO SELECT policy)
CREATE POLICY "messages_select_participant" ON public.messages
  FOR SELECT TO authenticated
  USING (public.is_conversation_member(conversation_id));

CREATE POLICY "messages_insert_participant_not_blocked" ON public.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    sender_id = public.current_profile_id()
    AND public.is_conversation_member(conversation_id)
    AND NOT EXISTS (
      SELECT 1 FROM public.conversation_members cm
      WHERE cm.conversation_id = messages.conversation_id
        AND cm.user_id <> public.current_profile_id()
        AND public.is_blocked_between(cm.user_id, public.current_profile_id())
    )
  );

CREATE POLICY "messages_update_sender_or_read" ON public.messages
  FOR UPDATE TO authenticated
  USING (public.is_conversation_member(conversation_id))
  WITH CHECK (public.is_conversation_member(conversation_id));

-- 5. ATTACHMENTS (Strictly conversation participants ONLY — Admins have NO access)
CREATE POLICY "attachments_select_participant" ON public.attachments
  FOR SELECT TO authenticated
  USING (public.is_conversation_member(conversation_id));

CREATE POLICY "attachments_insert_participant" ON public.attachments
  FOR INSERT TO authenticated
  WITH CHECK (
    uploader_id = public.current_profile_id()
    AND public.is_conversation_member(conversation_id)
  );

CREATE POLICY "attachments_delete_participant" ON public.attachments
  FOR DELETE TO authenticated
  USING (public.is_conversation_member(conversation_id));

-- 6. USER_SETTINGS
CREATE POLICY "settings_own_all" ON public.user_settings
  FOR ALL TO authenticated
  USING (user_id = public.current_profile_id())
  WITH CHECK (user_id = public.current_profile_id());

-- 7. BLOCKED_USERS
CREATE POLICY "blocked_own_all" ON public.blocked_users
  FOR ALL TO authenticated
  USING (blocker_id = public.current_profile_id())
  WITH CHECK (blocker_id = public.current_profile_id());

-- 8. PINNED_CHATS
CREATE POLICY "pinned_own_all" ON public.pinned_chats
  FOR ALL TO authenticated
  USING (user_id = public.current_profile_id())
  WITH CHECK (user_id = public.current_profile_id());

-- 9. USER_REPORTS (Reporters see own reports; Admins can review reports)
CREATE POLICY "reports_insert_own" ON public.user_reports
  FOR INSERT TO authenticated
  WITH CHECK (reporter_id = public.current_profile_id());

CREATE POLICY "reports_select_own_or_admin" ON public.user_reports
  FOR SELECT TO authenticated
  USING (reporter_id = public.current_profile_id() OR public.is_admin());

CREATE POLICY "reports_update_admin" ON public.user_reports
  FOR UPDATE TO authenticated
  USING (public.is_admin());

-- 10. USER_INVITES
CREATE POLICY "invites_select_active" ON public.user_invites
  FOR SELECT TO authenticated
  USING (is_active = TRUE OR user_id = public.current_profile_id());

CREATE POLICY "invites_manage_own" ON public.user_invites
  FOR ALL TO authenticated
  USING (user_id = public.current_profile_id())
  WITH CHECK (user_id = public.current_profile_id());

-- 11. ENCRYPTION_PUBLIC_KEYS (Public keys readable by authenticated peers; writable only by owner)
CREATE POLICY "pubkeys_select_auth" ON public.encryption_public_keys
  FOR SELECT TO authenticated
  USING (TRUE);

CREATE POLICY "pubkeys_upsert_own" ON public.encryption_public_keys
  FOR ALL TO authenticated
  USING (user_id = public.current_profile_id())
  WITH CHECK (user_id = public.current_profile_id());

-- 12. USER_DEVICES
CREATE POLICY "devices_own_all" ON public.user_devices
  FOR ALL TO authenticated
  USING (user_id = public.current_profile_id())
  WITH CHECK (user_id = public.current_profile_id());

-- 13. ADMIN_ROLES (Read own role only; modifications exclusively via service_role backend)
CREATE POLICY "admin_roles_read_own" ON public.admin_roles
  FOR SELECT TO authenticated
  USING (user_id = public.current_profile_id());

-- 14. PLATFORM_SETTINGS, RESUMABLE_UPLOADS & STORAGE_ERRORS
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.resumable_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_errors ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_settings_read_public" ON public.platform_settings
  FOR SELECT TO authenticated, anon
  USING (TRUE);

CREATE POLICY "platform_settings_write_admin" ON public.platform_settings
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "resumable_uploads_own_all" ON public.resumable_uploads
  FOR ALL TO authenticated
  USING (uploader_id = public.current_profile_id())
  WITH CHECK (uploader_id = public.current_profile_id());

CREATE POLICY "storage_errors_admin_read" ON public.storage_errors
  FOR SELECT TO authenticated
  USING (public.is_admin());

-- 15. MESSAGE_REACTIONS (Strictly conversation participants ONLY)
ALTER TABLE public.message_reactions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "reactions_select_participant" ON public.message_reactions
  FOR SELECT TO authenticated
  USING (public.is_conversation_member(conversation_id));

CREATE POLICY "reactions_manage_own" ON public.message_reactions
  FOR ALL TO authenticated
  USING (
    user_id = public.current_profile_id()
    AND public.is_conversation_member(conversation_id)
  )
  WITH CHECK (
    user_id = public.current_profile_id()
    AND public.is_conversation_member(conversation_id)
  );
