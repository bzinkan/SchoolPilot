import { frozenToolsTargets, frozenAttentionTargets } from "./classpilotToolsCommands.js";
import { requireClassToolsPhase } from "../config/classpilotClassTools.js";
import { isSharedTeachingResourcesEnabled } from "../config/sharedTeachingResources.js";
import { db } from "../db.js";
import { openTabAddressForStudent } from "./classpilotScreenShareLink.js";
import crypto from "crypto";
import {
  clearClasspilotClassroomStates,
  createClasspilotCommandWithTargets,
  createMessage,
  endStudentSessionExact,
  getApplicableBlockListById,
  getApplicableFlightPathById,
  getBlockListById,
  getClasspilotCommandByIdAndSchool,
  getClasspilotStudentControlState,
  getClasspilotSsoPolicyForSchool,
  getFlightPathById,
  isAuthorizedClasspilotSessionStaff,
  getPollById,
  lockClasspilotSsoPolicyDeliveryAuthority,
  markClasspilotCommandTargetsUnavailable,
  markClasspilotCommandTargetsSent,
  markClasspilotCommandTargetsServerCompleted,
  persistClasspilotControlCommandState,
  replaceClasspilotSupervisionControlSnapshots,
  revalidateClasspilotExactCommandTargetsForDispatch,
  withClasspilotStudentControlDeliveryAuthority,
  withClasspilotStudentControlDeliveryBatch,
  withClasspilotPlainOpenTabDeliveryBatch,
  isClasspilotPlainOpenTab,
  isClasspilotPlainOpenTabTargetMetadata,
  CLASSPILOT_DELIVERY_BATCH_SIZE,
  classpilotStudentRelayMessageAllowed,
  hasCurrentClasspilotStudentControlAuthority,
  supersedeClasspilotTransientCommandTargets,
  type ClasspilotCommandWithTargets,
  type ClasspilotCommandPollMutation,
} from "./storage.js";
import { validateClasspilotCommandPayload } from "./classpilotCommandValidation.js";
import { prepareClassroomFocusCommand } from "./classpilotClassroomFocusCommand.js";
import { prepareStudentClassroomAccessCommand, studentClassroomCommandPayloadForTarget,
  studentClassroomAccessApprovalForState, studentClassroomAccessApprovalKeyForState, hasStudentClassroomAccessProvenance, studentClassroomAccessProjectionsEqual } from "./classpilotStudentClassroomAccess.js";
import { CLASSROOM_FOCUS_SCOPE_CAPABILITY } from "./classroomFocusScope.js";
import {
  broadcastToStaffSessionLocal,
  sendToStudentBindingLocal,
} from "../realtime/ws-broadcast.js";
import {
  publishWS,
  publishWSBatch,
  recordCommandHotPathPhase,
  type PublishWSBatchItem,
} from "../realtime/ws-redis.js";
import {
  readClasspilotRealtimeStatusBatch,
  classpilotRealtimeFresh,
} from "./classpilotRealtimeStatus.js";
import {
  applyClasspilotControlCommand,
  CLASSPILOT_PRECISE_RESTRICTION_TARGET_UNAVAILABLE_REASON,
  classpilotCommandPayloadRequiresPreciseCapability,
  classpilotControlStateRequiresPreciseCapability,
  classpilotPreciseRestrictionPayload,
  classpilotRestrictionAuthPassThroughEnvelope,
  emptyClasspilotRestrictions,
  normalizeClasspilotRestrictions,
  readClasspilotLateSignInDeliveryProvenance,
  serializeClasspilotStudentControlState,
  serializeClasspilotStudentControlStateForDelivery,
  withClasspilotLateSignInOrigin,
  type ClasspilotRestrictionAuthPassThroughEnvelope,
} from "./classpilotClassroomState.js";
import {
  classpilotFlightPathApplyPayload,
  classpilotPreciseCommandPayloadValid,
  preciseRestrictionResourcesActive,
  requirePreciseRestrictionResourcesActive,
} from "./classpilotPreciseRestrictions.js";
import { PRECISE_RESTRICTION_RESOURCES_CAPABILITY } from "./restrictionResources.js";
import { isClasspilotCapabilityActive } from "./classpilotProtocol.js";
import { countClasspilotCurrentPageSignedOutSkips } from "./classpilotCurrentPage.js";
import {
  CLASSPILOT_TRANSIENT_COMMAND_TTL_MS,
  classpilotCommandDeliveryPolicy,
  classpilotCommandExpiresAt,
  classpilotTransientReplayOnAuthEnabled,
  isPersistentClasspilotControl,
  summarizeClasspilotCommandTargets,
  type ClasspilotCommandDeliveryPolicy,
} from "./classpilotCommandDelivery.js";
import { publishClasspilotStudentSessionEnded } from "./classpilotStudentSessionLifecycle.js";
import { recordRuntimePerformanceCounter } from "./runtimePerformanceMetrics.js";
import type {
  ClasspilotClassroomState,
  ClasspilotStudentControlState,
} from "../schema/classpilot.js";
import { classpilotCommandAuthorityEnvelope } from "./classpilotCommandAuthority.js";
import { prepareClasspilotFocusCleanupFrame } from "./classpilotFocusCleanup.js";
import { classpilotExactTabCloseVersion } from "./classpilotExactTabCapability.js";
import { classpilotControlStateExactBinding } from "./classpilotControlStateFrame.js";
import {
  recordHeartbeatHotPathCounter,
  recordHeartbeatHotPathTiming,
} from "./heartbeatHotPathMetrics.js";
import { nudgeClasspilotScreenshotPolicyRefresh } from "./classpilotScreenshotPolicyRefresh.js";
import { classpilotSsoPolicyApprovesObservedUrl } from "./classpilotHeartbeatSsoSanitizer.js";
import { classpilotTransientCurrentPageCommandEnvelope } from "./classpilotTransientCurrentPage.js";
import { requireScheduledClassroomContext } from "./classpilotActivityAuthority.js";
import { assertExactFocusTargetScope, assertLegacyTabFocusNotRetired, isLegacyTabFocusStart,
  focusAuthoringEnabled, focusCapabilityAccepted, focusRecord,
  FOCUS_TAB_CAPABILITY, type ClasspilotExactTabTarget } from "./classpilotFocus.js";

export type ClasspilotCommandTargetScope = "class" | "subgroup" | "students" | "context";

export type ResolvedClasspilotCommandTarget = {
  studentId: string;
  studentName: string;
  studentSessionId: string | null;
  deviceId: string | null;
  available: boolean;
  /** Whether this command's scope currently owns the student's desired state. */
  stateAuthorized?: boolean;
  unavailableReason?: string;
  durableAuthorityRevision?: number;
  scheduledAuthorityRevision?: number;
  contextAuthorityRevision?: string;
  controlRevision?: number;
  exactTabCloseVersion?: 1 | 2;
  /** Structurally commandable signed-out target admitted by the exact-school gate. */
  lateSignInEligible?: boolean;
};

export function classpilotPlainOpenTabTargetsEligible(targets: readonly ResolvedClasspilotCommandTarget[]): boolean {
  return targets.length <= CLASSPILOT_DELIVERY_BATCH_SIZE
    && new Set(targets.map(target => target.studentId)).size === targets.length
    && targets.every(target => (target.controlRevision === undefined || Number.isSafeInteger(target.controlRevision))
      && target.scheduledAuthorityRevision === undefined && target.durableAuthorityRevision === undefined);
}

/**
 * Authority revisions frozen on a persisted target row, in the shape the frame
 * builder expects. Shared by dispatch and by the auth-success replay so a
 * rebuilt frame carries the same binding envelope as the original.
 */
export function classpilotPersistedTargetAuthorityRevisions(result: unknown): Pick<
  ResolvedClasspilotCommandTarget,
  "durableAuthorityRevision" | "scheduledAuthorityRevision" | "contextAuthorityRevision" | "controlRevision"
> {
  const record = result && typeof result === "object" && !Array.isArray(result)
    ? result as Record<string, unknown>
    : undefined;
  const integer = (value: unknown) => (Number.isSafeInteger(value) ? Number(value) : undefined);
  return {
    durableAuthorityRevision: integer(record?.durableAuthorityRevision),
    scheduledAuthorityRevision: integer(record?.scheduledAuthorityRevision),
    contextAuthorityRevision: typeof record?.scheduledContextAuthorityRevision === "string"
      ? record.scheduledContextAuthorityRevision
      : undefined,
    controlRevision: integer(record?.frozenControlRevision),
  };
}

/**
 * Class Tools capability a device must have accepted before this command may
 * be delivered to it. Shared by dispatch and by the auth-success replay.
 */
export function classpilotRequiredToolsCapability(
  commandType: string,
  payload: Record<string, unknown>
): "lessonActivitiesV1" | "timerControlsV1" | "exitTicketsV1" | null {
  return commandType === "lesson-activity" ? "lessonActivitiesV1"
    : commandType === "timer" && ["pause", "resume", "extend"].includes(String(payload.action)) ? "timerControlsV1"
      : commandType === "poll" && payload.responseType === "short_text" ? "exitTicketsV1" : null;
}

export const COVERAGE_COMMAND_TYPES = new Set([
  "open-tab",
  "close-tabs",
  "lock-screen",
  "unlock-screen",
  "teacher-message",
  "apply-flight-path",
  "remove-flight-path",
  "apply-block-list",
  "remove-block-list",
  "activate-tab",
  "focus-tab",
  "stop-focus",
]);

export function normalizeStudentIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((id) => String(id || "").trim()).filter(Boolean))];
}

function ensureHttpUrl(raw: unknown, fieldName = "url"): string {
  const value = String(raw || "").trim();
  if (!value) throw Object.assign(new Error(`${fieldName} is required`), { status: 400 });
  const normalized = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw Object.assign(new Error(`${fieldName} must be a valid HTTP or HTTPS URL`), { status: 400 });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw Object.assign(new Error(`${fieldName} must be HTTP or HTTPS`), { status: 400 });
  }
  return parsed.toString();
}

function requireRuleListWithinExtensionLimit(value: unknown, label: string): unknown[] {
  const list = Array.isArray(value) ? value : [];
  if (list.length > 1_000) {
    throw Object.assign(
      new Error(`${label} cannot contain more than 1,000 entries`),
      { status: 400, code: "CLASSROOM_RULE_LIMIT_EXCEEDED" }
    );
  }
  return list;
}

export function commandSummary(command: ClasspilotCommandWithTargets) {
  return summarizeClasspilotCommandTargets(command);
}

export function resultMessage(
  commandType: string,
  summary: ReturnType<typeof commandSummary>,
  deliveryPolicy?: ClasspilotCommandDeliveryPolicy
): string {
  const unavailable = summary.unavailable ? ` - ${summary.unavailable} student unavailable` : "";
  const expired = summary.expired ? ` - ${summary.expired} not delivered` : "";
  const failed = summary.failed ? ` - ${summary.failed} failed` : "";
  const awaiting = summary.awaitingAck ? ` - ${summary.awaitingAck} awaiting device acknowledgement` : "";
  const policy = deliveryPolicy ?? classpilotCommandDeliveryPolicy(commandType);
  if (policy === "persistent_control") {
    return `Restriction saved${unavailable}${failed}${awaiting}`;
  }
  if (policy === "durable_message") {
    return `Message queued for ${summary.requested} student${summary.requested === 1 ? "" : "s"}${unavailable}${failed}`;
  }
  if (policy === "server_authoritative") {
    return `Student session ended for ${summary.completed} student${summary.completed === 1 ? "" : "s"}${unavailable}${failed}`;
  }
  return `Delivery attempted for ${summary.attempted} student${summary.attempted === 1 ? "" : "s"}${unavailable}${expired}${failed}${awaiting}`;
}

