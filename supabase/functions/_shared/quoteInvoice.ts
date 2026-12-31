// Shared: ensure exactly one invoice exists for a quote's one-off charges.
// Called when a quote is signed (creates it) and from the Stripe webhook
// (finds it and marks it paid). Returns the invoice row, or null when the
// quote has no one-off value to invoice.

export async function ensureInvoiceForQuote(supabase: any, q: any): Promise<any | null> {
  if (!q || Number(q.one_off_total || 0) <= 0) {
    // Legit for recurring-only quotes, but log it so a quote whose totals
    // weren't saved yet at sign-time doesn't vanish without a trace.
    if (q) console.log(`ensureInvoiceForQuote: Q-${q.quote_number} has no one-off total (${q.one_off_total}) — no invoice raised`);
    return null;
  }

  const { data: existing } = await supabase.from("invoices")
    .select("*").eq("quote_id", q.id).neq("status", "void")
    .order("invoice_number", { ascending: false }).limit(1);
  if (existing?.length) return existing[0];

  // Food hall (31 Dec 2026): the hall pays. A hall quote's lines are each for
  // a unit; a unit's own quote billed to its hall is all for that unit. The
  // invoice goes to the payer with each line named for its unit, grouped by
  // unit, so the hall reads one bill and each unit sees its own part.
  const payer = q.bill_to_company_id || q.company_id;
  const billedToHall = !!q.bill_to_company_id && q.bill_to_company_id !== q.company_id;

  const today = new Date().toISOString().slice(0, 10);
  const due = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  const { data: inv, error } = await supabase.from("invoices").insert({
    quote_id: q.id, company_id: payer, location_id: billedToHall ? null : q.location_id, contact_id: q.contact_id,
    status: "sent", issue_date: today, due_date: due,
    currency: q.currency || "GBP",
    subtotal: q.one_off_subtotal, tax_amount: q.tax_amount, total: q.one_off_total,
    notes: `Generated automatically from signed quote Q-${q.quote_number}.`,
    created_by: q.created_by,
  }).select().single();
  // Never fail silently: a missed invoice on a signed quote is money lost.
  if (error || !inv) {
    console.error(`ensureInvoiceForQuote: invoice insert failed for Q-${q.quote_number}:`, error?.message || "no row returned");
    return null;
  }

  const { data: lines } = await supabase.from("quote_line_items")
    .select("*").eq("quote_id", q.id).eq("billing_type", "one_off").order("sort");
  if (lines?.length) {
    const unitOf = (l: any) => l.unit_location_id || (billedToHall ? q.location_id : null) || null;
    const unitIds = [...new Set(lines.map(unitOf).filter(Boolean))];
    const names = new Map<string, string>();
    if (unitIds.length) {
      const { data: locs } = await supabase.from("locations").select("id, name, company_id, company:companies(name)").in("id", unitIds);
      // A unit that is one of the payer's own sites goes by its site name; a
      // unit company goes by its company name.
      for (const l of locs || []) names.set(l.id, l.company_id === payer ? l.name : ((l as any).company?.name || l.name));
    }
    // Units in the order they first appear, the hall's own lines last.
    const order = (l: any) => (unitOf(l) ? unitIds.indexOf(unitOf(l)) : 1e6);
    const sorted = unitIds.length ? [...lines].sort((a: any, b: any) => order(a) - order(b) || (a.sort ?? 0) - (b.sort ?? 0)) : lines;
    await supabase.from("invoice_line_items").insert(sorted.map((l: any, i: number) => ({
      invoice_id: inv.id,
      name: unitOf(l) && names.get(unitOf(l)) ? `${names.get(unitOf(l))} · ${l.name}` : l.name,
      description: l.description,
      qty: Number(l.qty) || 1,
      unit_price: (Number(l.unit_price) || 0) * (1 - (Number(l.discount) || 0) / 100),
      tax_rate: Number(l.tax_rate) || 0, sort: i,
      unit_location_id: unitOf(l),
    })));
  }
  return inv;
}

export async function quoteContactEmail(supabase: any, q: any): Promise<string> {
  if (!q?.contact_id) return "";
  const { data: c } = await supabase.from("contacts").select("email").eq("id", q.contact_id).maybeSingle();
  return c?.email || "";
}
