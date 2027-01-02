// Contract and offer letter templates: plain text with {{fields}} that are
// filled in for each person. Same idea and field names as ServOS Workforce
// (docTemplates.js), with the fields GOV.UK's day one list needs added.
import { fmtMoney } from './money.js';
import { MON_FRI } from './ukPay.js';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const long = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const nth = (n) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
export const dayWords = (list = MON_FRI) => {
  const d = [...list].sort((a, b) => a - b), run = d.length > 2 && d.every((x, i) => !i || x === d[i - 1] + 1);
  return run ? `${DAYS[d[0] - 1]} to ${DAYS[d[d.length - 1] - 1]}` : d.map(x => DAYS[x - 1]).join(', ').replace(/, ([^,]*)$/, ' and $1');
};
export const NOTICE = 'After one month, either side gives one week. After two years, ServOS gives one week for each full year worked, up to 12 weeks';

/** [field, what it is, an example] */
export const FIELDS = [['first_name', 'First name', 'Jordan'], ['full_name', 'Full name', 'Jordan Lee'], ['position', 'Job title', 'Support Engineer'], ['rate', 'Pay', '£30,000.00 a year'], ['contract_type', 'Full or part time', 'full time'],
  ['start_date', 'Start date', '1 July 2027'], ['weekly_hours', 'Hours a week', '40'], ['working_days', 'Working days', 'Monday to Friday'], ['hours_change', 'If hours change', 'Your hours do not change from week to week.'], ['business_name', 'Company', 'EXAMPLE COMPANY LIMITED'],
  ['place_of_work', 'Place of work', 'Your home address in the UK'], ['holiday_days', 'Holiday days', '28'], ['probation', 'Probation', 'There is no probation period.'], ['notice', 'Notice', NOTICE], ['sick_pay', 'Sick pay', 'Statutory Sick Pay only.'], ['payday', 'Payday', '26th'], ['today', "Today's date", '1 June 2027']];
export const SAMPLE = Object.fromEntries(FIELDS.map(([k, , v]) => [k, v]));

export const BUILT_IN = [
  { id: 'builtin-contract', kind: 'contract', builtin: true, name: 'Standard contract', body: `STATEMENT OF MAIN TERMS OF EMPLOYMENT

Employer: {{business_name}} ("we", "us")
Employee: {{full_name}} ("you")
Date: {{today}}

1. Your job
Your job title is {{position}}. It is a {{contract_type}} job.

2. Start date
Your employment starts on {{start_date}}. Your continuous employment is counted from the same date. The job is permanent, until you or we end it.

3. Where you work
{{place_of_work}}. We will talk to you before asking you to work anywhere else. You will not have to work outside the UK for more than a month at a time.

4. Hours
You work {{weekly_hours}} hours a week, {{working_days}}. {{hours_change}}

5. Pay
Your pay is {{rate}}, before tax and other deductions. We pay you once a month, on the {{payday}}, or the working day before if that is a weekend or bank holiday. We pay back expenses we have agreed, with a receipt.

6. Holiday
You get {{holiday_days}} days of paid holiday a year, including bank holidays. In your first year you get a share of it, from your start date. Ask for holiday in the system and wait for a yes before you book anything. When you leave, we pay you for holiday you earned and did not take, and take back holiday you took and had not earned.

7. Sick days
If you cannot work, tell your manager before you were due to start, or as soon as you can. Log it in the system. If you are off for more than 7 days in a row, send us a fit note. Pay when you are sick: {{sick_pay}}

8. Other paid leave
You can take the family and other leave the law gives you, such as maternity, paternity, adoption, shared parental, parental bereavement and neonatal care leave. Ask us and we will explain what applies to you.

9. Probation
{{probation}}

10. Notice
{{notice}}. In the first month no notice is needed. Either side can end the job straight away for gross misconduct or a serious breach.

11. Pension
We put you into a workplace pension if the law says we must. You can also ask to join. You pay 5% and we pay 3% of the part of your pay the law counts. You can leave it at any time.

12. Training
There is no training you have to do before or during this job, unless we tell you in writing. We pay for any training we ask you to do.

13. Other benefits
There are no other benefits unless we tell you in writing.

14. Problems at work
If you are unhappy about something, or you disagree with a disciplinary decision, tell a director in writing. We follow the Acas Code of Practice on disciplinary and grievance procedures, and you can bring someone with you. These steps are not part of your contract.

15. Collective agreements
No collective agreement affects this job.

16. Changes
We will tell you in writing about any change to these terms, within one month of the change at the latest.

By signing, you agree to these terms.` },
  { id: 'builtin-offer', kind: 'offer', builtin: true, name: 'Standard offer letter', body: `Dear {{first_name}},

We would like to offer you the job of {{position}} at {{business_name}}.

Pay: {{rate}}
Type of job: {{contract_type}}
Start date: {{start_date}}

The offer depends on us checking that you can work in the UK. Once you accept, we will ask for a few details and show you your contract.

We are really pleased to have you joining us.

{{business_name}}` },
];
/** Your own first, the ready made ones last, as Workforce does. */
export const templatesOf = (saved = [], kind) => [...saved.filter(t => t.active !== false), ...BUILT_IN].filter(t => !kind || t.kind === kind);

