import type { Request, Response } from "express";
import crypto from "crypto";
import { enrollmentPolicyKeys } from "./classpilotEnrollmentPolicy.js";
import { and, eq } from "drizzle-orm";
import db from "../db.js";
import type { Student } from "../schema/students.js";
import { students } from "../schema/students.js";
import {
  devices,
  studentSessions,
  type Device,
  type StudentSession,
} from "../schema/classpilot.js";
import {
  endStudentSessionExact,
  getSettingsForSchool,
  startStudentSessionWithReplacements,
  type StudentSessionIssuanceAuthKind,
} from "./storage.js";
import {
  createStudentToken,
  type StudentTokenPayload,
} from "./deviceJwt.js";
import {
  assertClasspilotManualSharedSessionIssuanceEnabled,
  createStudentSessionRecovery,
  currentStudentSessionAuthorityPredicate,
  hashStudentSessionRecoveryToken,
  normalizeStudentSessionRecoveryToken,
} from "./classpilotStudentSessionAuthority.js";
import type { ClasspilotManagedDeviceContinuityProof } from "./classpilotManagedDeviceContinuity.js";
import { safeOperationalErrorCode } from "../util/operationalErrors.js";
import { getDatabaseErrorDetails } from "../util/databaseError.js";
export {
  studentAuthenticationFailureCause,
  isDatabaseAuthenticationFailure,
} from "../util/operationalErrors.js";

export const CLASSPILOT_ENROLLMENT_KEY_HEADER = "x-classpilot-enrollment-key";
export const CLASSPILOT_MANUAL_AUTH_TTL_SECONDS = 300;
const MAX_IN_FLIGHT_ACTIVE_STUDENT_SESSION_LOOKUPS = 5_000;

export type ActiveStudentTokenSessionLookupResult = {
  session: StudentSession;
  studentSchoolId: string;
  deviceSchoolId: string;
  studentEmail: string | null;
};

export type ActiveStudentTokenSession = StudentSession & {
  studentEmail: string | null;
};

export type ActiveStudentTokenSessionLookup = (
  payload: StudentTokenPayload
) => Promise<ActiveStudentTokenSessionLookupResult | undefined>;

type ActiveStudentTokenSessionResolverOptions = {
  maxInFlight?: number;
};

export function studentAuthenticationServiceError(error: unknown): Error {
  const safe = new Error("Student authentication service unavailable") as NodeJS.ErrnoException & {
    expose?: boolean;
    status?: number;
  };
  safe.name = "StudentAuthenticationServiceError";
  safe.code = safeOperationalErrorCode(error);
  safe.expose = true;
  safe.status = 503;
  return safe;
}

export function setClassPilotNoStore(res: Response) {
  res.setHeader("Cache-Control", "no-store");
}

export function enrollmentKeyFromRequest(
  req: Request,
  options: { allowBody?: boolean } = {}
): string | undefined {
  const headerValue = req.get(CLASSPILOT_ENROLLMENT_KEY_HEADER);
  if (headerValue) return headerValue;
  if (options.allowBody && typeof req.body?.enrollmentKey === "string") {
    return req.body.enrollmentKey;
  }
  return undefined;
}

function enrollmentKeyMatches(expected: string | null | undefined, providedRaw: unknown): boolean {
  const expectedBuffer = Buffer.from(expected || "");
  const provided = Buffer.from(String(providedRaw || ""));
  return (
    expectedBuffer.length > 0 &&
    provided.length === expectedBuffer.length &&
    crypto.timingSafeEqual(provided, expectedBuffer)
  );
}

