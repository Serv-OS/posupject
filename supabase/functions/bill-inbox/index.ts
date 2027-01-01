// Bills from email (verify_jwt off: the timer calls it with no user).
//
//   {} (the timer, every 15 minutes)   reads new mail, if it is switched on
//   the rest needs a signed in person who may see the bank feed:
//     check            the same, now
//     turn_on / off    owner only, and only their OWN connected Gmail
//     add / pay        a person's yes to one that was waiting
//     skip             not a bill; never: and never ask about this sender again
//     undo             takes back a bill the system added by itself
//
// What is kept of an email that is not a bill: its id, nothing else.
// The rules are in _shared/billRules.ts. Nothing here pays anyone.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsJson } from "../_shared/gsheets.ts";
import { b64urlToBytes, bytesToB64 } from "../_shared/attachments.ts";
import { readBill } from "../_shared/billRead.ts";
import { buildLines, cleanDoc, dated, madeOutTo, orderPaid, plan, receiptsOnly, senderChecked } from "../_shared/billRules.ts";
import { sameName } from "../_shared/autoBook.ts";

type Obj = Record<string, any>;
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const PER_RUN = 6, MAX_TRIES = 3, MAX_FILE = 8_000_000, MAX_FILES_TOTAL = 15_000_000;
const today = () => new Date().toISOString().slice(0, 10);
const must = (r: Obj) => { if (r.error) throw new Error(r.error.message); return r.data; };

async function gmailToken(admin: any, profileId: string): Promise<string> {
  const { data: g } = await admin.from("user_integrations").select("*").eq("profile_id", profileId).maybeSingle();
  if (!g?.refresh_token) throw new Error("Connect Google in My Account first.");
  if (g.access_token && g.token_expires_at && new Date(g.token_expires_at).getTime() - Date.now() > 120000) return g.access_token;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: Deno.env.get("GMAIL_CLIENT_ID")!, client_secret: Deno.env.get("GMAIL_CLIENT_SECRET")!, refresh_token: g.refresh_token, grant_type: "refresh_token" }),
  });
  const t = await res.json().catch(() => ({}));
  if (!t.access_token) throw new Error("Google needs connecting again in My Account.");
  await admin.from("user_integrations").update({ access_token: t.access_token, token_expires_at: new Date(Date.now() + t.expires_in * 1000).toISOString() }).eq("id", g.id);
  return t.access_token;
}
async function gmail(token: string, path: string): Promise<Obj> {
  const r = await fetch(`${GMAIL}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Gmail: ${j?.error?.message || r.status}`);
  return j;
}

// Only mail that looks like a bill, a receipt or an order is ever opened.
const WORDS = ["invoice", "invoices", "receipt", "receipts", "payment", "paid", "pay", "proforma", "bill", "billing", "subscription", "renewal", "recharged", "charged", "purchase"];
// Send receipts with a subject that says nothing, such as "Thank you".
const SENDERS = ["payments-noreply@google.com"];
const query = (after: Date, known: string[]) => `after:${Math.floor(after.getTime() / 1000)} -in:sent -in:drafts -in:chats -category:promotions -from:github.com -from:support@serv-os.app -from:noreply@serv-os.app {${[
  ...WORDS.map((w) => `subject:${w}`), ...new Set([...SENDERS, ...known].map((e) => `from:${e}`))].join(" ")}}`;

