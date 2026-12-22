import { Router, type Request, type Response, type RequestHandler } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireSchoolContext } from "../../middleware/requireSchoolContext.js";
import { requireRole } from "../../middleware/requireRole.js";
import { requireClasspilotEntitlement } from "../../middleware/requireClasspilotEntitlement.js";
import {
  getActiveClasspilotClassroomStates,
  getActiveClassOwnersForStudents,
  getActiveSessionsForStudents,
  getActiveSupervisionForStudents,
  getGroupByIdAndSchool,
  getClasspilotSessionStudentRoster,
  isAuthorizedClasspilotSessionStaff,
  getRecentClasspilotCommands,
  getSubgroupByIdAndSchool,
  getSubgroupMembers,
  getTeachingSessionByIdAndSchool,
} from "../../services/storage.js";
import {
  commandSummary,
  executeClasspilotCommand,
  normalizeStudentIds,
  resultMessage,
  type ResolvedClasspilotCommandTarget,
} from "../../services/classpilotCommandDispatcher.js";
import { publicClasspilotCommand } from "../../services/classpilotCommandPublic.js";
import { controlRetryEligible, controlRetryInput, parseControlRetryRequest, staleControlRetry } from "../../services/classpilotControlRetry.js";
import { withToolsStaff } from "../../services/classpilotToolsAuthority.js";
import { assertExactFocusTargetScope, type ClasspilotExactTabTarget } from "../../services/classpilotFocus.js";
import { validateClasspilotCommandPayload } from "../../services/classpilotCommandValidation.js";
import { requestHasAnySchoolRole } from "../../services/schoolAuthorization.js";
import {
  classpilotRealtimeFresh,
  readClasspilotRealtimeStatusBatch,
} from "../../services/classpilotRealtimeStatus.js";
import { isClasspilotCapabilityActive } from "../../services/classpilotProtocol.js";
import { classpilotCurrentPageSignedOutSkipReason } from "../../services/classpilotCurrentPage.js";
import { classpilotCommandDeliveryPolicy } from "../../services/classpilotCommandDelivery.js";
import { requireClasspilotFullMonitoring } from "../../services/classpilotMonitoringPolicy.js";
import { requireScheduledClassroomContext, parseClasspilotActivityAuthority, requireScheduledClassroomRequestRevision } from "../../services/classpilotActivityAuthority.js";
import { resolveCoverageCommandTargets } from "./coverage.js";
import { getScheduledClassroomTransientState } from "../../services/classpilotScheduledClassroomTools.js";
import { and, desc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { db } from "../../db.js";
import { classpilotClassroomStates, classpilotCommands, classpilotCommandTargets } from "../../schema/classpilot.js";
import { parseAutomaticFlightPathStopOption } from "../../services/classpilotAutomaticFlightPathCommand.js";
import { classpilotTeachingSessionIsCurrent } from "../../services/classpilotTeachingSessionWindow.js";
import { previewClassroomFocusReview } from "../../services/classpilotClassroomFocusReview.js";
import { previewStudentClassroomAccess } from "../../services/classpilotStudentClassroomAccess.js";

const router = Router();

const requireCommandsMonitoring: RequestHandler = async (req, res, next) => {
  try {
    // A school-hours boundary must never prevent authorized removal of an
    // existing automatic restriction. Every other action/read keeps its gate.
    if (req.method === "POST" && req.path === "/commands" && parseAutomaticFlightPathStopOption(req.body)) {
      next();
      return;
    }
    await requireClasspilotFullMonitoring(req, res, next);
  } catch (error) { next(error); }
};

const auth = [
  authenticate,
  requireSchoolContext,
  requireClasspilotEntitlement,
  requireCommandsMonitoring,
  requireRole("admin", "school_admin", "office_staff", "teacher"),
] as const;

type ClassroomTargetScope = "class" | "subgroup" | "students";

const LATE_SIGN_IN_PERSISTENT_COMMANDS = new Set([
  "lock-screen",
  "unlock-screen",
  "apply-flight-path",
  "remove-flight-path",
  "apply-block-list",
  "remove-block-list",
]);

function normalizeTargetScope(value: unknown): ClassroomTargetScope | null {
  if (value === "class" || value === "subgroup" || value === "students") return value;
  return null;
}

export async function resolveTargets(req: Request, res: Response, body: any): Promise<ResolvedClasspilotCommandTarget[]> {
  const schoolId = res.locals.schoolId as string;
  const userId = req.authUser!.id;
  if (body.supervisionContextId) {
    const authority = parseClasspilotActivityAuthority(body);
    if (!authority?.supervisionContextId) throw Object.assign(new Error("Exactly one classroom authority is required"), { status: 400 });
    await requireScheduledClassroomContext({ schoolId, supervisionContextId: authority.supervisionContextId, actorId: userId,
      contextAuthorityRevision: requireScheduledClassroomRequestRevision(req.get("X-ClassPilot-Context-Authority-Revision")) });
    return resolveCoverageCommandTargets(schoolId, authority.supervisionContextId, {
      ...body, targetScope: body.targetScope === "class" ? "context" : body.targetScope,
    }, { requireClassroomCapability: true });
  }
  const teachingSessionId = String(body.teachingSessionId || "").trim();
  if (!teachingSessionId) throw Object.assign(new Error("teachingSessionId is required"), { status: 400 });

  const session = await getTeachingSessionByIdAndSchool(teachingSessionId, schoolId);
  if (!session || session.endTime) throw Object.assign(new Error("Active class session not found"), { status: 404 });
  if ((session as any).sessionMode && (session as any).sessionMode !== "live") {
    throw Object.assign(new Error("This scheduled reporting block is not a live class session"), { status: 403 });
  }
  if (!(await isAuthorizedClasspilotSessionStaff(schoolId, teachingSessionId, userId))) {
    throw Object.assign(new Error("Active class session not found"), { status: 404 });
  }
  const commandCurrentAt = new Date();
  if (!classpilotTeachingSessionIsCurrent(session, commandCurrentAt)) {
    throw Object.assign(new Error("This class has ended or is not active yet. Refresh the dashboard."), {
      status: 409,
      code: "COMMAND_SESSION_STALE",
    });
  }

  const group = await getGroupByIdAndSchool(session.groupId, schoolId);
  if (!group) throw Object.assign(new Error("Active class group not found"), { status: 404 });

  const scope = normalizeTargetScope(body.targetScope);
  if (!scope) throw Object.assign(new Error("targetScope must be class, subgroup, or students"), { status: 400 });

  const classRows = await getClasspilotSessionStudentRoster(schoolId, teachingSessionId);
  const classStudentIds = new Set(classRows.map((row) => row.studentId));
  if (classRows.length === 0 && !body.stopAutomaticFlightPath) {
    throw Object.assign(new Error("The active class has no students"), { status: 400 });
  }

  let selectedRows = classRows;
  if (scope === "students") {
    const targetStudentIds = normalizeStudentIds(body.targetStudentIds);
    if (targetStudentIds.length === 0) {
      throw Object.assign(new Error("targetStudentIds is required when targetScope is students"), { status: 400 });
    }
    const outsideClass = targetStudentIds.filter((id) => !classStudentIds.has(id));
    if (outsideClass.length > 0) {
      throw Object.assign(new Error("One or more selected students are outside the active class"), { status: 400 });
    }
    const targetSet = new Set(targetStudentIds);
    selectedRows = classRows.filter((row) => targetSet.has(row.studentId));
  }

  if (scope === "subgroup") {
    const subgroupId = String(body.subgroupId || "").trim();
    if (!subgroupId) throw Object.assign(new Error("subgroupId is required when targetScope is subgroup"), { status: 400 });
    const subgroup = await getSubgroupByIdAndSchool(subgroupId, schoolId);
    if (!subgroup || subgroup.groupId !== group.id) {
      throw Object.assign(new Error("Subgroup is not part of the active class"), { status: 400 });
    }
    const members = await getSubgroupMembers(subgroupId);
    const memberIds = new Set(members.map((member) => member.studentId));
    selectedRows = classRows.filter((row) => memberIds.has(row.studentId));
    if (selectedRows.length === 0) {
      throw Object.assign(new Error("The selected subgroup has no students"), { status: 400 });
    }
  }

  const commandType = String(body.commandType || "").trim();
  const serverAuthoritativeSignOut = String(body.commandType || "").trim() === "student-sign-out";
  const currentPageWaypoint = commandType === "lock-screen"
    && String(body.commandPayload?.url || "").trim() === "CURRENT_URL";
  const lateSignInGateActive = isClasspilotCapabilityActive(
    "lateSignInRestrictionSsoV1",
    { schoolId }
  );
  const lateSignInAuthoringAllowed = lateSignInGateActive
    && LATE_SIGN_IN_PERSISTENT_COMMANDS.has(commandType)
    && !currentPageWaypoint;
  const resolved: ResolvedClasspilotCommandTarget[] = [];
  const selectedStudentIds = selectedRows.map((row) => row.studentId);
  // These queries intentionally run sequentially. Under RLS they share the
  // request-scoped client, and without RLS this avoids tripling pool demand
  // when many teachers issue commands at the same time.
  const activeCoverage = await getActiveSupervisionForStudents(schoolId, selectedStudentIds);
  const activeClassOwners = await getActiveClassOwnersForStudents(schoolId, selectedStudentIds, undefined, commandCurrentAt);
  const activeStudentSessions = await getActiveSessionsForStudents(schoolId, selectedStudentIds);
  const coverageByStudent = new Map(activeCoverage.map((entry) => [entry.studentId, entry.context]));
  const classOwnerByStudent = new Map(activeClassOwners.map((owner) => [owner.studentId, owner]));
  const studentSessionByStudent = new Map(activeStudentSessions.map((session) => [session.studentId, session]));
  const realtime = serverAuthoritativeSignOut
    ? new Map()
    : await readClasspilotRealtimeStatusBatch(
        schoolId,
        activeStudentSessions.map((session) => ({
          studentId: session.studentId,
          studentSessionId: session.id,
          deviceId: session.deviceId,
        }))
      );
  for (const row of selectedRows) {
    const coverage = coverageByStudent.get(row.studentId);
    const studentName = row.student
      ? [row.student.firstName, row.student.lastName].filter(Boolean).join(" ") || row.student.email || row.studentId
      : row.studentNameSnapshot || row.studentId;
    if (coverage) {
      resolved.push({
        studentId: row.studentId,
        studentName,
        studentSessionId: null,
        deviceId: null,
        available: false,
        stateAuthorized: false,
        unavailableReason: `Student is assigned to ${coverage.name}`,
      });
      continue;
    }
    const classOwner = classOwnerByStudent.get(row.studentId);
    if (classOwner && classOwner.session.id !== teachingSessionId) {
      resolved.push({
        studentId: row.studentId,
        studentName,
        studentSessionId: null,
        deviceId: null,
        available: false,
        stateAuthorized: false,
        unavailableReason: `Student is active in ${classOwner.groupName}`,
      });
      continue;
    }
    const studentSession = studentSessionByStudent.get(row.studentId);
    const realtimeRead = realtime.get(row.studentId);
    const realtimeSnapshot = realtimeRead?.status === "hit" ? realtimeRead.snapshot : null;
    const deviceReachable = !!studentSession
      && !!realtimeSnapshot
      && classpilotRealtimeFresh(realtimeSnapshot);
    // Sign-out is authoritative on the authenticated server session. A stale
    // heartbeat makes device delivery uncertain, but it must not preserve a
    // still-active session that the teacher explicitly selected for sign-out.
    const available = serverAuthoritativeSignOut ? !!studentSession : deviceReachable;
    const explicitlySignedOut = !studentSession;
    const deferredAuthorized = explicitlySignedOut && lateSignInAuthoringAllowed;
    resolved.push({
      studentId: row.studentId,
      studentName,
      studentSessionId: available ? studentSession!.id : null,
      deviceId: available ? studentSession!.deviceId : null,
      available,
      // Late-sign-in gating governs persistent desired-state changes. Preserve
      // the established authority of non-persistent commands (notably durable
      // teacher messages) even when their device delivery is currently
      // unavailable; their own delivery policy decides whether anything is
      // queued. Persistent controls remain fail-closed unless the exact device
      // is reachable or the signed-out target passed the school-scoped gate.
      stateAuthorized: available
        || commandType === "stop-focus"
        || classpilotCommandDeliveryPolicy(commandType) !== "persistent_control"
        || deferredAuthorized,
      lateSignInEligible: deferredAuthorized,
      unavailableReason: available
        ? undefined
        : serverAuthoritativeSignOut
          ? "Student has no active extension session"
          : explicitlySignedOut
            ? currentPageWaypoint
              ? classpilotCurrentPageSignedOutSkipReason({
                  currentPageRequested: currentPageWaypoint,
                  explicitlySignedOut,
                })
              : deferredAuthorized
                ? "Restriction will apply after sign-in"
                : "Student is not signed in to the extension"
            : "Student signal is unavailable; restriction was not changed",
    });
  }
  return resolved;
}

router.post("/commands/classroom-access/preview", ...auth, async (req, res, next) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    if (!requestHasAnySchoolRole(req, res, ["admin", "school_admin", "teacher"])) return res.status(403).json({ error: "Teacher or admin access required" });
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) return res.status(400).json({ error: "Review exact Classroom recipients." });
    const authority = parseClasspilotActivityAuthority(body);
    const ids = normalizeStudentIds(body.targetStudentIds);
    if (!authority || !["focus", "flight-path"].includes(body.mode) || body.targetScope !== "students"
      || !Array.isArray(body.targetStudentIds) || !ids.length || ids.length !== body.targetStudentIds.length
      || Object.keys(body).some(key => !["mode", "teachingSessionId", "supervisionContextId", "targetScope", "targetStudentIds", "flightPathId", "expectedFlightPathUpdatedAt"].includes(key)))
      return res.status(400).json({ error: "Review a nonempty exact student selection.", code: "STUDENT_CLASSROOM_ACCESS_REVIEW_INVALID" });
    if (body.mode === "focus" && (body.flightPathId !== undefined || body.expectedFlightPathUpdatedAt !== undefined)
      || body.mode === "flight-path" && (typeof body.flightPathId !== "string" || !body.flightPathId.trim() || body.flightPathId.length > 128
        || typeof body.expectedFlightPathUpdatedAt !== "string" || body.expectedFlightPathUpdatedAt.length > 128 || !Number.isFinite(Date.parse(body.expectedFlightPathUpdatedAt))))
      return res.status(400).json({ error: "Review the exact saved Flight Path version.", code: "STUDENT_CLASSROOM_ACCESS_REVIEW_INVALID" });
    const targets = await resolveTargets(req, res, { ...body, commandType: body.mode === "focus" ? "lock-screen" : "apply-flight-path",
      commandPayload: body.mode === "focus" ? { url: "https://classroom.google.com/" } : { flightPathId: body.flightPathId } });
    if (targets.length !== ids.length || targets.some(target => target.stateAuthorized === false))
      return res.status(409).json({ error: "Student ownership or availability changed. Review again.", code: "STUDENT_CLASSROOM_ACCESS_REVIEW_STALE" });
    return res.json(await previewStudentClassroomAccess({ schoolId: res.locals.schoolId!, actorId: req.authUser!.id,
      authority: authority.supervisionContextId ? { ...authority, contextAuthorityRevision: requireScheduledClassroomRequestRevision(req.get("X-ClassPilot-Context-Authority-Revision")) } : authority,
      mode: body.mode, targetStudentIds: ids, flightPathId: body.flightPathId, expectedFlightPathUpdatedAt: body.expectedFlightPathUpdatedAt }));
  } catch (error) { next(error); }
});

