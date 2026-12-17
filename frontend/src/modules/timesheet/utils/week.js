// Week helpers — mirrors the Monday-snap logic in
// Backend/src/modules/timesheet/services/timesheetService.js so the
// frontend always shows/sends the same canonical Mon-Sat week the backend
// will key the save on.

export const DAY_LABELS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function pad(n) { return String(n).padStart(2, '0'); }
export function toIso(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

export function parseIso(s) {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

// Snaps any date onto the Monday that starts its week.
export function mondayOf(date) {
  const day = date.getDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  const d = new Date(date);
  d.setDate(d.getDate() + diff);
  return d;
}

export function weekStartIso(anyIsoDate) {
  return toIso(mondayOf(parseIso(anyIsoDate)));
}

export function addDays(iso, n) {
  const d = parseIso(iso);
  d.setDate(d.getDate() + n);
  return toIso(d);
}

export function dateForDay(weekStart, dayIndex) { return addDays(weekStart, dayIndex); }

export function fmtShort(iso) {
  const d = parseIso(iso);
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

export function fmtRange(weekStartDate, weekEndDate) {
  return `${fmtShort(weekStartDate)} – ${fmtShort(weekEndDate)}`;
}

// "Monday, 14 Dec" — the fixed, non-editable date label for a day card.
export function fmtDayHeading(weekStart, dayIndex) {
  return `${DAY_LABELS[dayIndex]}, ${fmtShort(dateForDay(weekStart, dayIndex))}`;
}
