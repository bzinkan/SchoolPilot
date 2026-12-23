import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import { createServer } from "node:http";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { newApplication, readApplication, publicApplication } from "../src/services/onboardingPolicy.js";

assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(process.env.DATABASE_URL || "").hostname),
  "Use a disposable local fixture database for onboarding.");
process.env.NODE_ENV = "test";
process.env.SCHEDULER_ENABLED = "false";
process.env.SCHOOLPILOT_ONBOARDING_ENABLED = "true";
process.env.SCHOOLPILOT_ONBOARDING_RELEASED_PRODUCTS = "PASSPILOT,CLASSPILOT,GOPILOT";
process.env.PUBLIC_BASE_URL = "https://onboarding.example";
const { db, pool, sessionPool } = await import("../src/db.js");
const { schools, users, schoolMemberships, productLicenses } = await import("../src/schema/core.js");
const { students } = await import("../src/schema/students.js");
const { grades, teacherGrades, passpilotGradeStudents } = await import("../src/schema/passpilot.js");
const { homerooms, homeroomTeachers } = await import("../src/schema/gopilot.js");
const { configureClassroom } = await import("../src/services/onboardingClassrooms.js");
const { studentSessions } = await import("../src/schema/classpilot.js");
const { schoolInquiries, settings, auditLogs } = await import("../src/schema/shared.js");
const { schedulerPool, schedulerLockPool } = await import("../src/services/schedulerDb.js");
const { default: monitor } = await import("../src/services/errorMonitor.js");
const { applySetup, setupPolicy } = await import("../src/services/onboardingSetup.js");
const { changeApplication, inquiryFields } = await import("../src/services/schoolOnboarding.js");
const { default: devices } = await import("../src/routes/classpilot/devices.js");

const domain = "setup-" + randomUUID() + ".example";
const adminId = randomUUID();
const schoolId = randomUUID();
const schoolName = "North";
const contactEmail = "admin@" + domain;
const state = newApplication(readApplication({
  schoolName, domain, studentDomain: domain, contactEmail, contactName: "School IT",
  billingEmail: "buyer@" + domain, products: ["PASSPILOT", "CLASSPILOT", "GOPILOT"], studentCount: 3,
}));
Object.assign(state, { emailVerified: true, verified: true, decision: "approved", schoolId, adminId });
const server = createServer(express().use(express.json()).use(devices));
let base = "";
before(async () => {
  await db.insert(users).values({ id: adminId, email: contactEmail });
  await db.insert(schools).values({ id: schoolId, name: schoolName, domain, planStatus: "pending" });
  await db.insert(schoolMemberships).values({ schoolId, userId: adminId, role: "admin" });
  await db.insert(settings).values({ schoolId, schoolName, wsSharedKey: randomUUID(),
    enrollmentKeyRequired: true, enrollmentKey: randomUUID() });
  await db.insert(schoolInquiries).values({ id: state.id, ...inquiryFields(state) });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  base = "http://127.0.0.1:" + address.port;
});
after(async () => {
  server.close();
  await db.delete(auditLogs).where(eq(auditLogs.schoolId, schoolId));
  await db.delete(schoolInquiries).where(eq(schoolInquiries.id, state.id));
  await db.delete(productLicenses).where(eq(productLicenses.schoolId, schoolId));
  await db.delete(passpilotGradeStudents).where(eq(passpilotGradeStudents.schoolId, schoolId));
  for (const grade of await db.select({ id: grades.id }).from(grades).where(eq(grades.schoolId, schoolId))) {
    await db.delete(teacherGrades).where(eq(teacherGrades.gradeId, grade.id));
  }
  await db.delete(homeroomTeachers).where(eq(homeroomTeachers.schoolId, schoolId));
  await db.delete(students).where(eq(students.schoolId, schoolId));
  await db.delete(grades).where(eq(grades.schoolId, schoolId));
  await db.delete(homerooms).where(eq(homerooms.schoolId, schoolId));
  await db.delete(settings).where(eq(settings.schoolId, schoolId));
  await db.delete(schoolMemberships).where(eq(schoolMemberships.schoolId, schoolId));
  await db.delete(schools).where(eq(schools.id, schoolId));
  await db.delete(users).where(eq(users.id, adminId));
  await db.delete(users).where(eq(users.email, "kelly@" + domain));
  await monitor.disposeAndWait();
  await Promise.allSettled([pool.end(), sessionPool.end(), schedulerPool.end(), schedulerLockPool.end()]);
});

