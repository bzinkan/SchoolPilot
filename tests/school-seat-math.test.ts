import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { calculateInvoice } from "../src/config/pricing.js";
import {
  buildSeatNotice,
  countSeats,
  dueBillingMonth,
  nextMonth,
  priceSeatInvoice,
  wholeMonthsLeft,
  yearlySeatRates,
} from "../src/services/schoolSeatMath.js";

const NEW_YORK = "America/New_York";
const counts = (input: Partial<Parameters<typeof countSeats>[0]> = {}) => countSeats({
  hasRecordedPayment: true, seatsPaid: 200, activeStudents: 212, extrasBilled: 0, extrasPrepared: 0, ...input,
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
  it("charges an extra student for the months left only", () => {
    const price = priceSeatInvoice({
      extraStudents: 12, monthsLeft: 6, rateCents: 300, afterHoursRateCents: 100, includeAfterHours: false,
    });
    assert.deepEqual(price, { seatCents: 150, afterHoursCents: 0, totalCents: 1_800 });
  });

  it("adds after-hours monitoring only when it is ticked", () => {
    const price = priceSeatInvoice({
      extraStudents: 10, monthsLeft: 6, rateCents: 300, afterHoursRateCents: 100, includeAfterHours: true,
    });
    assert.deepEqual(price, { seatCents: 150, afterHoursCents: 50, totalCents: 2_000 });
  });

  it("has no total until the months and the rate are known", () => {
    const input = { extraStudents: 3, afterHoursRateCents: null, includeAfterHours: false };
    assert.equal(priceSeatInvoice({ ...input, monthsLeft: null, rateCents: 300 }), null);
    assert.equal(priceSeatInvoice({ ...input, monthsLeft: 5, rateCents: null }), null);
  });

  it("reads the yearly rate from the yearly invoice", () => {
    for (const products of [["CLASSPILOT"], ["CLASSPILOT", "PASSPILOT"], ["CLASSPILOT", "GOPILOT", "PASSPILOT"]] as const) {
      const yearly = calculateInvoice([...products], 640, { has24x7Monitoring: true });
      const rates = yearlySeatRates(products, 640);
      assert.equal(rates?.rateCents, yearly.lineItems.reduce((sum, item) => sum + item.perStudentCents, 0));
      assert.equal(rates?.afterHoursRateCents, yearly.addonItems[0]?.unitAmountCents);
    }
    assert.equal(yearlySeatRates([], 640), null);
  });

  it("prices extras by the school's size, without the yearly minimum or cap", () => {
    const rate = (products: Parameters<typeof yearlySeatRates>[0], students: number) => yearlySeatRates(products, students)?.rateCents;
    assert.deepEqual([12, 900, 999, 1000, 1200].map((students) => rate(["PASSPILOT"], students)), [400, 400, 400, 300, 300]);
    assert.deepEqual([12, 1200].map((students) => rate(["CLASSPILOT", "PASSPILOT"], students)), [500, 500]);
    assert.deepEqual([12, 1200].map((students) => rate(["CLASSPILOT", "GOPILOT", "PASSPILOT"], students)), [600, 600]);
    const twelve = { extraStudents: 12, monthsLeft: 12, rateCents: 400, afterHoursRateCents: 100, includeAfterHours: false };
    assert.equal(priceSeatInvoice(twelve)?.totalCents, 4800, "never raised to the $99 yearly minimum");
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
  });

  it("gives the counts and what happens next, and no price", () => {
    assert.deepEqual(notice(), {
      seatsPaid: 200, activeStudents: 212, over: 12, invoiced: 0, beingPrepared: 0, toBill: 12,
      nextStep: "billed_this_month_end",
    });
  });

  it("follows the invoice and the plan", () => {
    assert.equal(notice({ extrasBilled: 12 })?.nextStep, null);
    assert.equal(notice({}, { closedMonth: "2026-11" })?.nextStep, "billed_next_month_end");
    assert.equal(notice({}, { planEndsAt: new Date("2026-12-20T15:00:00Z") })?.nextStep, "counted_in_renewal");
    assert.equal(notice({}, { planEndsAt: null })?.nextStep, "contact");
  });
});