router.post("/commands/classroom-focus/preview", ...auth, async (req, res, next) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    if (!requestHasAnySchoolRole(req, res, ["admin", "school_admin", "teacher"])) return res.status(403).json({ error: "Teacher or admin access required" });
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body))
      return res.status(400).json({ error: "A Classroom Focus review request is required.", code: "CLASSROOM_FOCUS_REVIEW_INVALID" });
    const authority = parseClasspilotActivityAuthority(req.body);
    const ids = normalizeStudentIds(req.body.targetStudentIds);
    if (!authority || req.body.targetScope !== "students" || !Array.isArray(req.body.targetStudentIds)
      || ids.length === 0 || ids.length !== req.body.targetStudentIds.length
      || Object.keys(req.body).some(key => !["teachingSessionId", "supervisionContextId", "targetScope", "targetStudentIds", "courseId"].includes(key))
      || req.body.courseId !== undefined && (typeof req.body.courseId !== "string" || !req.body.courseId.trim()))
      return res.status(400).json({ error: "Review an exact nonempty student selection and a valid course.", code: "CLASSROOM_FOCUS_REVIEW_INVALID" });
    const targets = await resolveTargets(req, res, { ...req.body, commandType: "lock-screen", commandPayload: { url: "https://classroom.google.com/" } });
    if (targets.length !== ids.length || targets.some(target => target.stateAuthorized === false))
      return res.status(409).json({ error: "The selected students or their classroom ownership changed. Review them again.", code: "CLASSROOM_FOCUS_REVIEW_STALE" });
    const preview = await previewClassroomFocusReview({ schoolId: res.locals.schoolId!, actorId: req.authUser!.id,
      authority: authority.supervisionContextId ? { ...authority,
        contextAuthorityRevision: requireScheduledClassroomRequestRevision(req.get("X-ClassPilot-Context-Authority-Revision")) } : authority,
      targetStudentIds: ids, courseId: req.body.courseId });
    return res.json(preview);
  } catch (error) { next(error); }
});

