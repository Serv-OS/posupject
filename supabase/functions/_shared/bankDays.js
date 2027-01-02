// Days the banks are shut in England. PURE: the screens and the edge functions both use it.
const pad = (n) => String(n).padStart(2, '0');
const utc = (s) => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return Date.UTC(y, m - 1, d); };
const addDays = (s, n) => new Date(utc(s) + n * 86400000).toISOString().slice(0, 10);
const weekday = (s) => ((new Date(utc(s)).getUTCDay() + 6) % 7) + 1;

/** Bank holidays in England, worked out, so payday never lands on one. */
export function bankHolidays(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, e = b % 4, g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - Math.floor(b / 4) - g + 15) % 30;
  const k = Math.floor((a + 11 * h) / 319), l = (2 * e + 2 * Math.floor(c / 4) - (c % 4) - h + k + 32) % 7;
  const m = Math.floor((h - k + l + 90) / 25), easter = `${y}-${pad(m)}-${pad((h - k + l + m + 19) % 32)}`;
  const first = (mm) => { let d = `${y}-${pad(mm)}-01`; while (weekday(d) !== 1) d = addDays(d, 1); return d; };
  const last = (mm) => { let d = `${y}-${pad(mm)}-31`; while (weekday(d) !== 1) d = addDays(d, -1); return d; };
  const out = [addDays(easter, -2), addDays(easter, 1), first(5), last(5), last(8)];
  for (const d of [`${y}-01-01`, `${y}-12-25`, `${y}-12-26`]) { let x = d; while (weekday(x) > 5 || out.includes(x)) x = addDays(x, 1); out.push(x); }
  return out.sort();
}

/** The payday HMRC wants to see. Paid early because the usual day was a weekend
 *  or bank holiday: they want the usual day (data item 43). */
export function usualPayday(payday, day) {
  const [y, m, d] = payday.split('-').map(Number), last = new Date(Date.UTC(y, m, 0)).getUTCDate(), want = Math.min(Number(day) || d, last);
  if (want <= d || (d < 6) !== (want < 6)) return payday;
  const shut = bankHolidays(y), usual = `${y}-${pad(m)}-${pad(want)}`;
  for (let x = addDays(payday, 1); x <= usual; x = addDays(x, 1)) if (weekday(x) <= 5 && !shut.includes(x)) return payday;
  return usual;
}
