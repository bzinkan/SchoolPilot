import { createHash } from "node:crypto";
import { Router, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { isScreenShareEnabled, SCREEN_SHARE_LIMITS } from "../../config/classpilotScreenShare.js";
import { authenticate } from "../../middleware/authenticate.js";
import { requireClasspilotEntitlement } from "../../middleware/requireClasspilotEntitlement.js";
import { requireRole } from "../../middleware/requireRole.js";
import { requireSchoolContext } from "../../middleware/requireSchoolContext.js";
import { runWithTenantContext } from "../../middleware/tenantContext.js";
import { logAudit } from "../../services/audit.js";
import { CLASSPILOT_DELIVERY_BATCH_SIZE, getActiveClassOwnersForStudents, getActiveSessionsForStudents,
  getActiveSupervisionForStudents, getClasspilotSessionStudentRoster, getTeachingSessionByIdAndSchool,
  isAuthorizedClasspilotSessionStaff } from "../../services/storage.js";
import { executeClasspilotCommand } from "../../services/classpilotCommandDispatcher.js";
import { requireClasspilotFullMonitoring } from "../../services/classpilotMonitoringPolicy.js";
import { screenShareService, type ShareOwner } from "../../services/classpilotScreenShare.js";
import { screenSharePageUrl } from "../../services/classpilotScreenShareLink.js";
import { ScreenShareRefused, type Viewer } from "../../services/classpilotScreenShareRules.js";
import { classpilotTeachingSessionIsCurrent } from "../../services/classpilotTeachingSessionWindow.js";
import { resolveTargets } from "./commands.js";

const router = Router();
const signedIn = [authenticate, requireSchoolContext] as const;
const teaching = [...signedIn, requireClasspilotEntitlement, requireClasspilotFullMonitoring,
  requireRole("admin", "school_admin", "teacher")] as const;

const id = z.string().trim().min(1).max(256);
const sdp = z.string().min(1).max(100_000);
const shareId = z.uuid();
const nothing = z.object({}).strict();

const endpoint = (handler: (req: Request, res: Response) => Promise<unknown>) =>
  async (req: Request, res: Response, next: (error?: unknown) => void) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      res.json(await handler(req, res));
    } catch (error) {
      if (error instanceof z.ZodError) return void res.status(400).json({ error: "Invalid screen sharing request", code: "SCREEN_SHARE_INVALID" });
      const failure = error as { status?: number; code?: string; message?: string };
      if (failure.status) return void res.status(failure.status).json({ error: failure.message, code: failure.code });
      next(error);
    }
  };

const owner = (req: Request, res: Response): ShareOwner => ({ schoolId: res.locals.schoolId!, teacherId: req.authUser!.id });

function requireSwitchedOn(schoolId: string): void {
  if (!isScreenShareEnabled(schoolId)) {
    throw new ScreenShareRefused("Screen sharing is not turned on for this school.", 409, "SCREEN_SHARE_NOT_ENABLED");
  }
}

/** The class is live and this person teaches it. */
async function teachesNow(schoolId: string, teachingSessionId: string, staffId: string): Promise<boolean> {
  const session = await getTeachingSessionByIdAndSchool(teachingSessionId, schoolId);
  return Boolean(session) && classpilotTeachingSessionIsCurrent(session!)
    && await isAuthorizedClasspilotSessionStaff(schoolId, teachingSessionId, staffId);
}

