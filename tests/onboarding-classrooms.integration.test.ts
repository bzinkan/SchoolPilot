import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { newApplication, readApplication } from "../src/services/onboardingPolicy.js";
import type { OnboardingTx } from "../src/services/schoolOnboarding.js";

assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL || "").hostname));
process.env.NODE_ENV = "test";
process.env.SCHEDULER_ENABLED = "false";
const { db, pool, sessionPool } = await import("../src/db.js");
const { users, schools, schoolMemberships } = await import("../src/schema/core.js");
const { settings } = await import("../src/schema/shared.js");
const { students } = await import("../src/schema/students.js");
const { grades, teacherGrades, passpilotGradeStudents, passes } = await import("../src/schema/passpilot.js");
const { homerooms, homeroomTeachers, dismissalSessions } = await import("../src/schema/gopilot.js");
const { schedulerPool, schedulerLockPool } = await import("../src/services/schedulerDb.js");
const { default: monitor } = await import("../src/services/errorMonitor.js");
const { configureClassroom, classroomReady } = await import("../src/services/onboardingClassrooms.js");

after(async () => {
  await monitor.disposeAndWait();
  await Promise.allSettled([pool.end(), sessionPool.end(), schedulerPool.end(), schedulerLockPool.end()]);
});

const schoolId = randomUUID(), other = randomUUID(), adminId = randomUUID();
const domain = "class-" + schoolId + ".example";
const pass = { product: "PASSPILOT", teacherName: "Jo Teacher", teacherEmail: "jo@" + domain,
  className: "Reading", gradeLevel: "5" };
const go = { ...pass, product: "GOPILOT", className: "Room 11", dismissalTime: "14:30" };

async function fixture(run: (tx: OnboardingTx, state: ReturnType<typeof newApplication>) => Promise<void>) {
  const state = newApplication(readApplication({
    schoolName: "Campus", contactName: "School IT", contactEmail: "it@" + domain,
    billingEmail: "billing@" + domain, domain, studentDomain: domain, studentCount: 20,
    products: ["PASSPILOT", "GOPILOT"],
  }));
  Object.assign(state, { schoolId, adminId, verified: true, emailVerified: true, decision: "approved" });
  const done = new Error("roll back the synthetic campus");
  await assert.rejects(db.transaction(async tx => {
    await tx.insert(schools).values([{ id: schoolId, name: "Campus", domain }, { id: other, name: "Other", domain }]);
    await tx.insert(settings).values({ schoolId, schoolName: "Campus", wsSharedKey: randomUUID() });
    await tx.insert(users).values({ id: adminId, email: state.contactEmail });
    await tx.insert(schoolMemberships).values({ userId: adminId, schoolId, role: "admin" });
    const row = { schoolId, firstName: "Learner", lastName: "Example", gradeLevel: "5" };
    await tx.insert(students).values([row, { ...row, gradeLevel: "6" }, { ...row, gradeLevel: null },
      { ...row, schoolId: other }, { ...row, status: "inactive" }]);
    await run(tx, state);
    throw done;
  }), error => error === done);
}

