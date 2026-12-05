// Supabase Edge Function (Free Plan compatible) - Auth & Username Validation
// Deploy with: supabase functions deploy rate-limit-auth

import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const USERNAME_RE = /^[a-zA-Z0-9_]{4,32}$/;

serve(async (req) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405 });
  }

  try {
    const { username, password } = await req.json();
    if (typeof username !== "string" || !USERNAME_RE.test(username)) {
      return new Response(JSON.stringify({ error: "Invalid username format" }), { status: 400 });
    }
    if (typeof password !== "string" || password.length < 8) {
      return new Response(JSON.stringify({ error: "Password does not meet complexity policy" }), { status: 400 });
    }

    const supabaseAdmin = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
    );

    const { data: existing } = await supabaseAdmin
      .from("profiles")
      .select("id")
      .eq("username_lower", username.toLowerCase())
      .maybeSingle();

    if (existing) {
      return new Response(JSON.stringify({ available: false }), { status: 409 });
    }

    return new Response(JSON.stringify({ available: true }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: "Bad request" }), { status: 400 });
  }
});
