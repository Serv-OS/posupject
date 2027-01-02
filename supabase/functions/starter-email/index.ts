// Tells someone their new starter form is waiting, or needs a change, with a
// link to My pay. It goes out of the shared support mailbox, which the whole
// team can read, so it never carries pay, answers, or what needs changing.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendInvoiceEmail } from "../_shared/invoiceEmail.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const auth = req.headers.get("Authorization")?.replace("Bearer ", "");
  const { data: { user } } = auth ? await admin.auth.getUser(auth) : { data: { user: null } };
  if (!user) return json({ error: "Please log in again." }, 401);
  const { data: me } = await admin.from("profiles").select("role, pay_access").eq("id", user.id).maybeSingle();
  if (!(me?.role === "owner" || (me?.role === "editor" && me?.pay_access))) return json({ error: "Only people the owner has chosen can send this." }, 403);

  try {
    const { id } = await req.json();
    const { data: o } = await admin.from("wf_onboarding").select("id, user_id, status, meta").eq("id", id).maybeSingle();
    if (!o || o.status !== "inProgress") return json({ error: "This form is not open." }, 422);
    const { data: p } = await admin.from("profiles").select("display_name, email").eq("id", o.user_id).maybeSingle();
    if (!p?.email) return json({ error: "They have no email address." }, 422);
    const link = `${(Deno.env.get("APP_URL") || "https://crm.serv-os.app").replace(/\/$/, "")}/#my_pay`;
    const again = !!(o.meta?.note || o.meta?.submittedAt);
    const html = `<div style="font-family:Arial,sans-serif;font-size:16px;color:#222;max-width:560px;line-height:1.5">
<p>Hi ${esc(String(p.display_name || "").split(" ")[0] || "there")},</p>
<p>${again ? "Your new starter form needs a small change. Open it to see what." : "Please fill in your new starter form, so we can pay you properly. It takes a few minutes, and your answers are saved as you go."}</p>
${again ? "" : `<p>Have these ready: your National Insurance number, your bank details, and your passport, or your share code if you are not British or Irish.</p>`}
<p style="margin:24px 0"><a href="${esc(link)}" style="background:#15C26A;color:#0b1f14;padding:13px 22px;border-radius:10px;text-decoration:none;font-weight:bold">Open my form</a></p>
<p style="color:#666;font-size:14px">Log in as normal to see it. Only you and the people who run payroll can. Please do not send your bank details or ID by email.</p></div>`;
    await sendInvoiceEmail(admin, p.email, again ? "Your new starter form needs a change" : "Your new starter form", html);
    await admin.from("wf_onboarding").update({ sent_at: new Date().toISOString() }).eq("id", o.id);
    return json({ ok: true });
  } catch (e) {
    return json({ error: (e as Error).message || "The email could not be sent." }, 500);
  }
});
