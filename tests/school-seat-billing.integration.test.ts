import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { and, eq } from "drizzle-orm";
import Stripe from "stripe";
import { createFakeStripe } from "./helpers/fakeStripe.js";

// Signatures are computed locally and every Stripe call goes to an in-memory
// stand-in: nothing in this file contacts Stripe.
const WEBHOOK_SECRET = "local-test-webhook-secret";
process.env.STRIPE_SECRET_KEY = "local-test-key";
process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
process.env.NODE_ENV = "test";
process.env.SCHEDULER_ENABLED = "false";

const { db, pool, sessionPool } = await import("../src/db.js");
const { productLicenses, schoolMemberships, schools } = await import("../src/schema/core.js");
const { students } = await import("../src/schema/students.js");
const { auditLogs, schoolInquiries } = await import("../src/schema/shared.js");
const { schoolSeatInvoices, schoolSeatOverages, schoolYearlyOrders } = await import("../src/schema/schoolSeats.js");
const { calculateInvoice } = await import("../src/config/pricing.js");
const { newApplication, readApplication, review } = await import("../src/services/onboardingPolicy.js");
const { runWithTenantContext } = await import("../src/middleware/tenantContext.js");
const { schedulerPool, schedulerLockPool } = await import("../src/services/schedulerDb.js");
const { setStripeClientForTests } = await import("../src/services/stripeClient.js");
const seatService = await import("../src/services/schoolSeats.js");
const yearlyOrders = await import("../src/services/schoolYearlyOrders.js");
const storage = await import("../src/services/storage.js");
const { signUserToken } = await import("../src/services/jwt.js");
const { default: errorMonitor } = await import("../src/services/errorMonitor.js");
const { createApp } = await import("../src/app.js");

const TAG = `seat_billing_${randomUUID()}`;
const DOMAIN = `${TAG}.example.invalid`;
const PLAN_ENDS = new Date("2027-06-01T15:00:00.000Z");
const NOVEMBER_END = new Date("2026-12-01T00:30:00.000Z"); // Nov 30, 7:30 pm in New York
const DECEMBER_END = new Date("2027-01-01T00:30:00.000Z"); // Dec 31, 7:30 pm in New York
const signer = new Stripe("local-test-key");
const schoolIds: string[] = [];
let stripe: ReturnType<typeof createFakeStripe>;
let server: Server;
let baseUrl: string;
let superToken: string;
let superId: string;

const asSystem = <T>(operation: () => Promise<T>) => runWithTenantContext({ isSuper: true }, operation);

async function addStudents(schoolId: string, count: number, status = "active") {
  if (count === 0) return;
  await asSystem(() => db.insert(students).values(Array.from({ length: count }, (_, index) => ({
    schoolId, firstName: "Made-up", lastName: `Student ${index}`, status,
  }))));
}

type SchoolOptions = {
  active: number;
  seats?: number;
  paid?: boolean;
  planEndsAt?: Date | null;
  timeZone?: string;
  /** What it bought for the year; null when nobody confirmed that yet. */
  order?: { products: string[]; afterHours: boolean } | null;
};

async function makeSchool(label: string, options: SchoolOptions) {
  const id = randomUUID();
  schoolIds.push(id);
  await asSystem(async () => {
    await db.insert(schools).values({
      id,
      name: `Seat fixture ${label}`,
      slug: `${TAG}_${label}`,
      domain: DOMAIN,
      planTier: "pro",
      planStatus: "active",
      activeUntil: options.planEndsAt === undefined ? PLAN_ENDS : options.planEndsAt,
      schoolTimezone: options.timeZone ?? "America/New_York",
      billingEmail: `billing@${DOMAIN}`,
      ...(options.seats === undefined ? {} : { maxLicenses: options.seats }),
      ...(options.paid === false ? {} : {
        lastPaymentDate: new Date("2026-06-01T15:00:00.000Z"), lastPaymentAmount: 60_000, totalPaid: 60_000,
      }),
    });
    await db.insert(productLicenses).values({
      schoolId: id, product: "PASSPILOT", status: "active", expiresAt: PLAN_ENDS,
    });
    if (options.paid !== false && options.order !== null) {
      const { products, afterHours } = options.order ?? { products: ["PASSPILOT"], afterHours: false };
      await db.insert(schoolYearlyOrders).values({
        schoolId: id, source: "super_admin", products: products.join(","), studentCount: options.seats, afterHours,
      });
    }
  });
  await addStudents(id, options.active);
  return id;
}

async function staffToken(schoolId: string, role: "admin" | "school_admin" | "teacher" | "office_staff" | "parent") {
  const email = `${role}.${randomUUID()}@${DOMAIN}`;
  const user = await asSystem(() => storage.createUser({ email, firstName: "Made-up", lastName: "Staff" }));
  await asSystem(() => storage.createMembership({ userId: user.id, schoolId, role, status: "active" }));
  return signUserToken({ userId: user.id, email, isSuperAdmin: false });
}

async function api(method: string, path: string, token: string | null, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, text };
}

