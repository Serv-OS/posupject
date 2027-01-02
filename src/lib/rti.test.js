import { describe, expect, it } from 'vitest';
import { allowanceToTell, cleanNino, emptyMonths, employerMissing, epsInner, exampleReport, fpsInner, hoursBand, makeBody, monthState, outcome, payReport, personMissing, plainErrors, pollUrl, readReply, reportWhat, splitAddress, splitName, splitTaxCode, submitXml, taxMonthDates, ukToday } from '../../supabase/functions/_shared/rti.js';
import { usualPayday } from '../../supabase/functions/_shared/bankDays.js';
import { ask, submit } from '../../supabase/functions/_shared/hmrcPost.js';

const employer = { paye_reference: '123/AB456', accounts_office_ref: '123PA00012345', hmrc_vendor_id: '0123', payday: 26, claim_allowance: true };
const person = (id, x = {}) => ({ user_id: id, payroll_no: Number(id.slice(1)), first_names: 'Sam', last_name: 'Example', dob: '1990-05-05', gender: 'M', address: '1 High Street\nLeeds', postcode: 'LS1 4AB', ni_number: 'AB123456C', ni_letter: 'A', tax_code: '1257L', starter: 'A', starter_code: 'A', pay_from: '2026-12-27', weekly_hours: 40, ...x });
const run = (m, x = {}) => ({ id: `r${m}`, tax_year: 2026, tax_month: m, payday: { 10: '2027-01-26', 11: '2027-02-26', 12: '2027-03-25' }[m], period_end: { 10: '2027-01-26', 11: '2027-02-26', 12: '2027-03-26' }[m], status: 'approved', ...x });
const slip = (id, m, x = {}) => ({ user_id: id, run_id: `r${m}`, tax_year: 2026, tax_month: m, payday: run(m).payday, gross: 2500, tax: 0, employee_ni: 116.16, employer_ni: 312.45, loans: 0, pension_employee: 0, expenses: 0, detail: { taxCode: '1257L', niLetter: 'A' }, ...x });
const sent = (r, report, x = {}) => ({ id: `m${r.id}`, run_id: r.id, tax_year: 2026, tax_month: r.tax_month, kind: 'fps', mode: 'live', status: 'accepted', sent_at: r.payday, what: JSON.parse(JSON.stringify(reportWhat(report))), ...x });
const ctx = (r, slips, x = {}) => ({ employer, run: r, slips, people: [person('p1'), person('p2')], messages: [], today: '2027-01-25', ...x });

describe('tidying details for HMRC', () => {
  it('splits names and takes out letters HMRC refuses', () => {
    expect(splitName('Zoë  Anne Marie', 'O’Neill-Łoś')).toEqual({ fore: ['Zoe', 'Anne Marie'], sur: "O'Neill-Los" });
    expect(splitName('', '123')).toEqual({ fore: [], sur: '' });
  });
  it('fits an address into four lines of 35', () => {
    expect(splitAddress('1 High Street, Leeds, LS1 4AB', 'ls1 4ab')).toEqual(['1 High Street', 'Leeds']);
    const long = splitAddress('Flat 2, The Old Very Long Named Mill Building, 14 Canal Street North, Ancoats, Manchester, Greater Manchester', 'M4 6AB');
    expect(long.length).toBeLessThanOrEqual(4); expect(long.every(l => l.length <= 35)).toBe(true); expect(long.join(' ')).toContain('Manchester');
    expect(splitAddress('word '.repeat(60), '')).toBeNull();
  });
  it('reads tax codes, hours, references and National Insurance numbers', () => {
    expect(splitTaxCode('1257L M1')).toEqual({ code: '1257L', regime: '', month1: true });
    expect(splitTaxCode('S1257L')).toEqual({ code: '1257L', regime: 'S', month1: false });
    expect(splitTaxCode('SK475X')).toEqual({ code: 'K475', regime: 'S', month1: true });
    expect(splitTaxCode('CBR')).toEqual({ code: 'BR', regime: 'C', month1: false });
    expect(splitTaxCode('hello')).toBeNull();
    expect([15.9, 16, 24, 30].map(weekly_hours => hoursBand({ weekly_hours }))).toEqual(['A', 'B', 'C', 'D']);
    expect(hoursBand({ weekly_hours: 40, hours_vary: true })).toBe('E');
    expect(cleanNino('ab 12 34 56 c')).toBe('AB123456C'); expect(cleanNino('QQ123456C')).toBeNull(); expect(cleanNino('BG123456C')).toBeNull();
    expect(employerMissing(employer)).toEqual([]); expect(employerMissing({})).toHaveLength(3);
  });
  it('uses the usual payday when a weekend or bank holiday moved it', () => {
    expect(usualPayday('2027-06-25', 26)).toBe('2027-06-26');   // the 26th is a Saturday
    expect(usualPayday('2027-03-25', 26)).toBe('2027-03-26');   // Good Friday
    expect(usualPayday('2027-01-26', 26)).toBe('2027-01-26');
    expect(usualPayday('2027-01-20', 26)).toBe('2027-01-20');   // paid early on purpose
  });
});

