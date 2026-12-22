import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { type AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { issueAccess } from "../src/services/onboardingPolicy.js";

assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(process.env.DATABASE_URL!).hostname));
process.env.NODE_ENV = "test";
process.env.SCHEDULER_ENABLED = "false";
process.env.SCHOOLPILOT_ONBOARDING_ENABLED = "true";
process.env.SCHOOLPILOT_ONBOARDING_RELEASED_PRODUCTS = "CLASSPILOT,GOPILOT,PASSPILOT";
process.env.PUBLIC_BASE_URL = "https://onboarding.example";
const { db, pool, sessionPool } = await import("../src/db.js");
const { schoolInquiries, settings } = await import("../src/schema/shared.js");
const { productLicenses, schools, schoolMemberships, users } = await import("../src/schema/core.js");
const { signUserToken } = await import("../src/services/jwt.js");
const { schedulerPool, schedulerLockPool } = await import("../src/services/schedulerDb.js");
const { default: monitor } = await import("../src/services/errorMonitor.js");
const { createApp } = await import("../src/app.js");
const server = createServer(createApp());
const suffix = randomUUID();
const domain = "campus-" + suffix + ".example";
const email = "it@" + domain;
const form = {
  schoolName: "North",
  contactName: "School IT",
  domain,
  studentDomain: domain,
  contactEmail: email,
  billingEmail: "buyer@" + domain,
  studentCount: 999,
  products: ["CLASSPILOT", "PASSPILOT"],
};
let base = "";
const [owner] = await db
  .insert(users)
  .values({ email: "owner@" + domain, firstName: "School", lastName: "Owner", isSuperAdmin: true })
  .returning();
