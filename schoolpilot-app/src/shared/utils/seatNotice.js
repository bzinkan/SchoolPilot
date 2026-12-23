const students = (count) => `${count} extra ${count === 1 ? 'student' : 'students'}`;

/** The school's notice in words. Counts and what happens next, never a price. */
export function seatNoticeText(notice) {
  if (!notice || !(notice.over > 0)) return null;
  const sentences = [
    `Your school has ${notice.activeStudents} active ${notice.activeStudents === 1 ? 'student' : 'students'} and paid for ${notice.seatsPaid} ${notice.seatsPaid === 1 ? 'seat' : 'seats'}.`,
    'Everything keeps working.',
  ];
  if (notice.invoiced > 0) sentences.push(`An invoice for ${students(notice.invoiced)} has been sent.`);
  if (notice.beingPrepared > 0) sentences.push(`An invoice for ${students(notice.beingPrepared)} is being prepared.`);
  if (notice.toBill > 0) {
    const partly = notice.invoiced > 0 || notice.beingPrepared > 0;
    const who = partly ? `other ${notice.toBill}` : students(notice.toBill);
    const next = {
      billed_this_month_end: `The ${who} will be billed at the end of this month.`,
      billed_next_month_end: `The ${who} will be billed at the end of next month.`,
      counted_in_renewal: `The ${who} will be counted in your renewal.`,
      contact: `SchoolPilot will contact you about the ${who}.`,
    }[notice.nextStep];
    if (next) sentences.push(next);
  }
  if (notice.covered > 0) sentences.push(`Your plan already covers the other ${notice.covered}.`);
  return sentences.join(' ');
}

/** "12 over since Nov 3, 2026", for the super admin. */
export function overSeatsLabel(seats) {
  if (!(seats?.over > 0)) return null;
  const since = seats.overSince
    ? ` since ${new Date(seats.overSince).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
    : '';
  return `${seats.over} over${since}`;
}

/** Extra students that add nothing to the yearly price, for the super admin. */
export function coveredSeatsLabel(seats) {
  return seats?.extrasAtNoCost > 0
    ? `${seats.extrasAtNoCost} above ${seats.seatsPaid} seats, at no extra cost`
    : null;
}
