// Monthly US sales tax law check (Peter, 3 Dec 2026: no paid tax software,
// "this must be public information"; a monthly check for law changes).
//
// pg_cron calls this daily (migration 140). Each call rechecks the 2 states
// checked longest ago, never one checked in the last 25 days, so all 51 come
// round about once a month and extra calls cost nothing. The owner can also
// run one state now from Settings > US sales tax ({ state }).
//
// For each state Claude reads the state's public tax pages (web search) and
// compares them with our table. Anything new or coming is saved to
// us_tax_law_checks and put in the owner's bell. Nothing in the tax table
// changes until the owner presses Apply. CRM only; never the POS.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk";
import { entryFromRows } from "../_shared/usTax.js";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const MODEL = "claude-opus-5-5";
const PER_RUN = 2;
const RECHECK_DAYS = 25;

const RULE = {
  type: "object",
  additionalProperties: false,
  required: ["from", "hardware", "saas", "services", "payments", "saas_share", "saas_rate_pct"],
  properties: {
    from: { type: "string", description: "YYYY-MM-DD the rule starts" },
    hardware: { type: "boolean" }, saas: { type: "boolean" }, services: { type: "boolean" }, payments: { type: "boolean" },
    saas_share: { type: ["number", "null"], description: "Part of the software price taxed, e.g. 0.8; null = all" },
    saas_rate_pct: { type: ["number", "null"], description: "Own rate for software, e.g. 1; null = normal local rate" },
  },
};
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["outcome", "summary", "findings", "nexus", "sources"],
  properties: {
    outcome: { type: "string", enum: ["no_change", "review"] },
    summary: { type: "string", description: "One or two plain sentences for a non expert. No dashes." },
    findings: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["what", "effective_from", "enacted", "source_url", "proposed_rule"],
        properties: {
          what: { type: "string" },
          effective_from: { type: ["string", "null"] },
          enacted: { type: "boolean", description: "true = law or final rule; false = proposed, a bill or a draft" },
          source_url: { type: "string" },
          proposed_rule: { anyOf: [RULE, { type: "null" }] },
        },
      },
    },
    nexus: {
      anyOf: [{ type: "null" }, {
        type: "object", additionalProperties: false, required: ["sales_usd", "transactions", "note"],
        properties: { sales_usd: { type: ["number", "null"] }, transactions: { type: ["integer", "null"] }, note: { type: "string" } },
      }],
    },
    sources: { type: "array", items: { type: "string" } },
  },
};

function prompt(state: any, entry: any, today: string) {
  return `Today is ${today}. You are checking United States sales tax law for one state so a small company's tax table stays right.

The seller: ServOS, a point of sale company. The buyer: a restaurant business using what it buys for business. What ServOS sells, each a separate invoice line:
- hardware: POS terminals, printers, tablets, sold outright
- saas: monthly POS software subscription, hosted by ServOS, used in a browser or app, nothing downloaded
- services: separately stated set up, installation, configuration and training
- payments: separately stated card processing fees

State: ${state.name} (${state.state}).
Our table today:
${JSON.stringify({ rules: entry?.rules || [], nexus: { sales_usd: state.nexus_sales_usd, transactions: state.nexus_transactions, note: state.nexus_note } }, null, 1)}

First open the source pages in our table with web fetch. Then search the state's own revenue department pages, its statutes and recent news (2025 onwards) and check:
1. Is each yes or no in the rule in force today still right for this buyer?
2. Has a law, final rule or official notice set a change for a date in the next 18 months?
3. Has the remote seller register threshold (sales dollars, number of sales, period) changed?
4. Any bill or draft rule that would change this, even if not passed yet?

Answer with outcome "no_change" when our table is right and nothing is coming. Use "review" when anything should be changed or watched; list each point in findings. For a change we should make, fill proposed_rule with the full rule from its start date (all four categories). For bills and drafts, set enacted false and proposed_rule null. Fill nexus only when the threshold differs from ours, else null. List the pages you used in sources. Plain English, short, no dashes.`;
}

