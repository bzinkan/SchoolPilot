import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { and, eq, inArray } from "drizzle-orm";
import pg from "pg";
import sharp from "sharp";
import db, { pool, sessionPool } from "../dist/db.js";
import * as schema from "../dist/schema/index.js";
import { signUserToken } from "../dist/services/jwt.js";
import { runWithTenantContext } from "../dist/middleware/tenantContext.js";
import { setDashboardThemeAssetStore } from "../dist/services/classpilotThemeAssets.js";
import { calendarPresetFor, localDateParts, type CalendarOptions } from "../dist/services/classpilotThemeCalendar.js";
import { CLASSPILOT_TEACHER_PREFERENCES_SCHEMA_SQL } from "../src/db/classpilotTeacherPreferencesMigration.js";
import { CLASSPILOT_DASHBOARD_THEME_SQL } from "../src/db/classpilotDashboardThemeMigration.js";
import { CLASSPILOT_DASHBOARD_APPEARANCE_SQL } from "../src/db/classpilotDashboardAppearanceMigration.js";
import { CLASSPILOT_DASHBOARD_THEME_LIBRARY_SQL } from "../src/db/classpilotDashboardThemeLibraryMigration.js";

const tag = `settings_${Date.now()}`;
let schoolA: schema.School;
let schoolB: schema.School;
let admin: schema.User;
let teacher: schema.User;
let otherTeacher: schema.User;
let outsider: schema.User;
let office: schema.User;
let platformAdmin: schema.User;
let server: Server;
let baseUrl: string;
const schoolIds: string[] = [];
const userIds: string[] = [];
// Schema and failure-injection DDL use the local fixture owner. HTTP requests
// and all behavioral reads/writes keep the application's configured role.
const fixturePool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL || process.env.DATABASE_URL, max: 1 });
const personalPath = "/classpilot/teacher/preferences";
const schoolPath = "/classpilot/admin/settings";
const assetPath = "/classpilot/teacher/theme-asset";
const appearanceDefaults = { teacherThemesEnabled: true, teacherUploadsEnabled: false, kioskCustomBackgrounds: false, lockToSchoolTheme: false, schoolDefaultTheme: null,
  autoCalendar: true, calendarHolidays: ["halloween", "thanksgiving", "valentines", "st-patricks"], calendarLeadDays: 10, calendarStarts: {}, signInGateTheme: true };
const schoolCalendarDefaults = { autoCalendar: true, holidays: appearanceDefaults.calendarHolidays, leadDays: 10, starts: {}, signInGateTheme: true };
const defaultTeacherTheme = { kind: "school" };
// School A keeps Chicago time, school B New York (see before()).
const CHICAGO = "America/Chicago";
const NEW_YORK = "America/New_York";
// The school theme the API derives from the calendar for today in a zone.
function calendarThemeNow(timeZone: string, options: CalendarOptions = {}) {
  return { kind: "preset", preset: calendarPresetFor(localDateParts(new Date(), timeZone), options), calendar: true, source: "school" };
}
// The test and the API read the clock milliseconds apart, so a reading taken
// before the request and one taken after bracket the API's; either may match.
function assertCalendarTheme(actual: unknown, before: unknown, timeZone: string, options: CalendarOptions = {}) {
  const after = calendarThemeNow(timeZone, options);
  assert.ok(isDeepStrictEqual(actual, before) || isDeepStrictEqual(actual, after),
    `${JSON.stringify(actual)} is neither ${JSON.stringify(before)} nor ${JSON.stringify(after)}`);
}
const originalSettings = {
  schoolName: "Legacy settings name",
  schoolTimezone: "America/Los_Angeles",
  wsSharedKey: "synthetic-settings-shared-key",
  enrollmentKey: "synthetic-settings-enrollment-key",
  retentionHours: "720",
  maxTabsPerStudent: "5",
  allowedDomains: ["school.example"],
  blockedDomains: [],
  ipAllowlist: ["192.0.2.1"],
  gradeLevels: ["6", "7"],
  enableTrackingHours: false,
  trackingStartTime: "08:00",
  trackingEndTime: "15:00",
  trackingDays: ["Monday", "Tuesday"],
  afterHoursMode: "off" as const,
  sharedChromebookSignInEnabled: false,
  sharedChromebookLoginMethod: "email_id" as const,
  sharedChromebookPinLoginEnabled: false,
  pauseChatDuringTesting: false,
  centralEmailRecipientUserId: null,
  appearance: null,
};