describe('the payday report', () => {
  it('matches the worked example, byte for byte as HMRC checked it', async () => {
    const r = payReport(ctx(run(10), [slip('p1', 10)], { people: [person('p1')], today: '2027-01-26' })), x = r.people[0];
    expect(r.missing).toEqual([]); expect(r.late).toBe(false);
    expect(x.ytd.ni).toEqual({ A: { gross: 2500, lel: 559, pt: 489, uel: 1452, er: 312.45, ee: 116.16 } });
    // This proof mark was accepted by HMRC's Local Test Service 8.4 with the 2027 rules.
    expect((await makeBody('fps', employer, 2026, fpsInner(employer, run(10), r))).irmark).toBe('rngqSmqCOiNiVg/WYySEbBunr8o=');
  });
  it('lists everything missing, by person', () => {
    const r = payReport(ctx(run(10), [slip('p1', 10)], { people: [person('p1', { dob: null, gender: null, address: 'Leeds', postcode: '', starter: null, starter_code: null })] }));
    expect(r.missing.map(m => m.user_id)).toEqual(Array(5).fill('p1'));
  });
  it('gives no reason when on time, and the picked one when late', () => {
    const a = payReport(ctx(run(10), [slip('p1', 10)])), b = payReport(ctx(run(10), [slip('p1', 10)], { today: '2027-02-01' }));
    expect(fpsInner(employer, run(10), a, 'G')).not.toContain('LateReason');
    expect(fpsInner(employer, run(10), b, 'G')).toContain('<LateReason>G</LateReason>');
    expect(fpsInner(employer, run(10), b, '')).not.toContain('LateReason');
  });
  it('says someone is new only once, and adds the year up', () => {
    const first = payReport(ctx(run(10), [slip('p1', 10)])), r = payReport(ctx(run(11), [slip('p1', 10), slip('p1', 11, { gross: 300, employee_ni: 0, employer_ni: 0 })], { messages: [sent(run(10), first)] }));
    expect(first.people[0].starter).toEqual({ date: '2026-12-27', dec: 'A' }); expect(r.people[0].starter).toBeNull();
    expect(r.people[0].ytd).toMatchObject({ pay: 2800, ni: { A: { gross: 2800, lel: 559 } } });   // 300 is under the lower limit, so it adds nothing there
  });
  it('a test or a refused report does not count as telling HMRC', () => {
    const first = payReport(ctx(run(10), [slip('p1', 10)]));
    for (const x of [{ mode: 'til' }, { mode: 'ets' }, { status: 'rejected' }]) expect(payReport(ctx(run(11), [slip('p1', 10), slip('p1', 11)], { messages: [sent(run(10), first, x)] })).people[0].starter).toBeTruthy();
  });
  it('a correction holds only who changed, the difference, and reason H', () => {
    const first = payReport(ctx(run(10), [slip('p1', 10), slip('p2', 10)])), messages = [sent(run(10), first)];
    expect(payReport(ctx(run(10), [slip('p1', 10), slip('p2', 10)], { messages })).nothing).toBe(true);
    const r = payReport(ctx(run(10), [slip('p1', 10), slip('p2', 10, { gross: 2600, tax: 20, employee_ni: 124.16, employer_ni: 327.45 })], { messages, today: '2027-02-01' }));
    expect(r.people.map(x => x.id)).toEqual(['p2']); expect(r.late).toBe(false);
    expect(r.people[0].period).toMatchObject({ pay: 100, tax: 20, after: 72, ni: { A: { gross: 100, er: 15, ee: 8 } } });
    expect(r.people[0].ytd.pay).toBe(2600);
    expect(fpsInner(employer, run(10), r, 'G')).toContain('<LateReason>H</LateReason>');
    // A second correction carries on from the first.
    const second = [...messages, sent(run(10), r, { sent_at: '2027-02-02' })], again = payReport(ctx(run(10), [slip('p1', 10), slip('p2', 10)], { messages: second }));
    expect(again.people[0].period).toMatchObject({ pay: -100, tax: -20 });
  });
  it('someone taken out of a month after HMRC was told is taken back to nothing', () => {
    const first = payReport(ctx(run(10), [slip('p1', 10), slip('p2', 10)])), r = payReport(ctx(run(10), [slip('p1', 10)], { messages: [sent(run(10), first)] }));
    expect(r.people).toHaveLength(1); expect(r.people[0].period.pay).toBe(-2500);
    const xml = fpsInner(employer, run(10), r); expect(xml).toContain('<NIletter>A</NIletter>'); expect(xml).toContain('<TaxablePay>-2500.00</TaxablePay>'); expect(xml).not.toContain('-0.00');
  });
  it('a changed National Insurance letter shows both letters', () => {
    const first = payReport(ctx(run(10), [slip('p1', 10)])), r = payReport(ctx(run(10), [slip('p1', 10, { employer_ni: 0, detail: { taxCode: '1257L', niLetter: 'M' } })], { messages: [sent(run(10), first)] }));
    expect(r.people[0].period.ni).toEqual({ M: { gross: 2500, er: 0, ee: 116.16 }, A: { gross: -2500, er: -312.45, ee: -116.16 } });
  });
  it('a leaver goes in once, and the year is closed in month 12', () => {
    const people = [person('p1', { leave_on: '2027-01-20' })], first = payReport(ctx(run(10), [slip('p1', 10)], { people }));
    expect(fpsInner(employer, run(10), first)).toContain('<LeavingDate>2027-01-20</LeavingDate>');
    const late = payReport(ctx(run(10), [slip('p1', 10)], { people, messages: [sent(run(10), payReport(ctx(run(10), [slip('p1', 10)])))] }));
    expect(late.people[0].leaver).toBe('2027-01-20');
    expect(fpsInner(employer, run(12), payReport(ctx(run(12), [slip('p1', 12)])))).toContain('<FinalSubmission><ForYear>yes</ForYear></FinalSubmission>');
  });
  it('stops a return after leaving, and a year it has no format for', () => {
    const gone = sent(run(10), payReport(ctx(run(10), [slip('p1', 10)], { people: [person('p1', { leave_on: '2027-01-20' })] })));
    expect(payReport(ctx(run(11), [slip('p1', 11)], { people: [person('p1', { pay_from: '2027-02-01' })], messages: [gone] })).missing[0].text).toMatch(/left and came back/);
    expect(payReport(ctx({ ...run(10), tax_year: 2031 }, [])).missing[0].text).toMatch(/not loaded/);
  });
  it('puts loans, pension and money outside tax in their own places', () => {
    const p = [person('p1', { student_loan: '2', postgrad_loan: true })], s = slip('p1', 10, { gross: 4000, tax: 590, employee_ni: 236.16, loans: 190, pension_employee: 174, expenses: 45.5, detail: { taxCode: '1257L', niLetter: 'A', loan: 50, pgLoan: 140, after: [{ label: 'Loan', amount: -30 }, { label: 'Top up', amount: 20 }] } });
    const xml = fpsInner(employer, run(10), payReport(ctx(run(10), [s], { people: p })));
    for (const t of ['<NonTaxOrNICPmt>65.50<', '<DednsFromNetPay>204.00<', '<PayAfterStatDedns>2983.84<', '<EmpeePenContribnsNotPaid>174.00<', '<StudentLoanRecovered PlanType="02">50.00<', '<PostgradLoanRecovered>140.00<', '<StudentLoansTD>50.00<', '<StudentLoan>yes<']) expect(xml).toContain(t);
  });
});