async function checkOne(supabase: any, client: Anthropic, state: any, today: string) {
  const { data: rules } = await supabase.from("us_tax_rules").select("*").eq("state", state.state);
  const entry = entryFromRows(state, rules || []);
  let messages: any[] = [{ role: "user", content: prompt(state, entry, today) }];
  let res: any;
  for (let i = 0; i < 4; i++) {
    res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
      tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 8 }, { type: "web_fetch_20260209", name: "web_fetch", max_uses: 6 }],
      messages,
    } as any);
    if (res.stop_reason !== "pause_turn") break;
    messages = [...messages, { role: "assistant", content: res.content }];
  }
  if (res.stop_reason === "refusal") throw new Error("The model declined this check.");
  if (res.stop_reason === "max_tokens") throw new Error("The answer was cut off.");
  const text = [...res.content].reverse().find((b: any) => b.type === "text")?.text;
  if (!text) throw new Error("No answer came back.");
  const out = JSON.parse(text);
  const u = res.usage || {};
  return { out, cost_note: `${u.input_tokens || 0} in, ${u.output_tokens || 0} out, ${u.server_tool_use?.web_search_requests || 0} searches` };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const body = await req.json().catch(() => ({}));
  const today = new Date().toISOString().slice(0, 10);

  // Which states. A named state needs a signed in owner; the daily run takes the 2 most overdue.
  let states: any[] = [];
  if (body?.state) {
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: { user } } = await supabase.auth.getUser(token);
    if (!user) return json({ error: "Please sign in again." }, 401);
    const { data: prof } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
    if (prof?.role !== "owner") return json({ error: "Only the owner can run the law check." }, 403);
    const { data } = await supabase.from("us_tax_states").select("*").eq("state", String(body.state).toUpperCase()).maybeSingle();
    if (!data) return json({ error: "State not found." }, 404);
    states = [data];
  } else {
    const cutoff = new Date(Date.now() - RECHECK_DAYS * 86400000).toISOString();
    const { data } = await supabase.from("us_tax_states").select("*")
      .eq("has_sales_tax", true).or(`law_checked_at.is.null,law_checked_at.lt.${cutoff}`)
      .order("law_checked_at", { ascending: true, nullsFirst: true }).limit(PER_RUN);
    states = data || [];
  }
  if (!states.length) return json({ checked: 0, note: "Nothing due." });

  const { data: cfg } = await supabase.from("ai_settings").select("api_key").eq("id", 1).maybeSingle();
  if (!cfg?.api_key) return json({ error: "No Claude key in Settings, AI Assistant." }, 400);
  const client = new Anthropic({ apiKey: cfg.api_key });

  // Claim them first so two runs never check the same state.
  await supabase.from("us_tax_states").update({ law_checked_at: new Date().toISOString() }).in("state", states.map((s) => s.state));

  const results = await Promise.all(states.map(async (st) => {
    try {
      const { out, cost_note } = await checkOne(supabase, client, st, today);
      const row = {
        state: st.state, outcome: out.outcome === "review" && (out.findings?.length || out.nexus) ? "review" : "no_change",
        summary: out.summary, findings: out.findings || [], nexus: out.nexus, sources: out.sources || [], model: MODEL, cost_note,
      };
      const { data: saved } = await supabase.from("us_tax_law_checks").insert(row).select("id").single();
      if (row.outcome === "review") {
        const { data: owners } = await supabase.from("profiles").select("id").eq("role", "owner");
        if (owners?.length) await supabase.from("notifications").insert(owners.map((o: any) => ({
          recipient_id: o.id, type: "system", title: `US sales tax: check ${st.name}`,
          body: `${out.summary} Review it on Settings, US sales tax.`, entity_type: "us_tax", link_id: saved?.id || null,
        })));
      }
      return { state: st.state, outcome: row.outcome, summary: row.summary };
    } catch (e) {
      const msg = e instanceof Anthropic.APIError ? `Claude API ${e.status}: ${e.message}` : (e as Error).message;
      await supabase.from("us_tax_law_checks").insert({ state: st.state, outcome: "error", summary: msg, model: MODEL });
      // Let tomorrow's run try this state again.
      await supabase.from("us_tax_states").update({ law_checked_at: st.law_checked_at || null }).eq("state", st.state);
      return { state: st.state, outcome: "error", summary: msg };
    }
  }));
  return json({ checked: results.length, results });
});
