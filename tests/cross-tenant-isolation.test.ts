import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";

// Uses Node's built-in test runner (run via `tsx` loader — no extra deps, so no
// added audit surface). Imports the COMPILED output so we exercise exactly what
// ships and avoid .js-extension ESM resolution of source .ts. CI builds first.
import {
  createSchool,
  createUser,
  createGroup,
  createTeachingSession,
  createSubgroup,
  assignTeacherStudent,
  getGroupByIdAndSchool,
  getGroupsByTeacherAndSchool,
  getCoverageStudentClasses,
  addGroupStudentsDetailed,
  createFlightPath,
  getFlightPathById,
  createBlockList,
  getBlockListById,
  getLibraryFlightPathsForSchool,
  getApplicableFlightPathById,
  copyFlightPathToTeacher,
  setFlightPathVisibility,
  getLibraryBlockListsForSchool,
  getApplicableBlockListById,
  copyBlockListToTeacher,
  createStudent,
  getStudentByEmail,
  searchStudents,
  createGrade,
  getGradeById,
  createDashboardTab,
  getDashboardTabs,
  createMembership,
  upsertGoogleOAuthToken,
  getGoogleOAuthTokenForSchool,
  updateEnrollmentSettings,
  getSettingsForSchool,
  createDevice,
  linkStudentDevice,
  setActiveStudentForDevice,
  getActiveSessionsForStudents,
  createHomeroom,
  getHomeroomsBySchool,
  createFamilyGroup,
  getFamilyGroupsBySchool,
  createParentStudentLink,
  getParentStudentLinks,
  createMessage,
  getMessagesBySchool,
  getMessageByIdAndSchool,
  deleteMessage,
  createProductLicense,
  addGroupTeacher,
  listActiveScheduledClassConflictsForTeacher,
  listActiveScheduledClassConflictsForEligibleTeacher,
} from "../dist/services/storage.js";
import {
  scopedDeviceTargets,
  deviceBelongsToSchoolAndStudent,
} from "../dist/services/classpilotDeviceScope.js";
import { getClasspilotDashboardSnapshot } from "../dist/services/classpilotDashboardSnapshot.js";
import { getPasspilotRules } from "../dist/services/passpilotRulesAdmin.js";
import { getClasspilotDigitalUsage } from "../dist/services/classpilotUsageRead.js";
import { getSchoolSeats, listSeatInvoices } from "../dist/services/schoolSeats.js";
import { getYearlyOrder } from "../dist/services/schoolYearlyOrders.js";
import db, { pool } from "../dist/db.js";
import { runWithTenantContext } from "../dist/middleware/tenantContext.js";

function errorChainMatches(error: unknown, pattern: RegExp): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;

  while (current && !seen.has(current)) {
    seen.add(current);
    const message = current instanceof Error
      ? current.message
      : typeof current === "object" && "message" in current
        ? String((current as { message?: unknown }).message)
        : String(current);
    if (pattern.test(message)) return true;
    current = typeof current === "object" && "cause" in current
      ? (current as { cause?: unknown }).cause
      : undefined;
  }

  return false;
}

// Cross-tenant isolation regression suite. Seeds two schools and asserts the
// school-scoped storage helpers never return one school's resource to the other,
// and that legitimate same-school access still works (no over-blocking). Durable
// guard against the IDOR class fixed in the 2026-06 isolation sweep.

const TAG = `xtest_${Date.now()}`;
let schoolA: Awaited<ReturnType<typeof createSchool>>;
let schoolB: Awaited<ReturnType<typeof createSchool>>;
let schoolShared: Awaited<ReturnType<typeof createSchool>>;
let schoolForeign: Awaited<ReturnType<typeof createSchool>>;
let teacher: Awaited<ReturnType<typeof createUser>>;

function inSchool<T>(schoolId: string, fn: () => Promise<T>): Promise<T> {
  return runWithTenantContext({ schoolId }, fn);
}

function asSystem<T>(fn: () => Promise<T>): Promise<T> {
  return runWithTenantContext({ isSuper: true }, fn);
}

before(async () => {
  schoolA = await createSchool({ name: `${TAG}_A`, domain: `${TAG}-a.example.edu`, slug: `${TAG}-a` } as any);
  schoolB = await createSchool({ name: `${TAG}_B`, domain: `${TAG}-a.example.edu`, slug: `${TAG}-b` } as any);
  schoolShared = await createSchool({ name: `${TAG}_Shared`, domain: `${TAG}-a.example.edu`, slug: `${TAG}-shared` } as any);
  schoolForeign = await createSchool({ name: `${TAG}_Foreign`, domain: `${TAG}-b.example.edu`, slug: `${TAG}-foreign` });
  teacher = await createUser({ email: `${TAG}-shared-teacher@${TAG}-a.example.edu`, firstName: "T", lastName: "Teacher" } as any);
  await createMembership({
    userId: teacher.id,
    schoolId: schoolA.id,
    role: "teacher",
    status: "active",
  });
  await createMembership({
    userId: teacher.id,
    schoolId: schoolB.id,
    role: "teacher",
    status: "active",
  });
  await createProductLicense({ schoolId: schoolA.id, product: "CLASSPILOT", status: "active" });
  await createProductLicense({ schoolId: schoolB.id, product: "CLASSPILOT", status: "active" });
});

after(async () => {
  try {
    await asSystem(async () => {
      await db.execute(sql`DELETE FROM google_oauth_tokens WHERE user_id IN (SELECT id FROM users WHERE email LIKE ${`${TAG}%@%`})`);
      await db.execute(sql`DELETE FROM school_memberships WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM student_sessions WHERE student_id IN (SELECT id FROM students WHERE email_lc LIKE ${`${TAG}%@%`}) OR device_id LIKE ${`${TAG}-%`}`);
      await db.execute(sql`DELETE FROM student_devices WHERE student_id IN (SELECT id FROM students WHERE email_lc LIKE ${`${TAG}%@%`})`);
      await db.execute(sql`DELETE FROM devices WHERE device_id LIKE ${`${TAG}-%`}`);
      await db.execute(sql`DELETE FROM settings WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM dashboard_tabs WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM flight_paths WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM block_lists WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM classpilot_session_summary_deliveries WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM classpilot_session_students WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM classpilot_scheduled_conflicts WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM group_students WHERE group_id IN (SELECT id FROM groups WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`}))`);
      await db.execute(sql`DELETE FROM group_teachers WHERE group_id IN (SELECT id FROM groups WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`}))`);
      await db.execute(sql`DELETE FROM subgroups WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM teaching_sessions WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM teacher_students WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM messages WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM parent_student WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM family_group_students WHERE family_group_id IN (SELECT id FROM family_groups WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`}))`);
      await db.execute(sql`DELETE FROM family_groups WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM homeroom_teachers WHERE homeroom_id IN (SELECT id FROM homerooms WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`}))`);
      await db.execute(sql`DELETE FROM homerooms WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM groups WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM passpilot_grade_students WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      for (const table of ["passpilot_appointments", "classpilot_usage_rollup_days", "classpilot_usage_rollups", "passpilot_pass_denials", "passpilot_encounter_restrictions", "passpilot_pass_limits", "passpilot_destination_policies"]) {
        await db.execute(sql`DELETE FROM ${sql.raw(table)} WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      }
      await db.execute(sql`DELETE FROM grades WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM students WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM product_licenses WHERE school_id IN (SELECT id FROM schools WHERE name LIKE ${`${TAG}_%`})`);
      await db.execute(sql`DELETE FROM schools WHERE name LIKE 'xtest_%'`);
      await db.execute(sql`DELETE FROM users WHERE email LIKE 'xtest_%@example.edu'`);
      await db.execute(sql`DELETE FROM users WHERE email LIKE ${`${TAG}%@%`}`);
    });
  } catch {
    /* ignore */
  }
  await pool.end();
});