describe('what the review found (1 Jan 2027)', () => {
  const all = [person('p1'), person('p2')], told = (r, slips, people = all, messages = [], x = {}) => sent(r, payReport(ctx(r, slips, { people, messages })), x);
  const loan = { loans: 139, pension_employee: 139.2, detail: { taxCode: '1257L', niLetter: 'A', loan: 139, pgLoan: 0, loanPlan: '2', director: false } };
  it('a correction is still owed for someone who is not in the later month', () => {
    const jan = [slip('p1', 10), slip('p2', 10)], feb = [slip('p2', 11)], m1 = told(run(10), jan), m2 = told(run(11), [...jan, ...feb], all, [m1]);
    const people = [person('p1', { leave_on: '2027-01-20' }), person('p2')], fixed = [slip('p1', 10, { gross: 3000 }), slip('p2', 10)];
    const a = monthState(ctx(run(10), [...fixed, ...feb], { people, messages: [m1, m2] }));
    expect(a.state).toBe('changed'); expect(a.report.people.map(x => x.id)).toEqual(['p1']); expect(a.report.people[0]).toMatchObject({ leaver: '2027-01-20', period: { pay: 500 } });
    // Only the leaving date, added after February went.
    expect(monthState(ctx(run(10), [...jan, ...feb], { people, messages: [m1, m2] })).state).toBe('changed');
    // Someone who is in February is put right there, and only there.
    const both = [slip('p1', 10), slip('p2', 10, { gross: 2600 }), ...feb];
    expect(monthState(ctx(run(10), both, { messages: [m1, m2] })).state).toBe('done'); expect(monthState(ctx(run(11), both, { messages: [m1, m2] })).state).toBe('changed');
  });
  it('a loan and a pension taken back to nothing are said as nothing', () => {
    const m1 = told(run(10), [slip('p1', 10, loan)], [person('p1', { student_loan: '2' })]), r = payReport(ctx(run(10), [slip('p1', 10)], { people: [person('p1')], messages: [m1] })), xml = fpsInner(employer, run(10), r);
    for (const t of ['<StudentLoansTD>0.00<', '<EmpeePenContribnsNotPaidYTD>0.00<', '<StudentLoanRecovered PlanType="02">-139.00<']) expect(xml).toContain(t);
    // And in the months after, for the rest of the year.
    const m2 = sent(run(10), r, { id: 'x', sent_at: '2027-01-27' }), next = fpsInner(employer, run(11), payReport(ctx(run(11), [slip('p1', 10), slip('p1', 11)], { people: [person('p1')], messages: [m1, m2] })));
    for (const t of ['<StudentLoansTD>0.00<', '<EmpeePenContribnsNotPaidYTD>0.00<', '<StudentLoanRecovered PlanType="02">0.00<']) expect(next).toContain(t);
    expect(fpsInner(employer, run(10), payReport(ctx(run(10), [slip('p1', 10)])))).not.toMatch(/StudentLoan|Pen/);
  });
  it('keeps the loan plan after the loan ends', () => {
    const s = [slip('p1', 10, loan), slip('p1', 11)], m1 = told(run(10), [s[0]], [person('p1', { student_loan: '2' })]);
    expect(fpsInner(employer, run(11), payReport(ctx(run(11), s, { people: [person('p1')], messages: [m1] })))).toContain('<StudentLoanRecovered PlanType="02">0.00<');
  });
  it('reads a sent month as it was, not with the director box as it is now', () => {
    const s = [slip('p1', 10, { detail: { taxCode: '1257L', niLetter: 'A', director: false } })], m1 = told(run(10), s, [person('p1')]), now = [person('p1', { director: true, director_from: '2024-01-01' })];
    expect(monthState(ctx(run(10), s, { people: now, messages: [m1] })).state).toBe('done');
    // The next month is worked out as a director's, over the whole year.
    const feb = slip('p1', 11, { employee_ni: -116.16, employer_ni: -312.45, detail: { taxCode: '1257L', niLetter: 'A', director: true, directorFrom: '2024-01-01' } }), x = payReport(ctx(run(11), [...s, feb], { people: now, messages: [m1] })).people[0];
    expect(x.director).toEqual({ week: null }); expect(x.ytd.ni.A).toMatchObject({ gross: 5000, lel: 0, pt: 0, uel: 0, ee: 0, er: 0 });
  });
  it('says nothing about an old failure once HMRC has the month, and keeps an old payslip as it was sent', () => {
    const s = [slip('p1', 10)], m1 = told(run(10), s, [person('p1')]), failed = { ...m1, id: 'z', status: 'failed', sent_at: '2027-01-28' };
    expect(monthState(ctx(run(10), s, { people: [person('p1')], messages: [m1, failed] }))).toMatchObject({ state: 'done', bad: undefined });
    expect(monthState(ctx(run(10), [slip('p1', 10, { gross: 2600 })], { people: [person('p1')], messages: [m1, failed] })).bad).toBeTruthy();
    expect(monthState(ctx(run(10), s, { people: [person('p1', { director: true, director_from: '2024-01-01' })], messages: [m1] })).state).toBe('done');
  });
  it('goes by the day in London', () => {
    expect(ukToday(new Date('2027-01-27T01:00:00Z'))).toBe('2027-01-27'); expect(ukToday(new Date('2027-06-25T23:30:00Z'))).toBe('2027-06-26');
  });
  it('checks the whole of a person before asking for their number', () => {
    expect(personMissing(person('p1'))).toEqual([]); expect(personMissing(person('p1', { address: 'Leeds' }))[0]).toMatch(/whole address/);
  });
});

