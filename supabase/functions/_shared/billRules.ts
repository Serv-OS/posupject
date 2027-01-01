// Bills from email: what may go into the books without a person, and what asks
// (Peter, 1 Jan 2027: "how can we automate this so it does it just like that").
//
// The AI only reads the email and its PDF into a fixed shape. Everything that
// decides anything is here, in code: the sums, the supplier, the sender, the
// duplicate check, the limit. Nothing here, or anywhere, pays anyone.
//
// One purchase can send an order, a card receipt and then an invoice. They must
// end as one bill:
//   order    waits quietly (held) until a receipt proves it was paid
//   receipt  marks a bill paid, or turns the order it paid for into a paid bill
//   invoice  is a bill, unless its number or its order is already in: then the
//            PDF is put on that bill and nothing is added
//
// Pure, no Deno, so the app's tests run the same code.
import { AUTO_LIMIT, cleanName, neverAuto, sameName } from "./autoBook.ts";

type Obj = Record<string, any>;
export const r2 = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;
const day = (v: unknown) => String(v || "").slice(0, 10);
const daysApart = (a: unknown, b: unknown) => Math.abs(Date.parse(day(a)) - Date.parse(day(b))) / 86400000;
export const normRef = (s: unknown) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const sameRef = (a: unknown, b: unknown) => { const x = normRef(a), y = normRef(b); return x.length >= 3 && x === y; };
const last4 = (v: unknown) => { const d = String(v || "").replace(/\D/g, ""); return d.length >= 4 ? d.slice(-4) : null; };
const date = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(day(v)) && !isNaN(Date.parse(day(v))) ? day(v) : null);

/** The AI's answer, with every field forced to the type it should be. */
export function cleanDoc(d: Obj): Obj {
  const text = (v: unknown, n = 120) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n) || null;
  const num = (v: unknown) => (v === null || v === undefined || v === "" || !isFinite(Number(v)) ? null : r2(v));
  return {
    kind: ["invoice", "order", "receipt", "credit"].includes(d?.kind) ? d.kind : "other",
    supplier: text(d?.supplier), number: text(d?.number, 60), order_number: text(d?.order_number, 60), bill_to: text(d?.bill_to, 160),
    issue_date: date(d?.issue_date), due_date: date(d?.due_date), currency: /^[A-Z]{3}$/.test(String(d?.currency || "")) ? d.currency : null,
    lines: (Array.isArray(d?.lines) ? d.lines : []).slice(0, 60).map((l: Obj) => ({
      name: text(l?.name, 200) || "Item", qty: Number(l?.qty) || 1, unit_price: Number(l?.unit_price) || 0, amount: r2(l?.amount), tax_rate: num(l?.tax_rate),
    })),
    net: num(d?.net), tax: num(d?.tax) ?? 0, total: num(d?.total),
    pay_options: (Array.isArray(d?.pay_options) ? d.pay_options : []).map(num).filter((n: number | null) => n && n > 0).slice(0, 5),
    paid: d?.paid === true, paid_on: date(d?.paid_on), paid_amount: num(d?.paid_amount), card_last4: last4(d?.card_last4), bank_last4: last4(d?.bank_last4),
    category: text(d?.category, 40), about: text(d?.about, 140),
  };
}

/** An automatic receipt often has no date in it. It is sent the moment the money is taken. */
export const dated = (d: Obj, received: string): Obj => (d.kind === "receipt" && !d.paid_on && !d.issue_date ? { ...d, paid_on: date(String(received).slice(0, 10)) } : d);

/** Suppliers a person has said yes to on a receipt, who have never sent an
 * invoice or an order. Nothing else is coming, so the receipt is the bill. */
export function receiptsOnly(rows: Obj[]): string[] {
  const papers = new Set(rows.filter((r) => r.data?.kind !== "receipt").map((r) => r.supplier_id));
  return [...new Set(rows.filter((r) => r.status === "booked" && r.data?.kind === "receipt" && !papers.has(r.supplier_id)).map((r) => r.supplier_id))] as string[];
}