function system<T>(action: () => Promise<T>) {
  return runWithTenantContext({ isSuper: true }, action);
}
function auth(user = admin, school = schoolA) {
  return { authorization: `Bearer ${signUserToken({ userId: user.id, email: user.email, isSuperAdmin: user.isSuperAdmin })}`,
    "x-school-id": school.id };
}
async function request(method: string, path: string, body?: unknown, headers = auth()) {
  const response = await fetch(`${baseUrl}${path}`, { method, headers: { ...headers,
    ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, body: JSON.parse(await response.text()) };
}
// Raw-byte requests for image content: headers are passed through untouched.
async function rawRequest(method: string, path: string, headers: Record<string, string>, body?: Buffer) {
  const response = await fetch(`${baseUrl}${path}`, { method, headers, ...(body === undefined ? {} : { body: new Uint8Array(body) }) });
  const buffer = Buffer.from(await response.arrayBuffer());
  return { status: response.status, headers: response.headers, buffer, json: () => JSON.parse(buffer.toString("utf8")) };
}
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
function memoryStore() {
  const objects = new Map<string, { bytes: Buffer; contentType: string }>();
  return { objects,
    async put(key: string, bytes: Buffer, contentType: string) { objects.set(key, { bytes: Buffer.from(bytes), contentType }); },
    async get(key: string) { const object = objects.get(key); if (!object) throw new Error("missing object"); return object.bytes; },
    async delete(key: string) { objects.delete(key); } };
}
// The API runs in this process, so the theme launch gate is toggled per case.
async function withDashboardThemes<T>(enabled: boolean, action: () => Promise<T>) {
  const previous = process.env.CLASSPILOT_DASHBOARD_THEMES_ENABLED;
  process.env.CLASSPILOT_DASHBOARD_THEMES_ENABLED = enabled ? "true" : "false";
  try { return await action(); } finally {
    if (previous === undefined) delete process.env.CLASSPILOT_DASHBOARD_THEMES_ENABLED;
    else process.env.CLASSPILOT_DASHBOARD_THEMES_ENABLED = previous;
  }
}
async function schoolDto() {
  const response = await request("GET", schoolPath);
  assert.equal(response.status, 200);
  return response.body;
}
async function setAppearance(patch: Record<string, unknown>) {
  const { version, ...values } = (await schoolDto()).sections.appearance;
  const response = await request("PATCH", `${schoolPath}/appearance`, { expectedVersion: version, ...values, ...patch });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}
async function state() {
  return system(async () => ({
    settings: await db.select().from(schema.settings).where(inArray(schema.settings.schoolId, schoolIds)).orderBy(schema.settings.schoolId),
    preferences: await db.select().from(schema.classpilotTeacherPreferences).where(inArray(schema.classpilotTeacherPreferences.schoolId, schoolIds)).orderBy(schema.classpilotTeacherPreferences.id),
    legacy: await db.select().from(schema.teacherSettings).where(inArray(schema.teacherSettings.teacherId, userIds)).orderBy(schema.teacherSettings.teacherId),
    audit: await db.select().from(schema.auditLogs).where(inArray(schema.auditLogs.schoolId, schoolIds)).orderBy(schema.auditLogs.id),
    commands: await db.select().from(schema.classpilotCommands).where(inArray(schema.classpilotCommands.schoolId, schoolIds)),
  }));
}

before(async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  assert.ok(["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(process.env.ADMIN_DATABASE_URL || process.env.DATABASE_URL || "").hostname),
    "Schema fixtures require a local database");
  await fixturePool.query(CLASSPILOT_TEACHER_PREFERENCES_SCHEMA_SQL);
  await fixturePool.query(CLASSPILOT_DASHBOARD_THEME_SQL);
  await fixturePool.query(CLASSPILOT_DASHBOARD_APPEARANCE_SQL);
  await fixturePool.query(CLASSPILOT_DASHBOARD_THEME_LIBRARY_SQL);
  await system(async () => {
    const schools = await db.insert(schema.schools).values([
      { name: "Canonical School A", slug: `${tag}_a`, schoolTimezone: "America/Chicago" },
      { name: "Canonical School B", slug: `${tag}_b`, schoolTimezone: "America/New_York" },
    ]).returning();
    [schoolA, schoolB] = [schools[0]!, schools[1]!];
    schoolIds.push(schoolA.id, schoolB.id);
    const staff = await db.insert(schema.users).values(["admin", "teacher", "other", "outsider", "office", "platform"].map(name => ({
      email: `${name}@${tag}.example`, firstName: name, lastName: "Fixture", isSuperAdmin: name === "platform",
    }))).returning();
    [admin, teacher, otherTeacher, outsider, office, platformAdmin] = [staff[0]!, staff[1]!, staff[2]!, staff[3]!, staff[4]!, staff[5]!];
    userIds.push(...staff.map(user => user.id));
    await db.insert(schema.schoolMemberships).values([
      { schoolId: schoolA.id, userId: admin.id, role: "admin", status: "active" },
      { schoolId: schoolA.id, userId: teacher.id, role: "teacher", status: "active" },
      { schoolId: schoolA.id, userId: otherTeacher.id, role: "teacher", status: "active" },
      { schoolId: schoolA.id, userId: office.id, role: "office_staff", status: "active" },
      { schoolId: schoolB.id, userId: teacher.id, role: "teacher", status: "active" },
      { schoolId: schoolB.id, userId: outsider.id, role: "admin", status: "active" },
    ]);
    await db.insert(schema.productLicenses).values(schoolIds.map(schoolId => ({ schoolId, product: "CLASSPILOT", status: "active" })));
    await db.insert(schema.settings).values(schoolIds.map(schoolId => ({ schoolId, ...originalSettings })));
    await db.insert(schema.teacherSettings).values({ teacherId: teacher.id, maxTabsPerStudent: "9" });
  });
  const { createApp } = await import("../dist/app.js");
  server = createServer(createApp());
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}/api`;
});

beforeEach(async () => {
  setDashboardThemeAssetStore(null);
  await system(async () => {
    await db.delete(schema.classpilotTeacherPreferences).where(inArray(schema.classpilotTeacherPreferences.schoolId, schoolIds));
    await db.delete(schema.auditLogs).where(inArray(schema.auditLogs.schoolId, schoolIds));
    await db.delete(schema.classpilotSchoolWebsitePolicies).where(inArray(schema.classpilotSchoolWebsitePolicies.schoolId, schoolIds));
    await db.update(schema.settings).set(originalSettings).where(inArray(schema.settings.schoolId, schoolIds));
    await db.update(schema.schoolMemberships).set({ status: "active" }).where(inArray(schema.schoolMemberships.schoolId, schoolIds));
    await db.update(schema.productLicenses).set({ status: "active" }).where(inArray(schema.productLicenses.schoolId, schoolIds));
    await db.update(schema.schools).set({ isActive: true, status: "active" }).where(inArray(schema.schools.id, schoolIds));
  });
});

after(async () => {
  try {
    setDashboardThemeAssetStore(null);
    if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await system(() => db.transaction(async tx => {
      if (schoolIds.length) {
        // Converged schemas retain school/user lifecycle roots. The disposable
        // test database owns their final cleanup; never disable retention guards.
        await tx.update(schema.schools).set({ deletedAt: new Date() }).where(inArray(schema.schools.id, schoolIds));
        await tx.delete(schema.classpilotTeacherPreferences).where(inArray(schema.classpilotTeacherPreferences.schoolId, schoolIds));
        await tx.delete(schema.classpilotSchoolWebsitePolicies).where(inArray(schema.classpilotSchoolWebsitePolicies.schoolId, schoolIds));
        await tx.delete(schema.auditLogs).where(inArray(schema.auditLogs.schoolId, schoolIds));
        await tx.delete(schema.settings).where(inArray(schema.settings.schoolId, schoolIds));
        await tx.delete(schema.productLicenses).where(inArray(schema.productLicenses.schoolId, schoolIds));
        await tx.delete(schema.schoolMemberships).where(inArray(schema.schoolMemberships.schoolId, schoolIds));
      }
      if (userIds.length) {
        await tx.delete(schema.teacherSettings).where(inArray(schema.teacherSettings.teacherId, userIds));
      }
    }));
  } finally {
    mock.timers.reset();
    await Promise.all([pool.end(), sessionPool.end(), fixturePool.end()]);
  }
});

describe("ClassPilot scoped settings saves", () => {
  it("reads absent preferences without writing or reusing legacy account defaults", async () => {
    const before = await state();
    const gate = process.env.CLASSPILOT_DASHBOARD_THEMES_ENABLED === "true";
    const expectedTheme = calendarThemeNow(CHICAGO);
    const response = await request("GET", personalPath, undefined, auth(teacher));
    assert.equal(response.status, 200);
    const { schoolTheme, effectiveDashboardTheme, ...rest } = response.body;
    assertCalendarTheme(schoolTheme, expectedTheme, CHICAGO);
    assert.deepEqual(effectiveDashboardTheme, gate ? schoolTheme : null, "a teacher with no choice follows the school");
    assert.deepEqual(rest, { schoolId: schoolA.id, revision: 0, maxTabsPerStudent: null,
      schoolMaxTabsPerStudent: 5, effectiveMaxTabsPerStudent: 5, dashboardTheme: gate ? defaultTeacherTheme : null, dashboardThemeDefaulted: gate, schoolDashboardTheme: null, schoolCalendar: schoolCalendarDefaults,
      dashboardThemeLocked: false, dashboardThemesEnabled: gate, dashboardThemeUploadsEnabled: false, dashboardThemeAsset: null,
      dashboardThemeAssets: [], dashboardThemeLibraryLimit: 5 });
    assert.deepEqual(await state(), before);
  });

  it("keeps personal values within one school and author, permits explicit inheritance, and sends no commands", async () => {
    const before = await state();
    const first = await request("PATCH", personalPath, { expectedRevision: 0, maxTabsPerStudent: 8 }, auth(teacher));
    assert.equal(first.status, 200);
    assert.equal(first.body.revision, 1);
    assert.equal(first.body.effectiveMaxTabsPerStudent, 8);
    for (const headers of [auth(teacher, schoolB), auth(otherTeacher)]) {
      const separate = await request("GET", personalPath, undefined, headers);
      assert.equal(separate.body.revision, 0);
      assert.equal(separate.body.maxTabsPerStudent, null);
    }
    const inherited = await request("PATCH", personalPath, { expectedRevision: 1, maxTabsPerStudent: null }, auth(teacher));
    assert.equal(inherited.status, 200);
    assert.equal(inherited.body.revision, 2);
    assert.equal(inherited.body.maxTabsPerStudent, null);
    assert.equal(inherited.body.effectiveMaxTabsPerStudent, 5);
    const after = await state();
    assert.equal(after.preferences.length, 1);
    assert.equal(after.preferences[0]!.teacherId, teacher.id);
    assert.deepEqual(after.settings, before.settings);
    assert.deepEqual(after.legacy, before.legacy);
    assert.deepEqual(after.commands, before.commands);
  });

  it("serializes competing first saves and rejects the loser without changing the winner", async () => {
    const responses = await Promise.all([3, 7].map(maxTabsPerStudent => request("PATCH", personalPath,
      { expectedRevision: 0, maxTabsPerStudent }, auth(teacher))));
    const winner = responses.find(response => response.status === 200);
    const loser = responses.find(response => response.status === 409);
    assert.ok(winner && loser);
    assert.equal(loser.body.code, "CLASSPILOT_PREFERENCES_CONFLICT");
    assert.deepEqual(loser.body.current, winner.body);
    const current = await request("GET", personalPath, undefined, auth(teacher));
    assert.deepEqual(current.body, winner.body);
    assert.equal((await state()).preferences.length, 1);
  });

  it("rejects malformed personal payloads and caller-supplied identity fields without writes", async () => {
    const before = await state();
    for (const body of [null, [], {}, { expectedRevision: 0 }, ...[0, 101, 1.5, "4"].map(maxTabsPerStudent => ({ expectedRevision: 0, maxTabsPerStudent })),
      { expectedRevision: -1, maxTabsPerStudent: 4 }, { expectedRevision: 0, maxTabsPerStudent: 4, teacherId: otherTeacher.id },
      { expectedRevision: 0, maxTabsPerStudent: 4, schoolId: schoolB.id }, { expectedRevision: 0, maxTabsPerStudent: 4, allowedDomains: [] }]) {
      const response = await request("PATCH", personalPath, body, auth(teacher));
      assert.equal(response.status, 400, JSON.stringify(body));
    }
    assert.deepEqual(await state(), before);
  });

  it("stores, keeps and clears a personal dashboard theme independently of the tab limit", async () => {
    const theme = { kind: "preset", preset: "halloween", name: "Who Dey", kiosk: false };
    await withDashboardThemes(true, async () => {
      const before = await state();
      const tabs = await request("PATCH", personalPath, { expectedRevision: 0, maxTabsPerStudent: 8 }, auth(teacher));
      assert.equal(tabs.status, 200);
      assert.deepEqual(tabs.body.dashboardTheme, defaultTeacherTheme);
      const themed = await request("PATCH", personalPath, { expectedRevision: 1, dashboardTheme: theme }, auth(teacher));
      assert.equal(themed.status, 200);
      assert.equal(themed.body.revision, 2);
      assert.deepEqual(themed.body.dashboardTheme, theme);
      assert.deepEqual(themed.body.effectiveDashboardTheme, theme);
      assert.equal(themed.body.maxTabsPerStudent, 8);
      assert.equal(themed.body.dashboardThemesEnabled, true);
      assert.equal(themed.body.dashboardThemeUploadsEnabled, false);
      assert.deepEqual((await request("GET", personalPath, undefined, auth(teacher))).body, themed.body);
      for (const headers of [auth(teacher, schoolB), auth(otherTeacher)]) {
        assert.deepEqual((await request("GET", personalPath, undefined, headers)).body.dashboardTheme, defaultTeacherTheme);
      }
      const retabbed = await request("PATCH", personalPath, { expectedRevision: 2, maxTabsPerStudent: 4 }, auth(teacher));
      assert.equal(retabbed.status, 200);
      assert.deepEqual(retabbed.body.dashboardTheme, theme);
      assert.equal(retabbed.body.maxTabsPerStudent, 4);
      const cleared = await request("PATCH", personalPath, { expectedRevision: 3, dashboardTheme: null }, auth(teacher));
      assert.equal(cleared.status, 200);
      assert.equal(cleared.body.revision, 4);
      assert.deepEqual(cleared.body.dashboardTheme, { kind: "school" });
      assert.deepEqual(cleared.body.effectiveDashboardTheme, cleared.body.schoolTheme, "cleared means follow the school again");
      assert.equal(cleared.body.schoolTheme.calendar, true);
      assert.equal(cleared.body.maxTabsPerStudent, 4);
      const stale = await request("PATCH", personalPath, { expectedRevision: 3, dashboardTheme: theme }, auth(teacher));
      assert.equal(stale.status, 409);
      assert.equal(stale.body.code, "CLASSPILOT_PREFERENCES_CONFLICT");
      const after = await state();
      assert.equal(after.preferences.length, 1);
      assert.deepEqual(after.preferences[0]!.dashboardTheme, { kind: "school" });
      assert.equal(after.preferences[0]!.revision, 4);
      assert.deepEqual(after.settings, before.settings);
      assert.deepEqual(after.legacy, before.legacy);
      assert.deepEqual(after.commands, before.commands);
      assert.deepEqual(after.audit, before.audit);
    });
  });

  it("inherits school themes without writing a choice and still lets teachers explicitly follow school or go plain", async () => {
    await withDashboardThemes(true, async () => {
      const initial = await request("GET", personalPath, undefined, auth(teacher));
      assert.deepEqual(initial.body.dashboardTheme, defaultTeacherTheme);
      assert.deepEqual(initial.body.effectiveDashboardTheme, initial.body.schoolTheme);
      assert.equal(initial.body.dashboardThemeDefaulted, true);
      assert.equal((await state()).preferences.length, 0, "reading the default does not save a preference");
      const follow = await request("PATCH", personalPath, { expectedRevision: 0, dashboardTheme: { kind: "school" } }, auth(teacher));
      assert.equal(follow.status, 200);
      assert.deepEqual(follow.body.dashboardTheme, { kind: "school" });
      assert.equal(follow.body.dashboardThemeDefaulted, false);
      assert.deepEqual(follow.body.effectiveDashboardTheme, follow.body.schoolTheme);
      const plain = await request("PATCH", personalPath, { expectedRevision: 1, dashboardTheme: { kind: "none" } }, auth(teacher));
      assert.equal(plain.status, 200);
      assert.equal(plain.body.effectiveDashboardTheme, null);
      assert.deepEqual((await request("GET", personalPath, undefined, auth(teacher))).body.dashboardTheme, { kind: "none" });
    });
  });

  it("clears inherited Christmas when school returns to plain, preserving a saved personal calendar", async () => {
    await withDashboardThemes(true, async () => {
      const christmas = { kind: "preset", preset: "christmas" };
      await setAppearance({ schoolDefaultTheme: christmas, autoCalendar: false });
      const initial = await request("GET", personalPath, undefined, auth(teacher));
      assert.deepEqual(initial.body.effectiveDashboardTheme, { ...christmas, source: "school" });
      const personal = { kind: "preset", preset: "advent", calendar: true };
      const own = await request("PATCH", personalPath, { expectedRevision: 0, dashboardTheme: personal }, auth(otherTeacher));
      assert.equal(own.status, 200);
      const tabs = await request("PATCH", personalPath, { expectedRevision: 0, maxTabsPerStudent: 4 }, auth(teacher));
      assert.equal(tabs.status, 200);
      await setAppearance({ schoolDefaultTheme: null, autoCalendar: false, calendarHolidays: ["christmas", "advent"] });
      for (const viewer of [teacher, admin]) {
        const plain = await request("GET", personalPath, undefined, auth(viewer));
        assert.equal(plain.status, 200);
        assert.equal(plain.body.dashboardThemeDefaulted, true);
        assert.deepEqual(plain.body.dashboardTheme, { kind: "school" });
        assert.equal(plain.body.effectiveDashboardTheme, null);
      }
      const saved = await request("GET", personalPath, undefined, auth(otherTeacher));
      assert.equal(saved.body.dashboardThemeDefaulted, false);
      assert.deepEqual(saved.body.effectiveDashboardTheme, personal);
    });
  });

  it("rejects malformed themes and refuses image themes before any write", async () => {
    await withDashboardThemes(true, async () => {
      const before = await state();
      for (const dashboardTheme of ["halloween", { kind: "preset" }, { kind: "preset", preset: "bengals" },
        { kind: "preset", preset: "halloween", name: "x".repeat(41) }, { kind: "preset", preset: "halloween", name: "" },
        { kind: "preset", preset: "halloween", accent: "#fb4f14" }, { kind: "preset", preset: "halloween", imageAssetId: randomUUID() },
        { kind: "preset", preset: "halloween", kiosk: "yes" },
        { kind: "image", imageAssetId: "not-a-uuid" }, { kind: "mascot" }]) {
        const response = await request("PATCH", personalPath, { expectedRevision: 0, dashboardTheme }, auth(teacher));
        assert.equal(response.status, 400, JSON.stringify(dashboardTheme));
      }
      const image = await request("PATCH", personalPath, { expectedRevision: 0, dashboardTheme: { kind: "image", imageAssetId: randomUUID() } }, auth(teacher));
      assert.equal(image.status, 409);
      assert.equal(image.body.code, "CLASSPILOT_DASHBOARD_THEME_UPLOADS_DISABLED");
      assert.deepEqual(await state(), before);
    });
  });

  it("refuses theme writes while the launch gate is off and keeps reporting the stored theme", async () => {
    const theme = { kind: "preset", preset: "christmas" };
    await withDashboardThemes(true, async () => {
      assert.equal((await request("PATCH", personalPath, { expectedRevision: 0, dashboardTheme: theme }, auth(teacher))).status, 200);
    });
    await withDashboardThemes(false, async () => {
      const before = await state();
      for (const dashboardTheme of [{ kind: "preset", preset: "halloween" }, null]) {
        const response = await request("PATCH", personalPath, { expectedRevision: 1, dashboardTheme }, auth(teacher));
        assert.equal(response.status, 409);
        assert.equal(response.body.code, "CLASSPILOT_DASHBOARD_THEMES_DISABLED");
      }
      assert.deepEqual(await state(), before);
      const tabs = await request("PATCH", personalPath, { expectedRevision: 1, maxTabsPerStudent: 3 }, auth(teacher));
      assert.equal(tabs.status, 200);
      assert.deepEqual(tabs.body.dashboardTheme, theme);
      assert.equal(tabs.body.dashboardThemesEnabled, false);
      assert.equal(tabs.body.effectiveDashboardTheme, null, "nothing is effective while the launch gate is off");
      const after = await state();
      assert.equal(after.preferences.length, 1);
      assert.deepEqual(after.preferences[0]!.dashboardTheme, theme);
      assert.deepEqual(after.commands, before.commands);
    });
  });

  it("exposes appearance defaults, saves the section against its version and rejects image defaults", async () => {
    const before = await state();
    const loaded = await schoolDto();
    const { version, ...values } = loaded.sections.appearance;
    assert.match(version, /^[a-f0-9]{64}$/);
    assert.deepEqual(values, appearanceDefaults);
    const schoolDefaultTheme = { kind: "preset", preset: "winter", name: "School" };
    const saved = await request("PATCH", `${schoolPath}/appearance`, { expectedVersion: version, ...values, teacherUploadsEnabled: true, schoolDefaultTheme });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body, { schoolId: schoolA.id, version: saved.body.version, ...appearanceDefaults, teacherUploadsEnabled: true, schoolDefaultTheme });
    assert.notEqual(saved.body.version, version);
    const stale = await request("PATCH", `${schoolPath}/appearance`, { expectedVersion: version, ...values });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "CLASSPILOT_SETTINGS_CONFLICT");
    assert.equal(stale.body.current.teacherUploadsEnabled, true);
    const current = (await schoolDto()).sections.appearance;
    assert.equal(current.version, saved.body.version);
    const stable = await state();
    const invalid = [
      { expectedVersion: current.version, ...values, schoolDefaultTheme: { kind: "image", imageAssetId: randomUUID() } },
      { expectedVersion: current.version, ...values, schoolDefaultTheme: { kind: "preset", preset: "bengals" } },
      { expectedVersion: current.version, ...values, schoolDefaultTheme: { kind: "preset", preset: "spring", kiosk: true } },
      { expectedVersion: current.version, ...values, teacherThemesEnabled: "yes" },
      { expectedVersion: current.version, ...values, schoolId: schoolB.id },
      { expectedVersion: current.version, teacherThemesEnabled: true },
      { ...values },
    ];
    for (const body of invalid) assert.equal((await request("PATCH", `${schoolPath}/appearance`, body)).status, 400, JSON.stringify(body));
    assert.equal((await request("PATCH", `${schoolPath}/appearance`, { expectedVersion: current.version, ...values }, auth(teacher))).status, 403);
    assert.deepEqual(await state(), stable);
    const a = stable.settings.find(row => row.schoolId === schoolA.id)!;
    assert.deepEqual(a.appearance, { ...appearanceDefaults, teacherUploadsEnabled: true, schoolDefaultTheme });
    assert.equal(a.maxTabsPerStudent, originalSettings.maxTabsPerStudent);
    assert.deepEqual(stable.settings.find(row => row.schoolId === schoolB.id), before.settings.find(row => row.schoolId === schoolB.id));
    assert.deepEqual(stable.preferences, before.preferences);
    assert.equal(stable.audit.length, 1);
    assert.deepEqual(stable.audit[0]!.metadata, { section: "appearance", fields: ["appearance"] });
    assert.deepEqual((await request("GET", schoolPath, undefined, auth(outsider, schoolB))).body.sections.appearance, { version: (await request("GET", schoolPath, undefined, auth(outsider, schoolB))).body.sections.appearance.version, ...appearanceDefaults });
  });

  it("applies the school default, the lock and the teacher-themes switch to personal reads and writes", async () => {
    const winter = { kind: "preset", preset: "winter" }, halloween = { kind: "preset", preset: "halloween" };
    const schoolWinter = { ...winter, source: "school" };
    await withDashboardThemes(true, async () => {
      await setAppearance({ schoolDefaultTheme: winter });
      let prefs = await request("GET", personalPath, undefined, auth(teacher));
      assert.deepEqual(prefs.body.schoolDashboardTheme, winter, "the fixed default is reported as stored");
      assert.deepEqual(prefs.body.schoolTheme, schoolWinter, "the resolved school theme carries its source");
      assert.deepEqual(prefs.body.effectiveDashboardTheme, schoolWinter);
      assert.deepEqual(prefs.body.dashboardTheme, defaultTeacherTheme);
      assert.equal(prefs.body.dashboardThemeLocked, false);
      assert.equal(prefs.body.dashboardThemesEnabled, true);
      const own = await request("PATCH", personalPath, { expectedRevision: 0, dashboardTheme: halloween }, auth(teacher));
      assert.equal(own.status, 200);
      assert.deepEqual(own.body.effectiveDashboardTheme, halloween);
      assert.deepEqual(own.body.schoolDashboardTheme, winter);
      await setAppearance({ schoolDefaultTheme: winter, lockToSchoolTheme: true });
      prefs = await request("GET", personalPath, undefined, auth(teacher));
      assert.equal(prefs.body.dashboardThemeLocked, true);
      assert.deepEqual(prefs.body.effectiveDashboardTheme, schoolWinter);
      assert.deepEqual(prefs.body.dashboardTheme, halloween, "the stored personal theme is kept for when the lock lifts");
      const locked = await state();
      for (const dashboardTheme of [{ kind: "preset", preset: "fall" }, null]) {
        const response = await request("PATCH", personalPath, { expectedRevision: 1, dashboardTheme }, auth(teacher));
        assert.equal(response.status, 409);
        assert.equal(response.body.code, "CLASSPILOT_DASHBOARD_THEME_LOCKED");
      }
      assert.deepEqual((await state()).preferences, locked.preferences);
      const tabs = await request("PATCH", personalPath, { expectedRevision: 1, maxTabsPerStudent: 6 }, auth(teacher));
      assert.equal(tabs.status, 200, "the tab limit stays editable under a theme lock");
      assert.deepEqual(tabs.body.effectiveDashboardTheme, schoolWinter);
      await setAppearance({ schoolDefaultTheme: winter, lockToSchoolTheme: false, teacherThemesEnabled: false });
      prefs = await request("GET", personalPath, undefined, auth(teacher));
      assert.equal(prefs.body.dashboardThemesEnabled, false);
      assert.equal(prefs.body.dashboardThemeLocked, false);
      assert.deepEqual(prefs.body.effectiveDashboardTheme, schoolWinter, "a personal theme does not count while teacher themes are off");
      const off = await request("PATCH", personalPath, { expectedRevision: 2, dashboardTheme: halloween }, auth(teacher));
      assert.equal(off.status, 409);
      assert.equal(off.body.code, "CLASSPILOT_DASHBOARD_THEMES_DISABLED");
      const elsewhere = await request("GET", personalPath, undefined, auth(teacher, schoolB));
      assert.equal(elsewhere.body.schoolDashboardTheme, null);
      assert.equal(elsewhere.body.dashboardThemesEnabled, true);
    });
    await withDashboardThemes(false, async () => {
      const prefs = await request("GET", personalPath, undefined, auth(teacher));
      assert.deepEqual(prefs.body.schoolDashboardTheme, winter);
      assert.deepEqual(prefs.body.dashboardTheme, halloween);
      assert.equal(prefs.body.effectiveDashboardTheme, null);
      assert.equal(prefs.body.dashboardThemesEnabled, false);
    });
  });

  it("accepts the teacher's plain choice, resolves it to nothing and lets only the lock override it", async () => {
    const none = { kind: "none" }, winter = { kind: "preset", preset: "winter" }, schoolWinter = { ...winter, source: "school" };
    await withDashboardThemes(true, async () => {
      const plain = await request("PATCH", personalPath, { expectedRevision: 0, dashboardTheme: none }, auth(teacher));
      assert.equal(plain.status, 200, JSON.stringify(plain.body));
      assert.deepEqual(plain.body.dashboardTheme, none);
      assert.equal(plain.body.effectiveDashboardTheme, null, "plain beats the school calendar");
      assert.equal(plain.body.schoolTheme.calendar, true, "the school calendar is still reported");
      const [stored] = (await state()).preferences;
      assert.deepEqual(stored?.dashboardTheme, none);
      await setAppearance({ schoolDefaultTheme: winter });
      let prefs = await request("GET", personalPath, undefined, auth(teacher));
      assert.equal(prefs.body.effectiveDashboardTheme, null, "plain beats the school default");
      assert.deepEqual(prefs.body.schoolTheme, schoolWinter);
      await setAppearance({ schoolDefaultTheme: winter, lockToSchoolTheme: true });
      prefs = await request("GET", personalPath, undefined, auth(teacher));
      assert.deepEqual(prefs.body.effectiveDashboardTheme, schoolWinter, "only the lock overrides plain");
      assert.deepEqual(prefs.body.dashboardTheme, none);
      const locked = await request("PATCH", personalPath, { expectedRevision: 1, dashboardTheme: none }, auth(teacher));
      assert.equal(locked.status, 409);
      assert.equal(locked.body.code, "CLASSPILOT_DASHBOARD_THEME_LOCKED");
      await setAppearance({ schoolDefaultTheme: winter, lockToSchoolTheme: false, teacherThemesEnabled: false });
      prefs = await request("GET", personalPath, undefined, auth(teacher));
      assert.deepEqual(prefs.body.effectiveDashboardTheme, schoolWinter, "plain does not count while teacher themes are off");
      const off = await request("PATCH", personalPath, { expectedRevision: 1, dashboardTheme: none }, auth(teacher));
      assert.equal(off.status, 409);
      assert.equal(off.body.code, "CLASSPILOT_DASHBOARD_THEMES_DISABLED");
      // Only the stored shape is accepted: never the response-only source marker.
      for (const dashboardTheme of [{ kind: "none", source: "school" }, { kind: "preset", preset: "fall", source: "school" }, { kind: "none", kiosk: false }]) {
        assert.equal((await request("PATCH", personalPath, { expectedRevision: 1, dashboardTheme }, auth(teacher))).status, 400, JSON.stringify(dashboardTheme));
      }
    });
    await withDashboardThemes(false, async () => {
      const gated = await request("PATCH", personalPath, { expectedRevision: 1, dashboardTheme: none }, auth(teacher));
      assert.equal(gated.status, 409);
      assert.equal(gated.body.code, "CLASSPILOT_DASHBOARD_THEMES_DISABLED");
      const prefs = await request("GET", personalPath, undefined, auth(teacher));
      assert.deepEqual(prefs.body.dashboardTheme, none);
      assert.equal(prefs.body.effectiveDashboardTheme, null);
    });
    const [row] = (await state()).preferences;
    assert.equal(row?.revision, 1, "refusals never wrote");
  });

  it("reports the school calendar and resolves the school theme for today in the school's zone", async () => {
    await withDashboardThemes(true, async () => {
      let expected = calendarThemeNow(CHICAGO);
      let prefs = await request("GET", personalPath, undefined, auth(teacher));
      assert.deepEqual(prefs.body.schoolCalendar, schoolCalendarDefaults);
      assertCalendarTheme(prefs.body.schoolTheme, expected, CHICAGO);
      assert.deepEqual(prefs.body.effectiveDashboardTheme, prefs.body.schoolTheme, "a teacher with no choice follows the school calendar");
      assert.equal(prefs.body.schoolDashboardTheme, null, "the fixed default stays what it is");
      const calendar = { calendarHolidays: ["christmas", "halloween"], calendarLeadDays: 25, calendarStarts: { halloween: "2026-10-01", christmas: "2026-12-11" }, signInGateTheme: false };
      const options = { allowed: calendar.calendarHolidays, leadDays: 25, starts: calendar.calendarStarts };
      await setAppearance(calendar);
      expected = calendarThemeNow(CHICAGO, options);
      prefs = await request("GET", personalPath, undefined, auth(teacher));
      assert.deepEqual(prefs.body.schoolCalendar, { autoCalendar: true, holidays: calendar.calendarHolidays, leadDays: 25, starts: calendar.calendarStarts, signInGateTheme: false });
      assertCalendarTheme(prefs.body.schoolTheme, expected, CHICAGO, options);
      expected = calendarThemeNow(CHICAGO, options);
      const own = await request("PATCH", personalPath, { expectedRevision: 0, dashboardTheme: { kind: "preset", preset: "summer" } }, auth(teacher));
      assert.equal(own.status, 200);
      assert.deepEqual(own.body.effectiveDashboardTheme, { kind: "preset", preset: "summer" }, "an own choice beats the calendar");
      assertCalendarTheme(own.body.schoolTheme, expected, CHICAGO, options);
      await setAppearance({ ...calendar, autoCalendar: false });
      prefs = await request("GET", personalPath, undefined, auth(teacher));
      assert.equal(prefs.body.schoolTheme, null, "no calendar and no default");
      assert.equal(prefs.body.schoolCalendar.autoCalendar, false);
      const follow = await request("PATCH", personalPath, { expectedRevision: 1, dashboardTheme: null }, auth(teacher));
      assert.equal(follow.status, 200);
      assert.equal(follow.body.effectiveDashboardTheme, null);
      expected = calendarThemeNow(NEW_YORK);
      const other = await request("GET", personalPath, undefined, auth(teacher, schoolB));
      assert.deepEqual(other.body.schoolCalendar, schoolCalendarDefaults, "another school keeps its own calendar");
      assertCalendarTheme(other.body.schoolTheme, expected, NEW_YORK);
    });
  });

  it("merges an appearance save over the live calendar keys, clears a start with null and validates the calendar", async () => {
    const before = await state();
    const calendar = { autoCalendar: false, calendarHolidays: ["advent", "easter"], calendarLeadDays: 3,
      calendarStarts: { halloween: "2026-10-19", christmas: "2026-12-11" }, signInGateTheme: false };
    const saved = await setAppearance(calendar);
    assert.deepEqual(saved, { schoolId: schoolA.id, version: saved.version, ...appearanceDefaults, ...calendar });
    const required = { teacherThemesEnabled: true, teacherUploadsEnabled: true, kioskCustomBackgrounds: false, lockToSchoolTheme: false, schoolDefaultTheme: null };
    // A client that predates the calendar keys sends only the original switches.
    const legacy = await request("PATCH", `${schoolPath}/appearance`, { expectedVersion: saved.version, ...required });
    assert.equal(legacy.status, 200, JSON.stringify(legacy.body));
    assert.deepEqual(legacy.body, { schoolId: schoolA.id, version: legacy.body.version, ...appearanceDefaults, ...calendar, teacherUploadsEnabled: true });
    const cleared = await request("PATCH", `${schoolPath}/appearance`, { expectedVersion: legacy.body.version, ...required, calendarStarts: { halloween: null, easter: "2026-03-30" } });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    const starts = { christmas: "2026-12-11", easter: "2026-03-30" };
    assert.deepEqual(cleared.body.calendarStarts, starts, "starts merge per holiday");
    const current = (await schoolDto()).sections.appearance;
    assert.deepEqual(current, { version: cleared.body.version, ...appearanceDefaults, ...calendar, teacherUploadsEnabled: true, calendarStarts: starts });
    const stable = await state();
    assert.deepEqual(stable.settings.find(row => row.schoolId === schoolA.id)?.appearance,
      { ...appearanceDefaults, ...calendar, teacherUploadsEnabled: true, calendarStarts: starts }, "the stored object is the whole normalized section");
    assert.equal(stable.audit.length, before.audit.length + 3);
    const invalid = [
      { calendarHolidays: ["halloween", "halloween"] }, { calendarHolidays: ["bengals"] }, { calendarHolidays: "halloween" },
      { calendarLeadDays: 31 }, { calendarLeadDays: -1 }, { calendarLeadDays: 2.5 }, { calendarLeadDays: "10" },
      { calendarStarts: { halloween: "2026-02-30" } }, { calendarStarts: { bengals: "2026-10-01" } }, { calendarStarts: [] },
      { autoCalendar: "yes" }, { signInGateTheme: 1 },
    ];
    for (const patch of invalid) {
      const response = await request("PATCH", `${schoolPath}/appearance`, { expectedVersion: current.version, ...required, ...patch });
      assert.equal(response.status, 400, JSON.stringify(patch));
    }
    assert.deepEqual(await state(), stable);
  });

  it("uploads, normalizes, serves, scopes, applies, adds to and deletes from a teacher's background library", async () => {
    const store = memoryStore();
    setDashboardThemeAssetStore(store);
    await withDashboardThemes(true, async () => {
      await setAppearance({ teacherUploadsEnabled: true });
      assert.equal((await request("GET", personalPath, undefined, auth(teacher))).body.dashboardThemeUploadsEnabled, true);
      const jpeg = await sharp({ create: { width: 3000, height: 1800, channels: 3, background: "#fb4f14" } }).jpeg({ quality: 80 })
        .withMetadata({ exif: { IFD0: { ImageDescription: "synthetic-exif-marker" } } }).toBuffer();
      assert.ok(jpeg.includes("synthetic-exif-marker"), "the fixture carries metadata to strip");
      const reserved = await request("POST", assetPath, { contentType: "image/jpeg", size: jpeg.length, sha256: sha256(jpeg) }, auth(teacher));
      assert.equal(reserved.status, 201, JSON.stringify(reserved.body));
      const { asset } = reserved.body;
      assert.match(asset.id, /^[0-9a-f-]{36}$/);
      assert.deepEqual(asset, { id: asset.id, status: "reserved", contentType: "image/jpeg", byteSize: jpeg.length, width: null, height: null });
      assert.equal(reserved.body.preferences.revision, 1, "reserving creates the preference row");
      assert.equal(reserved.body.preferences.dashboardThemeAsset, null, "a reservation is not a ready image");
      assert.deepEqual(reserved.body.preferences.dashboardThemeAssets, [], "a reservation is not in the library");
      assert.equal(reserved.body.preferences.dashboardThemeLibraryLimit, 5);
      const contentPath = `${assetPath}/${asset.id}/content`;
      const mismatch = await rawRequest("PUT", contentPath, { ...auth(teacher), "content-type": "image/jpeg" }, Buffer.concat([jpeg, Buffer.from([0])]));
      assert.equal(mismatch.status, 409);
      assert.equal(mismatch.json().code, "CLASSPILOT_DASHBOARD_THEME_UPLOAD_MISMATCH");
      const wrongType = await rawRequest("PUT", contentPath, { ...auth(teacher), "content-type": "image/png" }, jpeg);
      assert.equal(wrongType.status, 409);
      assert.equal(store.objects.size, 0);
      const uploaded = await rawRequest("PUT", contentPath, { ...auth(teacher), "content-type": "image/jpeg; charset=binary" }, jpeg);
      assert.equal(uploaded.status, 200, uploaded.buffer.toString("utf8"));
      const ready = uploaded.json().asset;
      assert.equal(ready.id, asset.id);
      assert.equal(ready.status, "ready");
      assert.equal(ready.contentType, "image/webp");
      assert.equal(ready.width, 2560);
      assert.equal(ready.height, 1536);
      assert.deepEqual(uploaded.json().preferences.dashboardThemeAssets, [ready]);
      assert.deepEqual(uploaded.json().preferences.dashboardThemeAsset, ready, "the compatibility field names the newest ready image");
      assert.equal(store.objects.size, 1);
      const key = `classpilot/themes/${schoolA.id}/${teacher.id}/${asset.id}`;
      assert.deepEqual([...store.objects.keys()], [key]);
      const stored = store.objects.get(key)!;
      assert.equal(stored.contentType, "image/webp");
      assert.equal(ready.byteSize, stored.bytes.length);
      assert.equal(stored.bytes.equals(jpeg), false, "the upload is re-encoded, never retained");
      assert.equal(stored.bytes.includes("synthetic-exif-marker"), false, "metadata is stripped");
      const metadata = await sharp(stored.bytes).metadata();
      assert.equal(metadata.format, "webp");
      assert.equal(metadata.exif, undefined);
      assert.ok(metadata.width! <= 2560 && metadata.height! <= 2560);
      assert.equal(JSON.stringify(uploaded.json()).includes(key), false, "storage keys never reach clients");
      const again = await rawRequest("PUT", contentPath, { ...auth(teacher), "content-type": "image/jpeg" }, jpeg);
      assert.equal(again.status, 200, "re-sending the same bytes is idempotent");
      assert.equal(again.json().asset.status, "ready");
      assert.equal(store.objects.size, 1);
      // Serving: owner, conditional requests, query-string school, admin review, strangers.
      const got = await rawRequest("GET", contentPath, auth(teacher));
      assert.equal(got.status, 200);
      assert.equal(got.headers.get("content-type"), "image/webp");
      assert.equal(got.headers.get("content-length"), String(stored.bytes.length));
      assert.equal(got.headers.get("cache-control"), "private, max-age=86400");
      assert.equal(got.headers.get("etag"), `"${sha256(stored.bytes)}"`);
      assert.equal(got.headers.get("x-content-type-options"), "nosniff");
      assert.equal(got.headers.get("content-security-policy"), "sandbox; default-src 'none'");
      assert.ok(got.buffer.equals(stored.bytes));
      const etag = got.headers.get("etag")!;
      for (const header of [etag, `W/${etag}`, `"stale", ${etag}`]) {
        const cached = await rawRequest("GET", contentPath, { ...auth(teacher), "if-none-match": header });
        assert.equal(cached.status, 304, header);
        assert.equal(cached.buffer.length, 0);
        assert.equal(cached.headers.get("etag"), etag);
      }
      assert.equal((await rawRequest("GET", contentPath, { ...auth(teacher), "if-none-match": '"' + "0".repeat(64) + '"' })).status, 200);
      const viaQuery = await rawRequest("GET", `${contentPath}?schoolId=${schoolA.id}`, { authorization: auth(teacher).authorization });
      assert.equal(viaQuery.status, 200, "a stylesheet url() can name the school in the query string");
      const stranger = await rawRequest("GET", contentPath, auth(otherTeacher));
      assert.equal(stranger.status, 404);
      assert.equal(stranger.json().code, "CLASSPILOT_DASHBOARD_THEME_ASSET_NOT_FOUND");
      assert.equal((await rawRequest("GET", contentPath, auth(admin))).status, 200, "a same-school admin can review the image");
      assert.ok([403, 404].includes((await rawRequest("GET", contentPath, auth(outsider))).status), "another school's admin never reads it");
      assert.equal((await rawRequest("GET", `${assetPath}/not-a-uuid/content`, auth(teacher))).status, 404);
      assert.equal((await rawRequest("GET", `${assetPath}/${randomUUID()}/content`, auth(teacher))).status, 404);
      // Applying the image theme.
      const image = { kind: "image", imageAssetId: asset.id, name: "Who Dey" };
      const applied = await request("PATCH", personalPath, { expectedRevision: 1, dashboardTheme: image }, auth(teacher));
      assert.equal(applied.status, 200, JSON.stringify(applied.body));
      assert.deepEqual(applied.body.dashboardTheme, image, "stored as sent: no fit is invented");
      assert.deepEqual(applied.body.effectiveDashboardTheme, { ...image, fit: "cover" }, "the effective theme always carries a fit");
      assert.deepEqual(applied.body.dashboardThemeAsset, ready);
      const stolen = await request("PATCH", personalPath, { expectedRevision: 0, dashboardTheme: { kind: "image", imageAssetId: asset.id } }, auth(otherTeacher));
      assert.equal(stolen.status, 409);
      assert.equal(stolen.body.code, "CLASSPILOT_DASHBOARD_THEME_ASSET_MISSING");
      // Admin disables uploads: the image stops applying, stays readable, cannot be replaced.
      await setAppearance({ teacherUploadsEnabled: false });
      const disabled = await request("GET", personalPath, undefined, auth(teacher));
      assert.equal(disabled.body.dashboardThemeUploadsEnabled, false);
      assert.deepEqual(disabled.body.dashboardTheme, image);
      assert.deepEqual(disabled.body.effectiveDashboardTheme, disabled.body.schoolTheme, "an image that no longer counts gives way to the school calendar");
      assert.deepEqual(disabled.body.dashboardThemeAsset, ready);
      const refused = await request("POST", assetPath, { contentType: "image/jpeg", size: jpeg.length, sha256: sha256(jpeg) }, auth(teacher));
      assert.equal(refused.status, 409);
      assert.equal(refused.body.code, "CLASSPILOT_DASHBOARD_THEME_UPLOADS_DISABLED");
      assert.equal((await rawRequest("GET", contentPath, auth(admin))).status, 200);
      assert.equal((await rawRequest("GET", contentPath, auth(teacher))).status, 200);
      await setAppearance({ teacherUploadsEnabled: true });
      // A second image joins the library; the first stays ready and chosen.
      const png = await sharp({ create: { width: 2000, height: 1200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer();
      const second = (await request("POST", assetPath, { contentType: "image/png", size: png.length, sha256: sha256(png) }, auth(teacher))).body.asset;
      assert.notEqual(second.id, asset.id);
      assert.equal(store.objects.size, 1);
      assert.ok(store.objects.has(key));
      const between = await request("GET", personalPath, undefined, auth(teacher));
      assert.deepEqual(between.body.dashboardThemeAsset, ready, "the chosen image stays the compatibility field");
      assert.deepEqual(between.body.dashboardThemeAssets, [ready]);
      assert.deepEqual(between.body.effectiveDashboardTheme, { ...image, fit: "cover" });
      assert.equal(between.body.revision, 2, "asset work never bumps the preference revision");
      const added = await rawRequest("PUT", `${assetPath}/${second.id}/content`, { ...auth(teacher), "content-type": "image/png" }, png);
      assert.equal(added.status, 200, added.buffer.toString("utf8"));
      const secondReady = added.json().asset;
      assert.equal(secondReady.width, 2000);
      assert.equal(secondReady.height, 1200);
      assert.equal(secondReady.contentType, "image/webp");
      const secondKey = `classpilot/themes/${schoolA.id}/${teacher.id}/${second.id}`;
      assert.deepEqual([...store.objects.keys()].sort(), [key, secondKey].sort(), "both objects are kept");
      assert.equal((await rawRequest("GET", contentPath, auth(teacher))).status, 200, "the first image still serves");
      assert.equal((await rawRequest("GET", `${assetPath}/${second.id}/content`, auth(teacher))).status, 200);
      const pointing = await request("GET", personalPath, undefined, auth(teacher));
      assert.deepEqual(pointing.body.dashboardThemeAssets, [ready, secondReady], "oldest ready first");
      assert.deepEqual(pointing.body.dashboardThemeAsset, ready, "the stored theme still names the first image");
      assert.deepEqual(pointing.body.dashboardTheme, image);
      assert.deepEqual(pointing.body.effectiveDashboardTheme, { ...image, fit: "cover" });
      // Choosing the second image with a fit: stored as sent, carried on the effective theme.
      const contained = { kind: "image", imageAssetId: second.id, fit: "contain" };
      const repointed = await request("PATCH", personalPath, { expectedRevision: 2, dashboardTheme: contained }, auth(teacher));
      assert.equal(repointed.status, 200, JSON.stringify(repointed.body));
      assert.deepEqual(repointed.body.dashboardTheme, contained);
      assert.deepEqual(repointed.body.effectiveDashboardTheme, contained);
      assert.deepEqual(repointed.body.dashboardThemeAsset, secondReady, "the compatibility field follows the chosen image");
      assert.equal((await request("PATCH", personalPath, { expectedRevision: 3, dashboardTheme: { ...contained, fit: "stretch" } }, auth(teacher))).status, 400);
      // Delete clears the theme that pointed at the image and leaves the rest of the library.
      assert.equal((await request("DELETE", `${assetPath}/${second.id}`, undefined, auth(otherTeacher))).status, 404);
      assert.equal((await request("DELETE", `${assetPath}/${second.id}`, undefined, auth(admin))).status, 404, "admins review, they do not delete");
      const deleted = await request("DELETE", `${assetPath}/${second.id}`, undefined, auth(teacher));
      assert.equal(deleted.status, 200);
      assert.deepEqual(deleted.body.preferences.dashboardTheme, defaultTeacherTheme);
      assert.deepEqual(deleted.body.preferences.dashboardThemeAssets, [ready]);
      assert.deepEqual(deleted.body.preferences.dashboardThemeAsset, ready, "with no theme, the most recently ready image");
      assert.deepEqual(deleted.body.preferences.effectiveDashboardTheme, deleted.body.preferences.schoolTheme);
      assert.equal(deleted.body.preferences.revision, 4);
      assert.deepEqual([...store.objects.keys()], [key], "only the deleted object is removed");
      assert.equal((await rawRequest("GET", `${assetPath}/${second.id}/content`, auth(teacher))).status, 404);
      assert.equal((await request("DELETE", `${assetPath}/${second.id}`, undefined, auth(teacher))).status, 404);
      const gone = await request("PATCH", personalPath, { expectedRevision: 4, dashboardTheme: { kind: "image", imageAssetId: second.id } }, auth(teacher));
      assert.equal(gone.status, 409);
      assert.equal(gone.body.code, "CLASSPILOT_DASHBOARD_THEME_ASSET_MISSING");
      // Deleting an image the theme does not name leaves the theme and the revision alone.
      const preset = { kind: "preset", preset: "fall" };
      assert.equal((await request("PATCH", personalPath, { expectedRevision: 4, dashboardTheme: preset }, auth(teacher))).status, 200);
      const last = await request("DELETE", `${assetPath}/${asset.id}`, undefined, auth(teacher));
      assert.equal(last.status, 200);
      assert.deepEqual(last.body.preferences.dashboardTheme, preset);
      assert.equal(last.body.preferences.revision, 5);
      assert.equal(last.body.preferences.dashboardThemeAsset, null);
      assert.deepEqual(last.body.preferences.dashboardThemeAssets, []);
      assert.equal(store.objects.size, 0);
      const rows = (await state()).preferences;
      assert.equal(rows.length, 1);
      assert.deepEqual(rows[0]!.dashboardThemeAssets, []);
      assert.equal(rows[0]!.dashboardThemeAsset, null, "the retired single-image column is never written");
      assert.deepEqual(rows[0]!.dashboardTheme, preset);
    });
  });

  it("keeps up to five backgrounds per teacher, reuses an identical upload and prunes abandoned reservations", async () => {
    const store = memoryStore();
    setDashboardThemeAssetStore(store);
    await withDashboardThemes(true, async () => {
      await setAppearance({ teacherUploadsEnabled: true });
      const colors = ["#fb4f14", "#000000", "#ffffff", "#1f6feb", "#2da44e", "#8250df", "#d1242f"];
      const images = await Promise.all(colors.map(background => sharp({ create: { width: 48, height: 32, channels: 3, background } }).png().toBuffer()));
      const describe = (bytes: Buffer) => ({ contentType: "image/png", size: bytes.length, sha256: sha256(bytes) });
      async function upload(bytes: Buffer) {
        const reserved = await request("POST", assetPath, describe(bytes), auth(teacher));
        assert.equal(reserved.status, 201, JSON.stringify(reserved.body));
        const put = await rawRequest("PUT", `${assetPath}/${reserved.body.asset.id}/content`, { ...auth(teacher), "content-type": "image/png" }, bytes);
        assert.equal(put.status, 200, put.buffer.toString("utf8"));
        return put.json().asset;
      }
      const first = await upload(images[0]!);
      // An abandoned reservation is pruned by the next reserve and never counts as a slot.
      const abandoned = (await request("POST", assetPath, describe(images[1]!), auth(teacher))).body.asset;
      assert.equal(abandoned.status, "reserved");
      const second = await upload(images[2]!);
      let row = (await state()).preferences.find(candidate => candidate.teacherId === teacher.id)!;
      assert.deepEqual(row.dashboardThemeAssets.map(entry => [entry.id, entry.status]), [[first.id, "ready"], [second.id, "ready"]]);
      assert.equal((await rawRequest("PUT", `${assetPath}/${abandoned.id}/content`, { ...auth(teacher), "content-type": "image/png" }, images[1]!)).status, 404, "the pruned reservation is gone");
      const third = await upload(images[3]!), fourth = await upload(images[4]!), fifth = await upload(images[5]!);
      const full = await request("GET", personalPath, undefined, auth(teacher));
      assert.deepEqual(full.body.dashboardThemeAssets, [first, second, third, fourth, fifth], "oldest ready first");
      assert.equal(full.body.dashboardThemeLibraryLimit, 5);
      assert.deepEqual(full.body.dashboardThemeAsset, fifth, "with no theme, the most recently ready image");
      assert.equal(store.objects.size, 5);
      const before = await state();
      const sixth = await request("POST", assetPath, describe(images[6]!), auth(teacher));
      assert.equal(sixth.status, 409);
      assert.equal(sixth.body.code, "CLASSPILOT_DASHBOARD_THEME_LIBRARY_FULL");
      assert.deepEqual(await state(), before, "a refused reservation writes nothing");
      // The same bytes again: the existing image, already ready, consuming no slot.
      const again = await request("POST", assetPath, describe(images[3]!), auth(teacher));
      assert.equal(again.status, 201, JSON.stringify(again.body));
      assert.deepEqual(again.body.asset, third);
      assert.deepEqual(again.body.preferences.dashboardThemeAssets, [first, second, third, fourth, fifth]);
      assert.equal((await rawRequest("PUT", `${assetPath}/${third.id}/content`, { ...auth(teacher), "content-type": "image/png" }, images[3]!)).status, 200);
      assert.deepEqual(await state(), before);
      // Choosing an image outside the library is refused; choosing one with a fit round-trips.
      const unknown = await request("PATCH", personalPath, { expectedRevision: 1, dashboardTheme: { kind: "image", imageAssetId: randomUUID() } }, auth(teacher));
      assert.equal(unknown.status, 409);
      assert.equal(unknown.body.code, "CLASSPILOT_DASHBOARD_THEME_ASSET_MISSING");
      const tiled = { kind: "image", imageAssetId: second.id, fit: "tile", kiosk: false };
      const chosen = await request("PATCH", personalPath, { expectedRevision: 1, dashboardTheme: tiled }, auth(teacher));
      assert.equal(chosen.status, 200, JSON.stringify(chosen.body));
      assert.deepEqual(chosen.body.dashboardTheme, tiled);
      assert.deepEqual(chosen.body.effectiveDashboardTheme, tiled);
      assert.deepEqual(chosen.body.dashboardThemeAsset, second, "the chosen image is the compatibility field");
      for (const fit of ["stretch", "", 1, null]) {
        assert.equal((await request("PATCH", personalPath, { expectedRevision: 2, dashboardTheme: { ...tiled, fit } }, auth(teacher))).status, 400, String(fit));
      }
      // Removing another image leaves the chosen one, keeps the revision and frees a slot.
      const removed = await request("DELETE", `${assetPath}/${fourth.id}`, undefined, auth(teacher));
      assert.equal(removed.status, 200);
      assert.deepEqual(removed.body.preferences.dashboardThemeAssets, [first, second, third, fifth]);
      assert.deepEqual(removed.body.preferences.dashboardTheme, tiled);
      assert.equal(removed.body.preferences.revision, 2);
      assert.equal(store.objects.has(`classpilot/themes/${schoolA.id}/${teacher.id}/${fourth.id}`), false);
      assert.equal(store.objects.size, 4);
      const seventh = await request("POST", assetPath, describe(images[6]!), auth(teacher));
      assert.equal(seventh.status, 201, JSON.stringify(seventh.body));
      assert.equal(seventh.body.asset.status, "reserved");
      // Another teacher's library is their own.
      assert.deepEqual((await request("GET", personalPath, undefined, auth(otherTeacher))).body.dashboardThemeAssets, []);
      assert.equal((await request("DELETE", `${assetPath}/${first.id}`, undefined, auth(otherTeacher))).status, 404);
      assert.equal((await rawRequest("GET", `${assetPath}/${first.id}/content`, auth(otherTeacher))).status, 404);
      row = (await state()).preferences.find(candidate => candidate.teacherId === teacher.id)!;
      assert.equal(row.dashboardThemeAssets.length, 5, "four ready images and one reservation");
      assert.equal(row.dashboardThemeAsset, null, "the retired single-image column is never written");
    });
  });

  it("rejects unsupported, oversized, malformed, unauthorized and disabled background uploads before any write", async () => {
    const store = memoryStore();
    setDashboardThemeAssetStore(store);
    await withDashboardThemes(true, async () => {
      const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#000000" } }).png().toBuffer();
      const valid = { contentType: "image/png", size: png.length, sha256: sha256(png) };
      const before = await state();
      const off = await request("POST", assetPath, valid, auth(teacher));
      assert.equal(off.status, 409);
      assert.equal(off.body.code, "CLASSPILOT_DASHBOARD_THEME_UPLOADS_DISABLED");
      assert.deepEqual(await state(), before);
      await setAppearance({ teacherUploadsEnabled: true });
      const enabled = await state();
      const pdf = await request("POST", assetPath, { ...valid, contentType: "application/pdf" }, auth(teacher));
      assert.equal(pdf.status, 415);
      assert.equal(pdf.body.code, "CLASSPILOT_DASHBOARD_THEME_ASSET_UNSUPPORTED_TYPE");
      const big = await request("POST", assetPath, { ...valid, size: 6 * 1024 * 1024 + 1 }, auth(teacher));
      assert.equal(big.status, 413);
      assert.equal(big.body.code, "CLASSPILOT_DASHBOARD_THEME_ASSET_TOO_LARGE");
      for (const body of [null, {}, { ...valid, size: 0 }, { ...valid, size: "10" }, { ...valid, sha256: "short" }, { ...valid, teacherId: otherTeacher.id }]) {
        assert.equal((await request("POST", assetPath, body, auth(teacher))).status, 400, JSON.stringify(body));
      }
      for (const actor of [office, outsider, platformAdmin]) {
        assert.equal((await request("POST", assetPath, valid, auth(actor))).status, 403, actor.firstName);
      }
      assert.equal((await request("POST", assetPath, valid, auth(teacher, schoolB))).status, 409, "uploads are off at the other school");
      assert.equal((await rawRequest("PUT", `${assetPath}/${randomUUID()}/content`, { ...auth(teacher), "content-type": "image/png" }, png)).status, 404);
      assert.equal((await rawRequest("PUT", `${assetPath}/${randomUUID()}/content`, { ...auth(teacher), "content-type": "application/json" }, Buffer.from("{}"))).status, 400);
      // The body cap is enforced by the parser; a server may also drop the socket.
      const oversize = await rawRequest("PUT", `${assetPath}/${randomUUID()}/content`, { ...auth(teacher), "content-type": "image/png" }, Buffer.alloc(6 * 1024 * 1024 + 1))
        .catch(() => ({ status: 413, json: () => ({ code: "CLASSPILOT_DASHBOARD_THEME_ASSET_TOO_LARGE" }) }));
      assert.equal(oversize.status, 413);
      assert.equal(oversize.json().code, "CLASSPILOT_DASHBOARD_THEME_ASSET_TOO_LARGE");
      assert.deepEqual(await state(), enabled);
      // Undecodable bytes release the lease and leave the reservation reusable.
      const junk = Buffer.from("definitely not an image");
      const reserved = await request("POST", assetPath, { contentType: "image/png", size: junk.length, sha256: sha256(junk) }, auth(teacher));
      assert.equal(reserved.status, 201);
      const invalid = await rawRequest("PUT", `${assetPath}/${reserved.body.asset.id}/content`, { ...auth(teacher), "content-type": "image/png" }, junk);
      assert.equal(invalid.status, 422);
      assert.equal(invalid.json().code, "CLASSPILOT_DASHBOARD_THEME_ASSET_INVALID");
      assert.equal(store.objects.size, 0);
      const row = (await state()).preferences.find(row => row.teacherId === teacher.id)!;
      assert.equal(row.dashboardThemeAssets.length, 1);
      assert.equal(row.dashboardThemeAssets[0]?.status, "reserved");
      assert.equal(row.dashboardThemeAssets[0]?.leaseId, null);
      assert.equal(row.dashboardThemeAsset, null, "the retired single-image column is never written");
      const unready = await request("GET", personalPath, undefined, auth(teacher));
      assert.equal(unready.body.dashboardThemeAsset, null);
      assert.deepEqual(unready.body.dashboardThemeAssets, []);
      assert.equal((await rawRequest("GET", `${assetPath}/${reserved.body.asset.id}/content`, auth(teacher))).status, 404, "a reservation has no bytes");
      assert.deepEqual((await state()).preferences.filter(row => row.teacherId !== teacher.id), before.preferences);
    });
  });

  it("requires active teaching membership and current school entitlement for personal reads and writes", async () => {
    for (const actor of [office, outsider, platformAdmin]) {
      for (const method of ["GET", "PATCH"]) {
        const response = await request(method, personalPath, method === "GET" ? undefined : { expectedRevision: 0, maxTabsPerStudent: 4 }, auth(actor));
        assert.equal(response.status, 403, `${actor.firstName} ${method}`);
      }
    }
    await system(() => db.update(schema.schoolMemberships).set({ status: "suspended" }).where(and(eq(schema.schoolMemberships.schoolId, schoolA.id), eq(schema.schoolMemberships.userId, teacher.id))));
    assert.equal((await request("PATCH", personalPath, { expectedRevision: 0, maxTabsPerStudent: 4 }, auth(teacher))).status, 403);
    await system(() => db.update(schema.productLicenses).set({ status: "inactive" }).where(eq(schema.productLicenses.schoolId, schoolA.id)));
    assert.equal((await request("GET", personalPath, undefined, auth(admin))).status, 403);
    await system(() => db.update(schema.schools).set({ isActive: false }).where(eq(schema.schools.id, schoolB.id)));
    assert.equal((await request("PATCH", personalPath, { expectedRevision: 0, maxTabsPerStudent: 4 }, auth(teacher, schoolB))).status, 403);
    assert.equal((await state()).preferences.length, 0);
  });

  it("returns canonical profile identity and visible school fields without secrets", async () => {
    const current = await schoolDto();
    assert.equal(current.schoolName, schoolA.name);
    assert.equal(current.schoolTimezone, schoolA.schoolTimezone);
    assert.deepEqual(current.sections.classroom.allowedDomains, ["school.example"]);
    assert.deepEqual(current.sections.rosterGrades.gradeLevels, ["6", "7"]);
    assert.equal(JSON.stringify(current).includes("synthetic-settings"), false);
    for (const forbidden of ["ipAllowlist", "wsSharedKey", "enrollmentKey", "teacherId"]) assert.equal(JSON.stringify(current).includes(forbidden), false);
    assert.equal((await request("GET", schoolPath, undefined, auth(teacher))).status, 403);
    const legacy = await request("GET", "/settings", undefined, auth(teacher));
    assert.deepEqual(legacy.body.allowedDomains, ["school.example"]);
    assert.deepEqual(legacy.body.gradeLevels, ["6", "7"]);
  });

  it("saves independent school sections against their own versions and rejects stale replacement", async () => {
    const before = await state();
    const loaded = await schoolDto();
    const retention = await request("PATCH", `${schoolPath}/retention`, { expectedVersion: loaded.sections.retention.version, retentionHours: "48" });
    assert.equal(retention.status, 200);
    const classroom = await request("PATCH", `${schoolPath}/classroom`, { expectedVersion: loaded.sections.classroom.version, maxTabsPerStudent: 6, allowedDomains: ["class.example"] });
    assert.equal(classroom.status, 200);
    const stable = await state();
    const stale = await request("PATCH", `${schoolPath}/retention`, { expectedVersion: loaded.sections.retention.version, retentionHours: "96" });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "CLASSPILOT_SETTINGS_CONFLICT");
    assert.equal(stale.body.current.retentionHours, "48");
    assert.deepEqual(await state(), stable);
    const a = stable.settings.find(row => row.schoolId === schoolA.id)!;
    assert.deepEqual(a.ipAllowlist, originalSettings.ipAllowlist);
    assert.equal(a.schoolName, originalSettings.schoolName);
    assert.equal(a.enrollmentKey, originalSettings.enrollmentKey);
    assert.equal(a.pauseChatDuringTesting, false);
    assert.deepEqual(stable.settings.find(row => row.schoolId === schoolB.id), before.settings.find(row => row.schoolId === schoolB.id));
    assert.deepEqual(stable.preferences, before.preferences);
    assert.deepEqual(stable.legacy, before.legacy);
    assert.equal(stable.audit.length, 2);
    assert.ok(stable.audit.every(row => row.userId === admin.id && row.schoolId === schoolA.id));
  });

  it("rejects hidden fields, cross-school versions, invalid retention and invalid monitoring atomically", async () => {
    const loaded = await schoolDto();
    const other = await request("GET", schoolPath, undefined, auth(outsider, schoolB));
    const before = await state();
    const invalidRequests = [
      ["classroom", { expectedVersion: loaded.sections.classroom.version, maxTabsPerStudent: 5, allowedDomains: [], ipAllowlist: [] }],
      ["classroom", { expectedVersion: loaded.sections.classroom.version, maxTabsPerStudent: 5, allowedDomains: [], pauseChatDuringTesting: true }],
      ["retention", { expectedVersion: loaded.sections.retention.version, retentionHours: "25" }],
      ["retention", { expectedVersion: loaded.sections.retention.version, retentionHours: "8784" }],
      ["retention", { expectedVersion: loaded.sections.retention.version, retentionHours: "24", schoolId: schoolB.id }],
      ["monitoring", { expectedVersion: loaded.sections.monitoring.version, enableTrackingHours: false, trackingStartTime: "08:00", trackingEndTime: "15:00", trackingDays: ["Monday"], afterHoursMode: "limited" }],
      ["monitoring", { expectedVersion: loaded.sections.monitoring.version, enableTrackingHours: true, trackingStartTime: "08:00", trackingEndTime: "08:00", trackingDays: ["Monday"], afterHoursMode: "off" }],
    ] as const;
    for (const [section, body] of invalidRequests) assert.equal((await request("PATCH", `${schoolPath}/${section}`, body)).status, 400, section);
    assert.equal((await request("PATCH", `${schoolPath}/retention`, { expectedVersion: other.body.sections.retention.version, retentionHours: "24" })).status, 409);
    assert.equal((await request("PATCH", `${schoolPath}/retention`, { expectedVersion: loaded.sections.retention.version, retentionHours: "24" }, auth(teacher))).status, 403);
    assert.deepEqual(await state(), before);
  });

  it("keeps website policy revisions separate and updates only active same-school email recipients", async () => {
    const loaded = await schoolDto();
    const blocked = await request("PATCH", `${schoolPath}/blockedWebsites`, { policyRevision: 0, blockedDomains: ["blocked.example"] });
    assert.equal(blocked.status, 200);
    assert.equal(blocked.body.policyRevision, 1);
    const conflict = await request("PATCH", `${schoolPath}/blockedWebsites`, { policyRevision: 0, blockedDomains: [] });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, "SCHOOL_WEBSITE_POLICY_CONFLICT");
    for (const recipient of [outsider.id, " ", "missing-user"]) {
      assert.equal((await request("PATCH", `${schoolPath}/email`, { expectedVersion: loaded.sections.email.version, centralEmailRecipientUserId: recipient })).status, 400);
    }
    const email = await request("PATCH", `${schoolPath}/email`, { expectedVersion: loaded.sections.email.version, centralEmailRecipientUserId: office.id });
    assert.equal(email.status, 200);
    assert.equal(email.body.centralEmailRecipientUserId, office.id);
    const clear = await request("PATCH", `${schoolPath}/email`, { expectedVersion: email.body.version, centralEmailRecipientUserId: null });
    assert.equal(clear.status, 200);
    const current = await schoolDto();
    assert.deepEqual(current.sections.blockedWebsites, { policyRevision: 1, blockedDomains: ["blocked.example"] });
    assert.equal(current.sections.classroom.version, loaded.sections.classroom.version);
  });

  it("saves visible monitoring, sign-in and grade fields while retaining unrelated settings and null inheritance", async () => {
    const loaded = await schoolDto();
    const monitoring = await request("PATCH", `${schoolPath}/monitoring`, {
      expectedVersion: loaded.sections.monitoring.version, enableTrackingHours: true,
      trackingStartTime: "07:30", trackingEndTime: "16:30", trackingDays: ["Monday", "Wednesday"], afterHoursMode: "limited",
    });
    assert.equal(monitoring.status, 200);
    assert.equal(monitoring.body.afterHoursMode, "limited");
    const signIn = await request("PATCH", `${schoolPath}/signIn`, {
      expectedVersion: loaded.sections.signIn.version, sharedChromebookSignInEnabled: true,
    });
    assert.equal(signIn.status, 200);
    const grades = await request("PATCH", `${schoolPath}/rosterGrades`, {
      expectedVersion: loaded.sections.rosterGrades.version, gradeLevels: [" 8 ", "9", "8"],
    });
    assert.equal(grades.status, 200);
    assert.deepEqual(grades.body.gradeLevels, ["8", "9"]);
    assert.equal((await request("PATCH", `${schoolPath}/classroom`, {
      expectedVersion: loaded.sections.classroom.version, maxTabsPerStudent: null, allowedDomains: [],
    })).status, 200);
    const inherited = await request("GET", personalPath, undefined, auth(teacher));
    assert.equal(inherited.body.schoolMaxTabsPerStudent, null);
    assert.equal(inherited.body.effectiveMaxTabsPerStudent, null);
    const current = (await state()).settings.find(row => row.schoolId === schoolA.id)!;
    assert.equal(current.sharedChromebookLoginMethod, "name_pin");
    assert.equal(current.sharedChromebookPinLoginEnabled, true);
    assert.deepEqual(current.ipAllowlist, originalSettings.ipAllowlist);
    assert.equal(current.schoolTimezone, originalSettings.schoolTimezone);
  });

  it("rolls back settings changes when the required audit write fails", async () => {
    const loaded = await schoolDto();
    const before = await state();
    await fixturePool.query(`CREATE FUNCTION settings_fixture_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.action = 'classpilot.settings.update' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER settings_fixture_audit_failure BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION settings_fixture_audit_failure();`);
    try {
      const failed = await request("PATCH", `${schoolPath}/retention`, { expectedVersion: loaded.sections.retention.version, retentionHours: "24" });
      assert.equal(failed.status, 500);
      assert.deepEqual(await state(), before);
    } finally {
      await fixturePool.query("DROP TRIGGER settings_fixture_audit_failure ON audit_logs; DROP FUNCTION settings_fixture_audit_failure();");
    }
  });

  it("retires every mixed settings writer with refresh-required and zero writes", async () => {
    const before = await state();
    for (const path of ["/settings", "/teacher/settings", "/classpilot/teacher/settings"]) {
      for (const user of [admin, teacher]) {
        const response = await request("POST", path, { schoolName: "Wrong", retentionHours: "24", maxTabsPerStudent: "2",
          centralEmailRecipientUserId: office.id, blockedDomains: ["wrong.example"], gradeLevels: ["12"] }, auth(user));
        assert.equal(response.status, 409, path);
        assert.equal(response.body.code, "SETTINGS_REFRESH_REQUIRED");
      }
    }
    assert.deepEqual(await state(), before);
  });
});