/** Students still signed in as they were when invited, and still in this class. */
async function stillInClass(
  schoolId: string, teachingSessionId: string, viewers: readonly Pick<Viewer, "studentId" | "studentSessionId">[],
): Promise<ReadonlySet<string>> {
  const ids = viewers.map((viewer) => viewer.studentId);
  if (ids.length === 0) return new Set();
  // One after another: under row-level security they share the request's client.
  const roster = new Set((await getClasspilotSessionStudentRoster(schoolId, teachingSessionId)).map((row) => row.studentId));
  const signedInAs = new Map((await getActiveSessionsForStudents(schoolId, ids)).map((row) => [row.studentId, row.id]));
  const supervised = new Set((await getActiveSupervisionForStudents(schoolId, ids)).map((row) => row.studentId));
  const elsewhere = new Set((await getActiveClassOwnersForStudents(schoolId, ids, undefined, new Date()))
    .filter((row) => row.session.id !== teachingSessionId).map((row) => row.studentId));
  return new Set(viewers.filter(({ studentId, studentSessionId }) => roster.has(studentId)
    && signedInAs.get(studentId) === studentSessionId && !supervised.has(studentId) && !elsewhere.has(studentId))
    .map((viewer) => viewer.studentId));
}

router.get("/screen-shares/rollout", ...teaching, endpoint(async (_req, res) => ({
  enabled: isScreenShareEnabled(res.locals.schoolId!), limits: { students: SCREEN_SHARE_LIMITS.viewers, minutes: SCREEN_SHARE_LIMITS.minutes },
})));

router.post("/screen-shares", ...teaching, endpoint(async (req, res) => {
  const { teachingSessionId } = z.object({ teachingSessionId: id }).strict().parse(req.body);
  const who = owner(req, res);
  requireSwitchedOn(who.schoolId);
  if (!await teachesNow(who.schoolId, teachingSessionId, who.teacherId)) {
    throw new ScreenShareRefused("Start your class before sharing your screen.", 409, "SCREEN_SHARE_NO_CLASS");
  }
  // The video service can be slow. It must never hold a database connection.
  await res.locals.releaseTenantContext?.();
  const share = await screenShareService().start({ ...who, teachingSessionId });
  await runWithTenantContext({ schoolId: who.schoolId }, () => logAudit({
    schoolId: who.schoolId, userId: who.teacherId, userEmail: req.authUser!.email,
    userRole: res.locals.membershipRole, action: "classpilot.screen_share.start",
    entityType: "screen_share", entityId: share.shareId, changes: { teachingSessionId } }));
  return share;
}));

router.post("/screen-shares/:id/publish", ...teaching, endpoint(async (req, res) => {
  const body = z.object({ offerSdp: sdp, mid: z.string().min(1).max(16) }).strict().parse(req.body);
  await res.locals.releaseTenantContext?.();
  return screenShareService().publish(owner(req, res), shareId.parse(req.params.id), body.offerSdp, body.mid);
}));

router.post("/screen-shares/:id/students", ...teaching, endpoint(async (req, res) => {
  const { studentIds } = z.object({ studentIds: z.array(id).min(1).max(SCREEN_SHARE_LIMITS.viewers) }).strict().parse(req.body);
  const who = owner(req, res);
  const share = shareId.parse(req.params.id);
  requireSwitchedOn(who.schoolId);
  const service = screenShareService();
  const teachingSessionId = await service.classOf(who, share);
  const targets = await resolveTargets(req, res, {
    teachingSessionId, targetScope: "students", targetStudentIds: studentIds, commandType: "open-tab",
  });
  await service.goLive(who, share);
  const reachable = targets.filter((target) => target.available && target.studentSessionId);
  const links = new Map((await service.invite(who, share, reachable.map((target) => ({
    studentId: target.studentId, studentSessionId: target.studentSessionId!,
  })))).map((link) => [link.studentId, link.code]));
  // Students already watching get no new link, so nothing opens on top of theirs.
  const sending = reachable.filter((target) => links.has(target.studentId));
  const outcome = new Map<string, { status: "sent" | "watching" | "unavailable"; reason?: string }>(targets.map((target) => [
    target.studentId, target.available ? { status: "watching" } : { status: "unavailable", reason: target.unavailableReason },
  ]));
  for (let first = 0; first < sending.length; first += CLASSPILOT_DELIVERY_BATCH_SIZE) {
    const batch = sending.slice(first, first + CLASSPILOT_DELIVERY_BATCH_SIZE);
    const { command } = await executeClasspilotCommand({
      schoolId: who.schoolId, actorId: who.teacherId, teachingSessionId, targetScope: "students",
      commandType: "open-tab", rawCommandPayload: { url: screenSharePageUrl() }, targets: batch,
      openTabLinkParts: links, persistClassroomState: true,
    });
    for (const target of command.targets) {
      outcome.set(target.studentId, target.status === "unavailable"
        ? { status: "unavailable", reason: target.errorMessage ?? undefined } : { status: "sent" });
    }
  }
  return { students: [...outcome].map(([studentId, result]) => ({ studentId, ...result })) };
}));