const TOKEN = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
export const merge = (body, vars) => String(body || '').replace(TOKEN, (all, k) => (vars[k] != null && vars[k] !== '' ? String(vars[k]) : all));
/** Fields this text uses that have nothing to go in them, in plain words. */
export function gaps(body, vars) {
  const used = [...new Set([...String(body || '').matchAll(TOKEN)].map(m => m[1]))], name = (k) => FIELDS.find(f => f[0] === k)?.[1];
  return used.filter(k => vars[k] == null || vars[k] === '').map(k => (name(k) ? name(k) : `{{${k}}}, which is not a field`));
}

export const rateWords = (t) => (t.pay_type === 'hourly' ? (t.hourly_rate ? `${fmtMoney(Number(t.hourly_rate), 'GBP')} an hour` : '') : t.annual_salary ? `${fmtMoney(Number(t.annual_salary), 'GBP')} a year` : '');
/** The terms of one job as the words that go in the contract. */
export function varsFor({ name, terms: t, employer = {}, today }) {
  const m = Number(t.probation_months || 0), sick = Number(t.full_sick_days || 0);
  return { first_name: String(name || '').trim().split(/\s+/)[0], full_name: String(name || '').trim(), position: t.job_title, rate: rateWords(t), contract_type: Number(t.weekly_hours) >= 35 ? 'full time' : 'part time', start_date: t.start_date ? long(t.start_date) : '',
    weekly_hours: t.weekly_hours, working_days: t.work_days?.length ? dayWords(t.work_days) : '', hours_change: t.hours_vary ? 'Your hours can change from week to week. We agree them with you beforehand.' : 'Your hours do not change from week to week. We will ask you first if we need extra hours.',
    business_name: employer.legal_name, place_of_work: t.place_of_work, holiday_days: t.holiday_days, notice: t.notice, sick_pay: sick ? `full pay for the first ${sick} sick days in a year, then Statutory Sick Pay.` : 'Statutory Sick Pay only.',
    probation: m ? `Your first ${m === 1 ? 'month is' : `${m} months are`} a probation period. We will look at how things are going with you before it ends. The notice in section 10 applies, and everything else in this contract is the same.` : 'There is no probation period.', payday: nth(Number(employer.payday || 26)), today: long(today) };
}

