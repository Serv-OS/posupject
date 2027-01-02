// The workplace pension: the letters the law asks for, and how long someone can
// be held off joining. PURE: the screens and the edge function both use it.
//
// Sources (read 1 Jan 2027):
//  * The Pensions Regulator, detailed guidance 3a, 5, 6, 7 and 10
//  * Nest employer payroll guide, version 13
//
// Nothing here may push anyone to leave. Only the person can choose that, and
// they do it with Nest, not with us (Pensions Act 2008, sections 50 and 54).
export const BANDS = { 2026: { lower: 520, trigger: 833, upper: 4189, lowerYear: 6240, triggerYear: 10000 } };

const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const ymd = (s) => String(s).slice(0, 10).split('-').map(Number);
export const plusDays = (s, n) => { const [y, m, d] = ymd(s); return iso(Date.UTC(y, m - 1, d + n)); };
/** Calendar months on. 30 November and 3 months is 28 February. */
export function plusMonths(s, n) { const [y, m, d] = ymd(s), last = new Date(Date.UTC(y, m + n, 0)).getUTCDate(); return iso(Date.UTC(y, m - 1 + n, Math.min(d, last))); }
/** The tax month a date is in, from a 6th to a 5th. Nest calls it the earnings period. */
export function taxMonthOf(s) { const [y, m, d] = ymd(s), from = iso(Date.UTC(y, d >= 6 ? m - 1 : m - 2, 6)); return { from, to: plusDays(plusMonths(from, 1), -1) }; }
export const longDate = (s) => new Date(`${String(s).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * The days someone can be held off until. Always a 6th, so a whole month is in or out.
 *  start: their first day, or the day staff duties began if that is later
 *  lastPayday: the last payday they were in, if any. They have then been looked at
 *    before, and the three months run from the first day of the next tax month
 *  delayed: the day an earlier wait ended or ends. Two waits can never join up
 */
export function delayChoices({ start, lastPayday = null, delayed = null, today }) {
  const base = lastPayday ? plusDays(taxMonthOf(lastPayday).to, 1) : start, limit = plusMonths(base, 3);
  if (!base || today > plusDays(base, 43) || (delayed && delayed >= base)) return [];
  const out = [];
  for (let d = plusDays(taxMonthOf(base).to, 1); d <= limit; d = plusMonths(d, 1)) out.push(d);
  return out;
}

const money = (n) => `£${Number(n).toLocaleString('en-GB')}`;
/** What anyone not in the pension is told they can ask for. The same words in every letter. */
const rights = (b) => [`If you are 16 to 74 and not in the pension, you can ask to join at any time.`,
  { list: [`If you earn more than ${money(b.lower)} a month (${money(b.lowerYear)} a year), now or later, we must put you in and pay into it too.`,
    `If you earn ${money(b.lower)} a month or less, we must still set up a pension for you if you ask, but we do not have to pay into it.`] },
  'To ask, press Ask to join under My pay in ServOS, or write to us. A letter has to be signed by you. An email or a message has to say that you sent it yourself.'];

/** One letter. kind: joined, can_ask or delayed. Returns { subject, blocks, text }. */
export function pensionLetter({ kind, name, company, date, type = 'AE', until, today, year = 2026 }) {
  const b = BANDS[year] || BANDS[2026], past = date && date <= today;
  const body = kind === 'joined' ? [
    type === 'AE' ? `You ${past ? 'have been' : 'will be'} put into a workplace pension from ${longDate(date)}. It is with Nest, the pension scheme the government set up. The law says we have to do this for staff who are 22 or over, under State Pension age, and paid more than ${money(b.trigger)} in the month.`
      : `You asked to join our workplace pension, so you ${past ? 'have been' : 'will be'} put into it from ${longDate(date)}. It is with Nest, the pension scheme the government set up.`,
    { head: 'What goes in' }, `Each payday, on the part of your pay between ${money(b.lower)} and ${money(b.upper)} a month:`,
    { list: ['4% is taken from your pay', 'the government adds 1%, as tax relief', `${company} pays 3%`] },
    'That is 8% in all. These are the lowest rates the law allows, in full. Your payslip shows the amounts.',
    { head: 'You do not need to do anything' }, 'Nest will write to you with your Nest ID, so you can see your pension online.',
    { head: 'You have the right to leave' },
    ...(type === 'WWQE' ? ['If you change your mind within 30 days, you can cancel with Nest and get back anything taken from your pay.']
      : ['You can opt out in the first month. Anything taken from your pay is then paid back to you by us, and you are treated as if you had not joined this time.',
        { list: ['The month is set by regulation 9(2) and (3) of the Occupational and Personal Pension Schemes (Automatic Enrolment) Regulations 2010. It starts once you are in the pension and have this letter. Nest will write and tell you the exact dates.',
          'The opt out form comes from Nest, not from us. Use your Nest ID at www.nestpensions.org.uk, or phone them.', 'A paper form has to be signed by you. Online or by phone, you have to confirm that it is you.'] }]),
    'After that, you can stop paying in whenever you like. Tell Nest or tell us. What is already in stays in your pension.',
    { head: 'If you leave, you can come back' }, 'We must put you back in if you ask, once in any 12 months. We will also normally put you back in about every three years, if the rules above fit you then. You can leave again if you wish.',
    { head: 'Anyone not in the pension' }, ...rights(b),
  ] : kind === 'delayed' ? [
    `We have put off looking at whether you must join our workplace pension until ${longDate(until)}.`,
    `On ${longDate(until)}, if you are 22 or over, under State Pension age, and paid more than ${money(b.trigger)} in the month, we will put you into it automatically. You do not need to do anything.`,
    { head: 'You do not have to wait' }, ...rights(b),
  ] : [
    'We have a workplace pension with Nest, the pension scheme the government set up. The law does not make us put you into it at the moment, because of your age or what you were paid this month.',
    `If that changes, we will put you in automatically and write to you. That happens when you are 22 or over, under State Pension age, and paid more than ${money(b.trigger)} in a month.`,
    { head: 'You can ask to join' }, ...rights(b),
  ];
  const blocks = [`Dear ${name},`, ...body, { head: 'Where to read more' }, 'www.nestpensions.org.uk and www.moneyhelper.org.uk, which is free and run by the government.', `From ${company}`];
  return { subject: { joined: 'Your workplace pension', delayed: 'Your workplace pension: when we will look at it', can_ask: 'Your right to join our workplace pension' }[kind], blocks, text: letterText(blocks) };
}
const letterText = (blocks) => blocks.map(b => (typeof b === 'string' ? b : b.head ? b.head.toUpperCase() : b.list.map(x => `• ${x}`).join('\n'))).join('\n\n');

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const letterHtml = (blocks) => `<div style="font-family:Arial,sans-serif;font-size:16px;color:#222;max-width:600px;line-height:1.5">${blocks.map(b => (typeof b === 'string' ? `<p>${esc(b)}</p>` : b.head ? `<p style="margin:24px 0 0"><b>${esc(b.head)}</b></p>` : `<ul>${b.list.map(x => `<li style="margin:6px 0">${esc(x)}</li>`).join('')}</ul>`)).join('\n')}</div>`;
