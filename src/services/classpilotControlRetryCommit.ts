import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { db } from "../db.js";
import {
  classpilotCommands, classpilotCommandTargets, classpilotStudentControlStates, devices, studentSessions,
  type ClasspilotCommand, type ClasspilotCommandTarget, type InsertClasspilotCommandTarget,
} from "../schema/classpilot.js";
import { schoolMemberships } from "../schema/core.js";
import { currentStudentSessionAuthorityPredicate } from "./classpilotStudentSessionAuthority.js";
import { assertControlRetryCurrent, staleControlRetry } from "./classpilotControlRetry.js";

// Called inside canonical command creation after sorted student locks and
// before the parent lock, in the same order as session transfer and heartbeat.
export async function lockControlRetryBindings(database: typeof db, schoolId: string, actorId: string,
  targets: InsertClasspilotCommandTarget[]) {
  if (!targets.length || targets.some(row => row.schoolId !== schoolId || row.status !== "requested"
    || !row.deviceId || !row.studentSessionId)) throw staleControlRetry();
  const [staff] = await database.select({ id: schoolMemberships.id }).from(schoolMemberships)
    .where(and(eq(schoolMemberships.schoolId, schoolId), eq(schoolMemberships.userId, actorId),
      eq(schoolMemberships.status, "active"), inArray(schoolMemberships.role, ["teacher", "admin", "school_admin"])))
    .limit(1).for("share");
  if (!staff) throw staleControlRetry();
  const boundDevices = await database.select({ id: devices.deviceId }).from(devices)
    .where(and(eq(devices.schoolId, schoolId), inArray(devices.deviceId, targets.map(row => row.deviceId!))))
    .orderBy(devices.deviceId).for("share");
  if (boundDevices.length !== targets.length) throw staleControlRetry();
  const bindings = await database.select({ studentId: studentSessions.studentId, id: studentSessions.id,
    deviceId: studentSessions.deviceId }).from(studentSessions)
    .innerJoin(devices, and(eq(devices.deviceId, studentSessions.deviceId), eq(devices.schoolId, schoolId)))
    .where(and(inArray(studentSessions.id, targets.map(row => row.studentSessionId!)), currentStudentSessionAuthorityPredicate()))
    .orderBy(studentSessions.studentId, studentSessions.id).for("share", { of: studentSessions });
  const byStudent = new Map(bindings.map(row => [row.studentId, row]));
  if (targets.some(row => byStudent.get(row.studentId)?.id !== row.studentSessionId
    || byStudent.get(row.studentId)?.deviceId !== row.deviceId)) throw staleControlRetry();
}

// The caller has checked current class ownership, frozen roster, revision,
// actor, entitlement and binding in this transaction. Lock mutable rows only,
// never the shared command header (the ACK path locks targets first).
export async function commitControlRetry(database: typeof db, sourceId: string, command: ClasspilotCommand,
  targets: ClasspilotCommandTarget[], contextRevision?: string) {
  const ids = targets.map(target => target.studentId);
  const [source] = await database.select().from(classpilotCommands).where(and(
    eq(classpilotCommands.id, sourceId), eq(classpilotCommands.schoolId, command.schoolId),
    eq(classpilotCommands.teacherId, command.teacherId),
    command.teachingSessionId ? eq(classpilotCommands.teachingSessionId, command.teachingSessionId) : isNull(classpilotCommands.teachingSessionId),
    command.supervisionContextId ? eq(classpilotCommands.supervisionContextId, command.supervisionContextId) : isNull(classpilotCommands.supervisionContextId),
  )).limit(1);
  if (!source || !ids.length) throw staleControlRetry();
  const states = await database.select().from(classpilotStudentControlStates).where(and(
    eq(classpilotStudentControlStates.schoolId, command.schoolId), inArray(classpilotStudentControlStates.studentId, ids),
    eq(classpilotStudentControlStates.sourceCommandId, source.id),
  )).orderBy(classpilotStudentControlStates.studentId).for("update");
  const originals = await database.select().from(classpilotCommandTargets).where(and(
    eq(classpilotCommandTargets.schoolId, command.schoolId), eq(classpilotCommandTargets.commandId, source.id),
    inArray(classpilotCommandTargets.studentId, ids),
  )).orderBy(classpilotCommandTargets.studentId).for("update");
  const clock = await database.execute<{ now_ms: string }>(sql`SELECT extract(epoch FROM clock_timestamp()) * 1000 AS now_ms`);
  const now = Number(clock.rows[0]?.now_ms);
  assertControlRetryCurrent(source, originals, command, targets, states, contextRevision, now);

  // Keep the exact saved snapshot, boundaries and expirations. Advance only
  // its receipt and revision. A concurrent retry now sees a different source.
  const advanced = await database.update(classpilotStudentControlStates).set({
    sourceCommandId: command.id, revision: sql`${classpilotStudentControlStates.revision} + 1`,
    enforcementHealth: "pending", appliedRevision: null, lastOutcome: null, lastError: null,
    lastAcknowledgedAt: null, updatedAt: new Date(now),
  }).where(and(eq(classpilotStudentControlStates.schoolId, command.schoolId),
    eq(classpilotStudentControlStates.sourceCommandId, source.id),
    inArray(classpilotStudentControlStates.id, states.map(state => state.id)))).returning();
  if (advanced.length !== targets.length) throw staleControlRetry();
  await database.update(classpilotCommandTargets).set({
    result: sql`jsonb_set(${classpilotCommandTargets.result}, '{controlRetryV1,retriedBy}', to_jsonb(${command.id}::text))`,
    updatedAt: new Date(now),
  }).where(and(eq(classpilotCommandTargets.schoolId, command.schoolId), eq(classpilotCommandTargets.commandId, source.id),
    inArray(classpilotCommandTargets.id, originals.map(target => target.id))));
  return advanced;
}