process.env.SCHOOLPILOT_ONBOARDING_OWNER_ID = owner!.id;
const bearer = signUserToken({ userId: owner!.id, email: owner!.email!, isSuperAdmin: true });
// Preserve unknown fields so unexpected disclosures fail the assertions below.
const applicationResponse = z.object({
  token: z.string().optional(),
  quote: z.object({ studentCount: z.number() }).passthrough().optional(),
  inquiries: z.array(z.object({
    id: z.string(),
    onboarding: z.object({ canReview: z.boolean() }).passthrough().nullish(),
  }).passthrough()).optional(),
}).passthrough();
async function request(path: string, token?: string, body?: unknown) {
  const result = await fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: "Bearer " + token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = applicationResponse.parse(await result.json());
  return { code: result.status, body: response };
}
before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/onboarding";
});
after(async () => {
  server.close();
  await db.delete(schoolInquiries).where(eq(schoolInquiries.contactEmail, email));
  for (const row of await db.select().from(schools).where(eq(schools.domain, domain))) {
    await db.delete(productLicenses).where(eq(productLicenses.schoolId, row.id));
    await db.delete(schoolMemberships).where(eq(schoolMemberships.schoolId, row.id));
    await db.delete(settings).where(eq(settings.schoolId, row.id));
    await db.update(schools).set({ isActive: false, disabledAt: new Date() }).where(eq(schools.id, row.id));
  }
  await monitor.disposeAndWait();
  await Promise.allSettled([pool.end(), sessionPool.end(), schedulerPool.end(), schedulerLockPool.end()]);
});
test("new school requires a verified contact and one owner decision before setup or payment", async () => {
  const first = await request("/applications", undefined, form);
  assert.equal(first.code, 201, JSON.stringify(first));
  assert.equal(first.body.id, undefined);
  const latest = await request("/applications", undefined, { ...form, studentCount: 450 });
  assert.deepEqual(latest, first);
  const rows = await db.select().from(schoolInquiries).where(eq(schoolInquiries.contactEmail, email));
  assert.equal(rows.length, 1);
  const s = rows[0]!.onboarding!;
  assert.equal(s.quote.totalCents, 225000);
  assert.deepEqual(
    s.revisions.map((r) => r.studentCount),
    [999, 450],
  );
  const token = issueAccess(s, "applicant");
  await db.update(schoolInquiries).set({ onboarding: s }).where(eq(schoolInquiries.id, s.id));
  const approval = {
    decision: "approved",
    version: s.quote.version,
    evidence: "Reviewed school records and IT and purchasing authority",
  };
  const path = "/review/" + s.id;
  assert.equal((await request(path, bearer, approval)).code, 409);
  assert.equal((await request("/invoice", token, { version: s.quote.version })).code, 403);
  assert.equal((await request("/setup", token, {})).code, 403);
  assert.equal((await request("/po", token, {})).code, 403);
  const verified = await request("/verify", token, {});
  assert.equal(verified.code, 200, JSON.stringify(verified));
  assert.equal((await request("/application", token)).body.emailVerified, true);
  assert.equal((await request("/application", bearer)).code, 401);
  const decisions = await Promise.all([request(path, bearer, approval), request(path, bearer, approval)]);
  assert.ok(
    decisions.some((r) => r.code === 200),
    JSON.stringify(decisions),
  );
  const provisioned = await db.select().from(schools).where(eq(schools.domain, domain));
  assert.equal(provisioned.length, 1);
  const id = provisioned[0]!.id;
  assert.equal(
    (await db.select().from(schoolMemberships).where(eq(schoolMemberships.schoolId, id))).length,
    1,
  );
  assert.equal((await db.select().from(productLicenses).where(eq(productLicenses.schoolId, id))).length, 0);
  const done = await request("/application", token);
  assert.equal(done.body.schoolId, id);
  const list = await request("/../admin/school-inquiries", bearer);
  const record = list.body.inquiries?.find((row) => row.id === s.id);
  assert.ok(record?.onboarding);
  assert.equal(record.onboarding.canReview, true);
  assert.equal(record.onboarding.accessHashes, undefined);
  assert.equal(record.onboarding.setupPrivate, undefined);
  assert.equal(done.body.termStart, undefined);
  assert.equal(done.body.accessHashes, undefined);
  assert.equal(done.body.decisions, undefined);
  assert.equal((await request("/revise", token, form)).code, 409);
  assert.equal((await request("/po", token, { version: s.quote.version })).code, 403);
  await request("/applications", undefined, { ...form, studentCount: 1 });
  assert.equal((await request("/application", token)).body.quote?.studentCount, 450);
  assert.equal(done.body.needsPassword, true);
  const password = "LocalOnly9" + randomUUID();
  assert.equal((await request("/password", token, { password: "weak" })).code, 400);
  const issued = await request("/password", token, { password });
  assert.equal(issued.code, 200, JSON.stringify(issued));
  assert.ok(issued.body.token);
  assert.equal((await request("/application", token)).code, 401);
  assert.equal((await request("/application", issued.body.token)).body.needsPassword, false);
  assert.equal((await request("/password", issued.body.token, { password })).code, 409);
  await request("/applications", undefined, { ...form, schoolName: "South" });
  assert.equal(
    (await db.select().from(schoolInquiries).where(eq(schoolInquiries.contactEmail, email))).length,
    2,
  );
});
test("a release hold delays just its product and a repeated scan preserves one term", async () => {
  const { mutateOnboardingBySchool, retryReadyApplications } = await import(
    "../src/services/schoolOnboarding.js"
  );
  const { students } = await import("../src/schema/students.js");
  const [root] = await db.select().from(schools).where(eq(schools.domain, domain));
  assert.ok(root);
  const id = root.id;
  await db
    .insert(students)
    .values({ schoolId: id, firstName: "Alex", lastName: "Example", gradeLevel: "4", status: "active" });
  try {
    process.env.SCHOOLPILOT_ONBOARDING_RELEASED_PRODUCTS = "CLASSPILOT";
    await mutateOnboardingBySchool(id, async (s, tx) => {
      const { configureClassroom } = await import("../src/services/onboardingClassrooms.js");
      await configureClassroom(s, tx, {
        product: "PASSPILOT",
        teacherEmail: "teacher@" + domain,
        teacherName: "Sample Teacher",
        gradeLevel: "4",
        className: "Room 1",
      });
      s.poAcceptedAt = new Date().toISOString();
      s.setup.passpilot = { step: "returned", teacherName: "Sample Teacher", className: "Room 1" };
    });
    const read = async () =>
      (await db.select().from(schoolInquiries).where(eq(schoolInquiries.schoolId, id)))[0]!.onboarding!;
    assert.equal((await read()).termStart, undefined);
    process.env.SCHOOLPILOT_ONBOARDING_RELEASED_PRODUCTS = "PASSPILOT";
    await db
      .update(schoolMemberships)
      .set({ status: "inactive" })
      .where(eq(schoolMemberships.schoolId, id));
    await mutateOnboardingBySchool(id, async (s) => {
      s.paidAt = new Date().toISOString();
    });
    assert.ok((await read()).paidAt);
    assert.equal(
      (await read()).termStart,
      undefined,
      "revoked IT membership must hold activation, not payment",
    );
    await db.update(schoolMemberships).set({ status: "active" }).where(eq(schoolMemberships.schoolId, id));
    await Promise.all([retryReadyApplications(), retryReadyApplications()]);
    const started = await read();
    assert.ok(started.termStart);
    assert.equal(started.activated.PASSPILOT, started.termStart);
    assert.equal(started.activated.CLASSPILOT, undefined);
    await mutateOnboardingBySchool(id, async (s) => {
      s.paidAt = new Date().toISOString();
    });
    const again = await read();
    assert.equal(again.renewalAt, started.renewalAt);
    assert.equal(again.termStart, started.termStart);
    const licenses = await db.select().from(productLicenses).where(eq(productLicenses.schoolId, id));
    assert.deepEqual(
      licenses.map((l) => l.product),
      ["PASSPILOT"],
    );
    assert.equal(licenses[0]!.expiresAt!.toISOString(), started.renewalAt);
    const { getSchoolsByDomain } = await import("../src/services/storage.js");
    assert.equal((await getSchoolsByDomain(domain)).length, 0);
    await mutateOnboardingBySchool(
      id,
      async (s) => {
        s.activated.CLASSPILOT = new Date().toISOString();
        s.studentDomain = "student." + domain;
      },
      false,
    );
    assert.deepEqual(
      (await getSchoolsByDomain("student." + domain)).map((s) => s.id),
      [id],
    );
    assert.equal((await getSchoolsByDomain(domain)).length, 0);
  } finally {
    await db.delete(students).where(eq(students.schoolId, id));
  }
});
test("ordinary license creation cannot unlock a pending ClassPilot purchase", async () => {
  const [root] = await db.select().from(schools).where(eq(schools.domain, domain));
  const response = await request("/../super-admin/schools/" + root!.id + "/products", bearer, {
    product: "GOPILOT",
  });
  assert.equal(response.code, 409);
  const direct = await request("/../schools/" + root!.id + "/licenses", bearer, { product: "CLASSPILOT" });
  assert.equal(direct.code, 409);
});
test("legacy form retains repeat submissions and responds identically", async () => {
  for (const estimatedStudents of ["300", "450"]) {
    const response = await request("/../admin/school-inquiries", undefined, { ...form, estimatedStudents });
    assert.equal(response.code, 201);
    assert.deepEqual(response.body, { success: true, message: "Inquiry received" });
  }
  const reports = await db.select().from(schoolInquiries).where(eq(schoolInquiries.contactEmail, email));
  assert.deepEqual(
    reports
      .filter((row) => !row.onboarding)
      .map((row) => row.estimatedStudents)
      .sort(),
    ["300", "450"],
  );
});
