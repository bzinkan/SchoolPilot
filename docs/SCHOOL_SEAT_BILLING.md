# Extra students over the paid seats

A school pays yearly for a number of seats (`schools.max_licenses`). When it has more active students than that, its admins are told, and the extra students are billed at the end of the month for the months left on the yearly plan. Adding, importing and syncing students is never blocked, and the yearly renewal does not change.

## Rules

- `getSchoolSeats` in `src/services/schoolSeats.ts` is the one answer: seats paid for, active students, how many over, and how many extras an open invoice already covers. A school with no recorded payment (`last_payment_date`) is never over, because the default of 100 seats was never bought.
- Extra students cost only the difference: the yearly price at the new student count, less the yearly price at the count already paid for or billed, times the whole months left, rounded up, divided by 12. Both yearly prices come from `calculateInvoice` in `src/config/pricing.ts`, which the quotes and the yearly invoice use, so the $99 yearly minimum and the one-app price cap apply. There is no second price list.
- When the difference is $0, or less than the $0.50 Stripe can collect, the students are covered. No invoice is prepared, the school is told nothing and is not marked as over, and they do not come up again next month. If the school grows until the difference is more than that, all students beyond the paid seats are billed for that difference.

  | One app, 12 months left | Yearly prices | Extras |
  | --- | --- | --- |
  | 800 to 850 students | $3,000 to $3,000 | $0, covered |
  | 740 to 800 students | $2,960 to $3,000 | $40 |
  | 10 to 20 students | $99 to $99 | $0, covered |
  | 800 to 1,010 students | $3,000 to $3,030 | $30 |

- The apps and after-hours monitoring come from the school's yearly order (below), so an app it bought that is not live yet is priced in, and a school at the one-app price cap still pays for monitoring its extra students.
- A super admin can change the price on the prepared invoice. Changing the extra students works it out again.
- An invoice is prepared from 6 pm on the last day of the month in the school's own timezone. A worker that was down catches up during the first five days, only for schools that were already over. A school back under its seats gets none.
- Nothing is prepared with one month or less left on the plan, because the renewal counts those students. A plan with no end date is prepared without a price, for a super admin to fill in.
- A later invoice is priced on top of the school's earlier open ones, so they are sent in month order. When an earlier one is discarded, voided or given a different number of students, the later unsent ones are priced again and have to be checked again. A sent invoice changes only through a correction (below): if an earlier one is canceled or corrected after a later one was sent, check the price on the later one.
- A sent, unpaid invoice covers its students in later months. A discarded or canceled one covers nobody, so they come up again at the next month end.
- Notices are on screen only and state no price.

## What a school bought

`school_yearly_orders` keeps every yearly order: the apps, the students and whether it has after-hours monitoring. The newest one prices the extras. `src/services/schoolYearlyOrders.ts` owns it.

- A paid yearly invoice records its order in the payment's own transaction. The invoice says whether it has monitoring under `afterHoursMonitoring` in its Stripe metadata. An onboarding payment records the approved order, live apps or not.
- A school that paid before orders were kept has none, and an invoice sent before this release does not say about monitoring. Such an order has to be confirmed: the school gets no notice, no over mark and no invoice until a super admin fills in **Yearly order** on the school's page. **Extra Students** lists the schools that wait for it, and the button on the schools list counts them. A month that ended while a school waited is still billed when it is confirmed within the five catch-up days.
- Correcting an order sets the paid seats and prices the unsent invoices again, which then have to be checked again. Sent and paid invoices stay as they are; correct them on their own.
- `max_licenses` of a school that has paid changes only through a payment or its yearly order. The school page refuses any other change.
- One yearly invoice counts once. Stripe may send its payment again at any time, and a repeat changes neither the seats, the total nor the end date. For payments from before orders were kept, the audit log is the record.

## Corrections, credits and cancellations

A super admin can lower a sent or paid extras invoice, or cancel one that is not paid yet, from its card. `src/services/seatInvoiceCredits.ts` owns it.

