import assert from "node:assert/strict";
import test from "node:test";
import type { ClasspilotCommand, ClasspilotCommandTarget, ClasspilotStudentControlState } from "../src/schema/classpilot.js";
import { publicClasspilotCommand } from "../src/services/classpilotCommandPublic.js";
import {
  assertControlRetryCurrent, controlRetryEligible, controlRetryInput, freezeControlRetry, parseControlRetryRequest,
} from "../src/services/classpilotControlRetry.js";

const now = Date.now();
const deadline = new Date(now + 3600_000);
function fixture(supervision = false) {
  const parent = { schoolId: "school", teachingSessionId: supervision ? null : "session",
    supervisionContextId: supervision ? "room" : null };
  const source = { ...parent, id: "original", teacherId: "teacher", commandType: "limit-tabs", targetScope: "class",
    commandPayload: { maxTabs: 3 }, expiresAt: deadline } as ClasspilotCommand;
  const command: ClasspilotCommand = { ...source, id: "new", targetScope: "students", subgroupId: null };
  const binding = { ...parent, studentId: "student", deviceId: "original-device", studentSessionId: "original-session" };
  const target = { ...binding, commandId: command.id, status: "requested" } as ClasspilotCommandTarget;
  const original = { ...freezeControlRetry({ ...target, commandId: source.id }, 6, supervision ? 12 : undefined),
    status: "failed", ackState: "failed", failedAt: new Date(now - 100) } as ClasspilotCommandTarget;
  const state = { ...parent, studentId: binding.studentId, sourceCommandId: source.id, revision: 7,
    appliedRevision: 7, enforcementHealth: "failed", lastOutcome: "failed", hardExpiresAt: deadline } as ClasspilotStudentControlState;
  return { source, original, command, target, state };
}

test("retry requires exactly one classroom and a nonempty, explicit student set with no client-supplied authority or payload", () => {
  const exact = { targetScope: "students", targetStudentIds: ["a", "b"] };
  const request = { ...exact, teachingSessionId: "class" };
  assert.deepEqual(parseControlRetryRequest("id", request), request);
  assert.ok(parseControlRetryRequest("id", { ...exact, supervisionContextId: "context" }));
  assert.equal(parseControlRetryRequest("", request), null);
  for (const value of [null, {}, [], exact, { ...request, supervisionContextId: "context" },
    ...[[], ["a", "a"], [" "], [" a"], [42], [{ studentId: "a" }]].map(targetStudentIds => ({ ...request, targetStudentIds })),
    ...["class", "context", "subgroup"].map(targetScope => ({ ...request, targetScope })),
    ...["deviceId", "commandType", "commandPayload", "studentSessionId", "sourceCommandId", "retryEligible",
      "expectedRevision", "teacherId", "schoolId", "subgroupId", "actorId"].map(key => ({ ...request, [key]: "forged" })),
  ]) assert.equal(parseControlRetryRequest("id", value), null, JSON.stringify(value));
});

test("only reviewed persistent control shapes can be retried", () => {
  const input = (commandType: string, commandPayload: object = {}) => controlRetryInput({ commandType, commandPayload });
  assert.deepEqual(input("lock-screen", { url: "https://example.edu/" }), { url: "https://example.edu/" });
  assert.deepEqual(input("unlock-screen", { screenOnly: true }), { screenOnly: true });
  assert.deepEqual(input("limit-tabs", { maxTabs: null }), { maxTabs: null });
  assert.deepEqual(input("apply-flight-path", { flightPathId: "p", allowedDomains: ["example.edu"] }), { flightPathId: "p" });
  const versioned = { flightPathId: "p", expectedFlightPathUpdatedAt: "2026-12-01T10:00:00.000Z" };
  assert.deepEqual(input("apply-flight-path", { ...versioned, allowedDomains: ["example.edu"] }), versioned);
  assert.deepEqual(input("apply-block-list", { blockListId: "b", blockedDomains: ["example.edu"] }), { blockListId: "b" });
  for (const type of ["remove-flight-path", "remove-block-list"]) assert.deepEqual(input(type), {});
  for (const type of ["open-tab", "close-tabs", "student-sign-out", "activate-tab", "focus-tab", "stop-focus", "timer",
    "attention-mode", "temp-unblock", "lesson-activity", "teacher-message", "poll", "unknown", "unlock-screen"]) {
    assert.equal(input(type), null, type);
  }
  for (const payload of [{ currentPage: true }, { url: "CURRENT_URL" }, { url: "https://example.edu/", classroomScope: {} }])
    assert.equal(input("lock-screen", payload), null);
  for (const key of ["expectedFlightPathUpdatedAt", "classroomAccessV1", "replayOfCommandId", "classroomMaterials"])
    assert.equal(input("apply-flight-path", { flightPathId: "p", [key]: "extra" }), null);
});

