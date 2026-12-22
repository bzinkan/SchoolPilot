import { randomBytes } from "node:crypto";
import type { Request, RequestHandler } from "express";
import rateLimit from "express-rate-limit";
import { redisStore } from "../middleware/rateLimiter.js";
import { runWithTenantContext } from "../middleware/tenantContext.js";
import { classpilotManualSharedSessionIssuanceEnabled } from "./classpilotStudentSessionAuthority.js";
import { verifyClassPilotPin } from "./classpilotPins.js";
import { enrollmentKeyFromRequest, setClassPilotNoStore, validateEnrollmentKeyForSettings } from "./classpilotStudentAuth.js";
import { OnboardingError, onboardingError } from "./onboardingPolicy.js";
import { deviceContext, refreshSetup, setupDigest } from "./onboardingSetup.js";
import { confirmCheckIn, currentTestSession, endDeviceTest, startDeviceTest } from "./onboardingSetupChecks.js";
import { mutateOnboardingBySchool, requireCurrentAdmin } from "./schoolOnboarding.js";

const keyPaths = new Set([
  "GET /extension/login-config", "GET /extension/login-roster",
  "POST /extension/student-login", "POST /extension/register",
]);
const sessionPaths = new Set([
  "GET /extension/settings", "POST /extension/sign-out", "POST /school/status",
]);

const setupLimit = rateLimit({
  windowMs: 60_000, max: 180, standardHeaders: true, legacyHeaders: false,
  skipSuccessfulRequests: true,
  store: redisStore("rl:onboarding:device:"),
  message: { error: "Too many setup requests. Please wait a minute." },
});
const pinLimit = rateLimit({
  windowMs: 15 * 60_000, max: 10, standardHeaders: true, legacyHeaders: false,
  store: redisStore("rl:onboarding:test-pin:"),
  keyGenerator: req => setupDigest(enrollmentKeyFromRequest(req, { allowBody: true }) || ""),
  skipSuccessfulRequests: true,
  message: { error: "Too many incorrect test PINs. Please wait 15 minutes." },
});

function credential(req: Request, route: string) {
  const enrollment = keyPaths.has(route);
  if (!enrollment && !sessionPaths.has(route)) return;
  const value = enrollment ? enrollmentKeyFromRequest(req, { allowBody: true })
    : route === "POST /school/status" ? req.body?.studentToken
    : req.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  if (typeof value !== "string" || value.length > 128) return;
  const parsed = /^(O2S|O2A|O2T)\.([a-f0-9-]{36})\.[A-Za-z0-9_-]{43}$/.exec(value);
  if (!parsed || enrollment === (parsed[1] === "O2T")) return;
  return { value, enrollment, schoolId: parsed[2]!, assigned: parsed[1] === "O2A" };
}

type Context = NonNullable<Awaited<ReturnType<typeof deviceContext>>>;

function loginRoster(context: Context, grade: unknown) {
  const { selected } = context;
  const grades = Array.from(new Set(selected.map(row => row.gradeLevel!)), value => {
    const studentCount = selected.filter(row => row.gradeLevel === value).length;
    return { value, label: value, studentCount, pinReadyCount: studentCount };
  });
  const students = selected.filter(row => row.gradeLevel === grade).map(row => ({
    id: row.id, name: row.firstName + " " + row.lastName, gradeLevel: row.gradeLevel, hasPin: true,
  }));
  return { grades, students, loginMethod: "name_pin", pinLoginEnabled: true };
}

async function login(context: Context, req: Request, manual: boolean, assigned: boolean) {
  const { schoolId, selected, evidence, setup } = context;
  const deviceId = req.body?.deviceId;
  if (typeof deviceId !== "string" || !deviceId.trim() || deviceId.length > 256) onboardingError(400, "Device ID required.");
  const email = typeof req.body?.studentEmail === "string" ? req.body.studentEmail.trim().toLowerCase() : "";
  // Pending schools are deliberately absent from the live domain resolver.
  // The managed key binds this exact school and only the approved roster entries above are eligible.
  const student = selected.find(row => manual ? row.id === req.body?.studentId : row.email === email);
  if (!student) onboardingError(403, "Student not enrolled for this device test.");
  if (manual) {
    const pin = req.body?.pin;
    if (!classpilotManualSharedSessionIssuanceEnabled() || typeof pin !== "string" || !(await verifyClassPilotPin(student, pin)).ok) {
      onboardingError(401, "Invalid student credentials.");
    }
  }
  const session = startDeviceTest(setup, evidence, manual ? "pin" : "google", student.id, setupDigest(deviceId), Date.now());
  if ((session.stage === "assigned") !== assigned) {
    onboardingError(403, assigned ? "Continue on the shared device group." : "Test the assigned device group first.");
  }
  const studentToken = "O2T." + schoolId + "." + randomBytes(32).toString("base64url");
  evidence.session!.tokenHash = setupDigest(studentToken);
  // Never mint a JWT, create a live device/session, or store a recovery grant.
  // The extension requires a recovery-shaped value for manual sign-in. It has
  // no matching live session or authority and expires with the local test.
  return {
    success: true, schoolId, studentId: student.id, studentToken, studentSessionId: session.id, planStatus: "setup",
    monitoringPolicy: { mode: "off", policyMode: "off" },
    student: { id: student.id, schoolId, firstName: student.firstName, lastName: student.lastName, email: student.email },
    ...(manual ? { sessionRecovery: { token: randomBytes(32).toString("base64url") } } : {}),
  };
}

