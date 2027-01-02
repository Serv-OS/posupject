// Tells staff their payslip is ready, by email, with a link to My pay.
// The email goes out of the shared support mailbox, which the whole team can
// read, so it never carries pay, a payslip, or anything worked out from one.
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
  if (!(me?.role === "owner" || (me?.role === "editor" && me?.pay_access))) return json({ error: "Only people the owner has chosen can send payslips." }, 403);

  try {
    const { run_id, user_ids } = await req.json();
    const { data: run } = await admin.from("payroll_runs").select("id, status, payday, period_end").eq("id", run_id).maybeSingle();
    if (!run || run.status !== "approved") return json({ error: "Approve the month first." }, 422);
    let q = admin.from("payroll_slips").select("id, user_id").eq("run_id", run.id);
    if (Array.isArray(user_ids) && user_ids.length) q = q.in("user_id", user_ids);
    const { data: slips, error } = await q;
    if (error) throw new Error(error.message);
    const { data: people } = await admin.from("profiles").select("id, display_name, email").in("id", (slips || []).map((s: { user_id: string }) => s.user_id));
    const month = new Date(`${run.period_end}T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
    const payday = new Date(`${run.payday}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
    const link = `${(Deno.env.get("APP_URL") || "https://crm.serv-os.app").replace(/\/$/, "")}/#my_pay`;
    const sent: string[] = [], failed: string[] = [];
    for (const s of slips || []) {
      const p = (people || []).find((x: { id: string }) => x.id === s.user_id);
      const name = p?.display_name || "Someone";
      if (!p?.email) { failed.push(`${name} has no email address`); continue; }
      const html = `<div style="font-family:Arial,sans-serif;font-size:16px;color:#222;max-width:560px;line-height:1.5">
<p>Hi ${esc(name)},</p>
<p>Your payslip for <b>${esc(month)}</b> is ready. Payday is ${esc(payday)}.</p>
<p style="margin:24px 0"><a href="${esc(link)}" style="background:#15C26A;color:#0b1f14;padding:13px 22px;border-radius:10px;text-decoration:none;font-weight:bold">Open my payslip</a></p>
<p style="color:#666;font-size:14px">Log in as normal to see it. Only you and the people who run payroll can. If something looks wrong, tell them before payday.</p></div>`;
      try {
        await sendInvoiceEmail(admin, p.email, `Your payslip for ${month} is ready`, html);
        await admin.from("payroll_slips").update({ sent_at: new Date().toISOString() }).eq("id", s.id);
        sent.push(name);
      } catch (e) { failed.push(`${name}: ${(e as Error).message}`); }
    }
    if (sent.length) await admin.from("payroll_log").insert({ actor_id: user.id, what: `Sent ${sent.length === 1 ? "a payslip" : `${sent.length} payslips`} for ${month}` });
    return json({ ok: true, sent, failed });
  } catch (e) {
    return json({ error: (e as Error).message || "The payslips could not be sent." }, 500);
  }
});