export function validateEnrollmentKeyForSettings(
  settings: Awaited<ReturnType<typeof getSettingsForSchool>>,
  provided: unknown,
  options: { requireConfiguredKey?: boolean; allowAssignedProfile?: boolean } = {}
): { ok: true } | { ok: false; status: number; error: string } {
  const hasConfiguredKey = !!settings?.enrollmentKey;
  if (options.requireConfiguredKey && !hasConfiguredKey) {
    return { ok: false, status: 403, error: "Shared sign-in is not configured for this school" };
  }
  if (settings?.enrollmentKeyRequired || options.requireConfiguredKey || hasConfiguredKey) {
    const keys = enrollmentPolicyKeys(settings?.schoolId ?? "", settings?.enrollmentKey);
    const expected = "assignedKey" in keys
      ? options.allowAssignedProfile && typeof provided === "string" && provided.startsWith("O2A.")
        ? keys.assignedKey
        : keys.sharedKey
      : keys.key;
    if (!enrollmentKeyMatches(expected, provided)) {
      return { ok: false, status: 401, error: "Invalid or missing enrollment key" };
    }
  }
  return { ok: true };
}

export async function ensureClassPilotDeviceForSchool(options: {
  deviceId: string;
  deviceName?: string | null;
  schoolId: string;
  classId?: string | null;
}, connection: Pick<typeof db, "select" | "transaction"> = db) {
  const readDevice = async () => (await connection
    .select()
    .from(devices)
    .where(eq(devices.deviceId, options.deviceId))
    .limit(1))[0];
  let device = await readDevice();
  if (!device) {
    let created: Device | undefined;
    try {
      // A concurrent speculative INSERT can lose on the redundant tenant-FK
      // parent index instead of the explicit primary-key arbiter. Isolate that
      // statement so its known conflict cannot abort a caller's transaction;
      // Drizzle uses a savepoint when the supplied connection is already a tx.
      [created] = await connection.transaction(tx => tx
        .insert(devices)
        .values({
          deviceId: options.deviceId,
          deviceName: options.deviceName || null,
          schoolId: options.schoolId,
          classId: options.classId || options.schoolId,
        })
        .onConflictDoNothing({ target: devices.deviceId })
        .returning());
    } catch (error) {
      const details = getDatabaseErrorDetails(error);
      if (details.code !== "23505" || details.constraint !== "cp_monitoring_device_parent_unique") {
        throw error;
      }
    }
    // Read the exact winner and retain the original school check. Unrelated
    // constraints are never swallowed, and creation cannot rebind another row.
    device = created ?? await readDevice();
  }
  if (!device || device.schoolId !== options.schoolId) {
    throw Object.assign(new Error("Student device is unavailable"), {
      status: 403,
      code: "STUDENT_DEVICE_UNAVAILABLE",
      expose: true,
    });
  }
  return device;
}