test("public eligibility requires original exact binding and failed receipt, never trust an ACK's retry flag", () => {
  const { source, original } = fixture();
  const dto = (changed: Partial<ClasspilotCommandTarget>, actor = "teacher") =>
    publicClasspilotCommand({ ...source, targets: [{ ...original, ...changed }] }, actor);
  assert.equal(dto({}).targets[0].retryEligible, true);
  assert.equal(dto({}, "another-teacher").targets[0].retryEligible, false);
  assert.doesNotMatch(JSON.stringify(dto({})), /controlRetryV1|original-device|original-session|binding|deviceId|studentSessionId/);
  for (const status of ["requested", "sent", "received", "completed", "unavailable", "expired"] as const)
    assert.equal(controlRetryEligible(source, { ...original, status }), false, status);
  for (const changed of [{ deviceId: null }, { studentSessionId: "replaced" }, { deviceId: "changed" },
    { commandId: "another" }, { schoolId: "other-school" }, { studentId: "other-student" }, { ackState: "completed" },
    { completedAt: new Date() }, { result: { retryEligible: true } }, { result: null }, { errorMessage: "Unsupported client" },
    ...[{ outcome: "unsupported" }, { outcome: "pending" }, { appliedRevision: 9 }, { classroomStateRevision: 6 }]
      .map(result => ({ result: { ...original.result as object, ...result } })),
  ]) assert.equal(dto(changed).targets[0].retryEligible, false);
  assert.equal(controlRetryEligible({ ...source, expiresAt: new Date(now) }, original, now), false);
  assert.equal(controlRetryEligible({ ...source, expiresAt: null }, original, now), false);
});

test("locked retry rejects drift in actor, classroom, revision, saved state, binding, delivery status or recipients", () => {
  const { source, original, command, target, state } = fixture();
  const check = (change: Partial<ReturnType<typeof fixture>> = {}) =>
    assertControlRetryCurrent(change.source ?? source, [change.original ?? original], change.command ?? command,
      [change.target ?? target], [change.state ?? state], undefined, now);
  check();
  check({ state: { ...state, enforcementHealth: "pending", lastOutcome: null, appliedRevision: null } });
  const stale = { code: "COMMAND_RETRY_STALE", status: 409 };
  for (const change of [{ teacherId: "other" }, { teachingSessionId: "other" }, { schoolId: "other" },
    { supervisionContextId: "other" }, { commandType: "remove-block-list" }, { commandPayload: { maxTabs: 9 } },
    { expiresAt: new Date(deadline.getTime() + 1) }, { targetScope: "class" as const },
  ]) assert.throws(() => check({ command: { ...command, ...change } }), stale);
  for (const change of [{ studentId: "other" }, { deviceId: "other" }, { studentSessionId: "other" },
    { status: "unavailable" as const }, { commandId: "other" }, { schoolId: "other" }])
    assert.throws(() => check({ target: { ...target, ...change } }), stale);
  for (const change of [{ sourceCommandId: "newer" }, { revision: 8 }, { lastOutcome: "applied" }, { enforcementHealth: "synced" },
    { appliedRevision: 6 }, { enforcementHealth: "unsupported" }, { enforcementHealth: "expired" }, { scheduledEndAt: new Date(now) },
    { hardExpiresAt: new Date(now) }, { studentId: "different" }, { schoolId: "other" }, { teachingSessionId: null }])
    assert.throws(() => check({ state: { ...state, ...change } }), stale);
  assert.throws(() => assertControlRetryCurrent(source, [], command, [], [], undefined, now), stale);
  assert.throws(() => assertControlRetryCurrent(source, [original, original], command, [target, target], [state, state], undefined, now), stale);
});

test("handing the same supervision room back to the same actor cannot revive an earlier tenure", () => {
  const { source, original, command, target, state } = fixture(true);
  const check = (revision?: string) => assertControlRetryCurrent(source, [original], command, [target], [state], revision, now);
  check("12");
  assert.throws(() => check("13"), { code: "COMMAND_RETRY_STALE" });
  assert.throws(() => check(), { code: "COMMAND_RETRY_STALE" });
});
