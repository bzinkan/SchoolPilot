import assert from 'node:assert/strict';
import test from 'node:test';
import { overviewMonth } from '../src/products/classpilot/lib/adminOverviewCalendar.js';
import { schoolYearSummary } from '../src/products/classpilot/lib/adminSchoolYear.js';

test('school-year notices use only valid saved bounds and the school-local date', () => {
  const saved = { yearStart: '2026-08-19', yearEnd: '2027-05-28' };
  for (const today of ['2026-08-19', '2027-05-28']) {
    assert.equal(schoolYearSummary(saved, today).status, 'current');
  }
  assert.equal(schoolYearSummary(saved, '2026-08-18').status, 'upcoming');
  assert.equal(schoolYearSummary(saved, '2027-05-29').status, 'ended');
  assert.equal(schoolYearSummary(saved, undefined).status, 'unknown');
  assert.equal(schoolYearSummary({}, '2026-09-01').status, 'missing');
  for (const config of [
    { yearStart: '2026-08-19' },
    { yearStart: '2026-02-30', yearEnd: '2027-05-28' },
    { yearStart: '2027-05-29', yearEnd: '2027-05-28' },
  ]) assert.equal(schoolYearSummary(config, '2026-09-01').status, 'invalid');
  assert.equal(schoolYearSummary({}, '2026-09-01').start, undefined, 'missing dates must not be inferred');
});

test('the Overview month uses the school-local date and moves across calendar years', () => {
  const data = { schoolLocalToday: '2027-12-31', calendar: {}, config: { dateOverrides: {} } };
  const dec = overviewMonth(data);
  assert.equal(dec.title, 'December 2027');
  assert.equal(dec.previous, '2027-11');
  assert.equal(dec.next, '2028-01');
  assert.equal(dec.days.at(-1).today, true);
  assert.equal(dec.closures, 0, 'an absent month is an empty saved calendar');
  const jan = overviewMonth(data, dec.next);
  assert.equal(jan.previous, '2027-12');
  assert.equal(jan.days.some(day => day.today), false);
  assert.equal(jan.days[0].weekday, 6, 'January 1 falls on Saturday');
  assert.equal(overviewMonth(data, jan.next).days.at(-1).date, '2028-02-29');
  assert.equal(overviewMonth(data, '2027-02').days.length, 28);
});

test('saved school closures stay separate from ClassPilot exceptions, including a weekend makeup day', () => {
  const data = {
    schoolLocalToday: '2026-12-21',
    calendar: {
      '2026-12': { nonInstructionalDates: ['2026-12-01', '2026-12-21', '2026-12-31'] },
      '2027-01': { nonInstructionalDates: ['2027-01-01'] },
    },
    config: { dateOverrides: {
      '2026-12-21': { instructional: true },
      '2026-12-22': { instructional: false },
      '2026-12-23': { profileId: 'alternate' },
      '2026-12-26': { instructional: true, meetingWeekday: 1 },
    } },
  };
  const month = overviewMonth(data);
  assert.equal(month.closures, 3);
  assert.equal(month.days[20].closed, true);
  assert.equal(month.days[20].today, true);
  assert.equal(month.days[21].closed, false);
  assert.deepEqual(month.days.filter(day => day.exception).map(day => [day.date, day.exception]), [
    ['2026-12-21', 'ClassPilot makeup day'],
    ['2026-12-22', 'Closed for ClassPilot'],
    ['2026-12-26', 'ClassPilot makeup day'],
  ]);
  assert.equal(overviewMonth(data, month.next).closures, 1);
});

test('invalid or unavailable calendar data never reads as zero school closures', () => {
  const data = { schoolLocalToday: '2026-02-16', calendar: {}, config: { dateOverrides: {} } };
  for (const invalid of [
    null, {}, { ...data, calendar: null }, { ...data, calendar: [] }, { ...data, config: {} },
    { ...data, schoolLocalToday: '2026-02-29' },
    { ...data, config: { dateOverrides: { '2026-02-11': { instructional: 'true' } } } },
  ]) assert.equal(overviewMonth(invalid), null);
  for (const dates of [
    undefined, '2026-02-12', [null], ['2026-02-29'], ['2026-02-14'], ['2026-03-02'],
    ['2026-02-12', '2026-02-12'],
  ]) {
    const month = overviewMonth({ ...data, calendar: { '2026-02': { nonInstructionalDates: dates } } });
    assert.equal(month.days, null);
    assert.equal(month.closures, null);
    assert.equal(month.next, '2026-03');
  }
});
