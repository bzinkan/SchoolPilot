const dollars = (cents) => (cents / 100).toFixed(2);

/** What the number fields start from. */
export const invoiceValues = ({ extraStudents, monthsLeft, yearlyCents }) => ({
  extraStudents: String(extraStudents),
  monthsLeft: monthsLeft === null ? '' : String(monthsLeft),
  yearly: dollars(yearlyCents),
});

/**
 * Only what was changed from these terms, as the server takes it; null when a
 * number is not usable. A correction may go down to nothing, an invoice may not.
 */
export function invoiceChanges(terms, values, { lowest = 1 } = {}) {
  const changes = {};
  const extraStudents = values.extraStudents === '' ? NaN : Number(values.extraStudents);
  if (!Number.isInteger(extraStudents) || extraStudents < lowest) return null;
  if (extraStudents !== terms.extraStudents) changes.extraStudents = extraStudents;
  if (values.monthsLeft !== '') {
    const monthsLeft = Number(values.monthsLeft);
    if (!Number.isInteger(monthsLeft) || monthsLeft < 1 || monthsLeft > 60) return null;
    if (monthsLeft !== terms.monthsLeft) changes.monthsLeft = monthsLeft;
  } else if (terms.monthsLeft !== null) return null;
  const yearlyCents = values.yearly === '' ? NaN : Math.round(Number(values.yearly) * 100);
  if (yearlyCents !== terms.yearlyCents) {
    if (!(yearlyCents >= lowest)) return null;
    changes.yearlyCents = yearlyCents;
  }
  return changes;
}
