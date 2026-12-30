// Sends a purchase order to the supplier by email, from the connected support
// mailbox, with the PO as a PDF. The buyer is our UK or US company (the PO's
// region); the wording (charge our account, or send a pro forma) comes from
// _shared/poText.ts, the same file the Purchasing screen previews with.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsPDF } from "https://esm.sh/jspdf@4.2.1";
import autoTable from "https://esm.sh/jspdf-autotable@5.0.8";
import { supplierFor, poCurrency, paymentLine, greeting, type Region } from "../_shared/poText.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const MAILBOX = "support@serv-os.app";

// RFC 2047 header word for non-ASCII text (same rule as _shared/mime.ts).
const encodeMimeWord = (v: string) => {
  const str = String(v ?? "").replace(/[\x00-\x1F\x7F]+/g, " ");
  if (/^[\x00-\x7F]*$/.test(str)) return str;
  let bin = ""; for (const b of new TextEncoder().encode(str)) bin += String.fromCharCode(b);
  return `=?UTF-8?B?${btoa(bin)}?=`;
};

// Small copies of the shared invoice helpers, kept here so this function only
// ships one shared file (same rules as _shared/invoiceEmail.ts and region.ts).
const moneyFor = (currency: string) => {
  const c = currency === "USD" ? "USD" : "GBP";
  return (n: unknown) => new Intl.NumberFormat(c === "USD" ? "en-US" : "en-GB", { style: "currency", currency: c }).format(Number(n) || 0);
};
const taxLabelFor = (c: string) => (c === "USD" ? "Sales tax" : "VAT");
const dateLocaleFor = (c: string) => (c === "USD" ? "en-US" : "en-GB");

async function getGmailAccessToken(supabase: any): Promise<string> {
  const { data: conn } = await supabase.from("gmail_connections").select("refresh_token")
    .eq("is_active", true).order("updated_at", { ascending: false }).limit(1).single();
  if (!conn?.refresh_token) throw new Error("No support mailbox connected. Connect one in Settings.");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: Deno.env.get("GMAIL_CLIENT_ID")!, client_secret: Deno.env.get("GMAIL_CLIENT_SECRET")!,
      refresh_token: conn.refresh_token, grant_type: "refresh_token",
    }),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error("Failed to get Gmail access token");
  return data.access_token;
}