const setup = (body: unknown) => changeApplication(state.id, (s, tx) => applySetup(s, tx, body), false, schoolId, true);
const read = () => changeApplication(state.id, async s => s);
const roster = () => db.select().from(students).where(eq(students.schoolId, schoolId));
const rows = ["Sam", "Kat", "Pat"].map(firstName =>
  ({ firstName, lastName: "Example", gradeLevel: "5", email: firstName.toLowerCase() + "@" + domain }));
const practice = { teacherName: "Kelly Teacher", className: "Room 12" };
const first = rows[0]!.email, second = rows[1]!.email;

test("preview is read-only, imports are atomic, and practice work grants no live access", async () => {
  await setup({ action: "preview", rows: [...rows, rows[1]] });
  assert.equal((await roster()).length, 0);
  await assert.rejects(setup({ action: "import", rows: [...rows, rows[1]] }));
  assert.equal((await roster()).length, 0);
  await setup({ action: "import", rows });
  await setup({ action: "import", rows });
  assert.equal((await roster()).length, 3);
  for (const product of ["PASSPILOT", "GOPILOT"]) {
    await changeApplication(state.id, (s, tx) => configureClassroom(s, tx, {
      product, ...practice, teacherEmail: "kelly@" + domain, gradeLevel: "5", dismissalTime: "14:30",
    }));
  }
  await assert.rejects(setup({ action: "return" }));
  await assert.rejects(setup({ action: "arrive", ...practice, dismissalTime: "30:01" }));
  await setup({ action: "issue", ...practice });
  await setup({ action: "return" });
  await setup({ action: "arrive", ...practice, dismissalTime: "14:30" });
  await setup({ action: "release" });
  const result = await read();
  assert.equal(result.ready.PASSPILOT, true);
  assert.equal(result.ready.GOPILOT, true);
  assert.equal(result.ready.CLASSPILOT, false);
  assert.deepEqual(result.activated, {});
  assert.equal((await db.select().from(productLicenses).where(eq(productLicenses.schoolId, schoolId))).length, 0);
});