function open(msg: Obj) {
  const hs: Obj[] = msg.payload?.headers || [];
  const h = (n: string) => hs.find((x) => x.name?.toLowerCase() === n)?.value || "";
  const from = h("from"), email = (from.match(/<([^>]+)>/)?.[1] || from).trim().toLowerCase();
  let text = "", html = ""; const files: Obj[] = [];
  const walk = (p: Obj) => {
    if (!p) return;
    const mime = (p.mimeType || "").toLowerCase(), name = p.filename || "";
    if (p.body?.attachmentId && name) {
      const pdf = mime === "application/pdf" || /\.pdf$/i.test(name);
      const img = ["image/jpeg", "image/png", "image/webp"].includes(mime) && p.body.size > 40000;
      if ((pdf || img) && p.body.size <= MAX_FILE) files.push({ id: p.body.attachmentId, name, mime: pdf ? "application/pdf" : mime, size: p.body.size });
    } else if (p.body?.data && !name) {
      const s = new TextDecoder().decode(b64urlToBytes(p.body.data));
      if (mime === "text/plain") text += s; else if (mime === "text/html") html += s;
    }
    (p.parts || []).forEach(walk);
  };
  walk(msg.payload);
  const plain = html.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;|&zwnj;|&#8199;|&#847;/g, " ").replace(/&amp;/g, "&").replace(/[\u034f\u00ad\u200b-\u200f\u2007]/g, "").replace(/\s+/g, " ").trim();
  // Some senders put "view this in a browser" in the plain part and the real thing in the HTML.
  const body = text.trim().length > plain.length / 3 ? text.trim() : plain;
  const pdfs = files.filter((f) => f.mime === "application/pdf");
  const use: Obj[] = []; let total = 0;
  for (const f of (pdfs.length ? pdfs : files).slice(0, 3)) if (total + f.size <= MAX_FILES_TOTAL) { use.push(f); total += f.size; }
  return { email, name: from.replace(/<[^>]*>/, "").replace(/"/g, "").trim() || email, from, subject: h("subject"), received: new Date(Number(msg.internalDate)).toISOString(), checked: senderChecked(email, hs as any), body, files: use };
}

async function context(admin: any): Promise<Obj> {
  const [cos, regions, suppliers, senders, bills, held, cards, accounts, banks, papers] = (await Promise.all([
    admin.from("ledger_companies").select("code, books_start"), admin.from("support_regions").select("code, tax_number"),
    admin.from("inv_suppliers").select("id, name, default_category_id").limit(2000), admin.from("bill_senders").select("*").limit(5000),
    admin.from("bills").select("id, bill_number, supplier_id, supplier_ref, order_ref, total, amount_paid, currency, status, issue_date, paid_at, paid_from_id, description, supplier:inv_suppliers(name)").neq("status", "void").order("created_at", { ascending: false }).limit(1000),
    admin.from("bill_inbox").select("*").eq("status", "held").order("received_at").limit(200), admin.from("bill_cards").select("*"),
    admin.from("ledger_accounts").select("id, last4").eq("is_paid_from", true).eq("active", true),
    admin.from("bill_inbox").select("supplier_id, data").in("status", ["booked", "attached"]).not("supplier_id", "is", null).not("data->>bank_last4", "is", null).limit(1000),
    admin.from("bill_inbox").select("supplier_id, status, data").in("status", ["booked", "attached"]).not("supplier_id", "is", null).order("created_at", { ascending: false }).limit(1000),
  ])).map(must);
  const banksSeen: Record<string, string[]> = {};
  for (const b of banks) (banksSeen[b.supplier_id] ||= []).push(b.data.bank_last4);
  return { today: today(), starts: Object.fromEntries(cos.map((c: Obj) => [c.code, c.books_start])), ukVat: !!regions.find((r: Obj) => r.code === "UK")?.tax_number,
    suppliers, senders, bills: bills.map((b: Obj) => ({ ...b, supplier_name: b.supplier?.name || b.description })), held, cards, accounts, banksSeen, receiptsOnly: receiptsOnly(papers) };
}

const TOOK_BACK = "You took this one back";
const done = (by: Obj) => ({ done_by: by.by, done_by_id: by.by === "person" ? by.id : null, done_at: new Date().toISOString() });

async function putFileOnBill(admin: any, row: Obj, billId: string, by: string | null) {
  if (!row.file_path) return;
  const { data: has } = await admin.from("attachments").select("id").eq("subject_type", "bill").eq("subject_id", billId).eq("file_name", row.file_name).limit(1);
  if (has?.length) return;
  must(await admin.from("attachments").insert({ subject_type: "bill", subject_id: billId, file_name: row.file_name, file_path: row.file_path, mime_type: row.mime_type, size_bytes: row.size_bytes, source: "inbound_email", uploaded_by: by }));
}
// A later paper for a purchase we have: keep the PDF, and the invoice's own
// number in place of the order's.
async function attach(admin: any, row: Obj, bill: Obj, by: Obj) {
  await putFileOnBill(admin, row, bill.id, by.id);
  const d = row.data || {};
  if (d.kind === "invoice" && d.number && d.order_number && bill.supplier_ref && bill.supplier_ref.toUpperCase() === d.order_number.toUpperCase())
    must(await admin.from("bills").update({ supplier_ref: d.number, order_ref: bill.supplier_ref }).eq("id", bill.id));
  must(await admin.from("bill_inbox").update({ status: "attached", bill_id: bill.id, supplier_id: bill.supplier_id, why: null, ...done(by) }).eq("id", row.id));
}
async function payBill(admin: any, row: Obj, billId: string, pay: Obj, by: Obj) {
  const { total } = must(await admin.from("bills").select("total").eq("id", billId).single());
  const b = must(await admin.from("bills").update({ status: "paid", amount_paid: total, paid_at: pay.on, paid_from_id: pay.account_id, payment_method: "card" })
    .eq("id", billId).in("status", ["to_pay", "partially_paid"]).select("id"));
  if (!b?.length) throw new Error("That bill is no longer waiting to be paid");
  await putFileOnBill(admin, row, billId, by.id);
  must(await admin.from("bill_inbox").update({ status: "attached", bill_id: billId, why: row.why || null, ...done(by) }).eq("id", row.id));
}
async function makeBill(admin: any, row: Obj, p: Obj, by: Obj, why: string | null): Promise<string> {
  const id = must(await admin.rpc("bill_from_inbox", { p_row: row.id, p_bill: p.bill, p_lines: p.lines, p_pay: p.pay, p_by: by.by, p_by_id: by.id, p_why: why }));
  // The receipt that paid for it goes on the same bill.
  for (const r of must(await admin.from("bill_inbox").select("*").eq("status", "attached").is("bill_id", null).eq("plan->>joined", row.id))) {
    await putFileOnBill(admin, r, id, by.id);
    must(await admin.from("bill_inbox").update({ bill_id: id, supplier_id: p.bill.supplier_id }).eq("id", r.id));
  }
  // An order for the same purchase has nothing left to wait for.
  const n = String(p.bill.order_ref || "").toUpperCase();
  if (n) for (const h of must(await admin.from("bill_inbox").select("*").eq("status", "held")))
    if (String(h.data?.number || "").toUpperCase() === n && (!h.supplier_id || h.supplier_id === p.bill.supplier_id)) await attach(admin, h, { id, supplier_id: p.bill.supplier_id }, { by: "ai", id: null });
  return id;
}

/** Files one document. row is its bill_inbox row, already carrying the file. */
async function file(admin: any, row: Obj, ctx: Obj, me: string) {
  const ai = { by: "ai", id: me };
  const p = plan(row.data, { ...ctx, from: row.from_email, checked: row.checked, hasFile: !!row.file_path } as any);
  if (p.do === "ignore") return forget(admin, row);
  if (p.do === "hold") {
    // A changed order replaces the one before it.
    const d = row.data;
    for (const h of ctx.held) if (h.id !== row.id && d.number && h.data?.number === d.number && h.from_email === row.from_email) await forget(admin, h);
  }
  const bill = ctx.bills.find((b: Obj) => b.id === p.bill_id);
  if (p.do === "attach" && bill) {
    await attach(admin, row, bill, ai);
    const n = String(row.data.order_number || row.data.number || "").toUpperCase();
    for (const h of ctx.held) if (n && String(h.data?.number || "").toUpperCase() === n && (!h.supplier_id || h.supplier_id === bill.supplier_id)) await attach(admin, h, bill, ai);
    return;
  }
  let main = row;
  if (p.held_id) {
    // This receipt paid an order: from here on the order is the bill, and the
    // receipt goes wherever it goes.
    const order = ctx.held.find((h: Obj) => h.id === p.held_id), { held_id: _, ...rest } = p;
    must(await admin.from("bill_inbox").update({ status: "attached", plan: { do: "joined", joined: order.id }, supplier_id: p.supplier_id || null, ...done(ai) }).eq("id", row.id));
    main = must(await admin.from("bill_inbox").update({ data: orderPaid(order.data, row.data), plan: rest, checked: order.checked && row.checked }).eq("id", order.id).select().single());
  }
  const keep = (x: Obj) => admin.from("bill_inbox").update({ supplier_id: p.supplier_id || null, plan: main === row ? p : main.plan, why: p.why || null, ...x }).eq("id", main.id).then(must);
  if (p.do === "hold") return keep({ status: "held" });
  await keep({});   // what was worked out is kept either way, so an undo can offer it again
  try {
    if (p.auto && p.do === "pay") return await payBill(admin, { ...row, why: p.why }, p.bill_id, p.pay, ai);
    if (p.auto && p.do === "bill") return await makeBill(admin, main, p, ai, "From a supplier you said yes to, and everything agrees");
  } catch (e) { return keep({ status: "waiting", why: (e as Error).message }); }
  return keep({ status: "waiting" });
}
// Not a bill: everything about the email goes, only its id stays.
async function forget(admin: any, row: Obj) {
  if (row.file_path) await admin.storage.from("attachments").remove([row.file_path]);
  must(await admin.from("bill_inbox").update({ status: "ignored", from_email: null, from_name: null, subject: null, received_at: null, data: null, plan: null, why: null, file_path: null, file_name: null, mime_type: null, size_bytes: null, supplier_id: null }).eq("id", row.id));
}

async function run(admin: any, cfg: Obj): Promise<Obj> {
  const started = new Date();
  const token = await gmailToken(admin, cfg.profile_id);
  const senders = must(await admin.from("bill_senders").select("email, rule").neq("rule", "never").limit(60));
  // Three days of overlap, so a late email is never missed.
  const after = new Date(Math.max(Date.parse(cfg.since), cfg.read_to ? Date.parse(cfg.read_to) - 3 * 86400000 : 0));
  const q = query(after, [...new Set(senders.map((s: Obj) => s.email as string))] as string[]);
  const ids: string[] = []; let page = "";
  do {
    const l = await gmail(token, `messages?${new URLSearchParams({ q, maxResults: "100", ...(page ? { pageToken: page } : {}) })}`);
    ids.push(...(l.messages || []).map((m: Obj) => m.id)); page = l.nextPageToken || "";
  } while (page && ids.length < 1000);
  const seen = new Map<string, Obj>();
  for (let i = 0; i < ids.length; i += 200)
    for (const r of must(await admin.from("bill_inbox").select("id, message_id, status, tries, created_at").eq("part", 0).in("message_id", ids.slice(i, i + 200)))) seen.set(r.message_id, r);
  const stuck = (r: Obj) => r.status === "reading" && Date.now() - Date.parse(r.created_at) > 10 * 60000;
  const todo = ids.reverse().filter((id) => !seen.has(id) || stuck(seen.get(id)!));   // oldest first
  const batch = todo.slice(0, PER_RUN);

  // Claimed first, so two runs at once never read the same email.
  const claimed: Obj[] = [];
  for (const id of batch) {
    const old = seen.get(id);
    const r = old
      ? await admin.from("bill_inbox").update({ tries: old.tries + 1, created_at: started.toISOString() }).eq("id", old.id).eq("tries", old.tries).eq("status", "reading").select()
      : await admin.from("bill_inbox").upsert({ message_id: id }, { onConflict: "message_id,part", ignoreDuplicates: true }).select();
    if (r.data?.length) claimed.push(r.data[0]);
  }
  let trouble: string | null = null;
  const read = await Promise.all(claimed.map(async (row) => {
    let m: Obj | null = null;
    try {
      m = open(await gmail(token, `messages/${row.message_id}?format=full`));
      // Talk about a bill, with no bill on it.
      if (!m.files.length && /^\s*(re|aw|sv)\s*:/i.test(m.subject)) return { row, m, docs: [], files: [] };
      const files = await Promise.all(m.files.map(async (f: Obj) => { const bytes = b64urlToBytes((await gmail(token, `messages/${row.message_id}/attachments/${f.id}`)).data || ""); return { ...f, bytes, b64: bytesToB64(bytes) }; }));
      const docs = (await readBill(admin, { from: m.from, subject: m.subject, date: m.received, text: m.body, files: files as any })).map(cleanDoc).map((d) => dated(d, m!.received));
      return { row, m, docs, files };
    } catch (e) {
      trouble = (e as Error).message;
      if (row.tries >= MAX_TRIES && m) await admin.from("bill_inbox").update({ status: "waiting", from_email: m.email, from_name: m.name, subject: m.subject, received_at: m.received, plan: { do: "none" }, why: "This email could not be read. Open it and add the bill by hand if it is one" }).eq("id", row.id);
      return null;
    }
  }));
  let kept = 0;
  for (const x of read.filter(Boolean).sort((a, b) => a!.m.received.localeCompare(b!.m.received)) as Obj[]) {
    const docs = x.docs.filter((d: Obj) => d.kind !== "other");
    if (!docs.length) { await forget(admin, x.row); continue; }
    for (let n = 0; n < docs.length; n++) {
      try {
        const f = x.files.length ? x.files[Math.min(n, x.files.length - 1)] : null;
        let path: string | null = null;
        if (f) {
          path = `bill/${x.row.id}/${n}-${String(f.name).replace(/[^\w.\-]+/g, "_").slice(0, 100)}`;
          must(await admin.storage.from("attachments").upload(path, f.bytes, { contentType: f.mime, upsert: true }));
        }
        const set = { from_email: x.m.email, from_name: x.m.name, subject: x.m.subject, received_at: x.m.received, checked: x.m.checked, data: docs[n], file_path: path, file_name: f?.name || null, mime_type: f?.mime || null, size_bytes: f?.size || null };
        const row = n === 0 ? must(await admin.from("bill_inbox").update(set).eq("id", x.row.id).select().single())
          : must(await admin.from("bill_inbox").upsert({ ...set, message_id: x.row.message_id, part: n }, { onConflict: "message_id,part" }).select().single());
        await file(admin, row, await context(admin), cfg.profile_id);   // read again each time: the last one may have made the bill this one belongs to
        kept++;
      } catch (e) {
        trouble = (e as Error).message;
        if (n > 0) await admin.from("bill_inbox").update({ status: "waiting", plan: { do: "none" }, why: "The second bill on this email could not be read. Open it and add it by hand" }).eq("message_id", x.row.message_id).eq("part", n).eq("status", "reading");
      }
    }
  }
  const more = todo.length > batch.length;
  await admin.from("bill_inbox_settings").update({ last_error: trouble, ...(trouble ? {} : { last_ok_at: new Date().toISOString() }), ...(more || trouble ? {} : { read_to: started.toISOString() }) }).eq("id", 1);
  return { ok: true, read: claimed.length, kept, left: todo.length - batch.length, error: trouble };
}

/** One run at a time: the timer and the button may meet. */
async function guardedRun(admin: any, gap: number): Promise<Obj> {
  const now = new Date();
  const { data } = await admin.from("bill_inbox_settings").update({ last_run_at: now.toISOString() }).eq("id", 1).eq("on_now", true)
    .or(`last_run_at.is.null,last_run_at.lt."${new Date(now.getTime() - gap).toISOString()}"`).select();
  if (!data?.length) return { ok: true, skipped: true };
  if (!data[0].profile_id) return { ok: true, skipped: true };
  try { return await run(admin, data[0]); }
  catch (e) { await admin.from("bill_inbox_settings").update({ last_error: (e as Error).message }).eq("id", 1); return { ok: false, error: (e as Error).message }; }
}

serve(async (req) => {
  if (req.method === "OPTIONS") return corsJson({});
  if (req.method !== "POST") return corsJson({ error: "method" }, 405);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const body = await req.json().catch(() => ({}));
  const { action } = body;
  // The timer: says nothing about what it found to whoever called.
  if (!action) { await guardedRun(admin, 5 * 60000); return corsJson({ ok: true }); }

  const { data: { user } } = await admin.auth.getUser((req.headers.get("Authorization") || "").replace("Bearer ", ""));
  if (!user) return corsJson({ error: "unauthorized" }, 401);
  const { data: me } = await admin.from("profiles").select("id, role, bank_feed_access").eq("id", user.id).single();
  if (!me || !(me.role === "owner" || (me.role === "editor" && me.bank_feed_access === true))) return corsJson({ error: "You do not have access to this. Ask the owner to switch on the bank feed for you in Users." }, 403);
  const by = { by: "person", id: me.id };

  try {
    if (action === "turn_on" || action === "turn_off") {
      if (me.role !== "owner") return corsJson({ error: "Only the owner can turn this on or off." }, 403);
      if (action === "turn_off") { must(await admin.from("bill_inbox_settings").update({ on_now: false }).eq("id", 1)); return corsJson({ ok: true }); }
      const { data: g } = await admin.from("user_integrations").select("email, scope, refresh_token").eq("profile_id", me.id).maybeSingle();
      if (!g?.refresh_token || !/gmail/.test(g.scope || "")) return corsJson({ error: "Connect your Google account in My Account first." }, 400);
      await gmailToken(admin, me.id);
      // Turned on means read from the start date again. Mail already dealt with is skipped.
      must(await admin.from("bill_inbox_settings").update({ on_now: true, profile_id: me.id, email: g.email, last_error: null, last_run_at: null, read_to: null }).eq("id", 1));
      return corsJson({ ok: true, email: g.email });
    }
    if (action === "check") return corsJson(await guardedRun(admin, 3000));

    const row = must(await admin.from("bill_inbox").select("*").eq("id", body.id).single());
    if (action === "add") {
      if (row.status !== "waiting" || row.plan?.do !== "bill") return corsJson({ error: "That one has already been dealt with. Refresh the page." }, 409);
      if (!["UK", "US"].includes(body.company)) return corsJson({ error: "Choose ServOS UK or ServOS US." }, 400);
      let sid = body.supplier_id || null;
      const name = String(body.supplier_name || "").trim();
      if (!sid && name) {
        const all = must(await admin.from("inv_suppliers").select("id, name").limit(2000));
        sid = all.find((s: Obj) => s.name.trim().toLowerCase() === name.toLowerCase())?.id
          || must(await admin.from("inv_suppliers").insert({ name, default_currency: row.data.currency || "GBP" }).select("id").single()).id;
      }
      if (!sid) return corsJson({ error: "Choose the supplier." }, 400);
      const d = row.data, b = buildLines(d.kind === "receipt" ? { ...d, total: d.paid_amount ?? d.total } : d);
      if (body.paid && !body.paid_from_id) return corsJson({ error: "Say which card or account paid." }, 400);
      const acc = body.paid ? must(await admin.from("ledger_accounts").select("id, last4").eq("id", body.paid_from_id).eq("is_paid_from", true).single()) : null;
      const pay = acc ? { on: d.paid_on || d.issue_date || today(), amount: b.total, account_id: acc.id } : null;
      const { data: uk } = await admin.from("support_regions").select("tax_number").eq("code", "UK").maybeSingle();
      const vat = b.tax > 0 && body.company === "UK" && madeOutTo(d.bill_to) === "UK" && !!uk?.tax_number;
      const bill = { ...row.plan.bill, supplier_id: sid, ledger_company: body.company, category: body.category || row.plan.bill.category, subtotal: b.net, tax_amount: b.tax, total: b.total, due_date: pay ? null : d.due_date, has_vat_invoice: vat, vat_reclaimable: vat };
      const id = await makeBill(admin, row, { bill, lines: b.lines, pay }, by, null);
      if (acc && d.card_last4 && d.card_last4 !== acc.last4) await admin.from("bill_cards").upsert({ last4: d.card_last4, account_id: acc.id });
      if (row.from_email) must(await admin.from("bill_senders").upsert({ email: row.from_email, supplier_id: sid, rule: body.remember && row.checked ? "always" : "ask", company: body.company, posup_ok: !!body.remember && madeOutTo(d.bill_to) === "posup", updated_at: new Date().toISOString() }));
      const { data: made } = await admin.from("bills").select("bill_number").eq("id", id).single();
      // One yes does for the others waiting from the same address. Each goes
      // through every check again, and one he took back is left alone.
      let more = 0;
      if (body.remember && row.checked) try {
        const rest = must(await admin.from("bill_inbox").select("*").eq("status", "waiting").eq("from_email", row.from_email).order("received_at").limit(30));
        for (const w of rest.filter((w: Obj) => w.plan?.do === "bill" && w.why !== TOOK_BACK && sameName(w.data?.supplier, d.supplier))) {
          await file(admin, { ...w, data: { ...w.data, category: body.category || w.data.category } }, await context(admin), me.id);
          const { data: now } = await admin.from("bill_inbox").select("status").eq("id", w.id).maybeSingle();
          if (now?.status === "booked") more++;
        }
      } catch { /* they stay in the list, and this bill is in */ }
      return corsJson({ ok: true, bill_id: id, bill_number: made?.bill_number, more });
    }
    if (action === "pay") {
      if (row.status !== "waiting" || row.plan?.do !== "pay") return corsJson({ error: "That one has already been dealt with. Refresh the page." }, 409);
      const acc = must(await admin.from("ledger_accounts").select("id, last4").eq("id", body.paid_from_id).eq("is_paid_from", true).single());
      await payBill(admin, { ...row, why: null }, row.plan.bill_id, { ...row.plan.pay, account_id: acc.id }, by);
      const c = row.data?.card_last4;
      if (c && c !== acc.last4) await admin.from("bill_cards").upsert({ last4: c, account_id: acc.id });
      return corsJson({ ok: true });
    }
    if (action === "skip") {
      if (!["waiting", "held"].includes(row.status)) return corsJson({ error: "That one has already been dealt with. Refresh the page." }, 409);
      if (body.never && row.from_email && (row.supplier_id || row.data?.supplier)) {
        const sid = row.supplier_id || must(await admin.from("inv_suppliers").insert({ name: row.data.supplier, default_currency: row.data.currency || "GBP", active: false }).select("id").single()).id;
        must(await admin.from("bill_senders").upsert({ email: row.from_email, supplier_id: sid, rule: "never", updated_at: new Date().toISOString() }));
      }
      must(await admin.from("bill_inbox").update({ status: "skipped", ...done(by) }).eq("id", row.id));
      return corsJson({ ok: true });
    }
    if (action === "undo") {
      if (row.status !== "booked" || !row.bill_id) return corsJson({ error: "There is nothing to take back." }, 409);
      const { data: line } = await admin.from("bank_transactions").select("id").eq("matched_type", "bill").eq("matched_id", row.bill_id).limit(1);
      if (line?.length) return corsJson({ error: "A bank line is matched to this bill. Undo that first in Banks and cards." }, 409);
      must(await admin.from("bills").update({ status: "void" }).eq("id", row.bill_id));
      await admin.from("bill_senders").update({ rule: "ask" }).eq("email", row.from_email).eq("supplier_id", row.supplier_id);
      must(await admin.from("bill_inbox").update({ status: "waiting", bill_id: null, done_by: null, done_by_id: null, done_at: null, why: TOOK_BACK }).eq("id", row.id));
      return corsJson({ ok: true });
    }
    return corsJson({ error: "unknown action" }, 400);
  } catch (e) { return corsJson({ error: (e as Error).message }, 400); }
});