// The buying company: its support_regions row, falling back to the global
// settings only where the region is unnamed (a named company never borrows the
// other company's address).
async function buyerFor(supabase: any, region: Region) {
  const [{ data: base }, { data: regs }] = await Promise.all([
    supabase.from("support_settings").select("*").eq("id", 1).maybeSingle(),
    supabase.from("support_regions").select("*").eq("active", true),
  ]);
  const r: any = (regs || []).find((x: any) => x.code === region) || {};
  const b: any = base || {};
  const named = String(r.business_name || "").trim();
  const address = String(r.business_address || "").trim() || (named ? "" : String(b.business_address || "").trim());
  const co = String(r.company_number || "").trim(), tax = String(r.tax_number || "").trim();
  const registration = (region === "US"
    ? [co ? `File no. ${co}` : "", tax ? `EIN ${tax}` : ""]
    : [co ? `Registered in England and Wales no. ${co}` : "", tax ? `VAT no. ${tax}` : ""]).filter(Boolean).join(" · ");
  return {
    name: named || String(b.business_name || "ServOS").trim(),
    address,
    email: String(r.business_email || b.business_email || MAILBOX).trim(),
    registration,
  };
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  const auth = req.headers.get("Authorization")?.replace("Bearer ", "");
  if (!auth) return json({ error: "Unauthorized" }, 401);
  const { data: { user } } = await supabase.auth.getUser(auth);
  if (!user) return json({ error: "Unauthorized" }, 401);
  const { data: me } = await supabase.from("profiles").select("role, display_name, email").eq("id", user.id).maybeSingle();
  if (!me || !["owner", "editor"].includes(me.role)) return json({ error: "Forbidden" }, 403);

  try {
    const { order_id, to, cc, note } = await req.json();
    if (!order_id) return json({ error: "Missing order_id" }, 422);
    const { data: o } = await supabase.from("inv_orders").select("*, lines:inv_order_lines(*)").eq("id", order_id).maybeSingle();
    if (!o) return json({ error: "Purchase order not found" }, 404);
    if (o.status === "cancelled") return json({ error: "This order is cancelled" }, 422);
    const { data: s } = o.supplier_id
      ? await supabase.from("inv_suppliers").select("*").eq("id", o.supplier_id).maybeSingle()
      : await supabase.from("inv_suppliers").select("*").ilike("name", String(o.supplier_name || "").trim()).limit(1).maybeSingle();

    const region: Region = o.region === "US" ? "US" : "UK";
    const sup = supplierFor(s || {}, region);
    const recipient = String(to || sup.email || "").trim();
    if (!EMAIL.test(recipient)) return json({ error: "Add the supplier's order email first" }, 422);
    const ccList = String(cc || "").split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
    if (ccList.some((x) => !EMAIL.test(x))) return json({ error: "A cc address is not valid" }, 422);

    const ccy = poCurrency(o, s);
    const fmt = moneyFor(ccy);
    const taxLabel = taxLabelFor(ccy);
    const locale = dateLocaleFor(ccy);
    const seller = await buyerFor(supabase, region);
    const buyer = seller.name;
    const buyerEmail = seller.email;
    const pay = paymentLine(sup, buyerEmail);
    const lines = [...(o.lines || [])].sort((a: any, b: any) => (a.sort ?? 0) - (b.sort ?? 0));
    const productIds = lines.map((l: any) => l.product_id).filter(Boolean);
    const { data: prods } = productIds.length
      ? await supabase.from("products").select("id, sku, sku_us").in("id", productIds)
      : { data: [] };
    const skuOf = (l: any) => {
      const p = (prods || []).find((x: any) => x.id === l.product_id);
      return String((region === "US" ? (p?.sku_us || p?.sku) : p?.sku) || "");
    };
    const today = new Date().toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });
    const expected = o.expected_by ? new Date(o.expected_by + "T00:00:00").toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" }) : "";
    const deliverTo = String(o.deliver_to || seller.address || "").trim();
    if (!deliverTo) return json({ error: "Add a delivery address to the order first" }, 422);

    // ── PDF ──────────────────────────────────────────────────────────────────
    const doc = new jsPDF({ unit: "pt", format: "a4" });
    const W = doc.internal.pageSize.getWidth();
    doc.setFont("helvetica", "bold"); doc.setFontSize(20); doc.text("PURCHASE ORDER", 40, 56);
    doc.setFontSize(11); doc.text(o.po_number, W - 40, 50, { align: "right" });
    doc.setFont("helvetica", "normal"); doc.setFontSize(9);
    doc.text(today, W - 40, 64, { align: "right" });
    let y = 92;
    doc.setFont("helvetica", "bold"); doc.text("From", 40, y); doc.text("To", W / 2, y);
    doc.setFont("helvetica", "normal");
    const fromLines = [buyer, ...seller.address.split("\n"), buyerEmail, seller.registration || ""].filter((x) => String(x).trim());
    const toLines = [o.supplier_name || "", sup.contact, recipient].filter((x) => String(x).trim());
    doc.text(fromLines, 40, y + 13); doc.text(toLines, W / 2, y + 13);
    y += 13 + Math.max(fromLines.length, toLines.length) * 11 + 12;
    doc.setFont("helvetica", "bold"); doc.text("Deliver to", 40, y);
    if (expected) doc.text("Needed by", W / 2, y);
    doc.setFont("helvetica", "normal");
    const delLines = deliverTo.split("\n");
    doc.text(delLines, 40, y + 13);
    if (expected) doc.text(expected, W / 2, y + 13);
    y += 13 + delLines.length * 11 + 14;
    autoTable(doc, {
      startY: y,
      head: [["Item", "Code", "Qty", "Unit", "Total"]],
      body: lines.map((l: any) => [l.product_name, skuOf(l), String(l.qty), l.unit_cost == null ? "" : fmt(l.unit_cost), l.unit_cost == null ? "" : fmt(Number(l.unit_cost) * Number(l.qty))]),
      styles: { fontSize: 9 }, headStyles: { fillColor: [30, 30, 30] },
      columnStyles: { 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" } },
      margin: { left: 40, right: 40 },
    });
    // deno-lint-ignore no-explicit-any
    y = (doc as any).lastAutoTable.finalY + 16;
    doc.setFontSize(10);
    const tot = (label: string, v: string, bold = false) => {
      doc.setFont("helvetica", bold ? "bold" : "normal");
      doc.text(label, W - 160, y); doc.text(v, W - 40, y, { align: "right" }); y += 14;
    };
    tot("Subtotal", fmt(o.subtotal));
    if (Number(o.tax_amount) > 0) tot(taxLabel, fmt(o.tax_amount));
    tot("Total", fmt(o.total_with_tax), true);
    y += 10; doc.setFont("helvetica", "normal"); doc.setFontSize(9);
    const payWrapped = doc.splitTextToSize(pay, W - 80);
    doc.text(payWrapped, 40, y); y += payWrapped.length * 11 + 4;
    const refLine = doc.splitTextToSize(`Please quote ${o.po_number} on your invoice and delivery note.`, W - 80);
    doc.text(refLine, 40, y);
    const pdf = new Uint8Array(doc.output("arraybuffer"));

    // ── Email ────────────────────────────────────────────────────────────────
    const rows = lines.map((l: any) => `<tr><td style="padding:6px 8px;border-bottom:1px solid #eee">${esc(l.product_name)}${skuOf(l) ? ` <span style="color:#888">(${esc(skuOf(l))})</span>` : ""}</td><td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${esc(l.qty)}</td><td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${l.unit_cost == null ? "" : esc(fmt(l.unit_cost))}</td></tr>`).join("");
    const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;max-width:620px">
<p>${esc(greeting(sup, o.supplier_name))}</p>
<p>Please find our purchase order <b>${esc(o.po_number)}</b> below and attached.</p>
${note ? `<p>${esc(note).replace(/\n/g, "<br>")}</p>` : ""}
<table style="border-collapse:collapse;width:100%;margin:12px 0"><tr style="background:#f4f4f4"><th style="padding:6px 8px;text-align:left">Item</th><th style="padding:6px 8px;text-align:right">Qty</th><th style="padding:6px 8px;text-align:right">Unit</th></tr>${rows}</table>
<p>Total: <b>${esc(fmt(o.total_with_tax))}</b>${Number(o.tax_amount) > 0 ? ` including ${esc(taxLabel)}` : ""}</p>
<p><b>Deliver to:</b><br>${esc(deliverTo).replace(/\n/g, "<br>")}</p>
${expected ? `<p><b>Needed by:</b> ${esc(expected)}</p>` : ""}
<p>${esc(pay)}</p>
<p>Please reply to confirm the order and your dispatch date, and quote ${esc(o.po_number)} on your invoice.</p>
<p>Thank you,<br>${esc(me.display_name || "")}${me.display_name ? "<br>" : ""}${esc(buyer)}</p>
</div>`;
    const subject = `Purchase order ${o.po_number} from ${buyer}`;
    const boundary = "b_" + crypto.randomUUID().replace(/-/g, "");
    let bin = ""; for (let i = 0; i < pdf.length; i += 0x8000) bin += String.fromCharCode(...pdf.subarray(i, i + 0x8000));
    const raw = [
      `From: ${encodeMimeWord(buyer)} <${MAILBOX}>`,
      `To: ${recipient}`,
      ...(ccList.length ? [`Cc: ${ccList.join(", ")}`] : []),
      `Subject: ${encodeMimeWord(subject)}`,
      `MIME-Version: 1.0`,
      `Message-ID: <${crypto.randomUUID()}@serv-os.app>`,
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      ``,
      `--${boundary}`,
      `Content-Type: text/html; charset=UTF-8`,
      ``,
      html,
      ``,
      `--${boundary}`,
      `Content-Type: application/pdf; name="${o.po_number}.pdf"`,
      `Content-Transfer-Encoding: base64`,
      `Content-Disposition: attachment; filename="${o.po_number}.pdf"`,
      ``,
      btoa(bin).replace(/(.{76})/g, "$1\r\n"),
      `--${boundary}--`,
    ].join("\r\n");
    const encoded = btoa(unescape(encodeURIComponent(raw))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const token = await getGmailAccessToken(supabase);
    const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ raw: encoded }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.error?.message || `Gmail send failed (${res.status})`);
    }

    const sentTo = [recipient, ...ccList].join(", ");
    await supabase.from("inv_orders").update({
      sent_at: new Date().toISOString(), sent_to: sentTo, sent_by: me.display_name || me.email || null,
      on_account: sup.onAccount, deliver_to: deliverTo,
    }).eq("id", o.id);
    return json({ ok: true, sent_to: sentTo });
  } catch (e) {
    return json({ error: (e as Error).message || "Send failed" }, 500);
  }
});
