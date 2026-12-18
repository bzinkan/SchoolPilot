import { markClasspilotFabSyncPending, clearClasspilotFabSyncPending } from "./classpilotFabSyncPending.js";
import { randomUUID } from "node:crypto";
import { getActiveSessionsForStudents, withClasspilotStudentControlDeliveryAuthority, withClasspilotStudentControlDeliveryBatch } from "./storage.js";
import { buildStudentFabState } from "./classpilotFab.js";
import { classpilotFabStatePushFrame } from "./classpilotControlStateFrame.js";
import { sendToStudentBindingLocal, broadcastToStaffContextLocal, broadcastToStaffSessionLocal } from "../realtime/ws-broadcast.js";
import { publishWS, publishWSBatch } from "../realtime/ws-redis.js";
import { requireScheduledClassroomContext } from "./classpilotActivityAuthority.js";
import type { ToolsScope } from "./classpilotToolsAuthority.js";
import { runWithTenantContext } from "../middleware/tenantContext.js";
import { runWithoutTenantContext } from "../db/tenantContext.js";

type StaffScope = Pick<ToolsScope, "schoolId" | "authority" | "contextAuthorityRevision">;

async function notifyStaff(scope: StaffScope) {
  const data = { type: "class-tools-updated", schoolId: scope.schoolId, ...scope.authority };
  if (scope.authority.teachingSessionId) {
    broadcastToStaffSessionLocal(scope.schoolId, scope.authority.teachingSessionId, data);
    await publishWS({ kind: "staff-session", schoolId: scope.schoolId, sessionId: scope.authority.teachingSessionId }, data);
  } else {
    const context = await requireScheduledClassroomContext({ schoolId: scope.schoolId,
      supervisionContextId: scope.authority.supervisionContextId!, contextAuthorityRevision: scope.contextAuthorityRevision });
    const revision = String(context.classroomAuthorityRevision);
    const event = { ...data, contextAuthorityRevision: revision };
    broadcastToStaffContextLocal(scope.schoolId, context.id, event, context.assignedStaffId, revision);
    await publishWS({ kind: "staff-context", schoolId: scope.schoolId, supervisionContextId: context.id, assignedStaffId: context.assignedStaffId, contextAuthorityRevision: revision }, event);
  }
}

// A class can answer all at once. Send a single staff-only hint per burst,
// after commit, without retaining response data or re-pushing student state.
const pendingResults = new Set<string>();
export function queuePollResultsChanged({ schoolId, authority, contextAuthorityRevision }: StaffScope) {
  const key = JSON.stringify([schoolId, authority.teachingSessionId, authority.supervisionContextId, contextAuthorityRevision]);
  if (pendingResults.has(key)) return;
  pendingResults.add(key);
  runWithoutTenantContext(() => {
    const timer = setTimeout(() => {
      pendingResults.delete(key);
      void runWithTenantContext({ schoolId }, () => notifyStaff({ schoolId, authority, contextAuthorityRevision }))
        .catch(() => { /* Periodic classroom reconciliation recovers missed hints. */ });
    }, 100);
    timer.unref();
  });
}

export async function publishClassToolsChanged(scope: ToolsScope, studentIds: string[]) {
  await notifyStaff(scope);
  if (!studentIds.length) return;
  const bindings = await getActiveSessionsForStudents(scope.schoolId, [...new Set(studentIds)]);
  const deliveries = await withClasspilotStudentControlDeliveryBatch(scope.schoolId, bindings,
    binding => binding.studentId, async binding => {
      const exact = { kind: "student-binding" as const, schoolId: scope.schoolId, studentId: binding.studentId, studentSessionId: binding.id, deviceId: binding.deviceId };
      const result = await withClasspilotStudentControlDeliveryAuthority(exact,
        database => buildStudentFabState(scope.schoolId, binding.studentId, { studentSessionId: binding.id, dbInstance: database }),
        (_claimed, snapshot) => {
          const payload = classpilotFabStatePushFrame({ messageId: randomUUID(), binding: { ...exact, controlRevision: snapshot.ownershipRevision }, data: snapshot });
          const delivered = sendToStudentBindingLocal(exact, payload);
          return { delivered, payload };
        });
      return result.authorized ? { exact, ...result.value } : null;
    });
  // Network work starts after all owned transaction/savepoint boundaries close.
  for (const delivery of deliveries) {
    if (!delivery) continue;
    if (delivery.delivered) await clearClasspilotFabSyncPending(delivery.exact);
    else await markClasspilotFabSyncPending(delivery.exact);
  }
  await publishWSBatch(deliveries.flatMap(delivery => delivery
    ? [{ target: delivery.exact, message: delivery.payload }] : []));
}
