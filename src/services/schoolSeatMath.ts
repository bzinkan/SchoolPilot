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

/** What a school's yearly price is made of, besides its students. */
export interface SeatOrder {
  /** Every app the school bought, live or not. */
  products: ProductKey[];
  afterHours: boolean;
}

/**
 * What extra students add to a school's yearly price: the yearly invoice with
 * them less the yearly invoice without them. Both come from calculateInvoice, so
 * the yearly minimum and the one-app cap apply and the answer can be 0.
 */
export function extraSeatsYearlyCents(input: {
  order: SeatOrder;
  coveredStudents: number;
  extraStudents: number;
}): number {
  const yearly = (students: number) => calculateInvoice(input.order.products, students, {
    has24x7Monitoring: input.order.afterHours,
  }).totalCents;
  return Math.max(0, yearly(input.coveredStudents + input.extraStudents) - yearly(input.coveredStudents));
}

/** The months left of a yearly price. Null until the months are known. */
export function seatInvoiceTotalCents(input: {
  yearlyCents: number;
  monthsLeft: number | null;
}): number | null {
  if (input.monthsLeft === null) return null;
  return Math.round((input.yearlyCents * input.monthsLeft) / 12);
}

export interface SeatCountInput {
  hasRecordedPayment: boolean;
  seatsPaid: number | null;
  activeStudents: number;
  extrasBilled: number;
  extrasPrepared: number;
  /** What the school bought for the year, or null until someone confirms it. */
  order: SeatOrder | null;
  /** Months the next month end would bill for, or null without an end date. */
  monthsLeft: number | null;
}

export interface SeatCounts extends SeatCountInput {
  /**
   * Active students beyond the paid seats, without those that cost nothing more.
   * Always 0 without a recorded payment or a confirmed order.
   */
  over: number;
  /**
   * Active students beyond the paid seats of a school whose yearly order is not
   * confirmed. Nothing can be said about their price, so nothing is billed.
   */
  awaitingOrder: number;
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
  const nothing = { ...input, over: 0, awaitingOrder: 0, extrasToBill: 0, extrasAtNoCost: 0 };
  if (seatsPaid === null) return nothing;
  const beyond = Math.max(0, input.activeStudents - seatsPaid);
  if (input.order === null) return { ...nothing, awaitingOrder: beyond };
  const coveredStudents = seatsPaid + input.extrasBilled + input.extrasPrepared;
  const uncovered = Math.max(0, input.activeStudents - coveredStudents);
  const free = uncovered > 0 && costsNothing(input.order, input.monthsLeft, coveredStudents, uncovered);
  return {
    ...nothing,
    over: beyond - (free ? uncovered : 0),
    extrasToBill: free ? 0 : uncovered,
    extrasAtNoCost: free ? uncovered : 0,
  };
}

/** True when there is nothing to bill, or less than Stripe can collect. */
function costsNothing(
  order: SeatOrder,
  monthsLeft: number | null,
  coveredStudents: number,
  extraStudents: number
): boolean {
  const yearlyCents = extraSeatsYearlyCents({ order, coveredStudents, extraStudents });
  if (yearlyCents === 0) return true;
  if (monthsLeft === null || monthsLeft <= MONTHS_LEFT_TO_RENEWAL) return false;
  return seatInvoiceTotalCents({ yearlyCents, monthsLeft })! < MINIMUM_INVOICE_CENTS;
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

/** The known apps in a stored list, always in the same order. */
export function parseSeatProducts(products: string): ProductKey[] {
  const listed = new Set(products.split(","));
  return (Object.keys(PRODUCT_PRICING) as ProductKey[]).filter((product) => listed.has(product));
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