router.post("/commands", ...auth, async (req, res, next) => {
  try {
    if (!requestHasAnySchoolRole(req, res, ["admin", "school_admin", "teacher"])) {
      return res.status(403).json({ error: "Teacher or admin access required" });
    }

    const schoolId = res.locals.schoolId!;
    const teacherId = req.authUser!.id;
    const commandType = String(req.body.commandType || "").trim();
    const teachingSessionId = String(req.body.teachingSessionId || "").trim();
    const supervisionContextId = String(req.body.supervisionContextId || "").trim();
    if (!parseClasspilotActivityAuthority(req.body)) return res.status(400).json({ error: "Exactly one classroom authority is required" });
    const stopAutomaticFlightPath = parseAutomaticFlightPathStopOption(req.body);
    const pollAction = commandType === "poll"
      ? String(req.body.commandPayload?.action || "start").trim()
      : "";
    const isPollClose = (commandType === "poll" && pollAction === "close")
      || (commandType === "attention-mode" && req.body.commandPayload?.active === false)
      || (["timer", "lesson-activity"].includes(commandType) && ["stop", "pause", "resume", "extend", "update", "end"].includes(req.body.commandPayload?.action));
    // Closing a poll always derives its target set from the immutable poll
    // start command. Ignore mutable Dashboard selection fields at this boundary
    // while still using the class resolver for staff/session authorization.
    const targetScope = isPollClose ? "class" : normalizeTargetScope(req.body.targetScope);
    if (!targetScope) return res.status(400).json({ error: "targetScope must be class, subgroup, or students" });
    if (commandType === "activate-tab" || commandType === "focus-tab") {
      const payload = validateClasspilotCommandPayload(commandType, req.body.commandPayload);
      assertExactFocusTargetScope(commandType, targetScope, req.body.targetStudentIds,
        payload.tabTargets as ClasspilotExactTabTarget[]);
    }
    if (commandType === "student-sign-out" && targetScope !== "students") {
      return res.status(400).json({ error: "student-sign-out requires explicit targetStudentIds" });
    }

    const targets = await resolveTargets(
      req,
      res,
      isPollClose ? { ...req.body, targetScope: "class" } : req.body
    );
    const result = await executeClasspilotCommand({
      schoolId,
      actorId: teacherId,
      teachingSessionId: teachingSessionId || null,
      supervisionContextId: supervisionContextId || null,
      contextAuthorityRevision: supervisionContextId ? requireScheduledClassroomRequestRevision(req.get("X-ClassPilot-Context-Authority-Revision")) : undefined,
      targetScope: supervisionContextId && targetScope === "class" ? "context" : targetScope,
      subgroupId: req.body.subgroupId || null,
      commandType,
      rawCommandPayload: req.body.commandPayload || {},
      targets,
      persistClassroomState: true,
      stopAutomaticFlightPath,
    });

    return res.status(201).json({ ...result, command: publicClasspilotCommand(result.command) });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
      ...(err.fieldErrors ? { fieldErrors: err.fieldErrors } : {}),
      ...(err.current ? { current: err.current } : {}),
    });
    next(err);
  }
});