describe("cross-school isolation", () => {
  it("Coverage class memberships join both school parents and return only requested student metadata", async () => {
    const studentA = await inSchool(schoolA.id, () => createStudent({ schoolId: schoolA.id, firstName: "Coverage", lastName: "A", status: "active" }));
    const studentB = await inSchool(schoolB.id, () => createStudent({ schoolId: schoolB.id, firstName: "Coverage", lastName: "B", status: "active" }));
    const classA = await inSchool(schoolA.id, () => createGroup({ schoolId: schoolA.id, teacherId: teacher.id, name: "Coverage class A", groupType: "admin_class", gradeLevel: "5" }));
    const classB = await inSchool(schoolB.id, () => createGroup({ schoolId: schoolB.id, teacherId: teacher.id, name: "Coverage class B", groupType: "admin_class", gradeLevel: "6" }));
    await inSchool(schoolA.id, () => addGroupStudentsDetailed(classA.id, [studentA.id]));
    await inSchool(schoolB.id, () => addGroupStudentsDetailed(classB.id, [studentB.id]));
    for (const [tenant, ownStudent, foreignStudent, ownClass] of [
      [schoolA, studentA, studentB, classA], [schoolB, studentB, studentA, classB],
    ] as const) {
      const memberships = await inSchool(tenant.id, () => getCoverageStudentClasses(tenant.id, [ownStudent.id, foreignStudent.id]));
      assert.deepEqual(memberships.get(ownStudent.id), [{ id: ownClass.id, name: ownClass.name, gradeLevel: ownClass.gradeLevel }]);
      assert.deepEqual(memberships.get(foreignStudent.id), []);
      assert.equal(memberships.size, 2);
    }
    const privileged = await asSystem(() => getCoverageStudentClasses(schoolA.id, [studentA.id, studentB.id]));
    assert.deepEqual(privileged.get(studentB.id), [], "explicit school predicates also hold with RLS bypassed");
    const empty = await inSchool(schoolA.id, () => getCoverageStudentClasses(schoolA.id, []));
    assert.equal(empty.size, 0);
  });

  it("RLS partitions PassPilot legacy multi-class memberships", {
    skip: process.env.RLS_GUC_ENABLED !== "true",
  }, async () => {
    const [gradeA, gradeB] = await Promise.all([
      inSchool(schoolA.id, () => createGrade({ schoolId: schoolA.id, name: `${TAG}_pass_a` } as any)),
      inSchool(schoolB.id, () => createGrade({ schoolId: schoolB.id, name: `${TAG}_pass_b` } as any)),
    ]);
    const [studentA, studentB] = await Promise.all([
      inSchool(schoolA.id, () => createStudent({ schoolId: schoolA.id, firstName: "Pass", lastName: "A", status: "active" } as any)),
      inSchool(schoolB.id, () => createStudent({ schoolId: schoolB.id, firstName: "Pass", lastName: "B", status: "active" } as any)),
    ]);
    await asSystem(() => db.execute(sql`
      INSERT INTO passpilot_grade_students (school_id, grade_id, student_id)
      VALUES
        (${schoolA.id}, ${gradeA.id}, ${studentA.id}),
        (${schoolB.id}, ${gradeB.id}, ${studentB.id})
    `).then(() => undefined));

    const rowsA = await inSchool(schoolA.id, () => db.execute(sql`
      SELECT school_id, grade_id, student_id FROM passpilot_grade_students
      WHERE student_id IN (${studentA.id}, ${studentB.id})
    `));
    const rowsB = await inSchool(schoolB.id, () => db.execute(sql`
      SELECT school_id, grade_id, student_id FROM passpilot_grade_students
      WHERE student_id IN (${studentA.id}, ${studentB.id})
    `));
    assert.deepEqual(rowsA.rows, [{ school_id: schoolA.id, grade_id: gradeA.id, student_id: studentA.id }]);
    assert.deepEqual(rowsB.rows, [{ school_id: schoolB.id, grade_id: gradeB.id, student_id: studentB.id }]);
    await assert.rejects(
      inSchool(schoolA.id, () => db.execute(sql`
        INSERT INTO passpilot_grade_students (school_id, grade_id, student_id)
        VALUES (${schoolB.id}, ${gradeB.id}, ${studentB.id})
        ON CONFLICT DO NOTHING
      `)),
      (error: unknown) => errorChainMatches(error, /row-level security|policy/i)
    );
  });

  it("RLS partitions PassPilot appointments and rejects foreign appointment parents", {
    skip: process.env.RLS_GUC_ENABLED !== "true",
  }, async () => {
    const [studentA, studentB] = await Promise.all([
      inSchool(schoolA.id, () => createStudent({ schoolId: schoolA.id, firstName: "Appointment", lastName: "A", status: "active" })),
      inSchool(schoolB.id, () => createStudent({ schoolId: schoolB.id, firstName: "Appointment", lastName: "B", status: "active" })),
    ]);
    await asSystem(() => db.execute(sql`INSERT INTO passpilot_appointments
      (school_id,student_id,create_request_id,create_fingerprint,destination,starts_at,ends_at,school_timezone,retained_until)
      VALUES (${schoolA.id},${studentA.id},gen_random_uuid(),repeat('0',64),'nurse',now(),now()+interval '1 hour','UTC',now()+interval '1 day'),
        (${schoolB.id},${studentB.id},gen_random_uuid(),repeat('0',64),'office',now(),now()+interval '1 hour','UTC',now()+interval '1 day')`).then(() => undefined));
    const rows = await inSchool(schoolA.id, () => db.execute(sql`SELECT school_id FROM passpilot_appointments WHERE school_id IN (${schoolA.id},${schoolB.id})`));
    assert.deepEqual(rows.rows.map(row => row.school_id), [schoolA.id]);
    const foreign = await inSchool(schoolB.id, () => db.execute(sql`SELECT id FROM passpilot_appointments WHERE school_id=${schoolA.id}`));
    assert.equal(foreign.rowCount, 0);
    await assert.rejects(inSchool(schoolA.id, () => db.execute(sql`INSERT INTO passpilot_appointments
      (school_id,student_id,create_request_id,create_fingerprint,destination,starts_at,ends_at,school_timezone,retained_until)
      VALUES (${schoolB.id},${studentB.id},gen_random_uuid(),repeat('0',64),'nurse',now(),now()+interval '1 hour','UTC',now()+interval '1 day')`)),
      error => errorChainMatches(error, /row-level security|policy/i));
  });

  it("RLS partitions PassPilot issuance rules and their school-scoped read", {
    skip: process.env.RLS_GUC_ENABLED !== "true",
  }, async () => {
    const [studentA, studentB] = await Promise.all([
      inSchool(schoolA.id, () => createStudent({ schoolId: schoolA.id, firstName: "Rules", lastName: "A", status: "active" })),
      inSchool(schoolB.id, () => createStudent({ schoolId: schoolB.id, firstName: "Rules", lastName: "B", status: "active" })),
    ]);
    await asSystem(() => db.execute(sql`
      INSERT INTO passpilot_destination_policies (school_id, destination, max_concurrent)
      VALUES (${schoolA.id}, 'nurse', 2), (${schoolB.id}, 'nurse', 3)
    `).then(() => undefined));
    await asSystem(() => db.execute(sql`
      INSERT INTO passpilot_pass_limits (school_id, student_id, daily_limit)
      VALUES (${schoolA.id}, ${studentA.id}, 4), (${schoolB.id}, ${studentB.id}, 5)
    `).then(() => undefined));

    const ownRules = await inSchool(schoolA.id, () => getPasspilotRules(schoolA.id));
    assert.deepEqual(ownRules.destinationPolicies.map((policy) => [policy.destination, policy.maxConcurrent]), [["nurse", 2]]);
    assert.deepEqual(ownRules.studentLimits.map((limit) => [limit.studentId, limit.dailyLimit]), [[studentA.id, 4]]);
    const foreignRules = await inSchool(schoolB.id, () => getPasspilotRules(schoolA.id));
    assert.deepEqual([foreignRules.destinationPolicies, foreignRules.studentLimits], [[], []],
      "a request bound to school B cannot read school A's rules even by naming school A");
    await assert.rejects(
      inSchool(schoolA.id, () => db.execute(sql`
        INSERT INTO passpilot_destination_policies (school_id, destination, max_concurrent)
        VALUES (${schoolB.id}, 'office', 1)
      `)),
      (error: unknown) => errorChainMatches(error, /row-level security|policy/i)
    );
  });

  it("RLS partitions Monitored Browser Time rollups and their school-scoped read", {
    skip: process.env.RLS_GUC_ENABLED !== "true",
  }, async () => {
    const [studentA, studentB] = await Promise.all([
      inSchool(schoolA.id, () => createStudent({ schoolId: schoolA.id, firstName: "Usage", lastName: "A", status: "active" })),
      inSchool(schoolB.id, () => createStudent({ schoolId: schoolB.id, firstName: "Usage", lastName: "B", status: "active" })),
    ]);
    const day = "2026-09-14";
    const now = new Date("2026-09-20T12:00:00Z");
    await asSystem(() => db.execute(sql`
      INSERT INTO classpilot_usage_rollups (school_id, usage_date, student_id, domain, classification, seconds, heartbeat_count)
      VALUES (${schoolA.id}, ${day}::date, ${studentA.id}, 'a.example.edu', 'educational', 60, 6),
             (${schoolB.id}, ${day}::date, ${studentB.id}, 'b.example.edu', 'non-educational', 90, 9)
    `).then(() => undefined));
    // Explicit, known-success fixture snapshots; aggregate insertion itself
    // invalidates any prior completion via the compatibility triggers.
    await asSystem(() => db.execute(sql`
      INSERT INTO classpilot_usage_rollup_days (school_id, usage_date, day_start_at, day_end_at, processed_through, is_final)
      VALUES (${schoolA.id}, ${day}::date, '2026-09-14T04:00:00Z', '2026-09-15T04:00:00Z', '2026-09-15T04:00:00Z', true),
             (${schoolB.id}, ${day}::date, '2026-09-14T04:00:00Z', '2026-09-15T04:00:00Z', '2026-09-15T04:00:00Z', true)
    `).then(() => undefined));

    const own = await inSchool(schoolA.id, () => getClasspilotDigitalUsage({ schoolId: schoolA.id, scope: "school", id: null, from: day, to: day, now }));
    assert.deepEqual([own.totals.monitoredBrowserSeconds, own.totals.offTaskSeconds], [60, 0]);
    assert.deepEqual(own.topEducationalDomains, [{ domain: "a.example.edu", seconds: 60 }]);
    const foreign = await inSchool(schoolB.id, () => getClasspilotDigitalUsage({ schoolId: schoolA.id, scope: "school", id: null, from: day, to: day, now }));
    assert.equal(foreign.totals.monitoredBrowserSeconds, 0,
      "a request bound to school B cannot read school A's rollups even by naming school A");
    await assert.rejects(
      inSchool(schoolA.id, () => db.execute(sql`
        INSERT INTO classpilot_usage_rollups (school_id, usage_date, student_id, domain, classification, seconds, heartbeat_count)
        VALUES (${schoolB.id}, ${day}::date, ${studentB.id}, 'x.example.edu', 'educational', 1, 1)
      `)),
      (error: unknown) => errorChainMatches(error, /row-level security|policy/i)
    );
  });

  it("RLS partitions ClassPilot summary delivery and roster snapshot rows by tenant context", {
    skip: process.env.RLS_GUC_ENABLED !== "true",
  }, async () => {
    const sessionA = `${TAG}-summary-session-a`;
    const sessionB = `${TAG}-summary-session-b`;
    await asSystem(() => db.execute(sql`
      INSERT INTO classpilot_session_summary_deliveries (
        school_id, teaching_session_id, recipient_kind, recipient_email
      ) VALUES
        (${schoolA.id}, ${sessionA}, 'teacher', ${`${TAG}-summary-a@example.edu`}),
        (${schoolB.id}, ${sessionB}, 'teacher', ${`${TAG}-summary-b@example.edu`})
    `).then(() => undefined));
    await asSystem(() => db.execute(sql`
      INSERT INTO classpilot_session_students (
        school_id, teaching_session_id, group_id, student_id
      ) VALUES
        (${schoolA.id}, ${sessionA}, ${`${TAG}-summary-group-a`}, ${`${TAG}-summary-student-a`}),
        (${schoolB.id}, ${sessionB}, ${`${TAG}-summary-group-b`}, ${`${TAG}-summary-student-b`})
    `).then(() => undefined));

    const rowsInA = await inSchool(schoolA.id, () => db.execute(sql`
      SELECT school_id, teaching_session_id
      FROM classpilot_session_summary_deliveries
      WHERE teaching_session_id IN (${sessionA}, ${sessionB})
    `));
    const rowsInB = await inSchool(schoolB.id, () => db.execute(sql`
      SELECT school_id, teaching_session_id
      FROM classpilot_session_summary_deliveries
      WHERE teaching_session_id IN (${sessionA}, ${sessionB})
    `));
    const rosterInA = await inSchool(schoolA.id, () => db.execute(sql`
      SELECT school_id, teaching_session_id
      FROM classpilot_session_students
      WHERE teaching_session_id IN (${sessionA}, ${sessionB})
    `));
    const rosterInB = await inSchool(schoolB.id, () => db.execute(sql`
      SELECT school_id, teaching_session_id
      FROM classpilot_session_students
      WHERE teaching_session_id IN (${sessionA}, ${sessionB})
    `));

    assert.deepEqual(rowsInA.rows, [{ school_id: schoolA.id, teaching_session_id: sessionA }]);
    assert.deepEqual(rowsInB.rows, [{ school_id: schoolB.id, teaching_session_id: sessionB }]);
    assert.deepEqual(rosterInA.rows, [{ school_id: schoolA.id, teaching_session_id: sessionA }]);
    assert.deepEqual(rosterInB.rows, [{ school_id: schoolB.id, teaching_session_id: sessionB }]);
  });

  it("getGroupByIdAndSchool: own school yes, other school no", async () => {
    const g = await inSchool(schoolA.id, () =>
      createGroup({ schoolId: schoolA.id, teacherId: teacher.id, name: `${TAG}_grpA` } as any)
    );
    assert.equal((await inSchool(schoolA.id, () => getGroupByIdAndSchool(g.id, schoolA.id)))?.id, g.id);
    assert.equal(await inSchool(schoolB.id, () => getGroupByIdAndSchool(g.id, schoolB.id)), undefined);
  });

  it("createTeachingSession derives school_id from the parent group (RLS WITH CHECK)", async () => {
    const g = await inSchool(schoolA.id, () =>
      createGroup({ schoolId: schoolA.id, teacherId: teacher.id, name: `${TAG}_tsgrp` } as any)
    );
    const ts = await inSchool(schoolA.id, () => createTeachingSession({ groupId: g.id, teacherId: teacher.id }));
    assert.equal(ts.schoolId, schoolA.id);
    assert.notEqual(ts.schoolId, schoolB.id);
  });

  it("createSubgroup derives school_id from the parent group (RLS WITH CHECK)", async () => {
    const g = await inSchool(schoolA.id, () =>
      createGroup({ schoolId: schoolA.id, teacherId: teacher.id, name: `${TAG}_sgGrp` } as any)
    );
    const sg = await inSchool(schoolA.id, () => createSubgroup({ groupId: g.id, name: `${TAG}_sg` } as any));
    assert.equal(sg.schoolId, schoolA.id);
  });

  it("assignTeacherStudent derives school_id from the student (RLS WITH CHECK)", async () => {
    const s = await inSchool(schoolA.id, () =>
      createStudent({
        schoolId: schoolA.id,
        firstName: "AT",
        lastName: "S",
        email: `${TAG}-ats@example.edu`,
        emailLc: `${TAG}-ats@example.edu`,
        status: "active",
      } as any)
    );
    const ts = await inSchool(schoolA.id, () => assignTeacherStudent(teacher.id, s.id));
    assert.equal(ts.schoolId, schoolA.id);
  });

  it("getGroupsByTeacherAndSchool partitions a teacher's groups by school", async () => {
    const groupA = await inSchool(schoolA.id, () =>
      createGroup({ schoolId: schoolA.id, teacherId: teacher.id, name: `${TAG}_grpA2` } as any)
    );
    const groupB = await inSchool(schoolB.id, () =>
      createGroup({ schoolId: schoolB.id, teacherId: teacher.id, name: `${TAG}_grpB` } as any)
    );
    const inA = await inSchool(schoolA.id, () => getGroupsByTeacherAndSchool(teacher.id, schoolA.id));
    const inB = await inSchool(schoolB.id, () => getGroupsByTeacherAndSchool(teacher.id, schoolB.id));
    assert.ok(inA.some((x: any) => x.id === groupA.id));
    assert.ok(inB.some((x: any) => x.id === groupB.id));
    assert.ok(!inA.some((x: any) => x.id === groupB.id));
    assert.ok(inA.every((x: any) => x.schoolId === schoolA.id));
    assert.ok(inB.every((x: any) => x.schoolId === schoolB.id));
    assert.ok(!inA.some((x: any) => x.schoolId === schoolB.id));
  });

  it("eligible-teacher scheduled conflict pickup never crosses tenants", async () => {
    const coTeacher = await createUser({
      email: `${TAG}-coteacher@${TAG}-a.example.edu`,
      firstName: "Co",
      lastName: "Teacher",
    });
    await createMembership({ userId: coTeacher.id, schoolId: schoolB.id, role: "teacher", status: "active" });
    const groupB = await inSchool(schoolB.id, () =>
      createGroup({
        schoolId: schoolB.id,
        teacherId: teacher.id,
        name: `${TAG}_eligibleB`,
        groupType: "admin_class",
        status: "active",
      })
    );
    await inSchool(schoolB.id, () => addGroupTeacher(groupB.id, coTeacher.id, "co-teacher"));
    await inSchool(schoolB.id, () => db.execute(sql`
      INSERT INTO classpilot_scheduled_conflicts
        (school_id, group_id, teacher_id, scheduled_date, block_start_time, block_end_time, status, conflict_payload)
      VALUES (${schoolB.id}, ${groupB.id}, ${teacher.id}, '2026-01-15', '09:00', '09:45', 'coverage_needed', '{}'::jsonb)
    `));

    const inB = await inSchool(schoolB.id, () =>
      listActiveScheduledClassConflictsForEligibleTeacher(schoolB.id, coTeacher.id, "2026-01-15")
    );
    assert.equal(inB.length, 1);
    const [conflictInB] = inB;
    assert.ok(conflictInB);
    assert.equal(conflictInB.groupId, groupB.id);
    assert.equal(conflictInB.teacherId, teacher.id);
    // The scheduled-teacher-only routing query still ignores co-teachers.
    const routed = await inSchool(schoolB.id, () =>
      listActiveScheduledClassConflictsForTeacher(schoolB.id, coTeacher.id, "2026-01-15")
    );
    assert.equal(routed.length, 0);
    // A school-B co-teacher relationship never surfaces anything under school A.
    const crossTenant = await inSchool(schoolA.id, () =>
      listActiveScheduledClassConflictsForEligibleTeacher(schoolA.id, coTeacher.id, "2026-01-15")
    );
    assert.equal(crossTenant.length, 0);
    const crossTenantAnyDate = await inSchool(schoolA.id, () =>
      listActiveScheduledClassConflictsForEligibleTeacher(schoolA.id, coTeacher.id)
    );
    assert.equal(crossTenantAnyDate.length, 0);
  });

  it("getFlightPathById is school-scoped", async () => {
    const fp = await inSchool(schoolA.id, () =>
      createFlightPath({ schoolId: schoolA.id, teacherId: teacher.id, flightPathName: `${TAG}_fp` } as any)
    );
    assert.equal((await inSchool(schoolA.id, () => getFlightPathById(fp.id, schoolA.id)))?.id, fp.id);
    assert.equal(await inSchool(schoolB.id, () => getFlightPathById(fp.id, schoolB.id)), undefined);
  });

  it("getBlockListById is school-scoped", async () => {
    const bl = await inSchool(schoolA.id, () =>
      createBlockList({ schoolId: schoolA.id, teacherId: teacher.id, name: `${TAG}_bl` } as any)
    );
    assert.equal((await inSchool(schoolA.id, () => getBlockListById(bl.id, schoolA.id)))?.id, bl.id);
    assert.equal(await inSchool(schoolB.id, () => getBlockListById(bl.id, schoolB.id)), undefined);
  });

  it("School Library lookups resolve shared and official items only inside their own school", async () => {
    // `teacher` is a member of schools A and B; `peer` and `libraryAdmin` belong to A only.
    const [peer, libraryAdmin] = await Promise.all([
      createUser({ email: `${TAG}-library-peer@${TAG}-a.example.edu`, firstName: "Peer", lastName: "Teacher" }),
      createUser({ email: `${TAG}-library-admin@${TAG}-a.example.edu`, firstName: "Library", lastName: "Admin" }),
    ]);
    await createMembership({ userId: peer.id, schoolId: schoolA.id, role: "teacher", status: "active" });
    await createMembership({ userId: libraryAdmin.id, schoolId: schoolA.id, role: "admin", status: "active" });
    const shared = await inSchool(schoolA.id, () => createFlightPath({
      schoolId: schoolA.id,
      teacherId: teacher.id,
      flightPathName: `${TAG}_library_shared`,
      allowedDomains: ["shared.example.edu"],
      visibility: "school",
      sourceType: "google_classroom",
      sourceCourseId: `${TAG}-course`,
      sourceResourceIds: [`${TAG}-resource`],
      sourceUpdatedAt: new Date(),
    }));
    const privatePath = await inSchool(schoolA.id, () => createFlightPath({
      schoolId: schoolA.id,
      teacherId: teacher.id,
      flightPathName: `${TAG}_library_private`,
      allowedDomains: ["private.example.edu"],
    }));
    const official = await inSchool(schoolA.id, () => createFlightPath({
      schoolId: schoolA.id,
      teacherId: libraryAdmin.id,
      flightPathName: `${TAG}_library_official`,
      allowedDomains: ["official.example.edu"],
      official: true,
    }));

    const library = await inSchool(schoolA.id, () => getLibraryFlightPathsForSchool(schoolA.id, peer.id));
    const libraryIds = library.map((row) => row.flightPath.id);
    assert.ok(libraryIds.includes(shared.id), "a same-school teacher sees a shared Flight Path");
    assert.ok(libraryIds.includes(official.id), "an official Flight Path is listed even while private");
    assert.equal(libraryIds.includes(privatePath.id), false, "a private Flight Path never reaches another teacher");
    assert.equal(library.find((row) => row.flightPath.id === shared.id)?.ownerName, "T Teacher");
    assert.equal((await inSchool(schoolA.id, () => getApplicableFlightPathById(shared.id, schoolA.id, peer.id)))?.id, shared.id);
    assert.equal((await inSchool(schoolA.id, () => getApplicableFlightPathById(official.id, schoolA.id, peer.id)))?.id, official.id);
    assert.equal(await inSchool(schoolA.id, () => getApplicableFlightPathById(privatePath.id, schoolA.id, peer.id)), undefined);
    assert.equal((await inSchool(schoolA.id, () => getApplicableFlightPathById(privatePath.id, schoolA.id, teacher.id)))?.id, privatePath.id);

    // The same teacher acting in school B sees none of school A's library.
    const libraryInB = await inSchool(schoolB.id, () => getLibraryFlightPathsForSchool(schoolB.id, teacher.id));
    assert.equal(libraryInB.some((row) => [shared.id, official.id, privatePath.id].includes(row.flightPath.id)), false);
    assert.equal(await inSchool(schoolB.id, () => getApplicableFlightPathById(shared.id, schoolB.id, teacher.id)), undefined);
    assert.equal(await inSchool(schoolB.id, () => copyFlightPathToTeacher(shared.id, schoolB.id, { actorId: teacher.id, isAdmin: false })), undefined);

    const copied = await inSchool(schoolA.id, () => copyFlightPathToTeacher(shared.id, schoolA.id, { actorId: peer.id, isAdmin: false }));
    assert.ok(copied);
    assert.equal(copied.copy.teacherId, peer.id);
    assert.equal(copied.copy.schoolId, schoolA.id);
    assert.equal(copied.copy.visibility, "private");
    assert.equal(copied.copy.official, false);
    assert.equal(copied.copy.sourceType, null);
    assert.equal(copied.copy.sourceCourseId, null);
    assert.deepEqual(copied.copy.sourceResourceIds, []);
    assert.equal(copied.copy.sourceUpdatedAt, null);
    assert.deepEqual(copied.copy.allowedDomains, ["shared.example.edu"]);
    assert.equal(await inSchool(schoolA.id, () => copyFlightPathToTeacher(privatePath.id, schoolA.id, { actorId: peer.id, isAdmin: false })), undefined);

    const sharedList = await inSchool(schoolA.id, () => createBlockList({
      schoolId: schoolA.id,
      teacherId: teacher.id,
      name: `${TAG}_library_shared_list`,
      blockedDomains: ["games.example.com"],
      visibility: "school",
    }));
    const privateList = await inSchool(schoolA.id, () => createBlockList({
      schoolId: schoolA.id,
      teacherId: teacher.id,
      name: `${TAG}_library_private_list`,
      blockedDomains: ["video.example.com"],
    }));
    const officialList = await inSchool(schoolA.id, () => createBlockList({
      schoolId: schoolA.id,
      teacherId: libraryAdmin.id,
      name: `${TAG}_library_official_list`,
      blockedDomains: ["chat.example.com"],
      official: true,
    }));
    const listIds = (await inSchool(schoolA.id, () => getLibraryBlockListsForSchool(schoolA.id, peer.id))).map((row) => row.blockList.id);
    assert.ok(listIds.includes(sharedList.id) && listIds.includes(officialList.id));
    assert.equal(listIds.includes(privateList.id), false);
    assert.equal((await inSchool(schoolA.id, () => getApplicableBlockListById(officialList.id, schoolA.id, peer.id)))?.id, officialList.id);
    assert.equal(await inSchool(schoolA.id, () => getApplicableBlockListById(privateList.id, schoolA.id, peer.id)), undefined);
    assert.equal(await inSchool(schoolB.id, () => getApplicableBlockListById(sharedList.id, schoolB.id, teacher.id)), undefined);
    const listCopy = await inSchool(schoolA.id, () => copyBlockListToTeacher(sharedList.id, schoolA.id, { actorId: peer.id, isAdmin: false }));
    assert.equal(listCopy?.copy.teacherId, peer.id);
    assert.equal(listCopy?.copy.visibility, "private");
    assert.equal(listCopy?.copy.official, false);
  });

  it("RLS hides another school's School Library rows even when that school is named explicitly", {
    skip: process.env.RLS_GUC_ENABLED !== "true",
  }, async () => {
    const shared = await inSchool(schoolA.id, () => createFlightPath({
      schoolId: schoolA.id,
      teacherId: teacher.id,
      flightPathName: `${TAG}_rls_library_shared`,
      allowedDomains: ["shared.example.edu"],
      visibility: "school",
      official: true,
    }));
    const sharedList = await inSchool(schoolA.id, () => createBlockList({
      schoolId: schoolA.id,
      teacherId: teacher.id,
      name: `${TAG}_rls_library_list`,
      blockedDomains: ["games.example.com"],
      visibility: "school",
    }));
    assert.deepEqual(await inSchool(schoolB.id, () => getLibraryFlightPathsForSchool(schoolA.id, `${TAG}-nobody`)), []);
    assert.deepEqual(await inSchool(schoolB.id, () => getLibraryBlockListsForSchool(schoolA.id, `${TAG}-nobody`)), []);
    assert.equal(await inSchool(schoolB.id, () => getApplicableFlightPathById(shared.id, schoolA.id, teacher.id)), undefined);
    assert.equal(await inSchool(schoolB.id, () => getApplicableBlockListById(sharedList.id, schoolA.id, teacher.id)), undefined);
    assert.equal(
      await inSchool(schoolB.id, () => copyFlightPathToTeacher(shared.id, schoolA.id, { actorId: teacher.id, isAdmin: true })),
      undefined
    );
    await assert.rejects(
      inSchool(schoolB.id, () => setFlightPathVisibility(shared.id, schoolA.id, {
        visibility: "private",
        actor: { actorId: teacher.id, isAdmin: false },
      })),
      (error: unknown) => typeof error === "object" && error !== null && (error as { status?: number }).status === 404
    );
    assert.equal((await inSchool(schoolA.id, () => getFlightPathById(shared.id, schoolA.id)))?.visibility, "school");
  });

  it("precise Flight Path resources travel only with their row inside its school", async () => {
    // Roadmap PR 2: resources live on flight_paths (already RLS-enforced), so
    // they follow exactly the row's tenant scoping; a same-school copy carries
    // them verbatim.
    const resources = [
      { type: "section" as const, hostname: "nasa.gov", includeSubdomains: false as const, pathPrefix: "/solar-system" },
      {
        type: "resource" as const,
        hostname: "youtube.com",
        includeSubdomains: false as const,
        provider: "youtube" as const,
        resourceId: "dQw4w9WgXcQ",
        canonicalUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      },
    ];
    const peer = await createUser({ email: `${TAG}-precise-peer@${TAG}-a.example.edu`, firstName: "Precise", lastName: "Peer" });
    await createMembership({ userId: peer.id, schoolId: schoolA.id, role: "teacher", status: "active" });
    const shared = await inSchool(schoolA.id, () => createFlightPath({
      schoolId: schoolA.id,
      teacherId: teacher.id,
      flightPathName: `${TAG}_precise_shared`,
      allowedDomains: ["khanacademy.org"],
      resources,
      visibility: "school",
    }));
    assert.deepEqual((await inSchool(schoolA.id, () => getFlightPathById(shared.id, schoolA.id)))?.resources, resources);
    assert.equal(await inSchool(schoolB.id, () => getFlightPathById(shared.id, schoolB.id)), undefined);
    assert.equal(await inSchool(schoolB.id, () => getApplicableFlightPathById(shared.id, schoolB.id, teacher.id)), undefined);
    const libraryInB = await inSchool(schoolB.id, () => getLibraryFlightPathsForSchool(schoolB.id, teacher.id));
    assert.equal(libraryInB.some((row) => row.flightPath.id === shared.id), false);
    const copied = await inSchool(schoolA.id, () => copyFlightPathToTeacher(shared.id, schoolA.id, { actorId: peer.id, isAdmin: false }));
    assert.ok(copied);
    assert.notEqual(copied.copy.id, shared.id);
    assert.equal(copied.copy.schoolId, schoolA.id);
    assert.deepEqual(copied.copy.resources, resources, "a copy carries its precise entries verbatim");
    assert.equal(await inSchool(schoolB.id, () => copyFlightPathToTeacher(shared.id, schoolB.id, { actorId: teacher.id, isAdmin: true })), undefined);
  });

  it("RLS hides another school's precise Flight Path resources even when that school is named explicitly", {
    skip: process.env.RLS_GUC_ENABLED !== "true",
  }, async () => {
    const path = await inSchool(schoolA.id, () => createFlightPath({
      schoolId: schoolA.id,
      teacherId: teacher.id,
      flightPathName: `${TAG}_rls_precise`,
      allowedDomains: [],
      resources: [{ type: "section", hostname: "nasa.gov", includeSubdomains: false, pathPrefix: "/solar-system" }],
    }));
    assert.equal(await inSchool(schoolB.id, () => getFlightPathById(path.id, schoolA.id)), undefined);
    const rows: any = await inSchool(schoolB.id, () => db.execute(sql`SELECT resources FROM flight_paths WHERE id = ${path.id}`));
    assert.equal(rows.rows.length, 0, "school B's tenant context reads no row, so no resources");
  });

  it("getGradeById exposes the schoolId handlers gate on", async () => {
    const grade = await inSchool(schoolA.id, () => createGrade({ schoolId: schoolA.id, name: `${TAG}_grade` } as any));
    const fetched = await inSchool(schoolA.id, () => getGradeById(grade.id));
    assert.equal(fetched?.schoolId, schoolA.id);
    assert.notEqual(fetched?.schoolId, schoolB.id);
  });

  it("getDashboardTabs partitions a teacher's tabs by school", async () => {
    await inSchool(schoolA.id, () =>
      createDashboardTab({ teacherId: teacher.id, schoolId: schoolA.id, label: `${TAG}_tabA`, filterType: "all" } as any)
    );
    await inSchool(schoolB.id, () =>
      createDashboardTab({ teacherId: teacher.id, schoolId: schoolB.id, label: `${TAG}_tabB`, filterType: "all" } as any)
    );
    const inA = await inSchool(schoolA.id, () => getDashboardTabs(teacher.id, schoolA.id));
    const inB = await inSchool(schoolB.id, () => getDashboardTabs(teacher.id, schoolB.id));
    assert.ok(inA.every((t: any) => t.schoolId === schoolA.id));
    assert.ok(inB.every((t: any) => t.schoolId === schoolB.id));
    assert.ok(!inA.some((t: any) => t.schoolId === schoolB.id));
  });

  it("a student created in School A carries School A's id, not B's", async () => {
    const s = await inSchool(schoolA.id, () =>
      createStudent({
        schoolId: schoolA.id,
        firstName: "S",
        lastName: "One",
        email: `${TAG}-s1@example.edu`,
        emailLc: `${TAG}-s1@example.edu`,
        status: "active",
      } as any)
    );
    assert.equal(s.schoolId, schoolA.id);
    assert.notEqual(s.schoolId, schoolB.id);
  });

  it("dashboard snapshots return only the active school's requested students", async () => {
    const studentA = await inSchool(schoolA.id, () =>
      createStudent({
        schoolId: schoolA.id,
        firstName: "Snapshot",
        lastName: "Alpha",
        email: `${TAG}-snapshot-a@example.edu`,
        emailLc: `${TAG}-snapshot-a@example.edu`,
        status: "active",
      } as any)
    );
    const studentB = await inSchool(schoolB.id, () =>
      createStudent({
        schoolId: schoolB.id,
        firstName: "Snapshot",
        lastName: "Bravo",
        email: `${TAG}-snapshot-b@example.edu`,
        emailLc: `${TAG}-snapshot-b@example.edu`,
        status: "active",
      } as any)
    );
    const requestedStudentIds = [studentA.id, studentB.id];

    const snapshotA = await inSchool(schoolA.id, () =>
      getClasspilotDashboardSnapshot(schoolA.id, requestedStudentIds, "2026-07-16")
    );
    const snapshotB = await inSchool(schoolB.id, () =>
      getClasspilotDashboardSnapshot(schoolB.id, requestedStudentIds, "2026-07-16")
    );

    assert.deepEqual(snapshotA.map((row) => row.studentId), [studentA.id]);
    assert.deepEqual(snapshotB.map((row) => row.studentId), [studentB.id]);
  });

  it("extension roster lookup requires an exact email match, not fuzzy search", async () => {
    const targetEmail = `${TAG}-target@${TAG}-a.example.edu`;
    const fuzzyOnlyEmail = `${TAG}-fuzzy-${TAG}-target@${TAG}-a.example.edu`;
    await inSchool(schoolA.id, () =>
      createStudent({
        schoolId: schoolA.id,
        firstName: "Fuzzy",
        lastName: "Only",
        email: fuzzyOnlyEmail,
        emailLc: fuzzyOnlyEmail,
        status: "active",
      } as any)
    );

    const fuzzyResults = await inSchool(schoolA.id, () => searchStudents(schoolA.id, { search: targetEmail }));
    assert.ok(fuzzyResults.some((student: any) => student.emailLc === fuzzyOnlyEmail));
    assert.equal(await inSchool(schoolA.id, () => getStudentByEmail(schoolA.id, targetEmail)), undefined);

    const exact = await inSchool(schoolA.id, () =>
      createStudent({
        schoolId: schoolA.id,
        firstName: "Exact",
        lastName: "Match",
        email: targetEmail,
        emailLc: targetEmail,
        status: "active",
      } as any)
    );
    assert.equal((await inSchool(schoolA.id, () => getStudentByEmail(schoolA.id, targetEmail)))?.id, exact.id);
  });

  it("Google OAuth tokens must match the selected school domain, while shared domains are allowed", async () => {
    const googleAdmin = await createUser({ email: `${TAG}-google@${TAG}-a.example.edu`, firstName: "G", lastName: "Admin" } as any);
    await upsertGoogleOAuthToken(googleAdmin.id, {
      refreshToken: `${TAG}-refresh`,
      scope: "openid email https://www.googleapis.com/auth/classroom.courses.readonly",
      connectedEmail: `admin@${TAG}-a.example.edu`,
      connectedDomain: `${TAG}-a.example.edu`,
    });

    assert.equal((await getGoogleOAuthTokenForSchool(googleAdmin.id, schoolA.id))?.userId, googleAdmin.id);
    assert.equal((await getGoogleOAuthTokenForSchool(googleAdmin.id, schoolShared.id))?.userId, googleAdmin.id);
    await assert.rejects(
      () => getGoogleOAuthTokenForSchool(googleAdmin.id, schoolForeign.id),
      (err: any) => err?.code === "GOOGLE_DOMAIN_MISMATCH"
    );
  });

  it("staff memberships require the school's email domain but parent memberships do not", async () => {
    const matchingTeacher = await createUser({ email: `${TAG}-teacher@${TAG}-a.example.edu`, firstName: "T", lastName: "Match" } as any);
    const outsideUser = await createUser({ email: `${TAG}-outside@outside.example.edu`, firstName: "O", lastName: "User" } as any);

    const membership = await createMembership({ userId: matchingTeacher.id, schoolId: schoolA.id, role: "teacher", status: "active" } as any);
    assert.equal(membership.schoolId, schoolA.id);

    await assert.rejects(
      () => createMembership({ userId: outsideUser.id, schoolId: schoolA.id, role: "teacher", status: "active" } as any),
      (err: any) => err?.code === "STAFF_EMAIL_DOMAIN_MISMATCH"
    );

    const parentMembership = await createMembership({ userId: outsideUser.id, schoolId: schoolA.id, role: "parent", status: "active" } as any);
    assert.equal(parentMembership.role, "parent");
  });

  it("homerooms and family groups are school-scoped under tenant context", async () => {
    const homeroomTeacherA = await createUser({
      email: `${TAG}-homeroom-a@${TAG}-a.example.edu`,
      firstName: "Homeroom",
      lastName: "A",
    } as any);
    const homeroomTeacherB = await createUser({
      email: `${TAG}-homeroom-b@${TAG}-a.example.edu`,
      firstName: "Homeroom",
      lastName: "B",
    } as any);
    await createMembership({
      userId: homeroomTeacherA.id,
      schoolId: schoolA.id,
      role: "teacher",
      status: "active",
    } as any);
    await createMembership({
      userId: homeroomTeacherB.id,
      schoolId: schoolB.id,
      role: "teacher",
      status: "active",
    } as any);
    const hrA = await inSchool(schoolA.id, () =>
      createHomeroom({ schoolId: schoolA.id, teacherId: homeroomTeacherA.id, name: `${TAG}_hrA`, grade: "4" } as any)
    );
    await inSchool(schoolB.id, () =>
      createHomeroom({ schoolId: schoolB.id, teacherId: homeroomTeacherB.id, name: `${TAG}_hrB`, grade: "4" } as any)
    );
    const homeroomsA = await inSchool(schoolA.id, () => getHomeroomsBySchool(schoolA.id));
    const homeroomsB = await inSchool(schoolB.id, () => getHomeroomsBySchool(schoolB.id));
    assert.ok(homeroomsA.some((h: any) => h.id === hrA.id));
    assert.ok(!homeroomsB.some((h: any) => h.id === hrA.id));

    const fgA = await inSchool(schoolA.id, () =>
      createFamilyGroup({ schoolId: schoolA.id, carNumber: `${TAG}-car-a`, familyName: "A" } as any)
    );
    await inSchool(schoolB.id, () =>
      createFamilyGroup({ schoolId: schoolB.id, carNumber: `${TAG}-car-b`, familyName: "B" } as any)
    );
    const familiesA = await inSchool(schoolA.id, () => getFamilyGroupsBySchool(schoolA.id));
    const familiesB = await inSchool(schoolB.id, () => getFamilyGroupsBySchool(schoolB.id));
    assert.ok(familiesA.some((g: any) => g.id === fgA.id));
    assert.ok(!familiesB.some((g: any) => g.id === fgA.id));
  });

  it("parent_student links derive school_id and reject mismatched school writes", async () => {
    const parent = await createUser({ email: `${TAG}-parent@outside.example.edu`, firstName: "P", lastName: "Parent" } as any);
    const student = await inSchool(schoolA.id, () =>
      createStudent({
        schoolId: schoolA.id,
        firstName: "Link",
        lastName: "Child",
        email: `${TAG}-link-child@${TAG}-a.example.edu`,
        emailLc: `${TAG}-link-child@${TAG}-a.example.edu`,
        status: "active",
      } as any)
    );

    const link = await inSchool(schoolA.id, () =>
      createParentStudentLink({ parentId: parent.id, studentId: student.id, relationship: "parent", status: "approved" } as any)
    );
    assert.equal(link.schoolId, schoolA.id);

    const links = await inSchool(schoolA.id, () => getParentStudentLinks(parent.id));
    assert.ok(links.some((row: any) => row.id === link.id));
    await assert.rejects(
      () => inSchool(schoolA.id, () =>
        createParentStudentLink({
          parentId: parent.id,
          studentId: student.id,
          schoolId: schoolB.id,
          relationship: "parent",
          status: "approved",
        } as any)
      ),
      (err: any) => err?.code === "STUDENT_SCHOOL_MISMATCH"
    );
  });

  it("legacy messages carry school_id and are school-scoped under RLS", async () => {
    const student = await inSchool(schoolA.id, () =>
      createStudent({
        schoolId: schoolA.id,
        firstName: "Msg",
        lastName: "Student",
        email: `${TAG}-msg-student@${TAG}-a.example.edu`,
        emailLc: `${TAG}-msg-student@${TAG}-a.example.edu`,
        status: "active",
      } as any)
    );
    const studentMsg = await inSchool(schoolA.id, () =>
      createMessage({ fromUserId: null, toStudentId: student.id, message: "hello", isAnnouncement: false } as any)
    );
    const announcement = await inSchool(schoolA.id, () =>
      createMessage({ fromUserId: teacher.id, toStudentId: null, message: "class note", isAnnouncement: true } as any, schoolA.id)
    );

    assert.equal(studentMsg.schoolId, schoolA.id);
    assert.equal(announcement.schoolId, schoolA.id);
    assert.equal((await inSchool(schoolA.id, () => getMessageByIdAndSchool(studentMsg.id, schoolA.id)))?.id, studentMsg.id);
    assert.equal(await inSchool(schoolB.id, () => getMessageByIdAndSchool(studentMsg.id, schoolB.id)), undefined);
    const listed = await inSchool(schoolA.id, () => getMessagesBySchool(schoolA.id));
    assert.ok(listed.some((m: any) => m.id === studentMsg.id));
    assert.equal(await inSchool(schoolA.id, () => deleteMessage(announcement.id)), true);
  });

  it("device target helpers filter to school-owned devices and enforce student-device pairing", async () => {
    const studentA = await inSchool(schoolA.id, () =>
      createStudent({
        schoolId: schoolA.id,
        firstName: "Device",
        lastName: "Owner",
        email: `${TAG}-device-student@${TAG}-a.example.edu`,
        emailLc: `${TAG}-device-student@${TAG}-a.example.edu`,
        status: "active",
      } as any)
    );
    await inSchool(schoolA.id, () =>
      createDevice({ deviceId: `${TAG}-device-a`, schoolId: schoolA.id, classId: "default", deviceName: "A" } as any)
    );
    await inSchool(schoolB.id, () =>
      createDevice({ deviceId: `${TAG}-device-b`, schoolId: schoolB.id, classId: "default", deviceName: "B" } as any)
    );
    await inSchool(schoolA.id, () => linkStudentDevice({ studentId: studentA.id, deviceId: `${TAG}-device-a` }));

    const scoped = await inSchool(schoolA.id, () =>
      scopedDeviceTargets([`${TAG}-device-a`, `${TAG}-device-b`, `${TAG}-missing`], schoolA.id)
    );
    assert.deepEqual(scoped.deviceIds, [`${TAG}-device-a`]);
    assert.equal(scoped.rejectedDeviceCount, 2);
    assert.equal(
      await inSchool(schoolA.id, () => deviceBelongsToSchoolAndStudent(`${TAG}-device-a`, schoolA.id, studentA.id)),
      `${TAG}-device-a`
    );
    assert.equal(
      await inSchool(schoolA.id, () => deviceBelongsToSchoolAndStudent(`${TAG}-device-b`, schoolA.id, studentA.id)),
      undefined
    );
  });

  it("batch active-session lookup excludes other-school and mismatched devices", async () => {
    const studentA = await inSchool(schoolA.id, () => createStudent({
      schoolId: schoolA.id,
      firstName: "Session",
      lastName: "Alpha",
      email: `${TAG}-session-a@${TAG}-a.example.edu`,
      emailLc: `${TAG}-session-a@${TAG}-a.example.edu`,
      status: "active",
    } as any));
    const studentB = await inSchool(schoolB.id, () => createStudent({
      schoolId: schoolB.id,
      firstName: "Session",
      lastName: "Beta",
      email: `${TAG}-session-b@${TAG}-b.example.edu`,
      emailLc: `${TAG}-session-b@${TAG}-b.example.edu`,
      status: "active",
    } as any));
    const corruptStudentA = await inSchool(schoolA.id, () => createStudent({
      schoolId: schoolA.id,
      firstName: "Session",
      lastName: "Mismatch",
      email: `${TAG}-session-mismatch@${TAG}-a.example.edu`,
      emailLc: `${TAG}-session-mismatch@${TAG}-a.example.edu`,
      status: "active",
    } as any));
    const deviceA = `${TAG}-session-device-a`;
    const deviceB = `${TAG}-session-device-b`;
    const mismatchedDeviceB = `${TAG}-session-device-b-mismatch`;
    await inSchool(schoolA.id, () => createDevice({ deviceId: deviceA, schoolId: schoolA.id, classId: "default" } as any));
    await inSchool(schoolB.id, () => createDevice({ deviceId: deviceB, schoolId: schoolB.id, classId: "default" } as any));
    await inSchool(schoolB.id, () => createDevice({ deviceId: mismatchedDeviceB, schoolId: schoolB.id, classId: "default" } as any));
    await inSchool(schoolA.id, () => linkStudentDevice({ studentId: studentA.id, deviceId: deviceA }));
    await inSchool(schoolB.id, () => linkStudentDevice({ studentId: studentB.id, deviceId: deviceB }));
    await inSchool(schoolA.id, () => setActiveStudentForDevice(deviceA, studentA.id));
    await inSchool(schoolB.id, () => setActiveStudentForDevice(deviceB, studentB.id));
    await asSystem(() => db.execute(sql`
      INSERT INTO student_sessions (student_id, device_id, auth_kind, is_active)
      VALUES (${corruptStudentA.id}, ${mismatchedDeviceB}, 'managed_profile', true)
    `).then(() => undefined));

    const requestedIds = [studentA.id, studentB.id, corruptStudentA.id, studentA.id];
    const sessionsA = await inSchool(schoolA.id, () => getActiveSessionsForStudents(schoolA.id, requestedIds));
    const sessionsB = await inSchool(schoolB.id, () => getActiveSessionsForStudents(schoolB.id, requestedIds));
    assert.deepEqual(sessionsA.map((session: any) => session.studentId), [studentA.id]);
    assert.deepEqual(sessionsB.map((session: any) => session.studentId), [studentB.id]);
  });

  it("seat counts and extra-student invoices stay with their school", async () => {
    await asSystem(async () => {
      for (const [school, active] of [[schoolA, 3], [schoolB, 9]] as const) {
        await db.execute(sql`
          INSERT INTO school_seat_invoices (school_id, billing_month, seats_paid, active_students, products, covered_students, extra_students, yearly_cents, include_after_hours)
          VALUES (${school.id}, '2026-11', 1, ${active}, 'PASSPILOT', 1, ${active - 1}, 400, false)
        `);
        await db.execute(sql`
          INSERT INTO school_yearly_orders (school_id, source, products, student_count, after_hours)
          VALUES (${school.id}, 'super_admin', 'PASSPILOT', ${active}, false)
        `);
      }
    });
    try {
      const invoicesA = await inSchool(schoolA.id, () => listSeatInvoices({ schoolId: schoolA.id }));
      assert.deepEqual(invoicesA.map((invoice) => [invoice.schoolId, invoice.extraStudents]), [[schoolA.id, 2]]);
      const seatsA = await inSchool(schoolA.id, () => getSchoolSeats(schoolA.id));
      const seatsB = await inSchool(schoolB.id, () => getSchoolSeats(schoolB.id));
      assert.deepEqual([seatsA?.extrasPrepared, seatsB?.extrasPrepared], [2, 8]);
      const orderA = await inSchool(schoolA.id, () => getYearlyOrder(schoolA.id));
      assert.equal(orderA?.studentCount, 3);
    } finally {
      await asSystem(async () => {
        await db.execute(sql`DELETE FROM school_seat_invoices WHERE school_id IN (${schoolA.id}, ${schoolB.id})`);
        await db.execute(sql`DELETE FROM school_yearly_orders WHERE school_id IN (${schoolA.id}, ${schoolB.id})`);
      });
    }
  });

  it("updateEnrollmentSettings creates missing settings rows for legacy schools", async () => {
    await asSystem(() => db.execute(sql`DELETE FROM settings WHERE school_id = ${schoolB.id}`).then(() => undefined));
    await inSchool(schoolB.id, () => updateEnrollmentSettings(schoolB.id, { autoEnrollStudents: true }));
    const settings = await inSchool(schoolB.id, () => getSettingsForSchool(schoolB.id));
    assert.equal(settings?.autoEnrollStudents, true);
  });
});
