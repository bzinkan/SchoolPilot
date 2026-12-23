import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { calculateInvoice } from "../src/config/pricing.js";
import {
  buildSeatNotice,
  countSeats,
  dueBillingMonth,
  extraSeatsYearlyCents,
  nextMonth,
  seatInvoiceTotalCents,
  wholeMonthsLeft,
} from "../src/services/schoolSeatMath.js";

const NEW_YORK = "America/New_York";
const counts = (input: Partial<Parameters<typeof countSeats>[0]> = {}) => countSeats({
  hasRecordedPayment: true, seatsPaid: 200, activeStudents: 212, extrasBilled: 0, extrasPrepared: 0,
  order: { products: ["PASSPILOT"], afterHours: false }, monthsLeft: 7, ...input,
});

describe("school seat counts", () => {
  it("counts over, at and under the paid seats", () => {
    assert.equal(counts().over, 12);
    assert.equal(counts({ activeStudents: 200 }).over, 0);
    assert.equal(counts({ activeStudents: 150 }).over, 0);
  });

  it("never calls a school over without a recorded payment or a seat number", () => {
    assert.equal(counts({ hasRecordedPayment: false, seatsPaid: 100, activeStudents: 480 }).over, 0);
    assert.equal(counts({ seatsPaid: null }).over, 0);
  });

  it("leaves out extra students an open invoice already covers", () => {
    assert.equal(counts({ extrasBilled: 12 }).extrasToBill, 0);
    assert.equal(counts({ extrasBilled: 5, extrasPrepared: 4 }).extrasToBill, 3);
    assert.equal(counts({ extrasBilled: 40 }).extrasToBill, 0);
  });

  it("does not call a school over for students that add nothing to the yearly price", () => {
    const summary = (input: Parameters<typeof counts>[0]) => {
      const { over, extrasToBill, extrasAtNoCost } = counts(input);
      return [over, extrasToBill, extrasAtNoCost];
    };
    // One app costs $3,000 a year from 750 to 1,000 students.
    assert.deepEqual(summary({ seatsPaid: 800, activeStudents: 850 }), [0, 0, 50]);
    assert.deepEqual(summary({ seatsPaid: 800, activeStudents: 1000 }), [0, 0, 200]);
    assert.deepEqual(summary({ seatsPaid: 10, activeStudents: 20 }), [0, 0, 10]);
    // Past the cap every one of them is billed, for the difference.
    assert.deepEqual(summary({ seatsPaid: 800, activeStudents: 1010 }), [210, 210, 0]);
    // 60 billed up to the cap, 50 more inside it.
    assert.deepEqual(summary({ seatsPaid: 740, activeStudents: 850, extrasBilled: 60 }), [60, 0, 50]);
    // Two apps have no cap, and neither does after-hours monitoring.
    const inside = { seatsPaid: 800, activeStudents: 850 };
    assert.deepEqual(summary({ ...inside, order: { products: ["CLASSPILOT", "PASSPILOT"], afterHours: false } }), [50, 50, 0]);
    assert.deepEqual(summary({ ...inside, order: { products: ["PASSPILOT"], afterHours: true } }), [50, 50, 0]);
  });

  it("says only that the order has to be confirmed while nobody knows what the school bought", () => {
    const summary = (input: Parameters<typeof counts>[0]) => {
      const { over, extrasToBill, extrasAtNoCost, awaitingOrder } = counts({ order: null, ...input });
      return [over, extrasToBill, extrasAtNoCost, awaitingOrder];
    };
    assert.deepEqual(summary({}), [0, 0, 0, 12]);
    assert.deepEqual(summary({ activeStudents: 200 }), [0, 0, 0, 0]);
    assert.deepEqual(summary({ hasRecordedPayment: false, seatsPaid: 100 }), [0, 0, 0, 0]);
    assert.equal(counts().awaitingOrder, 0);
  });

  it("covers students whose share is too small for Stripe to collect", () => {
    // $1 a year more than the $99 minimum.
    const small = { seatsPaid: 24, activeStudents: 25 };
    assert.equal(counts({ ...small, monthsLeft: 5 }).over, 0);
    assert.equal(counts({ ...small, monthsLeft: 6 }).over, 1);
    assert.equal(counts({ ...small, monthsLeft: null }).over, 1);
    assert.equal(counts({ ...small, monthsLeft: 1 }).over, 1, "the renewal counts them");
  });
});