router.post("/commands/:id/retry", ...auth, async (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (!requestHasAnySchoolRole(req, res, ["admin", "school_admin", "teacher"])) {
      return res.status(403).json({ error: "Teacher or admin access required" });
    }
    const schoolId = res.locals.schoolId!;
    const actorId = req.authUser!.id;
    const body = parseControlRetryRequest(req.params.id, req.body);
    if (!body) return res.status(400).json({ code: "COMMAND_RETRY_INVALID", error: "Choose exact failed students in one classroom." });
    const authority = parseClasspilotActivityAuthority(body)!;
    const contextAuthorityRevision = authority.supervisionContextId
      ? requireScheduledClassroomRequestRevision(req.get("X-ClassPilot-Context-Authority-Revision")) : undefined;
    const [source] = await db.select().from(classpilotCommands).where(and(
      eq(classpilotCommands.id, String(req.params.id)), eq(classpilotCommands.schoolId, schoolId),
      eq(classpilotCommands.teacherId, actorId),
      authority.teachingSessionId ? eq(classpilotCommands.teachingSessionId, authority.teachingSessionId)
        : eq(classpilotCommands.supervisionContextId, authority.supervisionContextId!),
    )).limit(1);
    if (!source) return res.status(404).json({ code: "COMMAND_RETRY_NOT_FOUND", error: "Command not found" });
    const commandPayload = controlRetryInput(source);
    if (!commandPayload || !source.expiresAt) throw staleControlRetry();
    const originals = await db.select().from(classpilotCommandTargets).where(and(
      eq(classpilotCommandTargets.commandId, source.id), eq(classpilotCommandTargets.schoolId, schoolId),
      inArray(classpilotCommandTargets.studentId, body.targetStudentIds),
    ));
    const byStudent = new Map(originals.map(target => [target.studentId, target]));
    if (byStudent.size !== body.targetStudentIds.length || originals.length !== byStudent.size
      || originals.some(target => !controlRetryEligible(source, target))) throw staleControlRetry();

    // Resolve the explicitly requested subset only. Never substitute a new
    // binding, turn an unavailable student into a deferred write, or reuse
    // the original class/subgroup selection.
    const targets = await resolveTargets(req, res, { ...body, commandType: source.commandType, commandPayload });
    if (targets.length !== byStudent.size || targets.some(target => {
      const original = byStudent.get(target.studentId);
      return !target.available || target.stateAuthorized === false || !original
        || original.studentSessionId !== target.studentSessionId || original.deviceId !== target.deviceId;
    })) throw staleControlRetry();
    const result = await executeClasspilotCommand({
      schoolId, actorId, ...authority, contextAuthorityRevision, targetScope: "students",
      commandType: source.commandType, rawCommandPayload: commandPayload, targets,
      persistClassroomState: true, controlRetry: { id: source.id, expiresAt: source.expiresAt },
    });
    return res.status(201).json({ ...result, command: publicClasspilotCommand(result.command) });
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.message, code: error.code });
    next(error);
  }
});

