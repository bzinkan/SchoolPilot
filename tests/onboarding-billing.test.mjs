import assert from "node:assert/strict";
import test from "node:test";
import { calculateInvoice } from "../src/config/pricing.ts";
import { checkPurchaseOrder, classifyPaidInvoice, issueAnnualInvoice } from "../src/services/onboardingBilling.ts";

const quote = { version: "v1", currency: "usd", products: ["CLASSPILOT"], studentCount: 999, totalCents: 300_000 };
const approved = {
  id: "request-1", schoolId: "school-1", schoolName: "Hillside School",
  decision: "approved", verified: true, emailVerified: true, quote, invoiceId: "in_order", invoiceQuoteVersion: quote.version, stripeCustomerId: "cus_school",
};
const po = { ...quote, poRef: "PO-45", schoolName: " Hillside   school " };
const invoice = {
  id: approved.invoiceId, customer: approved.stripeCustomerId, status: "paid",
  currency: "usd", total: quote.totalCents, amount_paid: quote.totalCents, amount_remaining: 0,
  metadata: {
    purpose: "onboarding", schoolId: approved.schoolId, onboardingId: approved.id,
    quoteVersion: quote.version, products: "CLASSPILOT", studentCount: "999",
  },
};

test("match a PO to the approved school and adjusted yearly order", () => {
  assert.deepEqual(checkPurchaseOrder(approved, po), []);
  for (const [field, value, expected] of [
    ["schoolName", "Hillside East", "school"], ["products", ["PASSPILOT"], "products"],
    ["products", ["CLASSPILOT", "CLASSPILOT"], "products"], ["studentCount", 998, "student count"],
    ["totalCents", 399_600, "annual total"], ["totalCents", "300000", "annual total"],
    ["poRef", " ", "PO number"], ["version", "v0", "quote version"],
  ]) {
    assert.deepEqual(checkPurchaseOrder(approved, { ...po, [field]: value }), [expected]);
  }
  assert.ok(checkPurchaseOrder(approved, null).length > 0);
  assert.deepEqual(checkPurchaseOrder(approved, { ...po, schoolName: "Elsewhere", studentCount: 2 }),
    ["school", "student count"]);
});

test("bundles match independent of product order, with one minimum and one cap per order", () => {
  for (const [products, studentCount, totalCents] of [
    [["CLASSPILOT"], 24, 9_900], [["GOPILOT"], 25, 10_000], [["PASSPILOT"], 180, 72_000],
    [["PASSPILOT", "CLASSPILOT"], 180, 90_000], [["GOPILOT", "PASSPILOT", "CLASSPILOT"], 500, 300_000],
    [["CLASSPILOT"], 750, 300_000], [["CLASSPILOT"], 751, 300_000],
    [["CLASSPILOT"], 1000, 300_000], [["CLASSPILOT"], 1001, 300_300],
  ]) {
    const next = { ...quote, products, studentCount, totalCents };
    assert.equal(calculateInvoice(products, studentCount).totalCents, totalCents);
    assert.deepEqual(checkPurchaseOrder({ ...approved, quote: next },
      { ...po, ...next, products: [...products].reverse() }), []);
  }
});

test("only a settled invoice for the approved quote and customer can satisfy a purchase", () => {
  assert.equal(classifyPaidInvoice(approved, invoice), "purchase");
  for (const change of [
    { id: "in_unrelated" }, { customer: "cus_elsewhere" }, { status: "open" }, { currency: "cad" },
    { total: 399_600 }, { amount_paid: 0 }, { amount_remaining: 100 }, { metadata: null },
    ...[{ schoolId: "school-2" }, { onboardingId: "request-2" }, { quoteVersion: "v0" },
      { products: "PASSPILOT" }, { studentCount: "999.0" }, { purpose: "renewal" }]
      .map((diff) => ({ metadata: { ...invoice.metadata, ...diff } })),
  ]) {
    assert.equal(classifyPaidInvoice(approved, { ...invoice, ...change }), "reject");
  }
  // A credit on the school's Stripe account may pay part of it, never more than it says.
  const credited = { ...invoice, amount_paid: quote.totalCents - 3_000, starting_balance: -3_000, ending_balance: 0 };
  assert.equal(classifyPaidInvoice(approved, credited), "purchase");
  assert.equal(classifyPaidInvoice(approved, { ...credited, starting_balance: -2_000 }), "reject");
  for (const decision of ["pending", "information", "declined"]) {
    assert.equal(classifyPaidInvoice({ ...approved, decision }, invoice), "reject");
  }
  assert.equal(classifyPaidInvoice(approved, { ...invoice, metadata: { schoolId: approved.schoolId } }), "reject");
});

