import { calculateInvoice, PRODUCT_PRICING, type ProductKey } from "../config/pricing.js";
import { addLocalDays, localDateInTimeZone, localDateTimeUtc } from "../util/schoolTime.js";

/** Month-end invoices are prepared from 6 pm school time on the month's last day. */
const MONTH_END_LOCAL_TIME = "18:00";
/** Days into the next month on which a missed month end is still caught up. */
const CATCH_UP_DAYS = 5;
/** At or under this many months the yearly renewal counts the students instead. */
export const MONTHS_LEFT_TO_RENEWAL = 1;
/** Stripe carries smaller invoices over to the customer's next invoice. */
export const MINIMUM_INVOICE_CENTS = 50;
/** Stripe's largest invoice amount. */
export const MAXIMUM_INVOICE_CENTS = 99_999_999;

export interface SeatCountInput {
  hasRecordedPayment: boolean;
  seatsPaid: number | null;
  activeStudents: number;
  extrasBilled: number;
  extrasPrepared: number;
}

export interface SeatCounts extends SeatCountInput {
  /** Active students beyond the paid seats. Always 0 without a recorded payment. */
  over: number;
  /** Extra students no invoice covers yet. */
  extrasToBill: number;
}

/**
 * `max_licenses` defaults to 100 for schools that never bought anything, so it
 * only counts as "paid for" once a payment is on record.
 */
export function countSeats(input: SeatCountInput): SeatCounts {
  const over = input.hasRecordedPayment && input.seatsPaid !== null
    ? Math.max(0, input.activeStudents - input.seatsPaid)
    : 0;
  return {
    ...input,
    over,
    extrasToBill: Math.max(0, over - input.extrasBilled - input.extrasPrepared),
  };
}

export function monthOf(localDate: string): string {
  return localDate.slice(0, 7);
}

export function nextMonth(month: string): string {
  return monthOf(addLocalDays(`${month}-01`, 31));
}

/**
 * Whole months, rounded up, from the day after the billing month ends to the
 * school-local day the plan ends.
 */
export function wholeMonthsLeft(
  billingMonth: string,
  planEndsAt: Date,
  timeZone?: string | null
): number {
  const [endYear = 0, endMonth = 0, endDay = 1] = localDateInTimeZone(planEndsAt, timeZone)
    .split("-").map(Number);
  const [year = 0, month = 0] = nextMonth(billingMonth).split("-").map(Number);
  return (endYear - year) * 12 + (endMonth - month) + (endDay > 1 ? 1 : 0);
}

/**
 * The month whose extra students should be billed right now, or null. A worker
 * that was down at month end catches up during the first days of the next month,
 * but only for a school that was already over by then.
 */
export function dueBillingMonth(input: {
  now: Date;
  timeZone?: string | null;
  overSince: Date;
  closedMonth: string | null;
}): string | null {
  const today = localDateInTimeZone(input.now, input.timeZone);
  const month = monthOf(today);
  const alreadyClosed = (candidate: string) =>
    input.closedMonth !== null && input.closedMonth >= candidate;
  const isLastDay = monthOf(addLocalDays(today, 1)) !== month;
  if (isLastDay) {
    const opensAt = localDateTimeUtc(today, MONTH_END_LOCAL_TIME, input.timeZone);
    return input.now >= opensAt && !alreadyClosed(month) ? month : null;
  }
  if (Number(today.slice(8)) > CATCH_UP_DAYS) return null;
  const previous = monthOf(addLocalDays(`${month}-01`, -1));
  const overSinceMonth = monthOf(localDateInTimeZone(input.overSince, input.timeZone));
  return overSinceMonth <= previous && !alreadyClosed(previous) ? previous : null;
}

export interface YearlySeatRates {
  rateCents: number;
  afterHoursRateCents: number | null;
}

/**
 * The yearly price of one more student, read from the yearly invoice at the
 * school's full size so any size-based rate applies to the school as a whole.
 */
export function yearlySeatRates(
  products: readonly ProductKey[],
  studentCount: number
): YearlySeatRates | null {
  if (products.length === 0) return null;
  const pricing = calculateInvoice([...products], studentCount, { has24x7Monitoring: true });
  return {
    rateCents: pricing.lineItems.reduce((sum, item) => sum + item.perStudentCents, 0),
    afterHoursRateCents:
      pricing.addonItems.find((item) => item.key === "24x7_monitoring")?.unitAmountCents ?? null,
  };
}

export function parseSeatProducts(products: string): ProductKey[] {
  return products.split(",").filter((product): product is ProductKey => Object.hasOwn(PRODUCT_PRICING, product));
}

export interface SeatInvoicePriceInput {
  extraStudents: number;
  monthsLeft: number | null;
  rateCents: number | null;
  afterHoursRateCents: number | null;
  includeAfterHours: boolean;
}

export interface SeatInvoicePrice {
  /** Cents per extra student for the months left. */
  seatCents: number;
  afterHoursCents: number;
  totalCents: number;
}

/** Null until the months left and the rate are both known. */
export function priceSeatInvoice(input: SeatInvoicePriceInput): SeatInvoicePrice | null {
  if (input.monthsLeft === null || input.rateCents === null) return null;
  const share = (yearlyCents: number) => Math.round((yearlyCents * input.monthsLeft!) / 12);
  const seatCents = share(input.rateCents);
  const afterHoursCents = input.includeAfterHours ? share(input.afterHoursRateCents ?? 0) : 0;
  return {
    seatCents,
    afterHoursCents,
    totalCents: (seatCents + afterHoursCents) * input.extraStudents,
  };
}

export type ExtraSeatsNextStep =
  | "billed_this_month_end"
  | "billed_next_month_end"
  | "counted_in_renewal"
  | "contact";

/** What a school admin is told. Counts only: a notice never states a price. */
export interface SchoolSeatNotice {
  seatsPaid: number;
  activeStudents: number;
  over: number;
  invoiced: number;
  beingPrepared: number;
  toBill: number;
  nextStep: ExtraSeatsNextStep | null;
}

export function buildSeatNotice(
  seats: SeatCounts & { closedMonth: string | null; planEndsAt: Date | null; timeZone: string | null },
  now: Date
): SchoolSeatNotice | null {
  if (seats.over === 0 || seats.seatsPaid === null) return null;
  let nextStep: ExtraSeatsNextStep | null = null;
  if (seats.extrasToBill > 0) {
    const month = monthOf(localDateInTimeZone(now, seats.timeZone));
    const closed = seats.closedMonth !== null && seats.closedMonth >= month;
    const billingMonth = closed ? nextMonth(month) : month;
    if (!seats.planEndsAt) nextStep = "contact";
    else if (wholeMonthsLeft(billingMonth, seats.planEndsAt, seats.timeZone) <= MONTHS_LEFT_TO_RENEWAL) {
      nextStep = "counted_in_renewal";
    } else nextStep = closed ? "billed_next_month_end" : "billed_this_month_end";
  }
  return {
    seatsPaid: seats.seatsPaid,
    activeStudents: seats.activeStudents,
    over: seats.over,
    invoiced: seats.extrasBilled,
    beingPrepared: seats.extrasPrepared,
    toBill: seats.extrasToBill,
    nextStep,
  };
}
