// Every 2 minutes, while something is waiting: ask HMRC if it has an answer.
// Open to the timer, so it takes nothing in and gives nothing away.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { checkMessage } from "../_shared/hmrcCheck.ts";

serve(async () => {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const ago = new Date(Date.now() - 50000).toISOString();
  const { data } = await admin.from("hmrc_messages").select("*").in("status", ["sending", "waiting"]).lt("sent_at", ago).or(`asked_at.is.null,asked_at.lt.${ago}`).order("asked_at", { nullsFirst: true }).limit(5);
  for (const m of data || []) { try { await checkMessage(admin, m, true); } catch (e) { console.error("hmrc-check", m.id, (e as Error).message); } }
  return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
});