- **Correct** takes the numbers the invoice should have had: students, months left, price. It shows what was billed, what it should have been and the credit, and nothing happens until that exact credit is approved with a reason. The reason is printed on the credit note, and Stripe emails the school a copy.
- On an unpaid invoice the credit lowers what the school owes. On a paid one it goes to the school's Stripe account, and Stripe takes it off the school's next invoice, yearly or extras. SchoolPilot never returns money: to do that, use Stripe.
- Students a correction takes off are no longer covered. On a paid invoice the paid seats go down by them, unless a yearly order set the seats after the payment. Those still active come up again at the next month end. To forgive part of the price and keep the students paid for, change only the price.
- A correction only goes down. Students who were missed come up at the next month end by themselves. An unpaid invoice that was too low can be canceled, and its students are billed again at the next month end.
- **Cancel invoice** voids an unpaid invoice in Stripe. A paid one cannot be canceled, only corrected, down to nothing if need be.
- The invoice keeps its own numbers. `credits` on its row lists each correction with who approved it, when and why, and the audit log has `billing.extra_seats_credit_issued` and `billing.extra_seats_invoice_canceled`.
- An approval counts once. It carries the invoice's `revision` and the credit that was on screen, and a payment that arrives meanwhile asks for a new look. When Stripe's answer gets lost, the card offers **Finish correction**, which looks for the credit note Stripe already made before it asks for one.
- An invoice that was credited in Stripe itself is refused here, because SchoolPilot does not know what that credit was for. Finish it in Stripe, and set the seats through the yearly order.
- A yearly invoice may be paid partly or fully by such a credit. `total_paid` counts the money that arrived, so a credit is not counted twice.

## Flow

1. The hourly worker job `prepareSeatInvoices` keeps the date each school first went over (`school_seat_overages`) and prepares invoices (`school_seat_invoices`, at most one per school and month). It never contacts Stripe.
2. A super admin checks the numbers on **Extra Students**, or on the school's page, and presses Send or Discard. Send, Check payment and the corrections above are all that contact Stripe. An interrupted send continues with the same Stripe invoice.
3. When the invoice is paid, `max_licenses` rises by the extra students and the amount is recorded. The plan's end date, tier, status and product licenses are not touched, and a failed payment does not mark the school past due.
4. A yearly payment sets the seats to its own student count, so it closes a prepared invoice, and an extras invoice paid later adds no seats. A school that came in through [onboarding](ONBOARDING_2.md) renews its approved order, so its seats return to that order's student count and any students beyond it come up as extras at the next month end. When that renewal was paid early, extras already billed to the end of the old term are charged for the new year only.

Extras invoices name their school under `extraSeatsSchoolId`, never `schoolId`. Every version of the yearly webhook adds a year to the school named under `schoolId`, so an older app version ignores these instead. After such a rollback, **Check payment** asks Stripe about a sent invoice.

## API

- `GET /api/schools/:schoolId/seat-notice`: `admin` and `school_admin` of that active school. Returns `{notice}`, null within the paid seats.
- `/api/super-admin/seat-invoices`, super admin only: `GET /` (optional `schoolId`), `PATCH /:id`, `POST /:id/send`, `POST /:id/discard`, `POST /:id/check`, `POST /:id/correction-preview`, `POST /:id/correct`, `POST /:id/finish-correction`, `POST /:id/cancel`. Changes carry the invoice's `revision`; a stale one returns 409. `GET /` also returns `toConfirm`, the schools whose order has to be confirmed.
- `PUT /api/super-admin/seat-invoices/yearly-orders/:schoolId`, super admin only: `products`, `studentCount`, `afterHours`, and the `seenOrderId` and `seenSeats` the form was opened with.

## Migration and release

`school-seat-billing-20261222` adds the three tables with forced tenant RLS. The reviewed `schoolSeatBilling` bundle appends them after the immutable 142-table app button inventory; the source and CI target is `schoolSeatBillingPostExpand` with 145 tables. Source inventory is not production admission: preserve the live API and worker table lists and add only these three.

Follow the [production runbook](PRODUCTION_DEPLOYMENT.md#schema-changes), backend before frontend, with the reviewed one-shot table delta:

```text
--enable-rls-table school_seat_overages,school_seat_invoices,school_yearly_orders
```

`school-seat-credits-20261223` adds three columns and one check to `school_seat_invoices`. It adds no table, so it needs no table admission. Release the backend before the website, whose page reads the new fields. An older backend ignores the columns: after such a rollback, send, pay and correct nothing until it is forward again, because it counts a corrected invoice's students in full.

The Stripe webhook endpoint needs the `invoice.voided` event as well as the two invoice events it already receives. Without it, use **Check payment** after voiding an invoice in Stripe.

After the release, confirm the yearly order of each school listed on **Extra Students**. The date a school first went over starts from this release for schools that are already over.