test("a new teacher and a shared teaching assignment are persisted once without real passes or dismissal", () =>
  fixture(async (tx, s) => {
    assert.equal(await classroomReady(s, tx, "PASSPILOT"), false);
    await configureClassroom(s, tx, pass);
    await configureClassroom(s, tx, pass);
    await configureClassroom(s, tx, go);
    await configureClassroom(s, tx, go);
    assert.equal(await classroomReady(s, tx, "PASSPILOT"), true);
    assert.equal(await classroomReady(s, tx, "GOPILOT"), true);
    const [teacher] = await tx.select().from(users).where(eq(users.email, pass.teacherEmail));
    assert.ok(teacher);
    const classes = await tx.select().from(grades).where(eq(grades.schoolId, schoolId));
    const rooms = await tx.select().from(homerooms).where(eq(homerooms.schoolId, schoolId));
    assert.equal(classes.length, 1);
    assert.equal(rooms.length, 1);
    assert.equal(rooms[0]?.teacherId, teacher.id);
    assert.equal((await tx.select().from(homeroomTeachers).where(eq(homeroomTeachers.schoolId, schoolId)))[0]?.role, "primary");
    assert.equal((await tx.select().from(teacherGrades).where(eq(teacherGrades.teacherId, teacher.id))).length, 1);
    assert.equal((await tx.select().from(passpilotGradeStudents).where(eq(passpilotGradeStudents.schoolId, schoolId))).length, 1);
    assert.equal((await tx.select().from(schools).where(eq(schools.id, schoolId)))[0]?.dismissalTime, go.dismissalTime);
    assert.equal((await tx.select().from(passes).where(eq(passes.schoolId, schoolId))).length, 0);
    assert.equal((await tx.select().from(dismissalSessions).where(eq(dismissalSessions.schoolId, schoolId))).length, 0);
    for (const row of await tx.select().from(students).where(eq(students.lastName, "Example"))) {
      if (row.schoolId !== schoolId && row.schoolId !== other) continue;
      const assigned = row.schoolId === schoolId && row.gradeLevel === "5" && row.status === "active";
      assert.equal(row.gradeId, assigned ? classes[0]!.id : null);
      assert.equal(row.homeroomId, assigned ? rooms[0]!.id : null);
    }
    await tx.update(schools).set({ dismissalTime: "15:00" }).where(eq(schools.id, schoolId));
    assert.equal(await classroomReady(s, tx, "GOPILOT"), false);
    await tx.update(students).set({ status: "inactive" }).where(eq(students.gradeId, classes[0]!.id));
    assert.equal(await classroomReady(s, tx, "PASSPILOT"), false);
  }));

test("mismatched schools, disabled products, wrong domains and incorrect grade or time cannot create a class", () =>
  fixture(async (tx, s) => {
    const [foreign] = await tx.insert(users).values({ email: pass.teacherEmail }).returning();
    await tx.insert(schoolMemberships).values({ schoolId: other, userId: foreign!.id, role: "teacher" });
    for (const body of [pass, { ...go, dismissalTime: "24:15" }, { ...go, teacherEmail: "test@unrelated.example" },
      { ...pass, gradeLevel: "unavailable" }, { ...pass, product: "CLASSPILOT" }]) {
      await assert.rejects(tx.transaction(t => configureClassroom(s, t, body)));
    }
    await assert.rejects(configureClassroom({ ...s, decision: "pending" }, tx, pass));
    await assert.rejects(configureClassroom({ ...s, activated: { PASSPILOT: new Date().toISOString() } }, tx, pass));
    assert.equal((await tx.select().from(grades).where(eq(grades.schoolId, schoolId))).length, 0);
    assert.equal((await tx.select().from(schoolMemberships).where(and(eq(schoolMemberships.schoolId, schoolId),
      eq(schoolMemberships.userId, foreign!.id)))).length, 0);
  }));

test("no grade means only ungraded records and existing assignments are preserved", () =>
  fixture(async (tx, s) => {
    const [prior] = await tx.insert(grades).values({ schoolId, name: "Prior class" }).returning();
    const [assigned] = await tx.insert(students).values({ schoolId, firstName: "Already", lastName: "Assigned" }).returning();
    await tx.insert(passpilotGradeStudents).values({ schoolId, gradeId: prior!.id, studentId: assigned!.id });
    await configureClassroom(s, tx, { ...pass, gradeLevel: undefined });
    assert.equal(await classroomReady(s, tx, "PASSPILOT"), true);
    assert.equal((await tx.select().from(passpilotGradeStudents)
      .where(eq(passpilotGradeStudents.studentId, assigned!.id))).length, 1);
    const [classroom] = await tx.select().from(grades).where(and(eq(grades.schoolId, schoolId), eq(grades.name, pass.className)));
    await tx.delete(teacherGrades).where(eq(teacherGrades.gradeId, classroom!.id));
    assert.equal(await classroomReady(s, tx, "PASSPILOT"), false);
  }));
