import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { and, eq } from "drizzle-orm";
import Stripe from "stripe";

// Placeholder credentials: webhook signatures are computed locally and nothing
// in this file contacts Stripe.
const WEBHOOK_SECRET = "local-test-webhook-secret";
process.env.STRIPE_SECRET_KEY = "local-test-key";
process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
process.env.NODE_ENV = "test";
process.env.SCHEDULER_ENABLED = "false";

const { db, pool, sessionPool } = await import("../src/db.js");
const { productLicenses, schoolMemberships, schools } = await import("../src/schema/core.js");
const { auditLogs } = await import("../src/schema/shared.js");
const { runWithTenantContext } = await import("../src/middleware/tenantContext.js");
const { schedulerPool, schedulerLockPool } = await import("../src/services/schedulerDb.js");
const storage = await import("../src/services/storage.js");
const { signUserToken } = await import("../src/services/jwt.js");
const { default: errorMonitor } = await import("../src/services/errorMonitor.js");
const { createApp } = await import("../src/app.js");

const TAG = `billing_webhook_${randomUUID()}`;
const DOMAIN = `${TAG}.example.invalid`;
const EXPIRED = new Date("2020-01-01T00:00:00.000Z");
const stripe = new Stripe("local-test-key");
const schoolIds: string[] = [];
let server: Server;
let baseUrl: string;

function asSystem<T>(operation: () => Promise<T>): Promise<T> {
  return runWithTenantContext({ isSuper: true }, operation);
}

/** A school whose plan and ClassPilot license have both lapsed. */
async function lapsedSchool(label: string) {
  const id = `${TAG}_${label}`;
  schoolIds.push(id);
  await asSystem(async () => {
    await db.insert(schools).values({
      id,
      name: `Billing fixture ${label}`,
      slug: id,
      domain: DOMAIN,
      status: "suspended",
      planTier: "basic",
      planStatus: "canceled",
      activeUntil: EXPIRED,
      maxLicenses: 25,
    });
    await db.insert(productLicenses).values({
      schoolId: id,
      product: "CLASSPILOT",
      status: "active",
      expiresAt: EXPIRED,
    });
  });
  return id;
}

async function readSchool(id: string) {
  const [school] = await asSystem(() => db.select().from(schools).where(eq(schools.id, id)));
  const [license] = await asSystem(() =>
    db.select().from(productLicenses).where(eq(productLicenses.schoolId, id)));
  assert.ok(school);
  assert.ok(license);
  return { school, license };
}

function auditRows(schoolId: string, action: string) {
  return asSystem(() => db.select().from(auditLogs)
    .where(and(eq(auditLogs.schoolId, schoolId), eq(auditLogs.action, action))));
}

async function deliver(type: string, object: Record<string, unknown>) {
  const payload = JSON.stringify({ id: `evt_${randomUUID()}`, object: "event", type, data: { object } });
  const response = await fetch(`${baseUrl}/admin/billing/stripe/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "stripe-signature": stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET }),
    },
    body: payload,
  });
  return { status: response.status, body: await response.json() };
}

before(async () => {
  server = createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

after(async () => {
  try {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())));
    await asSystem(async () => {
      for (const id of schoolIds) {
        await db.delete(auditLogs).where(eq(auditLogs.schoolId, id));
        await db.delete(productLicenses).where(eq(productLicenses.schoolId, id));
        await db.delete(schoolMemberships).where(eq(schoolMemberships.schoolId, id));
        // Lifecycle guards retain school roots, so disable this fixture instead.
        await db.update(schools).set({ isActive: false, disabledAt: new Date() })
          .where(eq(schools.id, id));
      }
    });
  } finally {
    await errorMonitor.disposeAndWait();
    await Promise.allSettled([pool.end(), sessionPool.end(), schedulerPool.end(), schedulerLockPool.end()]);
  }
});

describe("school billing", { concurrency: false }, () => {
  it("no longer serves the checkout route", async () => {
    const schoolId = await lapsedSchool("route");
    const email = `admin@${DOMAIN}`;
    const user = await asSystem(() => storage.createUser({ email, firstName: "Alex", lastName: "Admin" }));
    await asSystem(() => storage.createMembership({ userId: user.id, schoolId, role: "admin", status: "active" }));

    for (const path of ["/checkout/create-session", "/admin/billing/checkout/create-session"]) {
      const response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${signUserToken({ userId: user.id, email, isSuperAdmin: false })}`,
          "x-school-id": schoolId,
        },
        body: "{}",
      });
      assert.equal(response.status, 404, path);
      assert.deepEqual(await response.json(), { error: "Not found" }, path);
    }
  });

  it("activates the plan, seats and license when an invoice is paid", async () => {
    const schoolId = await lapsedSchool("invoice");
    const sentAt = Date.now();
    const result = await deliver("invoice.paid", {
      id: "in_fixture",
      object: "invoice",
      amount_paid: 250_000,
      metadata: { schoolId, studentCount: "500", products: "CLASSPILOT,PASSPILOT" },
    });
    assert.deepEqual(result, { status: 200, body: { received: true } });

    const { school, license } = await readSchool(schoolId);
    assert.equal(school.status, "active");
    assert.equal(school.planStatus, "active");
    assert.equal(school.planTier, "pro");
    assert.equal(school.maxLicenses, 500);
    assert.equal(school.lastPaymentAmount, 250_000);
    assert.equal(school.totalPaid, 250_000);
    assert.equal(school.stripeSubscriptionId, "in_fixture");
    const elevenMonths = sentAt + 334 * 24 * 60 * 60 * 1000;
    assert.ok(school.activeUntil && school.activeUntil.getTime() > elevenMonths);
    assert.ok(license.expiresAt && license.expiresAt.getTime() > elevenMonths);
    assert.equal((await auditRows(schoolId, "billing.invoice_paid")).length, 1);
  });

  it("records a completed checkout session for review without changing the plan", async () => {
    const schoolId = await lapsedSchool("session");
    const earlier = await readSchool(schoolId);
    const result = await deliver("checkout.session.completed", {
      id: "cs_fixture",
      object: "checkout.session",
      amount_total: 3_000,
      customer: "cus_fixture",
      subscription: "sub_fixture",
      metadata: { schoolId, studentCount: "10" },
    });
    // Acknowledged, so Stripe does not keep retrying the event.
    assert.deepEqual(result, { status: 200, body: { received: true } });
    assert.deepEqual(await readSchool(schoolId), earlier);

    const rows = await auditRows(schoolId, "billing.checkout_needs_review");
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0]?.metadata, {
      sessionId: "cs_fixture",
      amountPaid: 3_000,
      stripeCustomerId: "cus_fixture",
      stripeSubscriptionId: "sub_fixture",
    });
  });

  it("acknowledges a completed checkout session that names no school", async () => {
    const result = await deliver("checkout.session.completed", {
      id: "cs_no_school",
      object: "checkout.session",
      amount_total: 3_000,
    });
    assert.deepEqual(result, { status: 200, body: { received: true } });
  });
});
