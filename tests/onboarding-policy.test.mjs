import assert from "node:assert/strict";
import test from "node:test";
import {
  newApplication,
  amendApplication,
  publicApplication,
  review,
  eligibleProducts,
  recordActivation,
  issueAccess,
  checkAccess,
  matchProof,
  isOwner,
  readApplication,
} from "../src/services/onboardingPolicy.ts";

const form = {
  schoolName: "North",
  contactName: "School IT",
  contactEmail: "it@north.example",
  domain: "north.example",
  studentDomain: "students.north.example",
  billingEmail: "office@north.example",
  studentCount: 999,
  products: ["CLASSPILOT"],
};
const school = () => newApplication(readApplication(form));
const all = ["CLASSPILOT", "GOPILOT", "PASSPILOT"];
const approve = (s) =>
  review(s, "abc", {
    decision: "approved",
    version: s.quote.version,
    evidence: "District directory and purchasing authority confirmed",
  });
test("annual quote uses the invoice adjustments, including 999-seat cap and the minimum", () => {
  const s = school();
  assert.equal(s.quote.totalCents, 300000);
  assert.equal(s.quote.adjustmentItems[0].totalCents, -99600);
  for (const [n, p, d] of [
    [24, 1, 99],
    [25, 1, 100],
    [751, 1, 3000],
    [1001, 1, 3003],
    [180, 2, 900],
    [180, 3, 1080],
  ]) {
    assert.equal(
      newApplication(readApplication({ ...form, studentCount: n, products: all.slice(0, p) })).quote
        .totalCents,
      d * 100,
    );
  }
  for (const change of [
    { products: [] },
    { products: ["CLASSPILOT", "CLASSPILOT"] },
    { studentCount: 0 },
    { studentCount: "50" },
    { contactEmail: "it@else.example" },
    { billingEmail: "buyer@else.example" },
  ]) {
    assert.throws(() => readApplication({ ...form, ...change }));
  }
});
test("revisions preserve the older count, require fresh approval and cannot change a provisioned school", () => {
  const s = school(),
    version = s.quote.version;
  amendApplication(s, readApplication({ ...form, studentCount: 450 }));
  assert.notEqual(s.quote.version, version);
  assert.equal(s.revisions[0].studentCount, 999);
  assert.throws(() => approve(s));
  s.emailVerified = true;
  assert.throws(() =>
    review(s, "abc", { decision: "approved", version, evidence: "district documents checked" }),
  );
  approve(s);
  assert.throws(() => amendApplication(s, readApplication({ ...form, studentCount: 200 })));
  assert.equal(s.decisions.length, 1);
});
test("only the configured owner can review a school and no impersonation is allowed", () => {
  const user = { id: "abc", isSuperAdmin: true };
  assert.equal(isOwner(user, false, "abc"), true);
  assert.equal(isOwner(user, false, undefined), false);
  assert.equal(isOwner(user, true, "abc"), false);
  assert.equal(isOwner({ ...user, isSuperAdmin: false }, false, "abc"), false);
  assert.equal(isOwner(user, false, "xyz"), false);
});
test("a link is school-bound, role-bound, revision-bound and short-lived. Public views omit privileged state", () => {
  const s = school(),
    token = issueAccess(s, "applicant", 1000);
  assert.equal(checkAccess(s, token, 1500), "applicant");
  assert.throws(() => checkAccess(s, token.replace("applicant", "buyer"), 1500));
  assert.throws(() => checkAccess(school(), token, 1500));
  assert.throws(() => checkAccess(s, token, 1000 + 86400001));
  s.setupPrivate = { secret: "private-test" };
  for (const role of ["applicant", "buyer", "owner"]) {
    const projection = publicApplication(s, role);
    assert.doesNotMatch(JSON.stringify(projection), /private-test|accessHashes/);
  }
  amendApplication(s, readApplication({ ...form, studentCount: 450 }));
  assert.throws(() => checkAccess(s, token, 1800));
});
test("DNS proof must cover every exact domain", async () => {
  const s = school(),
    seen = [];
  const lookup = async (name) => {
    seen.push(name);
    return [[s.challenge]];
  };
  assert.equal(await matchProof(s, lookup), true);
  assert.deepEqual(seen.sort(), ["_schoolpilot.north.example", "_schoolpilot.students.north.example"]);
  assert.equal(
    await matchProof(s, async (name) => (name.includes("students") ? [] : [[s.challenge]])),
    false,
  );
});
test("staggered activation requires approval, purchase, setup and release evidence, then shares one term", () => {
  const s = newApplication(readApplication({ ...form, products: all }));
  s.ready.PASSPILOT = true;
  assert.deepEqual(eligibleProducts(s, all), []);
  s.emailVerified = true;
  approve(s);
  s.schoolId = "campus";
  assert.deepEqual(eligibleProducts(s, all), []);
  s.poAcceptedAt = "2026-07-20T00:00:00.000Z";
  assert.deepEqual(eligibleProducts(s, []), []);
  assert.deepEqual(eligibleProducts(s, all), ["PASSPILOT"]);
  recordActivation(s, "PASSPILOT", new Date("2026-08-01T00:00:00Z"));
  assert.deepEqual(eligibleProducts(s, all), []);
  s.ready.CLASSPILOT = true;
  s.paidAt = "2026-09-01T00:00:00Z";
  recordActivation(s, "CLASSPILOT", new Date("2026-09-02T00:00:00Z"));
  assert.equal(s.renewalAt, "2027-08-01T00:00:00.000Z");
  assert.equal(s.termStart, s.activated.PASSPILOT);
  assert.equal(s.activated.GOPILOT, undefined);
});
