import assert from 'node:assert/strict';
import test from 'node:test';
import { coveredSeatsLabel, orderToConfirmLabel, overSeatsLabel, seatNoticeText, yearlyOrderText } from '../src/shared/utils/seatNotice.js';
import { invoiceChanges, invoiceValues } from '../src/pages/super-admin/seatInvoiceValues.js';

const notice = (values = {}) => ({
  seatsPaid: 200, activeStudents: 212, over: 12, invoiced: 0, beingPrepared: 0, toBill: 12, covered: 0,
  nextStep: 'billed_this_month_end', ...values,
});

test('the notice gives the counts and what happens next', () => {
  assert.equal(seatNoticeText(notice()),
    'Your school has 212 active students and paid for 200 seats. Everything keeps working. The 12 extra students will be billed at the end of this month.');
  assert.equal(seatNoticeText(notice({ activeStudents: 201, over: 1, toBill: 1 })),
    'Your school has 201 active students and paid for 200 seats. Everything keeps working. The 1 extra student will be billed at the end of this month.');
});

test('the notice follows invoices already sent or being prepared', () => {
  assert.match(seatNoticeText(notice({ invoiced: 12, toBill: 0, nextStep: null })), /working\. An invoice for 12 extra students has been sent\.$/);
  assert.match(seatNoticeText(notice({ invoiced: 8, toBill: 4 })), /An invoice for 8 extra students has been sent\. The other 4 will be billed at the end of this month\.$/);
  assert.match(seatNoticeText(notice({ activeStudents: 850, seatsPaid: 740, over: 60, invoiced: 60, toBill: 0, covered: 50, nextStep: null })),
    /An invoice for 60 extra students has been sent\. Your plan already covers the other 50\.$/);
  assert.match(seatNoticeText(notice({ beingPrepared: 12, toBill: 0, nextStep: null })), /An invoice for 12 extra students is being prepared\.$/);
});

test('the notice follows the plan', () => {
  assert.match(seatNoticeText(notice({ nextStep: 'billed_next_month_end' })), /at the end of next month\.$/);
  assert.match(seatNoticeText(notice({ nextStep: 'counted_in_renewal' })), /will be counted in your renewal\.$/);
  assert.match(seatNoticeText(notice({ nextStep: 'contact' })), /^.*SchoolPilot will contact you about the 12 extra students\.$/);
});

test('nothing is said within the paid seats, and no notice states a price', () => {
  assert.equal(seatNoticeText(null), null);
  assert.equal(seatNoticeText(notice({ over: 0 })), null);
  for (const nextStep of ['billed_this_month_end', 'billed_next_month_end', 'counted_in_renewal', 'contact', null]) {
    assert.doesNotMatch(seatNoticeText(notice({ nextStep, covered: 5 })), /[$]|cent|price|dollar/i);
  }
});

test('the super admin sees how many and since when', () => {
  assert.equal(overSeatsLabel({ over: 12, overSince: '2026-11-03T15:00:00.000Z' }), '12 over since Nov 3, 2026');
  assert.equal(overSeatsLabel({ over: 2, overSince: null }), '2 over');
  assert.equal(overSeatsLabel({ over: 0 }), null);
  assert.equal(overSeatsLabel(null), null);
  assert.equal(coveredSeatsLabel({ over: 0, seatsPaid: 800, extrasAtNoCost: 50 }), '50 above 800 seats, at no extra cost');
  assert.equal(coveredSeatsLabel({ over: 12, seatsPaid: 200, extrasAtNoCost: 0 }), null);
  assert.equal(coveredSeatsLabel(null), null);
  assert.equal(orderToConfirmLabel({ over: 0, seatsPaid: 100, awaitingOrder: 20 }), '20 above 100 seats: confirm its yearly order');
  assert.equal(orderToConfirmLabel({ over: 12, seatsPaid: 200, awaitingOrder: 0 }), null);
  assert.equal(orderToConfirmLabel(null), null);
});

test('a yearly order reads as one sentence', () => {
  assert.equal(yearlyOrderText({ products: ['PASSPILOT'], afterHours: false }, 1), 'PassPilot for 1 student, without after-hours monitoring.');
  assert.equal(yearlyOrderText({ products: ['CLASSPILOT', 'PASSPILOT'], afterHours: true }, 200),
    'ClassPilot and PassPilot for 200 students, with after-hours monitoring.');
});

test('An invoice form sends only what was changed, and a correction may go down to nothing', () => {
  const terms = { extraStudents: 12, monthsLeft: 6, yearlyCents: 4800 };
  const change = (values, options) => invoiceChanges(terms, { ...invoiceValues(terms), ...values }, options);
  assert.deepEqual(change({}), {});
  assert.deepEqual(change({ extraStudents: '5', yearly: '20.00' }), { extraStudents: 5, yearlyCents: 2000 });
  for (const values of [{ extraStudents: '0' }, { extraStudents: '' }, { extraStudents: '1.5' }, { monthsLeft: '' }, { monthsLeft: '61' }, { yearly: '0' }, { yearly: '' }]) {
    assert.equal(change(values), null, JSON.stringify(values));
  }
  const correction = { lowest: 0 };
  assert.deepEqual(change({ extraStudents: '0' }, correction), { extraStudents: 0 });
  assert.deepEqual(change({ yearly: '0' }, correction), { yearlyCents: 0 });
  for (const values of [{ extraStudents: '' }, { extraStudents: '-1' }, { yearly: '' }, { yearly: '-1' }]) {
    assert.equal(change(values, correction), null, JSON.stringify(values));
  }
  // A plan with no end date has no months yet, and leaving them empty is no change.
  assert.deepEqual(invoiceChanges({ ...terms, monthsLeft: null }, invoiceValues({ ...terms, monthsLeft: null })), {});
});
