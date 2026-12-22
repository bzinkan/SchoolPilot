import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { eq, and } from "drizzle-orm";
import Stripe from "stripe";
import { newApplication, readApplication, review } from "../src/services/onboardingPolicy.js";

const secret = "onboarding-local-webhook";
process.env.STRIPE_SECRET_KEY = "local-test-key";
process.env.STRIPE_WEBHOOK_SECRET = secret;
process.env.NODE_ENV = "test";
process.env.SCHEDULER_ENABLED = "false";

const { db, pool, sessionPool } = await import("../src/db.js");
const { productLicenses, schools } = await import("../src/schema/core.js");
const { schoolInquiries, auditLogs } = await import("../src/schema/shared.js");
const { runWithTenantContext } = await import("../src/middleware/tenantContext.js");
const { schedulerPool, schedulerLockPool } = await import("../src/services/schedulerDb.js");
const { default: errorMonitor } = await import("../src/services/errorMonitor.js");
const { createApp } = await import("../src/app.js");
const { mutateOnboardingBySchool } = await import("../src/services/schoolOnboarding.js");
const { acceptOnboardingPo, createOnboardingInvoice } = await import("../src/services/onboardingBilling.js");

const stripe = new Stripe("local-test-key");
const schoolId = randomUUID();
const domain = "campus-" + schoolId + ".example";
const state = newApplication(readApplication({
  schoolName: "PO Test School", contactName: "IT Test", contactEmail: "it@" + domain, domain,
  studentDomain: domain, billingEmail: "office@" + domain, studentCount: 999, products: ["CLASSPILOT"],
}));
state.emailVerified = true;
review(state, "test-owner", { decision: "approved", version: state.quote.version,
  evidence: "Verified district authority and school in local fixture" });
state.schoolId = schoolId;
state.stripeCustomerId = "cus_" + schoolId;
state.invoiceId = "in_" + schoolId;
state.invoiceQuoteVersion = state.quote.version;
state.invoiceUrl = "https://invoice.stripe.com/i/fixture";
const paid = {
  id: state.invoiceId, object: "invoice", customer: state.stripeCustomerId, status: "paid",
  currency: "usd", total: 300000, amount_paid: 300000, amount_remaining: 0,
  metadata: { schoolId, purpose: "onboarding", onboardingId: state.id,
    quoteVersion: state.quote.version, studentCount: "999", products: "CLASSPILOT" },
};
let server: Server;
function asSystem<T>(fn: () => Promise<T>) {
  return runWithTenantContext({ isSuper: true }, fn);
}
async function deliver(invoice: object, signed = true) {
  const payload = JSON.stringify({ id: "evt_" + randomUUID(), object: "event",
    type: "invoice.paid", data: { object: invoice } });
  const { port } = server.address() as AddressInfo;
  const response = await fetch("http://127.0.0.1:" + port + "/api/admin/billing/stripe/webhook", {
    method: "POST", headers: {
      "content-type": "application/json",
      "stripe-signature": stripe.webhooks.generateTestHeaderString({ payload, secret: signed ? secret : "invalid" }),
    }, body: payload,
  });
  await response.text();
  return response.status;
}

before(async () => {
  server = createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  await asSystem(async () => {
    await db.insert(schools).values({ id: schoolId, domain, name: state.schoolName,
      status: "suspended", stripeCustomerId: state.stripeCustomerId });
    await db.insert(schoolInquiries).values({ id: state.id, schoolId, schoolName: state.schoolName,
      contactName: state.contactName, contactEmail: state.contactEmail, domain, onboarding: state });
  });
});
after(async () => {
  try {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await asSystem(async () => {
      await db.delete(auditLogs).where(eq(auditLogs.schoolId, schoolId));
      await db.delete(schoolInquiries).where(eq(schoolInquiries.id, state.id));
      await db.delete(productLicenses).where(eq(productLicenses.schoolId, schoolId));
      await db.update(schools).set({ isActive: false, disabledAt: new Date() }).where(eq(schools.id, schoolId));
    });
  } finally {
    await errorMonitor.disposeAndWait();
    await Promise.allSettled([pool.end(), sessionPool.end(), schedulerPool.end(), schedulerLockPool.end()]);
  }
});

