import { PRODUCT_PRICING, calculateInvoice, type ProductKey } from "../config/pricing.js";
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

/**
 * What extra students add to a school's yearly price: the yearly invoice with
 * them less the yearly invoice without them. Both come from calculateInvoice, so
 * the yearly minimum and the one-app cap apply and the answer can be 0. Null
 * when the school's apps are not known.
 */
export function extraSeatsYearlyCents(input: {
  products: readonly ProductKey[];
  coveredStudents: number;
  extraStudents: number;
  includeAfterHours: boolean;
}): number | null {
  if (input.products.length === 0) return null;
  const yearly = (students: number) => calculateInvoice([...input.products], students, {
    has24x7Monitoring: input.includeAfterHours,
  }).totalCents;
  return Math.max(0, yearly(input.coveredStudents + input.extraStudents) - yearly(input.coveredStudents));
}

/** The months left of a yearly price. Null until both numbers are known. */
export function seatInvoiceTotalCents(input: {
  yearlyCents: number | null;
  monthsLeft: number | null;
}): number | null {
  if (input.yearlyCents === null || input.monthsLeft === null) return null;
  return Math.round((input.yearlyCents * input.monthsLeft) / 12);
}

export interface SeatCountInput {
  hasRecordedPayment: boolean;
  seatsPaid: number | null;
  activeStudents: number;
  extrasBilled: number;
  extrasPrepared: number;
  products: ProductKey[];
  /** Months the next month end would bill for, or null without an end date. */
  monthsLeft: number | null;
}

export interface SeatCounts extends SeatCountInput {
  /**
   * Active students beyond the paid seats, without those that cost nothing more.
   * Always 0 without a recorded payment.
   */
  over: number;
  /** Extra students no invoice covers yet. */
  extrasToBill: number;
  /** Extra students the yearly price already covers, such as at the one-app cap. */
  extrasAtNoCost: number;
}

/**
 * `max_licenses` defaults to 100 for schools that never bought anything, so it
 * only counts as "paid for" once a payment is on record.
 */
export function countSeats(input: SeatCountInput): SeatCounts {
  const seatsPaid = input.hasRecordedPayment ? input.seatsPaid : null;
  if (seatsPaid === null) return { ...input, over: 0, extrasToBill: 0, extrasAtNoCost: 0 };
  const beyond = Math.max(0, input.activeStudents - seatsPaid);
  const coveredStudents = seatsPaid + input.extrasBilled + input.extrasPrepared;
  const uncovered = Math.max(0, input.activeStudents - coveredStudents);
  const free = uncovered > 0 && costsNothing(input, coveredStudents, uncovered);
  return {
    ...input,
    over: beyond - (free ? uncovered : 0),
    extrasToBill: free ? 0 : uncovered,
    extrasAtNoCost: free ? uncovered : 0,
  };
}

/** True when there is nothing to bill, or less than Stripe can collect. */
function costsNothing(input: SeatCountInput, coveredStudents: number, extraStudents: number): boolean {
  const yearlyCents = extraSeatsYearlyCents({
    products: input.products, coveredStudents, extraStudents, includeAfterHours: false,
  });
  if (yearlyCents === null || yearlyCents === 0) return yearlyCents === 0;
  if (input.monthsLeft === null || input.monthsLeft <= MONTHS_LEFT_TO_RENEWAL) return false;
  return seatInvoiceTotalCents({ yearlyCents, monthsLeft: input.monthsLeft })! < MINIMUM_INVOICE_CENTS;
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

export function parseSeatProducts(products: string): ProductKey[] {
  return products.split(",").filter((product): product is ProductKey => Object.hasOwn(PRODUCT_PRICING, product));
}

interface SeatTerm {
  closedMonth: string | null;
  planEndsAt: Date | null;
  timeZone: string | null;
}

/** Whether this month's billing has run, and the months the next one covers. */
export function nextSeatBilling(term: SeatTerm, now: Date): { closed: boolean; monthsLeft: number | null } {
  const month = monthOf(localDateInTimeZone(now, term.timeZone));
  const closed = term.closedMonth !== null && term.closedMonth >= month;
  return {
    closed,
    monthsLeft: term.planEndsAt
      ? wholeMonthsLeft(closed ? nextMonth(month) : month, term.planEndsAt, term.timeZone)
      : null,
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
  /** Students beyond the seats that the plan covers without another invoice. */
  covered: number;
  nextStep: ExtraSeatsNextStep | null;
}

export function buildSeatNotice(
  seats: SeatCounts & SeatTerm,
  now: Date
): SchoolSeatNotice | null {
  if (seats.over === 0 || seats.seatsPaid === null) return null;
  let nextStep: ExtraSeatsNextStep | null = null;
  if (seats.extrasToBill > 0) {
    const { closed, monthsLeft } = nextSeatBilling(seats, now);
    if (monthsLeft === null) nextStep = "contact";
    else if (monthsLeft <= MONTHS_LEFT_TO_RENEWAL) nextStep = "counted_in_renewal";
    else nextStep = closed ? "billed_next_month_end" : "billed_this_month_end";
  }
  return {
    seatsPaid: seats.seatsPaid,
    activeStudents: seats.activeStudents,
    over: seats.over,
    invoiced: seats.extrasBilled,
    beingPrepared: seats.extrasPrepared,
    toBill: seats.extrasToBill,
    covered: seats.extrasAtNoCost,
    nextStep,
  };
}
