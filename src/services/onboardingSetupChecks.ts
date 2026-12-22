import { randomUUID } from "node:crypto";
import { z } from "zod";
import { onboardingError } from "./onboardingPolicy.js";

function invalid(message: string): never {
  onboardingError(400, message);
}

const studentRow = z.object({
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().max(254).optional().default(""),
  gradeLevel: z.string().trim().max(32).optional().default(""),
  studentIdNumber: z.string().trim().max(100).optional().default(""),
});

type RosterStudent = {
  firstName: string;
  lastName: string;
  email?: string | null;
  gradeLevel?: string | null;
  studentIdNumber?: string | null;
  status?: string;
};

function identityKeys(row: RosterStudent) {
  const keys = [];
  if (row.email) keys.push("email/" + row.email.trim().toLowerCase());
  if (row.studentIdNumber) keys.push("number/" + row.studentIdNumber);
  if (!keys.length) keys.push("name/" + JSON.stringify([row.firstName, row.lastName, row.gradeLevel || ""]));
  return keys;
}

/** Preview and import share validation. Never reactivate or overwrite a roster row through setup. */
export function checkRoster(rows: unknown[], opts: {
  domain: string; seats: number; classpilot: boolean; existing: RosterStudent[]; staffEmails: string[];
}) {
  const errors: { row: number; error: string }[] = [];
  const additions: z.infer<typeof studentRow>[] = [];
  const existing = new Map<string, RosterStudent>();
  const staff = new Set(opts.staffEmails.map(email => email.trim().toLowerCase()));
  const seen = new Set<string>();
  for (const student of opts.existing) for (const key of identityKeys(student)) existing.set(key, student);
  const count = opts.existing.filter(student => student.status === "active").length;
  rows.forEach((input, i) => {
    const fail = (error: string) => { errors.push({ row: i + 1, error }); };
    const parsed = studentRow.safeParse(input);
    if (!parsed.success) return fail("Enter first and last names and check field lengths.");
    const row = parsed.data;
    if (opts.classpilot && (!row.gradeLevel || !row.email)) return fail("ClassPilot requires a grade and a school email.");
    if (row.email && (!z.string().email().safeParse(row.email).success || row.email.split("@")[1] !== opts.domain)) {
      return fail("Use the verified student email domain.");
    }
    if (row.email && staff.has(row.email)) return fail("A staff or generic account cannot be a student.");
    const keys = identityKeys(row);
    if (keys.some(key => seen.has(key))) return fail("Duplicate student in this file. Use distinct IDs for students with the same name.");
    keys.forEach(key => seen.add(key));
    const found = keys.map(key => existing.get(key)).find(Boolean);
    if (found) {
      if (found.status !== "active" || found.firstName !== row.firstName || found.lastName !== row.lastName
          || (found.gradeLevel || "") !== row.gradeLevel || (found.email || "").toLowerCase() !== row.email
          || (found.studentIdNumber || "") !== row.studentIdNumber) {
        fail("This student identity is already in use. Check the school roster before retrying.");
      }
      return;
    }
    if (count + additions.length >= opts.seats) return fail("Student count exceeds the quote. Update the order before importing.");
    additions.push(row);
  });
  return { errors, additions };
}

export type PracticeAction = "issue" | "return" | "arrive" | "release";
export function nextPractice(action: PracticeAction, products: readonly string[], count: number, previous?: string) {
  const pass = action === "issue" || action === "return";
  if (!products.includes(pass ? "PASSPILOT" : "GOPILOT")) invalid("Select this product before testing it.");
  if (!count) invalid("Import a student roster first.");
  if (action === "issue") return "issued";
  if (action === "arrive") return "arrived";
  if (action === "return" && previous === "issued") return "returned";
  if (action === "release" && previous === "arrived") return "released";
  invalid(pass ? "Issue a practice pass first." : "Record a practice arrival first.");
}

export type DeviceSetup = {
  mode: "assigned" | "shared" | "both";
  assignedGroup?: string;
  sharedGroup?: string;
  assigned?: string;
  sharedGoogle?: string;
  sharedPin?: string;
  signOutAt?: string;
  handoff?: string;
};

type TestSession = {
  id: string;
  stage: "assigned" | "sharedGoogle" | "sharedPin" | "handoff";
  student: string;
  device: string;
  issuedAt: number;
  tokenHash?: string;
};

export interface TestEvidence {
  first: string;
  second?: string;
  keyHash?: string;
  session?: TestSession;
  assignedDevice?: string;
  sharedDevice?: string;
}

const FRESH_MS = 30 * 60_000;
const fresh = (when: string | undefined, now: number) => {
  const age = now - Date.parse(when ?? "");
  return age >= 0 && age < FRESH_MS;
};

export function completeDeviceTests(setup: DeviceSetup, now: number) {
  if (setup.mode !== "shared" && !fresh(setup.assigned, now)) return false;
  return setup.mode === "assigned"
    || [setup.sharedGoogle, setup.sharedPin, setup.signOutAt, setup.handoff].every(at => fresh(at, now));
}

/** Only a test-only bearer can confirm its own exact login and device, never the applicant's browser. */
export function startDeviceTest(
  setup: DeviceSetup, evidence: TestEvidence, kind: "google" | "pin", student: string, device: string, now: number,
) {
  let stage: TestSession["stage"];
  if (kind === "google") {
    if (student !== evidence.first) invalid("Use the selected test student's school profile.");
    if (setup.mode !== "shared" && (!setup.assigned || setup.mode === "assigned")) {
      stage = "assigned";
    } else {
      if (device === evidence.assignedDevice) invalid("Use a different shared device for this check.");
      stage = "sharedGoogle";
    }
  } else {
    if (setup.mode === "assigned" || device === evidence.assignedDevice) invalid("Use the shared test device.");
    if (!setup.sharedGoogle) invalid("Check the student's Google profile on a shared device first.");
    if (student === evidence.first) {
      stage = "sharedPin";
    } else {
      if (student !== evidence.second || device !== evidence.sharedDevice || !fresh(setup.signOutAt, now)) {
        invalid("Sign out the first student, then sign in the second student on the same device.");
      }
      stage = "handoff";
    }
  }
  const session = { id: randomUUID(), stage, student, device, issuedAt: now };
  evidence.session = session;
  return session;
}

export function currentTestSession(evidence: TestEvidence, session: TestSession, now: number) {
  const current = evidence.session;
  if (!current || current.id !== session.id || current.student !== session.student
      || current.device !== session.device || current.stage !== session.stage
      || now < current.issuedAt || now - current.issuedAt >= FRESH_MS) {
    invalid("This test session expired. Sign in again.");
  }
  return current;
}

export function confirmCheckIn(setup: DeviceSetup, evidence: TestEvidence, session: TestSession, now: number) {
  const current = currentTestSession(evidence, session, now);
  if (current.stage === "assigned") evidence.assignedDevice = current.device;
  if (current.stage === "sharedPin") {
    evidence.sharedDevice = current.device;
    delete setup.signOutAt;
    delete setup.handoff;
  }
  setup[current.stage] = new Date(now).toISOString();
}

export function endDeviceTest(
  setup: DeviceSetup, evidence: TestEvidence, session: TestSession, reason: string, now: number,
) {
  const current = currentTestSession(evidence, session, now);
  if (current.stage === "sharedPin" && current.device === evidence.sharedDevice && current.student === evidence.first
      && reason === "explicit_sign_out" && fresh(setup.sharedPin, now)
      && Date.parse(setup.sharedPin!) >= current.issuedAt) {
    setup.signOutAt = new Date(now).toISOString();
  }
  delete evidence.session;
}