export async function issueStudentDeviceSessionToken(options: {
  schoolId: string;
  deviceId: string;
  deviceName?: string | null;
  classId?: string | null;
  student: Student;
  authKind: StudentSessionIssuanceAuthKind;
  reclaimRecoveryToken?: string | null;
  managedDeviceContinuity?: ClasspilotManagedDeviceContinuityProof | null;
  studentTransferAuthority?: {
    studentSessionId: string;
    source: "gate_presence" | "stale_heartbeat";
    gatePresenceObservedAt?: number;
    gatePresenceExpiresAt?: number;
  } | null;
}, dependencies: {
  signStudentToken?: typeof createStudentToken;
} = {}) {
  if (options.authKind === "manual_shared") {
    // Check before device creation or any durable mutation. Storage repeats
    // this guard so direct callers cannot bypass the Phase-A dark posture.
    assertClasspilotManualSharedSessionIssuanceEnabled();
  }
  if (options.student.schoolId !== options.schoolId || options.student.status !== "active") {
    throw Object.assign(new Error("Student is not enrolled"), {
      status: 403,
      code: "STUDENT_INACTIVE",
      expose: true,
    });
  }
  if (
    options.managedDeviceContinuity
    && options.managedDeviceContinuity.schoolId !== options.schoolId
  ) {
    throw new TypeError("Managed-device continuity school authority does not match");
  }
  const effectiveDeviceId =
    options.managedDeviceContinuity?.deviceId ?? options.deviceId;
  if (!effectiveDeviceId) {
    throw new TypeError("Student device binding is required");
  }
  const recovery = options.authKind === "manual_shared"
    ? createStudentSessionRecovery()
    : null;
  const reclaimRecoveryToken = normalizeStudentSessionRecoveryToken(
    options.reclaimRecoveryToken
  );
  const sessionId = crypto.randomUUID();
  // Sign against a validated preallocated ID before device/session writes.
  // If signing fails, no transaction has replaced or created authority and no
  // recovery capability has been persisted.
  const studentToken = (dependencies.signStudentToken ?? createStudentToken)({
    studentId: options.student.id,
    deviceId: effectiveDeviceId,
    schoolId: options.schoolId,
    sessionId,
    studentEmail: options.student.email || undefined,
  });
  const device = await ensureClassPilotDeviceForSchool({
    deviceId: effectiveDeviceId,
    deviceName: options.deviceName,
    schoolId: options.schoolId,
    classId: options.classId,
  });
  const {
    session,
    replacedSessions,
    crossStudentHandoff,
    managedDeviceRecoveryTransition,
    studentTransferSource,
  } = await startStudentSessionWithReplacements(
    options.schoolId,
    options.student.id,
    effectiveDeviceId,
    {
      authKind: options.authKind,
      sessionId,
      sessionRecoveryTokenHash: recovery?.tokenHash ?? null,
      reclaimRecoveryTokenHash: reclaimRecoveryToken
        ? hashStudentSessionRecoveryToken(reclaimRecoveryToken)
        : null,
      reclaimManagedDeviceId: options.managedDeviceContinuity
        ? effectiveDeviceId
        : null,
      reclaimManagedDeviceRecoveryTokenHash:
        options.managedDeviceContinuity?.recoveryTokenHash ?? null,
      studentTransferAuthority: options.studentTransferAuthority ?? null,
    }
  );

  return {
    device,
    session,
    replacedSessions,
    crossStudentHandoff,
    managedDeviceRecoveryTransition,
    studentTransferSource,
    effectiveDeviceId,
    studentToken,
    sessionRecoveryToken: recovery?.token ?? null,
  };
}

/**
 * Complete response shaping after a credential-bearing session transaction.
 * If any later awaited step fails, end only the exact row just issued so a raw
 * recovery capability that never reached the extension cannot strand the
 * student. Cleanup and publication are deliberately best-effort and never
 * replace the original failure.
 */
export async function finalizeStudentDeviceSessionIssuance<T>(options: {
  schoolId: string;
  issuedSession: StudentSession;
  finalize: () => Promise<T>;
  onCompensated?: (endedSession: StudentSession) => Promise<void> | void;
}): Promise<T> {
  try {
    return await options.finalize();
  } catch (error) {
    const endedSession = await endStudentSessionExact({
      schoolId: options.schoolId,
      studentId: options.issuedSession.studentId,
      deviceId: options.issuedSession.deviceId,
      studentSessionId: options.issuedSession.id,
    }).catch(() => undefined);
    if (endedSession && options.onCompensated) {
      await Promise.resolve(options.onCompensated(endedSession)).catch(() => undefined);
    }
    throw error;
  }
}

async function lookupActiveStudentTokenSession(
  payload: StudentTokenPayload
): Promise<ActiveStudentTokenSessionLookupResult | undefined> {
  const [match] = await db
    .select({
      session: studentSessions,
      studentSchoolId: students.schoolId,
      deviceSchoolId: devices.schoolId,
      studentEmail: students.email,
    })
    .from(studentSessions)
    .innerJoin(
      students,
      and(
        eq(students.id, studentSessions.studentId),
        eq(students.schoolId, payload.schoolId),
        eq(students.status, "active")
      )
    )
    .innerJoin(
      devices,
      and(
        eq(devices.deviceId, studentSessions.deviceId),
        eq(devices.schoolId, payload.schoolId)
      )
    )
    .where(
      and(
        eq(studentSessions.id, payload.sessionId),
        eq(studentSessions.studentId, payload.studentId),
        eq(studentSessions.deviceId, payload.deviceId),
        currentStudentSessionAuthorityPredicate()
      )
    )
    .limit(1);

  return match;
}