export async function normalizeCommandPayload(
  commandType: string,
  payload: any,
  schoolId: string,
  teacherId: string,
  teachingSessionId?: string | null,
  supervisionContextId?: string | null,
): Promise<{
  extensionType: string;
  payload: Record<string, any>;
  extra?: {
    pollMutation?: ClasspilotCommandPollMutation;
    pollCloseAuthority?: {
      targetScope: ClasspilotCommandTargetScope;
      subgroupId: string | null;
      targets: ResolvedClasspilotCommandTarget[];
    };
  };
}> {
  const validated = validateClasspilotCommandPayload(commandType, payload ?? {});
  switch (commandType) {
    case "open-tab":
      return { extensionType: "open-tab", payload: validated };
    case "activate-tab":
    case "focus-tab":
    case "stop-focus":
      return { extensionType: commandType, payload: validated };
    case "lock-screen":
      // "This resource only" needs the school's precise-restriction rollout.
      if (validated.resource !== undefined) requirePreciseRestrictionResourcesActive(schoolId);
      return { extensionType: "lock-screen", payload: validated };
    case "close-tabs":
      return {
        extensionType: validated.closeAll === true ? "close-tabs" : "close-tab",
        payload: validated,
      };
    case "unlock-screen":
    case "remove-flight-path":
    case "remove-block-list":
      return { extensionType: commandType, payload: validated };
    case "timer":
    case "lesson-activity": {
      const needsOriginal = commandType === "timer" ? validated.action !== "start" : validated.action !== "start";
      if (commandType === "lesson-activity") requireClassToolsPhase(schoolId, 3);
      if (commandType === "timer" && !["start", "stop"].includes(String(validated.action))) requireClassToolsPhase(schoolId, 2);
      const original = needsOriginal ? await frozenToolsTargets(db, { schoolId, actorId: teacherId,
        authority: teachingSessionId ? { teachingSessionId } : { supervisionContextId: supervisionContextId! } }, commandType, validated) : null;
      return { extensionType: commandType, payload: { ...validated, ...(original?.resourceId && commandType === "timer" ? {
        timerId: validated.timerId || original.resourceId, expectedRevision: validated.expectedRevision ?? original.revision } : {}) },
        ...(original ? { extra: { pollCloseAuthority: original } } : {}) };
    }
    case "attention-mode": {
      if (validated.active !== false) return { extensionType: commandType, payload: validated };
      const original = await frozenAttentionTargets(db, { schoolId, actorId: teacherId, authority: teachingSessionId ? { teachingSessionId } : { supervisionContextId: supervisionContextId! } });
      return { extensionType: commandType, payload: validated, extra: { pollCloseAuthority: original } };
    }
    case "temp-unblock":
    case "limit-tabs":
      return { extensionType: commandType, payload: validated };
    case "student-sign-out":
      if (!teachingSessionId && !supervisionContextId) {
        throw Object.assign(new Error("Student sign-out requires an active class session"), { status: 400 });
      }
      return {
        extensionType: "student-sign-out",
        payload: {
          ...validated,
          reason: "teacher_sign_out",
          ...(teachingSessionId ? { sessionId: teachingSessionId } : { supervisionContextId }),
        },
      };
    case "apply-flight-path": {
      const flightPathId = String(validated.flightPathId || "").trim();
      // With the School Library on for this school, the actor may also apply a
      // same-school shared or official Flight Path; otherwise only their own.
      const flightPath = flightPathId
        ? isSharedTeachingResourcesEnabled(schoolId)
          ? await getApplicableFlightPathById(flightPathId, schoolId, teacherId)
          : await getFlightPathById(flightPathId, schoolId, teacherId)
        : undefined;
      if (!flightPath) throw Object.assign(new Error("Flight Path not found"), { status: 404 });
      // Website hosts keep today's allowedDomains exactly; section and
      // resource entries ride in `resources` only when the path has them
      // (and only with the school's precise rollout active).
      const payload = classpilotFlightPathApplyPayload({ schoolId, flightPath });
      requireRuleListWithinExtensionLimit(payload.allowedDomains, "Flight Path");
      return { extensionType: "apply-flight-path", payload: { ...payload,
        ...(validated.classroomAccess ? { classroomAccess: validated.classroomAccess } : {}),
        ...(validated.expectedFlightPathUpdatedAt ? { expectedFlightPathUpdatedAt: validated.expectedFlightPathUpdatedAt } : {}) } };
    }
    case "apply-block-list": {
      const blockListId = String(validated.blockListId || "").trim();
      const blockList = blockListId
        ? isSharedTeachingResourcesEnabled(schoolId)
          ? await getApplicableBlockListById(blockListId, schoolId, teacherId)
          : await getBlockListById(blockListId, schoolId, teacherId)
        : undefined;
      if (!blockList) throw Object.assign(new Error("Block List not found"), { status: 404 });
      const blockedDomains = requireRuleListWithinExtensionLimit(
        blockList.blockedDomains,
        "Block List"
      );
      return {
        extensionType: "apply-block-list",
        payload: {
          blockListId: blockList.id,
          blockListName: blockList.name,
          blockedDomains,
        },
      };
    }
    case "poll": {
      if (!teachingSessionId && !supervisionContextId) {
        throw Object.assign(new Error("Poll commands require an active class session"), { status: 400 });
      }
      const action = validated.action || "start";
      if (action === "start") {
        const question = String(validated.question);
        const options = validated.options as string[];
        const purpose = String(validated.purpose || "poll");
        const responseType = String(validated.responseType || "choice");
        if (purpose !== "poll" || responseType !== "choice") requireClassToolsPhase(schoolId, 3);
        const pollId = crypto.randomUUID();
        return {
          extensionType: "poll",
          payload: { action: "start", pollId, question, options, purpose, responseType },
          extra: { pollMutation: { action: "start" as const, pollId, question, options, purpose, responseType } },
        };
      }
      const pollId = String(validated.pollId || "").trim();
      const poll = pollId ? await getPollById(pollId, schoolId) : undefined;
      if (!poll || poll.sessionId !== (teachingSessionId || null) || poll.supervisionContextId !== (supervisionContextId || null)) {
        throw Object.assign(new Error("Poll not found for this class session"), { status: 404 });
      }
      if (!poll.startCommandId) {
        throw Object.assign(new Error("Poll is missing its frozen target authority"), {
          status: 409,
          code: "POLL_TARGET_AUTHORITY_MISSING",
        });
      }
      const startCommand = await getClasspilotCommandByIdAndSchool(poll.startCommandId, schoolId);
      if (!startCommand || startCommand.teachingSessionId !== (teachingSessionId || null)
        || startCommand.supervisionContextId !== (supervisionContextId || null)) {
        throw Object.assign(new Error("Poll start authority is unavailable"), {
          status: 409,
          code: "POLL_TARGET_AUTHORITY_MISSING",
        });
      }
      return {
        extensionType: "poll",
        payload: { action: "close", pollId },
        extra: {
          pollMutation: { action: "close" as const, pollId },
          pollCloseAuthority: {
            targetScope: startCommand.targetScope as ClasspilotCommandTargetScope,
            subgroupId: startCommand.subgroupId,
            targets: startCommand.targets.map((target) => {
              const available = target.status !== "unavailable"
                && !!target.studentSessionId
                && !!target.deviceId;
              return {
                studentId: target.studentId,
                studentName: target.studentId,
                studentSessionId: available ? target.studentSessionId : null,
                deviceId: available ? target.deviceId : null,
                available,
                stateAuthorized: available,
                unavailableReason: available
                  ? undefined
                  : "Student was unavailable when the poll started",
              };
            }),
          },
        },
      };
    }
    case "teacher-message": {
      return { extensionType: "teacher-message", payload: validated };
    }
    default:
      throw Object.assign(new Error(`Unsupported commandType: ${commandType}`), { status: 400 });
  }
}

type ExactTabOutcome = {
  studentId: string;
  tabRef: string;
  status: "accepted" | "stale_tab_ref" | "unsupported" | "unavailable";
};

async function authorizeExactTabClose(options: {
  schoolId: string;
  payload: Record<string, any>;
  targets: ResolvedClasspilotCommandTarget[];
}): Promise<{ targets: ResolvedClasspilotCommandTarget[]; outcomes: ExactTabOutcome[] }> {
  const selected = Array.isArray(options.payload.tabsToClose)
    ? options.payload.tabsToClose as Array<{ studentId: string; tabRef: string; observedRevision: number }>
    : [];
  if (selected.length === 0) return { targets: options.targets, outcomes: [] };
  const targetStudentIds = new Set(options.targets.map((target) => target.studentId));
  if (selected.some((row) => !targetStudentIds.has(row.studentId))) {
    throw Object.assign(new Error("An exact tab selection is outside the requested student targets"), {
      status: 400,
      code: "TAB_TARGET_OUTSIDE_COMMAND_SCOPE",
    });
  }

  const bindings = options.targets
    .filter((target) => target.available && target.studentSessionId && target.deviceId)
    .map((target) => ({
      studentId: target.studentId,
      studentSessionId: target.studentSessionId!,
      deviceId: target.deviceId!,
    }));
  const snapshots = await readClasspilotRealtimeStatusBatch(options.schoolId, bindings);
  const rowsByStudent = new Map<string, typeof selected>();
  for (const row of selected) {
    const rows = rowsByStudent.get(row.studentId) || [];
    rows.push(row);
    rowsByStudent.set(row.studentId, rows);
  }
  const outcomes: ExactTabOutcome[] = [];
  const targets = options.targets.map((target) => {
    const rows = rowsByStudent.get(target.studentId) || [];
    if (rows.length === 0) return target;
    if (!target.available || !target.deviceId || !target.studentSessionId) {
      outcomes.push(...rows.map((row) => ({
        studentId: target.studentId,
        tabRef: row.tabRef,
        status: "unavailable" as const,
      })));
      return target;
    }
    const read = snapshots.get(target.studentId);
    const snapshot = read?.status === "hit" ? read.snapshot : null;
    if (!snapshot || !classpilotRealtimeFresh(snapshot)) {
      outcomes.push(...rows.map((row) => ({
        studentId: target.studentId,
        tabRef: row.tabRef,
        status: "stale_tab_ref" as const,
      })));
      return {
        ...target,
        available: false,
        studentSessionId: null,
        deviceId: null,
        unavailableReason: "stale_tab_ref",
      };
    }
    const exactTabCloseVersion = classpilotExactTabCloseVersion(snapshot);
    if (!exactTabCloseVersion) {
      outcomes.push(...rows.map((row) => ({
        studentId: target.studentId,
        tabRef: row.tabRef,
        status: "unsupported" as const,
      })));
      return {
        ...target,
        available: false,
        studentSessionId: null,
        deviceId: null,
        unavailableReason: "exact_tab_close_unsupported",
      };
    }
    const currentRevision = snapshot.tabSnapshotRevision;
    const currentRefs = new Set(snapshot.allOpenTabs.map((tab) => tab.tabRef).filter(Boolean));
    const stale = rows.some((row) =>
      !currentRevision || row.observedRevision !== currentRevision || !currentRefs.has(row.tabRef)
    );
    outcomes.push(...rows.map((row) => ({
      studentId: target.studentId,
      tabRef: row.tabRef,
      status: (!currentRevision || row.observedRevision !== currentRevision || !currentRefs.has(row.tabRef))
        ? "stale_tab_ref" as const
        : "accepted" as const,
    })));
    return stale ? {
      ...target,
      available: false,
      studentSessionId: null,
      deviceId: null,
      unavailableReason: "stale_tab_ref",
    } : { ...target, exactTabCloseVersion };
  });
  return { targets, outcomes };
}

async function authorizeScreenOnlyUnlock(options: {
  schoolId: string;
  targets: ResolvedClasspilotCommandTarget[];
}): Promise<ResolvedClasspilotCommandTarget[]> {
  const bindings = options.targets
    .filter((target) => target.available && target.studentSessionId && target.deviceId)
    .map((target) => ({
      studentId: target.studentId,
      studentSessionId: target.studentSessionId!,
      deviceId: target.deviceId!,
  }));
  const snapshots = await readClasspilotRealtimeStatusBatch(options.schoolId, bindings);
  // A signed-out student may still carry a pending late-sign-in Focus.
  // Clearing that never-applied screen restriction is a desired-state update,
  // so it does not require an online extension or screenOnlyUnlockV1. Other
  // desired restrictions remain untouched by the screen-only clear.
  const offlinePendingClearIds = new Set<string>();
  for (const target of options.targets) {
    if (target.available || target.studentSessionId || target.deviceId) continue;
    if (target.stateAuthorized === false || target.lateSignInEligible !== true) continue;
    const state = await getClasspilotStudentControlState(options.schoolId, target.studentId);
    const restrictions = state
      ? normalizeClasspilotRestrictions((state.desiredState as any)?.restrictions ?? state.desiredState)
      : null;
    if (restrictions?.screenLock?.active) offlinePendingClearIds.add(target.studentId);
  }
  return options.targets.map((target) => {
    if (!target.available || !target.studentSessionId || !target.deviceId) {
      if (offlinePendingClearIds.has(target.studentId)) {
        return {
          ...target,
          unavailableReason: "screen_only_unlock_pending_clear",
        };
      }
      return {
        ...target,
        stateAuthorized: false,
        unavailableReason: "screen_only_unlock_requires_capable_online_extension",
      };
    }
    const read = snapshots.get(target.studentId);
    const snapshot = read?.status === "hit" ? read.snapshot : null;
    if (
      !snapshot ||
      !classpilotRealtimeFresh(snapshot) ||
      !new Set(snapshot.extensionCapabilities || []).has("screenOnlyUnlockV1")
    ) {
      return {
        ...target,
        available: false,
        stateAuthorized: false,
        studentSessionId: null,
        deviceId: null,
        unavailableReason: "screen_only_unlock_unsupported",
      };
    }
    return target;
  });
}

const OFFLINE_PERSISTENCE_COMMAND_TYPES = new Set([
  "lock-screen",
  "unlock-screen",
  "apply-flight-path",
  "remove-flight-path",
  "apply-block-list",
  "remove-block-list",
]);

function classpilotTargetIsOffline(target: ResolvedClasspilotCommandTarget): boolean {
  return !target.available && !target.studentSessionId && !target.deviceId;
}

