import assert from 'node:assert/strict';
import test from 'node:test';
import { overSeatsLabel, seatNoticeText } from '../src/shared/utils/seatNotice.js';

const notice = (values = {}) => ({
  seatsPaid: 200, activeStudents: 212, over: 12, invoiced: 0, beingPrepared: 0, toBill: 12,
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
    assert.doesNotMatch(seatNoticeText(notice({ nextStep })), /[$]|cent|price|dollar/i);
  }
});

test('the super admin sees how many and since when', () => {
  assert.equal(overSeatsLabel({ over: 12, overSince: '2026-11-03T15:00:00.000Z' }), '12 over since Nov 3, 2026');
  assert.equal(overSeatsLabel({ over: 2, overSince: null }), '2 over');
  assert.equal(overSeatsLabel({ over: 0 }), null);
  assert.equal(overSeatsLabel(null), null);
});
