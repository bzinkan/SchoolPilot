import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type {
  ClasspilotCommand, ClasspilotCommandTarget, ClasspilotStudentControlState,
  InsertClasspilotCommand, InsertClasspilotCommandTarget,
} from "../schema/classpilot.js";

const id = z.string().min(1).max(128).refine(value => value === value.trim());
const recipients = {
  targetScope: z.literal("students"),
  targetStudentIds: z.array(id).min(1).max(500).refine(ids => new Set(ids).size === ids.length),
};
const retryBody = z.union([
  z.object({ teachingSessionId: id, ...recipients }).strict(),
  z.object({ supervisionContextId: id, ...recipients }).strict(),
]);

export function parseControlRetryRequest(commandId: unknown, body: unknown) {
  const result = retryBody.safeParse(body);
  return id.safeParse(commandId).success && result.success ? result.data : null;
}

export function staleControlRetry() {
  return Object.assign(new Error("The failed control, student availability or classroom changed. Refresh before retrying."), {
    code: "COMMAND_RETRY_STALE", status: 409, expose: true,
  });
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// Reconstruct only canonical inputs. The dispatcher reruns normal validation,
// policy and capability gates. The locked commit also compares the complete
// normalized result, so an edited list cannot silently change the command.
export function controlRetryInput(command: Pick<InsertClasspilotCommand, "commandType" | "commandPayload">) {
  const payload = record(command.commandPayload);
  const only = (...names: string[]) => Object.keys(payload).every(name => names.includes(name));
  switch (command.commandType) {
    case "lock-screen":
      return only("url", "resource") && typeof payload.url === "string" && /^https?:\/\//i.test(payload.url)
        ? { url: payload.url, ...(payload.resource ? { boundary: "resource" } : {}) } : null;
    case "unlock-screen":
      return only("screenOnly") && payload.screenOnly === true ? { screenOnly: true } : null;
    case "apply-flight-path":
      return only("flightPathId", "flightPathName", "allowedDomains", "resources", "expectedFlightPathUpdatedAt")
        && typeof payload.flightPathId === "string"
        && (payload.expectedFlightPathUpdatedAt === undefined || typeof payload.expectedFlightPathUpdatedAt === "string"
          && Number.isFinite(Date.parse(payload.expectedFlightPathUpdatedAt)))
        ? { flightPathId: payload.flightPathId,
          ...(payload.expectedFlightPathUpdatedAt ? { expectedFlightPathUpdatedAt: payload.expectedFlightPathUpdatedAt } : {}) }
        : null;
    case "apply-block-list":
      return only("blockListId", "blockListName", "blockedDomains") && typeof payload.blockListId === "string"
        ? { blockListId: payload.blockListId } : null;
    case "remove-block-list":
    case "remove-flight-path":
      return isDeepStrictEqual(command.commandPayload, {}) ? {} : null;
    case "limit-tabs":
      return only("maxTabs") && (payload.maxTabs === null || Number.isSafeInteger(payload.maxTabs))
        ? { maxTabs: payload.maxTabs } : null;
    default:
      return null;
  }
}

type Binding = Pick<InsertClasspilotCommandTarget, "schoolId" | "studentId" | "studentSessionId" | "deviceId">;
function bindingDigest(target: Binding) {
  return createHash("sha256").update(JSON.stringify([
    target.schoolId, target.studentId, target.studentSessionId, target.deviceId,
  ])).digest("hex");
}

// Internal, ACK-protected proof. Reconciliation can replace a target's
// delivery binding, so retain a digest of the original exact tuple too.
// A desired-state write advances the locked revision once. Any intervening
// write, even one preserving sourceCommandId, invalidates this proof.
export function freezeControlRetry(target: InsertClasspilotCommandTarget, revision: number,
  contextRevision?: number, retryOf?: string) {
  if (target.status !== "requested" || !target.studentSessionId || !target.deviceId) return target;
  return { ...target, result: {
    ...record(target.result),
    ...(retryOf && contextRevision !== undefined ? { scheduledContextAuthorityRevision: String(contextRevision) } : {}),
    controlRetryV1: {
      revision: revision + 1, contextRevision: contextRevision === undefined ? null : String(contextRevision),
      binding: bindingDigest(target), ...(retryOf ? { retryOf } : {}),
    },
  } };
}

function sameParent(command: ClasspilotCommand, row: InsertClasspilotCommandTarget | ClasspilotStudentControlState | ClasspilotCommand) {
  return command.schoolId === row.schoolId && command.teachingSessionId === row.teachingSessionId
    && command.supervisionContextId === row.supervisionContextId
    && !!command.teachingSessionId !== !!command.supervisionContextId;
}

export function controlRetryEligible(command: ClasspilotCommand, target: ClasspilotCommandTarget, now = Date.now()): boolean {
  if (target?.status !== "failed" || target.ackState !== "failed" || target.completedAt
    || !target.deviceId || !target.studentSessionId || !target.studentId
    || !command.id || target.commandId !== command.id || !sameParent(command, target)
    || !(command.expiresAt instanceof Date && command.expiresAt.getTime() > now)
    || !controlRetryInput(command)) return false;
  const result = record(target.result);
  const proof = record(result.controlRetryV1);
  return !proof.retriedBy && Number.isSafeInteger(proof.revision) && Number(proof.revision) > 0
    && proof.binding === bindingDigest(target)
    && (command.supervisionContextId ? typeof proof.contextRevision === "string" : proof.contextRevision === null)
    && (result.outcome === undefined || result.outcome === "failed")
    && (result.appliedRevision === undefined || result.appliedRevision === proof.revision)
    && (result.classroomStateRevision === undefined || result.classroomStateRevision === proof.revision)
    && !/unsupported|not.supported|update.required|capability.required/i.test(target.errorMessage ?? "");
}

/** All or nothing. A changed recipient cannot fall back to a different scope. */
export function assertControlRetryCurrent(source: ClasspilotCommand, originals: ClasspilotCommandTarget[],
  command: ClasspilotCommand, targets: ClasspilotCommandTarget[], states: ClasspilotStudentControlState[],
  contextRevision: string | undefined, now: number) {
  if (!Number.isFinite(now) || !sameParent(source, command)
    || source.teacherId !== command.teacherId || source.commandType !== command.commandType
    || !isDeepStrictEqual(source.commandPayload, command.commandPayload)
    || !command.expiresAt || !source.expiresAt || command.expiresAt > source.expiresAt || command.expiresAt.getTime() <= now
    || command.targetScope !== "students" || command.subgroupId || !targets.length
    || targets.length !== originals.length || targets.length !== states.length
    || new Set(targets.map(row => row.studentId)).size !== targets.length) throw staleControlRetry();
  const byStudent = new Map(originals.map(row => [row.studentId, row]));
  const controls = new Map(states.map(row => [row.studentId, row]));
  for (const target of targets) {
    const original = byStudent.get(target.studentId);
    const state = controls.get(target.studentId);
    const proof = record(record(original?.result).controlRetryV1);
    if (!original || !state || !controlRetryEligible(source, original, now)
      || !sameParent(source, target) || !sameParent(source, state)
      || target.commandId !== command.id || target.status !== "requested"
      || original.studentSessionId !== target.studentSessionId || original.deviceId !== target.deviceId
      || proof.contextRevision !== (contextRevision ?? null)
      || state.sourceCommandId !== source.id || state.revision !== proof.revision
      // Command and state ACKs are independent. A terminal failed command
      // may precede its first state ACK, but a later successful state wins.
      || !(state.enforcementHealth === "failed" && state.lastOutcome === "failed" && state.appliedRevision === state.revision
        || state.enforcementHealth === "pending" && state.lastOutcome === null && state.appliedRevision === null)
      || state.scheduledEndAt && state.scheduledEndAt.getTime() <= now
      || state.hardExpiresAt && state.hardExpiresAt.getTime() <= now) throw staleControlRetry();
  }
}