describe("onboarding invoice and PO", { concurrency: false }, () => {
  it("checks the signature and rejects legacy or unrelated invoices without changing access", async () => {
    assert.equal(await deliver(paid, false), 400);
    assert.ok((await deliver({ ...paid, metadata: { schoolId, studentCount: "999", products: "CLASSPILOT" } })) >= 400);
    assert.ok((await deliver({ ...paid, id: "in_other" })) >= 400);
    assert.ok((await deliver({ ...paid, amount_paid: 399600 })) >= 400);
    await asSystem(async () => {
      const [row] = await db.select().from(schools).where(eq(schools.id, schoolId));
      assert.equal(row?.status, "suspended");
      assert.equal(row?.totalPaid, 0);
    });
  });
  it("uses a saved invoice for a matching PO and records a later payment only once", async () => {
    const purchase = { version: state.quote.version, poRef: "PO-321", schoolName: state.schoolName,
      studentCount: 999, products: ["CLASSPILOT"], totalCents: 300000 };
    await assert.rejects(mutateOnboardingBySchool(schoolId, async (s, tx) => {
      await acceptOnboardingPo(s, tx, { ...purchase, totalCents: 399600 });
      return true;
    }), /annual total/);
    await mutateOnboardingBySchool(schoolId, async (s, tx) => {
      await createOnboardingInvoice(s, tx);
      await acceptOnboardingPo(s, tx, purchase);
      const acceptedAt = s.poAcceptedAt;
      await acceptOnboardingPo(s, tx, purchase);
      assert.ok(acceptedAt);
      assert.equal(s.poAcceptedAt, acceptedAt);
      assert.equal(s.invoiceId, state.invoiceId);
      assert.equal(s.termStart, undefined);
      return true;
    });
    assert.deepEqual(await Promise.all([deliver(paid), deliver(paid)]), [200, 200]);
    await asSystem(async () => {
      const [school] = await db.select().from(schools).where(eq(schools.id, schoolId));
      const [app] = await db.select().from(schoolInquiries).where(eq(schoolInquiries.id, state.id));
      assert.ok(app?.onboarding?.paidAt);
      assert.ok(app.onboarding.poAcceptedAt);
      assert.equal(app.onboarding.termStart, undefined);
      assert.equal(school?.totalPaid, 300000);
      assert.equal(school?.status, "suspended");
      const payments = await db.select().from(auditLogs).where(and(
        eq(auditLogs.schoolId, schoolId), eq(auditLogs.action, "billing.invoice_paid")));
      assert.equal(payments.length, 1);
    });
  });
  it("settles the same PO after activation and only renews already active licenses once", async () => {
    const start = new Date("2031-08-01T00:00:00Z");
    const end = new Date("2032-08-01T00:00:00Z");
    const renewalId = "in_next_" + schoolId;
    const active = { ...state, poRef: "PO-432", poAcceptedAt: "2031-07-20T00:00:00.000Z",
      termStart: start.toISOString(), renewalAt: end.toISOString(), activated: { CLASSPILOT: start.toISOString() } };
    await asSystem(async () => {
      await db.update(schoolInquiries).set({ onboarding: active }).where(eq(schoolInquiries.id, state.id));
      await db.update(schools).set({ status: "active", planStatus: "active", activeUntil: end, totalPaid: 0 })
        .where(eq(schools.id, schoolId));
      await db.insert(productLicenses).values({ schoolId, product: "CLASSPILOT", status: "active",
        activatedAt: start, expiresAt: end });
    });
    assert.equal(await deliver(paid), 200);
    const check = (total: number, expiry: string, licenseStatus: string) => asSystem(async () => {
      const [app] = await db.select().from(schoolInquiries).where(eq(schoolInquiries.id, state.id));
      const [school] = await db.select().from(schools).where(eq(schools.id, schoolId));
      const licenses = await db.select().from(productLicenses).where(eq(productLicenses.schoolId, schoolId));
      assert.equal(app?.onboarding?.termStart, start.toISOString());
      assert.equal(app?.onboarding?.renewalAt, expiry);
      assert.equal(school?.activeUntil?.toISOString(), expiry);
      assert.equal(school?.totalPaid, total);
      assert.equal(licenses.length, 1);
      assert.equal(licenses[0]?.activatedAt.toISOString(), start.toISOString());
      assert.equal(licenses[0]?.status, licenseStatus);
      assert.equal(licenses[0]?.expiresAt?.toISOString(), licenseStatus === "active" ? expiry : end.toISOString());
    });
    await check(300000, end.toISOString(), "active");
    await mutateOnboardingBySchool(schoolId, async (s, tx) => {
      s.renewalInvoiceId = renewalId;
      await tx.update(productLicenses).set({ status: "suspended" }).where(eq(productLicenses.schoolId, schoolId));
      return true;
    }, false);
    const renewal = { ...paid, id: renewalId,
      metadata: { ...paid.metadata, purpose: "renewal", renewalFor: end.toISOString() } };
    assert.equal(await deliver(renewal), 200);
    assert.equal(await deliver(renewal), 200);
    assert.equal(await deliver(paid), 200);
    await check(600000, "2033-08-01T00:00:00.000Z", "suspended");
  });
});
