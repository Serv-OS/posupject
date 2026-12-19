import { describe, it, expect } from 'vitest';
import { needsClockIn, needsTimer, timerSubject, recordName, SHIFT_GRACE_MINUTES } from './workReminders.js';

const start = Date.parse('2026-12-19T09:00:00Z');
const end = Date.parse('2026-12-19T17:00:00Z');
const min = 60000;

describe('needsClockIn', () => {
  it('shows 5 minutes after the shift starts when not clocked in', () => {
    expect(SHIFT_GRACE_MINUTES).toBe(5);
    expect(needsClockIn({ shiftStartMs: start, shiftEndMs: end, clockedIn: false, nowMs: start + 4 * min })).toBe(false);
    expect(needsClockIn({ shiftStartMs: start, shiftEndMs: end, clockedIn: false, nowMs: start + 5 * min })).toBe(true);
  });
  it('never shows once clocked in, with no shift, or after the shift ends', () => {
    expect(needsClockIn({ shiftStartMs: start, shiftEndMs: end, clockedIn: true, nowMs: start + 60 * min })).toBe(false);
    expect(needsClockIn({ shiftStartMs: null, shiftEndMs: null, clockedIn: false, nowMs: start })).toBe(false);
    expect(needsClockIn({ shiftStartMs: start, shiftEndMs: end, clockedIn: false, nowMs: end })).toBe(false);
  });
});

describe('needsTimer', () => {
  it('shows on a record screen with no timer running anywhere', () => {
    const s = timerSubject('ticket_detail', 'abc');
    expect(s).toMatchObject({ type: 'ticket', id: 'abc' });
    expect(needsTimer({ subject: s, running: null })).toBe(true);
    expect(needsTimer({ subject: s, running: { subject_type: 'deal' } })).toBe(false);
  });
  it('no bar on screens without a timer', () => {
    expect(timerSubject('dashboard', 'abc')).toBe(null);
    expect(timerSubject('ticket_detail', null)).toBe(null);
    expect(needsTimer({ subject: null, running: null })).toBe(false);
  });
  it('every timer screen is covered', () => {
    for (const v of ['ticket_detail','task_detail','project_detail','lead_detail','deal_detail','company_detail','contact_detail','location_detail','onboarding_detail'])
      expect(timerSubject(v, 'x')).not.toBe(null);
  });
});

describe('recordName', () => {
  it('names each kind', () => {
    expect(recordName('ticket', { ticket_number: 2041, subject: 'Printer down' })).toBe('#2041 Printer down');
    expect(recordName('contact', { first_name: 'Mike', last_name: 'Smith' })).toBe('Mike Smith');
    expect(recordName('task', { title: 'Call back' })).toBe('Call back');
    expect(recordName('deal', { name: 'Big deal' })).toBe('Big deal');
    expect(recordName('deal', null)).toBe('');
  });
});