describe("months left and month end", () => {
  it("counts whole months from the next month, rounded up", () => {
    const ends = (iso: string) => new Date(iso);
    assert.equal(wholeMonthsLeft("2026-06", ends("2027-01-01T15:00:00Z"), NEW_YORK), 6);
    assert.equal(wholeMonthsLeft("2026-06", ends("2026-12-31T15:00:00Z"), NEW_YORK), 6);
    assert.equal(wholeMonthsLeft("2026-06", ends("2027-01-02T15:00:00Z"), NEW_YORK), 7);
    assert.equal(wholeMonthsLeft("2026-12", ends("2027-08-15T15:00:00Z"), NEW_YORK), 8);
    assert.equal(wholeMonthsLeft("2026-06", ends("2026-08-01T15:00:00Z"), NEW_YORK), 1);
    assert.equal(wholeMonthsLeft("2026-06", ends("2026-06-20T15:00:00Z"), NEW_YORK), 0);
  });

  it("reads the plan's last day in the school's timezone", () => {
    const midnightUtc = new Date("2027-02-02T03:00:00Z");
    assert.equal(wholeMonthsLeft("2026-06", midnightUtc, NEW_YORK), 7);
    assert.equal(wholeMonthsLeft("2026-06", midnightUtc, "UTC"), 8);
  });

  it("steps over the year and short months", () => {
    assert.equal(nextMonth("2026-12"), "2027-01");
    assert.equal(nextMonth("2026-01"), "2026-02");
    assert.equal(nextMonth("2026-02"), "2026-03");
  });

  const due = (iso: string, timeZone = NEW_YORK, extra: { overSince?: string; closedMonth?: string } = {}) => dueBillingMonth({
    now: new Date(iso), timeZone,
    overSince: new Date(extra.overSince ?? "2026-10-05T12:00:00Z"),
    closedMonth: extra.closedMonth ?? null,
  });

  it("opens on the evening of the last day, school time", () => {
    assert.equal(due("2026-11-30T22:59:00Z"), null);
    assert.equal(due("2026-11-30T23:00:00Z"), "2026-11");
    // 6 pm in New York is still 3 pm in Los Angeles.
    assert.equal(due("2026-11-30T23:00:00Z", "America/Los_Angeles"), null);
    assert.equal(due("2026-12-01T02:00:00Z", "America/Los_Angeles"), "2026-11");
    // It is already December in Auckland, whose own last evening came earlier.
    assert.equal(due("2026-11-30T06:00:00Z", "Pacific/Auckland"), "2026-11");
  });

  it("runs once a month and catches up a missed month end for a school already over", () => {
    assert.equal(due("2026-12-01T01:00:00Z", NEW_YORK, { closedMonth: "2026-11" }), null);
    assert.equal(due("2026-12-02T15:00:00Z"), "2026-11");
    assert.equal(due("2026-12-02T15:00:00Z", NEW_YORK, { closedMonth: "2026-11" }), null);
    assert.equal(due("2026-12-02T15:00:00Z", NEW_YORK, { overSince: "2026-12-01T15:00:00Z" }), null);
    assert.equal(due("2026-12-06T15:00:00Z"), null);
  });
});