router.post("/screen-shares/:id/heartbeat", ...teaching, endpoint(async (req, res) => {
  nothing.parse(req.body);
  const who = owner(req, res);
  const share = shareId.parse(req.params.id);
  const service = screenShareService();
  if (!isScreenShareEnabled(who.schoolId)) return service.stop(who, share);
  const teachingSessionId = await service.classOf(who, share);
  return service.heartbeat(who, share, async (viewers) =>
    await teachesNow(who.schoolId, teachingSessionId, who.teacherId)
      ? stillInClass(who.schoolId, teachingSessionId, viewers) : null);
}));

// Stop needs only the teacher's own sign-in. A lapsed licence, the end of the
// school day or the switch being turned off can never keep a screen shared.
router.post("/screen-shares/:id/stop", ...signedIn, endpoint(async (req, res) => {
  nothing.parse(req.body);
  const who = owner(req, res);
  const share = shareId.parse(req.params.id);
  const { seconds, students, ...status } = await screenShareService().stop(who, share);
  await logAudit({ schoolId: who.schoolId, userId: who.teacherId, userEmail: req.authUser!.email,
    userRole: res.locals.membershipRole, action: "classpilot.screen_share.stop",
    entityType: "screen_share", entityId: share, changes: { seconds, students } });
  return status;
}));

// ---- The student's page. No staff sign-in: the link, then the ticket, is the proof. ----

const ticketOf = (req: Request) => /^Bearer (\S{1,256})$/.exec(req.get("authorization") ?? "")?.[1];
const tooMany = { error: "Too many requests. Wait a moment.", code: "SCREEN_SHARE_RATE_LIMITED" };
// A whole school shares one address, so only refused requests count against it.
// The most a real school makes is one for each page still open when shares end.
const refusedLimiter = rateLimit({
  windowMs: 60_000, max: 3_000, skipSuccessfulRequests: true, standardHeaders: false, legacyHeaders: false, message: tooMany,
});
// One page: a report every second or so while it reconnects, and the steps between.
const watchLimiter = rateLimit({
  windowMs: 60_000, max: 150, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => createHash("sha256").update(ticketOf(req) ?? "none").digest("base64url"),
  message: tooMany,
});

router.post("/screen-share/watch/open", refusedLimiter, watchLimiter, endpoint(async (req) => {
  nothing.parse(req.body);
  return screenShareService().open(ticketOf(req));
}));
router.post("/screen-share/watch/connect", refusedLimiter, watchLimiter, endpoint(async (req) => {
  nothing.parse(req.body);
  return screenShareService().connect(ticketOf(req), ({ schoolId, teachingSessionId }, viewer) =>
    runWithTenantContext({ schoolId }, async () =>
      (await stillInClass(schoolId, teachingSessionId, [viewer])).has(viewer.studentId)));
}));
router.post("/screen-share/watch/answer", refusedLimiter, watchLimiter, endpoint(async (req) => {
  const body = z.object({ attempt: z.number().int().positive(), answerSdp: sdp }).strict().parse(req.body);
  await screenShareService().answer(ticketOf(req), body.attempt, body.answerSdp);
  return { ok: true };
}));
router.post("/screen-share/watch/report", refusedLimiter, watchLimiter, endpoint(async (req) => {
  const body = z.object({ playing: z.boolean(), bytes: z.number().int().nonnegative() }).strict().parse(req.body);
  return screenShareService().report(ticketOf(req), body);
}));

export default router;
