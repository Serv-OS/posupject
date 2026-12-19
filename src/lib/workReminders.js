// Peter, 19 Dec 2026: remind on screen, all the time, when you are on a shift and have
// not clocked in, and when you are on a record with a timer and no timer is running.
// Pure: no React, no Supabase. Tests: workReminders.test.js.

// The shift bar starts this many minutes after the rota start time.
export const SHIFT_GRACE_MINUTES = 5;

// Screens that carry a timer button, and the record each one is about.
export const TIMER_VIEWS = Object.freeze({
  ticket_detail:     { type: 'ticket',     table: 'tickets',     word: 'ticket' },
  task_detail:       { type: 'task',       table: 'tasks',       word: 'task' },
  project_detail:    { type: 'project',    table: 'crm_projects', word: 'project' },
  lead_detail:       { type: 'lead',       table: 'leads',       word: 'lead' },
  deal_detail:       { type: 'deal',       table: 'deals',       word: 'deal' },
  company_detail:    { type: 'company',    table: 'companies',   word: 'company' },
  contact_detail:    { type: 'contact',    table: 'contacts',    word: 'contact' },
  location_detail:   { type: 'location',   table: 'locations',   word: 'site' },
  onboarding_detail: { type: 'onboarding', table: 'onboardings', word: 'onboarding' },
});

/** The record a screen is about, or null when the screen has no timer. */
export function timerSubject(view, detailId) {
  const v = TIMER_VIEWS[view];
  return v && detailId ? { ...v, id: detailId } : null;
}

/** A readable name for a record row, for the bar and the timer label. */
export function recordName(type, row) {
  if (!row) return '';
  if (type === 'ticket') return row.ticket_number ? `#${row.ticket_number} ${row.subject || ''}`.trim() : (row.subject || '');
  if (type === 'task') return row.title || '';
  if (type === 'contact') return [row.first_name, row.last_name].filter(Boolean).join(' ');
  return row.name || '';
}

/**
 * Should the "not clocked in" bar show?
 * shiftStartMs / shiftEndMs: the published rota shift for today as instants (ms), or null.
 * clockedIn: an open punch exists. nowMs: the time now.
 */
export function needsClockIn({ shiftStartMs, shiftEndMs, clockedIn, nowMs }) {
  if (clockedIn || shiftStartMs == null) return false;
  if (nowMs < shiftStartMs + SHIFT_GRACE_MINUTES * 60000) return false;
  if (shiftEndMs != null && nowMs >= shiftEndMs) return false;
  return true;
}

/** Should the "no timer running" bar show? Only when nothing runs at all. */
export function needsTimer({ subject, running }) {
  return !!subject && !running;
}
