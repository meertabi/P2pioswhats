// Supabase Edge Function (Free Plan compatible) - Backend-Only Admin Moderation
// Deploy with: supabase functions deploy admin-action

import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

serve(async (req) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405 });
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
  }

  const supabaseUser = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_ANON_KEY") ?? "",
    { global: { headers: { Authorization: authHeader } } }
  );

  const { data: { user } } = await supabaseUser.auth.getUser();
  if (!user) {
    return new Response(JSON.stringify({ error: "Invalid session" }), { status: 401 });
  }

  const supabaseAdmin = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
  );

  const { data: profile } = await supabaseAdmin
    .from("profiles")
    .select("id")
    .eq("auth_uid", user.id)
    .single();

  const { data: role } = await supabaseAdmin
    .from("admin_roles")
    .select("role")
    .eq("user_id", profile?.id)
    .maybeSingle();

  if (!role) {
    return new Response(JSON.stringify({ error: "Forbidden: Admin privileges required" }), { status: 403 });
  }

  const { targetUserId, action } = await req.json();
  const statusMap: Record<string, string> = {
    ban: "banned",
    suspend: "suspended",
    activate: "active",
  };

  if (!targetUserId || !statusMap[action]) {
    return new Response(JSON.stringify({ error: "Invalid moderation action" }), { status: 400 });
  }

  const { error } = await supabaseAdmin
    .from("profiles")
    .update({ account_status: statusMap[action], updated_at: new Date().toISOString() })
    .eq("id", targetUserId);

  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 400 });
  }

  return new Response(JSON.stringify({ ok: true, status: statusMap[action] }), {
    headers: { "Content-Type": "application/json" },
  });
});
