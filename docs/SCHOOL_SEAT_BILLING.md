# Extra students over the paid seats

A school pays yearly for a number of seats (`schools.max_licenses`). When it has more active students than that, its admins are told, and the extra students are billed at the end of the month for the months left on the yearly plan. Adding, importing and syncing students is never blocked, and the yearly renewal does not change.

## Rules

- `getSchoolSeats` in `src/services/schoolSeats.ts` is the one answer: seats paid for, active students, how many over, and how many extras an open invoice already covers. A school with no recorded payment (`last_payment_date`) is never over, because the default of 100 seats was never bought.
- An extra student is charged once: the yearly price times the whole months left, rounded up, divided by 12. The rate comes from `perStudentRateDollars` in `src/config/pricing.ts`, at the school's whole active student count. There is no second price list.
- The yearly minimum and the one-app price cap belong to the yearly order and are not applied to extras. For a school on the minimum, or a one-app school at the cap (750 to 999 students), the extras come out above what the yearly invoice would add. A super admin can change the price on the prepared invoice.
- The apps on an invoice are the ones active when it is prepared. If a school has bought an app that is not live yet, check the price before sending.
- An invoice is prepared from 6 pm on the last day of the month in the school's own timezone. A worker that was down catches up during the first five days, only for schools that were already over. A school back under its seats gets none.
- Nothing is prepared with one month or less left on the plan, because the renewal counts those students. A plan with no end date is prepared without a price, for a super admin to fill in.
- After-hours monitoring is a tick box on the prepared invoice, off to begin with, because the yearly invoice does not store it.
- A sent, unpaid invoice covers its students in later months. A discarded or voided one covers nobody, so they come up again at the next month end.
- Notices are on screen only and state no price.

## Flow

1. The hourly worker job `prepareSeatInvoices` keeps the date each school first went over (`school_seat_overages`) and prepares invoices (`school_seat_invoices`, at most one per school and month). It never contacts Stripe.
2. A super admin checks the numbers on **Extra Students**, or on the school's page, and presses Send or Discard. Only Send contacts Stripe. An interrupted send continues with the same Stripe invoice.
3. When the invoice is paid, `max_licenses` rises by the extra students and the amount is recorded. The plan's end date, tier, status and product licenses are not touched, and a failed payment does not mark the school past due.
4. A yearly payment sets the seats to its own student count, so it closes a prepared invoice, and an extras invoice paid later adds no seats. A school that came in through [onboarding](ONBOARDING_2.md) renews its approved order, so its seats return to that order's student count and any students beyond it come up as extras at the next month end. When that renewal was paid early, extras already billed to the end of the old term are charged for the new year only.

Extras invoices name their school under `extraSeatsSchoolId`, never `schoolId`. Every version of the yearly webhook adds a year to the school named under `schoolId`, so an older app version ignores these instead. After such a rollback, **Check payment** asks Stripe about a sent invoice.

## API

- `GET /api/schools/:schoolId/seat-notice`: `admin` and `school_admin` of that active school. Returns `{notice}`, null within the paid seats.
- `/api/super-admin/seat-invoices`, super admin only: `GET /` (optional `schoolId`), `PATCH /:id`, `POST /:id/send`, `POST /:id/discard`, `POST /:id/check`. Changes carry the invoice's `revision`; a stale one returns 409.

## Migration and release

`school-seat-billing-20261222` adds the two tables with forced tenant RLS. The reviewed `schoolSeatBilling` bundle appends them after the immutable 142-table app button inventory; the source and CI target is `schoolSeatBillingPostExpand` with 144 tables. Source inventory is not production admission: preserve the live API and worker table lists and add only these two.

Follow the [production runbook](PRODUCTION_DEPLOYMENT.md#schema-changes), backend before frontend, with the reviewed one-shot table delta:

```text
--enable-rls-table school_seat_overages,school_seat_invoices
```

The Stripe webhook endpoint needs the `invoice.voided` event as well as the two invoice events it already receives. Without it, use **Check payment** after voiding an invoice in Stripe.

The date a school first went over starts from this release for schools that are already over.