describe('where a month stands', () => {
  const s = [slip('p1', 10)], good = sent(run(10), payReport(ctx(run(10), s)));
  const state = (messages, x) => monthState(ctx(run(10), s, { messages, ...x })).state;
  it('todo, waiting, unsure, done and changed', () => {
    expect(state([])).toBe('todo'); expect(state([{ ...good, status: 'waiting' }])).toBe('waiting'); expect(state([{ ...good, status: 'unsure' }])).toBe('unsure');
    expect(state([good])).toBe('done'); expect(state([{ ...good, mode: 'til' }])).toBe('todo');
    expect(monthState(ctx(run(10), [slip('p1', 10, { gross: 2600 })], { messages: [good] })).state).toBe('changed');
  });
  it('claims the allowance once, and takes it back if it is switched off', () => {
    const eps = (allowance) => ({ kind: 'eps', mode: 'live', status: 'accepted', tax_year: 2026, sent_at: '1', what: { allowance } });
    expect(allowanceToTell(employer, 2026, [])).toBe(true); expect(allowanceToTell(employer, 2026, [eps(true)])).toBeUndefined();
    expect(allowanceToTell({ claim_allowance: false }, 2026, [])).toBeUndefined(); expect(allowanceToTell({ claim_allowance: false }, 2026, [eps(true)])).toBe(false);
    expect(epsInner(employer, 2026, { noPay: taxMonthDates(2026, 10) })).toContain('<From>2027-01-06</From><To>2027-02-05</To>');
  });
  it('spots a tax month with nobody paid, only after it has ended', () => {
    const e = { ...employer, registered_on: '2027-01-01' };
    expect(emptyMonths({ employer: e, runs: [], messages: [], today: '2027-02-05' })).toEqual([]);
    expect(emptyMonths({ employer: e, runs: [], messages: [], today: '2027-02-06' })).toEqual([{ year: 2026, month: 10, from: '2027-01-06', to: '2027-02-05' }]);
    expect(emptyMonths({ employer: e, runs: [run(10)], messages: [], today: '2027-02-06' })).toEqual([]);
    expect(emptyMonths({ employer, runs: [], messages: [good], today: '2027-03-06' }).map(m => m.month)).toEqual([11]);
  });
});

