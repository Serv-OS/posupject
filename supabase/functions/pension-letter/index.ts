// Emails one person the pension letter the law says they must get, and keeps the
// words that were sent. The letter itself is in the email: a link alone is not
// enough by law. It goes out of the shared support mailbox, which the whole team
// can read, so it has the rates in it and never anyone's pay.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendInvoiceEmail } from "../_shared/invoiceEmail.ts";
import { delayChoices, letterHtml, pensionLetter } from "../_shared/pension.js";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const auth = req.headers.get("Authorization")?.replace("Bearer ", "");
  const { data: { user } } = auth ? await admin.auth.getUser(auth) : { data: { user: null } };
  if (!user) return json({ error: "Please log in again." }, 401);
  const { data: me } = await admin.from("profiles").select("role, pay_access").eq("id", user.id).maybeSingle();
  if (!(me?.role === "owner" || (me?.role === "editor" && me?.pay_access))) return json({ error: "Only people the owner has chosen can send this." }, 403);

  // deno-lint-ignore no-explicit-any
  const read = async (q: any) => { const { data, error } = await q; if (error) throw new Error(error.message); return data; };
  try {
    const { user_id, letter, until } = await req.json();
    if (!["joined", "can_ask", "delayed"].includes(letter)) return json({ error: "That letter is not one we send." }, 422);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
    const person = await read(admin.from("payroll_people").select("user_id, legal_name, first_names, pay_from, director").eq("user_id", user_id).maybeSingle());
    const profile = await read(admin.from("profiles").select("display_name, email").eq("id", user_id).maybeSingle());
    const employer = await read(admin.from("payroll_employer").select("legal_name").eq("company", "UK").maybeSingle());
    if (!person) return json({ error: "They are not on the payroll." }, 422);
    if (!profile?.email) return json({ error: "They have no email address." }, 422);
    const [last] = await read(admin.rpc("pension_last_join", { p_user: user_id }));
    const events = await read(admin.from("pension_events").select("kind, detail").eq("user_id", user_id));
    let type = "AE";
    if (letter === "joined") {
      if (!last) return json({ error: "They are not in the pension yet. Approve the month first." }, 422);
      const slips = await read(admin.from("payroll_slips").select("detail").eq("user_id", user_id));
      type = slips.map((s: { detail?: { pensionJoin?: { date: string; type: string } } }) => s.detail?.pensionJoin).find((j?: { date: string }) => j?.date === last.joined)?.type || "AE";
    } else if (last) return json({ error: "They have been in the pension already, so this letter does not fit." }, 422);
    if (letter === "delayed") {
      if (person.director || !person.pay_from) return json({ error: "There is nothing to put off for them." }, 422);
      const first = await read(admin.from("payroll_people").select("pay_from").eq("director", false).not("pay_from", "is", null).order("pay_from").limit(1).maybeSingle());
      const paid = await read(admin.from("payroll_slips").select("run:payroll_runs!inner(payday, status)").eq("user_id", user_id).eq("run.status", "approved"));
      const choices = delayChoices({ start: [person.pay_from, first?.pay_from].filter(Boolean).sort().pop(), today,
        lastPayday: paid.map((s: { run: { payday: string } }) => s.run.payday).sort().pop() || null,
        delayed: events.filter((e: { kind: string }) => e.kind === "delay").map((e: { detail: { until: string } }) => e.detail.until).sort().pop() || null });
      if (!choices.includes(until)) return json({ error: "They cannot be held off until that day. Load the page again and look first." }, 422);
    }

    const name = String(person.first_names || person.legal_name || profile.display_name || "").split(" ")[0] || "there";
    const l = pensionLetter({ kind: letter, name, company: employer?.legal_name || "SERVOS APP LIMITED", date: last?.joined, type, until, today });
    const detail = { letter, ...(letter === "joined" ? { join: last.joined } : {}), ...(letter === "delayed" ? { until } : {}), subject: l.subject, text: l.text, to: profile.email };
    // Kept first, so a letter can never go out with no copy. If it does not send, the copy goes too.
    const kept = await read(admin.from("pension_events").insert({ user_id, kind: letter === "delayed" ? "delay" : "letter", on_date: today, detail, by_id: user.id }).select("id").single());
    try { await sendInvoiceEmail(admin, profile.email, l.subject, letterHtml(l.blocks)); } catch (e) {
      await admin.from("pension_events").delete().eq("id", kept.id);
      throw e;
    }
    await admin.from("payroll_log").insert({ actor_id: user.id, about_id: user_id, what: `Sent the pension letter: ${l.subject.toLowerCase()}` });
    return json({ ok: true });
  } catch (e) {
    return json({ error: (e as Error).message || "The letter could not be sent." }, 500);
  }
});
