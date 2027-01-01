// When the AI may book a bank line by itself, and when it must ask (Peter's
// Money plan, 1 Jan 2027). The rules are code, not the AI's own opinion: the AI
// can point at an invoice, but the amount, the currency and the name are
// checked here before anything is booked.
//
// By itself:
//   money in   the amount is exactly what one invoice asks for, and either the
//              reference names that invoice, or the payer is that customer and
//              no other invoice of theirs is for the same amount
//   money out  the amount is exactly one open bill's, from that supplier,
//              and under the limit; or one bill already marked paid from
//              this same account within a week (its receipt came by email)
// Asks: everything else. Always asks for Amazon (it could be anyone's), for
// anything a person has undone, and for investment, loans and tax.
//
// The pure part has no imports, so the app's tests run the same code.

type Obj = Record<string, any>;
export const AUTO_LIMIT = 1000;
const r2 = (n: unknown) => Math.round(Number(n || 0) * 100) / 100;
const ccy = (x: Obj) => x?.currency || "GBP";

export function cleanName(s: unknown): string {
  return String(s || "").toUpperCase()
    .replace(/\b(LTD|LIMITED|PLC|LLC|INC|UK|GBP|CARD PAYMENT|CARD|PAYMENT|DD|BGC|FPS|VISA|MASTERCARD|AMEX|CONTACTLESS)\b/g, " ")
    .replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}
// "Bagelbox" and "Bagel Box Retail" are the same name once spaces go. Short
// names are never enough on their own.
export function sameName(a: unknown, b: unknown): boolean {
  const x = cleanName(a).replace(/ /g, ""), y = cleanName(b).replace(/ /g, "");
  if (Math.min(x.length, y.length) < 4) return false;
  return x.includes(y) || y.includes(x);
}
export const neverAuto = (t: Obj) => /\b(AMAZON|AMZN)\b/i.test(`${t.payee || ""} ${t.description || ""}`);

export function namesInvoice(text: unknown, number: unknown): boolean {
  if (number == null) return false;
  const s = String(text || "").toUpperCase(), n = String(number);
  if (new RegExp(`INV[\\s#:-]*0*${n}(?!\\d)`).test(s)) return true;
  return n.length >= 4 && new RegExp(`(^|\\D)${n}(?!\\d)`).test(s);
}

export const owed = (i: Obj) => r2(Number(i.total || 0) - Number(i.amount_paid || 0) - Number(i.amount_credited || 0) - Number(i.amount_allocated || 0));

/** What to do with one line by itself, or null to ask.
 *  invoices: open ones. paid: already marked paid and not linked to a bank line. */
