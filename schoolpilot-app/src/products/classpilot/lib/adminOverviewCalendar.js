const monthFormat = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeZone: 'UTC' });
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// A school-local date is already a calendar day. Keep it independent of the viewer's timezone.
function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function adjacentMonth(first, delta) {
  const date = new Date(first);
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.getUTCFullYear() < 0 || date.getUTCFullYear() > 9999 ? null : date.toISOString().slice(0, 7);
}

// Scheduling returns all saved months. Apply the editor's weekday validation to the
// selected month and keep explicit ClassPilot overrides separate from the school's count.
function savedClosures(calendar, month) {
  if (!Object.hasOwn(calendar, month)) return new Set();
  const dates = calendar[month]?.nonInstructionalDates;
  if (!Array.isArray(dates) || dates.length > 31) return null;
  const closures = new Set();
  for (const date of dates) {
    if (!validDate(date) || !date.startsWith(month) || closures.has(date)) return null;
    const weekday = new Date(date).getUTCDay();
    if (weekday === 0 || weekday === 6) return null;
    closures.add(date);
  }
  return closures;
}

export function overviewMonth(data, selectedMonth) {
  const today = data?.schoolLocalToday;
  const calendar = data?.calendar;
  const overrides = data?.config?.dateOverrides;
  if (!validDate(today) || !isRecord(calendar) || !isRecord(overrides)) return null;
  if (Object.keys(calendar).some(key => !monthPattern.test(key))) return null;
  for (const [date, override] of Object.entries(overrides)) {
    if (!validDate(date) || !isRecord(override)
      || (override.instructional !== undefined && typeof override.instructional !== 'boolean')) return null;
  }

  const month = selectedMonth ?? today.slice(0, 7);
  if (!monthPattern.test(month)) return null;
  const first = new Date(`${month}-01`);
  const header = {
    month, title: monthFormat.format(first),
    previous: adjacentMonth(first, -1), next: adjacentMonth(first, 1),
  };
  const closures = savedClosures(calendar, month);
  if (!closures) return { ...header, closures: null, days: null };

  const days = [];
  for (const day = new Date(first); day.getUTCMonth() === first.getUTCMonth(); day.setUTCDate(day.getUTCDate() + 1)) {
    const date = day.toISOString().slice(0, 10);
    const instructional = overrides[date]?.instructional;
    const exception = instructional === true ? 'ClassPilot makeup day'
      : instructional === false ? 'Closed for ClassPilot' : null;
    days.push({
      date, weekday: day.getUTCDay(), number: day.getUTCDate(), label: dayFormat.format(day),
      today: date === today, closed: closures.has(date), exception,
    });
  }
  return { ...header, days, closures: closures.size };
}