/** The lines a bill is made of. ok is false when the invoice does not add up. */
export function buildLines(doc: Obj): { lines: Obj[]; net: number; tax: number; total: number; ok: boolean } {
  const total = r2(doc.total), tax = r2(doc.tax), net = r2(total - tax);
  const rate = net > 0 && tax > 0 ? r2((tax / net) * 100) : 0;
  const rows = (doc.lines || []).filter((l: Obj) => r2(l.amount) !== 0).map((l: Obj) => {
    // A price with 3 or 4 decimals, or a discount inside the line: keep the
    // amount the invoice shows, as one.
    const exact = r2(l.qty * l.unit_price) === r2(l.amount);
    return { name: exact || l.qty === 1 ? l.name : `${l.name} x ${l.qty}`, qty: exact ? l.qty : 1, unit_price: exact ? l.unit_price : r2(l.amount), line_total: r2(l.amount), tax_rate: l.tax_rate };
  });
  const sum = r2(rows.reduce((s: number, l: Obj) => s + l.line_total, 0));
  // A top up receipt is one figure with no lines: there is nothing to add up.
  const bare = doc.kind === "receipt" && !(doc.lines || []).length;
  const ok = total > 0 && net > 0 && tax >= 0 && (bare || (rows.length > 0 && sum === net)) && (doc.net == null || r2(doc.net) === net);
  if (!ok || bare) return { lines: [{ name: doc.about || doc.number || "As on the document", qty: 1, unit_price: net, line_total: net, tax_rate: rate }], net, tax, total, ok };
  const own = rows.every((l: Obj) => l.tax_rate != null) && Math.abs(r2(rows.reduce((s: number, l: Obj) => s + (l.line_total * l.tax_rate) / 100, 0)) - tax) <= 0.02;
  return { lines: rows.map((l: Obj) => ({ ...l, tax_rate: own ? l.tax_rate : rate })), net, tax, total, ok };
}

/** Who the document is made out to. */
export function madeOutTo(text: unknown): "UK" | "US" | "posup" | null {
  const s = String(text || "").toUpperCase();
  if (/SERV\s?-?OS/.test(s)) return /\bINC\b/.test(s) ? "US" : /\b(LTD|LIMITED)\b/.test(s) ? "UK" : null;
  return /\bPOS\s?UP\b/.test(s) ? "posup" : null;
}
/** One of our own invoices, sent on by a customer or a colleague. */
export const isOurs = (supplier: unknown) => /\b(SERV\s?-?OS|POS\s?UP)\b/i.test(String(supplier || ""));

/** Google's own check of who sent it. Only its header counts, and it is first. */
export function senderChecked(from: string, headers: { name: string; value: string }[] = []): boolean {
  const h = headers.find((x) => x.name?.toLowerCase() === "authentication-results")?.value || "";
  if (!/^\s*mx\.google\.com\s*;/i.test(h)) return false;
  if (/\bdmarc=pass\b/i.test(h)) return true;
  const dom = from.split("@")[1]?.toLowerCase() || "";
  if (!dom) return false;
  return [...h.matchAll(/dkim=pass[^;]*?header\.[di]=@?([\w.-]+)/gi)].some((m) => { const d = m[1].toLowerCase(); return d === dom || dom.endsWith("." + d); });
}

/** The same purchase, already a bill. */
export function findBill(doc: Obj, supplierId: string | null, bills: Obj[]): { bill: Obj; by: "number" | "order" } | null {
  const theirs = bills.filter((b) => b.status !== "void" && (supplierId ? b.supplier_id === supplierId : sameName(doc.supplier, b.supplier_name)));
  const byNumber = theirs.find((b) => sameRef(doc.number, b.supplier_ref) || sameRef(doc.number, b.order_ref));
  if (byNumber) return { bill: byNumber, by: "number" };
  const byOrder = theirs.find((b) => sameRef(doc.order_number, b.supplier_ref) || sameRef(doc.order_number, b.order_ref));
  return byOrder ? { bill: byOrder, by: "order" } : null;
}

export function accountFor(card: unknown, cards: Obj[], accounts: Obj[]): string | null {
  if (!card) return null;
  const known = cards.find((c) => c.last4 === card);
  if (known) return known.account_id;
  const hits = accounts.filter((a) => a.last4 === card);
  return hits.length === 1 ? hits[0].id : null;
}

/** An order and the receipt that paid it. A card fee on top becomes its own line. */
export function orderPaid(order: Obj, receipt: Obj): Obj {
  const amt = r2(receipt.paid_amount ?? receipt.total), fee = r2(amt - r2(order.total));
  const d = { ...order, kind: "invoice", paid: true, paid_on: receipt.paid_on || receipt.issue_date, paid_amount: amt, card_last4: receipt.card_last4 };
  if (fee > 0) { d.lines = [...order.lines, { name: "Card fee", qty: 1, unit_price: fee, amount: fee, tax_rate: 0 }]; d.net = r2(amt - r2(order.tax)); d.total = amt; }
  return d;
}