export function decide(t: Obj, ctx: { invoices: Obj[]; paid: Obj[]; bills: Obj[]; paidBills?: Obj[] }): { type: "invoice" | "invoice_paid" | "bill" | "bill_paid"; id: string; why: string } | null {
  if (t.reconciled || t.auto_off || t.status === "pending" || neverAuto(t)) return null;
  const amt = r2(t.amount);
  const text = `${t.payee || ""} ${t.description || ""}`;
  if (amt > 0) {
    const all = [
      ...ctx.invoices.filter((i) => ccy(i) === ccy(t) && owed(i) > 0).map((i) => ({ i, type: "invoice" as const, want: owed(i) })),
      // Paid by card already has its own money coming, so it is not this line.
      ...ctx.paid.filter((i) => ccy(i) === ccy(t) && !(i.stripe_paid_sessions || []).length && i.paid_into !== "posup")
        .map((i) => ({ i, type: "invoice_paid" as const, want: r2(i.amount_paid || i.total) })),
    ];
    const named = all.filter((x) => namesInvoice(t.description, x.i.invoice_number));
    if (named.length) {
      // The reference names an invoice: it is that one or a person decides.
      if (named.length > 1 || named[0].want !== amt) return null;
      return { type: named[0].type, id: named[0].i.id, why: `The reference says INV-${named[0].i.invoice_number} and the amount is exact` };
    }
    // A number that is some other invoice's means the payer meant something else.
    if (/\bINV[\s#:-]*\d+/i.test(text)) return null;
    const theirs = all.filter((x) => x.want === amt && sameName(t.payee, x.i.company_name));
    if (theirs.length !== 1) return null;
    return { type: theirs[0].type, id: theirs[0].i.id, why: `${theirs[0].i.company_name} has one invoice for exactly this amount, INV-${theirs[0].i.invoice_number}` };
  }
  if (amt < 0) {
    const near = (b: Obj) => Math.abs(Date.parse(String(b.paid_at).slice(0, 10)) - Date.parse(String(t.booking_date).slice(0, 10))) <= 7 * 86400000;
    const already = (ctx.paidBills || []).filter((b) => ccy(b) === ccy(t) && b.bank_account_id && b.bank_account_id === t.account_id && r2(b.amount_paid || b.total) === -amt && near(b) && sameName(t.payee, b.supplier_name));
    const open = ctx.bills.filter((b) => ccy(b) === ccy(t) && r2(Number(b.total) - Number(b.amount_paid || 0)) === -amt && sameName(t.payee, b.supplier_name));
    if (already.length === 1 && !open.length) return { type: "bill_paid", id: already[0].id, why: `BILL-${already[0].bill_number} from ${already[0].supplier_name} was paid from this account for exactly this amount` };
    if (-amt >= AUTO_LIMIT || already.length) return null;
    if (open.length !== 1) return null;
    return { type: "bill", id: open[0].id, why: `${open[0].supplier_name} has one open bill for exactly this amount` };
  }
  return null;
}

/** Books a line to an invoice: pays an open one, or links to one already paid. */
export async function bookInvoice(admin: any, txn: Obj, inv: Obj, by: { by: string; id?: string | null; why?: string | null }): Promise<{ ok: boolean; reason?: string; result?: any }> {
  const stamp = { booked_by: by.by, booked_by_id: by.id || null, booked_at: new Date().toISOString(), booked_why: by.why || null };
  let result: any = null;
  if (inv.status !== "paid") {
    // The bank line's own key is the payment reference, so the same line can
    // never be booked twice.
    const { data, error } = await admin.rpc("record_invoice_payment", { p_invoice_id: inv.id, p_amount: Number(txn.amount), p_session_id: `bank:${txn.dedup_key}` });
    if (error) throw new Error(error.message);
    if (!data?.recorded && data?.reason !== "repeat") return { ok: false, reason: data?.reason, result: data };
    result = data;
  } else {
    const { data: taken } = await admin.from("bank_transactions").select("id").eq("matched_type", "invoice").eq("matched_id", inv.id).limit(1);
    if (taken?.length) return { ok: false, reason: "already_linked" };
  }
  const { error: e2 } = await admin.from("bank_transactions").update({ reconciled: true, matched_type: "invoice", matched_id: inv.id, ...stamp }).eq("id", txn.id).eq("reconciled", false);
  if (e2) throw new Error(e2.message);
  return { ok: true, result };
}

/** Runs after every sync. Returns how many lines were booked. */
export async function autoBook(admin: any): Promise<number> {
  const { data: txns } = await admin.from("bank_transactions").select("*").eq("reconciled", false).eq("auto_off", false).order("booking_date").limit(500);
  if (!txns?.length) return 0;
  const [inv, paid, bills, linked, pb, pbl, accs] = await Promise.all([
    admin.from("invoices").select("*, company:companies(name)").in("status", ["sent", "viewed"]).limit(1000),
    admin.from("invoices").select("*, company:companies(name)").eq("status", "paid").order("paid_at", { ascending: false }).limit(1000),
    admin.from("bills").select("*, supplier:inv_suppliers(name)").in("status", ["to_pay", "partially_paid"]).limit(500),
    admin.from("bank_transactions").select("matched_id").eq("matched_type", "invoice").not("matched_id", "is", null).limit(5000),
    admin.from("bills").select("*, supplier:inv_suppliers(name)").eq("status", "paid").not("paid_from_id", "is", null).order("paid_at", { ascending: false }).limit(1000),
    admin.from("bank_transactions").select("matched_id").eq("matched_type", "bill").not("matched_id", "is", null).limit(5000),
    admin.from("ledger_accounts").select("id, bank_account_id").eq("owner", "servos").not("bank_account_id", "is", null),
  ]);
  // Without the whole picture "only one fits" cannot be known, so do nothing.
  for (const q of [inv, paid, bills, linked, pb, pbl, accs]) if (q.error) throw new Error(q.error.message);
  const taken = new Set((linked.data || []).map((x: Obj) => x.matched_id));
  const named = (rows: Obj[]) => (rows || []).map((i) => ({ ...i, company_name: i.company?.name }));
  let invoices: Obj[] = named(inv.data), paidOpen: Obj[] = named(paid.data).filter((i) => !taken.has(i.id));
  let open: Obj[] = (bills.data || []).map((b: Obj) => ({ ...b, supplier_name: b.supplier?.name }));
  const billTaken = new Set((pbl.data || []).map((x: Obj) => x.matched_id)), bankOf = new Map((accs.data || []).map((a: Obj) => [a.id, a.bank_account_id]));
  let paidBills: Obj[] = (pb.data || []).filter((b: Obj) => !billTaken.has(b.id)).map((b: Obj) => ({ ...b, supplier_name: b.supplier?.name, bank_account_id: bankOf.get(b.paid_from_id) }));
  let done = 0;
  for (const t of txns) {
    const d = decide(t, { invoices, paid: paidOpen, bills: open, paidBills });
    if (!d) continue;
    try {
      if (d.type === "bill" || d.type === "bill_paid") {
        const b = [...open, ...paidBills].find((x) => x.id === d.id)!;
        const { error } = d.type === "bill_paid" ? { error: null } : await admin.from("bills").update({ status: "paid", amount_paid: b.total, paid_at: t.booking_date, payment_method: "bank", payment_reference: t.dedup_key }).eq("id", b.id).in("status", ["to_pay", "partially_paid"]);
        if (error) throw new Error(error.message);
        const { error: e2 } = await admin.from("bank_transactions").update({ reconciled: true, matched_type: "bill", matched_id: b.id, booked_by: "ai", booked_at: new Date().toISOString(), booked_why: d.why }).eq("id", t.id);
        if (e2) throw new Error(e2.message);
      } else {
        const i = [...invoices, ...paidOpen].find((x) => x.id === d.id)!;
        const r = await bookInvoice(admin, t, i, { by: "ai", why: d.why });
        if (!r.ok) continue;
      }
      invoices = invoices.filter((x) => x.id !== d.id); paidOpen = paidOpen.filter((x) => x.id !== d.id); open = open.filter((x) => x.id !== d.id); paidBills = paidBills.filter((x) => x.id !== d.id);
      done++;
    } catch (e) { console.error("auto book", t.id, (e as Error).message); }
  }
  return done;
}