function activeStudentTokenSessionKey(payload: StudentTokenPayload): string {
  return JSON.stringify([
    payload.schoolId,
    payload.studentId,
    payload.deviceId,
    payload.sessionId,
  ]);
}

function isCompleteStudentTokenPayload(payload: StudentTokenPayload): boolean {
  return [
    payload.schoolId,
    payload.studentId,
    payload.deviceId,
    payload.sessionId,
  ].every((value) => typeof value === "string" && value.length > 0);
}

function exactActiveStudentTokenSession(
  payload: StudentTokenPayload,
  match: ActiveStudentTokenSessionLookupResult | undefined
): ActiveStudentTokenSession | undefined {
  if (
    !match ||
    match.studentSchoolId !== payload.schoolId ||
    match.deviceSchoolId !== payload.schoolId ||
    match.session.id !== payload.sessionId ||
    match.session.studentId !== payload.studentId ||
    match.session.deviceId !== payload.deviceId ||
    match.session.isActive !== true
  ) {
    return undefined;
  }
  return { ...match.session, studentEmail: match.studentEmail };
}

export function createActiveStudentTokenSessionResolver(
  lookup: ActiveStudentTokenSessionLookup,
  options: ActiveStudentTokenSessionResolverOptions = {}
): (payload: StudentTokenPayload) => Promise<ActiveStudentTokenSession | undefined> {
  const maxInFlight =
    options.maxInFlight ?? MAX_IN_FLIGHT_ACTIVE_STUDENT_SESSION_LOOKUPS;
  if (!Number.isSafeInteger(maxInFlight) || maxInFlight <= 0) {
    throw new RangeError("maxInFlight must be a positive safe integer");
  }

  const inFlight = new Map<string, Promise<ActiveStudentTokenSession | undefined>>();

  return (payload: StudentTokenPayload): Promise<ActiveStudentTokenSession | undefined> => {
    if (!isCompleteStudentTokenPayload(payload)) {
      return Promise.resolve(undefined);
    }

    const key = activeStudentTokenSessionKey(payload);
    const existing = inFlight.get(key);
    if (existing) {
      return existing;
    }

    const pending = Promise.resolve()
      .then(() => lookup(payload))
      .then((match) => exactActiveStudentTokenSession(payload, match));

    // Keep the coalescer strictly bounded. Once full, additional distinct
    // sessions still verify normally but are not retained in the map.
    if (inFlight.size >= maxInFlight) {
      return pending;
    }

    inFlight.set(key, pending);
    const removeSettled = () => {
      if (inFlight.get(key) === pending) {
        inFlight.delete(key);
      }
    };
    void pending.then(removeSettled, removeSettled);
    return pending;
  };
}

const activeStudentTokenSessionResolver =
  createActiveStudentTokenSessionResolver(lookupActiveStudentTokenSession);

/**
 * Resolve the exact active session represented by a signed student token.
 * Callers must bind the token's school tenant context before invoking this.
 */
export function resolveActiveStudentTokenSession(
  payload: StudentTokenPayload
): Promise<ActiveStudentTokenSession | undefined> {
  return activeStudentTokenSessionResolver(payload);
}

/** Compatibility wrapper for existing truthy/falsey HTTP and WebSocket gates. */
export async function verifyActiveStudentTokenSession(
  payload: StudentTokenPayload
): Promise<boolean> {
  return Boolean(await resolveActiveStudentTokenSession(payload));
}