describe("extra student prices", () => {
  const added = (
    from: number,
    to: number,
    products: Parameters<typeof calculateInvoice>[0] = ["PASSPILOT"],
    afterHours = false
  ) => extraSeatsYearlyCents({ order: { products, afterHours }, coveredStudents: from, extraStudents: to - from });

  it("charges the difference between the two yearly prices", () => {
    assert.equal(added(200, 212), 12 * 400);
    assert.equal(added(800, 850), 0, "already at the one-app cap");
    assert.equal(added(740, 800), 40_00, "only up to the one-app cap");
    assert.equal(added(10, 20), 0, "still the $99 yearly minimum");
    assert.equal(added(20, 30), 21_00, "from the $99 yearly minimum");
    assert.equal(added(800, 1010), 30_00);
    assert.equal(added(1000, 1012), 12 * 300);
    assert.equal(added(800, 850, ["CLASSPILOT", "PASSPILOT"]), 50 * 500);
    assert.equal(added(800, 850, ["CLASSPILOT", "GOPILOT", "PASSPILOT"]), 50 * 600);
  });

  it("comes to the yearly price itself, however the students are split over months", () => {
    for (const products of [["CLASSPILOT"], ["CLASSPILOT", "PASSPILOT"], ["CLASSPILOT", "GOPILOT", "PASSPILOT"]] as const) {
      for (const has24x7Monitoring of [false, true]) {
        const yearly = (students: number) => calculateInvoice([...products], students, { has24x7Monitoring }).totalCents;
        const steps = [10, 20, 30, 740, 800, 850, 999, 1000, 1010];
        const extras = steps.slice(1).reduce((sum, to, index) => sum + added(steps[index]!, to, [...products], has24x7Monitoring), 0);
        assert.equal(yearly(10) + extras, yearly(1010));
      }
    }
  });

  it("adds after-hours monitoring for a school that bought it", () => {
    assert.equal(added(200, 210, ["PASSPILOT"], true), 10 * 500);
    assert.equal(added(800, 850, ["PASSPILOT"], true), 50 * 100, "the cap is on the app, not the add-on");
  });

  it("charges the months left only, and has no total until they are known", () => {
    assert.equal(seatInvoiceTotalCents({ yearlyCents: 4_800, monthsLeft: 6 }), 2_400);
    assert.equal(seatInvoiceTotalCents({ yearlyCents: 4_000, monthsLeft: 12 }), 4_000);
    assert.equal(seatInvoiceTotalCents({ yearlyCents: 4_800, monthsLeft: null }), null);
  });
});

describe("the school's notice", () => {
  const now = new Date("2026-11-18T15:00:00Z");
  const notice = (input: Parameters<typeof counts>[0] = {}, term: { closedMonth?: string; planEndsAt?: Date | null } = {}) => buildSeatNotice({
    ...counts(input),
    closedMonth: term.closedMonth ?? null,
    planEndsAt: term.planEndsAt === undefined ? new Date("2027-07-01T15:00:00Z") : term.planEndsAt,
    timeZone: NEW_YORK,
  }, now);

  it("says nothing within the paid seats", () => {
    assert.equal(notice({ activeStudents: 200 }), null);
    assert.equal(notice({ hasRecordedPayment: false, seatsPaid: 100 }), null);
    assert.equal(notice({ seatsPaid: 800, activeStudents: 850 }), null, "nothing is owed for these students");
    assert.equal(notice({ order: null }), null, "nobody confirmed what the school bought");
  });

  it("gives the counts and what happens next, and no price", () => {
    assert.deepEqual(notice(), {
      seatsPaid: 200, activeStudents: 212, over: 12, invoiced: 0, beingPrepared: 0, toBill: 12, covered: 0,
      nextStep: "billed_this_month_end",
    });
  });

  it("follows the invoice and the plan", () => {
    assert.equal(notice({ extrasBilled: 12 })?.nextStep, null);
    assert.deepEqual(notice({ seatsPaid: 740, activeStudents: 850, extrasBilled: 60 }), {
      seatsPaid: 740, activeStudents: 850, over: 60, invoiced: 60, beingPrepared: 0, toBill: 0, covered: 50, nextStep: null,
    });
    assert.equal(notice({}, { closedMonth: "2026-11" })?.nextStep, "billed_next_month_end");
    assert.equal(notice({}, { planEndsAt: new Date("2026-12-20T15:00:00Z") })?.nextStep, "counted_in_renewal");
    assert.equal(notice({}, { planEndsAt: null })?.nextStep, "contact");
  });
});
