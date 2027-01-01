// Shared helpers for the staffing module.

export const isoDate = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Monday of the week containing `d`
export function mondayOf(d) {
  const x = new Date(d); x.setHours(0, 0, 0, 0);
  const dow = (x.getDay() + 6) % 7; // 0 = Monday
  x.setDate(x.getDate() - dow);
  return x;
}

export function weekDays(monday) {
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday); d.setDate(d.getDate() + i); return d;
  });
}

export const DOW_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const fmtDayNum = (d) => d.getDate();
export const fmtRange = (m) => {
  const end = new Date(m); end.setDate(end.getDate() + 6);
  const o = { day: 'numeric', month: 'short' };
  return `${m.toLocaleDateString('en-GB', o)} – ${end.toLocaleDateString('en-GB', o)}`;
};

// hours between 'HH:MM' strings (handles same-day only)
export function shiftHours(start, finish) {
  const [sh, sm] = (start || '0:0').split(':').map(Number);
  const [fh, fm] = (finish || '0:0').split(':').map(Number);
  let mins = (fh * 60 + fm) - (sh * 60 + sm);
  if (mins < 0) mins += 24 * 60;
  return mins / 60;
}

// Does an approved time-off row cover this iso date?
export function timeOffOnDate(rows, userId, iso) {
  return rows.find(r => r.user_id === userId && r.start_date <= iso && r.end_date >= iso) || null;
}

// Is a person assignable to an area? (area allows their department, and they cover it)
export function isAssignable(profile, area) {
  if (!area) return true;
  const deptOk = !area.allowed_department_ids?.length || (profile.department_id && area.allowed_department_ids.includes(profile.department_id));
  const covers = !profile.coverable_area_ids?.length ? true : profile.coverable_area_ids.includes(area.id);
  // If a person has no coverable areas set, treat them as coverable-for-all (pragmatic default)
  return deptOk && covers;
}