router.get("/commands/recent", ...auth, async (req, res, next) => {
  try {
    if (("teachingSessionId" in req.query || "supervisionContextId" in req.query)
      && !parseClasspilotActivityAuthority(req.query)) return res.status(400).json({ error: "Exactly one classroom authority is required" });
    if (typeof req.query.supervisionContextId === "string") {
      const context = await requireScheduledClassroomContext({ schoolId: res.locals.schoolId!, supervisionContextId: req.query.supervisionContextId,
        actorId: req.authUser!.id, allowObserve: requestHasAnySchoolRole(req, res, ["admin", "school_admin"]) });
      const rows = await db.select().from(classpilotCommands).where(and(eq(classpilotCommands.schoolId, context.schoolId),
        eq(classpilotCommands.supervisionContextId, context.id))).orderBy(desc(classpilotCommands.createdAt)).limit(25);
      const commands = [];
      for (const row of rows) {
        const targets = await db.select().from(classpilotCommandTargets).where(and(eq(classpilotCommandTargets.schoolId, context.schoolId), eq(classpilotCommandTargets.commandId, row.id)));
        const command = { ...row, targets };
        commands.push({ ...(publicClasspilotCommand(command, req.authUser!.id) as Record<string, unknown>), summary: commandSummary(command), message: resultMessage(command.commandType, commandSummary(command)) });
      }
      return res.json({ commands });
    }
    const limit = Math.max(1, Math.min(25, Number(req.query.limit || 10)));
    const teachingSessionId = String(req.query.teachingSessionId || "").trim();
    const commands = await getRecentClasspilotCommands(
      res.locals.schoolId!,
      req.authUser!.id,
      teachingSessionId || null,
      limit
    );
    return res.json({
      commands: commands.map((command) => ({
        ...(publicClasspilotCommand(command) as Record<string, unknown>),
        summary: commandSummary(command),
        message: resultMessage(command.commandType, commandSummary(command)),
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/commands/:id/status", ...auth, async (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const authority = parseClasspilotActivityAuthority(req.query);
    const commandId = String(req.params.id || "").trim();
    if (!authority || !commandId || commandId.length > 128) return res.status(400).json({ error: "Exact command and classroom authority are required" });
    const command = await withToolsStaff({ schoolId: res.locals.schoolId!, actorId: req.authUser!.id, authority,
      ...(authority.supervisionContextId ? { contextAuthorityRevision: requireScheduledClassroomRequestRevision(req.get("X-ClassPilot-Context-Authority-Revision")) } : {}) },
      async database => {
        const [source] = await database.select().from(classpilotCommands).where(and(eq(classpilotCommands.id, commandId),
          eq(classpilotCommands.schoolId, res.locals.schoolId!), eq(classpilotCommands.teacherId, req.authUser!.id),
          authority.teachingSessionId ? eq(classpilotCommands.teachingSessionId, authority.teachingSessionId) : eq(classpilotCommands.supervisionContextId, authority.supervisionContextId!))).limit(1);
        if (!source) return null;
        const targets = await database.select().from(classpilotCommandTargets).where(and(eq(classpilotCommandTargets.schoolId, source.schoolId), eq(classpilotCommandTargets.commandId, source.id)));
        return publicClasspilotCommand({ ...source, targets });
      }, false, true);
    if (!command) return res.status(404).json({ error: "Command not found" });
    return res.json({ command });
  } catch (error) { next(error); }
});

router.get("/commands/active-state", ...auth, async (req, res, next) => {
  try {
    if (!parseClasspilotActivityAuthority(req.query)) return res.status(400).json({ error: "Exactly one classroom authority is required" });
    if (typeof req.query.supervisionContextId === "string") {
      const context = await requireScheduledClassroomContext({ schoolId: res.locals.schoolId!, supervisionContextId: req.query.supervisionContextId,
        actorId: req.authUser!.id, allowObserve: requestHasAnySchoolRole(req, res, ["admin", "school_admin"]) });
      const states = await db.select().from(classpilotClassroomStates).where(and(eq(classpilotClassroomStates.schoolId, context.schoolId),
        eq(classpilotClassroomStates.supervisionContextId, context.id), isNull(classpilotClassroomStates.clearedAt),
        or(isNull(classpilotClassroomStates.expiresAt), gt(classpilotClassroomStates.expiresAt, new Date()))));
      return res.json({ states: states.map(state => publicClasspilotCommand(state)), transient: await getScheduledClassroomTransientState(context) });
    }
    const teachingSessionId = String(req.query.teachingSessionId || "").trim();
    if (!teachingSessionId) return res.status(400).json({ error: "teachingSessionId query param required" });
    const session = await getTeachingSessionByIdAndSchool(teachingSessionId, res.locals.schoolId!);
    if (!session) return res.status(404).json({ error: "Class session not found" });
    const isAdmin = requestHasAnySchoolRole(req, res, ["admin", "school_admin"]);
    if (!isAdmin && !(await isAuthorizedClasspilotSessionStaff(
      res.locals.schoolId!, teachingSessionId, req.authUser!.id
    ))) {
      return res.status(404).json({ error: "Class session not found" });
    }
    const states = await getActiveClasspilotClassroomStates(res.locals.schoolId!, teachingSessionId);
    return res.json({ states: states.map(state => publicClasspilotCommand(state)) });
  } catch (err) {
    next(err);
  }
});

export default router;
