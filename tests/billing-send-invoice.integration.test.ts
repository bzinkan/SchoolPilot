import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http, { createServer, type Server } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { and, eq } from "drizzle-orm";

// A placeholder key: every call to Stripe goes to the local stand-in below.
process.env.STRIPE_SECRET_KEY = "local-test-key";
process.env.NODE_ENV = "test";
process.env.SCHEDULER_ENABLED = "false";

const { db, pool, sessionPool } = await import("../src/db.js");
const { schools } = await import("../src/schema/core.js");
const { auditLogs } = await import("../src/schema/shared.js");
const { runWithTenantContext } = await import("../src/middleware/tenantContext.js");
const { schedulerPool, schedulerLockPool } = await import("../src/services/schedulerDb.js");
const storage = await import("../src/services/storage.js");
const { signUserToken } = await import("../src/services/jwt.js");
const { default: errorMonitor } = await import("../src/services/errorMonitor.js");
const { createApp } = await import("../src/app.js");

const TAG = `billing_send_${randomUUID()}`;
const DOMAIN = `${TAG}.example.invalid`;
const realHttpsRequest = https.request;
const schoolIds: string[] = [];
const received: Array<{ path: string; form: URLSearchParams }> = [];
let server: Server;
let stripeStandIn: Server;
let baseUrl: string;
let token: string;

const port = (target: Server) => (target.address() as AddressInfo).port;

function asSystem<T>(operation: () => Promise<T>): Promise<T> {
  return runWithTenantContext({ isSuper: true }, operation);
}

before(async () => {
  stripeStandIn = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const path = req.url ?? "";
      received.push({ path, form: new URLSearchParams(body) });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(path.startsWith("/v1/customers")
        ? { id: "cus_fixture", object: "customer" }
        : { id: "in_fixture", object: "invoice", hosted_invoice_url: "https://stripe.example.invalid/in_fixture" }));
    });
  });
  await new Promise<void>((resolve) => stripeStandIn.listen(0, "127.0.0.1", resolve));
  // The Stripe client looks up https.request on each call and waits for the
  // TLS handshake before it writes the body.
  https.request = ((options: https.RequestOptions) => {
    assert.equal(options.host, "api.stripe.com");
    const request = http.request({
      host: "127.0.0.1",
      port: port(stripeStandIn),
      path: options.path,
      method: options.method,
      headers: options.headers,
      agent: false,
    });
    request.once("socket", (socket) => socket.once("connect", () => socket.emit("secureConnect")));
    return request;
  }) as typeof https.request;

  server = createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${port(server)}/api`;

  const email = `super@${DOMAIN}`;
  const user = await asSystem(() =>
    storage.createUser({ email, firstName: "Sam", lastName: "Super", isSuperAdmin: true }));
  token = signUserToken({ userId: user.id, email, isSuperAdmin: true });
});

after(async () => {
  https.request = realHttpsRequest;
  try {
    for (const target of [server, stripeStandIn]) {
      await new Promise<void>((resolve, reject) =>
        target.close((error) => (error ? reject(error) : resolve())));
    }
    await asSystem(async () => {
      for (const id of schoolIds) {
        await db.delete(auditLogs).where(eq(auditLogs.schoolId, id));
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

/** Sends a yearly invoice and returns what Stripe was asked to charge, line by line. */
async function sendInvoice(label: string, body: Record<string, unknown>) {
  const schoolId = `${TAG}_${label}`;
  schoolIds.push(schoolId);
  await asSystem(() => db.insert(schools).values({
    id: schoolId,
    name: `Invoice fixture ${label}`,
    slug: schoolId,
    domain: DOMAIN,
    billingEmail: `office@${DOMAIN}`,
  }));
  received.length = 0;
  const response = await fetch(`${baseUrl}/super-admin/schools/${schoolId}/send-invoice`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json() as { pricing: { totalCents: number } };

  const lines = received.filter(({ path }) => path === "/v1/invoiceitems").map(({ form }) => ({
    description: form.get("description"),
    cents: form.has("amount")
      ? Number(form.get("amount"))
      : Number(form.get("price_data[unit_amount]")) * Number(form.get("quantity")),
  }));
  assert.equal(lines.reduce((sum, line) => sum + line.cents, 0), result.pricing.totalCents);
  assert.equal(received.at(-1)?.path, "/v1/invoices/in_fixture/send");

  const [audit] = await asSystem(() => db.select().from(auditLogs)
    .where(and(eq(auditLogs.schoolId, schoolId), eq(auditLogs.action, "billing.invoice_sent"))));
  assert.equal((audit?.metadata as { amount: number }).amount, result.pricing.totalCents);
  return lines;
}

describe("yearly invoice sent to Stripe", { concurrency: false }, () => {
  it("charges three apps at $6 a student in even lines", async () => {
    const lines = await sendInvoice("three", {
      studentCount: 500,
      products: ["CLASSPILOT", "GOPILOT", "PASSPILOT"],
    });
    assert.deepEqual(lines, [
      { description: "ClassPilot — Per-Student License ($2.00/student)", cents: 100_000 },
      { description: "GoPilot — Per-Student License ($2.00/student)", cents: 100_000 },
      { description: "PassPilot — Per-Student License ($2.00/student)", cents: 100_000 },
    ]);
  });

  it("charges one app at $3 a student from 1,000 students", async () => {
    assert.deepEqual(await sendInvoice("large", { studentCount: 1_000, products: ["CLASSPILOT"] }), [
      { description: "ClassPilot — Per-Student License ($3.00/student)", cents: 300_000 },
    ]);
  });

  it("brings a small order up to the yearly minimum on its own line", async () => {
    assert.deepEqual(await sendInvoice("small", { studentCount: 6, products: ["CLASSPILOT"] }), [
      { description: "ClassPilot — Per-Student License ($4.00/student)", cents: 2_400 },
      { description: "Brings the order up to the $99 yearly minimum", cents: 7_500 },
    ]);
  });

  it("takes the one-app cap off on its own line", async () => {
    assert.deepEqual(await sendInvoice("cap", { studentCount: 999, products: ["CLASSPILOT"] }), [
      { description: "ClassPilot — Per-Student License ($4.00/student)", cents: 399_600 },
      { description: "One-app price cap for schools under 1,000 students", cents: -99_600 },
    ]);
  });
});