test("PO settlement and payment retries cannot trigger a renewal", () => {
  const started = { ...approved, poAcceptedAt: "2026-07-20T00:00:00.000Z",
    termStart: "2026-08-01T00:00:00.000Z", renewalAt: "2027-08-01T00:00:00.000Z" };
  const settled = { ...started, paidAt: "2026-09-01T00:00:00.000Z" };
  assert.equal(classifyPaidInvoice(started, invoice), "purchase");
  assert.equal(classifyPaidInvoice(settled, invoice), "duplicate");
  const renewing = { ...settled, renewalInvoiceId: "in_renewal" };
  const renewal = { ...invoice, id: "in_renewal",
    metadata: { ...invoice.metadata, purpose: "renewal", renewalFor: started.renewalAt } };
  assert.equal(classifyPaidInvoice(approved, renewal), "reject");
  assert.equal(classifyPaidInvoice(started, renewal), "reject");
  assert.equal(classifyPaidInvoice(settled, renewal), "reject");
  assert.equal(classifyPaidInvoice(renewing, renewal), "renewal");
  assert.equal(classifyPaidInvoice({ ...settled, lastRenewalInvoiceId: renewal.id, lastRenewalFor: started.renewalAt, renewalAt: "2028-08-01T00:00:00.000Z" }, renewal), "duplicate");
});

test("each Stripe write has its own stable retry key and the approved order supplies every line", async () => {
  for (const [students, total, adjustment] of [[24, 9900, 300], [999, 300000, -99600]]) {
    const calls = [];
    const stripe = {
      invoices: {
        create: async (params, opts) => {
          calls.push({ params, opts });
          return { id: approved.invoiceId };
        },
        finalizeInvoice: async (id, params, opts) => {
          calls.push({ id, params, opts });
          return { id, total, currency: "usd", hosted_invoice_url: "https://invoice.stripe.com/i/fixture" };
        },
        sendInvoice: async (id, params, opts) => { calls.push({ id, params, opts }); },
      },
      invoiceItems: { create: async (params, opts) => { calls.push({ params, opts }); } },
    };
    const input = {
      schoolName: approved.schoolName, customerId: approved.stripeCustomerId,
      metadata: { ...invoice.metadata, studentCount: String(students) },
      pricing: calculateInvoice(quote.products, students), daysUntilDue: 30,
      idempotencyKey: "purchase-1",
    };
    const sent = await issueAnnualInvoice(stripe, input);
    assert.equal(sent.id, approved.invoiceId);
    assert.deepEqual(calls[0].params.metadata, input.metadata);
    assert.equal(calls[0].params.auto_advance, false);
    assert.equal(calls[1].params.quantity, students);
    assert.equal(calls[1].params.price_data.unit_amount, 400);
    assert.equal(calls[2].params.amount, adjustment);
    assert.equal(calls[2].params.invoice, approved.invoiceId);
    const keys = calls.map((call) => call.opts.idempotencyKey);
    assert.equal(keys.length, 5);
    assert.equal(new Set(keys).size, keys.length);
    assert.ok(keys.every(Boolean));
    calls.length = 0;
    await issueAnnualInvoice(stripe, input);
    assert.deepEqual(calls.map((call) => call.opts.idempotencyKey), keys);
    calls.length = 0;
    await assert.rejects(issueAnnualInvoice(stripe, {
      ...input, pricing: { ...input.pricing, totalCents: total + 1 },
    }));
    assert.equal(calls.length, 4, "do not email an invoice for the wrong amount");
  }
});
