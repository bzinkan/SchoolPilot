import { createHash } from "node:crypto";
import { and, count, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { schoolMemberships, users } from "../schema/core.js";
import { settings } from "../schema/shared.js";
import { students } from "../schema/students.js";
import { enrollmentPolicyKeys, managedMode, newManagedSecret } from "./classpilotEnrollmentPolicy.js";
import { classroomReady } from "./onboardingClassrooms.js";
import { bulkCreateStudents } from "./storage.js";
import { decryptClassPilotPin, encryptClassPilotPin, hashClassPilotPin, randomFourDigitClassPilotPin } from "./classpilotPins.js";
import { checkRoster, completeDeviceTests, nextPractice, type DeviceSetup, type TestEvidence } from "./onboardingSetupChecks.js";
import { onboardingError, type OnboardingState, type OnboardingTx } from "./schoolOnboarding.js";

type Setup = {
  rosterCount?: number;
  preview?: { rows: number; errors: { row: number; error: string }[] };
  passpilot?: { step: string; className: string; teacherName: string };
  gopilot?: { step: string; className: string; teacherName: string; dismissalTime: string };
  classpilot?: DeviceSetup;
};

const name = z.string().trim().min(1).max(128);
const studentEmail = z.string().trim().toLowerCase().max(254).email();
const group = z.string().trim().max(128).optional();
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("refresh") }),
  z.object({ action: z.enum(["preview", "import"]), rows: z.array(z.unknown()).min(1).max(5000) }),
  z.object({ action: z.literal("devices"), mode: z.enum(["assigned", "shared", "both"]),
    assignedGroup: group, sharedGroup: group, testEmail: studentEmail, secondEmail: z.union([studentEmail, z.literal("")]).optional() }),
  z.object({ action: z.literal("issue"), className: name, teacherName: name }),
  z.object({ action: z.literal("return") }),
  z.object({ action: z.literal("arrive"), className: name, teacherName: name,
    dismissalTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }),
  z.object({ action: z.literal("release") }),
]);

function school(state: OnboardingState) {
  if (!state.schoolId || !state.emailVerified || !state.verified || state.decision !== "approved") {
    onboardingError(403, "School approval is required before setup.");
  }
  return state.schoolId;
}

export const setupDigest = (value: string) => createHash("sha256").update(value).digest("hex");

async function rosterCount(tx: OnboardingTx, schoolId: string) {
  const [result] = await tx.select({ total: count() }).from(students)
    .where(and(eq(students.schoolId, schoolId), eq(students.status, "active")));
  return result?.total ?? 0;
}

async function testRoster(tx: OnboardingTx, schoolId: string, ids: string[]) {
  return tx.select({
    id: students.id, firstName: students.firstName, lastName: students.lastName,
    email: students.emailLc, gradeLevel: students.gradeLevel,
    classpilotPinHash: students.classpilotPinHash, classpilotPinEncrypted: students.classpilotPinEncrypted,
  }).from(students).where(and(eq(students.schoolId, schoolId), eq(students.status, "active"), inArray(students.id, ids)));
}

/** Re-check the current roster and managed enrollment policy before accepting any device evidence. */
export async function deviceContext(state: OnboardingState, tx: OnboardingTx) {
  const schoolId = school(state);
  const setup = state.setup as Setup;
  const evidence = state.setupPrivate?.device as TestEvidence | undefined;
  if (!state.quote.products.includes("CLASSPILOT") || state.activated.CLASSPILOT || !setup.classpilot || !evidence) return;
  const [config] = await tx.select().from(settings).where(eq(settings.schoolId, schoolId));
  const shared = setup.classpilot.mode !== "assigned";
  if (!config?.enrollmentKey || setupDigest(config.enrollmentKey) !== evidence.keyHash
    || !config.enrollmentKeyRequired || config.autoEnrollStudents || config.sharedChromebookSignInEnabled !== shared
    || (shared && (!config.sharedChromebookPinLoginEnabled || config.sharedChromebookLoginMethod !== "name_pin"))) return;
  const ids = [evidence.first];
  if (shared) {
    if (!evidence.second || evidence.second === evidence.first) return;
    ids.push(evidence.second);
  }
  const selected = await testRoster(tx, schoolId, ids);
  if (selected.length !== ids.length || selected.some(student => !student.email?.endsWith("@" + state.studentDomain)
    || !student.gradeLevel || (shared && (!student.classpilotPinEncrypted || !student.classpilotPinHash)))) return;
  selected.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  return { schoolId, setup: setup.classpilot, evidence, selected, config, key: config.enrollmentKey, shared };
}

