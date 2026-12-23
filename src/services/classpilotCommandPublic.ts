import { classpilotCommandDeliveryPolicy } from "./classpilotCommandDelivery.js";
import { readFocusOpenIntent } from "./classpilotFocus.js";
import { controlRetryEligible } from "./classpilotControlRetry.js";
import { withoutStudentLink } from "./classpilotScreenShareLink.js";

const protectedFocusKeys = new Set(["focusAssignmentV1", "focusOpenIntentV1", "focusStatusV1", "focusExactAuthorityV1", "focusCleanupV1", "classroomAccessV1", "classroomMaterials"]);

function isInternalTargetKey(key: string): boolean {
  const normalized = key.replace(/[_-]/g, "").toLowerCase();
  return normalized.includes("deviceid")
    || normalized.includes("studentsessionid")
    || normalized.includes("frozencontrolrevision")
    || normalized.includes("exacttabcloseversion");
}

function stripInternalTargetIdentifiers(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripInternalTargetIdentifiers);
  }
  if (!value || typeof value !== "object" || value instanceof Date) {
    return value;
  }

  const record = value as Record<string, unknown>;
  const safe: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    // These are structured private authority objects; exclude the complete
    // object before recursively projecting any teacher DTO.
    if (protectedFocusKeys.has(key)) {
      continue;
    }
    // Public continuation status is derived only from the private persisted
    // intent. Ignore any old or incoming client field regardless of key order.
    if (key === "followUp" || key === "controlRetryV1" || key === "retryEligible") continue;
    if (isInternalTargetKey(key)) continue;
    safe[key] = stripInternalTargetIdentifiers(entry);
  }
  const intent = readFocusOpenIntent(record);
  if (intent) safe.followUp = { kind: "focus", state: intent.state,
    ...(intent.state === "committed" ? { commandId: intent.childCommandId } : {}),
    ...(intent.errorCode ? { errorCode: intent.errorCode } : {}) };
  return safe;
}

/**
 * Serialize a command for staff-facing HTTP and WebSocket contracts. Device
 * and authenticated student-session identifiers are internal routing details;
 * staff controls and status updates are keyed by the frozen roster student id.
 */
export function publicClasspilotCommand(command: any, actorId?: string): Record<string, any> {
  const safe = stripInternalTargetIdentifiers(command);
  if (!safe || typeof safe !== "object" || Array.isArray(safe)) return {};
  const record = safe as Record<string, any>;
  const result = record.commandType === "open-tab" ? withoutStudentLink(record) : record;
  if (typeof result.commandType === "string") {
    if (Array.isArray(result.targets)) {
      const now = Date.now();
      for (const [index, target] of result.targets.entries()) {
        if (target?.status === "failed") {
          target.retryEligible = (actorId === undefined || command.teacherId === actorId)
            && controlRetryEligible(command, command.targets[index], now);
        }
      }
    }
    result.deliveryPolicy = result.commandType === "lock-screen"
      && result.commandPayload?.currentPage === true
      ? "transient_action"
      : classpilotCommandDeliveryPolicy(result.commandType);
  }
  return result;
}
