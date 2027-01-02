// Sends a payroll report to HMRC, and asks for the answer.
// The user ID and password are used for the one message and then gone: they are
// never stored, never logged and never sent back. What goes out is worked out
// again here from the approved payslips, and must match what was on the screen.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { RTI_YEARS, accountsRef, allowanceToTell, employerMissing, epsInner, exampleReport, fpsInner, makeBody, nvrInner, payReport, personMissing, reportWhat, splitPaye, taxMonthDates, ukToday } from "../_shared/rti.js";
import { submit, tidy } from "../_shared/hmrcPost.js";
import { checkMessage } from "../_shared/hmrcCheck.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const VERSION = "1.0";
class Say extends Error {}
// deno-lint-ignore no-explicit-any
const must = ({ data, error }: any) => { if (error) throw new Say(error.code === "23505" ? "This is already on its way to HMRC. Wait for the answer." : error.message); return data; };
// deno-lint-ignore no-explicit-any
const safe = (m: any) => { const { body: _b, reply: _r, ...rest } = m; return rest; };

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const auth = req.headers.get("Authorization")?.replace("Bearer ", "");
  const { data: { user } } = auth ? await admin.auth.getUser(auth) : { data: { user: null } };
  if (!user) return json({ error: "Please log in again." }, 401);
  const { data: me } = await admin.from("profiles").select("role, pay_access").eq("id", user.id).maybeSingle();
  if (!(me?.role === "owner" || (me?.role === "editor" && me?.pay_access))) return json({ error: "Only people the owner has chosen can send pay to HMRC." }, 403);
  const log = (what: string) => admin.from("payroll_log").insert({ actor_id: user.id, what });

  try {
    const q = await req.json();
    if (q.action === "ask") {
      const m = must(await admin.from("hmrc_messages").select("*").eq("id", q.id).maybeSingle());
      if (!m) throw new Say("That report was not found.");
      const due = !m.asked_at || Date.now() - Date.parse(m.asked_at) > Math.max(2, m.wait - 2) * 1000;
      return json({ message: safe(["sending", "waiting"].includes(m.status) && due ? await checkMessage(admin, m, false) : m) });
    }

    const { kind, mode } = q;
    if (!["fps", "eps", "nvr"].includes(kind) || !["live", "til", "ets", "other"].includes(mode)) throw new Say("That cannot be sent.");
    const today = ukToday();
    let employer = must(await admin.from("payroll_employer").select("*").eq("company", "UK").maybeSingle());
    // deno-lint-ignore no-explicit-any
    let inner = "", what: any = {}, run: any = null, messages: any[] = [], year = Number(q.tax_year), month: number | null = null, label = "";

    if (mode === "ets") {
      // HMRC's test service: a made up person, and the test PAYE reference HMRC gives with the test login.
      if (kind !== "fps") throw new Say("That cannot be sent.");
      employer = { ...employer, paye_reference: q.paye_reference, accounts_office_ref: accountsRef(q.accounts_office_ref) || "123PA00012345" };
      if (!splitPaye(employer.paye_reference)) throw new Say("The test PAYE reference should look like 123/AB456.");
      year = Math.max(...Object.keys(RTI_YEARS).map(Number));
      const x = exampleReport(year); month = x.run.tax_month; inner = fpsInner(employer, x.run, x.report, ""); label = "a made up report to the test service";
    } else {
      messages = must(await admin.from("hmrc_messages").select("id, kind, mode, run_id, tax_year, tax_month, status, what, sent_at").in("mode", ["live", "other"]).limit(1000));
      const people = must(await admin.from("payroll_people").select("*"));
      if (kind === "fps") {
        run = must(await admin.from("payroll_runs").select("*").eq("id", q.run_id).maybeSingle());
        if (run?.status !== "approved") throw new Say("Approve the month first.");
        if (mode === "other" && messages.some((m) => m.kind === "fps" && m.mode === "live" && m.run_id === run.id && ["sending", "waiting", "unsure"].includes(m.status))) throw new Say("This is already on its way to HMRC. Wait for the answer.");
        year = run.tax_year; month = run.tax_month;
        const runs = must(await admin.from("payroll_runs").select("id, tax_year, tax_month, payday").eq("company", run.company).eq("tax_year", year).eq("status", "approved"));
        const slips = must(await admin.from("payroll_slips").select("*").in("run_id", runs.map((r: { id: string }) => r.id)).limit(1000));
        if (slips.length >= 1000) throw new Say("There are too many payslips to send at once. Tell Claude.");
        // deno-lint-ignore no-explicit-any
        const of = new Map(runs.map((r: any) => [r.id, r]));
        // deno-lint-ignore no-explicit-any
        const report = payReport({ employer, run, people, messages, today, slips: slips.map((s: any) => ({ ...s, ...(({ tax_year, tax_month, payday }) => ({ tax_year, tax_month, payday }))(of.get(s.run_id) as any) })) });
        if (report.missing.length) throw new Say("Something is missing. Close this and look at the list again.");
        if (report.nothing) throw new Say("HMRC already has this month, and nothing has changed since.");
        if (!report.people.length) throw new Say("There is nobody in this month.");
        what = reportWhat(report); label = `pay for ${new Date(`${run.payday}T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })}`;
        if (mode !== "other") { const bad = employerMissing(employer); if (bad.length) throw new Say(bad[0]); inner = fpsInner(employer, run, report, q.late === "G" ? "G" : ""); }
      } else {
        const bad = employerMissing(employer); if (bad.length) throw new Say(bad[0]);
        if (!(RTI_YEARS as Record<number, unknown>)[year]) throw new Say("HMRC's format for that tax year is not loaded yet.");
        if (mode === "other") throw new Say("That cannot be sent.");
        if (kind === "eps" && q.tax_month) {
          month = Number(q.tax_month); const d = taxMonthDates(year, month);
          if (!(month >= 1 && month <= 12) || d.to >= today) throw new Say("That tax month has not ended yet.");
          const paid = must(await admin.from("payroll_runs").select("id").eq("tax_year", year).eq("tax_month", month));
          if (paid.length) throw new Say("There is a pay run for that month, so somebody was paid.");
          inner = epsInner(employer, year, { noPay: d }); what = { noPay: d }; label = `nobody paid, ${d.from} to ${d.to}`;
        } else if (kind === "eps") {
          const allowance = allowanceToTell(employer, year, messages);
          if (allowance === undefined) throw new Say("HMRC already knows about the Employment Allowance for this year.");
          inner = epsInner(employer, year, { allowance }); what = { allowance }; label = allowance ? "the Employment Allowance claim" : "the end of the Employment Allowance claim";
        } else {
          // deno-lint-ignore no-explicit-any
          const p = people.find((x: any) => x.user_id === q.user_id);
          if (!p) throw new Say("Their pay details are missing.");
          if (p.ni_number) throw new Say("They have a National Insurance number now, so there is nothing to ask.");
          const gaps = personMissing(p); if (gaps.length) throw new Say(gaps[0]);
          inner = nvrInner(employer, [p]); what = { about: p.user_id }; label = "a National Insurance number check";
        }
      }
    }

    if (mode === "other") {
      // Sent with HMRC's own free tool. Kept so the next report carries on from it.
      const m = must(await admin.from("hmrc_messages").insert({ kind, mode, run_id: run.id, tax_year: year, tax_month: month, status: "accepted", what, sent_by: user.id, done_at: new Date().toISOString(), receipt: "Sent with HMRC Basic PAYE Tools" }).select("*").single());
      await log(`Noted that ${label} was sent with HMRC's own tool`);
      return json({ message: safe(m) });
    }

    const userId = String(q.user_id_hmrc || "").trim(), password = String(q.password || "");
    if (!userId || !password) throw new Say("Type the HMRC user ID and password.");
    const { body, irmark } = await makeBody(kind, employer, year, inner);
    if (mode !== "ets" && irmark !== q.irmark) throw new Say("Something changed since you opened this. Close it, look at the figures again, then send.");

    // Written down before it goes, so a report can never leave without a trace.
    const row = must(await admin.from("hmrc_messages").insert({ kind, mode, run_id: run?.id || null, tax_year: year, tax_month: month, what, body, irmark, sent_by: user.id }).select("*").single());
    // Someone else's may have been accepted between reading the list and writing this one down.
    if (mode === "live") {
      const had = new Set(messages.filter((m) => m.status === "accepted").map((m) => m.id));
      const now = must(await admin.from("hmrc_messages").select("id").eq("kind", kind).eq("status", "accepted").in("mode", ["live", "other"]).limit(1000));
      if (now.some((m: { id: string }) => !had.has(m.id))) {
        must(await admin.from("hmrc_messages").update({ status: "failed", done_at: new Date().toISOString(), errors: [{ number: "", text: "HMRC accepted another report at the same moment, so this one was not sent." }] }).eq("id", row.id).select("id"));
        throw new Say("HMRC accepted another report a moment ago. Close this and look again before you send.");
      }
    }
    const patch = await submit({ kind, mode, body }, { employer, userId, password, version: VERSION });
    const m = must(await admin.from("hmrc_messages").update(patch).eq("id", row.id).select("*").single());
    await log(`${mode === "live" ? "Sent" : "Tested"} ${label} ${mode === "live" ? "to" : "with"} HMRC`);
    if (["accepted", "rejected", "failed"].includes(m.status) && m.correlation_id) await tidy(m);
    return json({ message: safe(m) });
  } catch (e) {
    if (e instanceof Say) return json({ error: e.message }, 422);
    console.error("hmrc-send", (e as Error).name);
    return json({ error: "Something went wrong here. Look at the list below before you try again." }, 500);
  }
});