export async function refreshSetup(state: OnboardingState, tx: OnboardingTx) {
  const schoolId = school(state);
  const setup = state.setup as Setup;
  setup.rosterCount = await rosterCount(tx, schoolId);
  // The roster has to fit the order until the first app is active. After that extra
  // students are billed at month end, so they never hold back the next app.
  const started = Object.keys(state.activated).length > 0;
  const permitted = setup.rosterCount > 0 && (started || setup.rosterCount <= state.quote.studentCount);
  for (const product of state.quote.products) {
    if (state.activated[product]) continue;
    if (product === "PASSPILOT") state.ready[product] = permitted && setup.passpilot?.step === "returned"
      && await classroomReady(state, tx, product);
    if (product === "GOPILOT") state.ready[product] = permitted && setup.gopilot?.step === "released"
      && await classroomReady(state, tx, product);
    if (product === "CLASSPILOT") {
      const context = permitted && await deviceContext(state, tx);
      state.ready[product] = !!context && completeDeviceTests(context.setup, Date.now());
    }
  }
}

async function configureDevices(
  state: OnboardingState, tx: OnboardingTx, body: Extract<z.infer<typeof input>, { action: "devices" }>,
) {
  const schoolId = school(state);
  const shared = body.mode !== "assigned";
  const assigned = body.mode !== "shared";
  if (!state.quote.products.includes("CLASSPILOT") || state.activated.CLASSPILOT) {
    onboardingError(409, "ClassPilot setup is not available.");
  }
  if ((assigned && !body.assignedGroup) || (shared && !body.sharedGroup)
     || (body.mode === "both" && body.assignedGroup?.toLowerCase() === body.sharedGroup?.toLowerCase())) {
    onboardingError(400, "Identify each device group separately.");
  }
  const emails = [body.testEmail];
  if (shared) {
    if (!body.secondEmail || body.secondEmail === body.testEmail) onboardingError(400, "Select two different rostered students for shared sign-in.");
    emails.push(body.secondEmail);
  }
  const selected = await tx.select({ id: students.id, email: students.emailLc, grade: students.gradeLevel,
    encrypted: students.classpilotPinEncrypted, hash: students.classpilotPinHash }).from(students)
    .where(and(eq(students.schoolId, schoolId), eq(students.status, "active"), inArray(students.emailLc, emails))).for("update");
  if (selected.length !== emails.length || selected.some(row => !row.grade || !row.email?.endsWith("@" + state.studentDomain))) {
    onboardingError(400, "Use active rostered students with a school email and grade.");
  }
  if (shared) {
    const used = new Set<string>();
    for (const row of selected) {
      const existing = decryptClassPilotPin(row.encrypted);
      if (existing) used.add(existing);
      else if (row.hash || row.encrypted) onboardingError(409, "Reset this student's PIN before testing.");
    }
    for (const row of selected) {
      if (row.encrypted) continue;
      const pin = randomFourDigitClassPilotPin(used);
      await tx.update(students).set({ classpilotPinHash: await hashClassPilotPin(pin),
        classpilotPinEncrypted: encryptClassPilotPin(pin), updatedAt: new Date() })
        .where(and(eq(students.schoolId, schoolId), eq(students.id, row.id)));
    }
  }
  const [config] = await tx.select({ key: settings.enrollmentKey }).from(settings)
    .where(eq(settings.schoolId, schoolId)).for("update");
  if (!config) onboardingError(409, "The school's managed settings are missing.");
  // Keep one managed enrollment key after activation. Ordinary sign-in always requires its own current entitlement.
  const key = config.key && managedMode(schoolId, config.key) === body.mode
    ? config.key : newManagedSecret(schoolId, body.mode);
  await tx.update(settings).set({ enrollmentKeyRequired: true, enrollmentKey: key, autoEnrollStudents: false,
    sharedChromebookSignInEnabled: shared, sharedChromebookLoginMethod: "name_pin", sharedChromebookPinLoginEnabled: shared })
    .where(eq(settings.schoolId, schoolId));
  const evidence: TestEvidence = { first: selected.find(row => row.email === body.testEmail)!.id,
    second: shared ? selected.find(row => row.email === body.secondEmail)!.id : undefined, keyHash: setupDigest(key) };
  state.setupPrivate = { ...state.setupPrivate, device: evidence };
  state.setup.classpilot = { mode: body.mode, assignedGroup: assigned ? body.assignedGroup : undefined,
    sharedGroup: shared ? body.sharedGroup : undefined };
}