/** Put a field where the cursor is. */
export function insertAt(body, token, start, end) {
  const b = String(body || ''), a = Number.isInteger(start) ? Math.min(start, b.length) : b.length, z = Number.isInteger(end) ? Math.max(a, Math.min(end, b.length)) : a, t = `{{${token}}}`;
  return { body: b.slice(0, a) + t + b.slice(z), caret: a + t.length };
}
/** An uploaded Word or text file as plain text. The Word reader only loads when it is needed. */
export async function readFile(file) {
  const name = String(file?.name || '').toLowerCase();
  if (/\.(txt|md)$/.test(name)) return { text: await file.text() };
  if (name.endsWith('.docx')) { const mod = await import('mammoth/mammoth.browser.min.js'), r = await (mod.default || mod).extractRawText({ arrayBuffer: await file.arrayBuffer() }); return { text: String(r?.value || '').replace(/\n{3,}/g, '\n\n').trim() }; }
  return { error: name.endsWith('.doc') ? 'This is an old Word file. In Word, save it as a .docx, then add that.' : name.endsWith('.pdf') ? 'A PDF cannot be read here. Add the Word version, or paste the words in.' : 'Add a Word (.docx) or text file.' };
}

/** A heading is a short line that is numbered, or all capitals. */
export const isHeading = (l) => /^\d{1,2}\.\s\S/.test(l) && l.length < 60 || (/[A-Z]/.test(l) && l === l.toUpperCase() && l.length < 70);

// The built in PDF letters only cover Western Europe. A name like Łukasz needs a
// font of our own, which is big, so it is only fetched when it is needed.
const PLAIN = /^[\x00-\xFF\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178]*$/;
export const needsFont = (s) => !PLAIN.test(String(s || '').normalize('NFC'));
async function ourFont(bold) {
  const { default: url } = bold ? await import('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf?url') : await import('dejavu-fonts-ttf/ttf/DejaVuSans.ttf?url'), r = await fetch(url);
  if (!r.ok) throw new Error('The contract could not be made. Check your signal and try again.');
  const b = new Uint8Array(await r.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s;
}

/** The signed copy: the exact words, then who signed and when. */
export async function contractPdf({ text: words, signature: sig, title = 'Contract' }, font = ourFont) {
  const text = String(words || '').normalize('NFC'), signature = sig && { ...sig, name: String(sig.name).normalize('NFC') };
  const { jsPDF } = await import('jspdf'), doc = new jsPDF({ unit: 'pt', format: 'a4' }), W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  let face = 'helvetica';
  if (needsFont(text + (signature?.name || ''))) { const both = await Promise.all([font(false), font(true)]); both.forEach((f, i) => { doc.addFileToVFS(`own${i}.ttf`, f); doc.addFont(`own${i}.ttf`, 'own', i ? 'bold' : 'normal'); }); face = 'own'; }
  let y = 60; const room = (n) => { if (y + n > H - 60) { doc.addPage(); y = 60; } };
  const put = (line, bold, size = 10.5) => { doc.setFont(face, bold ? 'bold' : 'normal'); doc.setFontSize(size); for (const part of doc.splitTextToSize(line, W - 110)) { room(15); doc.text(part, 55, y); y += 15; } };
  for (const l of text.split('\n')) { if (!l.trim()) { y += 8; continue; } if (isHeading(l)) { room(48); y += 2; } put(l, isHeading(l)); }
  if (signature) { room(80); y += 18; doc.setDrawColor(200); doc.line(55, y - 8, W - 55, y - 8); y += 10; put(`Signed by ${signature.name}`, true, 12);
    put(`Typed and confirmed while logged in, on ${new Date(signature.signedAt).toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/London' })} UK time.`); }
  const n = doc.getNumberOfPages(); for (let i = 1; i <= n; i++) { doc.setPage(i); doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(120); doc.text(`${title}, page ${i} of ${n}`, 55, H - 32); }
  return doc;
}
export async function downloadContract(x) { (await contractPdf(x)).save(`${x.title || 'Contract'}${x.signature ? `, signed by ${x.signature.name}` : ''}.pdf`); }
