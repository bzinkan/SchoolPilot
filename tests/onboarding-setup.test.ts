import { enrollmentPolicyKeys, managedMode, newManagedSecret, rotateEnrollmentSecret } from "../src/services/classpilotEnrollmentPolicy.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkRoster, nextPractice, startDeviceTest, confirmCheckIn, endDeviceTest,
  completeDeviceTests, type TestEvidence, type DeviceSetup,
} from "../src/services/onboardingSetupChecks.js";

const row = { firstName: "Sam", lastName: "Example", email: "SAM@students.example.edu", gradeLevel: "5" };
const base = { domain: "students.example.edu", seats: 3, classpilot: true, existing: [], staffEmails: ["admin@students.example.edu"] };

test("roster preview catches duplicates, staff collisions and mismatched student domains", () => {
  const { errors, additions } = checkRoster([
    row, { ...row, email: row.email.toLowerCase() }, { ...row, email: "sam@example.edu" },
    { ...row, email: base.staffEmails[0] }, { ...row, email: "" },
  ], base);
  assert.deepEqual(errors.map(e => e.row), [2, 3, 4, 5]);
  assert.equal(additions[0]?.email, "sam@students.example.edu");
});

test("roster import is retryable, never overwrites existing students and enforces seats", () => {
  const options = { ...base, seats: 1, existing: [{ ...row, email: row.email.toLowerCase(), status: "active" }] };
  assert.deepEqual(checkRoster([row], options), { errors: [], additions: [] });
  assert.match(checkRoster([{ ...row, firstName: "Other" }], options).errors[0]!.error, /already/i);
  assert.match(checkRoster([{ ...row, email: "new@students.example.edu" }], options).errors[0]!.error, /quote/i);
  assert.equal(checkRoster([{ firstName: "Pat", lastName: "Example" }], { ...base, classpilot: false }).errors.length, 0);
});

test("practice checks require a roster and the correct order, and are product specific", () => {
  assert.throws(() => nextPractice("return", [], 1));
  assert.throws(() => nextPractice("issue", ["PASSPILOT"], 0));
  assert.throws(() => nextPractice("release", ["GOPILOT"], 3, "issued"));
  assert.equal(nextPractice("issue", ["PASSPILOT"], 1), "issued");
  assert.equal(nextPractice("return", ["PASSPILOT"], 1, "issued"), "returned");
  assert.equal(nextPractice("arrive", ["GOPILOT"], 1), "arrived");
  assert.equal(nextPractice("release", ["GOPILOT"], 1, "arrived"), "released");
});

const now = Date.UTC(2026, 11, 20, 12);
const makeEvidence = (): TestEvidence => ({ first: "a", second: "b" });
const check = (setup: DeviceSetup, data: TestEvidence, kind: "google" | "pin", student: string, device: string) => {
  const session = startDeviceTest(setup, data, kind, student, device, now);
  confirmCheckIn(setup, data, session, now + 1000);
  return session;
};

test("assigned test needs the selected student and fresh, exact device evidence", () => {
  const setup: DeviceSetup = { mode: "assigned", assignedGroup: "Laptops" };
  const data = makeEvidence();
  assert.throws(() => startDeviceTest(setup, data, "google", "b", "pc", now));
  assert.throws(() => startDeviceTest(setup, data, "pin", "a", "pc", now));
  const session = startDeviceTest(setup, data, "google", "a", "pc", now);
  assert.equal(completeDeviceTests(setup, now), false);
  assert.throws(() => confirmCheckIn(setup, data, { ...session, device: "other" }, now));
  assert.throws(() => confirmCheckIn(setup, data, session, now + 60 * 60_000));
  confirmCheckIn(setup, data, session, now + 1000);
  assert.equal(completeDeviceTests(setup, now + 1000), true);
  assert.equal(completeDeviceTests(setup, now + 31 * 60_000), false);
});

test("mixed tests require distinct assigned and shared profiles, sign-out and a second PIN on the same shared device", () => {
  const setup: DeviceSetup = { mode: "both", assignedGroup: "Laptops", sharedGroup: "Lab" };
  const data = makeEvidence();
  check(setup, data, "google", "a", "pc");
  assert.throws(() => startDeviceTest(setup, data, "google", "a", "pc", now));
  check(setup, data, "google", "a", "lab-google");
  const first = check(setup, data, "pin", "a", "lab");
  assert.throws(() => startDeviceTest(setup, data, "pin", "b", "lab", now));
  endDeviceTest(setup, data, first, "explicit_sign_out", now + 2000);
  assert.throws(() => confirmCheckIn(setup, data, first, now + 3000));
  assert.equal(completeDeviceTests(setup, now + 3000), false);
  assert.throws(() => startDeviceTest(setup, data, "pin", "b", "other", now + 3000));
  const second = startDeviceTest(setup, data, "pin", "b", "lab", now + 3000);
  confirmCheckIn(setup, data, second, now + 4000);
  assert.equal(completeDeviceTests(setup, now + 4000), true);
});

test("automatic cleanup and stale credentials cannot prove an explicit handoff", () => {
  const setup: DeviceSetup = { mode: "shared", sharedGroup: "Lab" };
  const data = makeEvidence();
  check(setup, data, "google", "a", "lab-google");
  const first = check(setup, data, "pin", "a", "lab");
  endDeviceTest(setup, data, first, "timeout", now + 2000);
  assert.throws(() => startDeviceTest(setup, data, "pin", "b", "lab", now + 3000));
  assert.equal(completeDeviceTests(setup, now + 3000), false);
});


test("legacy keys stay unchanged and managed rotation preserves only the selected groups", () => {
  const schoolId = "44d97ce3-f83f-4de3-a750-caba5327fd05";
  assert.deepEqual(enrollmentPolicyKeys(schoolId, "legacy"), { key: "legacy" });
  const legacy = rotateEnrollmentSecret(schoolId, "legacy");
  assert.equal(managedMode(schoolId, legacy), undefined);
  for (const mode of ["assigned", "shared", "both"] as const) {
    const secret = newManagedSecret(schoolId, mode);
    const keys = enrollmentPolicyKeys(schoolId, secret);
    assert.equal(Boolean(keys.assignedKey), mode !== "shared");
    assert.equal(Boolean(keys.sharedKey), mode !== "assigned");
    assert.notEqual(keys.assignedKey, keys.sharedKey);
    assert.ok(!JSON.stringify(keys).includes(secret));
    const rotated = rotateEnrollmentSecret(schoolId, secret);
    assert.equal(managedMode(schoolId, rotated), mode);
    assert.notEqual(rotated, secret);
    assert.notEqual(enrollmentPolicyKeys(schoolId, rotated).key, keys.key);
  }
});