describe('talking to HMRC', () => {
  const env = (q, x = '', body = '') => `<?xml version="1.0"?><GovTalkMessage xmlns="http://www.govtalk.gov.uk/CM/envelope"><Header><MessageDetails><Class>C</Class><Qualifier>${q}</Qualifier><Function>submit</Function><CorrelationID>ABC1</CorrelationID>${x}</MessageDetails></Header><Body>${body}</Body></GovTalkMessage>`;
  const gate = (n) => env('error', '', '').replace('<Body>', `<GovTalkDetails><GovTalkErrors><Error><RaisedBy>Gateway</RaisedBy><Number>${n}</Number><Type>fatal</Type><Text>Words</Text></Error></GovTalkErrors></GovTalkDetails><Body>`);
  const reply = (xml) => async () => ({ text: async () => xml }), login = { employer, userId: 'me', password: 's3cret&<', version: '1' }, msg = { kind: 'fps', mode: 'live', body: '<Body></Body>' };
  it('keeps the receipt number and the address to ask', async () => {
    const ack = env('acknowledgement', '<ResponseEndPoint PollInterval="7">https://transaction-engine.tax.service.gov.uk/poll</ResponseEndPoint>');
    expect(await submit(msg, { ...login, fetcher: reply(ack) })).toMatchObject({ status: 'waiting', correlation_id: 'ABC1', wait: 7, poll_url: 'https://transaction-engine.tax.service.gov.uk/poll' });
  });
  it('only ever asks HMRC, whatever a reply says', () => {
    expect(pollUrl('https://evil.example/poll', 'live')).toBe('https://transaction-engine.tax.service.gov.uk/poll');
    expect(pollUrl('http://transaction-engine.tax.service.gov.uk/x', 'live')).toBe('https://transaction-engine.tax.service.gov.uk/poll');
  });
  it('never sends again by itself when a real one gets no answer, and never leaks the login', async () => {
    let calls = 0; const dead = async () => { calls++; throw new Error('s3cret'); };
    const r = await submit(msg, { ...login, fetcher: dead }); expect(calls).toBe(1); expect(r.status).toBe('unsure'); expect(JSON.stringify(r)).not.toContain('s3cret');
    expect((await submit({ ...msg, mode: 'til' }, { ...login, fetcher: dead })).status).toBe('failed');
    const echo = env('error').replace('<Header>', '<Header><SenderDetails><IDAuthentication><Value>s3cret</Value></IDAuthentication></SenderDetails>');
    expect(JSON.stringify(await submit(msg, { ...login, fetcher: reply(echo) }))).not.toContain('s3cret');
  });
  it('asks without a login, and reads yes, no and not yet', async () => {
    const m = { kind: 'fps', mode: 'live', correlation_id: 'ABC1', sent_at: '2027-01-26T10:00:00Z' }, now = '2027-01-26T10:01:00Z'; let asked = '';
    const yes = env('response', '', '<SuccessResponse xmlns="x"><IRmarkReceipt><Message code="077001">Thank you</Message></IRmarkReceipt><AcceptedTime>2027-01-26T10:00:30</AcceptedTime></SuccessResponse>');
    expect(await ask(m, { now, fetcher: async (u, o) => { asked = o.body; return { text: async () => yes }; } })).toMatchObject({ status: 'accepted', receipt: 'Thank you', accepted_at: '2027-01-26T10:00:30' });
    expect(asked).not.toContain('Authentication');
    const no = gate(3001).replace('<Body>', '<Body><ErrorResponse xmlns="y"><Error><RaisedBy>FPS</RaisedBy><Number>7849</Number><Type>business</Type><Text>Bad letter</Text><Location>/a/fps:Employee[2]/b</Location></Error></ErrorResponse>');
    const r = await ask(m, { now, fetcher: reply(no) }); expect(r.status).toBe('rejected');
    expect(plainErrors(r.errors, { order: ['a', 'b'], people: { b: { name: 'Kim Example' } } })).toEqual([{ number: '7849', who: 'Kim Example', user_id: 'b', text: 'Bad letter' }]);
    expect((await ask(m, { now, fetcher: reply(gate(1000)) })).status).toBeUndefined();              // a hiccup: keep asking
    for (const n of [1001, 1002, 1020, 1035, 1040]) expect((await ask(m, { now, fetcher: reply(gate(n)) })).status).toBeUndefined();   // about the question, not the report
    expect((await ask(m, { now: '2027-01-29T10:00:00Z', fetcher: reply(gate(1001)) })).status).toBe('unsure');
    expect((await ask(m, { now, fetcher: reply(gate(1046)) })).status).toBe('rejected'); expect((await ask(m, { now, fetcher: reply(gate(3001)) })).status).toBe('rejected');
    expect((await ask(m, { now, fetcher: reply(gate(2005)) })).status).toBe('unsure');               // HMRC itself does not know
    expect((await ask(m, { now, fetcher: reply(yes.replace('ABC1', 'OTHER')) })).status).toBeUndefined();   // about something else
    expect((await ask(m, { now: '2027-01-29T10:00:00Z', fetcher: reply('<html>down</html>') })).status).toBe('unsure');
    expect(await ask({ ...m, correlation_id: null }, { now })).toEqual({}); expect((await ask({ ...m, correlation_id: null }, { now: '2027-01-26T10:10:00Z' })).status).toBe('unsure');
  });
  it('a wrong login is a no, in plain words', () => {
    const r = readReply(gate(1046)); expect(outcome(r)).toBe('rejected'); expect(plainErrors(r.errors)[0].text).toMatch(/user ID and password/);
    expect(outcome(readReply('not xml'))).toBe('unsure');
  });
  it('marks a test as a test', () => {
    const x = (mode) => submitXml({ kind: 'fps', mode, employer, userId: 'a', password: 'b', body: '', version: '1' });
    expect(x('til')).toContain('HMRC-PAYE-RTI-FPS-TIL'); expect(x('til')).not.toContain('GatewayTest'); expect(x('ets')).toContain('<GatewayTest>1</GatewayTest>'); expect(x('live')).not.toMatch(/TIL|GatewayTest/);
  });
  it('the made up example is ready to send', () => { const e = exampleReport(2026); expect(e.report.missing).toEqual([]); expect(e.report.people).toHaveLength(1); });
});