/**
 * What to do with one document.
 *   ignore                     nothing to keep
 *   hold                       an order, not paid yet
 *   attach {bill}              already in: put the PDF on it
 *   pay {bill, pay}            mark an open bill paid
 *   bill {lines, pay, ...}     a new bill
 * auto says whether pay or bill may happen with no person. why is the one
 * sentence a person reads when it may not.
 */
export function plan(doc: Obj, ctx: {
  from: string; checked: boolean; hasFile: boolean; today: string; starts: Record<string, string>; ukVat?: boolean;
  suppliers: Obj[]; senders: Obj[]; bills: Obj[]; held: Obj[]; cards: Obj[]; accounts: Obj[]; banksSeen?: Record<string, string[]>; receiptsOnly?: string[];
}): Obj {
  if (doc.kind === "other" || !doc.supplier || isOurs(doc.supplier)) return { do: "ignore" };
  const mine = ctx.senders.filter((s) => s.email === ctx.from);
  const supplier = mine.map((s) => ctx.suppliers.find((x) => x.id === s.supplier_id)).find((x) => x && sameName(doc.supplier, x.name))
    || ctx.suppliers.find((x) => cleanName(x.name) === cleanName(doc.supplier)) || ctx.suppliers.find((x) => sameName(doc.supplier, x.name)) || null;
  const rule = supplier ? mine.find((s) => s.supplier_id === supplier.id) : null;
  if (rule?.rule === "never") return { do: "ignore" };
  const sid = supplier?.id || null, cur = doc.currency;
  if (doc.kind === "credit") return { do: "none", supplier_id: sid, auto: false, why: "A credit note. Take it off the bill by hand" };
  if (!r2(doc.total) && !r2(doc.paid_amount)) return { do: "none", supplier_id: sid, auto: false, why: "No total could be read. Open it and add it by hand" };

  const found = findBill(doc, sid, ctx.bills);
  const payOf = (d: Obj) => (d.paid ? { on: d.paid_on || d.issue_date || ctx.today, amount: r2(d.paid_amount ?? d.total), card: d.card_last4, account_id: accountFor(d.card_last4, ctx.cards, ctx.accounts) } : null);

  if (doc.kind === "receipt") {
    const amt = r2(doc.paid_amount ?? doc.total);
    const theirs = ctx.bills.filter((b) => b.status !== "void" && b.status !== "draft" && (b.currency || "GBP") === cur && (sid ? b.supplier_id === sid : sameName(doc.supplier, b.supplier_name)));
    const open = theirs.filter((b) => ["to_pay", "partially_paid"].includes(b.status) && r2(Number(b.total) - Number(b.amount_paid || 0)) === amt);
    const pay = payOf({ ...doc, paid: true });
    const named = open.filter((b) => b === found?.bill);
    const one = named.length === 1 ? named[0] : open.length === 1 ? open[0] : null;
    if (one) {
      const why = !ctx.checked ? "Google could not confirm who sent this receipt" : !pay!.account_id ? (pay!.card ? `Which card ends ${pay!.card}?` : "The receipt does not say which card paid") : null;
      return { do: "pay", bill_id: one.id, supplier_id: sid, pay, auto: !why, why: why || "The receipt is for exactly what was owed" };
    }
    if (open.length > 1) return { do: "none", supplier_id: sid, auto: false, why: `${open.length} open bills are for this amount. Mark the right one paid` };
    const done = theirs.find((b) => b.status === "paid" && r2(b.amount_paid || b.total) === amt && (b === found?.bill || daysApart(b.paid_at || b.issue_date, pay!.on) <= 2));   // top ups of one amount come days apart, and each one is its own cost
    if (done) return { do: "attach", bill_id: done.id, supplier_id: sid };
    const orders = ctx.held.filter((h) => h.data?.currency === cur && sameName(doc.supplier, h.data?.supplier) && [h.data.total, ...(h.data.pay_options || [])].some((n: number) => r2(n) === amt) && amt >= r2(h.data.total));
    if (orders.length) {
      const h = orders[orders.length - 1];
      const hFrom = { ...ctx, from: h.from_email || ctx.from, checked: ctx.checked && h.checked !== false, hasFile: !!h.file_path, held: [] };
      return { ...plan(orderPaid(h.data, doc), hFrom), held_id: h.id };
    }
  }
  if (found) {
    const b = found.bill, gap = Math.abs(r2(doc.total) - r2(b.total));
    if (doc.kind === "receipt" || gap <= (found.by === "order" || doc.kind === "order" ? r2(b.total * 0.05) : 0)) {
      const pay = payOf(doc);
      // The invoice has come back marked paid.
      if (pay && b.status === "to_pay" && pay.amount === r2(b.total) && !Number(b.amount_paid)) {
        const ok = ctx.checked && pay.account_id;
        return { do: "pay", bill_id: b.id, supplier_id: sid, pay, auto: !!ok, why: ok ? "The invoice came back marked paid" : pay.card ? `Paid. Which card ends ${pay.card}?` : "Paid, but it does not say from where" };
      }
      return { do: "attach", bill_id: b.id, supplier_id: sid };
    }
    return { do: found.by === "number" ? "none" : "bill", ...(found.by === "order" ? newBill() : {}), supplier_id: sid, auto: false, why: `BILL-${b.bill_number} has the same ${found.by} but a different total` };
  }
  if (doc.kind === "order" && !doc.paid) return { do: "hold", supplier_id: sid };
  return newBill();

  function newBill(): Obj {
    const d = doc.kind === "receipt" ? { ...doc, paid: true, total: r2(doc.paid_amount ?? doc.total), tax: r2(doc.tax) } : doc;
    const b = buildLines(d), to = madeOutTo(d.bill_to), pay = payOf(d);
    const company = to === "UK" || to === "US" ? to : rule?.company || null;
    const issued = d.issue_date || d.paid_on;
    const twin = ctx.bills.find((x) => x.status !== "void" && sid && x.supplier_id === sid && (x.currency || "GBP") === cur && r2(x.total) === b.total && issued && daysApart(x.issue_date, issued) <= 10);
    const seen = (sid && ctx.banksSeen?.[sid]) || [];
    const no = [
      twin && `Looks like BILL-${twin.bill_number}: same supplier, same total`,
      !["GBP", "USD"].includes(cur) && `In ${cur || "an unknown currency"}. The books are in pounds and dollars`,
      d.bank_last4 && seen.length > 0 && !seen.includes(d.bank_last4) && "The bank details are not the ones they used before. Check with them first",
      !ctx.checked && "Google could not confirm who sent this",
      !supplier && "New supplier",
      to === "posup" && !rule?.posup_ok && "Made out to POSUP. Was it for ServOS?",
      !b.ok && "The lines do not add up to the total",
      supplier && rule?.rule !== "always" && "First one from this address",
      !d.number && "No invoice number, so it could be added twice",
      !ctx.hasFile && doc.kind !== "receipt" && "No PDF came with it",
      doc.kind === "receipt" && !(sid && ctx.receiptsOnly?.includes(sid)) && "A receipt with no bill",
      !company && "UK or US?",
      !issued ? "No date on it" : issued < (ctx.starts[company || (cur === "USD" ? "US" : "UK")] || "") ? "From before the books started" : issued > ctx.today && daysApart(issued, ctx.today) > 3 ? "The date is in the future" : null,
      pay && pay.amount !== b.total && "Part of it is paid",
      pay && !pay.account_id && (pay.card ? `Which card ends ${pay.card}?` : "Paid, but it does not say from where"),
      b.total >= AUTO_LIMIT && "1,000 or more",
      neverAuto({ payee: d.supplier }) && "Amazon always asks",
    ].filter(Boolean) as string[];
    const vat = b.tax > 0 && company === "UK" && to === "UK" && !!ctx.ukVat;
    return {
      do: "bill", auto: no.length === 0, why: no.slice(0, 2).join(". ") || null, reasons: no, supplier_id: sid,
      bill: { supplier_id: sid, supplier_ref: d.number || null, order_ref: d.order_number || null, ledger_company: company || (cur === "USD" ? "US" : "UK"), currency: cur, issue_date: issued || ctx.today, due_date: pay ? null : d.due_date,
        subtotal: b.net, tax_amount: b.tax, total: b.total, description: d.about, category: d.category, has_vat_invoice: vat, vat_reclaimable: vat },
      lines: b.lines, pay,
    };
  }
}