async function handleTest(req: Request, route: string, auth: NonNullable<ReturnType<typeof credential>>) {
  const result = await mutateOnboardingBySchool(auth.schoolId, async (state, tx) => {
    if (state.activated.CLASSPILOT) onboardingError(401, "This test has ended. Sign in again.");
    await requireCurrentAdmin(state, tx);
    const context = await deviceContext(state, tx);
    if (!context) onboardingError(403, "ClassPilot device setup is unavailable.");
    const { schoolId, shared, config, setup, evidence } = context;
    if ([req.query.schoolId, req.body?.schoolId].some(id => id !== undefined && id !== schoolId)) {
      onboardingError(403, "The managed policy does not match this school.");
    }
    if (auth.enrollment) {
      const registration = route === "POST /extension/register";
      if (!validateEnrollmentKeyForSettings(config, auth.value, {
        requireConfiguredKey: true, allowAssignedProfile: registration && setup.mode !== "shared",
      }).ok) {
        onboardingError(401, "Invalid enrollment key.");
      }
      if (registration) return login(context, req, false, auth.assigned);
      if (!shared) onboardingError(403, "Shared sign-in is not enabled for this school.");
      if (route === "GET /extension/login-config") return {
        schoolId, schoolName: state.schoolName, sharedSignInEnabled: true,
        loginMethod: "name_pin", pinLoginEnabled: true, passpilotKioskAvailable: false,
      };
      if (route === "GET /extension/login-roster") return loginRoster(context, req.query.gradeLevel);
      return login(context, req, true, false);
    }
    const now = Date.now();
    const session = evidence.session;
    if (!session || session.tokenHash !== setupDigest(auth.value)) onboardingError(401, "Invalid test session.");
    currentTestSession(evidence, session, now);
    if (route === "POST /school/status") {
      return { schoolId, schoolActive: true, schoolSessionVersion: 1, planStatus: "setup" };
    }
    if (route === "POST /extension/sign-out") {
      if (typeof req.body?.deviceId !== "string" || setupDigest(req.body.deviceId) !== session.device) {
        onboardingError(403, "The signed-in device changed.");
      }
      endDeviceTest(setup, evidence, session, req.body.reason, now);
      await refreshSetup(state, tx);
      return { success: true };
    }
    // A settings fetch proves the extension accepted this exact login. Do not
    // accept a heartbeat, screenshot, browser history, or a client-ready flag.
    confirmCheckIn(setup, evidence, session, now);
    await refreshSetup(state, tx);
    return {
      schoolId, studentId: session.student, studentSessionId: session.id,
      monitoringPolicy: { mode: "off", policyMode: "off" },
      // No instructional dates and no enabled weekdays during a setup session.
      enableTrackingHours: true, trackingDays: ["Setup only"], trackingStartTime: "00:00", trackingEndTime: "00:00",
      schoolTimezone: "UTC", afterHoursMode: "off", instructionalCalendar: {}, schedulingDateOverrides: {},
      sharedChromebookSignInEnabled: shared, sharedChromebookLoginMethod: "name_pin",
      sharedChromebookPinLoginEnabled: shared, messagingEnabled: false, handRaisingEnabled: false,
      messagingChannelEnabled: false, maxTabsPerStudent: null,
    };
  });
  if (!result) onboardingError(403, "ClassPilot device setup is unavailable.");
  return result;
}

/** Only managed onboarding keys and opaque test tokens take this branch.
 *  A live school's managed key always goes through normal enrollment and validation. */
export function onboardingDevices(hasLicense: (schoolId: string) => Promise<boolean>): RequestHandler {
  return (req, res, next) => {
    if (process.env.SCHOOLPILOT_ONBOARDING_ENABLED !== "true") return next();
    const route = req.method + " " + req.path;
    const auth = credential(req, route);
    if (!auth) return next();
    setClassPilotNoStore(res);
    const handle = async (error?: unknown) => {
      if (error) return next(error);
      try {
        res.json(await handleTest(req, route, auth));
      } catch (err) {
        if (err instanceof OnboardingError) res.status(err.status).json({ error: err.message });
        else next(err);
      }
    };
    return setupLimit(req, res, async error => {
      if (error) return next(error);
      try {
        if (auth.enrollment && await runWithTenantContext({ schoolId: auth.schoolId }, () => hasLicense(auth.schoolId))) {
          return next();
        }
        if (route === "POST /extension/student-login") return pinLimit(req, res, handle);
        return handle();
      } catch (err) { next(err); }
    });
  };
}