/** Called only by the approved IT contact using the separate, no-store policy endpoint. */
export async function setupPolicy(state: OnboardingState, tx: OnboardingTx) {
  const context = await deviceContext(state, tx);
  if (!context) onboardingError(409, "Configure and verify the ClassPilot test group first.");
  const pins = context.shared ? context.selected.map(row => {
    const pin = decryptClassPilotPin(row.classpilotPinEncrypted);
    if (!pin) onboardingError(409, "This student's test PIN is unavailable.");
    return { email: row.email, pin };
  }) : [];
  const policy = (key: string) => ({
    serverUrl: { Value: new URL(process.env.PUBLIC_BASE_URL || "https://school-pilot.net").origin },
    schoolId: { Value: context.schoolId }, enrollmentKey: { Value: key }, fastAuthGateEnabled: { Value: true },
  });
  const keys = enrollmentPolicyKeys(context.schoolId, context.key);
  const policies = {
    assigned: keys.assignedKey ? policy(keys.assignedKey) : undefined,
    shared: keys.sharedKey ? policy(keys.sharedKey) : undefined,
  };
  return { testEmail: context.selected[0]!.email, policies, pins };
}

export async function applySetup(state: OnboardingState, tx: OnboardingTx, raw: unknown): Promise<void> {
  const schoolId = school(state);
  const setup = state.setup as Setup;
  const parsed = input.safeParse(raw);
  if (!parsed.success) onboardingError(400, "Check the setup details, student rows and time format.");
  const body = parsed.data;
  if (body.action === "refresh") return refreshSetup(state, tx);
  if (body.action === "preview" || body.action === "import") {
    if (Object.keys(state.activated).length) onboardingError(409, "Use school administration for roster changes after activation.");
    const existing = await tx.select({ firstName: students.firstName, lastName: students.lastName,
      gradeLevel: students.gradeLevel, studentIdNumber: students.studentIdNumber, email: students.emailLc, status: students.status })
      .from(students).where(eq(students.schoolId, schoolId));
    const staff = await tx.select({ email: users.email }).from(schoolMemberships)
      .innerJoin(users, eq(users.id, schoolMemberships.userId)).where(eq(schoolMemberships.schoolId, schoolId));
    const { errors, additions } = checkRoster(body.rows, { seats: state.quote.studentCount, domain: state.studentDomain,
      classpilot: state.quote.products.includes("CLASSPILOT"), existing, staffEmails: staff.map(row => row.email) });
    if (body.action === "preview") {
      setup.preview = { rows: body.rows.length, errors };
    } else {
      if (errors.length) onboardingError(400, "Row " + errors[0]!.row + ". " + errors[0]!.error);
      // Keep each SQL statement below the Postgres parameter limit. All batches share the onboarding transaction.
      for (let start = 0; start < additions.length; start += 500) {
        await bulkCreateStudents(additions.slice(start, start + 500).map(row => ({
          schoolId, firstName: row.firstName, lastName: row.lastName, gradeLevel: row.gradeLevel || null,
          studentIdNumber: row.studentIdNumber || null, email: row.email || null,
        })), tx);
      }
      delete setup.preview;
    }
  } else if (body.action === "devices") {
    await configureDevices(state, tx, body);
  } else {
    // These synthetic classroom exercises have no live pass, dismissal, roster assignment or notification side effects.
    const pass = body.action === "issue" || body.action === "return";
    if (state.activated[pass ? "PASSPILOT" : "GOPILOT"]) onboardingError(409, "This product is already active.");
    const step = nextPractice(body.action, state.quote.products, await rosterCount(tx, schoolId),
      pass ? setup.passpilot?.step : setup.gopilot?.step);
    if (body.action === "issue") setup.passpilot = { className: body.className, teacherName: body.teacherName, step };
    if (body.action === "return") setup.passpilot!.step = step;
    if (body.action === "arrive") setup.gopilot = {
      className: body.className, teacherName: body.teacherName, dismissalTime: body.dismissalTime, step,
    };
    if (body.action === "release") setup.gopilot!.step = step;
  }
  await refreshSetup(state, tx);
}