async function resolveCurrentUrlLockTargets(options: {
  schoolId: string;
  targets: ResolvedClasspilotCommandTarget[];
}): Promise<{
  targets: ResolvedClasspilotCommandTarget[];
  urlByStudent: Map<string, string>;
}> {
  const bindings = options.targets
    .filter((target) => target.available && target.studentSessionId && target.deviceId)
    .map((target) => ({
      studentId: target.studentId,
      studentSessionId: target.studentSessionId!,
      deviceId: target.deviceId!,
    }));
  const [snapshots, ssoPolicy] = await Promise.all([
    readClasspilotRealtimeStatusBatch(options.schoolId, bindings),
    getClasspilotSsoPolicyForSchool(options.schoolId),
  ]);
  const urlByStudent = new Map<string, string>();
  const targets = options.targets.map((target) => {
    const skip = (reason: string): ResolvedClasspilotCommandTarget => ({
      ...target,
      available: false,
      stateAuthorized: false,
      studentSessionId: null,
      deviceId: null,
      unavailableReason: reason,
    });
    if (!target.available || !target.studentSessionId || !target.deviceId) {
      return target.stateAuthorized === false ? target : skip("current_page_requires_online_student");
    }
    const read = snapshots.get(target.studentId);
    const snapshot = read?.status === "hit" ? read.snapshot : null;
    const activeTabUrl = snapshot && classpilotRealtimeFresh(snapshot)
      ? String(snapshot.activeTabUrl || "")
      : "";
    if (!/^https?:\/\//i.test(activeTabUrl)) return skip("current_page_unavailable");
    if (classpilotSsoPolicyApprovesObservedUrl(activeTabUrl, ssoPolicy.policy)) {
      return skip("current_page_authentication_url_unavailable");
    }
    urlByStudent.set(target.studentId, activeTabUrl.slice(0, 4_096));
    return target;
  });
  return { targets, urlByStudent };
}

function applyOfflineRestrictionPolicy(options: {
  schoolId: string;
  commandType: string;
  deliveryPolicy: ClasspilotCommandDeliveryPolicy;
  targets: ResolvedClasspilotCommandTarget[];
}): { targets: ResolvedClasspilotCommandTarget[]; deferredStudentIds: Set<string> } {
  const deferredStudentIds = new Set<string>();
  // This gate is intentionally scoped to the late-sign-in restriction set.
  // Durable messages and unrelated command policies retain their established
  // offline behavior; they are not deferred restriction state.
  if (options.deliveryPolicy !== "persistent_control") {
    return { targets: options.targets, deferredStudentIds };
  }
  if (options.commandType === "stop-focus") return { targets: options.targets, deferredStudentIds };
  const gateActive = isClasspilotCapabilityActive(
    "lateSignInRestrictionSsoV1",
    { schoolId: options.schoolId }
  );
  const allowlisted = OFFLINE_PERSISTENCE_COMMAND_TYPES.has(options.commandType);
  const targets = options.targets.map((target) => {
    if (!classpilotTargetIsOffline(target)) return target;
    if (
      target.stateAuthorized === false
      || !target.lateSignInEligible
      || !gateActive
      || !allowlisted
    ) {
      return {
        ...target,
        stateAuthorized: false,
        lateSignInEligible: false,
        unavailableReason: target.unavailableReason || "restriction_requires_online_student",
      };
    }
    deferredStudentIds.add(target.studentId);
    return target;
  });
  return { targets, deferredStudentIds };
}

function restrictionsAreEmpty(value: unknown): boolean {
  const restrictions = normalizeClasspilotRestrictions(value);
  return !restrictions.screenLock.active
    && !restrictions.flightPath.active
    && !restrictions.blockList.active
    && !restrictions.attentionMode.active
    && restrictions.tabLimit === null
    && restrictions.temporaryAllows.length === 0
    && restrictions.focus?.active !== true;
}

/** A post-commit publication must not retain mutable dashboard/target objects. */
function copyPlainOpenTabPublication(value: PublishWSBatchItem): PublishWSBatchItem {
  const copy = structuredClone(value);
  const freeze = (record: object) => {
    for (const item of Object.values(record)) if (item && typeof item === "object") freeze(item);
    Object.freeze(record);
  };
  freeze(copy);
  return copy;
}

/**
 * Persist each withheld target's real reason, grouped per reason. The storage
 * default describes a binding race, which misreports capability and authority
 * withholds to the teacher.
 */
async function markClasspilotCommandTargetsUnavailableWithReasons(
  commandId: string,
  studentIds: Iterable<string>,
  reasons: ReadonlyMap<string, string>
): Promise<void> {
  const studentIdsByReason = new Map<string | undefined, string[]>();
  for (const studentId of studentIds) {
    const reason = reasons.get(studentId);
    const group = studentIdsByReason.get(reason);
    if (group) group.push(studentId);
    else studentIdsByReason.set(reason, [studentId]);
  }
  for (const [reason, groupStudentIds] of studentIdsByReason) {
    await markClasspilotCommandTargetsUnavailable(commandId, groupStudentIds, reason);
  }
}

export function classpilotCommandFrameForTarget(
  schoolId: string,
  commandType: string,
  extensionType: string,
  payload: any,
  target: ResolvedClasspilotCommandTarget,
  delivery: {
    policy: ClasspilotCommandDeliveryPolicy;
    expiresAt: Date | null;
    requiredCapability?:
      | "lateSignInRestrictionSsoV1"
      | "restrictionAuthPassThroughV1"
      | "preciseRestrictionResourcesV1"
      | "classroomFocusScopeV1"
      | "focusTabV1";
    requiredCapabilities?: Array<
      "lateSignInRestrictionSsoV1" | "restrictionAuthPassThroughV1" | "preciseRestrictionResourcesV1" | "classroomFocusScopeV1" | "focusTabV1"
    >;
    exactBindingControlRevision?: number;
    authPassThrough?: ClasspilotRestrictionAuthPassThroughEnvelope;
    currentPage?: boolean;
    restrictionExpiresAt?: Date;
  },
  classroomState: ReturnType<typeof serializeClasspilotStudentControlState> | undefined,
  commandAuthority: ReturnType<typeof classpilotCommandAuthorityEnvelope>
) {
  const studentAccess = Object.hasOwn(payload, "classroomAccessV1");
  if (studentAccess && !classpilotPreciseCommandPayloadValid(commandType, payload)) return null;
  const selected = studentClassroomCommandPayloadForTarget(payload, target.studentId);
  if (!selected) return null;
  if (studentAccess) {
    if (!classroomState || !delivery.requiredCapabilities?.includes(CLASSROOM_FOCUS_SCOPE_CAPABILITY)
      || !delivery.requiredCapabilities?.includes(PRECISE_RESTRICTION_RESOURCES_CAPABILITY)) return null;
    const expected = commandType === "lock-screen" ? selected.classroomScope
      : { allowedDomains: selected.allowedDomains, resources: selected.resources ?? [] };
    const actual = commandType === "lock-screen" ? classroomState.restrictions.screenLock.classroomScope
      : { allowedDomains: classroomState.restrictions.flightPath.allowedDomains, resources: classroomState.restrictions.flightPath.resources ?? [] };
    if (!studentClassroomAccessProjectionsEqual(expected, actual)) return null;
    const { classroomAccessV1: _private, ...base } = payload;
    payload = { ...base, ...selected };
  }
  if (classroomState) {
    const { classroomMaterials: _screenProvenance, ...screenLock } = classroomState.restrictions.screenLock;
    const { classroomMaterials: _pathProvenance, ...flightPath } = classroomState.restrictions.flightPath;
    classroomState = { ...classroomState, restrictions: { ...classroomState.restrictions, screenLock, flightPath } };
  }
  // A command created by an older server can reach the final framing lane
  // after retirement. Never deliver a new persistent tab assignment from it.
  if (isLegacyTabFocusStart(commandType, payload)
    || classroomState?.restrictions.focus?.active === true) return null;
  // Precise restriction resources travel only inside their authoritative
  // classroom snapshot, to a binding the frame declares must have accepted
  // preciseRestrictionResourcesV1. A bare legacy frame would hand ClassPilot
  // 2.9.x `data.url` as a whole-domain Focus (or an empty Flight Path), so
  // a precise payload without a precise snapshot is never framed.
  const preciseCommandPayload = classpilotCommandPayloadRequiresPreciseCapability(commandType, payload);
  const preciseClassroomState = classpilotControlStateRequiresPreciseCapability(classroomState);
  const carriedPolicy = classpilotPreciseRestrictionPayload(classroomState?.restrictions);
  if ((payload?.classroomScope !== undefined || carriedPolicy.state === "valid" && carriedPolicy.classroomScope)
    && (carriedPolicy.state !== "valid" || !carriedPolicy.classroomScope
      || !delivery.requiredCapabilities?.includes(CLASSROOM_FOCUS_SCOPE_CAPABILITY))) return null;
  if (
    (preciseCommandPayload || preciseClassroomState)
    && (
      !preciseClassroomState
      || !delivery.requiredCapabilities?.includes(PRECISE_RESTRICTION_RESOURCES_CAPABILITY)
    )
  ) {
    return null;
  }
  const deliveryEnvelope = {
    deliveryPolicy: delivery.policy,
    expiresAt: delivery.expiresAt?.toISOString() || null,
  };
  // Shared Chromebooks can change student identity while a device-targeted
  // WebSocket/Redis frame is in flight. Every side-effecting envelope carries
  // the exact frozen public binding so the extension rejects a delayed frame
  // before applying it. Device ids remain transport-only.
  const bindingEnvelope = {
    studentId: target.studentId,
    studentSessionId: target.studentSessionId,
    ...(target.scheduledAuthorityRevision !== undefined ? { studentControlRevision: target.scheduledAuthorityRevision } : {}),
    ...(target.contextAuthorityRevision !== undefined ? { contextAuthorityRevision: target.contextAuthorityRevision } : {}),
  };
  const exactBindingControlRevision = classroomState?.revision
    ?? delivery.exactBindingControlRevision ?? target.controlRevision;
  // Stop Focus still requires complete V2 authority after removing the last
  // feature-gated restriction. Cleanup must not depend on Focus being enabled
  // or on another restriction incidentally supplying a capability envelope.
  if (commandType === "stop-focus" && (
    ![schoolId, target.studentId, target.studentSessionId, target.deviceId]
      .every(value => typeof value === "string" && value.trim().length > 0)
    || !Number.isSafeInteger(exactBindingControlRevision)
    || exactBindingControlRevision! < 0
  )) return null;
  const deferredExactBindingEnvelope = (
    commandType === "stop-focus"
    || delivery.requiredCapability
    || delivery.requiredCapabilities?.length
    || Number.isSafeInteger(delivery.exactBindingControlRevision)
    || (commandType === "open-tab" && typeof payload.afterRestrictionCommandId === "string")
  )
    && target.deviceId
    && target.studentSessionId
    && Number.isSafeInteger(exactBindingControlRevision)
    ? {
        exactBinding: classpilotControlStateExactBinding({
          schoolId,
          deviceId: target.deviceId,
          studentId: target.studentId,
          studentSessionId: target.studentSessionId,
          controlRevision: exactBindingControlRevision!,
        }),
      }
    : {};
  if (commandType === "activate-tab" || commandType === "focus-tab") {
    const own = Array.isArray(payload.tabTargets)
      ? payload.tabTargets.find((row: ClasspilotExactTabTarget) => row.studentId === target.studentId) : null;
    if (!own || !("exactBinding" in deferredExactBindingEnvelope)
      || !delivery.requiredCapabilities?.includes(FOCUS_TAB_CAPABILITY)
      || (commandType === "focus-tab" && !classroomState?.restrictions.focus?.active)) return null;
    return { type: "remote-control", _msgId: crypto.randomUUID(), commandId: payload.commandId,
      ...bindingEnvelope, ...deferredExactBindingEnvelope, ...deliveryEnvelope,
      command: { type: extensionType, commandId: payload.commandId, ...bindingEnvelope,
        ...deferredExactBindingEnvelope, ...deliveryEnvelope, ...commandAuthority,
        data: { tabRef: own.tabRef, observedRevision: own.observedRevision } },
      ...(classroomState ? { classroomState } : {}) };
  }
  if (commandType === "close-tabs" && Array.isArray(payload?.tabsToClose)) {
    const ownTabs = payload.tabsToClose.filter((tab: any) =>
      String(tab.studentId || "") === target.studentId
    );
    if (!payload.closeAll && ownTabs.length === 0) return null;
    const exactBindingEnvelope = target.exactTabCloseVersion === 2
      && target.deviceId
      && target.studentSessionId
      && Number.isSafeInteger(target.controlRevision)
      ? {
          exactBinding: classpilotControlStateExactBinding({
            schoolId,
            deviceId: target.deviceId,
            studentId: target.studentId,
            studentSessionId: target.studentSessionId,
            controlRevision: target.controlRevision!,
          }),
        }
      : {};
    if (target.exactTabCloseVersion === 2 && !("exactBinding" in exactBindingEnvelope)) {
      return null;
    }
    return {
      type: "remote-control",
      _msgId: crypto.randomUUID(),
      commandId: payload.commandId,
      ...bindingEnvelope,
      ...exactBindingEnvelope,
      ...deliveryEnvelope,
      command: {
        type: extensionType,
        commandId: payload.commandId,
        ...bindingEnvelope,
        ...exactBindingEnvelope,
        ...deliveryEnvelope,
        ...commandAuthority,
        data: {
          ...payload,
          tabsToClose: undefined,
          tabRefs: ownTabs.map((tab: any) => tab.tabRef),
          snapshotRevision: ownTabs[0]?.observedRevision,
        },
      },
      ...(classroomState ? { classroomState } : {}),
    };
  }

  if (commandType === "teacher-message") {
    return {
      type: "teacher-message",
      _msgId: payload.messageId || crypto.randomUUID(),
      messageId: payload.messageId || undefined,
      commandId: payload.commandId,
      ...bindingEnvelope,
      ...deliveryEnvelope,
      ...commandAuthority,
      ...(target.durableAuthorityRevision !== undefined
        ? { ownershipRevision: target.durableAuthorityRevision }
        : {}),
      message: payload.message,
      fromName: "Teacher",
    };
  }

  return {
    type: "remote-control",
    _msgId: crypto.randomUUID(),
    commandId: payload.commandId,
    ...bindingEnvelope,
    ...deferredExactBindingEnvelope,
    ...deliveryEnvelope,
    command: {
      type: extensionType,
      commandId: payload.commandId,
      ...bindingEnvelope,
      ...deferredExactBindingEnvelope,
      ...deliveryEnvelope,
      ...commandAuthority,
      ...classpilotTransientCurrentPageCommandEnvelope(delivery),
      // Stop Focus accepts an empty payload; command IDs stay on the envelope.
      data: commandType === "stop-focus" ? {} : commandType === "open-tab" ? { url: payload.url }
        : Object.fromEntries(Object.entries(payload).filter(([key]) => !["focusAfterOpen", "afterRestrictionCommandId", "expectedFlightPathUpdatedAt", "classroomAccessV1", "classroomMaterials"].includes(key))),
    },
    ...(classroomState ? { classroomState } : {}),
  };
}

/**
 * A later timer command, or a poll close, makes the still-undelivered frames
 * it replaces moot: expire those targets now so the server stops counting
 * them as awaiting and the auth-success replay lane never re-sends a frame the
 * teacher already replaced or withdrew. No command update is published for
 * this, so a dashboard learns of it from its own deadline or a later update.
 *
 * Timers: one timer per class, and every timer frame is the complete timer
 * state, so the latest timer command wins for each student it addresses. That
 * rule needs no timer identity, which legacy phase-0 payloads do not carry.
 * Polls: a close supersedes the commands of the same pollId (a second poll
 * cannot start while one is active).
 *
 * Runs only where the auth-success replay is enabled for the school. Elsewhere
 * earlier targets keep their ordinary deadline, as before this lane existed.
 *
 * Best effort: the new command is already dispatched and persisted, and the
 * deadline sweep remains the backstop.
 */
async function supersedeTransientCommandTargetsFor(
  created: ClasspilotCommandWithTargets,
  options: {
    schoolId: string;
    commandType: string;
    teachingSessionId?: string | null;
    supervisionContextId?: string | null;
  },
  commandPayload: Record<string, any>
): Promise<void> {
  if (created.targets.length === 0) return;
  // Superseding protects the replay from re-sending a replaced frame. With the
  // replay off nothing re-sends, and expiring a target early would only turn a
  // device receipt that is still in flight into a rejected ACK.
  if (!classpilotTransientReplayOnAuthEnabled(options.schoolId)) return;
  if (options.commandType === "poll"
    && !isClasspilotCapabilityActive("pollReplaySafeV1", { schoolId: options.schoolId })) return;
  const pollId = typeof commandPayload.pollId === "string" ? commandPayload.pollId.trim() : "";
  const superseded = options.commandType === "timer"
    ? { commandType: "timer" as const }
    : options.commandType === "poll" && String(commandPayload.action || "") === "close" && pollId
      ? { commandType: "poll" as const, pollId }
      : null;
  if (!superseded) return;
  try {
    await supersedeClasspilotTransientCommandTargets({
      schoolId: options.schoolId,
      supersedingCommandId: created.id,
      studentIds: created.targets.map((target) => target.studentId),
      teachingSessionId: options.teachingSessionId,
      supervisionContextId: options.supervisionContextId,
      ...superseded,
    });
  } catch (error) {
    console.warn(
      "[ClassPilot] Transient command supersede deferred to the expiry sweep",
      error instanceof Error ? error.name : "error"
    );
  }
}

async function endStudentSessionsForSignOut(options: {
  schoolId: string;
  teachingSessionId?: string;
  supervisionContextId?: string;
  actorId: string;
  commandId: string;
  targets: ResolvedClasspilotCommandTarget[];
  requestedCount?: number;
}) {
  const seenSessionIds = new Set<string>();
  const candidateBindings: Array<{ studentId: string; studentSessionId: string; deviceId: string }> = [];
  let cleanupFailures = 0;
  let publicationFailures = 0;
  let authorityRefusals = 0;
  const requestedCount = options.requestedCount ?? options.targets.length;
  recordRuntimePerformanceCounter("classpilotStudentSignOutRequested", requestedCount);

  for (const target of options.targets) {
    if (!target.deviceId || !target.studentSessionId) continue;
    if (seenSessionIds.has(target.studentSessionId)) continue;
    seenSessionIds.add(target.studentSessionId);
    candidateBindings.push({ studentId: target.studentId, studentSessionId: target.studentSessionId, deviceId: target.deviceId });
    let endedSession;
    try {
      endedSession = await endStudentSessionExact({
        schoolId: options.schoolId,
        studentId: target.studentId,
        studentSessionId: target.studentSessionId,
        deviceId: target.deviceId,
        ...(options.teachingSessionId ? {
          teachingClassroom: { teachingSessionId: options.teachingSessionId, actorId: options.actorId },
        } : {}),
        ...(options.supervisionContextId && target.scheduledAuthorityRevision !== undefined ? {
          scheduledClassroom: { contextId: options.supervisionContextId, actorId: options.actorId, controlRevision: target.scheduledAuthorityRevision },
        } : {}),
      });
    } catch {
      cleanupFailures += 1;
      continue;
    }
    if (!endedSession) {
      authorityRefusals += 1;
      continue;
    }
    try {
      await publishClasspilotStudentSessionEnded({
        schoolId: options.schoolId,
        studentId: endedSession.studentId,
        studentSessionId: endedSession.id,
        deviceId: endedSession.deviceId,
        reason: "teacher_sign_out",
      });
    } catch {
      publicationFailures += 1;
    }
  }
  // The device's own server sign-out may have ended the exact binding before
  // our follow-up. Verify every original candidate against the ended row;
  // neither an undefined local end nor a device ACK establishes the outcome.
  const verifiedTargets = await markClasspilotCommandTargetsServerCompleted({
    commandId: options.commandId,
    schoolId: options.schoolId,
    endedBindings: candidateBindings,
  });
  const completedStudentIds = new Set(verifiedTargets.map(target => target.studentId));
  recordRuntimePerformanceCounter("classpilotStudentSignOutEnded", completedStudentIds.size);
  const notEnded = Math.max(0, requestedCount - completedStudentIds.size);
  recordRuntimePerformanceCounter("classpilotStudentSignOutNotEnded", notEnded);
  if (cleanupFailures > 0 || publicationFailures > 0 || notEnded > 0) {
    // Counts only: a teacher's sign-out that ended nothing must be visible in
    // the logs without naming the student, session or device.
    console.warn("[ClassPilot Command] Student sign-out follow-up was incomplete", {
      requestedCount,
      endedCount: completedStudentIds.size,
      unavailableBeforeDispatchCount: requestedCount - options.targets.length,
      authorityRefusalCount: authorityRefusals,
      cleanupFailureCount: cleanupFailures,
      publicationFailureCount: publicationFailures,
    });
  }
}

async function persistActiveState(options: {
  schoolId: string;
  teachingSessionId: string;
  teacherId: string;
  commandId: string;
  commandType: string;
  payload: any;
  targets: ResolvedClasspilotCommandTarget[];
  stopAutomaticFlightPath?: { expectedRevision: number };
  deferredStudentIds?: Set<string>;
  bindingExpectationByStudent?: Map<string, {
    kind: "signed_out";
  } | {
    kind: "exact";
    studentSessionId: string;
    deviceId: string;
  }>;
}) {
  const targetStudentIds = options.targets.map((target) => target.studentId);
  if (targetStudentIds.length === 0 && !options.stopAutomaticFlightPath) {
    return { rows: [] as ClasspilotStudentControlState[], rejectedStudentIds: [] as string[] };
  }
  const now = new Date();
  const base = {
    schoolId: options.schoolId,
    teachingSessionId: options.teachingSessionId,
    commandId: options.commandId,
    appliedBy: options.teacherId,
  };

  // Timer and poll commands are transient actions. A dispatch attempt is not
  // evidence that a device received or applied one, so they must not create an
  // authoritative active-state row. Clear legacy rows on every transition;
  // the command target acknowledgements (and the poll record itself) remain
  // the truthful delivery/lifecycle sources.
  if (options.commandType === "timer" || options.commandType === "poll") {
    const stateType = options.commandType;
    await clearClasspilotClassroomStates({
      schoolId: options.schoolId,
      teachingSessionId: options.teachingSessionId,
      studentIds: targetStudentIds,
      stateTypes: [stateType],
      commandId: options.commandId,
    });
    return { rows: [] as ClasspilotStudentControlState[], rejectedStudentIds: [] as string[] };
  }
  if (!isPersistentClasspilotControl(options.commandType)) {
    return { rows: [] as ClasspilotStudentControlState[], rejectedStudentIds: [] as string[] };
  }

  const classroomStateClears: Array<{
    schoolId: string;
    teachingSessionId: string;
    studentIds: string[];
    stateTypes: string[];
    commandId: string;
  }> = [];
  if (options.commandType === "unlock-screen") {
    classroomStateClears.push({
      schoolId: options.schoolId,
      teachingSessionId: options.teachingSessionId,
      studentIds: targetStudentIds,
      stateTypes: options.payload.screenOnly === true
        ? ["screen-lock"]
        : ["screen-lock", "flight-path"],
      commandId: options.commandId,
    });
  }
  if (options.commandType === "remove-flight-path" || options.commandType === "remove-block-list") {
    classroomStateClears.push({
      schoolId: options.schoolId,
      teachingSessionId: options.teachingSessionId,
      studentIds: targetStudentIds,
      stateTypes: [options.commandType === "remove-flight-path" ? "flight-path" : "block-list"],
      commandId: options.commandId,
    });
  }
  if (options.commandType === "attention-mode" && options.payload.active === false) {
    classroomStateClears.push({
      schoolId: options.schoolId,
      teachingSessionId: options.teachingSessionId,
      studentIds: targetStudentIds,
      stateTypes: ["attention"],
      commandId: options.commandId,
    });
  }
  if (options.commandType === "limit-tabs" && !options.payload.maxTabs) {
    classroomStateClears.push({
      schoolId: options.schoolId,
      teachingSessionId: options.teachingSessionId,
      studentIds: targetStudentIds,
      stateTypes: ["tab-limit"],
      commandId: options.commandId,
    });
  }

  const stateTypeByCommand: Record<string, string | undefined> = {
    "lock-screen": "screen-lock",
    "apply-flight-path": "flight-path",
    "apply-block-list": "block-list",
    "attention-mode": options.payload.active === false ? undefined : "attention",
    "limit-tabs": options.payload.maxTabs ? "tab-limit" : undefined,
    "temp-unblock": "temporary-allow",
  };
  const stateType = stateTypeByCommand[options.commandType];

  if (options.commandType === "apply-flight-path" && targetStudentIds.length > 0) {
    classroomStateClears.push({
      schoolId: options.schoolId,
      teachingSessionId: options.teachingSessionId,
      studentIds: targetStudentIds,
      // The full-state contract can represent one active Flight Path. Clear a
      // prior path as well as the mutually exclusive screen lock before the
      // new legacy/audit row is inserted.
      stateTypes: ["screen-lock", "flight-path"],
      commandId: options.commandId,
    });
  }
  if (options.commandType === "apply-block-list" && targetStudentIds.length > 0) {
    classroomStateClears.push({
      schoolId: options.schoolId,
      teachingSessionId: options.teachingSessionId,
      studentIds: targetStudentIds,
      stateTypes: ["block-list"],
      commandId: options.commandId,
    });
  }

  const result = await persistClasspilotControlCommandState({
    stopAutomaticFlightPath: options.stopAutomaticFlightPath,
    lateSignInGateRequiredStudentIds: [...(options.deferredStudentIds ?? [])],
    classroomStateClears,
    classroomStateUpserts: stateType ? options.targets.map((target) => ({
      ...base,
      studentId: target.studentId,
      stateType,
      stateKey: options.payload.flightPathId || options.payload.blockListId || options.payload.domain || options.payload.pollId || "active",
      payload: studentClassroomCommandPayloadForTarget(options.payload, target.studentId) ?? (() => { throw new Error("Missing exact Classroom target policy"); })(),
      expiresAt: options.payload.expiresAt
        ? new Date(options.payload.expiresAt)
        : options.commandType === "temp-unblock"
          ? new Date(now.getTime() + Math.min(720, Math.max(1, Number(options.payload.durationMinutes) || 5)) * 60_000)
          : null,
    })) : [],
    studentSnapshots: {
      schoolId: options.schoolId,
      teachingSessionId: options.teachingSessionId,
      studentIds: targetStudentIds,
      sourceCommandId: options.commandId,
      now,
      bindingExpectationByStudent: options.bindingExpectationByStudent,
      desiredState: (
        studentId: string,
        current: ClasspilotStudentControlState | null,
        activeStates: ClasspilotClassroomState[]
      ) => {
        const baseRestrictions = current?.teachingSessionId === options.teachingSessionId
          ? normalizeClasspilotRestrictions((current.desiredState as any)?.restrictions ?? current.desiredState)
          : activeStates.length > 0
            ? activeStates
                .filter((state) => state.studentId === studentId)
                .reduce(
                  (state, row) => applyClasspilotControlCommand(state, ({
                    "screen-lock": "lock-screen",
                    "flight-path": "apply-flight-path",
                    "block-list": "apply-block-list",
                    attention: "attention-mode",
                    "tab-limit": "limit-tabs",
                    "temporary-allow": "temp-unblock",
                  } as Record<string, string>)[row.stateType] || "", row.payload, now),
                  emptyClasspilotRestrictions()
                )
            : emptyClasspilotRestrictions();
        const restrictions = applyClasspilotControlCommand(
          baseRestrictions,
          options.commandType,
          studentClassroomCommandPayloadForTarget(options.payload, studentId) ?? (() => { throw new Error("Missing exact Classroom target policy"); })(),
          now
        );
        if (restrictionsAreEmpty(restrictions)) return { restrictions };
        const currentDesired = current?.teachingSessionId === options.teachingSessionId
          && current.desiredState && typeof current.desiredState === "object"
          && !Array.isArray(current.desiredState)
          ? current.desiredState as Record<string, unknown>
          : {};
        const desiredState = { ...currentDesired, restrictions };
        return options.deferredStudentIds?.has(studentId)
          || readClasspilotLateSignInDeliveryProvenance(currentDesired)
          ? withClasspilotLateSignInOrigin({
              desiredState,
              commandId: options.commandId,
              createdAt: now,
            })
          : desiredState;
      },
    },
  });
  return {
    rows: result.studentControlStates,
    rejectedStudentIds: result.rejectedStudentIds,
  };
}

async function persistActiveSupervisionState(options: {
  schoolId: string;
  supervisionContextId: string;
  commandId: string;
  commandType: string;
  payload: any;
  targets: ResolvedClasspilotCommandTarget[];
  actorId: string;
  actorIsAdmin: boolean;
  deferredStudentIds?: Set<string>;
  bindingExpectationByStudent?: Map<string, {
    kind: "signed_out";
  } | {
    kind: "exact";
    studentSessionId: string;
    deviceId: string;
  }>;
}) {
  const studentIds = options.targets.map((target) => target.studentId);
  return replaceClasspilotSupervisionControlSnapshots({
    schoolId: options.schoolId,
    supervisionContextId: options.supervisionContextId,
    studentIds,
    sourceCommandId: options.commandId,
    classroomCommand: { commandId: options.commandId, commandType: options.commandType, payload: options.payload, actorId: options.actorId },
    authorizedActorId: options.actorId,
    actorIsAdmin: options.actorIsAdmin,
    bindingExpectationByStudent: options.bindingExpectationByStudent,
    lateSignInGateRequiredStudentIds: [...(options.deferredStudentIds ?? [])],
    desiredState: (studentId: string, current: ClasspilotStudentControlState | null) => {
      const currentDesired = current?.supervisionContextId === options.supervisionContextId
        && current.desiredState && typeof current.desiredState === "object"
        && !Array.isArray(current.desiredState)
        ? current.desiredState as Record<string, unknown>
        : {};
      const baseRestrictions = current?.supervisionContextId === options.supervisionContextId
        ? normalizeClasspilotRestrictions((current.desiredState as any)?.restrictions ?? current.desiredState)
        : emptyClasspilotRestrictions();
      const restrictions = applyClasspilotControlCommand(
        baseRestrictions,
        options.commandType,
        studentClassroomCommandPayloadForTarget(options.payload, studentId) ?? (() => { throw new Error("Missing exact Classroom target policy"); })()
      );
      if (restrictionsAreEmpty(restrictions)) {
        // Clearing Coverage's own pending restriction removes its top-level
        // deferred stamp, but the nested pre-Coverage class snapshot must stay
        // intact so release cannot reconstruct formerly deferred state ungated.
        const { lateSignInDelivery: _clearedCoverageOrigin, ...preserved } = currentDesired;
        return { ...preserved, restrictions };
      }
      const desiredState = { ...currentDesired, restrictions };
      return options.deferredStudentIds?.has(studentId)
        || readClasspilotLateSignInDeliveryProvenance(currentDesired)
        ? withClasspilotLateSignInOrigin({
            desiredState,
            commandId: options.commandId,
          })
        : desiredState;
    },
  }).then((rows) => ({
    rows,
    rejectedStudentIds: studentIds.filter((studentId) =>
      !rows.some((row) => row.studentId === studentId)
    ),
  }));
}

export async function executeClasspilotCommand(options: {
  schoolId: string;
  actorId: string;
  teachingSessionId?: string | null;
  supervisionContextId?: string | null;
  targetScope: ClasspilotCommandTargetScope;
  subgroupId?: string | null;
  commandType: string;
  rawCommandPayload: any;
  targets: ResolvedClasspilotCommandTarget[];
  persistClassroomState?: boolean;
  stopAutomaticFlightPath?: { expectedRevision: number };
  supervisionActorIsAdmin?: boolean;
  contextAuthorityRevision?: string;
  routineReservation?: import("./classpilotToolsRoutines.js").RoutineReservation;
  originalTargetCommandId?: string;
  /** Exact, server-loaded failed control only. Never forward client payloads here. */
  controlRetry?: { id: string; expiresAt: Date };
  replayCommand?: import("../schema/classpilot.js").ClasspilotCommand;
  /** Shared screen only: each student's own part of the link, by student. Sent,
   * never stored. HTTP callers never forward this option. */
  openTabLinkParts?: ReadonlyMap<string, string>;
  /** Internal external-provider boundary; HTTP callers never forward this option. */
  resolveStudentClassroomSources?: (request: { schoolId: string; studentIds: string[] }) => Promise<import("./classpilotStudentClassroomAccess.js").StudentClassroomAccessSource[]>;
}) {
  if (options.stopAutomaticFlightPath && (
    options.commandType !== "remove-flight-path" || options.targetScope !== "class"
    || !options.teachingSessionId || options.supervisionContextId
    || !Number.isSafeInteger(options.stopAutomaticFlightPath.expectedRevision)
    || options.stopAutomaticFlightPath.expectedRevision < 0 || options.persistClassroomState === false
  )) {
    throw Object.assign(new Error("Stopping an automatic Flight Path requires its exact class session and revision"), { status: 400 });
  }
  const targetResolutionStartedAt = performance.now();
  let normalized = await normalizeCommandPayload(
    options.commandType,
    options.rawCommandPayload || {},
    options.schoolId,
    options.actorId,
    options.teachingSessionId || null,
    options.supervisionContextId || null,
  );
  if (options.replayCommand && options.routineReservation?.replayCommandId === options.replayCommand.id) {
    normalized = { extensionType: normalized.extensionType, payload: { ...(options.replayCommand.commandPayload as object), replayOfCommandId: options.replayCommand.id } };
  }
  let commandPayload = { ...normalized.payload };
  commandPayload = await prepareStudentClassroomAccessCommand({ schoolId: options.schoolId, actorId: options.actorId,
    teachingSessionId: options.teachingSessionId, supervisionContextId: options.supervisionContextId,
    contextAuthorityRevision: options.contextAuthorityRevision, targetScope: options.targetScope,
    targetStudentIds: options.targets.map(target => target.studentId) }, options.commandType, commandPayload,
    { resolveSources: options.resolveStudentClassroomSources });
  if (options.commandType === "lock-screen") {
    commandPayload = await prepareClassroomFocusCommand({ schoolId: options.schoolId, actorId: options.actorId,
      teachingSessionId: options.teachingSessionId, supervisionContextId: options.supervisionContextId,
      contextAuthorityRevision: options.contextAuthorityRevision, targetScope: options.targetScope,
      targetStudentIds: options.targets.map(target => target.studentId) }, commandPayload);
    normalized = { ...normalized, payload: commandPayload };
  }
  assertLegacyTabFocusNotRetired(options.commandType, commandPayload);
  const focusExact = options.commandType === "focus-tab" || options.commandType === "activate-tab";
  const focusNewAction = focusExact || (options.commandType === "open-tab" && commandPayload.focusAfterOpen === true);
  const lessonOpen = options.commandType === "open-tab" && typeof commandPayload.afterRestrictionCommandId === "string";
  if (lessonOpen && (options.targetScope !== "students" || !options.targets.length))
    throw Object.assign(new Error("Lesson opening requires explicit student recipients"), { status: 400, code: "LESSON_RECIPIENTS_REQUIRED" });
  if (focusExact) assertExactFocusTargetScope(options.commandType, options.targetScope,
    options.targets.map(target => target.studentId), commandPayload.tabTargets as ClasspilotExactTabTarget[]);
  // Poll close is bound to the immutable start-command target rows. Dashboard
  // selection is presentation state and must never widen, narrow, or redirect
  // the students whose poll overlay is being closed.
  const authoritativeRequestedTargets = normalized.extra?.pollCloseAuthority?.targets
    ?? options.targets;
  const exactTabAuthorization = options.commandType === "close-tabs"
    ? await authorizeExactTabClose({
        schoolId: options.schoolId,
        payload: commandPayload,
        targets: authoritativeRequestedTargets,
      })
    : { targets: authoritativeRequestedTargets, outcomes: [] as ExactTabOutcome[] };
  const effectiveTargets = options.commandType === "unlock-screen" && commandPayload.screenOnly === true
    ? await authorizeScreenOnlyUnlock({
        schoolId: options.schoolId,
        targets: exactTabAuthorization.targets,
    })
    : exactTabAuthorization.targets;
  const requiredToolsCapability = classpilotRequiredToolsCapability(options.commandType, commandPayload);
  if (requiredToolsCapability || focusNewAction) {
    const evidence = await readClasspilotRealtimeStatusBatch(options.schoolId, effectiveTargets.filter(target => target.available && target.studentSessionId && target.deviceId)
      .map(target => ({ studentId: target.studentId, studentSessionId: target.studentSessionId!, deviceId: target.deviceId! })));
    for (let index = 0; index < effectiveTargets.length; index++) {
      const target = effectiveTargets[index]!;
      if (!target.available) continue;
      const snapshot = evidence.get(target.studentId);
      if (snapshot?.status !== "hit" || !classpilotRealtimeFresh(snapshot.snapshot)
        || (requiredToolsCapability && !snapshot.snapshot.acceptedCapabilities?.includes(requiredToolsCapability))
        || (focusNewAction && (!focusAuthoringEnabled(options.schoolId) || !focusCapabilityAccepted(snapshot.snapshot.acceptedCapabilities ?? [])))) {
        effectiveTargets[index] = { ...target, available: false, stateAuthorized: false,
          unavailableReason: focusNewAction ? "TAB_ACTIVATE_CAPABILITY_REQUIRED" : `Unsupported client: ${requiredToolsCapability} is required` };
      }
    }
  }
  if (classpilotCommandPayloadRequiresPreciseCapability(options.commandType, commandPayload)) {
    // Precise restriction gate (roadmap PR 2), before the command row exists.
    // Only a live target whose fresh realtime snapshot shows
    // preciseRestrictionResourcesV1 among its ACCEPTED capabilities (never the
    // 32-capped raw advertisement) keeps its target. Every other target gets
    // no desired state, so no legacy projection can ever be produced for it:
    // an online client without the capability is "Unsupported client", and an
    // offline student is never deferred (there is no capability evidence to
    // defer on). A replayed payload whose entries no longer validate, or a
    // school whose rollout is off, refuses every target.
    const classroomScopeRequired = commandPayload.classroomScope !== undefined || commandPayload.classroomAccessV1 !== undefined;
    const preciseDeliverable = classpilotPreciseCommandPayloadValid(options.commandType, commandPayload)
      && preciseRestrictionResourcesActive(options.schoolId)
      && (!classroomScopeRequired || isClasspilotCapabilityActive(CLASSROOM_FOCUS_SCOPE_CAPABILITY, { schoolId: options.schoolId }));
    const preciseEvidence = preciseDeliverable
      ? await readClasspilotRealtimeStatusBatch(options.schoolId, effectiveTargets
        .filter((target) => target.available && target.studentSessionId && target.deviceId)
        .map((target) => ({ studentId: target.studentId, studentSessionId: target.studentSessionId!, deviceId: target.deviceId! })))
      : null;
    for (let index = 0; index < effectiveTargets.length; index++) {
      const target = effectiveTargets[index]!;
      const live = target.available && !!target.studentSessionId && !!target.deviceId;
      const read = preciseEvidence?.get(target.studentId);
      const capable = preciseDeliverable
        && live
        && read?.status === "hit"
        && classpilotRealtimeFresh(read.snapshot)
        && read.snapshot.acceptedCapabilities?.includes(PRECISE_RESTRICTION_RESOURCES_CAPABILITY) === true
        && (!classroomScopeRequired || read.snapshot.acceptedCapabilities?.includes(CLASSROOM_FOCUS_SCOPE_CAPABILITY) === true
          && read.snapshot.acceptedCapabilities?.includes("scopedAuthorityChecksV1") === true);
      if (capable) continue;
      effectiveTargets[index] = {
        ...target,
        available: false,
        stateAuthorized: false,
        lateSignInEligible: false,
        unavailableReason: !preciseDeliverable || live
          ? CLASSPILOT_PRECISE_RESTRICTION_TARGET_UNAVAILABLE_REASON
          : target.unavailableReason || "restriction_requires_online_student",
      };
    }
  }
  const issuedAt = new Date();
  const currentPageRequested = options.commandType === "lock-screen"
    && commandPayload.url === "CURRENT_URL";
  const deliveryPolicy: ClasspilotCommandDeliveryPolicy = currentPageRequested
    ? "transient_action"
    : classpilotCommandDeliveryPolicy(options.commandType);
  const requestedExpiresAt = currentPageRequested
    ? new Date(issuedAt.getTime() + CLASSPILOT_TRANSIENT_COMMAND_TTL_MS)
    : classpilotCommandExpiresAt(options.commandType, issuedAt, options.schoolId);
  const currentUrlResolution = currentPageRequested
    ? await resolveCurrentUrlLockTargets({
        schoolId: options.schoolId,
        targets: effectiveTargets,
      })
    : null;
  const offlinePolicy = applyOfflineRestrictionPolicy({
    schoolId: options.schoolId,
    commandType: options.commandType,
    deliveryPolicy,
    targets: currentUrlResolution?.targets ?? effectiveTargets,
  });
  const policyTargets = offlinePolicy.targets;
  if (deliveryPolicy === "persistent_control") {
    recordHeartbeatHotPathCounter("restrictionTargetsResolved", policyTargets.length);
    recordHeartbeatHotPathTiming(
      "restrictionTargetResolutionMs",
      performance.now() - targetResolutionStartedAt
    );
  }
  const ownUrlByStudent = currentUrlResolution?.urlByStudent
    ?? (options.openTabLinkParts && new Map(policyTargets.filter((target) => target.available).map((target) => [
      target.studentId,
      // Throws for a missing part: nobody is ever sent another student's link.
      openTabAddressForStudent(String(commandPayload.url), options.openTabLinkParts!.get(target.studentId) ?? ""),
    ])));
  const payloadByStudent = ownUrlByStudent
    ? new Map([...ownUrlByStudent].map(([studentId, url]) => [
        studentId,
        { ...commandPayload, url },
      ]))
    : undefined;
  const bindingExpectationByStudent = new Map<string,
    { kind: "signed_out" } | {
      kind: "exact";
      studentSessionId: string;
      deviceId: string;
    }>();
  for (const target of policyTargets) {
    if (target.stateAuthorized === false) continue;
    if (target.lateSignInEligible) {
      bindingExpectationByStudent.set(target.studentId, { kind: "signed_out" });
    } else if (target.studentSessionId && target.deviceId) {
      bindingExpectationByStudent.set(target.studentId, {
        kind: "exact",
        studentSessionId: target.studentSessionId,
        deviceId: target.deviceId,
      });
    }
  }
  // CURRENT_URL is an input sentinel, never durable command or desired state.
  // Only a non-sensitive marker is retained for audit/status; the observed URL
  // remains process-local until exact-bound last-mile delivery below.
  const storedCommandPayload = currentPageRequested
    ? Object.fromEntries(Object.entries(commandPayload).filter(([key]) => key !== "url"))
    : commandPayload;
  if (currentPageRequested) storedCommandPayload.currentPage = true;

  const created = await createClasspilotCommandWithTargets(
    {
      schoolId: options.schoolId,
      teachingSessionId: options.teachingSessionId || null,
      supervisionContextId: options.supervisionContextId || null,
      teacherId: options.actorId,
      targetScope: normalized.extra?.pollCloseAuthority
        ? normalized.extra.pollCloseAuthority.targetScope
        : options.targetScope,
      subgroupId: normalized.extra?.pollCloseAuthority
        ? normalized.extra.pollCloseAuthority.subgroupId
        : options.subgroupId || null,
      commandType: options.commandType,
      commandPayload: storedCommandPayload,
      requestedCount: policyTargets.length,
      unavailableCount: policyTargets.filter((target) => !target.available).length,
      expiresAt: options.controlRetry?.expiresAt ?? requestedExpiresAt,
    },
    policyTargets.map((target) => ({
      schoolId: options.schoolId,
      teachingSessionId: options.teachingSessionId || null,
      supervisionContextId: options.supervisionContextId || null,
      commandId: "",
      studentId: target.studentId,
      studentSessionId: target.studentSessionId,
      deviceId: target.deviceId,
      status: target.available ? "requested" : "unavailable",
      errorMessage: target.available ? null : target.unavailableReason || "Student unavailable",
      result: target.exactTabCloseVersion === 2
        ? { exactTabCloseVersion: 2 }
        : null,
    })),
    {
      authority: options.teachingSessionId ? {
        schoolId: options.schoolId,
        actorId: options.actorId,
        teachingSessionId: options.teachingSessionId,
      } : options.supervisionContextId ? {
        schoolId: options.schoolId,
        actorId: options.actorId,
        supervisionContextId: options.supervisionContextId,
        actorMayUseAdminAuthority: options.supervisionActorIsAdmin === true,
        contextAuthorityRevision: options.contextAuthorityRevision,
      } : undefined,
      pollMutation: normalized.extra?.pollMutation,
      routineReservation: options.routineReservation,
      originalTargetCommandId: options.originalTargetCommandId,
      freezeControlRetry: deliveryPolicy === "persistent_control" && options.persistClassroomState !== false
        && !options.stopAutomaticFlightPath && !options.routineReservation,
      retryControlCommandId: options.controlRetry?.id,
    }
  );
  // The locked authorizer caps delivery at the class/context deadline. Every
  // wire frame and local deadline check must use that committed expiry.
  const expiresAt = created.expiresAt;
  const committedCommandPayload = created.commandPayload
    && typeof created.commandPayload === "object"
    && !Array.isArray(created.commandPayload)
    ? created.commandPayload as Record<string, unknown>
    : storedCommandPayload;
  commandPayload = { ...committedCommandPayload };

  const committedTargetByStudent = new Map(
    created.targets.map((target) => [target.studentId, target])
  );
  let committedTargets: ResolvedClasspilotCommandTarget[] = policyTargets.map((target) => {
    const persisted = committedTargetByStudent.get(target.studentId);
    if (!persisted) {
      return {
        ...target,
        available: false,
        stateAuthorized: false,
        studentSessionId: null,
        deviceId: null,
        unavailableReason: "Command target was not committed",
      };
    }
    const authorityChanged = persisted.errorMessage?.includes("authority changed before dispatch") === true;
    return {
      ...target,
      studentSessionId: persisted.studentSessionId,
      deviceId: persisted.deviceId,
      available: persisted.status !== "unavailable",
      stateAuthorized: authorityChanged ? false : target.stateAuthorized,
      unavailableReason: persisted.errorMessage || target.unavailableReason,
      ...classpilotPersistedTargetAuthorityRevisions(persisted.result),
    };
  });

  const exactV2StudentIds = committedTargets
    .filter((target) => target.available && target.exactTabCloseVersion === 2)
    .map((target) => target.studentId);
  if (exactV2StudentIds.length > 0) {
    const revalidated = await revalidateClasspilotExactCommandTargetsForDispatch({
      schoolId: options.schoolId,
      commandId: created.id,
      studentIds: exactV2StudentIds,
    });
    const revalidatedByStudent = new Map(revalidated.map((target) => [target.studentId, target]));
    committedTargets = committedTargets.map((target) => {
      if (target.exactTabCloseVersion !== 2) return target;
      const persisted = revalidatedByStudent.get(target.studentId);
      if (!persisted || persisted.status === "unavailable") {
        return {
          ...target,
          available: false,
          stateAuthorized: false,
          unavailableReason: persisted?.errorMessage || "Exact tab authority changed before dispatch",
        };
      }
      return target;
    });
  }

  // A current-page Focus is inherently observation-bound. Persisting its
  // resolved URL would retain query/token material and could deliver it after
  // the student/session/device authority changes, so it is last-mile only.
  const shouldPersistBeforeDelivery = deliveryPolicy === "persistent_control"
    && !currentPageRequested;
  const stateAuthorizedTargets = committedTargets.filter((target) => target.stateAuthorized !== false);
  const durableMessageIdByStudent = new Map<string, string>();
  if (deliveryPolicy === "durable_message") {
    // The pending-message inbox is the durable authority. Persist once for
    // every authorized selected student even if no live device is reachable.
    for (const target of stateAuthorizedTargets) {
      const message = await createMessage({
        fromUserId: options.actorId,
        toStudentId: target.studentId,
        commandId: created.id,
        teachingSessionId: created.teachingSessionId,
        supervisionContextId: created.supervisionContextId,
        message: commandPayload.message,
        isAnnouncement: false,
      }, options.schoolId);
      durableMessageIdByStudent.set(target.studentId, message.id);
    }
  }
  const persistenceStartedAt = performance.now();
  let persistence: {
    rows: ClasspilotStudentControlState[];
    rejectedStudentIds: string[];
  };
  try {
    // Retry creation already advanced the exact saved snapshot atomically.
    // Applying its payload a second time could overwrite a newer control.
    persistence = created.retryStates
      ? { rows: created.retryStates, rejectedStudentIds: [] }
      : ["focus-tab", "stop-focus"].includes(options.commandType)
      ? { rows: (await Promise.all(committedTargets.map(target => getClasspilotStudentControlState(options.schoolId, target.studentId))))
        .filter((row): row is ClasspilotStudentControlState => !!row
          && row.teachingSessionId === (options.teachingSessionId || null)
          && row.supervisionContextId === (options.supervisionContextId || null)
          && (options.commandType === "stop-focus" || row.sourceCommandId === created.id)), rejectedStudentIds: [] }
      : shouldPersistBeforeDelivery
      && options.persistClassroomState !== false
      && options.teachingSessionId
      ? await persistActiveState({
          schoolId: options.schoolId,
          teachingSessionId: options.teachingSessionId,
          teacherId: options.actorId,
          commandId: created.id,
          commandType: options.commandType,
          payload: commandPayload,
          targets: stateAuthorizedTargets,
          deferredStudentIds: offlinePolicy.deferredStudentIds,
          bindingExpectationByStudent,
          stopAutomaticFlightPath: options.stopAutomaticFlightPath,
        })
      : shouldPersistBeforeDelivery
        && options.persistClassroomState !== false
        && options.supervisionContextId
        ? await persistActiveSupervisionState({
            schoolId: options.schoolId,
            supervisionContextId: options.supervisionContextId,
            commandId: created.id,
            commandType: options.commandType,
            payload: commandPayload,
            targets: stateAuthorizedTargets,
            actorId: options.actorId,
            actorIsAdmin: options.supervisionActorIsAdmin === true,
            deferredStudentIds: offlinePolicy.deferredStudentIds,
            bindingExpectationByStudent,
          })
      : { rows: [], rejectedStudentIds: [] };
  } finally {
    if (shouldPersistBeforeDelivery) {
      recordHeartbeatHotPathTiming(
        "restrictionPersistenceMs",
        performance.now() - persistenceStartedAt
      );
    }
  }
  if (shouldPersistBeforeDelivery && persistence.rows.length > 0) {
    recordHeartbeatHotPathCounter("restrictionPersistedTargets", persistence.rows.length);
  }
  if (persistence.rejectedStudentIds.length > 0) {
    const rejectionReason = options.stopAutomaticFlightPath
      ? "Automatic Flight Path already inactive, supervised elsewhere, or replaced by a teacher's manual choice"
      : "Student binding changed before desired state was persisted";
    await markClasspilotCommandTargetsUnavailable(
      created.id,
      persistence.rejectedStudentIds,
      rejectionReason,
    );
    const rejected = new Set(persistence.rejectedStudentIds);
    committedTargets = committedTargets.map((target) => rejected.has(target.studentId)
      ? {
          ...target,
          available: false,
          stateAuthorized: false,
          studentSessionId: null,
          deviceId: null,
          unavailableReason: rejectionReason,
        }
      : target
    );
  }
  const controlStateRows = persistence.rows;
  const controlStateIds = new Set(controlStateRows.map((row) => row.studentId));
  if (options.stopAutomaticFlightPath) {
    // The session stop removes automatic-origin paths only. A later manual
    // path must never receive the generic remove-flight-path extension action.
    const unchanged = committedTargets.filter(target => target.available && !controlStateIds.has(target.studentId));
    if (unchanged.length) {
      const reason = "Automatic Flight Path already inactive or replaced by a teacher's manual choice";
      await markClasspilotCommandTargetsUnavailable(created.id, unchanged.map(target => target.studentId), reason);
      const unchangedIds = new Set(unchanged.map(target => target.studentId));
      committedTargets = committedTargets.map(target => unchangedIds.has(target.studentId)
        ? { ...target, available: false, stateAuthorized: false, studentSessionId: null, deviceId: null, unavailableReason: reason }
        : target);
    }
  }
  const screenshotPolicyRefreshPromise = options.teachingSessionId
    && controlStateRows.length > 0
    ? nudgeClasspilotScreenshotPolicyRefresh({
        schoolId: options.schoolId,
        teachingSessionId: options.teachingSessionId,
        studentIds: controlStateRows.map((row) => row.studentId),
        reason: "scope_changed",
      }).catch(() => 0)
    : Promise.resolve(0);
  const deferredRows = controlStateRows.filter((row) =>
    readClasspilotLateSignInDeliveryProvenance(row.desiredState)
  );
  const createdDeferredCount = deferredRows.filter((row) =>
    offlinePolicy.deferredStudentIds.has(row.studentId)
  ).length;
  if (createdDeferredCount > 0) {
    recordHeartbeatHotPathCounter("lateSignInDeferredCreated", createdDeferredCount);
  }
  const deferredIds = new Set(deferredRows.map((row) => row.studentId));
  const restrictionAuthGateActive = isClasspilotCapabilityActive(
    "restrictionAuthPassThroughV1",
    { schoolId: options.schoolId }
  );
  const ssoPolicyPromise = getClasspilotSsoPolicyForSchool(options.schoolId);
  const authRelevantIds = new Set(controlStateRows.flatMap((row) => {
    const restrictions = serializeClasspilotStudentControlState(row).restrictions;
    return (
      restrictions.flightPath.active
      || (restrictions.screenLock.active && !!restrictions.screenLock.url)
    ) ? [row.studentId] : [];
  }));
  if (currentPageRequested) {
    for (const target of committedTargets) {
      if (target.available && target.studentSessionId && target.deviceId) {
        authRelevantIds.add(target.studentId);
      }
    }
  }
  const capabilityObservedIds = new Set([...deferredIds, ...authRelevantIds]);
  if (focusNewAction || lessonOpen || options.commandType === "stop-focus"
    || controlStateRows.some(row => normalizeClasspilotRestrictions(
      focusRecord(row.desiredState).restrictions).focus?.active))
    for (const target of committedTargets) if (target.available && target.studentSessionId && target.deviceId) capabilityObservedIds.add(target.studentId);
  if (requiredToolsCapability) for (const target of committedTargets) {
    if (target.available && target.studentSessionId && target.deviceId) capabilityObservedIds.add(target.studentId);
  }
  const [ssoPolicy, capabilityRealtime] = await Promise.all([
    ssoPolicyPromise,
    capabilityObservedIds.size > 0
      ? readClasspilotRealtimeStatusBatch(
          options.schoolId,
          committedTargets.filter((target) =>
            capabilityObservedIds.has(target.studentId)
            && target.available
            && target.studentSessionId
            && target.deviceId
          ).map((target) => ({
            studentId: target.studentId,
            studentSessionId: target.studentSessionId!,
            deviceId: target.deviceId!,
          }))
        )
      : Promise.resolve(new Map()),
  ]);
  const gateActive = isClasspilotCapabilityActive(
    "lateSignInRestrictionSsoV1",
    { schoolId: options.schoolId }
  );
  const targetByStudent = new Map(committedTargets.map((target) => [target.studentId, target]));
  const authUnavailableReasons = new Map<string, string>();
  const restrictionEnforcementStartedAt = performance.now();
  const studentClassroomApprovalByStudent = new Map(await Promise.all(controlStateRows.map(async row =>
    [row.studentId, await studentClassroomAccessApprovalForState(row)] as const)));
  const classroomStateByStudent = new Map(controlStateRows.flatMap((row) => {
    const target = targetByStudent.get(row.studentId);
    const read = capabilityRealtime.get(row.studentId);
    const snapshot = read?.status === "hit" && classpilotRealtimeFresh(read.snapshot)
      ? read.snapshot
      : null;
    const delivered = serializeClasspilotStudentControlStateForDelivery({
      state: row,
      studentClassroomAccessApproved: studentClassroomApprovalByStudent.get(row.studentId),
      gateActive,
      acceptedCapabilities: snapshot?.acceptedCapabilities ?? [],
      exactBinding: target?.studentSessionId && target.deviceId
        ? {
            schoolId: options.schoolId,
            studentId: target.studentId,
            studentSessionId: target.studentSessionId,
            deviceId: target.deviceId,
          }
        : null,
      authPassThrough: {
        gateActive: restrictionAuthGateActive,
        policyRevision: ssoPolicy.revision,
        policy: ssoPolicy.policy,
      },
    });
    if (
      delivered.withheldReason === "restriction_auth_update_required"
      && options.commandType !== "stop-focus"
      && target?.studentSessionId
      && target.deviceId
    ) {
      authUnavailableReasons.set(
        row.studentId,
        snapshot
          ? "Extension update required for sign-in-safe Focus or Flight Path"
          : "Extension capability status unavailable; reconnect or update before applying this restriction"
      );
    }
    // A snapshot this image cannot deliver must never leave its live target
    // "requested": mark it unavailable with the capability it needs.
    if (
      delivered.withheldReason === "precise_restriction_capability_required"
      && options.commandType !== "stop-focus"
      && target?.studentSessionId
      && target.deviceId
    ) {
      authUnavailableReasons.set(
        row.studentId,
        CLASSPILOT_PRECISE_RESTRICTION_TARGET_UNAVAILABLE_REASON
      );
    }
    if (delivered.withheldReason === "late_sign_in_capability_required") {
      recordHeartbeatHotPathCounter("lateSignInDeliveryWithheld");
    } else if (delivered.classroomState?.deliveryContext?.lateSignInRestrictionSso) {
      recordHeartbeatHotPathCounter("lateSignInCapableDelivery");
    }
    return delivered.classroomState ? [[row.studentId, delivered.classroomState] as const] : [];
  }));
  const currentPageAuthEnvelope = currentPageRequested
    ? classpilotRestrictionAuthPassThroughEnvelope({
        gateActive: restrictionAuthGateActive,
        policyRevision: ssoPolicy.revision,
        policy: ssoPolicy.policy,
      })
    : null;
  if (currentPageAuthEnvelope) {
    for (const target of committedTargets) {
      if (!target.available || !target.studentSessionId || !target.deviceId) continue;
      const read = capabilityRealtime.get(target.studentId);
      const snapshot = read?.status === "hit" && classpilotRealtimeFresh(read.snapshot)
        ? read.snapshot
        : null;
      if (!snapshot?.acceptedCapabilities.includes("restrictionAuthPassThroughV1")) {
        authUnavailableReasons.set(
          target.studentId,
          snapshot
            ? "Extension update required for sign-in-safe Focus or Flight Path"
            : "Extension capability status unavailable; reconnect or update before applying this restriction"
        );
      }
    }
  }
  if (shouldPersistBeforeDelivery) {
    recordHeartbeatHotPathTiming(
      "restrictionEnforcementMs",
      performance.now() - restrictionEnforcementStartedAt
    );
    recordHeartbeatHotPathCounter(
      "restrictionEnforcedTargets",
      classroomStateByStudent.size
    );
  }
  if (authUnavailableReasons.size > 0) {
    await markClasspilotCommandTargetsUnavailableWithReasons(
      created.id,
      authUnavailableReasons.keys(),
      authUnavailableReasons
    );
    committedTargets = committedTargets.map((target) => (
      authUnavailableReasons.has(target.studentId)
        ? {
            ...target,
            available: false,
            unavailableReason: authUnavailableReasons.get(target.studentId),
          }
        : target
    ));
  }
  // Delivery authority is copied from the transactionally persisted command
  // header. It must never be recomputed from mutable dashboard selection state.
  const commandAuthority = classpilotCommandAuthorityEnvelope(created);

  const sentTargets: ResolvedClasspilotCommandTarget[] = [];
  const deliveryCandidates: ResolvedClasspilotCommandTarget[] = [];
  const remotePublications: PublishWSBatchItem[] = [];
  const lateAuthUnavailableStudentIds = new Set<string>();
  const restrictionFanoutStartedAt = performance.now();
  const localDeliveryStartedAt = performance.now();
  let localDeliverySucceeded = false;
  try {
    const availableTargets = committedTargets.filter(target => target.available && target.studentSessionId && target.deviceId);
    const plainOpenTab = isClasspilotPlainOpenTab(created.commandType, created.commandPayload)
      && classpilotPlainOpenTabTargetsEligible(availableTargets) && !options.replayCommand
      && availableTargets.every(target => isClasspilotPlainOpenTabTargetMetadata(committedTargetByStudent.get(target.studentId)?.result))
      && !!created.expiresAt && Number.isFinite(created.expiresAt.getTime())
      && !shouldPersistBeforeDelivery && !focusNewAction && !lessonOpen && !currentPageRequested
      && !requiredToolsCapability && controlStateIds.size === 0 && classroomStateByStudent.size === 0;
    const authorizedDeliveries = plainOpenTab
      ? (await withClasspilotPlainOpenTabDeliveryBatch({ schoolId: options.schoolId, commandId: created.id,
          targets: availableTargets.map(target => ({ schoolId: options.schoolId, studentId: target.studentId,
            studentSessionId: target.studentSessionId!, deviceId: target.deviceId!, originalTarget: target })),
        }, (binding, authority) => {
          const target = binding.originalTarget;
          const message = classpilotCommandFrameForTarget(options.schoolId, "open-tab", normalized.extensionType,
            { ...(authority.command.commandPayload as Record<string, unknown>),
              ...(payloadByStudent ? { url: payloadByStudent.get(target.studentId)!.url } : {}),
              commandId: authority.command.id }, target,
            { policy: deliveryPolicy, expiresAt: new Date(authority.expiresAt) }, undefined,
            classpilotCommandAuthorityEnvelope(authority.command));
          if (!message) return null;
          const exactTarget = { kind: "student-binding" as const, schoolId: options.schoolId,
            studentId: binding.studentId, studentSessionId: binding.studentSessionId, deviceId: binding.deviceId };
          const publication = copyPlainOpenTabPublication({ target: exactTarget, message });
          if (!authority.isCurrent()) return null;
          sendToStudentBindingLocal(exactTarget, publication.message);
          return { target: Object.freeze({ ...target }), publication };
        })).map((outcome, index) => {
          if (outcome.authorized) return outcome.value;
          if (outcome.reason === "authority") {
            const target = availableTargets[index]!;
            authUnavailableReasons.set(target.studentId, "Classroom command authority changed before delivery");
            lateAuthUnavailableStudentIds.add(target.studentId);
          }
          return null;
        })
      : await withClasspilotStudentControlDeliveryBatch(
      options.schoolId,
      committedTargets
        .filter((target) =>
          target.available
          && target.studentSessionId
          && target.deviceId
        ),
      target => target.studentId,
      async (target) => {
          // A durable row that still carries deferred origin must never fall
          // back to the raw legacy command envelope. That would bypass the
          // same capability gate that withheld its authoritative snapshot.
          if (
            controlStateIds.has(target.studentId)
            && !classroomStateByStudent.has(target.studentId)
            && options.commandType !== "stop-focus"
          ) {
            return null;
          }
          const classroomState = classroomStateByStudent.get(target.studentId);
          const capabilityRead = capabilityRealtime.get(target.studentId);
          const capabilitySnapshot = capabilityRead?.status === "hit"
            && classpilotRealtimeFresh(capabilityRead.snapshot)
            ? capabilityRead.snapshot
            : null;
          const baseExactTarget = {
            kind: "student-binding" as const,
            schoolId: options.schoolId,
            studentId: target.studentId,
            studentSessionId: target.studentSessionId!,
            deviceId: target.deviceId!,
          };
          const authorityStartedAt = performance.now();
          let deliveryAuthorityExpiresAt: number | null = null;
          const deliveryAuthority = await withClasspilotStudentControlDeliveryAuthority(
            baseExactTarget,
            async (transactionDb) => {
              // Local dispatch uses the same persisted actor/owner/deadline
              // fence as a delayed cross-task relay, while the cohort still
              // holds every target's student-control lock.
              const relayAuthority = await classpilotStudentRelayMessageAllowed(baseExactTarget, {
                commandId: created.id, authority: commandAuthority.authority,
              }, transactionDb);
              if (!relayAuthority) return { kind: "unavailable" as const,
                reason: "Classroom command authority changed before delivery", authCapabilityMissing: false };
              deliveryAuthorityExpiresAt = relayAuthority.expiresAt;
              if (lessonOpen) {
                if (created.teachingSessionId && !await isAuthorizedClasspilotSessionStaff(created.schoolId, created.teachingSessionId, created.teacherId, transactionDb))
                  return { kind: "unavailable" as const, reason: "LESSON_RESTRICTION_PREREQUISITE_STALE", authCapabilityMissing: false };
                const { classpilotRestrictionPrerequisiteCurrent } = await import("./classpilotLessonPrerequisites.js");
                if (!Number.isSafeInteger(target.controlRevision)
                  || !(await classpilotRestrictionPrerequisiteCurrent(transactionDb, created,
                    { ...target, status: "requested" }, String(commandPayload.afterRestrictionCommandId), target.contextAuthorityRevision)))
                  return { kind: "unavailable" as const, reason: "LESSON_RESTRICTION_PREREQUISITE_STALE", authCapabilityMissing: false };
                if (created.supervisionContextId) {
                  try { await requireScheduledClassroomContext({ schoolId: created.schoolId, supervisionContextId: created.supervisionContextId,
                    actorId: created.teacherId, contextAuthorityRevision: target.contextAuthorityRevision, lock: true }, transactionDb); }
                  catch { return { kind: "unavailable" as const, reason: "LESSON_RESTRICTION_PREREQUISITE_STALE", authCapabilityMissing: false }; }
                }
                await lockClasspilotSsoPolicyDeliveryAuthority(created.schoolId, transactionDb);
                const current = await getClasspilotStudentControlState(created.schoolId, target.studentId, transactionDb);
                const policy = await getClasspilotSsoPolicyForSchool(created.schoolId, transactionDb);
                const delivered = current && serializeClasspilotStudentControlStateForDelivery({ state: current, gateActive,
                  studentClassroomAccessApproved: await studentClassroomAccessApprovalForState(current),
                  acceptedCapabilities: capabilitySnapshot?.acceptedCapabilities ?? [], exactBinding: baseExactTarget,
                  authPassThrough: { gateActive: isClasspilotCapabilityActive("restrictionAuthPassThroughV1", { schoolId: created.schoolId }),
                    policyRevision: policy.revision, policy: policy.policy } });
                if (!delivered?.classroomState || delivered.withheld)
                  return { kind: "unavailable" as const, reason: "LESSON_RESTRICTION_SNAPSHOT_UNSUPPORTED", authCapabilityMissing: false };
              }
              if (requiredToolsCapability && !capabilitySnapshot?.acceptedCapabilities?.includes(requiredToolsCapability)) {
                return { kind: "unavailable" as const, reason: `Unsupported client: ${requiredToolsCapability} is required`, authCapabilityMissing: false };
              }
              if (focusNewAction && (!focusAuthoringEnabled(options.schoolId)
                || !focusCapabilityAccepted(capabilitySnapshot?.acceptedCapabilities ?? [])
                || !(await hasCurrentClasspilotStudentControlAuthority({ schoolId: options.schoolId,
                  studentId: target.studentId, teachingSessionId: created.teachingSessionId,
                  supervisionContextId: created.supervisionContextId,
                  ownershipRevision: target.controlRevision }, transactionDb)))) {
                return { kind: "unavailable" as const, reason: "Focus authority changed before delivery", authCapabilityMissing: false };
              }
              if (target.scheduledAuthorityRevision !== undefined && created.supervisionContextId) {
                try {
                  await requireScheduledClassroomContext({ schoolId: options.schoolId, supervisionContextId: created.supervisionContextId,
                    actorId: created.teacherId, lock: true }, transactionDb);
                } catch {
                  return { kind: "unavailable" as const, reason: "Scheduled classroom authority changed before delivery", authCapabilityMissing: false };
                }
                if (!(await hasCurrentClasspilotStudentControlAuthority({ schoolId: options.schoolId, studentId: target.studentId,
                  supervisionContextId: created.supervisionContextId, ownershipRevision: target.scheduledAuthorityRevision }, transactionDb))) {
                  return { kind: "unavailable" as const, reason: "Scheduled classroom authority changed before delivery", authCapabilityMissing: false };
                }
              }
              if (!currentPageRequested && !controlStateIds.has(target.studentId)) {
                return {
                  kind: "ready" as const,
                  classroomState: undefined,
                  authPassThrough: undefined,
                  controlRevision: undefined,
                  restrictionExpiresAt: undefined,
                };
              }
              await lockClasspilotSsoPolicyDeliveryAuthority(
                options.schoolId,
                transactionDb
              );
              if (!currentPageRequested) {
                const [currentControlState, currentSsoPolicy] = await Promise.all([
                  getClasspilotStudentControlState(
                    options.schoolId,
                    target.studentId,
                    transactionDb
                  ),
                  getClasspilotSsoPolicyForSchool(options.schoolId, transactionDb),
                ]);
                if (
                  !currentControlState
                  || currentControlState.revision !== (classroomState?.revision
                    ?? (options.commandType === "stop-focus" ? controlStateRows.find(row => row.studentId === target.studentId)?.revision : undefined))
                ) {
                  return {
                    kind: "unavailable" as const,
                    reason: "Classroom restriction changed before exact delivery",
                  };
                }
                const delivered = serializeClasspilotStudentControlStateForDelivery({
                  state: currentControlState,
                  studentClassroomAccessApproved: await studentClassroomAccessApprovalForState(currentControlState),
                  gateActive,
                  acceptedCapabilities: capabilitySnapshot?.acceptedCapabilities ?? [],
                  exactBinding: baseExactTarget,
                  authPassThrough: {
                    gateActive: isClasspilotCapabilityActive(
                      "restrictionAuthPassThroughV1",
                      { schoolId: options.schoolId }
                    ),
                    policyRevision: currentSsoPolicy.revision,
                    policy: currentSsoPolicy.policy,
                  },
                });
                if (!delivered.classroomState || delivered.withheld) {
                  if (options.commandType === "stop-focus") {
                    const cleanup = await prepareClasspilotFocusCleanupFrame(transactionDb, currentControlState,
                      baseExactTarget, capabilitySnapshot?.acceptedCapabilities ?? []);
                    if (cleanup) return { kind: "focus_cleanup" as const, message: { ...cleanup,
                      commandId: created.id, command: { ...cleanup.command, commandId: created.id } } };
                  }
                  return {
                    kind: "unavailable" as const,
                    reason: delivered.withheldReason === "restriction_auth_update_required"
                      ? capabilitySnapshot
                        ? "Extension update required for sign-in-safe Focus or Flight Path"
                        : "Extension capability status unavailable; reconnect or update before applying this restriction"
                      : delivered.withheldReason === "student_classroom_access_unavailable"
                        ? "Classroom access approval or permissions changed; review the selected students again"
                      : delivered.withheldReason === "precise_restriction_capability_required"
                        ? CLASSPILOT_PRECISE_RESTRICTION_TARGET_UNAVAILABLE_REASON
                        : "Extension update required before applying this restriction",
                    authCapabilityMissing:
                      delivered.withheldReason === "restriction_auth_update_required",
                  };
                }
                return {
                  kind: "ready" as const,
                  classroomState: delivered.classroomState,
                  studentClassroomAccessApprovalKey: studentClassroomAccessApprovalKeyForState(currentControlState),
                  authPassThrough: undefined,
                  controlRevision: undefined,
                  restrictionExpiresAt: undefined,
                };
              }
              if (!Number.isSafeInteger(target.controlRevision)) {
                return {
                  kind: "unavailable" as const,
                  reason: "Focus authority changed before exact delivery",
                };
              }
              const [currentControlState, currentSsoPolicy] = await Promise.all([
                getClasspilotStudentControlState(
                  options.schoolId,
                  target.studentId,
                  transactionDb
                ),
                getClasspilotSsoPolicyForSchool(options.schoolId, transactionDb),
              ]);
              if (
                !currentControlState
                || currentControlState.revision !== target.controlRevision
                || currentControlState.teachingSessionId !== created.teachingSessionId
                || currentControlState.supervisionContextId !== created.supervisionContextId
              ) {
                return {
                  kind: "unavailable" as const,
                  reason: "Focus authority changed before exact delivery",
                };
              }
              const restrictionExpiresAt = [
                currentControlState.scheduledEndAt,
                currentControlState.hardExpiresAt,
              ]
                .filter((value): value is Date => value instanceof Date)
                .sort((left, right) => left.getTime() - right.getTime())[0];
              if (!restrictionExpiresAt || restrictionExpiresAt.getTime() <= Date.now()) {
                return {
                  kind: "unavailable" as const,
                  reason: "Focus classroom authority has expired",
                };
              }
              const currentPageUrl = payloadByStudent?.get(target.studentId)?.url;
              if (typeof currentPageUrl !== "string" || !currentPageUrl) {
                return {
                  kind: "unavailable" as const,
                  reason: "Current page is no longer available for exact delivery",
                };
              }
              // The observed URL stays process-local, but the school SSO policy
              // can change after that observation. Re-evaluate it under the
              // same shared policy lock used to build the delivery envelope so
              // a newly approved IdP/callback URL can never become a Focus.
              if (
                classpilotSsoPolicyApprovesObservedUrl(
                  currentPageUrl,
                  currentSsoPolicy.policy
                )
              ) {
                return {
                  kind: "unavailable" as const,
                  reason: "Current page is an authentication URL and cannot become a Focus",
                };
              }
              const authPassThrough = classpilotRestrictionAuthPassThroughEnvelope({
                gateActive: isClasspilotCapabilityActive(
                  "restrictionAuthPassThroughV1",
                  { schoolId: options.schoolId }
                ),
                policyRevision: currentSsoPolicy.revision,
                policy: currentSsoPolicy.policy,
              });
              if (
                authPassThrough
                && !capabilitySnapshot?.acceptedCapabilities.includes(
                  "restrictionAuthPassThroughV1"
                )
              ) {
                return {
                  kind: "unavailable" as const,
                  reason: capabilitySnapshot
                    ? "Extension update required for sign-in-safe Focus or Flight Path"
                    : "Extension capability status unavailable; reconnect or update before applying this restriction",
                  authCapabilityMissing: true as const,
                };
              }
              return {
                kind: "ready" as const,
                classroomState: undefined,
                controlRevision: currentControlState.revision,
                restrictionExpiresAt,
                authPassThrough: authPassThrough || undefined,
                legacyFocusCleanup: await prepareClasspilotFocusCleanupFrame(transactionDb, currentControlState,
                  baseExactTarget, capabilitySnapshot?.acceptedCapabilities ?? []),
              };
            },
            (_claimed, prepared) => prepared
          );
          if (shouldPersistBeforeDelivery || currentPageRequested) {
            recordHeartbeatHotPathCounter("restrictionAuthorityChecks");
            recordHeartbeatHotPathTiming(
              "restrictionAuthorityLockMs",
              performance.now() - authorityStartedAt
            );
          }
          if (!deliveryAuthority.authorized) return null;
          if (deliveryAuthorityExpiresAt !== null && deliveryAuthorityExpiresAt <= Date.now()) return null;
          const currentPageAuthority = deliveryAuthority.value;
          if (currentPageAuthority.kind === "focus_cleanup") return { target,
            publication: { target: baseExactTarget, message: currentPageAuthority.message } };
          if (currentPageAuthority.kind === "unavailable") {
            authUnavailableReasons.set(target.studentId, currentPageAuthority.reason);
            lateAuthUnavailableStudentIds.add(target.studentId);
            // Durable-state serialization records its own withheld inspection.
            // The transient CURRENT_URL path has no durable serializer, so it
            // records the aggregate outcome here instead.
            if (currentPageRequested && currentPageAuthority.authCapabilityMissing) {
              recordHeartbeatHotPathCounter("restrictionAuthDeliveryWithheld");
            }
            return null;
          }
          const authoritativeClassroomState = currentPageAuthority.classroomState
            ?? classroomState;
          const requiredCapabilities = [
            ...(deferredIds.has(target.studentId)
              ? ["lateSignInRestrictionSsoV1" as const]
              : []),
            ...(authoritativeClassroomState?.authPassThrough
              ? ["restrictionAuthPassThroughV1" as const]
              : []),
            ...(currentPageAuthority.authPassThrough
              ? ["restrictionAuthPassThroughV1" as const]
              : []),
            ...(classpilotControlStateRequiresPreciseCapability(authoritativeClassroomState)
              ? [PRECISE_RESTRICTION_RESOURCES_CAPABILITY]
              : []),
            ...(authoritativeClassroomState?.restrictions.screenLock.classroomScope !== undefined || committedCommandPayload.classroomAccessV1 !== undefined
              ? [CLASSROOM_FOCUS_SCOPE_CAPABILITY] : []),
            ...(committedCommandPayload.classroomAccessV1 !== undefined ? [PRECISE_RESTRICTION_RESOURCES_CAPABILITY] : []),
            ...(focusNewAction || authoritativeClassroomState?.restrictions.focus?.active
              ? [FOCUS_TAB_CAPABILITY] : []),
          ];
          const deduplicatedRequiredCapabilities = [...new Set(requiredCapabilities)];
          const requiredCapability = deduplicatedRequiredCapabilities.at(-1);
          const message = classpilotCommandFrameForTarget(
            options.schoolId,
            options.commandType,
            normalized.extensionType,
            {
              ...committedCommandPayload,
              ...(payloadByStudent?.get(target.studentId)?.url
                ? { url: payloadByStudent.get(target.studentId)!.url, currentPage: undefined }
                : {}),
              commandId: created.id,
              messageId: durableMessageIdByStudent.get(target.studentId),
            },
            target,
            {
              policy: deliveryPolicy,
              expiresAt,
              ...(requiredCapability
                ? {
                    requiredCapability,
                    requiredCapabilities: deduplicatedRequiredCapabilities,
                  }
                : {}),
              ...(currentPageRequested
                ? {
                    currentPage: true,
                    exactBindingControlRevision: currentPageAuthority.controlRevision,
                    restrictionExpiresAt: currentPageAuthority.restrictionExpiresAt,
                    authPassThrough: currentPageAuthority.authPassThrough,
                  }
                : {}),
            },
            authoritativeClassroomState,
            commandAuthority
          );
          if (!message) return null;
          if (expiresAt && expiresAt.getTime() <= Date.now()) return null;
          if (deliveryAuthorityExpiresAt !== null && deliveryAuthorityExpiresAt <= Date.now()) return null;

          const exactTarget = {
            ...baseExactTarget,
            ...("studentClassroomAccessApprovalKey" in currentPageAuthority && currentPageAuthority.studentClassroomAccessApprovalKey
              ? { requiredStudentClassroomApprovalKey: currentPageAuthority.studentClassroomAccessApprovalKey } : {}),
            ...(requiredCapability
              ? {
                  requiredCapability,
                  requiredCapabilities: deduplicatedRequiredCapabilities,
                }
              : {}),
          };
          // Current-page Focus deliberately has no persisted URL or full
          // snapshot. Release a retired foreground-tab assignment first using
          // its removal-only envelope, never a screenLock:false snapshot which
          // could undo the transient website restriction.
          const legacyFocusCleanup = "legacyFocusCleanup" in currentPageAuthority
            ? currentPageAuthority.legacyFocusCleanup : null;
          if (legacyFocusCleanup) sendToStudentBindingLocal(baseExactTarget, legacyFocusCleanup);
          sendToStudentBindingLocal(exactTarget, message, {
            requiredCapability: exactTarget.requiredCapability,
            requiredCapabilities: exactTarget.requiredCapabilities,
            requiredStudentClassroomApprovalKey: exactTarget.requiredStudentClassroomApprovalKey,
          });
          return {
            target,
            ...(legacyFocusCleanup ? { cleanupPublication: {
              target: baseExactTarget, message: legacyFocusCleanup,
            } satisfies PublishWSBatchItem } : {}),
            publication: { target: exactTarget, message } satisfies PublishWSBatchItem,
          };
        }
    );
    if (lateAuthUnavailableStudentIds.size > 0) {
      await markClasspilotCommandTargetsUnavailableWithReasons(
        created.id,
        lateAuthUnavailableStudentIds,
        authUnavailableReasons
      );
      committedTargets = committedTargets.map((target) => (
        lateAuthUnavailableStudentIds.has(target.studentId)
          ? {
              ...target,
              available: false,
              unavailableReason: authUnavailableReasons.get(target.studentId),
            }
          : target
      ));
    }
    for (const delivery of authorizedDeliveries) {
      if (!delivery) continue;
      deliveryCandidates.push(delivery.target);
      if ("cleanupPublication" in delivery && delivery.cleanupPublication)
        remotePublications.push(delivery.cleanupPublication);
      remotePublications.push(delivery.publication);
    }
    localDeliverySucceeded = true;
  } finally {
    recordCommandHotPathPhase(
      "command_local_delivery",
      performance.now() - localDeliveryStartedAt,
      { success: localDeliverySucceeded, items: deliveryCandidates.length }
    );
  }

  const redisPublishStartedAt = performance.now();
  let redisPublishSucceeded = false;
  let publicationResults: boolean[] = [];
  try {
    publicationResults = await publishWSBatch(remotePublications);
    redisPublishSucceeded = publicationResults.every(Boolean);
  } finally {
    recordCommandHotPathPhase(
      "command_redis_batch",
      performance.now() - redisPublishStartedAt,
      { success: redisPublishSucceeded, items: remotePublications.length }
    );
  }
  if (shouldPersistBeforeDelivery) {
    recordHeartbeatHotPathCounter("restrictionFanoutTargets", deliveryCandidates.length);
    recordHeartbeatHotPathTiming(
      "restrictionFanoutMs",
      performance.now() - restrictionFanoutStartedAt
    );
  }

  // `sent` records that this process attempted dispatch for a valid available
  // target, matching the established command contract. Local socket presence
  // and Redis subscriber count do not prove device receipt; received/completed
  // ACKs remain separately authoritative. Batch failures stay visible in the
  // phase metrics without changing the persisted dispatch-attempt semantics.
  sentTargets.push(...deliveryCandidates);

  const markSentStartedAt = performance.now();
  let markSentSucceeded = false;
  try {
    await markClasspilotCommandTargetsSent(
      created.id,
      sentTargets.map((target) => target.deviceId!).filter(Boolean)
    );
    markSentSucceeded = true;
  } finally {
    recordCommandHotPathPhase(
      "command_mark_sent",
      performance.now() - markSentStartedAt,
      { success: markSentSucceeded, items: sentTargets.length }
    );
  }
  if (options.commandType === "student-sign-out" && (options.teachingSessionId || options.supervisionContextId)) {
    // Every committed target that still holds an exact session binding is
    // ended, whether or not a device frame could be built or delivered. The
    // session end is the sign-out; delivery only tells a live device sooner.
    await endStudentSessionsForSignOut({
      schoolId: options.schoolId,
      teachingSessionId: options.teachingSessionId || undefined,
      supervisionContextId: options.supervisionContextId || undefined,
      actorId: options.actorId,
      commandId: created.id,
      targets: committedTargets.filter((target) => target.available && target.studentSessionId && target.deviceId),
      requestedCount: committedTargets.length,
    });
  }
  if (
    !shouldPersistBeforeDelivery
    && !currentPageRequested
    && options.persistClassroomState !== false
    && options.teachingSessionId
  ) {
    await persistActiveState({
      schoolId: options.schoolId,
      teachingSessionId: options.teachingSessionId,
      teacherId: options.actorId,
      commandId: created.id,
      commandType: options.commandType,
      payload: commandPayload,
      targets: stateAuthorizedTargets,
      deferredStudentIds: offlinePolicy.deferredStudentIds,
      bindingExpectationByStudent,
    });
  }
  await screenshotPolicyRefreshPromise;
  const command = await getClasspilotCommandByIdAndSchool(created.id, options.schoolId);
  if (!command) throw Object.assign(new Error("Command was created but could not be loaded"), { status: 500 });
  const targetOrder = new Map(policyTargets.map((target, index) => [target.studentId, index]));
  command.targets.sort((left, right) =>
    (targetOrder.get(left.studentId) ?? Number.MAX_SAFE_INTEGER)
    - (targetOrder.get(right.studentId) ?? Number.MAX_SAFE_INTEGER)
  );
  const summary = commandSummary(command);
  await supersedeTransientCommandTargetsFor(created, options, commandPayload);
  if (["timer", "lesson-activity"].includes(options.commandType) && (options.teachingSessionId || options.supervisionContextId)) {
    const scope = { schoolId: options.schoolId, actorId: options.actorId, contextAuthorityRevision: options.contextAuthorityRevision,
      authority: options.teachingSessionId ? { teachingSessionId: options.teachingSessionId } : { supervisionContextId: options.supervisionContextId! } };
    // Full current roster also clears an earlier activity for recipients omitted
    // from its replacement. Every push is fenced again to the current binding.
    try {
      const { toolsRoster } = await import("./classpilotToolsAuthority.js");
      const { publishClassToolsChanged } = await import("./classpilotToolsEvents.js");
      await publishClassToolsChanged(scope, (await toolsRoster(scope)).map(row => row.studentId));
    } catch (error) { console.warn("[Class tools] Snapshot push deferred to recovery", error instanceof Error ? error.name : "error"); }
  }
  // Internal poll mutation/authority metadata includes exact binding rows and
  // must never cross the teacher API boundary. Preserve the established public
  // `extra.poll` response using only the persisted poll resource.
  const responseExtra = normalized.extra?.pollMutation
    ? {
        poll: await getPollById(
          normalized.extra.pollMutation.pollId,
          options.schoolId
        ),
      }
    : null;
  const focusTabOutcomes: ExactTabOutcome[] = ["focus-tab", "activate-tab"].includes(options.commandType)
    ? command.targets.map((target) => ({ studentId: target.studentId,
      tabRef: ((commandPayload.tabTargets as ClasspilotExactTabTarget[] | undefined) ?? [])
        .find(row => row.studentId === target.studentId)!.tabRef,
      status: target.status !== "unavailable" ? "accepted"
        : target.errorMessage === "STALE_TAB_REF" ? "stale_tab_ref"
        : ["TAB_ACTIVATE_CAPABILITY_REQUIRED", "FOCUS_RESTRICTION_SNAPSHOT_UNSUPPORTED"].includes(target.errorMessage || "")
          ? "unsupported" : "unavailable",
    })) : [];
  return {
    command,
    deliveryPolicy,
    expiresAt: command.expiresAt,
    summary,
    message: resultMessage(options.commandType, summary, deliveryPolicy),
    enforcement: controlStateRows.map((state) => ({
      studentId: state.studentId,
      revision: state.revision,
      health: state.enforcementHealth,
    })),
    ...((focusTabOutcomes.length || exactTabAuthorization.outcomes.length) > 0
      ? { tabOutcomes: focusTabOutcomes.length ? focusTabOutcomes : exactTabAuthorization.outcomes }
      : {}),
    ...(currentPageRequested
      ? {
          skippedCurrentPageCount: countClasspilotCurrentPageSignedOutSkips(policyTargets),
        }
      : {}),
    extra: responseExtra,
  };
}
