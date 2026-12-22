import { and, asc, count, eq, inArray, isNull, ne, notExists, or, sql } from "drizzle-orm";
import { z } from "zod";
import type db from "../db.js";
import { schools, schoolMemberships, users } from "../schema/core.js";
import { grades, passpilotGradeStudents, teacherGrades } from "../schema/passpilot.js";
import { homerooms, homeroomTeachers } from "../schema/gopilot.js";
import { auditLogs, settings } from "../schema/shared.js";
import { students } from "../schema/students.js";
import { onboardingError, type OnboardingState } from "./onboardingPolicy.js";
import { requireCurrentAdmin, type OnboardingTx } from "./schoolOnboarding.js";
import { lockStaffAssignmentLifecycleSchool } from "./staffAssignmentLifecycleLock.js";
import { createStaffIdentityForSchool, isStaffIdentityError, normalizeStaffName } from "./staffIdentity.js";
import {
  createHomeroomWithPrimaryTeacher, getUserByEmail, staffIdentityEmailLockKey, staffIdentityNameLockKey,
  takePasspilotClassLock, takeStaffIdentityLocks,
} from "./storage.js";

const label = z.string().trim().min(1).max(128).regex(/^[^<>\r\n]+$/);
const classroom = z.object({
  product: z.enum(["PASSPILOT", "GOPILOT"]),
  className: label,
  teacherName: label,
  teacherEmail: z.string().trim().toLowerCase().max(253).email(),
  gradeLevel: z.string().trim().max(32).default(""),
  dismissalTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
}).refine(room => room.product !== "GOPILOT" || !!room.dismissalTime);

type Room = z.infer<typeof classroom>;
type Product = Room["product"];
type Classrooms = Partial<Record<Product, Room & { assignedCount: number }>>;
type Bindings = Partial<Record<Product, { classId: string; teacherId: string }>>;

function gradeMatches(grade: string) {
  return grade ? eq(students.gradeLevel, grade) : or(isNull(students.gradeLevel), eq(students.gradeLevel, ""));
}

async function activeTeacher(tx: OnboardingTx, schoolId: string, room: Room, teacherId: string) {
  const [row] = await tx.select({ id: users.id }).from(schoolMemberships)
    .innerJoin(users, eq(users.id, schoolMemberships.userId))
    .where(and(
      eq(schoolMemberships.schoolId, schoolId), eq(schoolMemberships.userId, teacherId),
      eq(schoolMemberships.role, "teacher"), eq(schoolMemberships.status, "active"),
      eq(users.isSuperAdmin, false), sql`lower(btrim(${users.email}))=${room.teacherEmail}`,
      room.product === "GOPILOT"
        ? sql`coalesce(nullif(btrim(${schoolMemberships.gopilotRole}), ''),'teacher')='teacher'` : undefined,
    )).limit(1);
  return !!row;
}

async function resolveTeacher(tx: OnboardingTx, schoolId: string, adminId: string, room: Room) {
  const database = tx as unknown as typeof db;
  // Lock the shared identity before deciding between a current membership and a new user.
  // Never attach an email that already belongs to an account outside this school.
  await takeStaffIdentityLocks(database, [
    staffIdentityNameLockKey(schoolId, normalizeStaffName(room.teacherName)),
    staffIdentityEmailLockKey(room.teacherEmail),
  ]);
  const existing = await getUserByEmail(room.teacherEmail, database);
  if (existing) {
    if (!await activeTeacher(tx, schoolId, room, existing.id)) {
      onboardingError(409, "Use an active teacher at this school or a new school staff address.");
    }
    return existing.id;
  }
  try {
    const identity = await createStaffIdentityForSchool({
      database, schoolId, role: "teacher", email: room.teacherEmail, displayName: room.teacherName,
      allowGlobalIdentityAttachment: false,
      audit: { userId: adminId, userRole: "admin", source: "onboarding.classroom" },
    });
    return identity.user.id;
  } catch (error) {
    if (isStaffIdentityError(error)) onboardingError(409, "Check the teacher’s school email and staff record.");
    throw error;
  }
}

