// Food hall bills (31 Dec 2026): the pure rules, tested in src/lib/hallBilling.test.js.
//
// A food hall pays ONE schedule for all its units (recurring_invoices.is_group).
// Each line names its unit (unit_location_id, unit_name) and starts_on, that
// unit's go live day. A run bills the period [next_run, the next run):
//
//   • a line not started by the end of the period is left out
//   • a line that starts inside the period pays the part from its start day
//   • a line that started before the period and was never billed pays the
//     missed part of the period before too (a unit that went live after the
//     schedule's last bill), then this period in full
//   • a line with ends_on (the unit moved to paying itself, or left) stops
//     from that day; a part period is charged up to it
//
// A part is days used / days in that whole period, so 10 to 31 January is
// 22 of 31 days. billed_once is set on a line after its first bill, so the
// catch up happens once.

export type GroupLine = {
  name: string; description?: string | null; qty?: number; unit_price?: number; tax_rate?: number | null;
  product_id?: string | null; unit_location_id?: string | null; unit_name?: string | null; quote_id?: string | null;
  starts_on?: string | null; ends_on?: string | null; billed_once?: boolean;
};
export type BillLine = { name: string; description: string | null; qty: number; unit_price: number; tax_rate: number | null; unit_location_id: string | null; product_id?: string | null };

const DAY = 86400000;
const t = (iso: string) => Date.parse(String(iso).slice(0, 10) + "T00:00:00Z");
const days = (a: string, b: string) => Math.round((t(b) - t(a)) / DAY);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const r2 = (n: number) => Math.round(n * 100) / 100;

function shift(fromIso: string, frequency: string, dayOfMonth: number, sign: 1 | -1): string {
  const d = new Date(t(fromIso));
  const months = (frequency === "annual" ? 12 : frequency === "quarterly" ? 3 : 1) * sign;
  return iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, Math.min(Math.max(1, dayOfMonth || 1), 28)));
}
/** The run after this one (as invoice-recurring's advance). */
export const nextRun = (fromIso: string, frequency: string, dayOfMonth: number) => shift(fromIso, frequency, dayOfMonth, 1);
/** The regular run before this date. */
export const prevRun = (fromIso: string, frequency: string, dayOfMonth: number) => shift(fromIso, frequency, dayOfMonth, -1);

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "10 Jan" */
export function shortDay(isoDay: string): string {
  const d = new Date(t(isoDay));
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
}

function billLine(l: GroupLine, price: number, from: string | null, toIncl: string | null): BillLine {
  const unit = String(l.unit_name || "").trim();
  const range = from && toIncl ? ` (${shortDay(from)} to ${shortDay(toIncl)})` : "";
  return {
    name: `${unit ? `${unit} · ` : ""}${l.name || "Item"}${range}`,
    description: l.description || null,
    qty: Number(l.qty) || 1,
    unit_price: r2(price),
    tax_rate: l.tax_rate == null ? null : Number(l.tax_rate),
    unit_location_id: l.unit_location_id || null,
    product_id: l.product_id || null,
  };
}

/**
 * What one run of a food hall schedule bills, and the lines to save back.
 * periodStart = the schedule's next_run.
 */