test("mixed devices require scoped enrollment, sign-in, settings and explicit same-device handoff", async () => {
  await setup({ action: "import", rows });
  await setup({ action: "devices", mode: "both", testEmail: first, secondEmail: second,
    assignedGroup: "1:1", sharedGroup: "Lab" });
  const { policies, pins, testEmail } = await changeApplication(state.id, setupPolicy);
  assert.equal(testEmail, first);
  assert.deepEqual(pins.map(row => row.email), [first, second]);
  const key = policies.shared!.enrollmentKey.Value;
  const assignedKey = policies.assigned!.enrollmentKey.Value;
  assert.notEqual(assignedKey, key);
  const publicState = JSON.stringify(publicApplication(await read(), "applicant"));
  assert.equal(publicState.includes(key), false);
  assert.equal(publicState.includes(assignedKey), false);
  assert.equal(publicState.includes("setupPrivate"), false);
  const deviceResponse = z.object({
    error: z.string().optional(),
    studentToken: z.string().optional(),
    monitoringPolicy: z.object({ policyMode: z.string() }).optional(),
    students: z.array(z.unknown()).optional(),
    assignedKey: z.string().optional(),
    sharedKey: z.string().optional(),
  }).passthrough();
  async function request(path: string, body?: unknown, auth?: string, enrollment?: string) {
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-school-id": schoolId, ...(auth ? { authorization: "Bearer " + auth } : {}),
        ...(enrollment ? { "X-ClassPilot-Enrollment-Key": enrollment } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { code: response.status, data: deviceResponse.parse(await response.json()) };
  }
  const google = (deviceId: string, studentEmail = first, id = schoolId, managedKey = assignedKey) =>
    request("/extension/register", { deviceId, studentEmail, schoolId: id }, undefined, managedKey);
  const login = async (email: string, deviceId: string, pin?: string, managedKey = key) => {
    const student = (await roster()).find(row => row.email === email)!;
    return request("/extension/student-login", { schoolId, deviceId, studentId: student.id,
      pin: pin ?? pins.find(row => row.email === email)!.pin }, undefined, managedKey);
  };
  const check = async (token: string | undefined) => {
    assert.ok(token, "A student test token is required");
    const response = await request("/extension/settings", undefined, token);
    assert.equal(response.code, 200, response.data.error);
    assert.equal(response.data.monitoringPolicy?.policyMode, "off");
  };
  const invalidKey = key.slice(0, -1) + (key.endsWith("o") ? "x" : "o");
  assert.equal((await request("/extension/login-config?schoolId=" + schoolId, undefined, undefined, invalidKey)).code, 401);
  assert.equal((await request("/extension/login-config?schoolId=" + schoolId, undefined, undefined, key)).data.pinLoginEnabled, true);
  assert.ok((await google("pc", first, randomUUID())).code >= 400);
  assert.ok((await google("pc", "cart@" + domain)).code >= 400);
  assert.equal((await roster()).length, 3);
  const denyAssignedPin = async () => {
    for (const path of ["login-config", "login-roster"]) {
      const result = await request("/extension/" + path + "?schoolId=" + schoolId, undefined, undefined, assignedKey);
      assert.ok([401, 403].includes(result.code), path + " should refuse the assigned policy");
    }
    const result = await login(first, "pc", undefined, assignedKey);
    assert.ok([401, 403].includes(result.code), "The assigned policy should refuse manual login");
  };
  await denyAssignedPin();
  assert.ok((await google("cart-google", first, schoolId, key)).code >= 400);
  const assigned = await google("pc");
  assert.equal(assigned.code, 200, assigned.data.error);
  assert.equal((await read()).ready.CLASSPILOT, false);
  assert.equal((await request("/school/status", {studentToken: assigned.data.studentToken})).data.planStatus, "setup");
  assert.ok((await request("/device/heartbeat", { deviceId: "pc" }, assigned.data.studentToken)).code >= 400);
  await check(assigned.data.studentToken);
  assert.ok((await google("pc", first, schoolId, key)).code >= 400);
  const shared = await google("cart-google", first, schoolId, key);
  await check(shared.data.studentToken);
  const eligible = await request("/extension/login-roster?schoolId=" + schoolId + "&gradeLevel=5", undefined, undefined, key);
  assert.equal(eligible.data.students?.length, 2);
  assert.ok((await login(first, "cart", "invalid")).code >= 400);
  const manual = await login(first, "cart");
  await check(manual.data.studentToken);
  assert.ok((await login(second, "cart")).code >= 400);
  const end = await request("/extension/sign-out", { reason: "explicit_sign_out", deviceId: "cart" }, manual.data.studentToken);
  assert.equal(end.code, 200);
  assert.ok((await request("/extension/settings", undefined, manual.data.studentToken)).code >= 400);
  assert.ok((await login(second, "other")).code >= 400);
  const handoff = await login(second, "cart");
  await check(handoff.data.studentToken);
  await setup({action: "refresh"});
  assert.equal((await read()).ready.CLASSPILOT, true);
  assert.equal((await db.select({ id: studentSessions.id }).from(studentSessions)
    .innerJoin(students, eq(students.id, studentSessions.studentId)).where(eq(students.schoolId, schoolId))).length, 0);
  assert.deepEqual((await read()).activated, {});
  // The roster has to fit the order until the first app is active.
  const enroll = (firstName: string) => db.insert(students)
    .values({ schoolId, firstName, lastName: "Example", status: "active" }).returning({ id: students.id });
  const [early] = await enroll("Early");
  await setup({ action: "refresh" });
  assert.deepEqual((await read()).ready, { PASSPILOT: false, CLASSPILOT: false, GOPILOT: false });
  await db.delete(students).where(eq(students.id, early!.id));
  // A legacy campus using the same student domain must not silently claim
  // students. Other ready products can still start the bundle's annual term.
  const sibling = randomUUID();
  await db.insert(schools).values({ id: sibling, name: "South", domain });
  try {
    await db.insert(settings).values({ schoolId: sibling, schoolName: "South", wsSharedKey: randomUUID(),
      autoEnrollStudents: true });
    await changeApplication(state.id, async s => { s.paidAt = new Date().toISOString(); }, false, schoolId, true);
    const held = await read();
    assert.equal(held.activated.CLASSPILOT, undefined);
    assert.ok(held.setup.domainConflict);
    assert.ok(held.activated.PASSPILOT && held.activated.GOPILOT);
    assert.equal(held.activated.PASSPILOT, held.termStart);
    assert.equal(held.activated.GOPILOT, held.termStart);
    await db.update(settings).set({ autoEnrollStudents: false }).where(eq(settings.schoolId, sibling));
    // After that extra students are billed at month end, so they never hold back the next app.
    await enroll("Extra");
    await setup({ action: "refresh" });
    const released = await read();
    assert.equal(released.setup.domainConflict, undefined);
    assert.equal(released.renewalAt, held.renewalAt);
    assert.equal(released.termStart, held.termStart);
    assert.ok(released.activated.CLASSPILOT);
  } finally {
    await db.delete(settings).where(eq(settings.schoolId, sibling));
    await db.delete(schools).where(eq(schools.id, sibling));
  }
  assert.ok((await request("/extension/settings", undefined, handoff.data.studentToken)).code >= 400);
  await denyAssignedPin();
  const liveShared = await request("/extension/login-config?schoolId=" + schoolId, undefined, undefined, key);
  assert.equal(liveShared.code, 200, liveShared.data.error);
  const { validateEnrollmentKeyForSettings } = await import("../src/services/classpilotStudentAuth.js");
  const [liveSettings] = await db.select().from(settings).where(eq(settings.schoolId, schoolId));
  assert.equal(validateEnrollmentKeyForSettings(liveSettings, assignedKey).ok, false);
  assert.equal(validateEnrollmentKeyForSettings(liveSettings, assignedKey, { allowAssignedProfile: true }).ok, true);
  const { signUserToken } = await import("../src/services/jwt.js");
  const adminToken = signUserToken({ userId: adminId, email: contactEmail });
  const before = await request("/enrollment-key", undefined, adminToken);
  assert.equal(before.code, 200, before.data.error);
  assert.equal(before.data.assignedKey, assignedKey);
  assert.equal(before.data.sharedKey, key);
  const rotated = await request("/enrollment-key/rotate", {}, adminToken);
  assert.equal(rotated.code, 200, rotated.data.error);
  assert.ok(rotated.data.assignedKey && rotated.data.sharedKey);
  assert.notEqual(rotated.data.assignedKey, assignedKey);
  assert.notEqual(rotated.data.sharedKey, key);
  const [updated] = await db.select().from(settings).where(eq(settings.schoolId, schoolId));
  assert.equal(validateEnrollmentKeyForSettings(updated, assignedKey, { allowAssignedProfile: true }).ok, false);
  assert.equal(validateEnrollmentKeyForSettings(updated, key).ok, false);
  assert.equal(validateEnrollmentKeyForSettings(updated, rotated.data.assignedKey, { allowAssignedProfile: true }).ok, true);
  assert.equal(validateEnrollmentKeyForSettings(updated, rotated.data.assignedKey).ok, false);
  assert.equal(validateEnrollmentKeyForSettings(updated, rotated.data.sharedKey).ok, true);
  await assert.rejects(changeApplication(state.id, setupPolicy));
  await assert.rejects(setup({action: "import", rows}));
});