export async function configureClassroom(s: OnboardingState, tx: OnboardingTx, input: unknown): Promise<void> {
  const parsed = classroom.safeParse(input);
  if (!parsed.success) onboardingError(400, "Check the classroom, school teacher email, grade and dismissal time.");
  const room = parsed.data;
  const { product, gradeLevel, className } = room;
  const { schoolId, adminId } = s;
  if (!schoolId || !adminId || !s.quote.products.includes(product) || s.activated[product]) {
    onboardingError(409, "This product is unavailable for setup.");
  }
  if (!room.teacherEmail.endsWith("@" + s.domain)) onboardingError(400, "Use the school’s staff email domain.");
  if (!await lockStaffAssignmentLifecycleSchool(tx, schoolId)) onboardingError(409, "School is unavailable.");
  await requireCurrentAdmin(s, tx);
  const saved = (s.setup.classrooms || {}) as Classrooms;
  const bindings = (s.setupPrivate?.classrooms || {}) as Bindings;
  const previous = saved[product];
  if (previous || bindings[product]) {
    if (previous && previous.className === className && previous.gradeLevel === gradeLevel &&
        previous.teacherEmail === room.teacherEmail && previous.teacherName === room.teacherName &&
        previous.dismissalTime === room.dismissalTime && await classroomReady(s, tx, product)) return;
    onboardingError(409, "This classroom already exists. Review the saved classroom and its roster.");
  }
  const pass = product === "PASSPILOT";
  if (pass) {
    await takePasspilotClassLock(tx, schoolId);
    const [source] = await tx.select({ source: settings.passpilotClassSource }).from(settings)
      .where(eq(settings.schoolId, schoolId)).for("update");
    if (source?.source !== "legacy_grades") onboardingError(409, "Use the school’s configured class source.");
  } else {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"gopilot:homerooms:" + schoolId}, 0::bigint))`);
  }
  const [collision] = await tx.select({ id: students.id }).from(students)
    .where(and(eq(students.schoolId, schoolId), eq(students.emailLc, room.teacherEmail))).limit(1);
  if (collision) onboardingError(409, "Choose a staff email distinct from student email addresses.");
  // Check both the compatibility projection and the multi-class membership table.
  const eligible = and(eq(students.schoolId, schoolId), eq(students.status, "active"), gradeMatches(gradeLevel),
    pass ? and(isNull(students.gradeId), notExists(tx.select({ id: passpilotGradeStudents.id })
      .from(passpilotGradeStudents).where(and(eq(passpilotGradeStudents.schoolId, schoolId),
        eq(passpilotGradeStudents.studentId, students.id))))) : isNull(students.homeroomId));
  const roster = await tx.select({ id: students.id }).from(students)
    .where(eligible).orderBy(asc(students.id)).for("update");
  if (!roster.length) onboardingError(409, "Choose a grade with unassigned active students.");
  const teacherId = await resolveTeacher(tx, schoolId, adminId, room);
  let classId: string;
  if (pass) {
    const [grade] = await tx.insert(grades).values({ schoolId, name: className }).returning({ id: grades.id });
    classId = grade!.id;
    await tx.insert(teacherGrades).values({ teacherId, gradeId: classId });
  } else {
    const homeroom = await createHomeroomWithPrimaryTeacher({
      schoolId, name: className, grade: gradeLevel || "Ungraded", teacherId,
    }, tx as unknown as typeof db);
    classId = homeroom.id;
    await tx.update(schools).set({ dismissalTime: room.dismissalTime, updatedAt: new Date() })
      .where(eq(schools.id, schoolId));
  }
  for (let i = 0; i < roster.length; i += 500) {
    const ids = roster.slice(i, i + 500).map(row => row.id);
    const changed = await tx.update(students).set({
      ...(pass ? { gradeId: classId } : { homeroomId: classId }), updatedAt: new Date(),
    }).where(and(eligible, inArray(students.id, ids)));
    if (changed.rowCount !== ids.length) onboardingError(409, "The roster changed. Try again.");
    if (pass) await tx.insert(passpilotGradeStudents)
      .values(ids.map(studentId => ({ schoolId, gradeId: classId, studentId })));
  }
  s.setup.classrooms = { ...saved, [product]: { ...room, assignedCount: roster.length } };
  s.setupPrivate = { ...s.setupPrivate, classrooms: { ...bindings, [product]: { classId, teacherId } } };
  await tx.insert(auditLogs).values({
    schoolId, userId: adminId, action: "onboarding.classroom_configured",
    entityType: pass ? "grade" : "homeroom", entityId: classId, metadata: { product, assignedCount: roster.length },
  });
}

export async function classroomReady(s: OnboardingState, tx: OnboardingTx, product: Product): Promise<boolean> {
  const { schoolId } = s;
  const room = (s.setup.classrooms as Classrooms | undefined)?.[product];
  const binding = (s.setupPrivate?.classrooms as Bindings | undefined)?.[product];
  if (!schoolId || !s.verified || !s.emailVerified || s.decision !== "approved" ||
      !s.quote.products.includes(product) || !binding || !room || room.product !== product ||
      !room.assignedCount || !room.teacherEmail.endsWith("@" + s.domain)) return false;
  const { teacherId, classId } = binding;
  if (!await activeTeacher(tx, schoolId, room, teacherId)) return false;
  const eligible = and(eq(students.schoolId, schoolId), eq(students.status, "active"), gradeMatches(room.gradeLevel));
  if (product === "PASSPILOT") {
    const [row] = await tx.select({ total: count() }).from(grades)
      .innerJoin(settings, eq(settings.schoolId, grades.schoolId))
      .innerJoin(teacherGrades, eq(teacherGrades.gradeId, grades.id))
      .innerJoin(passpilotGradeStudents, and(eq(passpilotGradeStudents.gradeId, grades.id),
        eq(passpilotGradeStudents.schoolId, grades.schoolId)))
      .innerJoin(students, eq(students.id, passpilotGradeStudents.studentId))
      .where(and(eq(grades.schoolId, schoolId), eq(grades.id, classId), eq(grades.name, room.className),
        ne(grades.migrationState, "history_only"), eq(settings.passpilotClassSource, "legacy_grades"),
        eq(teacherGrades.teacherId, teacherId), eq(students.gradeId, classId), eligible));
    return row?.total === room.assignedCount;
  }
  if (!room.dismissalTime) return false;
  const [row] = await tx.select({ total: count() }).from(homerooms)
    .innerJoin(schools, eq(schools.id, homerooms.schoolId))
    .innerJoin(homeroomTeachers, and(eq(homeroomTeachers.homeroomId, homerooms.id),
      eq(homeroomTeachers.schoolId, homerooms.schoolId)))
    .innerJoin(students, eq(students.homeroomId, homerooms.id))
    .where(and(eq(homerooms.schoolId, schoolId), eq(homerooms.id, classId),
      eq(homerooms.name, room.className), eq(homerooms.grade, room.gradeLevel || "Ungraded"),
      eq(homerooms.teacherId, teacherId), eq(homeroomTeachers.teacherId, teacherId),
      eq(homeroomTeachers.role, "primary"), eq(schools.dismissalTime, room.dismissalTime), eligible));
  return row?.total === room.assignedCount;
}