export function groupRun(lines: GroupLine[], periodStart: string, frequency: string, dayOfMonth: number): { bill: BillLine[]; saved: GroupLine[] } {
  const periodEnd = nextRun(periodStart, frequency, dayOfMonth);          // first day NOT in this period
  const fullLen = days(prevRun(periodEnd, frequency, dayOfMonth), periodEnd); // a whole period ending there
  const bill: BillLine[] = [];
  const saved: GroupLine[] = [];
  for (const l of Array.isArray(lines) ? lines : []) {
    const price = Number(l.unit_price) || 0;
    const start = l.starts_on ? String(l.starts_on).slice(0, 10) : null;
    const end = l.ends_on ? String(l.ends_on).slice(0, 10) : null;
    // Not live yet, or starts after this period.
    if (!start || start >= periodEnd) { saved.push(l); continue; }
    // Stopped before this period: nothing more, ever.
    if (end && end <= periodStart) { saved.push(l); continue; }

    // A missed part before this period (went live after the last bill).
    if (!l.billed_once && start < periodStart) {
      const prevStart = prevRun(periodStart, frequency, dayOfMonth);
      const prevLen = days(prevStart, periodStart);
      const from = start;
      const used = days(from, periodStart);
      bill.push(billLine(l, price * used / prevLen, from, iso(t(periodStart) - DAY)));
    }
    // This period: from the later of its start and the period's, to the earlier of its end and the period's.
    const from = start > periodStart ? start : periodStart;
    const to = end && end < periodEnd ? end : periodEnd;
    const used = days(from, to);
    if (used > 0) {
      const whole = from === periodStart && to === periodEnd && days(periodStart, periodEnd) === fullLen;
      bill.push(whole ? billLine(l, price, null, null) : billLine(l, price * used / fullLen, from, iso(t(to) - DAY)));
    }
    saved.push({ ...l, billed_once: true });
  }
  // Grouped by unit (the hall's own lines last), in the order they came.
  const order = new Map<string, number>();
  bill.forEach((b) => { const k = b.unit_location_id || "~"; if (!order.has(k)) order.set(k, order.size); });
  const rank = (b: BillLine) => (b.unit_location_id ? order.get(b.unit_location_id)! : 1e6);
  return { bill: bill.map((b, i) => [b, i] as const).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([b]) => b), saved };
}

/** Each unit's own amount on a set of invoice lines, tax included: { location_id: amount }. */
export function unitAmounts(lines: { unit_location_id?: string | null; qty?: number; unit_price?: number; tax_rate?: number | null }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of lines || []) {
    if (!l.unit_location_id) continue;
    const v = (Number(l.qty) || 1) * (Number(l.unit_price) || 0) * (1 + (Number(l.tax_rate) || 0) / 100);
    out[l.unit_location_id] = r2((out[l.unit_location_id] || 0) + v);
  }
  return out;
}

/**
 * The bills a food hall unit sees on its Back Office Billing page: its own
 * part of each hall invoice it is on, marked paid by the hall, with no pay
 * button and nothing left for the unit to pay.
 */
export function unitHallInvoices(invoices: any[], locationId: string, hallName: (companyId: string) => string, visible: string[], today: string) {
  return (invoices || [])
    .filter((i) => Array.isArray(i.unit_location_ids) && i.unit_location_ids.includes(locationId) && visible.includes(i.status))
    .map((i) => {
      const amount = Number(i.unit_amounts?.[locationId]) || 0;
      const total = Number(i.total) || 0;
      const owed = Math.max(0, total - (Number(i.amount_paid) || 0) - (Number(i.amount_credited) || 0) - (Number(i.amount_allocated) || 0));
      const status = i.status === "paid" || owed <= 0.004 ? "paid" : (i.due_date && String(i.due_date).slice(0, 10) < today ? "overdue" : "open");
      const by = String(hallName(i.company_id) || "your food hall");
      return {
        id: i.id,
        number: `INV-${i.invoice_number} paid by ${by}`.slice(0, 40),
        issue_date: i.issue_date || null,
        due_date: i.due_date || null,
        total: amount,
        balance: 0,
        currency: i.currency || "GBP",
        status,
        site_wide: false,
        pay_url: null,
        paid_by: by,
        autopay_status: null,
      };
    });
}

/** A unit's share of what is still owed on a hall invoice (its amount times the part left unpaid). */
export function unitShareOwed(inv: any, locationId: string, owed: number): number {
  const total = Number(inv?.total) || 0;
  const mine = Number(inv?.unit_amounts?.[locationId]) || 0;
  if (total <= 0 || mine <= 0 || owed <= 0) return 0;
  return r2(mine * Math.min(1, owed / total));
}