async function deliver(type: string, object: object, eventId = `evt_${randomUUID()}`) {
  const payload = JSON.stringify({ id: eventId, object: "event", type, data: { object } });
  const response = await fetch(`${baseUrl}/admin/billing/stripe/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "stripe-signature": signer.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET }),
    },
    body: payload,
  });
  assert.equal(response.status, 200, await response.text());
}

const yearlyInvoice = (schoolId: string, studentCount: number, metadata: Record<string, string> = { afterHoursMonitoring: "no" }) => ({
  id: `in_yearly_${randomUUID()}`, object: "invoice", amount_paid: 70_000,
  metadata: { schoolId, studentCount: String(studentCount), products: "PASSPILOT", ...metadata },
});
const yearlyPaid = (schoolId: string, studentCount: number) => deliver("invoice.paid", yearlyInvoice(schoolId, studentCount));

/** Gives a school the approved, paid onboarding order that renews on its plan's end date. */
async function onboardedOrder(schoolId: string, studentCount: number, products = ["PASSPILOT"]) {
  const domain = `campus-${schoolId}.example`;
  const state = newApplication(readApplication({
    schoolName: "Onboarded fixture", contactName: "Made-up Contact", contactEmail: `it@${domain}`, domain,
    studentDomain: domain, billingEmail: `office@${domain}`, studentCount, products,
  }));
  state.emailVerified = true;
  review(state, "test-owner", { decision: "approved", version: state.quote.version, evidence: "Checked in a local fixture" });
  const { school } = await readSchool(schoolId);
  assert.ok(school.stripeCustomerId);
  Object.assign(state, {
    schoolId, stripeCustomerId: school.stripeCustomerId, invoiceQuoteVersion: state.quote.version,
    invoiceId: `in_first_${schoolId}`, renewalInvoiceId: `in_renewal_${schoolId}`,
    paidAt: "2026-06-01T15:00:00.000Z", termStart: "2026-06-01T15:00:00.000Z", renewalAt: PLAN_ENDS.toISOString(),
  });
  await asSystem(() => db.insert(schoolInquiries).values({
    id: state.id, schoolId, schoolName: state.schoolName, contactName: state.contactName,
    contactEmail: state.contactEmail, domain, onboarding: state,
  }));
  return {
    id: state.renewalInvoiceId, object: "invoice", customer: state.stripeCustomerId, status: "paid",
    currency: "usd", total: state.quote.totalCents, amount_paid: state.quote.totalCents, amount_remaining: 0,
    metadata: {
      schoolId, purpose: "renewal", onboardingId: state.id, quoteVersion: state.quote.version,
      studentCount: String(studentCount), products: products.join(","), renewalFor: PLAN_ENDS.toISOString(),
    },
  };
}

const scan = (now: Date) => asSystem(() => seatService.runSeatBillingScan(db, now));
const seatsOf = async (schoolId: string) => {
  const seats = await asSystem(() => seatService.getSchoolSeats(schoolId));
  assert.ok(seats);
  return seats;
};
const invoicesOf = (schoolId: string) => asSystem(() => db.select().from(schoolSeatInvoices)
  .where(eq(schoolSeatInvoices.schoolId, schoolId)).orderBy(schoolSeatInvoices.billingMonth));
async function onlyInvoice(schoolId: string) {
  const rows = await invoicesOf(schoolId);
  assert.equal(rows.length, 1);
  return rows[0]!;
}
const orderOf = (schoolId: string) => asSystem(() => yearlyOrders.getYearlyOrder(schoolId));
async function readSchool(id: string) {
  const [school] = await asSystem(() => db.select().from(schools).where(eq(schools.id, id)));
  const licenses = await asSystem(() => db.select().from(productLicenses).where(eq(productLicenses.schoolId, id)));
  assert.ok(school);
  return { school, licenses };
}
const auditActions = async (schoolId: string) => (await asSystem(() => db.select({ action: auditLogs.action })
  .from(auditLogs).where(and(eq(auditLogs.schoolId, schoolId), eq(auditLogs.entityType, "school_seat_invoice"))))).map((row) => row.action);

const seatApi = (method: string, path: string, body?: unknown) =>
  api(method, `/super-admin/seat-invoices${path}`, superToken, body);

/** A school 12 over 200 seats with its November invoice prepared. */
async function preparedSchool(label: string, options: Partial<SchoolOptions> = {}) {
  const id = await makeSchool(label, { active: 212, seats: 200, ...options });
  await scan(NOVEMBER_END);
  return { id, invoice: await onlyInvoice(id) };
}

async function sentSchool(label: string) {
  const { id, invoice } = await preparedSchool(label);
  const response = await seatApi("POST", `/${invoice.id}/send`, { revision: invoice.revision });
  assert.equal(response.status, 200, response.text);
  const sent = await onlyInvoice(id);
  assert.ok(sent.stripeInvoiceId);
  return { id, invoice: sent, stripeId: sent.stripeInvoiceId };
}

before(async () => {
  const email = `owner@${DOMAIN}`;
  const owner = await storage.createUser({ email, firstName: "Made-up", lastName: "Owner", isSuperAdmin: true });
  superId = owner.id;
  superToken = signUserToken({ userId: owner.id, email, isSuperAdmin: true });
  server = createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

beforeEach(() => {
  stripe = createFakeStripe();
  setStripeClientForTests(stripe);
});

after(async () => {
  try {
    setStripeClientForTests(undefined);
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    await asSystem(async () => {
      for (const id of schoolIds) {
        await db.delete(schoolSeatInvoices).where(eq(schoolSeatInvoices.schoolId, id));
        await db.delete(schoolSeatOverages).where(eq(schoolSeatOverages.schoolId, id));
        await db.delete(schoolYearlyOrders).where(eq(schoolYearlyOrders.schoolId, id));
        await db.delete(auditLogs).where(eq(auditLogs.schoolId, id));
        await db.delete(schoolInquiries).where(eq(schoolInquiries.schoolId, id));
        await db.delete(students).where(eq(students.schoolId, id));
        await db.delete(productLicenses).where(eq(productLicenses.schoolId, id));
        await db.delete(schoolMemberships).where(eq(schoolMemberships.schoolId, id));
        // Lifecycle guards retain school roots, so disable this fixture instead.
        await db.update(schools).set({ isActive: false, disabledAt: new Date(), lastPaymentDate: null }).where(eq(schools.id, id));
      }
    });
  } finally {
    await errorMonitor.disposeAndWait();
    await Promise.allSettled([pool.end(), sessionPool.end(), schedulerPool.end(), schedulerLockPool.end()]);
  }
});

describe("counting seats", { concurrency: false }, () => {
  it("counts over, at and under the limit from active students only", async () => {
    const over = await makeSchool("over", { active: 32, seats: 30 });
    await addStudents(over, 4, "inactive");
    const at = await makeSchool("at", { active: 30, seats: 30 });
    const under = await makeSchool("under", { active: 28, seats: 30 });

    assert.deepEqual(
      [await seatsOf(over), await seatsOf(at), await seatsOf(under)].map((seats) => [seats.activeStudents, seats.over]),
      [[32, 2], [30, 0], [28, 0]]
    );
  });

  it("never calls a school that has not paid over its default 100 seats", async () => {
    const id = await makeSchool("never-paid", { active: 120, paid: false });
    assert.equal((await readSchool(id)).school.maxLicenses, 100);
    const seats = await seatsOf(id);
    assert.deepEqual([seats.seatsPaid, seats.activeStudents, seats.over, seats.hasRecordedPayment], [100, 120, 0, false]);

    await scan(NOVEMBER_END);
    assert.equal((await invoicesOf(id)).length, 0);
    const notice = await api("GET", `/schools/${id}/seat-notice`, await staffToken(id, "admin"));
    assert.deepEqual([notice.status, notice.body], [200, { notice: null }]);
  });
});

describe("the school's notice", { concurrency: false }, () => {
  it("reaches school admins only, and states no price", async () => {
    const id = await makeSchool("notice", { active: 32, seats: 30, planEndsAt: new Date(Date.now() + 200 * 86_400_000) });
    const other = await makeSchool("notice-other", { active: 1, seats: 5 });
    const path = `/schools/${id}/seat-notice`;
    for (const role of ["admin", "school_admin"] as const) {
      const response = await api("GET", path, await staffToken(id, role));
      assert.equal(response.status, 200, response.text);
      assert.deepEqual(response.body.notice, {
        seatsPaid: 30, activeStudents: 32, over: 2, invoiced: 0, beingPrepared: 0, toBill: 2, covered: 0, nextStep: "billed_this_month_end",
      });
      assert.doesNotMatch(response.text, /cents|rate|price|total|\$/i);
    }
    for (const role of ["teacher", "office_staff", "parent"] as const) {
      const response = await api("GET", path, await staffToken(id, role));
      assert.equal(response.status, 403, response.text);
    }
    const outsider = await staffToken(other, "admin");
    assert.equal((await api("GET", path, outsider)).status, 403);
    // Naming their own school in the header does not open another school's path.
    assert.equal((await api("GET", path, outsider, undefined, { "x-school-id": other })).status, 403);
    assert.equal((await api("GET", path, null)).status, 401);
  });

  it("does not show seat billing to teachers through the school record", async () => {
    const { id } = await preparedSchool("record");
    const response = await api("GET", `/schools/${id}`, await staffToken(id, "teacher"));
    assert.equal(response.status, 200, response.text);
    assert.doesNotMatch(response.text, /overSince|over_since|extraStudents|seat_invoice/i);
  });

  it("never stops a school that is over from adding a student", async () => {
    const id = await makeSchool("adding", { active: 32, seats: 30 });
    const token = await staffToken(id, "admin");
    const response = await api("POST", "/students", token, { firstName: "Made-up", lastName: "Newcomer" }, { "x-school-id": id });
    assert.ok(response.status === 200 || response.status === 201, response.text);
    const bulk = await api("POST", "/students/bulk", token, {
      students: [{ firstName: "Made-up", lastName: "Second" }, { firstName: "Made-up", lastName: "Third" }],
    }, { "x-school-id": id });
    assert.ok(bulk.status === 200 || bulk.status === 201, bulk.text);
    assert.equal((await seatsOf(id)).over, 5);
  });
});

describe("month end", { concurrency: false }, () => {
  it("prepares one invoice for the months left of what they add to the yearly price", async () => {
    const { id, invoice } = await preparedSchool("month-end");
    const yearly = (students: number) => calculateInvoice(["PASSPILOT"], students).totalCents;
    assert.deepEqual(
      [invoice.status, invoice.billingMonth, invoice.seatsPaid, invoice.activeStudents, invoice.extraStudents, invoice.monthsLeft],
      ["prepared", "2026-11", 200, 212, 12, 6]
    );
    assert.equal(invoice.coveredStudents, 200);
    assert.equal(invoice.yearlyCents, yearly(212) - yearly(200));
    assert.equal(invoice.totalCents, invoice.yearlyCents / 2);
    assert.equal(invoice.includeAfterHours, false);

    await scan(NOVEMBER_END);
    await scan(new Date("2026-12-02T15:00:00.000Z"));
    assert.equal((await invoicesOf(id)).length, 1);
    assert.equal(stripe.invoiceStore.size, 0, "preparing never contacts Stripe");
  });

  it("prices newcomers on top of the students an unpaid invoice covers", async () => {
    const id = await makeSchool("large", { active: 1005, seats: 990 });
    await scan(NOVEMBER_END);
    const first = await onlyInvoice(id);
    // $3,015 a year for 1,005 students, and $3,000 for 990.
    assert.deepEqual([first.coveredStudents, first.extraStudents, first.yearlyCents], [990, 15, 1_500]);
    const sent = await seatApi("POST", `/${first.id}/send`, { revision: first.revision });
    assert.equal(sent.status, 200, sent.text);
    await addStudents(id, 8);
    await scan(DECEMBER_END);
    const second = (await invoicesOf(id))[1];
    assert.deepEqual([second?.coveredStudents, second?.extraStudents, second?.yearlyCents], [1005, 8, 2_400]);
  });

  it("covers students that add nothing to the yearly price, month after month, until it rises", async () => {
    const id = await makeSchool("capped", { active: 850, seats: 800, planEndsAt: new Date(Date.now() + 200 * 86_400_000) });
    const small = await makeSchool("minimum", { active: 20, seats: 10 });
    for (const month of [NOVEMBER_END, DECEMBER_END, new Date("2027-02-01T00:30:00.000Z")]) {
      await scan(month);
      assert.deepEqual([(await invoicesOf(id)).length, (await invoicesOf(small)).length], [0, 0]);
    }
    const seats = await seatsOf(id);
    assert.deepEqual([seats.over, seats.overSince, seats.extrasAtNoCost], [0, null, 50]);
    const notice = await api("GET", `/schools/${id}/seat-notice`, await staffToken(id, "admin"));
    assert.deepEqual([notice.status, notice.body], [200, { notice: null }]);
    const detail = await api("GET", `/super-admin/schools/${id}`, superToken);
    assert.deepEqual([detail.body.seats.over, detail.body.seats.extrasAtNoCost], [0, 50]);

    // 1,010 students cost $3,030 a year, $30 more than the 800 paid for.
    await asSystem(() => db.update(schools).set({ activeUntil: PLAN_ENDS }).where(eq(schools.id, id)));
    await addStudents(id, 160);
    await scan(new Date("2027-03-01T00:30:00.000Z"));
    const invoice = await onlyInvoice(id);
    assert.deepEqual(
      [invoice.billingMonth, invoice.extraStudents, invoice.monthsLeft, invoice.yearlyCents, invoice.totalCents],
      ["2027-02", 210, 3, 3_000, 750]
    );
    const sent = await seatApi("POST", `/${invoice.id}/send`, { revision: invoice.revision });
    assert.equal(sent.status, 200, sent.text);
    await deliver("invoice.paid", stripe.pay((await onlyInvoice(id)).stripeInvoiceId!));
    assert.equal((await readSchool(id)).school.maxLicenses, 1010);
  });

  it("prices every app the school bought, live or not", async () => {
    const order = { products: ["CLASSPILOT", "PASSPILOT"], afterHours: false };
    const { id, invoice } = await preparedSchool("not-live-yet", { active: 850, seats: 800, order });
    assert.deepEqual((await readSchool(id)).licenses.map((license) => license.product), ["PASSPILOT"]);
    assert.deepEqual([invoice.products, invoice.extraStudents, invoice.yearlyCents], ["CLASSPILOT,PASSPILOT", 50, 25_000]);
  });

  it("bills after-hours monitoring even when the app itself is at its price cap", async () => {
    const order = { products: ["PASSPILOT"], afterHours: true };
    const { invoice } = await preparedSchool("capped-monitoring", { active: 850, seats: 800, order });
    assert.deepEqual([invoice.includeAfterHours, invoice.yearlyCents, invoice.totalCents], [true, 5_000, 2_500]);
    const fewer = await seatApi("PATCH", `/${invoice.id}`, { revision: invoice.revision, extraStudents: 40 });
    assert.equal(fewer.body.invoice.yearlyCents, 4_000);
  });

  it("waits for the last day of the month in each school's own timezone", async () => {
    const east = await makeSchool("east", { active: 32, seats: 30, timeZone: "America/New_York" });
    const west = await makeSchool("west", { active: 32, seats: 30, timeZone: "America/Los_Angeles" });
    await scan(new Date("2026-11-30T15:00:00.000Z"));
    assert.deepEqual([(await invoicesOf(east)).length, (await invoicesOf(west)).length], [0, 0]);
    await scan(NOVEMBER_END); // 7:30 pm in New York, 4:30 pm in Los Angeles
    assert.deepEqual([(await invoicesOf(east)).length, (await invoicesOf(west)).length], [1, 0]);
    await scan(new Date("2026-12-01T03:00:00.000Z")); // 7 pm on November 30 in Los Angeles
    assert.equal((await onlyInvoice(west)).billingMonth, "2026-11");
  });

  it("keeps the date a school first went over and drops it when it is back under", async () => {
    const id = await makeSchool("since", { active: 32, seats: 30 });
    const first = new Date("2026-11-03T15:00:00.000Z");
    await scan(first);
    await scan(new Date("2026-11-20T15:00:00.000Z"));
    assert.deepEqual((await seatsOf(id)).overSince, first);

    await asSystem(() => db.update(students).set({ status: "inactive" }).where(eq(students.schoolId, id)));
    await scan(NOVEMBER_END);
    assert.equal((await seatsOf(id)).overSince, null);
    assert.equal((await invoicesOf(id)).length, 0, "a school back under its seats gets no invoice");
  });

  it("leaves the last month before renewal to the renewal", async () => {
    const id = await makeSchool("renewal", { active: 32, seats: 30, planEndsAt: new Date("2026-12-31T15:00:00.000Z") });
    await scan(NOVEMBER_END);
    assert.equal((await invoicesOf(id)).length, 0);
  });

  it("prepares nothing for a suspended school", async () => {
    const id = await makeSchool("suspended", { active: 32, seats: 30 });
    await asSystem(() => db.update(schools).set({ status: "suspended" }).where(eq(schools.id, id)));
    await scan(NOVEMBER_END);
    assert.equal((await invoicesOf(id)).length, 0);
  });

  it("shows a school with no plan end date without a price until the months are filled in", async () => {
    const { id, invoice } = await preparedSchool("no-end", { planEndsAt: null });
    assert.deepEqual([invoice.monthsLeft, invoice.totalCents], [null, null]);
    const refused = await seatApi("POST", `/${invoice.id}/send`, { revision: invoice.revision });
    assert.deepEqual([refused.status, refused.body.code], [400, "NOT_PRICED"]);
    assert.equal(stripe.invoiceStore.size, 0);

    const priced = await seatApi("PATCH", `/${invoice.id}`, { revision: invoice.revision, monthsLeft: 4 });
    assert.equal(priced.body.invoice.totalCents, (invoice.yearlyCents * 4) / 12);
    const sent = await seatApi("POST", `/${invoice.id}/send`, { revision: priced.body.invoice.revision });
    assert.equal(sent.status, 200, sent.text);
    assert.equal((await onlyInvoice(id)).status, "sent");
  });
});

describe("what a school bought", { concurrency: false }, () => {
  const confirm = (id: string, body: Record<string, unknown>, token = superToken) =>
    api("PUT", `/super-admin/seat-invoices/yearly-orders/${id}`, token, {
      products: ["PASSPILOT"], studentCount: 200, afterHours: false, seenOrderId: null, seenSeats: 200, ...body,
    });

  it("holds the notice and the invoice of an older school until it is confirmed", async () => {
    const id = await makeSchool("older", { active: 212, seats: 200, order: null, planEndsAt: new Date(Date.now() + 200 * 86_400_000) });
    const admin = await staffToken(id, "admin");
    await scan(NOVEMBER_END);
    assert.equal((await invoicesOf(id)).length, 0);
    assert.deepEqual((await api("GET", `/schools/${id}/seat-notice`, admin)).body, { notice: null });
    const waiting = (await seatApi("GET", "")).body.toConfirm.find((school: { schoolId: string }) => school.schoolId === id);
    assert.deepEqual([waiting.seatsPaid, waiting.activeStudents], [200, 212]);
    const detail = await api("GET", `/super-admin/schools/${id}`, superToken);
    assert.deepEqual([detail.body.yearlyOrder, detail.body.seats.over, detail.body.seats.awaitingOrder], [null, 0, 12]);
    assert.ok((await api("GET", "/super-admin/stats", superToken)).body.ordersToConfirm >= 1);

    assert.equal((await confirm(id, {}, admin)).status, 403);
    const confirmed = await confirm(id, {});
    assert.equal(confirmed.status, 200, confirmed.text);
    assert.deepEqual([confirmed.body.order.confirmed, confirmed.body.order.source], [true, "super_admin"]);
    assert.equal((await api("GET", `/schools/${id}/seat-notice`, admin)).body.notice.over, 12);
    assert.equal((await seatApi("GET", "")).body.toConfirm.some((school: { schoolId: string }) => school.schoolId === id), false);

    // The month that ended while it waited is still billed in the catch-up days.
    await scan(new Date("2026-12-02T15:00:00.000Z"));
    const invoice = await onlyInvoice(id);
    assert.deepEqual([invoice.billingMonth, invoice.status, invoice.extraStudents], ["2026-11", "prepared", 12]);
    assert.equal(stripe.invoiceStore.size, 0);
  });

  it("sets the paid seats, and refuses an old form, a wrong one or a school that never paid", async () => {
    const id = await makeSchool("corrected", { active: 212, seats: 100, order: null });
    const saved = await confirm(id, { seenSeats: 100, studentCount: 230, products: ["PASSPILOT", "GOPILOT"], afterHours: true });
    assert.equal(saved.status, 200, saved.text);
    assert.equal((await readSchool(id)).school.maxLicenses, 230);
    assert.equal((await seatsOf(id)).over, 0);
    for (const old of [{ seenSeats: 100, seenOrderId: saved.body.order.id }, { seenSeats: 230, seenOrderId: null }]) {
      const refused = await confirm(id, old);
      assert.deepEqual([refused.status, refused.body.code], [409, "STALE"]);
    }
    const seen = { seenSeats: 230, seenOrderId: saved.body.order.id };
    for (const wrong of [{ products: [] }, { products: ["PASSPILOT", "PASSPILOT"] }, { products: ["OTHER"] }, { studentCount: 0 }, { studentCount: 1.5 }, { afterHours: null }]) {
      assert.equal((await confirm(id, { ...seen, ...wrong })).status, 400, JSON.stringify(wrong));
    }
    assert.deepEqual([(await orderOf(id))?.id, (await readSchool(id)).school.maxLicenses], [saved.body.order.id, 230]);

    const unpaid = await makeSchool("corrected-unpaid", { active: 120, paid: false });
    const refused = await confirm(unpaid, { seenSeats: 100 });
    assert.deepEqual([refused.status, refused.body.code], [409, "NO_PAYMENT"]);
    assert.equal((await confirm(randomUUID(), {})).status, 404);
  });

  it("prices unsent invoices again when it is corrected, and leaves sent ones alone", async () => {
    const { id, invoice } = await preparedSchool("repriced");
    const first = await orderOf(id);
    const seen = { seenOrderId: first!.id };
    assert.equal((await confirm(id, { ...seen, products: ["CLASSPILOT", "PASSPILOT"], afterHours: true })).status, 200);
    const priced = await onlyInvoice(id);
    // 12 students at $5 for two apps and $1 for after-hours monitoring.
    assert.deepEqual([priced.products, priced.includeAfterHours, priced.yearlyCents, priced.totalCents], ["CLASSPILOT,PASSPILOT", true, 7_200, 3_600]);
    const stale = await seatApi("POST", `/${invoice.id}/send`, { revision: invoice.revision });
    assert.deepEqual([stale.status, stale.body.code], [409, "STALE"]);
    assert.equal((await seatApi("POST", `/${invoice.id}/send`, { revision: priced.revision })).status, 200);

    const second = await orderOf(id);
    assert.equal((await confirm(id, { seenOrderId: second!.id })).status, 200);
    assert.deepEqual([(await onlyInvoice(id)).status, (await onlyInvoice(id)).totalCents], ["sent", 3_600]);
  });

  it("drops an unsent invoice when the corrected seats already cover everyone", async () => {
    const { id } = await preparedSchool("covered-after-all");
    const order = await orderOf(id);
    assert.equal((await confirm(id, { seenOrderId: order!.id, studentCount: 212 })).status, 200);
    assert.equal((await onlyInvoice(id)).status, "discarded");
    assert.deepEqual([(await seatsOf(id)).over, (await seatsOf(id)).seatsPaid], [0, 212]);
  });

  it("is kept from the yearly invoice, with its after-hours monitoring", async () => {
    const id = await makeSchool("yearly-order", { active: 30, seats: 30, order: null });
    for (const [has24x7Monitoring, metadata] of [[true, "yes"], [false, "no"]] as const) {
      const sent = await api("POST", `/admin/billing/schools/${id}/send-invoice`, superToken, {
        studentCount: 40, products: ["PASSPILOT"], has24x7Monitoring,
      });
      assert.equal(sent.status, 200, sent.text);
      const invoice = stripe.invoiceStore.get(sent.body.invoiceId)!;
      assert.equal(invoice.metadata.afterHoursMonitoring, metadata);
      await deliver("invoice.paid", stripe.pay(sent.body.invoiceId));
      const order = await orderOf(id);
      assert.deepEqual([order?.source, order?.products, order?.studentCount, order?.afterHours, order?.confirmed],
        ["invoice", ["PASSPILOT"], 40, has24x7Monitoring, true]);
    }
  });

  it("has to be confirmed again after a yearly invoice that does not say", async () => {
    const id = await makeSchool("older-invoice", { active: 45, seats: 30 });
    await deliver("invoice.paid", yearlyInvoice(id, 40, {}));
    const seats = await seatsOf(id);
    assert.deepEqual([seats.seatsPaid, seats.over, seats.awaitingOrder, (await orderOf(id))?.confirmed], [40, 0, 5, false]);
  });

  it("is the only way to change a paying school's seats by hand", async () => {
    const paying = await makeSchool("paying", { active: 30, seats: 200 });
    const change = (id: string, body: unknown) => api("PATCH", `/super-admin/schools/${id}`, superToken, body);
    const refused = await change(paying, { name: "Not saved", maxLicenses: 100 });
    assert.deepEqual([refused.status, refused.body.code], [409, "PAID_SEATS"]);
    assert.deepEqual([(await readSchool(paying)).school.maxLicenses, (await readSchool(paying)).school.name], [200, "Seat fixture paying"]);
    assert.equal((await change(paying, { name: "Saved", maxLicenses: 200 })).status, 200);
    assert.equal((await readSchool(paying)).school.name, "Saved");

    const unpaid = await makeSchool("unpaid", { active: 1, paid: false });
    assert.equal((await change(unpaid, { maxLicenses: 60 })).status, 200);
    assert.equal((await readSchool(unpaid)).school.maxLicenses, 60);
  });
});

describe("a repeated yearly payment", { concurrency: false }, () => {
  it("changes nothing, even after extra students were paid for", async () => {
    const id = await makeSchool("yearly-repeat", { active: 212, seats: 30 });
    const invoice = yearlyInvoice(id, 200);
    await Promise.all([deliver("invoice.paid", invoice), deliver("invoice.paid", invoice)]);
    assert.equal((await readSchool(id)).school.totalPaid, 60_000 + 70_000);
    await asSystem(() => db.update(schools).set({ activeUntil: PLAN_ENDS }).where(eq(schools.id, id)));
    await scan(NOVEMBER_END);
    const extras = await onlyInvoice(id);
    assert.equal((await seatApi("POST", `/${extras.id}/send`, { revision: extras.revision })).status, 200);
    await deliver("invoice.paid", stripe.pay((await onlyInvoice(id)).stripeInvoiceId!));
    const paid = await readSchool(id);
    assert.equal(paid.school.maxLicenses, 212);

    await deliver("invoice.paid", invoice);
    assert.deepEqual(await readSchool(id), paid);
    const logged = await asSystem(() => db.select().from(auditLogs)
      .where(and(eq(auditLogs.schoolId, id), eq(auditLogs.action, "billing.invoice_paid"))));
    assert.equal(logged.length, 1);
  });

  it("is recognised when the first one came before orders were kept", async () => {
    const id = await makeSchool("yearly-repeat-older", { active: 30, seats: 212, order: null });
    const invoice = yearlyInvoice(id, 200);
    await asSystem(() => db.insert(auditLogs).values({
      schoolId: id, userId: "system", action: "billing.invoice_paid", entityType: "school", entityId: id,
      metadata: { invoiceId: invoice.id, amountPaid: 70_000 },
    }));
    const before = await readSchool(id);
    await deliver("invoice.paid", invoice);
    assert.deepEqual(await readSchool(id), before);
    await yearlyPaid(id, 220);
    assert.equal((await readSchool(id)).school.maxLicenses, 220, "a new yearly invoice still counts");
  });
});

describe("the super admin's prepared invoices", { concurrency: false }, () => {
  it("are out of reach for school staff", async () => {
    const { id, invoice } = await preparedSchool("staff-refused");
    const token = await staffToken(id, "admin");
    const body = { revision: invoice.revision };
    for (const [method, path] of [["GET", ""], ["PATCH", `/${invoice.id}`], ["POST", `/${invoice.id}/send`], ["POST", `/${invoice.id}/discard`], ["POST", `/${invoice.id}/check`]] as const) {
      const response = await api(method, `/super-admin/seat-invoices${path}`, token, method === "GET" ? undefined : body);
      assert.equal(response.status, 403, `${method} ${path}`);
    }
    assert.equal((await onlyInvoice(id)).status, "prepared");
  });

  it("are listed with the school's current count, and mark the school as over", async () => {
    const { id, invoice } = await preparedSchool("listed");
    await addStudents(id, 3);
    const list = await seatApi("GET", `?schoolId=${id}`);
    assert.equal(list.status, 200, list.text);
    assert.equal(list.body.invoices.length, 1);
    assert.equal(list.body.invoices[0].id, invoice.id);
    assert.deepEqual(list.body.invoices[0].current, { seatsPaid: 200, activeStudents: 215, over: 15 });

    const detail = await api("GET", `/super-admin/schools/${id}`, superToken);
    assert.equal(detail.body.seats.over, 15);
    assert.equal(detail.body.seats.overSince, NOVEMBER_END.toISOString());
    const all = await api("GET", `/super-admin/schools?search=${TAG}`, superToken);
    const listed = all.body.schools.find((school: { id: string }) => school.id === id);
    assert.deepEqual([listed.seats.over, listed.seats.extrasPrepared], [15, 12]);
  });

  it("can be changed, and refuse a stale or impossible change", async () => {
    const { invoice } = await preparedSchool("changed");
    const changed = await seatApi("PATCH", `/${invoice.id}`, {
      revision: invoice.revision, extraStudents: 10, monthsLeft: 3,
    });
    assert.equal(changed.status, 200, changed.text);
    // 10 students at $4 for a quarter of a year.
    assert.deepEqual([changed.body.invoice.yearlyCents, changed.body.invoice.totalCents], [4_000, 1_000]);
    const byHand = await seatApi("PATCH", `/${invoice.id}`, { revision: changed.body.invoice.revision, yearlyCents: 2_000 });
    assert.deepEqual([byHand.body.invoice.yearlyCents, byHand.body.invoice.totalCents], [2_000, 500]);
    const shorter = await seatApi("PATCH", `/${invoice.id}`, { revision: byHand.body.invoice.revision, monthsLeft: 6 });
    assert.deepEqual([shorter.body.invoice.yearlyCents, shorter.body.invoice.totalCents], [2_000, 1_000], "a price typed by hand stays");

    const stale = await seatApi("PATCH", `/${invoice.id}`, { revision: invoice.revision, extraStudents: 1 });
    assert.deepEqual([stale.status, stale.body.code], [409, "STALE"]);
    const revision = shorter.body.invoice.revision;
    for (const impossible of [{ extraStudents: 0 }, { extraStudents: 1.5 }, { monthsLeft: 0 }, { monthsLeft: 61 }, { yearlyCents: 0 }, { yearlyCents: 100_000_000 }, { totalCents: 5 }, { includeAfterHours: true }]) {
      assert.equal((await seatApi("PATCH", `/${invoice.id}`, { revision, ...impossible })).status, 400, JSON.stringify(impossible));
    }
  });

  it("can be discarded: nothing is sent, and the students come up again next month", async () => {
    const { id, invoice } = await preparedSchool("discarded");
    const discarded = await seatApi("POST", `/${invoice.id}/discard`, { revision: invoice.revision });
    assert.equal(discarded.body.invoice.status, "discarded");
    assert.equal((await seatApi("POST", `/${invoice.id}/send`, { revision: discarded.body.invoice.revision })).status, 409);
    assert.equal(stripe.invoiceStore.size, 0);

    await scan(new Date("2026-12-02T15:00:00.000Z"));
    assert.equal((await invoicesOf(id)).length, 1, "a discarded month is not prepared again");
    await scan(DECEMBER_END);
    assert.deepEqual((await invoicesOf(id)).map((row) => [row.billingMonth, row.status, row.extraStudents, row.monthsLeft]),
      [["2026-11", "discarded", 12, 6], ["2026-12", "prepared", 12, 5]]);
  });

  it("are sent once, as an invoice the yearly webhook does not recognise", async () => {
    const { id, invoice } = await preparedSchool("sent", { order: { products: ["PASSPILOT"], afterHours: true } });
    const answers = await Promise.all([1, 2].map(() => seatApi("POST", `/${invoice.id}/send`, { revision: invoice.revision })));
    assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 409]);

    const sent = await onlyInvoice(id);
    assert.equal(sent.status, "sent");
    assert.equal(sent.sentBy, superId);
    assert.equal(stripe.invoiceStore.size, 1);
    assert.deepEqual(stripe.emailed, [sent.stripeInvoiceId]);
    const created = stripe.invoiceStore.get(sent.stripeInvoiceId!)!;
    assert.equal("schoolId" in created.metadata, false);
    assert.equal(Object.values(created.metadata).includes(id), true);
    assert.equal(created.params.collection_method, "send_invoice");
    assert.equal(created.params.auto_advance, false);
    const [line, ...others] = stripe.linesOf(created.id);
    assert.equal(others.length, 0);
    assert.equal(line!.description,
      "12 extra students (212 instead of 200): PassPilot, After-hours monitoring, 6 months left on the yearly plan");
    assert.equal(stripe.totalOf(created.id), sent.totalCents);
    assert.deepEqual(await auditActions(id), ["billing.extra_seats_invoice_sent"]);
  });

  it("go back to prepared with no Stripe invoice left when Stripe fails before the invoice is final", async () => {
    const { id, invoice } = await preparedSchool("stripe-fails");
    stripe.failNext("invoiceItems.create");
    const failed = await seatApi("POST", `/${invoice.id}/send`, { revision: invoice.revision });
    assert.deepEqual([failed.status, failed.body.code], [502, "STRIPE_FAILED"]);
    const released = await onlyInvoice(id);
    assert.deepEqual([released.status, released.stripeInvoiceId, stripe.invoiceStore.size], ["prepared", null, 0]);

    const retried = await seatApi("POST", `/${invoice.id}/send`, { revision: released.revision });
    assert.equal(retried.status, 200, retried.text);
    assert.equal(stripe.invoiceStore.size, 1);
    assert.equal(stripe.totalOf([...stripe.invoiceStore.keys()][0]!), released.totalCents);
  });

  it("resume the same Stripe invoice when only the email failed", async () => {
    const { id, invoice } = await preparedSchool("email-fails");
    stripe.failNext("invoices.sendInvoice");
    assert.equal((await seatApi("POST", `/${invoice.id}/send`, { revision: invoice.revision })).status, 502);
    const interrupted = await onlyInvoice(id);
    assert.equal(interrupted.status, "sending");
    assert.equal((await seatsOf(id)).extrasToBill, 0, "an invoice being sent already covers its students");

    const retried = await seatApi("POST", `/${invoice.id}/send`, { revision: interrupted.revision });
    assert.equal(retried.status, 200, retried.text);
    assert.equal((await onlyInvoice(id)).stripeInvoiceId, interrupted.stripeInvoiceId);
    assert.equal(stripe.invoiceStore.size, 1);
    assert.equal(stripe.emailed.length, 1);
  });

  it("go to the school's current billing email, not the one Stripe first had", async () => {
    const { id, invoice } = await preparedSchool("new-email");
    const customer = await stripe.customers.create({ email: `old@${DOMAIN}` });
    const current = `new@${DOMAIN}`;
    await asSystem(() => db.update(schools).set({ stripeCustomerId: customer.id, billingEmail: current }).where(eq(schools.id, id)));
    const sent = await seatApi("POST", `/${invoice.id}/send`, { revision: invoice.revision });
    assert.equal(sent.status, 200, sent.text);
    assert.deepEqual(stripe.customers.created.map((entry) => [entry.id, entry.email]), [[customer.id, current]]);
  });

  it("are not finished by a send that a later one replaced", async () => {
    const { id, invoice } = await preparedSchool("replaced");
    stripe.failNext("invoices.sendInvoice");
    await seatApi("POST", `/${invoice.id}/send`, { revision: invoice.revision });
    const first = await onlyInvoice(id);
    const answers = await Promise.all([1, 2].map(() => seatApi("POST", `/${invoice.id}/send`, { revision: first.revision })));
    assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 409]);
    assert.deepEqual([stripe.invoiceStore.size, stripe.emailed.length, (await onlyInvoice(id)).sendAttempt], [1, 1, 2]);
  });

  it("are not sent under Stripe's smallest amount", async () => {
    const { invoice } = await preparedSchool("too-small");
    const small = await seatApi("PATCH", `/${invoice.id}`, { revision: invoice.revision, extraStudents: 1, monthsLeft: 1 });
    const refused = await seatApi("POST", `/${invoice.id}/send`, { revision: small.body.invoice.revision });
    assert.deepEqual([refused.status, refused.body.code, stripe.invoiceStore.size], [400, "TOTAL_TOO_SMALL", 0]);
  });
});

describe("payment", { concurrency: false }, () => {
  it("adds the seats once and leaves the plan alone, however often the event arrives", async () => {
    const { id, invoice, stripeId } = await sentSchool("paid");
    const before = await readSchool(id);
    const paid = stripe.pay(stripeId);
    await deliver("invoice.paid", paid, "evt_repeated");
    await deliver("invoice.paid", paid, "evt_repeated");
    await Promise.all([deliver("invoice.paid", paid), deliver("invoice.paid", paid)]);

    const { school, licenses } = await readSchool(id);
    assert.equal(school.maxLicenses, 212);
    assert.equal(school.totalPaid, 60_000 + invoice.totalCents!);
    assert.equal(school.lastPaymentAmount, invoice.totalCents);
    assert.deepEqual(school.activeUntil, before.school.activeUntil);
    assert.equal(school.planTier, "pro");
    assert.equal(school.planStatus, "active");
    assert.equal(school.status, before.school.status);
    assert.equal(school.stripeSubscriptionId, before.school.stripeSubscriptionId);
    assert.deepEqual(licenses, before.licenses);

    const row = await onlyInvoice(id);
    assert.deepEqual([row.status, row.amountPaidCents], ["paid", invoice.totalCents]);
    assert.equal((await auditActions(id)).filter((action) => action === "billing.extra_seats_paid").length, 1);
    const seats = await seatsOf(id);
    assert.deepEqual([seats.over, seats.extrasBilled], [0, 0]);
  });

  it("does not add a year for a paid extras invoice even when the plan is close to its end", async () => {
    const { id, stripeId } = await sentSchool("no-extra-year");
    await deliver("invoice.paid", stripe.pay(stripeId));
    assert.deepEqual((await readSchool(id)).school.activeUntil, PLAN_ENDS);
  });

  it("does not mark the school past due when a payment fails", async () => {
    const { id, stripeId } = await sentSchool("failed");
    await deliver("invoice.payment_failed", stripe.invoiceStore.get(stripeId)!);
    assert.equal((await readSchool(id)).school.planStatus, "active");
    assert.equal((await onlyInvoice(id)).status, "sent");
    assert.ok((await auditActions(id)).includes("billing.extra_seats_payment_failed"));
  });

  it("changes nothing for an invoice it does not know", async () => {
    const { id, invoice, stripeId } = await sentSchool("unknown");
    const paid = stripe.pay(stripeId);
    await deliver("invoice.paid", { ...paid, id: "in_someone_else" });
    assert.equal((await readSchool(id)).school.maxLicenses, 200);
    assert.equal((await onlyInvoice(id)).status, invoice.status);
    assert.ok((await auditActions(id)).includes("billing.extra_seats_needs_review"));
  });

  it("can be picked up from Stripe when its event never arrived", async () => {
    const { id, invoice, stripeId } = await sentSchool("missed-event");
    const unpaid = await seatApi("POST", `/${invoice.id}/check`, {});
    assert.deepEqual([unpaid.status, unpaid.body.invoice.status], [200, "sent"]);
    const paid = stripe.pay(stripeId);
    assert.equal((await seatApi("POST", `/${invoice.id}/check`, {})).body.invoice.status, "paid");
    await deliver("invoice.paid", paid);
    assert.equal((await readSchool(id)).school.maxLicenses, 212);
  });
});

describe("never billing an extra student twice", { concurrency: false }, () => {
  it("bills only the newcomers while last month's invoice is unpaid", async () => {
    const { id, stripeId } = await sentSchool("two-months");
    await addStudents(id, 5);
    await scan(DECEMBER_END);
    const rows = await invoicesOf(id);
    assert.deepEqual(rows.map((row) => [row.billingMonth, row.status, row.extraStudents, row.monthsLeft]),
      [["2026-11", "sent", 12, 6], ["2026-12", "prepared", 5, 5]]);

    await deliver("invoice.paid", stripe.pay(stripeId));
    const seats = await seatsOf(id);
    assert.deepEqual([seats.seatsPaid, seats.over, seats.extrasPrepared, seats.extrasToBill], [212, 5, 5, 0]);
    await scan(new Date("2027-02-01T00:30:00.000Z"));
    assert.equal((await invoicesOf(id)).length, 2);
  });

  /** 10 paid seats, 30 students in November and 40 in December, neither invoice sent. */
  async function twoPrepared(label: string) {
    const id = await makeSchool(label, { active: 30, seats: 10 });
    await scan(NOVEMBER_END);
    await addStudents(id, 10);
    await scan(DECEMBER_END);
    const [november, december] = await invoicesOf(id);
    assert.deepEqual([november, december].map((row) => [row!.status, row!.coveredStudents, row!.extraStudents, row!.yearlyCents]),
      [["prepared", 10, 20, 2_100], ["prepared", 30, 10, 4_000]]);
    return { id, november: november!, december: december! };
  }
  const priceOf = (row: Awaited<ReturnType<typeof onlyInvoice>>) =>
    [row.status, row.coveredStudents, row.extraStudents, row.yearlyCents, row.totalCents];

  it("prices a later invoice again when the one before it is discarded", async () => {
    const { id, november, december } = await twoPrepared("stacked-discard");
    const early = await seatApi("POST", `/${december.id}/send`, { revision: december.revision });
    assert.deepEqual([early.status, early.body.code, stripe.invoiceStore.size], [409, "EARLIER_FIRST", 0]);
    assert.match(early.body.error, /November 2026/);

    assert.equal((await seatApi("POST", `/${november.id}/discard`, { revision: november.revision })).status, 200);
    // $160 a year for 40 students less the $99 paid for 10, for 5 months.
    assert.deepEqual(priceOf((await invoicesOf(id))[1]!), ["prepared", 10, 30, 6_100, 2_542]);
    const stale = await seatApi("POST", `/${december.id}/send`, { revision: december.revision });
    assert.deepEqual([stale.status, stale.body.code], [409, "STALE"]);
    const sent = await seatApi("POST", `/${december.id}/send`, { revision: december.revision + 1 });
    assert.equal(sent.status, 200, sent.text);
    await scan(new Date("2027-02-01T00:30:00.000Z"));
    assert.equal((await invoicesOf(id)).length, 2, "nobody is left to bill in January");
  });

  it("prices a later invoice again when the one before it is voided", async () => {
    const { id, november } = await twoPrepared("stacked-void");
    assert.equal((await seatApi("POST", `/${november.id}/send`, { revision: november.revision })).status, 200);
    const invoice = stripe.invoiceStore.get((await invoicesOf(id))[0]!.stripeInvoiceId!)!;
    invoice.status = "void";
    await deliver("invoice.voided", invoice);
    assert.deepEqual(priceOf((await invoicesOf(id))[1]!), ["prepared", 10, 30, 6_100, 2_542]);
  });

  it("prices a later invoice again when the one before it covers a different number", async () => {
    const { id, november } = await twoPrepared("stacked-edit");
    const months = await seatApi("PATCH", `/${november.id}`, { revision: november.revision, monthsLeft: 4 });
    assert.deepEqual(priceOf((await invoicesOf(id))[1]!), ["prepared", 30, 10, 4_000, 1_667], "only the count matters");
    const fewer = await seatApi("PATCH", `/${november.id}`, { revision: months.body.invoice.revision, extraStudents: 15 });
    assert.deepEqual(priceOf((await invoicesOf(id))[1]!), ["prepared", 25, 15, 6_000, 2_500]);
    await seatApi("PATCH", `/${november.id}`, { revision: fewer.body.invoice.revision, extraStudents: 30 });
    assert.equal((await invoicesOf(id))[1]!.status, "discarded", "nobody is left for the later one");
    assert.equal((await seatsOf(id)).extrasToBill, 0);
  });

  it("prepares nothing the second month when nobody was added", async () => {
    const { id } = await sentSchool("quiet-month");
    await scan(DECEMBER_END);
    assert.equal((await invoicesOf(id)).length, 1);
  });

  it("does not catch up students who arrived after the month was closed", async () => {
    const { id } = await sentSchool("after-close");
    await addStudents(id, 2);
    await scan(new Date("2026-12-02T15:00:00.000Z"));
    assert.equal((await invoicesOf(id)).length, 1);
  });

  it("lets a yearly payment reset the seats to its own count", async () => {
    const { id, stripeId } = await sentSchool("yearly");
    await addStudents(id, 3);
    await scan(DECEMBER_END);
    const waiting = (await invoicesOf(id))[1]!;
    assert.equal(waiting.status, "prepared");

    await yearlyPaid(id, 215);
    assert.equal((await readSchool(id)).school.maxLicenses, 215);
    const [sent, closed] = await invoicesOf(id);
    assert.equal(closed!.status, "discarded");
    assert.equal((await seatApi("POST", `/${waiting.id}/send`, { revision: closed!.revision })).status, 409);
    assert.ok(sent!.supersededAt);

    // The old extras invoice can still be paid, but its students are already counted.
    const total = (await readSchool(id)).school.totalPaid;
    await deliver("invoice.paid", stripe.pay(stripeId));
    const { school } = await readSchool(id);
    assert.equal(school.maxLicenses, 215);
    assert.equal(school.totalPaid, total + sent!.totalCents!);
  });

  it("counts students again when a yearly payment covers fewer than the school has", async () => {
    const { id } = await sentSchool("yearly-short");
    await yearlyPaid(id, 205);
    const seats = await seatsOf(id);
    assert.deepEqual([seats.seatsPaid, seats.over, seats.extrasBilled, seats.extrasToBill], [205, 7, 0, 7]);
  });

  it("returns an onboarded school to its approved order when it renews", async () => {
    const { id, stripeId } = await sentSchool("onboarded");
    const renewal = await onboardedOrder(id, 200, ["PASSPILOT", "GOPILOT"]);
    await deliver("invoice.paid", stripe.pay(stripeId));
    assert.equal((await readSchool(id)).school.maxLicenses, 212);
    await addStudents(id, 3);
    await scan(DECEMBER_END);
    assert.equal((await invoicesOf(id))[1]!.status, "prepared");

    // The renewal bills the 200 approved students, so the other 15 are extras again.
    await deliver("invoice.paid", renewal);
    await deliver("invoice.paid", renewal);
    const { school } = await readSchool(id);
    assert.equal(school.maxLicenses, 200);
    assert.equal(school.activeUntil?.toISOString(), "2028-06-01T15:00:00.000Z");
    assert.deepEqual((await invoicesOf(id)).map((row) => row.status), ["paid", "discarded"]);
    // Paid early, so 13 months are left, but the first is in the term already billed.
    await scan(new Date("2027-05-01T00:30:00.000Z"));
    const next = (await invoicesOf(id))[2]!;
    assert.deepEqual([next.billingMonth, next.status, next.extraStudents, next.monthsLeft], ["2027-04", "prepared", 15, 12]);
    // Priced for both apps of the approved order, though only one is live.
    assert.deepEqual([next.products, next.yearlyCents, (await orderOf(id))?.source], ["GOPILOT,PASSPILOT", 15 * 500, "onboarding"]);
  });

  it("counts the students again after an invoice is voided", async () => {
    const { id, stripeId } = await sentSchool("voided");
    const invoice = stripe.invoiceStore.get(stripeId)!;
    invoice.status = "void";
    await deliver("invoice.voided", invoice);
    await deliver("invoice.voided", invoice);
    assert.equal((await onlyInvoice(id)).status, "void");
    assert.equal((await readSchool(id)).school.maxLicenses, 200);
    await scan(DECEMBER_END);
    assert.deepEqual((await invoicesOf(id)).map((row) => [row.status, row.extraStudents]), [["void", 12], ["prepared", 12]]);
  });
});

describe("correcting a sent or paid invoice", { concurrency: false }, () => {
  const reason = "Made-up reason";
  const act = (invoice: { id: string }, action: string, body: object = {}) => seatApi("POST", `/${invoice.id}/${action}`, body);

  async function paidSchool(label: string) {
    const made = await sentSchool(label);
    await deliver("invoice.paid", stripe.pay(made.stripeId));
    return { ...made, invoice: await onlyInvoice(made.id) };
  }

  it("shows the numbers first, then lowers what an unpaid invoice asks for", async () => {
    // 12 extra at $4 a year for 6 months is $24; 5 extra is $10.
    const { id, invoice, stripeId } = await sentSchool("credit-unpaid");
    const preview = await act(invoice, "correction-preview", { revision: invoice.revision, extraStudents: 5 });
    const { billedCents, correctedCents, amountCents, studentsRemoved, seatsRemoved, toBalance } = preview.body.correction;
    assert.deepEqual([billedCents, correctedCents, amountCents, studentsRemoved, seatsRemoved, toBalance],
      [2_400, 1_000, 1_400, 7, 0, false]);
    assert.equal(stripe.creditNoteStore.length, 0);

    const other = await act(invoice, "correct", { revision: invoice.revision, extraStudents: 5, creditCents: 1_399, reason });
    assert.deepEqual([other.status, other.body.code, stripe.creditNoteStore.length], [409, "STALE", 0]);
    const done = await act(invoice, "correct", { revision: invoice.revision, extraStudents: 5, creditCents: 1_400, reason });
    assert.equal(done.status, 200, done.text);
    const again = await act(invoice, "correct", { revision: invoice.revision, extraStudents: 5, creditCents: 1_400, reason });
    assert.deepEqual([again.status, stripe.creditNoteStore.length], [409, 1]);
    assert.equal((await seatsOf(id)).extrasBilled, 5);

    await deliver("invoice.paid", stripe.pay(stripeId));
    const row = await onlyInvoice(id);
    assert.deepEqual([row.extraStudents, row.totalCents, row.amountPaidCents], [12, 2_400, 1_000]);
    assert.equal((await readSchool(id)).school.maxLicenses, 205);
  });

  it("puts a paid correction on the school's account and takes the seats back", async () => {
    const { id, invoice } = await paidSchool("credit-paid");
    const done = await act(invoice, "correct", { revision: invoice.revision, extraStudents: 5, creditCents: 1_400, reason });
    assert.equal(done.status, 200, done.text);
    const { school } = await readSchool(id);
    assert.deepEqual([school.maxLicenses, school.totalPaid, stripe.balanceOf(school.stripeCustomerId!)], [205, 62_400, -1_400]);
    assert.ok((await auditActions(id)).includes("billing.extra_seats_credit_issued"));
  });

  it("leaves the seats alone when a yearly order set them later", async () => {
    const { id, invoice } = await paidSchool("credit-later-order");
    await yearlyPaid(id, 215);
    const done = await act(invoice, "correct", { revision: invoice.revision, extraStudents: 0, creditCents: 2_400, reason });
    assert.equal(done.status, 200, done.text);
    assert.equal((await readSchool(id)).school.maxLicenses, 215);
  });

  it("never credits twice when Stripe's answer is lost, and undoes a refused one", async () => {
    const { id, invoice } = await paidSchool("credit-lost");
    stripe.loseNextAnswer("creditNotes.create");
    const lost = await act(invoice, "correct", { revision: invoice.revision, extraStudents: 5, creditCents: 1_400, reason });
    assert.deepEqual([lost.status, lost.body.code], [502, "CREDIT_UNFINISHED"]);
    assert.equal((await readSchool(id)).school.maxLicenses, 212);
    const finished = await Promise.all([act(invoice, "finish-correction"), act(invoice, "finish-correction")]);
    assert.ok(finished.some((response) => response.status === 200));
    assert.equal(stripe.creditNoteStore.length, 1);
    const row = await onlyInvoice(id);
    assert.deepEqual([row.creditedCents, row.creditedStudents, (await readSchool(id)).school.maxLicenses], [1_400, 7, 205]);
  });

  it("asks for a fresh look when the school paid meanwhile", async () => {
    const { id, invoice, stripeId } = await sentSchool("credit-race");
    stripe.pay(stripeId);
    const done = await act(invoice, "correct", { revision: invoice.revision, extraStudents: 5, creditCents: 1_400, reason });
    assert.deepEqual([done.status, done.body.code, stripe.creditNoteStore.length], [409, "CHANGED", 0]);
    assert.equal((await onlyInvoice(id)).status, "paid");
  });

  it("undoes a credit Stripe refused, or one approved before the school paid", async () => {
    const { id, invoice, stripeId } = await sentSchool("credit-refused");
    const stored = stripe.invoiceStore.get(stripeId)!;
    // Stripe makes nothing, and the school pays before anyone presses Finish.
    stripe.failNext("creditNotes.create");
    const first = await act(invoice, "correct", { revision: invoice.revision, extraStudents: 5, creditCents: 1_400, reason });
    assert.equal(first.body.code, "CREDIT_UNFINISHED");
    const waiting = await onlyInvoice(id);
    assert.deepEqual([waiting.credits.length, waiting.creditedCents], [1, 0]);
    for (const [action, body] of [["cancel", {}], ["correct", { extraStudents: 5, creditCents: 1_400, reason }]] as const) {
      const blocked = await act(invoice, action, { revision: waiting.revision, ...body });
      assert.deepEqual([blocked.status, blocked.body.code], [409, "CREDIT_UNFINISHED"]);
    }
    stripe.pay(stripeId);
    const finish = await act(invoice, "finish-correction");
    assert.deepEqual([finish.status, finish.body.code], [409, "CHANGED"]);
    const paid = await onlyInvoice(id);
    assert.deepEqual([paid.status, paid.credits.length, (await readSchool(id)).school.maxLicenses], ["paid", 0, 212]);
    assert.equal((await act(invoice, "finish-correction")).body.code, "NOTHING_TO_FINISH");

    // Refused outright: Stripe no longer has the invoice in a state it credits.
    stored.status = "void";
    const refused = await act(invoice, "correct", { revision: paid.revision, extraStudents: 5, creditCents: 1_400, reason });
    assert.deepEqual([refused.status, refused.body.code], [502, "STRIPE_REFUSED"]);
    assert.deepEqual([(await onlyInvoice(id)).credits.length, stripe.creditNoteStore.length], [0, 0]);
  });

  it("makes one credit from two approvals at the same moment, and corrects a correction", async () => {
    const { id, invoice } = await paidSchool("credit-twice");
    const body = { revision: invoice.revision, extraStudents: 5, creditCents: 1_400, reason };
    const both = await Promise.all([act(invoice, "correct", body), act(invoice, "correct", body)]);
    assert.deepEqual(both.map((response) => response.status).sort(), [200, 409]);
    assert.equal(stripe.creditNoteStore.length, 1);

    const { revision } = await onlyInvoice(id);
    const refusals = [[{ extraStudents: 6 }, "MORE_STUDENTS"], [{}, "NOT_LOWER"], [{ monthsLeft: 7 }, "NOT_LOWER"]] as const;
    for (const [changes, code] of refusals) {
      assert.equal((await act(invoice, "correction-preview", { revision, ...changes })).body.code, code);
    }
    // The other students stay paid for: only the price was wrong.
    const second = await act(invoice, "correct", { revision, yearlyCents: 0, creditCents: 1_000, reason });
    assert.equal(second.status, 200, second.text);
    const { corrected, credits } = second.body.invoice;
    assert.deepEqual([corrected.extraStudents, corrected.totalCents, credits.length], [5, 0, 2]);
    assert.equal((await readSchool(id)).school.maxLicenses, 205);
    assert.doesNotMatch(second.text, new RegExp(superId));
  });

  it("does not credit an invoice that was already credited in Stripe itself", async () => {
    const { invoice, stripeId } = await sentSchool("credit-by-hand");
    await stripe.creditNotes.create({ invoice: stripeId, amount: 500, metadata: {} });
    const done = await act(invoice, "correct", { revision: invoice.revision, extraStudents: 5, creditCents: 1_400, reason });
    assert.deepEqual([done.status, done.body.code, stripe.creditNoteStore.length], [409, "CREDITED_IN_STRIPE", 1]);
  });

  it("wants an unpaid invoice canceled when nothing would be left to pay", async () => {
    const { invoice } = await sentSchool("credit-all");
    const preview = await act(invoice, "correction-preview", { revision: invoice.revision, extraStudents: 0 });
    assert.deepEqual([preview.status, preview.body.code], [409, "CANCEL_INSTEAD"]);
  });

  it("prices a later unsent invoice again", async () => {
    const { id, invoice } = await sentSchool("credit-later-invoice");
    await addStudents(id, 5);
    await scan(DECEMBER_END);
    assert.equal((await invoicesOf(id))[1]!.extraStudents, 5);
    const done = await act(invoice, "correct", { revision: invoice.revision, extraStudents: 5, creditCents: 1_400, reason });
    assert.equal(done.status, 200, done.text);
    const later = (await invoicesOf(id))[1]!;
    assert.deepEqual([later.status, later.coveredStudents, later.extraStudents], ["prepared", 205, 12]);
  });

  it("lets the school's credit pay for its next extras invoice", async () => {
    const { id, invoice } = await paidSchool("credit-spent");
    assert.equal((await act(invoice, "correct", { revision: invoice.revision, extraStudents: 5, creditCents: 1_400, reason })).status, 200);
    // The 7 are really there: 7 at $4 a year for 5 months is $11.67.
    await scan(DECEMBER_END);
    const next = (await invoicesOf(id))[1]!;
    assert.deepEqual([next.extraStudents, next.totalCents], [7, 1_167]);
    const sent = await act(next, "send", { revision: next.revision });
    assert.deepEqual([sent.status, sent.body.invoice.status, sent.body.invoice.amountPaidCents], [200, "paid", 0]);
    assert.ok(sent.body.invoice.invoiceUrl);
    const { school } = await readSchool(id);
    assert.deepEqual([school.maxLicenses, school.totalPaid, stripe.balanceOf(school.stripeCustomerId!)], [212, 62_400, -233]);
  });

  it("is out of reach for school staff, and needs a reason", async () => {
    const { id, invoice } = await sentSchool("credit-access");
    const token = await staffToken(id, "admin");
    for (const action of ["correction-preview", "correct", "finish-correction", "cancel"]) {
      assert.equal((await api("POST", `/super-admin/seat-invoices/${invoice.id}/${action}`, token, {})).status, 403);
    }
    const silent = await act(invoice, "correct", { revision: invoice.revision, extraStudents: 5, creditCents: 1_400, reason: "  " });
    assert.deepEqual([silent.status, stripe.creditNoteStore.length], [400, 0]);
  });

  it("cancels an unpaid invoice only, and bills its students again next month", async () => {
    const { id, invoice, stripeId } = await sentSchool("cancel");
    assert.equal((await act(invoice, "cancel", { revision: invoice.revision })).status, 200);
    assert.equal(stripe.invoiceStore.get(stripeId)!.status, "void");
    await scan(DECEMBER_END);
    assert.deepEqual((await invoicesOf(id)).map((row) => [row.status, row.extraStudents]), [["void", 12], ["prepared", 12]]);
    const paid = await paidSchool("cancel-paid");
    assert.equal((await act(paid.invoice, "cancel", { revision: paid.invoice.revision })).status, 409);
  });
});
